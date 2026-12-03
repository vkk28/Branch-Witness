#!/usr/bin/env node
/**
 * Wild XLSForm corpus scan: zero-day "question can never be asked" and choice-code typo hunt.
 *
 * Pipeline per form (every stage is recorded in scorecard.json):
 *  1. Convert (.xlsx via rxform Node WASM) and compile with the shared @branchwitness/adapter-xform.
 *  2. Production scan (scanDagReachability) -> candidate unreachable questions.
 *  3. Sound re-check (sound-core.mjs): drop every inexactly-encoded clause, widen domains; a
 *     candidate survives only if Z3 still proves it unreachable. Its MUS is recomputed there.
 *  4. Exclusions: repeats, select_multiple in cone, constant / literally-false relevance
 *     (intentional retirements). Questions inside an unreachable group are folded into the group.
 *  5. Real-engine verification in BOTH milkway/rxeval and @getodk/xforms-engine:
 *     a. near-miss: for each MUS rule, Z3's witness with that rule relaxed, replayed on the ORIGINAL
 *        form, must leave the question hidden in both engines;
 *     b. positive control: the same witness on the form with that one condition removed must show
 *        the question in both engines (for at least one rule);
 *     c. exhaustive: every combination of the real choice values of the questions in the MUS
 *        (plus blank), on each witness context, must leave the question hidden in both engines.
 *  6. Choice-code typos: relevance comparing a select question to a code absent from its static
 *     choice list; impact = questions Z3 proves unreachable once the field is limited to its choices.
 * Manual review of the raw survey / choices rows happens afterwards (see review.json).
 *
 * Usage: node benchmarks/wild-corpus/scan.mjs [--only <repo>]
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkDagReachabilityAndMus,
  disposeZ3,
  relaxDagGuardClause,
  scanDagReachability,
  sliceDagForOutcome,
  extractExprVars,
} from "../../packages/branchwitness-core/dist/index.js";
import { compileXFormXmlToIR, parseXFormXml, rewriteBindRelevant, splitXPathConjuncts } from "../../packages/adapter-xform/dist/index.js";
import { convertXlsxToXmlViaRxform } from "../../packages/branchwitness-cli/dist/index.js";
import { cacheFile } from "./build-manifest.mjs";
import { odkSession, rxevalReplay, formIndex, RXEVAL_LABEL, ODK_LABEL, withAnswer } from "./engines.mjs";
import { closeEnketo, enketoSession, ENKETO_LABEL } from "./enketo-engine.mjs";
import { buildSoundIR, choiceValues, exclusionReasons, formStructure, OTHER_VALUE, selectMultipleInCone } from "./sound-core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
const MAX_COMBOS = 512;

// Z3 calls are NOT raced against timers: abandoning a running Z3 WASM check and issuing another
// call deadlocks the Emscripten pthread pool. Each form instead runs in its own child process that
// the parent kills after FORM_TIMEOUT_MS (see the bottom of this file).
const withTimeout = (p) => p;

/** XLSForm via rxform; if the workbook uses tool-specific types, the repo's own pinned compiled XForm. */
function loadXml(f) {
  const file = f.localPath ?? cacheFile(f.repo, f.commit, f.path);
  if (f.format === "xml") return { xml: fs.readFileSync(file, "utf8"), source: "xml" };
  try {
    return { xml: convertXlsxToXmlViaRxform(file), source: "xlsx (rxform)" };
  } catch (err) {
    if (!f.fallbackXml) throw err;
    return {
      xml: fs.readFileSync(cacheFile(f.repo, f.commit, f.fallbackXml.path), "utf8"),
      source: `repo-compiled ${f.fallbackXml.path} (rxform: ${String(err.message ?? err).split("\n")[0].slice(0, 100)})`,
    };
  }
}

