/**
 * Both real XForm engines in Node, for verifying wild-corpus findings:
 *  - milkway/rxeval 0.1.2 WASM (Node build, vendored), via @branchwitness/cli
 *  - @getodk/xforms-engine 1.1.1 (the engine behind ODK Web Forms). It needs a DOM; a jsdom shim is
 *    installed on first use into benchmarks/wild-corpus/.engine-deps (gitignored, not in the lockfile).
 *  - Enketo is the third engine, in enketo-engine.mjs (it needs a real browser).
 *
 * Both engines receive answers one at a time in form (bind) order, as an interviewer would enter them.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseXFormXml, xformWitnessAnswers } from "../../packages/adapter-xform/dist/index.js";
import { loadRxEvalNode } from "../../packages/branchwitness-cli/dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const depsDir = path.join(here, ".engine-deps");
export const RXEVAL_LABEL = "milkway/rxeval 0.1.2 WASM";
export const ODK_LABEL = "@getodk/xforms-engine 1.1.1";

let odkLoadForm = null;
async function odkEngine() {
  if (odkLoadForm) return odkLoadForm;
  if (!fs.existsSync(path.join(depsDir, "node_modules/jsdom"))) {
    fs.mkdirSync(depsDir, { recursive: true });
    fs.writeFileSync(path.join(depsDir, "package.json"), JSON.stringify({ name: "bw-engine-deps", private: true }));
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "jsdom@26.1.0"], { cwd: depsDir, stdio: "ignore" });
  }
  const { JSDOM } = createRequire(path.join(depsDir, "package.json"))("jsdom");
  const win = new JSDOM("").window;
  for (const k of ["DOMParser", "XMLSerializer", "Node", "Element", "Document", "XPathResult", "document"]) globalThis[k] ??= win[k];
  globalThis.__dirname ??= root;
  const entry = createRequire(path.join(root, "apps/triage-witness/package.json")).resolve("@getodk/xforms-engine");
  odkLoadForm = (await import(pathToFileURL(entry).href)).loadForm;
  return odkLoadForm;
}

/** Bind metadata used to order answers and find the target. */
export function formIndex(xml) {
  const summary = parseXFormXml(xml);
  const binds = summary.binds;
  const pathOf = new Map();
  const orderOf = new Map();
  binds.forEach((b, i) => {
    if (!pathOf.has(b.shortName)) {
      pathOf.set(b.shortName, b.nodeset);
      orderOf.set(b.shortName, i);
    }
  });
  return { pathOf, orderOf, summary };
}

/**
 * Witness -> answers in form order. select_multiple option Booleans (`q#opt: true`) become one
 * space-separated value; options that have no real choice value are dropped here and reported by
 * `unresolvedAnswers`.
 */
export function orderedAnswers(index, inputs) {
  return Object.entries(xformWitnessAnswers(inputs, index.summary).answers)
    .filter(([k, v]) => index.pathOf.has(k) && v !== "" && v !== -1 && v !== false)
    .sort(([a], [b]) => index.orderOf.get(a) - index.orderOf.get(b))
    .map(([k, v]) => ({ name: k, path: index.pathOf.get(k), value: String(v) }));
}

/** `inputs` with `field` set to `value` ("" = blank), dropping any `field#option` witness Booleans. */
export function withAnswer(inputs, field, value) {
  const out = Object.fromEntries(Object.entries(inputs).filter(([k]) => k !== field && !k.startsWith(`${field}#`)));
  if (value !== "") out[field] = value;
  return out;
}

/**
 * Real answers to try for one field: blank plus each choice; for a select_multiple, every
 * combination of up to 5 options (each single option plus all options together otherwise).
 */
export function answerValues(kind, choices) {
  if (kind !== "select") return ["", ...choices];
  if (choices.length <= 5) {
    const out = [];
    for (let m = 0; m < 1 << choices.length; m++) out.push(choices.filter((_, i) => m & (1 << i)).join(" "));
    return out;
  }
  return ["", ...choices, choices.join(" ")];
}

export function unresolvedAnswers(index, inputs) {
  return xformWitnessAnswers(inputs, index.summary).unresolved;
}

/** Enters one answer in @getodk/xforms-engine (select_multiple via selectValues). */
function setOdk(n, value) {
  if (n.nodeType === "select" && n.selectType === "select" && typeof n.selectValues === "function") n.selectValues(value.split(/\s+/).filter(Boolean));
  else if (n.nodeType === "select" && typeof n.selectValue === "function") n.selectValue(value);
  else if (typeof n.setValue === "function") n.setValue(n.valueType === "int" || n.valueType === "decimal" ? Number(value) : value);
}

/**
 * rxeval: target relevance + which answered questions ended up hidden. Answers are entered one at a
 * time and an answer is only entered if its question is relevant at that moment (an interviewer
 * cannot answer a hidden question). rxeval itself would accept a value for a hidden node and keep
 * it as stale state, which is a known rxeval/xforms-engine split, not form behaviour.
 */
export function rxevalReplay(xml, inputs, target, index = formIndex(xml)) {
  const rx = loadRxEvalNode();
  const answers = orderedAnswers(index, inputs);
  const tp = index.pathOf.get(target);
  const steps = [];
  const skipped = [];
  const relevantNow = (p) => {
    const rows = JSON.parse(rx.replay_sequence_json(xml, JSON.stringify(steps.length ? steps : [{ label: "start", sets: {} }]), JSON.stringify([p])));
    return Boolean(rows[rows.length - 1]?.relevant?.[p]);
  };
  for (const a of answers) {
    if (relevantNow(a.path)) steps.push({ label: a.name, sets: { [a.path]: a.value } });
    else skipped.push(a.name);
  }
  const rows = JSON.parse(
    rx.replay_sequence_json(xml, JSON.stringify(steps.length ? steps : [{ label: "start", sets: {} }]), JSON.stringify([tp, ...answers.map((a) => a.path)]))
  );
  const last = rows[rows.length - 1]?.relevant ?? {};
  const failed = rows.reduce((n, r) => n + (r.failed_count ?? 0), 0);
  return {
    engine: RXEVAL_LABEL,
    targetVisible: Boolean(last[tp]),
    hidden: [...new Set([...skipped, ...answers.filter((a) => !last[a.path]).map((a) => a.name)])],
    failed,
    unresolved: unresolvedAnswers(index, inputs),
  };
}

function indexOdk(root, map = new Map()) {
  if (root?.currentState?.reference) map.set(root.currentState.reference, root);
  for (const c of root?.currentState?.children ?? []) indexOdk(c, map);
  return map;
}

/** Loads a form in xforms-engine once; returns a replay function or the load error. */
export async function odkSession(xml) {
  const loadForm = await odkEngine();
  let loaded;
  try {
    loaded = await loadForm(xml);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  if (loaded.status === "failure") return { error: String(loaded.error) };
  const index = formIndex(xml);
  return {
    replay(inputs, target) {
      const nodes = indexOdk(loaded.createInstance().root);
      const answers = orderedAnswers(index, inputs);
      for (const a of answers) {
        const n = nodes.get(a.path);
        if (!n || !n.currentState.relevant) continue;
        setOdk(n, a.value);
      }
      const t = nodes.get(index.pathOf.get(target));
      return {
        engine: ODK_LABEL,
        targetVisible: Boolean(t?.currentState.relevant),
        hidden: answers.filter((a) => !nodes.get(a.path)?.currentState.relevant).map((a) => a.name),
        failed: 0,
        unresolved: unresolvedAnswers(index, inputs),
      };
    },
  };
}
