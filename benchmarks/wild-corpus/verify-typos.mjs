#!/usr/bin/env node
/**
 * Verifies choice-code typo candidates from scorecard.json in real engines and against the raw
 * XLSForm rows: milkway/rxeval plus @getodk/xforms-engine and/or Enketo (enketo-engine.mjs; every
 * engine that loads the form must agree). A candidate is CONFIRMED only when all of these hold:
 *   1. raw .xlsx: the relevance in the survey sheet uses the code, the field is select_one /
 *      select_multiple from a static list (no choice_filter, no or_other), and the choices sheet
 *      has no row with that code in that list;
 *   2. positive control: on the form with ONLY that code replaced by the closest real choice, a Z3
 *      witness shows the question in milkway/rxeval AND @getodk/xforms-engine;
 *   3. negative: on the original form, the same witness with the field set to EVERY real choice
 *      (and blank) leaves the question hidden in both engines.
 * Writes typo-verification.json.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkDagReachabilityAndMus, disposeZ3 } from "../../packages/branchwitness-core/dist/index.js";
import { compileXFormXmlToIR, parseXFormXml, rewriteBindRelevant } from "../../packages/adapter-xform/dist/index.js";
import { convertXlsxToXmlViaRxform } from "../../packages/branchwitness-cli/dist/index.js";
import { cacheFile } from "./build-manifest.mjs";
import { answerValues, odkSession, rxevalReplay, formIndex, withAnswer } from "./engines.mjs";
import { closeEnketo, enketoSession } from "./enketo-engine.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const scorecard = JSON.parse(fs.readFileSync(path.join(here, "scorecard.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const fileOf = (r) => manifest.files.find((f) => f.repo === r.repo && f.path === r.path);

function loadXml(f) {
  const file = cacheFile(f.repo, f.commit, f.path);
  if (f.format === "xml") return fs.readFileSync(file, "utf8");
  try {
    return convertXlsxToXmlViaRxform(file);
  } catch (err) {
    if (!f.fallbackXml) throw err;
    return fs.readFileSync(cacheFile(f.repo, f.commit, f.fallbackXml.path), "utf8");
  }
}

function rawRows(f, names, lists) {
  if (f.format !== "xlsx") return null;
  const out = execFileSync(path.join(root, ".venv/bin/python"), [path.join(here, "raw-rows.py"), cacheFile(f.repo, f.commit, f.path), names.join(","), lists.join(",")], { encoding: "utf8", maxBuffer: 16 << 20 });
  return JSON.parse(out);
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replace the code literal only where it is compared with the field, inside one bind's relevant. */
function patchedRelevant(rel, fieldNodeset, code, replacement) {
  const f = escRe(fieldNodeset);
  const c = escRe(code);
  const res = [
    new RegExp(`(selected\\(\\s*${f}\\s*,\\s*)'${c}'`, "g"),
    new RegExp(`(${f}\\s*!?=\\s*)'${c}'`, "g"),
    new RegExp(`'${c}'(\\s*!?=\\s*${f})`, "g"),
  ];
  let out = rel;
  out = out.replace(res[0], `$1'${replacement}'`).replace(res[1], `$1'${replacement}'`).replace(res[2], `'${replacement}'$1`);
  return out === rel ? null : out;
}

const groups = new Map();
for (const r of scorecard.results) {
  for (const t of r.typos ?? []) {
    const k = `${r.repo}|${r.path}|${t.fieldNodeset}|${t.code}`;
    const g = groups.get(k) ?? { r, t, questions: new Set(), affected: new Set() };
    g.questions.add(t.nodeset);
    for (const a of t.unreachableBecauseOfTypo ?? []) g.affected.add(a);
    groups.set(k, g);
  }
}