function rawRows(f, names, lists) {
  if (f.format !== "xlsx") return null;
  try {
    const out = execFileSync(path.join(root, ".venv/bin/python"), [path.join(here, "raw-rows.py"), cacheFile(f.repo, f.commit, f.path), names.join(","), lists.join(",")], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch (err) {
    return { error: String(err).slice(0, 200) };
  }
}

/** Questions (non rel__) mentioned in the conclusions of the MUS clauses (select_multiple options -> their question). */
function musQuestions(ir, mus) {
  const out = new Set();
  for (const c of mus.clauses) {
    const clause = ir.clauses.find((x) => x.id === c.id);
    if (!clause) continue;
    const conj = clause.expr.op === "implies" ? clause.expr.conclusion : clause.expr;
    for (const v of extractExprVars(conj)) if (!v.startsWith("rel__")) out.add(v.split("#")[0]);
  }
  return [...out];
}

/** select_multiple options named in the MUS conclusions, by question. */
function musOptions(ir, mus) {
  const out = new Map();
  for (const c of mus.clauses) {
    const clause = ir.clauses.find((x) => x.id === c.id);
    if (!clause) continue;
    const conj = clause.expr.op === "implies" ? clause.expr.conclusion : clause.expr;
    for (const v of extractExprVars(conj)) {
      const i = v.indexOf("#");
      if (i <= 0 || v.slice(i + 1).startsWith("__")) continue;
      const q = v.slice(0, i);
      out.set(q, new Set([...(out.get(q) ?? []), v.slice(i + 1)]));
    }
  }
  return out;
}

/**
 * Multi-rule = the MUS has at least two relevance rules on at least two different questions or
 * groups (the WHO Id10304_a shape). Single-field choice-code typos have a one-rule MUS.
 */
function musShape(mus) {
  const rules = mus.clauses.filter((c) => /^(rel_.+_c\d+|parent_rel_.+_\d+)$/.test(c.id));
  const owners = new Set(rules.map((c) => c.sourceRef));
  return { rules: rules.length, owners: owners.size, multiRule: rules.length >= 2 && owners.size >= 2 };
}

/** The XForm with exactly one relevance conjunct of the MUS clause removed (or null if not expressible). */
function relaxedXml(xml, binds, clauseId, clauseSourceRef) {
  const m = clauseId.match(/^rel_(.+)_c(\d+)$/);
  if (!m || !clauseSourceRef) return null;
  const bind = binds.find((b) => b.nodeset === clauseSourceRef);
  if (!bind?.relevant) return null;
  const parts = splitXPathConjuncts(bind.relevant);
  const k = Number(m[2]) - 1;
  if (k < 0 || k >= parts.length) return null;
  const rest = parts.filter((_, i) => i !== k);
  return { xml: rewriteBindRelevant(xml, bind.nodeset, rest.length ? rest.join(" and ") : null), removed: parts[k], nodeset: bind.nodeset, before: bind.relevant, after: rest.join(" and ") || null };
}

function subsets(values) {
  const out = [];
  for (let m = 0; m < 1 << values.length; m++) out.push(values.filter((_, i) => m & (1 << i)).join(" "));
  return out;
}

function enumerationDomains(ir, vars, choices, binds, options = new Map()) {
  const byShort = new Map(binds.map((b) => [b.shortName, b.nodeset]));
  const doms = {};
  for (const name of vars) {
    const v = ir.vars.find((x) => x.name === name);
    const ns = byShort.get(name);
    const ch = ns ? choices.get(ns) : undefined;
    if (ch?.kind === "select" && !ch.dynamic && ch.values.length > 0) {
      // select_multiple: every subset of the options the MUS names plus one other real option
      // (subsets of all options when the list is small).
      const named = [...(options.get(name) ?? [])].filter((o) => ch.values.includes(o));
      const pool = ch.values.length <= 5 ? ch.values : [...named, ...ch.values.filter((o) => !named.includes(o)).slice(0, 1)];
      doms[name] = subsets(pool);
    } else if (ch && !ch.dynamic && ch.values.length > 0) doms[name] = ["", ...ch.values];
    else if (v?.type === "int") {
      const lits = new Set([""]);
      for (const c of ir.clauses) {
        if (![...extractExprVars(c.expr)].includes(name)) continue;
        JSON.stringify(c.expr).replace(/"op":"int","value":(-?\d+)/g, (_, n) => {
          for (const d of [-1, 0, 1]) if (Number(n) + d >= 0) lits.add(String(Number(n) + d));
          return "";
        });
      }
      lits.add("0");
      doms[name] = [...lits];
    } else if (v?.type === "enum") doms[name] = [...new Set([...(v.domain ?? []).filter((x) => x !== OTHER_VALUE), "zz_unlisted"])];
    else return null;
  }
  return doms;
}

function* combos(doms) {
  const keys = Object.keys(doms);
  const idx = keys.map(() => 0);
  while (true) {
    yield Object.fromEntries(keys.map((k, i) => [k, doms[k][idx[i]]]));
    let i = 0;
    while (i < keys.length && ++idx[i] === doms[keys[i]].length) idx[i++] = 0;
    if (i === keys.length) return;
  }
}

/** Choice-code typos in relevance expressions (static choice lists only). */
function findTypos(xml, binds, choices) {
  const out = [];
  for (const b of binds) {
    if (!b.relevant) continue;
    const text = b.relevant;
    const pats = [
      /selected\(\s*([/\w.-]+)\s*,\s*'([^']*)'\s*\)/g,
      /([/][\w/.-]+)\s*!?=\s*'([^']*)'/g,
      /'([^']*)'\s*!?=\s*([/][\w/.-]+)/g,
    ];
    for (const [i, re] of pats.entries()) {
      for (const m of text.matchAll(re)) {
        const [ref, code] = i === 2 ? [m[2], m[1]] : [m[1], m[2]];
        const ch = choices.get(ref);
        // 'NaN' compares a value against XPath NaN (a numeric idiom), not a choice code.
        if (!ch || ch.dynamic || ch.values.length === 0 || code === "" || code === "NaN") continue;
        if (!ch.values.includes(code)) out.push({ question: b.shortName, nodeset: b.nodeset, field: ref.split("/").pop(), fieldNodeset: ref, code, choices: ch.values, relevant: text });
      }
    }
  }
  const seen = new Set();
  return out.filter((t) => {
    const k = `${t.nodeset}|${t.fieldNodeset}|${t.code}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

async function verifyInEngines(xml, binds, soundIR, productionIR, target, mus, choices) {
  const index = formIndex(xml);
  const odk = await withTimeout(odkSession(xml), 60_000, "xforms-engine load");
  let enk;
  try {
    enk = await enketoSession(xml);
  } catch (err) {
    enk = { error: String(err.message ?? err).slice(0, 200) };
  }
  const engines = { [RXEVAL_LABEL]: true, [ODK_LABEL]: !odk.error, [ENKETO_LABEL]: !enk.error };
  const result = { odkLoadError: odk.error ?? null, enketoLoadError: enk.error ?? null, enketoStubbedInstances: enk.stubbedInstances ?? [], nearMiss: [], positive: [], exhaustive: null };
  const sessions = [];
  const run = async (inputs, t, formXml, session, enketo) => {
    const rx = rxevalReplay(formXml, inputs, t, formIndex(formXml));
    const od = session && !session.error ? session.replay(inputs, t) : null;
    const en = enketo && !enketo.error ? await enketo.replay(inputs, t) : null;
    return { rxeval: rx, odk: od, enketo: en, unresolved: rx.unresolved ?? [] };
  };
  // Witnesses: prefer the production model (its calculate encoding matches the engines), relaxed by
  // dropping one MUS rule; fall back to the sound model. Either way the engines, not Z3, decide.
  const contexts = [];
  for (const c of mus.clauses) {
    let w = null;
    let model = null;
    for (const [name, base] of [["production", productionIR], ["sound", soundIR]]) {
      const relaxed = relaxDagGuardClause(base, c.id);
      if (!relaxed) continue;
      const r = await withTimeout(checkDagReachabilityAndMus(relaxed, target), 60_000, "relaxed check");
      if (r.status !== "SAT") continue;
      const cand = Object.fromEntries(Object.entries(r.minimizedInputs ?? {}).filter(([, v]) => v !== OTHER_VALUE));
      const rel = relaxedXml(xml, binds, c.id, c.sourceRef);
      // Keep the first witness that the patched form accepts in rxeval (cheap pre-check).
      if (!w) {
        w = cand;
        model = name;
      }
      if (rel?.xml && rxevalReplay(rel.xml, cand, target, formIndex(rel.xml)).targetVisible) {
        w = cand;
        model = name;
        break;
      }
    }
    if (!w) continue;
    contexts.push(w);
    const near = await run(w, target, xml, odk, enk);
    result.nearMiss.push({
      relaxedClause: c.id,
      witnessModel: model,
      witness: w,
      unresolved: near.unresolved,
      rxevalTargetVisible: near.rxeval.targetVisible,
      odkTargetVisible: near.odk?.targetVisible ?? null,
      enketoTargetVisible: near.enketo?.targetVisible ?? null,
    });
    const rel = relaxedXml(xml, binds, c.id, c.sourceRef);
    if (rel?.xml) {
      const relOdk = engines[ODK_LABEL] ? await withTimeout(odkSession(rel.xml), 60_000, "xforms-engine load (patched)") : null;
      let relEnk = null;
      if (engines[ENKETO_LABEL]) {
        relEnk = await enketoSession(rel.xml).catch((err) => ({ error: String(err.message ?? err) }));
        if (relEnk.close) sessions.push(relEnk);
      }
      const pos = await run(w, target, rel.xml, relOdk, relEnk);
      result.positive.push({
        relaxedClause: c.id,
        removedCondition: rel.removed,
        witnessModel: model,
        unresolved: pos.unresolved,
        rxevalTargetVisible: pos.rxeval.targetVisible,
        odkTargetVisible: pos.odk?.targetVisible ?? null,
        enketoTargetVisible: pos.enketo?.targetVisible ?? null,
        hiddenAnswers: [...new Set([...pos.rxeval.hidden, ...(pos.odk?.hidden ?? []), ...(pos.enketo?.hidden ?? [])])],
      });
    }
  }
  const vars = musQuestions(soundIR, mus);
  const doms = enumerationDomains(soundIR, vars, choices, binds, musOptions(soundIR, mus));
  if (!doms) result.exhaustive = { skipped: "a question in the MUS has no enumerable domain" };
  else {
    const total = Object.values(doms).reduce((n, d) => n * d.length, 1);
    if (total > MAX_COMBOS) result.exhaustive = { skipped: `${total} combinations > ${MAX_COMBOS}` };
    else {
      let runs = 0;
      let shown = 0;
      const ctxs = (contexts.length ? contexts : [{}]).slice(0, 3);
      for (const ctx of ctxs) {
        for (const combo of combos(doms)) {
          let inputs = { ...ctx };
          for (const [k, v] of Object.entries(combo)) inputs = withAnswer(inputs, k, v);
          const r = await run(inputs, target, xml, odk, enk);
          runs++;
          if (r.rxeval.targetVisible || r.odk?.targetVisible || r.enketo?.targetVisible) shown++;
        }
      }
      result.exhaustive = { questions: vars, domains: doms, contexts: ctxs.length, runsPerEngine: runs, targetShown: shown, engines: Object.keys(engines).filter((k) => engines[k]) };
    }
  }
  // rxeval plus at least one of @getodk/xforms-engine / Enketo must load; every loaded engine must agree.
  const loaded = Object.keys(engines).filter((k) => engines[k]);
  const second = engines[ODK_LABEL] || engines[ENKETO_LABEL];
  const hiddenEverywhere = (n) =>
    n.unresolved.length === 0 &&
    !n.rxevalTargetVisible &&
    (!engines[ODK_LABEL] || n.odkTargetVisible === false) &&
    (!engines[ENKETO_LABEL] || n.enketoTargetVisible === false);
  const shownEverywhere = (p) =>
    p.unresolved.length === 0 &&
    p.rxevalTargetVisible &&
    (!engines[ODK_LABEL] || p.odkTargetVisible === true) &&
    (!engines[ENKETO_LABEL] || p.enketoTargetVisible === true);
  const nearOk = result.nearMiss.length > 0 && result.nearMiss.every(hiddenEverywhere);
  const posOk = result.positive.some(shownEverywhere);
  const exOk = result.exhaustive && !result.exhaustive.skipped && result.exhaustive.targetShown === 0 && result.exhaustive.engines.length >= 2;
  result.engines = loaded;
  result.status = !second
    ? "UNCONFIRMED_SECOND_ENGINE_LOAD_FAILED"
    : nearOk && posOk && exOk
      ? "CONFIRMED_REAL_ENGINES"
      : nearOk && posOk
        ? "CONFIRMED_REAL_ENGINES_NO_EXHAUSTIVE"
        : "UNCONFIRMED_ENGINE_DISAGREES";
  for (const sess of [enk, ...sessions]) await sess?.close?.().catch(() => {});
  return result;
}

async function scanForm(f) {
  const rec = { repo: f.repo, path: f.path, sha256: f.sha256, url: f.url };
  let xml;
  try {
    const loaded = loadXml(f);
    xml = loaded.xml;
    rec.source = loaded.source;
  } catch (err) {
    return { ...rec, stage: "convert", error: String(err.message ?? err).slice(0, 200) };
  }
  if (!/<h:html[\s>]/.test(xml)) return { ...rec, stage: "convert", error: "not an XForm" };
  let ir, binds;
  try {
    ({ ir } = compileXFormXmlToIR(xml, path.basename(f.path)));
    binds = parseXFormXml(xml).binds;
  } catch (err) {
    return { ...rec, stage: "compile", error: String(err.message ?? err).slice(0, 200) };
  }
  rec.binds = binds.length;
  let scan;
  try {
    scan = await withTimeout(scanDagReachability(ir), 180_000, "scan");
  } catch (err) {
    return { ...rec, stage: "scan", error: String(err.message ?? err).slice(0, 200) };
  }
  rec.outcomes = scan.totalOutcomesChecked;
  rec.productionUnreachable = scan.unreachable.map((u) => u.outcomeId);
  const choices = choiceValues(xml);
  const structure = { ...formStructure(xml), selects: choices, excludeSelectMultiple: process.argv.includes("--exclude-select-multiple") };
  const sound = buildSoundIR(ir, binds, structure);
  rec.selectMultipleQuestions = structure.selectMultipleNodesets.size;
  rec.soundDroppedClauses = sound.dropped.length;
  rec.candidates = [];
  const soundUnreachable = new Map();
  for (const u of scan.unreachable) {
    const cand = { outcomeId: u.outcomeId, label: u.label, nodeset: u.sourceRef, productionMus: u.mus?.clauses.map((c) => c.label) ?? [] };
    let r;
    try {
      r = await withTimeout(checkDagReachabilityAndMus(sound.ir, u.outcomeId), 60_000, "sound check");
    } catch (err) {
      cand.stage = "sound-error";
      cand.error = err.message;
      rec.candidates.push(cand);
      continue;
    }
    if (r.status !== "UNSAT") {
      cand.stage = "dismissed";
      cand.reason = "reachable once inexactly-modeled constructs are relaxed (model artifact, not a form bug)";
      rec.candidates.push(cand);
      continue;
    }
    cand.soundMus = r.mus.clauses;
    cand.musShape = musShape(r.mus);
    if (cand.musShape.multiRule) {
      // Catch-22 (the WHO Id10304_a shape): every other question / group in the MUS can be asked on
      // its own, so no single rule is dead by itself; the conflict exists only between rules.
      const owners = [...new Set(r.mus.clauses.map((c) => c.sourceRef))].filter((ns) => ns && ns !== u.sourceRef);
      const ownerStatus = [];
      for (const ns of owners) {
        const o = sound.ir.outcomes.find((x) => x.sourceRef === ns);
        const st = o ? (await checkDagReachabilityAndMus(sound.ir, o.id)).status : "UNKNOWN";
        ownerStatus.push({ question: o?.id ?? ns, status: st });
      }
      cand.musShape.otherQuestions = ownerStatus;
      cand.musShape.catch22 = ownerStatus.every((x) => x.status === "SAT");
    }
    cand.selectMultipleInCone = selectMultipleInCone(sound.ir, u.outcomeId, binds, structure);
    const excl = exclusionReasons(sound.ir, u.outcomeId, r.mus, binds, structure);
    if (excl.length) {
      cand.stage = "excluded";
      cand.reasons = excl;
      rec.candidates.push(cand);
      continue;
    }
    cand.stage = "sound-unreachable";
    soundUnreachable.set(u.outcomeId, { cand, mus: r.mus });
    rec.candidates.push(cand);
  }
  // Fold questions whose group is itself unreachable into that group.
  for (const [id, { cand }] of soundUnreachable) {
    const ancestor = [...soundUnreachable.values()].find(
      (o) => o.cand.outcomeId !== id && cand.nodeset?.startsWith(o.cand.nodeset + "/")
    );
    if (ancestor) {
      cand.stage = "inherited";
      cand.inheritedFrom = ancestor.cand.outcomeId;
    }
  }
  for (const { cand, mus } of soundUnreachable.values()) {
    if (cand.stage !== "sound-unreachable") continue;
    cand.affectedQuestions = rec.candidates.filter((c) => c.inheritedFrom === cand.outcomeId).map((c) => c.outcomeId);
    try {
      cand.engines = await verifyInEngines(xml, binds, sound.ir, ir, cand.outcomeId, mus, choices);
    } catch (err) {
      cand.engines = { status: "UNCONFIRMED_ENGINE_ERROR", error: String(err.message ?? err).slice(0, 200) };
    }
    const names = [cand.outcomeId, ...musQuestions(sound.ir, mus)];
    cand.raw = rawRows(f, names, []);
  }
  // Choice-code typos.
  rec.typos = findTypos(xml, binds, choices).map((t) => {
    const closest = [...t.choices].sort((a, b) => levenshtein(t.code, a) - levenshtein(t.code, b))[0];
    return { ...t, closest, distance: levenshtein(t.code, closest) };
  });
  for (const t of rec.typos) {
    const varName = [...new Map(binds.map((b) => [b.nodeset, b.shortName])).entries()].find(([ns]) => ns === t.fieldNodeset)?.[1];
    const v = sound.ir.vars.find((x) => x.name === varName);
    if (!v || v.type !== "enum") continue;
    const restricted = {
      ...sound.ir,
      id: `${sound.ir.id}#choices-${varName}`,
      vars: sound.ir.vars.map((x) => (x.name === varName ? { ...x, domain: ["", ...t.choices, OTHER_VALUE] } : x)),
    };
    const affected = [];
    for (const o of sound.ir.outcomes) {
      if (!sliceDagForOutcome(sound.ir, o.id).vars.some((x) => x.name === varName)) continue;
      if (soundUnreachable.has(o.id)) continue;
      const r = await withTimeout(checkDagReachabilityAndMus(restricted, o.id), 60_000, "typo impact");
      if (r.status === "UNSAT") affected.push(o.id);
    }
    t.unreachableBecauseOfTypo = affected;
    t.raw = rawRows(f, [t.question, t.field], []);
  }
  return rec;
}

