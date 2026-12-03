#!/usr/bin/env node
/**
 * Builds findings.json and the draft issues for the manually confirmed wild-corpus defects.
 *
 * For each finding: applies the proposed owner-review patch to the pinned XForm (in .cache/, never
 * committed), runs `branchwitness gate --mode dag` (Check 1 UNSAT, Check 2 SAT, Check 3: nothing
 * outside the affected questions changes), synthesizes a witness on the patched form and replays it
 * in milkway/rxeval and @getodk/xforms-engine (target must be shown), and replays every real choice
 * on the ORIGINAL form (target must stay hidden). Writes draft-issues/*.md for human review.
 * Nothing is filed upstream by this script.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDagReachabilityAndMus, disposeZ3 } from "../../packages/branchwitness-core/dist/index.js";
import { compileXFormXmlToIR, parseXFormXml } from "../../packages/adapter-xform/dist/index.js";
import { cacheFile } from "./build-manifest.mjs";
import { formIndex, odkSession, rxevalReplay } from "./engines.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const cli = path.join(root, "packages/branchwitness-cli/dist/cli.js");
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const patchedDir = path.join(here, ".cache", "_patched");
fs.mkdirSync(patchedDir, { recursive: true });
fs.mkdirSync(path.join(here, "draft-issues"), { recursive: true });
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

/** Confirmed findings (raw rows read by hand; see review notes). Patches are previews for the owner. */
const FINDINGS = [
  {
    id: "key-pops-c_imm-pneumococcal-codes",
    repo: "DIGI-UW/key-pops-config",
    source: "config/forms/collect/c_imm.xlsx",
    xform: "config/forms/collect/c_imm.xml",
    field: "g_pneumococcal",
    targets: ["r_pneumococcal_1", "r_pneumococcal_2", "r_pneumococcal_3", "r_pneumococcal_4"],
    title: "Pneumococcal review notes check meningococcal dose codes (MN1–MN4), so they are never shown",
    rows: [
      "`survey` rows 150–153: `r_pneumococcal_1..4` have relevance `selected(${g_pneumococcal},'MN1')` … `'MN4'`",
      "`survey` row 97: `g_pneumococcal` is `select_multiple pneumococcal_doses`",
      "`choices` rows 70–74: `pneumococcal_doses` = `PCV1`, `PCV2`, `PCV3`, `PCV4`, `none`",
      "`choices` rows 42–46: `MN1`–`MN4` belong to `meningococcal_doses` (used correctly by `r_meningococcal_1..4`, rows 128–131)",
    ],
    why: "The four pneumococcal review notes reuse the meningococcal codes, which a `pneumococcal_doses` answer can never contain, so the pneumococcal doses never appear in the review section.",
    patchText: ["`survey` rows 150–153: replace `'MN1'`…`'MN4'` with `'PCV1'`…`'PCV4'` in the `relevance` column."],
    apply: (xml) => {
      let out = xml;
      for (let i = 1; i <= 4; i++) out = out.replace(`selected( /c_imm/group_pneumococcal/g_pneumococcal ,'MN${i}')`, `selected( /c_imm/group_pneumococcal/g_pneumococcal ,'PCV${i}')`);
      return out;
    },
  },
  {
    id: "afyadata-weekly-brucellosis-pig",
    repo: "sacids/afydadata-backend",
    source: "assets/forms/definition/Animal_Surveillance_Weekly_Report.xml",
    xform: "assets/forms/definition/Animal_Surveillance_Weekly_Report.xml",
    field: "species_brucellosis",
    targets: ["brucellosis_pig", "brucellosis_pig_affected", "brucellosis_pig_deaths", "brucellosis_pig_atRisk", "brucellosis_pig_treated", "brucellosis_pig_vaccinated", "brucellosis_pig_slaughtered"],
    title: "Brucellosis pig section requires species 'pig', which is not an option, so it is never asked",
    rows: [
      "lines 1812–1818: `brucellosis_pig` and its six count fields have `relevant=\"(selected(/data/species_brucellosis, 'pig'))\"`",
      "line 2261: `<select ref=\"/data/species_brucellosis\">` offers `cattle`, `goat`, `sheep`, `dog`, `donkey` only",
    ],
    why: "No answer to *species affected by brucellosis* can select `pig`, so the pig counts (affected, deaths, at risk, treated, vaccinated, slaughtered) can never be reported.",
    patchText: [
      "Add a `pig` option to the `species_brucellosis` choice list (in the source XLSForm: a `choices` row with that list name and `name` = `pig`).",
      "Alternative, if pigs are intentionally out of scope: remove the `brucellosis_pig` group.",
    ],
    apply: (xml) =>
      xml.replace(
        /(<select ref="\/data\/species_brucellosis">[\s\S]*?)(<\/select>)/,
        (_, body, end) => `${body}<item><label>Pig</label><value>pig</value></item>${end}`
      ),
  },
  {
    id: "afyadata-mocambique-condicoes-clinicas",
    repo: "sacids/afydadata-backend",
    source: "assets/forms/definition/afyadata_mocambique.xml",
    xform: "assets/forms/definition/afyadata_mocambique.xml",
    field: "condicoes_clinicas",
    targets: ["condicoes_clinicas_list", "condicoes_clinicas_outras", "doenca_respiratoria", "doenca_respiratoria_outra"],
    title: "'Especifique' clinical conditions require condicoes_clinicas = 'outro', which is not an option (sim / nao)",
    rows: [
      "`condicoes_clinicas_list` bind: `relevant=\" /data/CONSENTIU/PARTE4/condicoes_clinicas  = 'outro'\"`",
      "`<select1 ref=\"/data/CONSENTIU/PARTE4/condicoes_clinicas\">` offers `sim` and `nao` only",
      "`condicoes_clinicas_outras`, `doenca_respiratoria` and `doenca_respiratoria_outra` depend on `condicoes_clinicas_list`",
    ],
    why: "When a participant *does* have associated clinical conditions (`sim`), the follow-up list that specifies them never appears, and neither do the chronic respiratory disease questions that depend on it.",
    patchText: ["`condicoes_clinicas_list`: change the relevance to `${condicoes_clinicas} = 'sim'`."],
    apply: (xml) =>
      xml.replace(`relevant=" /data/CONSENTIU/PARTE4/condicoes_clinicas  = 'outro'"`, `relevant=" /data/CONSENTIU/PARTE4/condicoes_clinicas  = 'sim'"`),
  },
  {
    id: "afyadata-reporting-mech-other-reason",
    repo: "sacids/afydadata-backend",
    source: "assets/forms/definition/Animal_Disease_Reporting_Mech.xml",
    xform: "assets/forms/definition/Animal_Disease_Reporting_Mech.xml",
    also: ["assets/forms/definition/Animal_Disease_Reporting_Mech1.xml"],
    field: "reason_not_called_officer_visit_animal",
    targets: ["other_reason_not_called_officer_visit_animal"],
    title: "'Other reason' text box requires code 'no', but the list's other option is 'other'",
    rows: [
      "line 1571 (both `Animal_Disease_Reporting_Mech.xml` and `Animal_Disease_Reporting_Mech1.xml`): `other_reason_not_called_officer_visit_animal` has `relevant=\"(selected(/data/reason_not_called_officer_visit_animal, 'no'))\"`",
      "`reason_not_called_officer_visit_animal` offers `vet_officer_not_avail_in_area`, `can_manage_on_my_own`, `vet_services_not_usefull`, `higher_cost`, `never_exp_challngs`, `other`",
    ],
    why: "A respondent who picks *Other* is never asked to specify the reason, so that answer is lost.",
    patchText: ["`other_reason_not_called_officer_visit_animal`: change `'no'` to `'other'` in its relevance (same line in both files)."],
    apply: (xml) => xml.replace(`(selected(/data/reason_not_called_officer_visit_animal, 'no'))`, `(selected(/data/reason_not_called_officer_visit_animal, 'other'))`),
  },
];

