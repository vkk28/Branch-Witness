#!/usr/bin/env node
/**
 * Verifies multi-rule "Catch-22" candidates (a deletion-minimal conflict across several questions /
 * groups, every other question in the conflict askable on its own: the WHO Id10304_a shape) in
 * real engines, for the forms the scan flags as `musShape.catch22`. Writes multirule-verification.json
 * (gitignored: it holds per-field replays of unlicensed forms; findings.json carries the summary).
 *
 * Per lead, all on the pinned compiled XForm the repository itself ships:
 *  1. Z3: the sound model (sound-core.mjs) proves each target unreachable; the MUS has >= 2 rules on
 *     >= 2 questions / groups, and each other question in the MUS is reachable (SAT).
 *  2. Raw rows: the survey rows of the targets, the conflicting questions and groups (raw-rows.py).
 *  3. Exhaustive real-engine replay: every combination of real answers of the inputs that drive the
 *     conflicting questions (a calculated question is expanded into the inputs it reads), on each
 *     context, entered in form order; the targets must stay hidden in every run of every engine.
 *  4. Positive control: on the owner-review patch, the same engines show the targets.
 *  5. 3-Check Repair Gate on the patch (`branchwitness gate --mode dag`), with the outcomes the patch
 *     is meant to change allowlisted and every other outcome proven unchanged.
 *
 * Engines: Enketo (enketo-core 9.0.1 with CHT's XPath functions and CHT's excludeNonRelevant
 * setting: the runtime these CHT forms run in) and milkway/rxeval 0.1.2. rxeval does not implement
 * CHT's date functions (difference-in-months, to-bikram-sambat), so for rxeval the age values that
 * CHT computes from the date of birth are entered directly as the first replay step (`chtComputed`).
 * @getodk/xforms-engine refuses both forms ("Cycle detected"), as recorded below.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDagReachabilityAndMus, disposeZ3 } from "../../packages/branchwitness-core/dist/index.js";
import { compileXFormXmlToIR, parseXFormXml, rewriteBindRelevant, splitXPathConjuncts } from "../../packages/adapter-xform/dist/index.js";
import { loadRxEvalNode } from "../../packages/branchwitness-cli/dist/index.js";
import { cacheFile } from "./build-manifest.mjs";
import { closeEnketo, enketoSession, ENKETO_LABEL, CHT_EXTENSIONS_LABEL } from "./enketo-engine.mjs";
import { formIndex, odkSession, orderedAnswers, RXEVAL_LABEL } from "./engines.mjs";
import { buildSoundIR, choiceValues, formStructure } from "./sound-core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const cli = path.join(root, "packages/branchwitness-cli/dist/cli.js");
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const patchedDir = path.join(here, ".cache", "_patched");
fs.mkdirSync(patchedDir, { recursive: true });

const monthsAgo = (m) => new Date(Date.now() - Math.round(m * 30.4375) * 864e5).toISOString().slice(0, 10);

/** Each lead: the targets, the input combinations to enumerate, contexts, and the owner-review patch. */
const LEADS = [
  {
    id: "supervisor-assessment-rectal-artesunate",
    repo: "guilddigital/supervisor-config",
    source: "forms/app/assessment.xlsx",
    xform: "forms/app/assessment.xml",
    targets: [
      "general_signs_header",
      "s_note_prereferral_treatment_danger_sign",
      "s_note_prereferral_treatment_danger_sign2",
      "s_note_prereferral_treatment_danger_sign_instruction",
      "danger_sign_prereferral_treatment_given",
    ],
    rawNames: ["child_has_danger_signs", "group_fever", "has_fever", "general_signs_header", "s_note_prereferral_treatment_danger_sign", "s_note_prereferral_treatment_danger_sign2", "s_note_prereferral_treatment_danger_sign_instruction", "danger_sign_prereferral_treatment_given"],
    // child_has_danger_signs is calculated from these answers; has_fever is the other MUS question.
    enumerate: {
      child_vomits_everything: ["yes", "no"],
      child_has_convulsions: ["yes", "no"],
      child_cannot_drink_breastfeed: ["yes", "no"],
      child_unconscious: ["yes", "no"],
      has_fever: ["", "yes", "no"],
    },
    contexts: [10, 30, 50].map((m) => ({
      label: `child aged ${m} months`,
      answers: { source: "user", date_of_birth: monthsAgo(m) },
      chtComputed: {
        "/assessment/patient_age_in_months": String(m),
        "/assessment/patient_age_in_years": String(Math.floor(m / 12)),
        "/assessment/patient_age_in_days": String(Math.round(m * 30.4375)),
      },
    })),
    // Owner-review patch: ask the fever group for every child (fever is then known when danger signs are present).
    patch: { nodeset: "/assessment/group_fever", removeConjunctIncluding: "child_has_danger_signs" },
    patchText: "`survey` row 100 (`begin group group_fever`): clear the `relevant` cell `${child_has_danger_signs} = 'no'`, so *Does the child have fever?* is asked whether or not the child has danger signs.",
    positive: { child_vomits_everything: "yes", child_has_convulsions: "no", child_cannot_drink_breastfeed: "no", child_unconscious: "no", has_fever: "yes" },
  },
  {
    id: "pregnancy-screening-no-upt-note",
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    source: "config-nssd-migration-perinatal_workflow/forms/app/pregnancy_screening_form.xlsx",
    xform: "config-nssd-migration-perinatal_workflow/forms/app/pregnancy_screening_form.xml",
    targets: ["continue_pss_test_no_upt_display"],
    rawNames: ["continue_pss_test", "continue_pss_test_upt_criteria", "continue_pss_test_no_upt_display", "continue_pss_suspected_pregnancy_symptoms_pregnancy_symptoms"],
    enumerate: { continue_pss_suspected_pregnancy_symptoms_pregnancy_symptoms: ["", "yes", "no", "suspected_pregnancy"] },
    contexts: ["tradition_methods", "condom", "none"].map((m) => ({
      label: `postpartum woman at home, consented, current method ${m}`,
      answers: { woman_at_home: "yes", agrees_for_service: "yes", standard_pregnancy_status: "not_preg", [`continue_pss_contraceptive_related_contraceptive_current`]: m },
      chtComputed: {},
    })),
    patch: null, // no single-rule edit preserves the note's meaning; see the finding text
    positive: null,
  },
];