const odkCache = new Map();
const enkCache = new Map();
const enk = async (key, xml) => {
  if (!enkCache.has(key)) enkCache.set(key, await enketoSession(xml).catch((err) => ({ error: String(err.message ?? err) })));
  return enkCache.get(key);
};
const results = [];
for (const { r, t, questions, affected } of groups.values()) {
  if (affected.size === 0) continue; // a dead branch with no question impact: lower value, not verified here
  const f = fileOf(r);
  const rec = { repo: r.repo, path: r.path, url: f.url, commit: f.commit, sha256: f.sha256, field: t.field, fieldNodeset: t.fieldNodeset, code: t.code, closest: t.closest, choices: t.choices, questions: [...questions], unreachableQuestions: [...affected], checks: {} };
  try {
    const xml = loadXml(f);
    const binds = parseXFormXml(xml).binds;
    // 1. Raw XLSForm rows.
    const fieldShort = t.fieldNodeset.split("/").pop();
    const qShorts = [...questions].map((q) => q.split("/").pop());
    // cht-conf compiles an unnamed note on survey row N as generated_note_name_N.
    const rowSel = (q) => (/^generated_note_name_(\d+)$/.test(q) ? `#${q.match(/\d+$/)[0]}` : q);
    const raw0 = rawRows(f, [fieldShort, ...qShorts.map(rowSel)], []);
    const fieldRow = raw0?.survey?.find((s) => s.name === fieldShort);
    const listName = fieldRow?.type?.match(/^select_(?:one|multiple)\s+(\S+)/)?.[1];
    const raw = listName ? rawRows(f, [fieldShort, ...qShorts.map(rowSel)], [listName]) : raw0;
    const listCodes = (raw?.choices ?? []).filter((c) => c.list_name === listName).map((c) => c.name);
    const relRows = (raw?.survey ?? []).filter((s) => qShorts.some((q) => q === s.name || rowSel(q) === `#${s.row}`));
    rec.raw = { fieldRow, listName, listCodes, relevanceRows: relRows.map((s) => ({ row: s.row, name: s.name, relevance: s.relevance })), choiceRows: raw?.choices ?? [] };
    rec.checks.raw =
      f.format !== "xlsx"
        ? "n/a (repo ships only a compiled XForm)"
        : Boolean(fieldRow && listName && !/or_other/.test(fieldRow.type) && listCodes.length > 0 && !listCodes.includes(t.code) && relRows.some((s) => s.relevance.includes(t.code)))
          ? "pass"
          : "fail";
    // 2 + 3. Engines, per affected question (cap 3).
    const ir = compileXFormXmlToIR(xml, f.path).ir;
    const per = [];
    let odk = odkCache.get(f.sha256);
    if (!odk) {
      odk = await odkSession(xml);
      odkCache.set(f.sha256, odk);
    }
    rec.checks.odkLoad = odk.error ? `fail: ${odk.error.split("\n")[0].slice(0, 120)}` : "pass";
    const enkOrig = await enk(f.sha256, xml);
    rec.checks.enketoLoad = enkOrig.error ? `fail: ${enkOrig.error.slice(0, 120)}` : "pass";
    for (const qn of [...questions].slice(0, 3)) {
      const bind = binds.find((b) => b.nodeset === qn);
      const target = bind?.shortName;
      const newRel = bind?.relevant ? patchedRelevant(bind.relevant, t.fieldNodeset, t.code, t.closest) : null;
      if (!target || !newRel) {
        per.push({ question: qn, status: "skipped: code not in this bind's relevant" });
        continue;
      }
      const patchedXml = rewriteBindRelevant(xml, qn, newRel);
      const pir = compileXFormXmlToIR(patchedXml, f.path).ir;
      const reach = await checkDagReachabilityAndMus(pir, target);
      if (reach.status !== "SAT") {
        per.push({ question: qn, status: "positive control: still unreachable after fixing the code (other cause)" });
        continue;
      }
      const w = Object.fromEntries(Object.entries(reach.minimizedInputs ?? {}).map(([k, v]) => [k, v]));
      const pOdk = odk.error ? null : await odkSession(patchedXml);
      const posRx = rxevalReplay(patchedXml, w, target, formIndex(patchedXml));
      const posOd = pOdk && !pOdk.error ? pOdk.replay(w, target) : null;
      const pEnk = enkOrig.error ? null : await enketoSession(patchedXml).catch(() => null);
      const posEn = pEnk && !pEnk.error ? await pEnk.replay(w, target) : null;
      await pEnk?.close?.();
      const negatives = [];
      const kind = parseXFormXml(xml).selects[t.fieldNodeset]?.kind;
      for (const c of answerValues(kind, t.choices)) {
        const wi = withAnswer(w, t.field, c);
        negatives.push({
          value: c,
          rxeval: rxevalReplay(xml, wi, target, formIndex(xml)).targetVisible,
          odk: odk.error ? null : odk.replay(wi, target).targetVisible,
          enketo: enkOrig.error ? null : (await enkOrig.replay(wi, target)).targetVisible,
        });
      }
      per.push({
        question: qn,
        witness: w,
        patchedRelevant: newRel,
        originalRelevant: bind.relevant,
        positive: { rxeval: posRx.targetVisible, odk: posOd?.targetVisible ?? null, enketo: posEn?.targetVisible ?? null },
        negatives,
        status:
          posRx.targetVisible &&
          (posOd || posEn) &&
          (!posOd || posOd.targetVisible === true) &&
          (!posEn || posEn.targetVisible === true) &&
          negatives.every((n) => n.rxeval === false && n.odk !== true && n.enketo !== true)
            ? "confirmed"
            : posRx.targetVisible && !posOd && !posEn && negatives.every((n) => n.rxeval === false)
              ? "rxeval-only"
              : "not confirmed",
      });
    }
    rec.perQuestion = per;
    const confirmed = per.filter((p) => p.status === "confirmed").length;
    rec.status =
      rec.checks.raw === "fail"
        ? "REJECTED_RAW_ROWS"
        : confirmed > 0 && rec.checks.raw === "pass"
          ? "CONFIRMED_REAL_ENGINES_AND_RAW_ROWS"
          : confirmed > 0
            ? "CONFIRMED_REAL_ENGINES_COMPILED_XML_ONLY"
            : per.some((p) => p.status === "rxeval-only")
              ? "RXEVAL_ONLY_NO_SECOND_ENGINE_LOADED"
              : "NOT_CONFIRMED";
  } catch (err) {
    rec.status = "ERROR";
    rec.error = String(err?.message ?? err).slice(0, 200);
  }
  results.push(rec);
  console.log(`${rec.status.padEnd(38)} ${r.repo} ${r.path.split("/").pop()} ${t.field} '${t.code}' (-> '${t.closest}') affects ${affected.size}`);
}
for (const s of enkCache.values()) await s.close?.();
await closeEnketo();
await disposeZ3();
fs.writeFileSync(path.join(here, "typo-verification.json"), JSON.stringify({ verifiedAt: new Date().toISOString(), results }, null, 2) + "\n");
const tally = results.reduce((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
console.log(JSON.stringify(tally));