const calibrate = process.argv.includes("--calibrate");
// Calibration: the known WHO VA v2.0 defect must be found and confirmed; v1.1 must be clean.
const files = calibrate
  ? ["WHO_VA_2022_2_0.xml", "WHO_VA_2022_1_1.xml"].map((n) => ({
      repo: "local/fixtures",
      path: `fixtures/who-va/${n}`,
      format: "xml",
      localPath: path.join(root, "fixtures/who-va", n),
    }))
  : manifest.files.filter((f) => !only || f.repo === only);

// Generous: Enketo replays (headless Chrome) dominate the time of forms with survivors.
const FORM_TIMEOUT_MS = 900_000;
const CONCURRENCY = Number(process.env.SCAN_CONCURRENCY ?? 4);

if (process.argv.includes("--worker")) {
  // Child: scan exactly one form, print one JSON line.
  const f = files[Number(process.argv[process.argv.indexOf("--worker") + 1])];
  let rec;
  try {
    rec = await scanForm(f);
  } catch (err) {
    rec = { repo: f.repo, path: f.path, stage: "crash", error: String(err?.message ?? err).slice(0, 200) };
  }
  await closeEnketo().catch(() => {});
  await disposeZ3();
  // Write the result to a file synchronously: piping a large JSON line to stdout and then calling
  // process.exit() can truncate it.
  fs.writeFileSync(process.argv[process.argv.indexOf("--out") + 1], JSON.stringify(rec));
  process.exit(0);
}