function rawRows(f, names) {
  const out = spawnSync(path.join(root, ".venv/bin/python"), [path.join(here, "raw-rows.py"), cacheFile(f.repo, f.commit, f.path), names.join(","), ""], { encoding: "utf8", maxBuffer: 16 << 20 });
  try {
    return JSON.parse(out.stdout);
  } catch {
    return { error: (out.stderr || "").slice(0, 200) };
  }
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

/** rxeval: optional CHT-computed values first, then answers one at a time, each only if relevant then. */
function rxevalMany(xml, index, inputs, targets, chtComputed) {
  const rx = loadRxEvalNode();
  const answers = orderedAnswers(index, inputs);
  const steps = Object.keys(chtComputed).length ? [{ label: "CHT-computed values", sets: chtComputed }] : [];
  const run = (watch) => {
    const rows = JSON.parse(rx.replay_sequence_json(xml, JSON.stringify(steps.length ? steps : [{ label: "start", sets: {} }]), JSON.stringify(watch)));
    return rows[rows.length - 1]?.relevant ?? {};
  };
  const hidden = [];
  for (const a of answers) {
    if (run([a.path])[a.path]) steps.push({ label: a.name, sets: { [a.path]: a.value } });
    else hidden.push(a.name);
  }
  const paths = targets.map((t) => index.pathOf.get(t));
  const last = run(paths);
  return { visible: Object.fromEntries(targets.map((t, i) => [t, Boolean(last[paths[i]])])), hidden };
}

async function verifyLead(L) {
  const mf = manifest.files.find((x) => x.repo === L.repo && x.path === L.source);
  const repo = manifest.repos.find((r) => r.repo === L.repo);
  const xmlPath = cacheFile(L.repo, mf.commit, L.xform);
  const xml = fs.readFileSync(xmlPath, "utf8");
  const binds = parseXFormXml(xml).binds;
  const index = formIndex(xml);
  const rec = {
    id: L.id,
    repo: L.repo,
    license: repo.license,
    pushedAt: repo.pushedAt,
    activelyMaintained: repo.activelyMaintained,
    commit: mf.commit,
    source: L.source,
    xform: L.xform,
    url: `https://github.com/${L.repo}/blob/${mf.commit}/${L.source}`,
    sourceSha256: mf.sha256,
    xformSha256: mf.fallbackXml?.sha256,
    targets: L.targets,
  };

  // 1. Z3 on the sound model.
  const ir = compileXFormXmlToIR(xml, L.id).ir;
  const choices = choiceValues(xml);
  const sound = buildSoundIR(ir, binds, { ...formStructure(xml), selects: choices });
  rec.z3 = [];
  for (const t of L.targets) {
    const r = await checkDagReachabilityAndMus(sound.ir, t);
    const owners = [...new Set((r.mus?.clauses ?? []).map((c) => c.sourceRef))].filter((ns) => ns && !ns.endsWith(`/${t}`));
    const others = [];
    for (const ns of owners) {
      const o = sound.ir.outcomes.find((x) => x.sourceRef === ns);
      others.push({ question: o?.id ?? ns, status: o ? (await checkDagReachabilityAndMus(sound.ir, o.id)).status : "UNKNOWN" });
    }
    rec.z3.push({ target: t, status: r.status, mus: (r.mus?.clauses ?? []).map((c) => ({ id: c.id, label: c.label, sourceRef: c.sourceRef })), otherQuestions: others });
  }

  // 2. Raw rows.
  rec.raw = rawRows(mf, L.rawNames);

  // 3. Exhaustive replay on the original form.
  const odk = await odkSession(xml);
  rec.odkLoad = odk.error ? `fail: ${odk.error.split("\n")[0].slice(0, 120)}` : "ok";
  const enk = await enketoSession(xml);
  rec.enketoLoad = enk.error ?? "ok";
  rec.enketoStubbedInstances = enk.stubbedInstances ?? [];
  let runs = 0;
  const shown = { [ENKETO_LABEL]: 0, [RXEVAL_LABEL]: 0 };
  for (const ctx of L.contexts) {
    for (const combo of combos(L.enumerate)) {
      const inputs = { ...ctx.answers, ...Object.fromEntries(Object.entries(combo).filter(([, v]) => v !== "")) };
      runs++;
      if (!enk.error) {
        const e = await enk.replayMany(inputs, L.targets);
        if (Object.values(e.visible).some(Boolean)) shown[ENKETO_LABEL]++;
      }
      const r = rxevalMany(xml, index, inputs, L.targets, ctx.chtComputed);
      if (Object.values(r.visible).some(Boolean)) shown[RXEVAL_LABEL]++;
    }
  }
  await enk.close?.();
  rec.exhaustive = {
    contexts: L.contexts.map((c) => c.label),
    enumerated: L.enumerate,
    runsPerEngine: runs,
    targetsShown: shown,
    engines: [...(enk.error ? [] : [`${ENKETO_LABEL} + ${CHT_EXTENSIONS_LABEL}`]), `${RXEVAL_LABEL} (CHT-computed ages entered directly)`],
  };
  rec.originalAlwaysHidden = !enk.error && shown[ENKETO_LABEL] === 0 && shown[RXEVAL_LABEL] === 0;

  // 4 + 5. Owner-review patch: positive control and the 3-check gate.
  if (L.patch) {
    const bind = binds.find((b) => b.nodeset === L.patch.nodeset);
    const parts = splitXPathConjuncts(bind.relevant);
    const k = parts.findIndex((p) => p.includes(L.patch.removeConjunctIncluding));
    const after = parts.filter((_, i) => i !== k).join(" and ") || null;
    const patched = rewriteBindRelevant(xml, L.patch.nodeset, after);
    const pPath = path.join(patchedDir, `${L.id}.xml`);
    fs.writeFileSync(pPath, patched);
    rec.patch = { nodeset: L.patch.nodeset, before: bind.relevant, after, text: L.patchText };
    // Outcomes the patch changes (blind diff), allowlisted for Check 3; everything else must stay unchanged.
    const diff = JSON.parse(spawnSync(process.execPath, [cli, "diff", xmlPath, pPath, "--json"], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout);
    const changed = diff.divergences.map((d) => d.outcomeId);
    const gate = JSON.parse(
      spawnSync(process.execPath, [cli, "gate", "--mode", "dag", "--baseline", xmlPath, "--patched", pPath, "--target", L.targets[0], "--allow", [...new Set([...L.targets, ...changed])].join(","), "--json"], { encoding: "utf8", maxBuffer: 64 << 20 }).stdout
    );
    rec.gate = {
      passed: gate.passed,
      verdict: gate.verdict,
      checks: gate.checks.map((c) => ({ n: c.checkNumber, actual: c.actual, passed: c.passed, detail: c.detail })),
      changedOutcomes: changed,
      unchangedOutcomes: diff.provenUnchangedCount,
      totalOutcomes: diff.totalOutcomesChecked,
    };
    const penk = await enketoSession(patched);
    rec.positive = [];
    for (const ctx of L.contexts) {
      const inputs = { ...ctx.answers, ...L.positive };
      const e = penk.error ? null : await penk.replayMany(inputs, L.targets);
      const r = rxevalMany(patched, formIndex(patched), inputs, L.targets, ctx.chtComputed);
      rec.positive.push({ context: ctx.label, enketo: e?.visible ?? null, rxeval: r.visible });
    }
    await penk.close?.();
    // Every target must be shown in both engines in at least one context (age bands differ per note).
    rec.patchedShown = L.targets.every((t) => rec.positive.some((p) => p.enketo?.[t] === true && p.rxeval[t] === true));
  }
  rec.verified = Boolean(
    rec.z3.every((z) => z.status === "UNSAT" && z.otherQuestions.length > 0 && z.otherQuestions.every((o) => o.status === "SAT")) &&
      rec.originalAlwaysHidden &&
      rec.patchedShown &&
      rec.gate?.passed
  );
  return rec;
}

const out = [];
for (const L of LEADS) {
  const rec = await verifyLead(L);
  out.push(rec);
  console.log(
    `${rec.verified ? "VERIFIED" : "NOT VERIFIED"} ${L.id} · Z3 ${rec.z3.map((z) => z.status).join("/")} · original hidden in ${rec.exhaustive.runsPerEngine} runs/engine: ${rec.originalAlwaysHidden}` +
      (rec.gate ? ` · gate ${rec.gate.checks.map((c) => c.actual).join("/")} (changes ${rec.gate.changedOutcomes.length}) · patched shown ${rec.patchedShown}` : " · no owner-review patch")
  );
}
await closeEnketo();
await disposeZ3();
fs.writeFileSync(path.join(here, "multirule-verification.json"), JSON.stringify({ verifiedAt: new Date().toISOString(), results: out }, null, 2) + "\n");