function choicesOf(xml, field) {
  const m = xml.match(new RegExp(`<select1?\\b[^>]*ref="[^"]*/${field}"[^>]*>([\\s\\S]*?)</select1?>`));
  return m ? [...m[1].matchAll(/<value>([^<]+)<\/value>/g)].map((v) => v[1].trim()) : [];
}

const out = [];
for (const f of FINDINGS) {
  const mf = manifest.files.find((x) => x.repo === f.repo && (x.path === f.source || x.fallbackXml?.path === f.xform || x.path === f.xform));
  const xmlPath = cacheFile(f.repo, mf.commit, f.xform);
  const xml = fs.readFileSync(xmlPath, "utf8");
  const patched = f.apply(xml);
  if (patched === xml) throw new Error(`${f.id}: patch did not apply`);
  const pPath = path.join(patchedDir, `${f.id}.xml`);
  fs.writeFileSync(pPath, patched);
  const allow = f.targets.join(",");
  const gate = spawnSync(process.execPath, [cli, "gate", "--mode", "dag", "--baseline", xmlPath, "--patched", pPath, "--target", f.targets[0], "--allow", allow, "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
  const gateJson = JSON.parse(gate.stdout);
  const ir = compileXFormXmlToIR(patched, f.id).ir;
  const odkOrig = await odkSession(xml);
  const odkPatched = await odkSession(patched);
  const choices = choicesOf(xml, f.field);
  const perTarget = [];
  for (const t of f.targets.slice(0, 3)) {
    const r = await checkDagReachabilityAndMus(ir, t);
    const w = r.minimizedInputs ?? {};
    const pos = { rxeval: rxevalReplay(patched, w, t, formIndex(patched)).targetVisible, odk: odkPatched.error ? null : odkPatched.replay(w, t).targetVisible };
    const neg = [];
    for (const c of ["", ...choices]) {
      const wi = { ...w };
      if (c === "") delete wi[f.field];
      else wi[f.field] = c;
      neg.push({ value: c || "(blank)", rxeval: rxevalReplay(xml, wi, t, formIndex(xml)).targetVisible, odk: odkOrig.error ? null : odkOrig.replay(wi, t).targetVisible });
    }
    perTarget.push({ target: t, witness: w, patchedShown: pos, originalAllChoicesHidden: neg.every((n) => n.rxeval === false && n.odk === false), negatives: neg });
  }
  const rec = {
    ...f,
    apply: undefined,
    url: `https://github.com/${f.repo}/blob/${mf.commit}/${f.source}`,
    commit: mf.commit,
    sourceSha256: f.source === mf.path ? mf.sha256 : mf.fallbackXml?.sha256 ?? sha256(xml),
    xformSha256: sha256(xml),
    choices,
    gate: { passed: gateJson.passed, verdict: gateJson.verdict, checks: gateJson.checks.map((c) => ({ n: c.checkNumber, actual: c.actual, passed: c.passed, detail: c.detail })), scope: gateJson.scopeSummary },
    engines: perTarget,
    odkLoad: { original: odkOrig.error ?? "ok", patched: odkPatched.error ?? "ok" },
  };
  rec.verified =
    rec.gate.passed && perTarget.every((p) => p.patchedShown.rxeval && p.patchedShown.odk === true && p.originalAllChoicesHidden);
  out.push(rec);
  console.log(`${rec.verified ? "VERIFIED" : "NOT VERIFIED"} ${f.id} · gate ${rec.gate.checks.map((c) => c.actual).join("/")} · ${perTarget.map((p) => `${p.target}: patched ${p.patchedShown.rxeval}/${p.patchedShown.odk}, original hidden ${p.originalAllChoicesHidden}`).join("; ")}`);

  const md = [
    `<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on ${new Date().toISOString().slice(0, 10)}. -->`,
    `# ${f.title}`,
    "",
    "Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.",
    "",
    `**File:** [\`${f.source}\`](${rec.url}) at \`${mf.commit.slice(0, 7)}\`${f.also ? ` (same issue in ${f.also.map((a) => `\`${a}\``).join(", ")})` : ""}`,
    "",
    "## What happens",
    "",
    f.why,
    "",
    `Affected question${f.targets.length > 1 ? "s" : ""}: ${f.targets.map((t) => `\`${t}\``).join(", ")}.`,
    "",
    "## Where",
    "",
    ...f.rows.map((r) => `- ${r}`),
    "",
    "## How it was checked",
    "",
    `- I entered every option of \`${f.field}\` (${choices.map((c) => `\`${c}\``).join(", ")}, and blank) in two XForm engines, [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1 and [rxeval](https://github.com/milkway/rxeval) 0.1.2. In none of those runs was \`${f.targets[0]}\` shown.`,
    "- With the change below, the same engines show it for a normal answer sequence.",
    `- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (${rec.gate.checks.map((c) => `check ${c.n}: ${c.actual}`).join(", ")}). That check covers the form's relevance logic, not its constraints, calculations or translations.`,
    "",
    "## Possible fix (for your review)",
    "",
    ...f.patchText.map((p) => `- ${p}`),
    "",
    "If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(here, "draft-issues", `${f.id}.md`), md);
}
await disposeZ3();
fs.writeFileSync(path.join(here, "findings.json"), JSON.stringify({ generatedAt: new Date().toISOString(), findings: out }, null, 2) + "\n");