const { spawn } = await import("node:child_process");
const resultDir = path.join(here, ".cache", "_results");
fs.mkdirSync(resultDir, { recursive: true });
const runChild = (i) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    const outFile = path.join(resultDir, `${i}.json`);
    fs.rmSync(outFile, { force: true });
    const args = [fileURLToPath(import.meta.url), "--worker", String(i), "--out", outFile, ...(calibrate ? ["--calibrate"] : []), ...(only ? ["--only", only] : [])];
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", () => {});
    const timer = setTimeout(() => child.kill("SIGKILL"), FORM_TIMEOUT_MS);
    child.on("close", () => {
      clearTimeout(timer);
      const f = files[i];
      let rec;
      try {
        rec = JSON.parse(fs.readFileSync(outFile, "utf8"));
      } catch {
        rec = { repo: f.repo, path: f.path, stage: "timeout", error: `no result within ${FORM_TIMEOUT_MS / 1000} s (killed or crashed)` };
      }
      rec.ms = Date.now() - t0;
      resolve(rec);
    });
  });

const results = new Array(files.length);
let next = 0;
let done = 0;
await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, files.length) }, async () => {
    while (next < files.length) {
      const i = next++;
      const rec = await runChild(i);
      results[i] = rec;
      done++;
      const c = rec.candidates ?? [];
      console.log(
        `[${done}/${files.length}] ${rec.repo}/${rec.path} · ${rec.error ? `ERR ${rec.stage}: ${rec.error.split("\n")[0].slice(0, 80)}` : `${rec.outcomes} outcomes, prod-unreachable ${rec.productionUnreachable.length}, sound ${c.filter((x) => x.stage === "sound-unreachable").length}, excluded ${c.filter((x) => x.stage === "excluded").length}, dismissed ${c.filter((x) => x.stage === "dismissed").length}, typos ${rec.typos.length}`} · ${rec.ms} ms`
      );
    }
  })
);


const ok = results.filter((r) => !r.error);
const cands = ok.flatMap((r) => (r.candidates ?? []).map((c) => ({ ...c, repo: r.repo, path: r.path })));
const scorecard = {
  scannedAt: new Date().toISOString(),
  manifestBuiltAt: manifest.builtAt,
  engines: [RXEVAL_LABEL, ODK_LABEL, ENKETO_LABEL],
  selectMultipleCones: process.argv.includes("--exclude-select-multiple") ? "excluded (Wave 1 behaviour)" : "modeled (per-option Booleans)",
  totals: {
    repos: new Set(files.map((f) => f.repo)).size,
    files: files.length,
    formsScanned: ok.length,
    notConverted: results.filter((r) => r.error).length,
    questionsChecked: ok.reduce((n, r) => n + (r.outcomes ?? 0), 0),
    productionUnreachable: cands.length,
    dismissedAsModelArtifact: cands.filter((c) => c.stage === "dismissed").length,
    excluded: cands.filter((c) => c.stage === "excluded").length,
    inheritedFromUnreachableGroup: cands.filter((c) => c.stage === "inherited").length,
    soundUnreachableRoots: cands.filter((c) => c.stage === "sound-unreachable").length,
    soundUnreachableMultiRule: cands.filter((c) => c.stage === "sound-unreachable" && c.musShape?.multiRule).length,
    soundUnreachableCatch22: cands.filter((c) => c.stage === "sound-unreachable" && c.musShape?.catch22).length,
    soundUnreachableWithSelectMultipleInCone: cands.filter((c) => c.stage === "sound-unreachable" && c.selectMultipleInCone?.length).length,
    formsWithSelectMultiple: ok.filter((r) => r.selectMultipleQuestions > 0).length,
    confirmedRealEngines: cands.filter((c) => c.engines?.status?.startsWith("CONFIRMED_REAL_ENGINES")).length,
    confirmedRealEnginesMultiRule: cands.filter((c) => c.engines?.status?.startsWith("CONFIRMED_REAL_ENGINES") && c.musShape?.multiRule).length,
    confirmedRealEnginesCatch22: cands.filter((c) => c.engines?.status?.startsWith("CONFIRMED_REAL_ENGINES") && c.musShape?.catch22).length,
    wave2: (() => {
      const w2 = new Set(manifest.repos.filter((r) => r.wave === 2).map((r) => r.repo));
      const active = new Set(manifest.repos.filter((r) => r.activelyMaintained).map((r) => r.repo));
      const inW2 = (x) => w2.has(x.repo);
      const isActive = (x) => active.has(x.repo);
      return {
        repos: w2.size,
        files: files.filter(inW2).length,
        formsScanned: ok.filter(inW2).length,
        questionsChecked: ok.filter(inW2).reduce((n, r) => n + (r.outcomes ?? 0), 0),
        soundUnreachableRoots: cands.filter((c) => inW2(c) && c.stage === "sound-unreachable").length,
        soundUnreachableCatch22: cands.filter((c) => inW2(c) && c.stage === "sound-unreachable" && c.musShape?.catch22).length,
        activeRepos: active.size,
        activeSoundUnreachableCatch22: cands.filter((c) => isActive(c) && c.stage === "sound-unreachable" && c.musShape?.catch22).length,
      };
    })(),
    typoCandidates: ok.reduce((n, r) => n + (r.typos?.length ?? 0), 0),
  },
  results,
};
fs.writeFileSync(path.join(here, calibrate ? "calibration.json" : "scorecard.json"), JSON.stringify(scorecard, null, 2) + "\n");
console.log("\n" + JSON.stringify(scorecard.totals, null, 2));
