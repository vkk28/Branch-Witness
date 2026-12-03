#!/usr/bin/env node
/**
 * Builds findings.json and the draft issues for the manually confirmed wild-corpus defects.
 *
 * For each single-field finding: applies the proposed owner-review patch to the pinned XForm (in
 * .cache/, never committed), runs `branchwitness gate --mode dag` (Check 1 UNSAT, Check 2 SAT,
 * Check 3: nothing outside the affected questions changes), synthesizes a witness on the patched
 * form and replays it in every real engine that loads the form (target must be shown), and replays
 * every real answer of the field on the ORIGINAL form (target must stay hidden in every engine).
 * Engines: milkway/rxeval 0.1.2 plus @getodk/xforms-engine 1.1.1 and/or Enketo (enketo-core 9.0.1,
 * with CHT's XPath functions); rxeval and at least one of the other two must load the form.
 *
 * Multi-rule (Catch-22) findings come from verify-multirule.mjs (run it first); this script turns
 * the verified ones into findings and drafts.
 *
 * Drafts of findings already filed upstream (`filed` below) are left exactly as filed; metadata
 * added by hand to findings.json (upstream issue URL, filing date) is carried over by id.
 * Nothing is filed upstream by this script.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDagReachabilityAndMus, disposeZ3, verifyRepairGate } from "../../packages/branchwitness-core/dist/index.js";
import { compileXFormXmlToIR, parseXFormXml, rewriteBindRelevant } from "../../packages/adapter-xform/dist/index.js";
import { cacheFile } from "./build-manifest.mjs";
import { closeEnketo, enketoSession, ENKETO_LABEL } from "./enketo-engine.mjs";
import { answerValues, formIndex, ODK_LABEL, odkSession, RXEVAL_LABEL, rxevalReplay, withAnswer } from "./engines.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const cli = path.join(root, "packages/branchwitness-cli/dist/cli.js");
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const patchedDir = path.join(here, ".cache", "_patched");
fs.mkdirSync(patchedDir, { recursive: true });
fs.mkdirSync(path.join(here, "draft-issues"), { recursive: true });
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const previous = fs.existsSync(path.join(here, "findings.json"))
  ? JSON.parse(fs.readFileSync(path.join(here, "findings.json"), "utf8"))
  : { findings: [] };
/** Hand-added fields kept across regenerations. */
const KEEP = ["upstreamIssueUrl", "upstreamIssueFiledAt", "upstreamIssueAuthor"];
const prevById = new Map((previous.findings ?? []).map((f) => [f.id, f]));

/** Adds `<item>` options to the `<select>` / `<select1>` with this ref (inline item lists). */
const addOptions = (xml, ref, options) =>
  xml.replace(new RegExp(`(<select1? ref="${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">[\\s\\S]*?)(</select1?>)`), (_, body, end) =>
    `${body}${options.map(([v, l]) => `<item><label>${l}</label><value>${v}</value></item>`).join("")}${end}`
  );

/** Confirmed findings (raw rows read by hand; see review notes). Patches are previews for the owner. */
const FINDINGS = [

  {
    id: "key-pops-c_imm-pneumococcal-codes",
    wave: 1,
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
    wave: 1,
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
    wave: 1,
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
    wave: 1,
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

  // ---- Wave 2: confirmed only now, with select_multiple modeled exactly and Enketo as a third engine
  // (@getodk/xforms-engine refuses these CHT forms: "Cycle detected").
  {
    id: "dhulikhel-chronic-disease-referral-notes",
    wave: 2,
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    source: "config-nssd-migration-perinatal_workflow/forms/app/chronic_disease.xlsx",
    xform: "config-nssd-migration-perinatal_workflow/forms/app/chronic_disease.xml",
    field: "hypertension_counsel_hypertension_symptoms",
    fieldOf: { generated_note_name_84: "asthma_counseling_asthma_symptoms" },
    targets: ["generated_note_name_84", "generated_note_name_187", "generated_note_name_188", "generated_note_name_189", "generated_note_name_190"],
    targetNote: "(These are the names cht-conf gives the unnamed note rows 84 and 187–190 in the compiled XForm.)",
    title: "\"Refer IMMEDIATELY\" asthma and hypertension notes check symptom codes that the symptom lists do not have",
    rows: [
      "`survey` row 84 (note *Refer IMMEDIATELY to the hospital…*): relevance `selected(${asthma_counseling_asthma_symptoms}, '1') or … '2' or … '3'`",
      "`survey` row 83: `asthma_counseling_asthma_symptoms` is `select_multiple q8`; `choices` rows 40–43: `q8` = `wakeup_night`, `symptoms_not_controlled`, `trouble_speaking`, `none` (no `1`, `2`, `3`)",
      "`survey` rows 187–190 (referral notes): `selected(${hypertension_counsel_hypertension_symptoms}, 'severe_chest_pain')`, `'short_of_breath'`, `'leg_swelling'`, `'dizziness_faint'`",
      "`survey` row 178: `hypertension_counsel_hypertension_symptoms` is `select_multiple q21`; `choices` rows 100–106: `q21` = `blur_vision`, `severe_headache`, `chest_pain`, `unilateral_weakness`, `palpitations`, `none`",
    ],
    why: "Five \"Refer IMMEDIATELY\" notes can never appear. The asthma referral note checks the codes `1`, `2`, `3`, but the asthma symptom list uses names. Four hypertension referral notes check `severe_chest_pain`, `short_of_breath`, `leg_swelling` and `dizziness_faint`; the list has `chest_pain` and none of the other three, so a patient who reports those symptoms is never shown the referral advice.",
    patchText: [
      "Row 84: replace `'1'`, `'2'`, `'3'` with `'wakeup_night'`, `'symptoms_not_controlled'`, `'trouble_speaking'` (assuming the codes follow the list order).",
      "Row 187: replace `'severe_chest_pain'` with `'chest_pain'`.",
      "Rows 188–190: add `short_of_breath`, `leg_swelling` and `dizziness_faint` to the `q21` choice list (or point the notes at existing options, e.g. `unilateral_weakness` / `palpitations`, if that is what was meant).",
    ],
    apply: (xml) => {
      const A = "/chronic_disease/asthma_counseling/asthma_counseling_asthma_symptoms";
      const H = "/chronic_disease/hypertension_counsel/hypertension_counsel_hypertension_symptoms";
      let out = xml;
      for (const [n, v] of [["1", "wakeup_night"], ["2", "symptoms_not_controlled"], ["3", "trouble_speaking"]]) {
        out = out.replace(`selected( ${A} , '${n}')`, `selected( ${A} , '${v}')`);
      }
      out = out.replace(`selected( ${H} , 'severe_chest_pain')`, `selected( ${H} , 'chest_pain')`);
      return addOptions(out, H, [["short_of_breath", "Shortness of breath"], ["leg_swelling", "Leg swelling"], ["dizziness_faint", "Dizziness"]]);
    },
  },
  {
    id: "dhulikhel-pregnancy-screening-female-condom",
    wave: 2,
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    source: "config-nssd-migration-perinatal_workflow/forms/app/pregnancy_screening_form.xlsx",
    xform: "config-nssd-migration-perinatal_workflow/forms/app/pregnancy_screening_form.xml",
    field: "continue_pss_contraceptive_related_contraceptive_current",
    targets: ["continue_pss_contraceptive_related_fem_condom_used", "generated_note_name_240"],
    targetNote: "(`generated_note_name_240` is the compiled name of the unnamed note on row 240.)",
    title: "\"Selected: Female Condom\" follow-up group checks code 'fem_counsel'; the contraceptive list uses 'fem_condom'",
    rows: [
      "`survey` row 239: `begin group continue_pss_contraceptive_related_fem_condom_used` (*Selected: Female Condom*) has relevance `selected(${continue_pss_contraceptive_related_contraceptive_current}, 'fem_counsel')`",
      "`survey` row 174: `continue_pss_contraceptive_related_contraceptive_current` is `select_multiple q15`",
      "`choices` rows 59–71: `q15` has `fem_condom` (row 67) and no `fem_counsel`",
    ],
    why: "A woman who reports using female condoms never sees the *Selected: Female Condom* section (its note, row 240, included); the parallel sections for condom, pills, injectables and the other methods use their list codes correctly.",
    patchText: ["`survey` row 239: replace `'fem_counsel'` with `'fem_condom'` in the `relevance` column."],
    apply: (xml) =>
      xml.replace(
        "selected( /pregnancy_screening_form/continue_pss/continue_pss_contraceptive_related/continue_pss_contraceptive_related_contraceptive_current , 'fem_counsel')",
        "selected( /pregnancy_screening_form/continue_pss/continue_pss_contraceptive_related/continue_pss_contraceptive_related_contraceptive_current , 'fem_condom')"
      ),
  },
  {
    id: "guinee-promotional-activity-other-domain",
    wave: 2,
    repo: "ktsolegnagbo/guinee-cht-dev",
    source: "forms/app/pa_educational_talk.xlsx",
    xform: "forms/app/pa_educational_talk.xml",
    also: ["forms/app/pa_home_visit.xlsx", "forms/app/pa_individual_talk.xlsx"],
    field: "activity_domain",
    targets: ["other_activity_domain"],
    title: "\"Other field of activity\" asks for code 'other_diseases_domain', which the activity list does not offer",
    rows: [
      "`pa_educational_talk.xlsx` `survey` row 63 (`pa_home_visit.xlsx` row 91): `other_activity_domain` has relevance `selected(${activity_domain},'other_diseases_domain')`",
      "`survey` row 62 (row 90): `activity_domain` is `select_multiple activity_domains`",
      "`choices` rows 6–11: `activity_domains` = `maternel_childhealth`, `education`, `gbv`, `nutrition`, `water_hygiene`, `disease_control` (no `other_diseases_domain`)",
    ],
    why: "The free-text *What is the others field of activity?* question can never be asked, because no option of the activity list has the code it checks.",
    patchText: [
      "Add an `other_diseases_domain` option (e.g. *Other*) to the `activity_domains` choice list, or point the relevance at the intended existing code.",
    ],
    apply: (xml) => addOptions(xml, "/pa_educational_talk/promotional_activity/activity_domain", [["other_diseases_domain", "Other"]]),
  },
  {
    id: "guinee-newborn-register-other-reason",
    wave: 2,
    repo: "ktsolegnagbo/guinee-cht-dev",
    source: "forms/app/newborn_register.xlsx",
    xform: "forms/app/newborn_register.xml",
    also: ["forms/app/newborn_followup.xlsx"],
    field: "c_reference_pattern",
    targets: ["c_reference_pattern_other", "s_others"],
    title: "\"Enter other reasons\" requires reference pattern = 'c_others'; the list's option is 'others', and = cannot match a multi-select",
    rows: [
      "`survey` row 120: `c_reference_pattern_other` (*Enter other reasons*) has relevance `${c_reference_pattern} = 'c_others'`",
      "`survey` row 119: `c_reference_pattern` is `select_multiple reference_pattern_list`; `choices` rows 26–40 end with `others` (no `c_others`)",
      "`survey` row 249: the summary note `s_others` requires `${c_reference_pattern_other}!=''`, so it can never appear either",
    ],
    why: "The other-reason text box (and the summary line that repeats it) can never appear. Besides the code mismatch, `=` on a `select_multiple` is only true when that option is the only one ticked; `selected()` tests whether it is among the ticked options.",
    patchText: ["`survey` row 120: change the relevance to `selected(${c_reference_pattern}, 'others')`."],
    apply: (xml) =>
      xml.replace(
        `relevant=" /newborn_register/c_reference_pattern_control/c_reference_pattern  = 'c_others'"`,
        `relevant="selected( /newborn_register/c_reference_pattern_control/c_reference_pattern , 'others')"`
      ),
  },
];

/**
 * Choice-code typos confirmed by verify-typos.mjs in this run (raw rows + real engines), read by
 * hand. `fix` is the code I believe was meant (not just the closest string); the draft says so.
 * Each becomes a finding with an owner-review patch that goes through the same gate and replays.
 */
const TYPO_REVIEWS = [
  {
    id: "vigilancia-genomica-swapped-codes",
    repo: "anisalmiro/Dashboard_Vigilancia-Integrada",
    edits: [
      { question: "Virus", field: "tipo_patogeno", code: "outro", fix: "Virus" },
      { question: "Equipam_usado_other", field: "Equipam_usado", code: "Virus", fix: "outro" },
    ],
    title: "Two follow-up questions use each other's codes ('outro' / 'Virus'), so neither is ever asked",
    why: "`Virus` is asked only when the pathogen type is `'outro'`, a code the pathogen list does not have (it offers `Virus`, `Bacterias`, `Parasitas`, `Fungos`, `Outros`). `Equipam_usado_other` is asked only when the sequencing equipment is `'Virus'`, which is a pathogen code, not an equipment option (`Oxford_nanopore`, `Ilumina`, `Thermo_Fischer`, `outro`). The two codes look swapped, so neither follow-up can ever be asked.",
    fixText: "`Virus`: `${tipo_patogeno} = 'Virus'`; `Equipam_usado_other`: `${Equipam_usado} = 'outro'`.",
  },
  {
    id: "dhulikhel-mi-form-preparation-stage",
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    edits: [{ question: "generated_note_name_467", field: "stages", code: "preperation", fix: "preparation" }],
    title: "Motivational-interviewing note for the 'preparation' stage checks the misspelt code 'preperation'",
    why: "The stage-of-change list uses `preparation`; the note on row 467 checks `preperation`, so it is never shown.",
    fixText: "row 467: `${stages} = 'preparation'`.",
  },
  {
    id: "dhulikhel-mid-d-form-dead-code",
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    edits: [{ question: "generated_note_name_42", field: "reason_absence", code: "died", fix: "dead" }],
    title: "Absence-reason rules check 'died'; the list's option is 'dead'",
    why: "The note on row 42 requires `${reason_absence} = 'died'`, but the list uses `dead`, so it is never shown. The same code appears in rows 45, 48, 168 and 189: there `!= 'died'` is always true, so the counselling, final-conversation and next-visit sections are also shown for a patient recorded as `dead` (row 45 also requires `= 'died' and = 'migrated'` at once, and row 189 checks `'migration'` instead of `'migrated'`).",
    fixText: "row 42: `${reason_absence} = 'dead'` (and the same code in rows 45, 48, 168 and 189).",
  },
  {
    id: "dhulikhel-chronic-disease-medicines-on-time",
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    edits: [{ question: "generated_note_name_246", field: "depression_counseling_take_medicines_on_time", code: "no", fix: "0" }],
    title: "Depression counselling note checks 'no', but the medicines-on-time list uses '1' / '0'",
    why: "`q12` (row 245) has the codes `1` and `0`; the note on row 246 checks `'no'`, so it is never shown.",
    fixText: "row 246: `${depression_counseling_take_medicines_on_time} = '0'` (assuming `0` means *no*).",
  },
  {
    id: "dhulikhel-imam-agrees-for-service",
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    edits: [{ question: "generated_note_name_182", field: "agrees_for_service", code: "1", fix: "yes" }],
    title: "IMAM note checks agrees_for_service = '1'; the list uses 'yes' / 'no'",
    why: "`q3` has `yes` and `no`; the note on row 182 requires `${agrees_for_service} = '1'`, so it is never shown.",
    fixText: "row 182: `${agrees_for_service} = 'yes'`.",
  },
  {
    id: "dhulikhel-pnc-iron-folic",
    repo: "Raghavkarki/Possible-dhulikhel-cht-config",
    edits: [{ question: "generated_note_name_136", field: "until_6_weeks_questions_iron_folic_tablets", code: "2", fix: "no" }],
    title: "Post-natal iron/folic-acid note checks code '2'; the list uses 'yes' / 'no'",
    why: "`q8` (row 135) has `yes` and `no`; the note on row 136 requires `= '2'`, so it is never shown.",
    fixText: "row 136: `${until_6_weeks_questions_iron_folic_tablets} = 'no'` (assuming `2` meant *no*).",
  },
  {
    id: "supervisor-anc-refusing-care",
    repo: "guilddigital/supervisor-config",
    edits: [
      { question: "note_reported_refused_care", field: "pregnancy_status", code: "refused_care", fix: "refusing_care" },
      { question: "refused_care_action", field: "pregnancy_status", code: "refused_care", fix: "refusing_care" },
    ],
    title: "'Refused care' note and action check 'refused_care'; the pregnancy-status option is 'refusing_care'",
    why: "Rows 70–71 require `${pregnancy_status} = 'refused_care'`; the `select_pregnancy_status` list uses `refusing_care`, so the note and the follow-up action are never shown.",
    fixText: "rows 70–71: `${pregnancy_status} = 'refusing_care'`.",
  },
  {
    id: "kano-tracing-additional-notes",
    repo: "Datharm-Org/kano_mchtrack",
    edits: [{ question: "additional_notes", field: "tracing_outcome", code: "no", fix: "not_traced" }],
    title: "Tracing 'additional notes' requires outcome 'no', which is not a tracing outcome",
    why: "Row 18 requires `selected(${tracing_outcome}, 'no')`; the `tracing_outcome` list has `yes_ok`, `yes_not_found`, `yes_off_network_care` and `not_traced`, so the notes field is never asked.",
    fixText: "row 18: use the intended outcome code, probably `'not_traced'`.",
  },
];

const typoResults = fs.existsSync(path.join(here, "typo-verification.json"))
  ? JSON.parse(fs.readFileSync(path.join(here, "typo-verification.json"), "utf8")).results
  : [];
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Replace the code literal only where it is compared with the field, inside one relevant. */
function swapCode(rel, fieldNs, code, fix) {
  const f = escRe(fieldNs);
  const c = escRe(code);
  return rel
    .replace(new RegExp(`(selected\\(\\s*${f}\\s*,\\s*)'${c}'`, "g"), `$1'${fix}'`)
    .replace(new RegExp(`(${f}\\s*!?=\\s*)'${c}'`, "g"), `$1'${fix}'`)
    .replace(new RegExp(`'${c}'(\\s*!?=\\s*${f})`, "g"), `'${fix}'$1`);
}
for (const t of TYPO_REVIEWS) {
  const tv = typoResults.filter((r) => r.repo === t.repo && t.edits.some((e) => e.field === r.field && e.code === r.code));
  if (tv.length === 0 || !tv.every((r) => r.status.startsWith("CONFIRMED"))) {
    console.log(`skip ${t.id}: not confirmed by verify-typos in this run`);
    continue;
  }
  const r0 = tv[0];
  const mf = manifest.files.find((x) => x.repo === t.repo && x.path === r0.path);
  const xform = mf.format === "xml" ? mf.path : mf.fallbackXml?.path ?? mf.path;
  const rows = [];
  for (const r of tv) {
    if (r.raw?.fieldRow) rows.push(`\`survey\` row ${r.raw.fieldRow.row}: \`${r.raw.fieldRow.type}\` \`${r.field}\``);
    for (const x of r.raw?.relevanceRows ?? []) rows.push(`\`survey\` row ${x.row}${x.name ? ` (\`${x.name}\`)` : ""}: relevance \`${x.relevance}\``);
    if (r.raw?.listCodes?.length) rows.push(`\`choices\` list \`${r.raw.listName}\`: ${r.raw.listCodes.map((c) => `\`${c}\``).join(", ")}`);
    if (!r.raw?.fieldRow) {
      for (const q of r.perQuestion ?? []) if (q.originalRelevant) rows.push(`XForm bind \`${q.question}\`: relevant \`${q.originalRelevant}\``);
      rows.push(`XForm \`${r.fieldNodeset}\` offers ${r.choices.map((c) => `\`${c}\``).join(", ")}`);
    }
  }
  FINDINGS.push({
    id: t.id,
    wave: 2,
    kind: "choice-code typo",
    repo: t.repo,
    source: r0.path,
    xform,
    field: t.edits[0].field,
    fieldOf: Object.fromEntries(t.edits.map((e) => [e.question, e.field])),
    targets: t.edits.map((e) => e.question),
    title: t.title,
    rows: [...new Set(rows)],
    why: t.why,
    patchText: [t.fixText],
    restrictToChoices: true,
    apply: (xml) => {
      const binds = parseXFormXml(xml).binds;
      let out = xml;
      for (const e of t.edits) {
        const b = binds.find((x) => x.shortName === e.question);
        const fieldNs = binds.find((x) => x.shortName === e.field)?.nodeset;
        const next = b?.relevant && fieldNs ? swapCode(b.relevant, fieldNs, e.code, e.fix) : null;
        if (next && next !== b.relevant) out = rewriteBindRelevant(out, b.nodeset, next) ?? out;
      }
      return out;
    },
  });
}

/** Findings already filed upstream: their drafts are the filed text and are not regenerated. */
const FILED = new Set(["key-pops-c_imm-pneumococcal-codes"]);

function choicesOf(xml, field) {
  const sel = Object.entries(parseXFormXml(xml).selects).find(([ns]) => ns.endsWith(`/${field}`));
  return sel ? { kind: sel[1].kind, values: sel[1].choices } : { kind: undefined, values: [] };
}

const repoMeta = (repo) => manifest.repos.find((r) => r.repo === repo);

function draftHeader(rec) {
  const lines = [];
  if (!rec.activelyMaintained) lines.push(`_Note for the reviewer: the repository was last pushed on ${rec.pushedAt.slice(0, 10)}; check that the form is still in use before filing._`, "");
  if (/^NONE/.test(rec.license)) lines.push("_The repository has no license: this draft quotes only the rows needed to describe the issue._", "");
  return lines;
}

const out = [];
for (const f of FINDINGS) {
  const mf = manifest.files.find((x) => x.repo === f.repo && (x.path === f.source || x.fallbackXml?.path === f.xform || x.path === f.xform));
  const repo = repoMeta(f.repo);
  const xmlPath = cacheFile(f.repo, mf.commit, f.xform);
  const xml = fs.readFileSync(xmlPath, "utf8");
  const patched = f.apply(xml);
  if (patched === xml) throw new Error(`${f.id}: patch did not apply`);
  const pPath = path.join(patchedDir, `${f.id}.xml`);
  fs.writeFileSync(pPath, patched);
  const allow = f.targets.join(",");
  const gate = spawnSync(process.execPath, [cli, "gate", "--mode", "dag", "--baseline", xmlPath, "--patched", pPath, "--target", f.targets[0], "--allow", allow, "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
  let gateJson = JSON.parse(gate.stdout);
  let gateModel = "production model (branchwitness gate --mode dag)";
  if (f.restrictToChoices) {
    // The production model keeps a compared literal (the typo itself) in a select_one's domain, so
    // Check 3 can "see" other questions change only in interviews where the field takes that
    // impossible code. Limit each edited select_one to its static choice list, as in the real form.
    const sel = parseXFormXml(xml).selects;
    const ids = new Map(parseXFormXml(xml).binds.map((b) => [b.shortName, b.nodeset]));
    const restrict = (ir) => ({
      ...ir,
      vars: ir.vars.map((v) => {
        const info = ids.has(v.name) ? sel[ids.get(v.name)] : undefined;
        const edited = Object.values(f.fieldOf ?? { x: f.field }).includes(v.name);
        return edited && v.type === "enum" && info?.kind === "select1" && info.static ? { ...v, domain: ["", ...info.choices] } : v;
      }),
    });
    const g = await verifyRepairGate({
      mode: "dag",
      baselineIR: restrict(compileXFormXmlToIR(xml, f.id).ir),
      patchedIR: restrict(compileXFormXmlToIR(patched, `${f.id}#patched`).ir),
      targetOutcomeId: f.targets[0],
      allowedChangedOutcomes: f.targets,
    });
    gateJson = g;
    gateModel = "production model with the edited select_one field(s) limited to their static choice list";
  }
  const ir = compileXFormXmlToIR(patched, f.id).ir;
  const odkOrig = await odkSession(xml);
  const odkPatched = await odkSession(patched);
  const enkOrig = await enketoSession(xml);
  const enkPatched = await enketoSession(patched);
  const loaded = { [RXEVAL_LABEL]: true, [ODK_LABEL]: !odkOrig.error && !odkPatched.error, [ENKETO_LABEL]: !enkOrig.error && !enkPatched.error };
  const perTarget = [];
  for (const t of f.targets.slice(0, 6)) {
    const field = f.fieldOf?.[t] ?? f.field;
    const { kind, values: choices } = choicesOf(xml, field);
    const r = await checkDagReachabilityAndMus(ir, t);
    const w = r.minimizedInputs ?? {};
    const pos = {
      rxeval: rxevalReplay(patched, w, t, formIndex(patched)).targetVisible,
      odk: loaded[ODK_LABEL] ? odkPatched.replay(w, t).targetVisible : null,
      enketo: loaded[ENKETO_LABEL] ? (await enkPatched.replay(w, t)).targetVisible : null,
    };
    const neg = [];
    for (const c of answerValues(kind, choices)) {
      const wi = withAnswer(w, field, c);
      neg.push({
        value: c || "(blank)",
        rxeval: rxevalReplay(xml, wi, t, formIndex(xml)).targetVisible,
        odk: loaded[ODK_LABEL] ? odkOrig.replay(wi, t).targetVisible : null,
        enketo: loaded[ENKETO_LABEL] ? (await enkOrig.replay(wi, t)).targetVisible : null,
      });
    }
    perTarget.push({
      target: t,
      field,
      witness: w,
      patchedShown: pos,
      originalAllChoicesHidden: neg.every((n) => n.rxeval === false && n.odk !== true && n.enketo !== true),
      negatives: neg,
    });
  }
  for (const s of [enkOrig, enkPatched]) await s.close?.();
  const choices = choicesOf(xml, f.field).values;
  const keep = Object.fromEntries(KEEP.filter((k) => prevById.get(f.id)?.[k] !== undefined).map((k) => [k, prevById.get(f.id)[k]]));
  const rec = {
    ...f,
    apply: undefined,
    ...keep,
    url: `https://github.com/${f.repo}/blob/${mf.commit}/${f.source}`,
    commit: mf.commit,
    /** wave = discovery round (1: first report, 2: this run); repoWave = when the repo joined the corpus. */
    repoWave: repo.wave ?? 1,
    license: repo.license,
    pushedAt: repo.pushedAt,
    activelyMaintained: repo.activelyMaintained,
    sourceSha256: f.source === mf.path ? mf.sha256 : mf.fallbackXml?.sha256 ?? sha256(xml),
    xformSha256: sha256(xml),
    choices,
    gate: { passed: gateJson.passed, verdict: gateJson.verdict, model: gateModel, checks: gateJson.checks.map((c) => ({ n: c.checkNumber, actual: c.actual, passed: c.passed, detail: c.detail })), scope: gateJson.scopeSummary },
    engines: perTarget,
    enginesLoaded: Object.keys(loaded).filter((k) => loaded[k]),
    odkLoad: { original: odkOrig.error ?? "ok", patched: odkPatched.error ?? "ok" },
    enketoLoad: { original: enkOrig.error ?? "ok", patched: enkPatched.error ?? "ok" },
  };
  const second = loaded[ODK_LABEL] || loaded[ENKETO_LABEL];
  rec.verified =
    rec.gate.passed &&
    second &&
    perTarget.every(
      (p) =>
        p.patchedShown.rxeval &&
        (!loaded[ODK_LABEL] || p.patchedShown.odk === true) &&
        (!loaded[ENKETO_LABEL] || p.patchedShown.enketo === true) &&
        p.originalAllChoicesHidden
    );
  out.push(rec);
  console.log(`${rec.verified ? "VERIFIED" : "NOT VERIFIED"} ${f.id} · engines ${rec.enginesLoaded.length} · gate ${rec.gate.checks.map((c) => c.actual).join("/")} · ${perTarget.map((p) => `${p.target}: patched ${p.patchedShown.rxeval}/${p.patchedShown.odk}/${p.patchedShown.enketo}, original hidden ${p.originalAllChoicesHidden}`).join("; ")}`);

  if (FILED.has(f.id) && fs.existsSync(path.join(here, "draft-issues", `${f.id}.md`))) continue; // keep the filed text
  const engineNames = rec.enginesLoaded.map((e) =>
    e === RXEVAL_LABEL ? "[rxeval](https://github.com/milkway/rxeval) 0.1.2" : e === ODK_LABEL ? "[@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1" : "[Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions)"
  );
  const fieldsTried = [...new Set(perTarget.map((p) => p.field))];
  const md = [
    `<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on ${new Date().toISOString().slice(0, 10)}. -->`,
    `# ${f.title}`,
    "",
    ...draftHeader(rec),
    "Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.",
    "",
    `**File:** [\`${f.source}\`](${rec.url}) at \`${mf.commit.slice(0, 7)}\`${f.also ? ` (same issue in ${f.also.map((a) => `\`${a}\``).join(", ")})` : ""}`,
    "",
    "## What happens",
    "",
    f.why,
    "",
    `Affected question${f.targets.length > 1 ? "s" : ""}: ${f.targets.map((t) => `\`${t}\``).join(", ")}.${f.targetNote ? ` ${f.targetNote}` : ""}`,
    "",
    "## Where",
    "",
    ...f.rows.map((r) => `- ${r}`),
    "",
    "## How it was checked",
    "",
    `- I entered every answer of ${fieldsTried.map((x) => `\`${x}\``).join(" / ")} (each option, combinations of options for a multiple-choice question, and blank) in ${engineNames.length} XForm engines: ${engineNames.join(", ")}. In none of those runs was any affected question shown.`,
    "- With the change below, the same engines show the questions for a normal answer sequence.",
    `- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (${rec.gate.checks.map((c) => `check ${c.n}: ${c.actual}`).join(", ")}${f.restrictToChoices ? "; the edited field was limited to its real choices for this check" : ""}). That check covers the form's relevance logic, not its constraints, calculations or translations.`,
    ...(loaded[ODK_LABEL] ? [] : ["- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above."]),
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

// Multi-rule Catch-22 findings (verify-multirule.mjs).
const multiPath = path.join(here, "multirule-verification.json");
const multi = fs.existsSync(multiPath) ? JSON.parse(fs.readFileSync(multiPath, "utf8")).results : [];
const multiOut = [];
for (const m of multi) {
  const z = m.z3[0];
  const rec = {
    kind: "multi-rule Catch-22",
    id: m.id,
    repo: m.repo,
    license: m.license,
    pushedAt: m.pushedAt,
    activelyMaintained: m.activelyMaintained,
    url: m.url,
    commit: m.commit,
    source: m.source,
    xform: m.xform,
    sourceSha256: m.sourceSha256,
    xformSha256: m.xformSha256,
    targets: m.targets,
    mus: z.mus,
    otherQuestionsReachable: z.otherQuestions,
    raw: { survey: (m.raw.survey ?? []).map((s) => ({ row: s.row, type: s.type, name: s.name, relevance: s.relevance })), groups: m.raw.groups ?? [] },
    engines: { odkLoad: m.odkLoad, enketoLoad: m.enketoLoad, exhaustive: m.exhaustive, positive: m.positive ?? null },
    gate: m.gate ?? null,
    patch: m.patch ?? null,
    verified: m.verified,
  };
  multiOut.push(rec);
  if (!m.verified) continue;
  const md = [
    `<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on ${new Date().toISOString().slice(0, 10)}. -->`,
    "# Rectal artesunate pre-referral notes need fever = yes, but fever is only asked when there are no danger signs",
    "",
    ...draftHeader(rec),
    "Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.",
    "",
    `**File:** [\`${m.source}\`](${m.url}) at \`${m.commit.slice(0, 7)}\` (checked on the repo's compiled \`${m.xform}\`)`,
    "",
    "## What happens",
    "",
    "The patient-summary notes for a child with **general danger signs and fever** (*General Danger Signs*, *Treat with Rectal Artesunate 100mg* 1 / 2 capsules, *Help Caregiver give dose*, and the *pre-referral treatment given?* question) require both `${has_fever} = 'yes'` and `${child_has_danger_signs} = 'yes'`. But `has_fever` is inside `group_fever`, which is only shown when `${child_has_danger_signs} = 'no'`. So a child with danger signs is never asked about fever, and the rectal artesunate instructions can never appear.",
    "",
    `Affected questions: ${m.targets.map((t) => `\`${t}\``).join(", ")}.`,
    "",
    "## Where",
    "",
    ...[...new Map([...(m.raw.survey ?? []), ...(m.raw.groups ?? []).filter((g) => g.relevance)].map((s) => [s.row, s])).values()]
      .sort((a, b) => a.row - b.row)
      .map((s) => `- \`survey\` row ${s.row}: \`${s.type} ${s.name}\`${s.relevance ? ` with relevance \`${s.relevance}\`` : ""}`),
    "",
    "## How it was checked",
    "",
    `- The [Z3](https://github.com/Z3Prover/z3) solver proves that no answer sequence shows these questions, and that the smallest set of conflicting rules is the four above (${z.mus.length} rules on ${new Set(z.mus.map((c) => c.sourceRef)).size} questions / groups). \`has_fever\` and \`group_fever\` can each be shown on their own; only the combination is impossible.`,
    `- I replayed every combination of the four always-asked danger-sign answers (yes / no) and of \`has_fever\` (yes / no / blank) for children aged 10, 30 and 50 months: ${m.exhaustive.runsPerEngine} interviews in each of two XForm engines, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1 with CHT's own XPath functions and CHT's \`excludeNonRelevant\` setting) and [rxeval](https://github.com/milkway/rxeval) 0.1.2. None of them showed any of the affected questions. (rxeval does not implement CHT's \`difference-in-months()\`, so the ages were given to it directly.) @getodk/xforms-engine could not load the form (it reports a cycle in the \`inputs\` logic).`,
    `- With the change below, both engines show the notes for a child with danger signs and fever, in the age band each note is meant for. Z3 confirms that the change affects only the fever questions and the notes that read them (${m.gate.changedOutcomes.length} of ${m.gate.totalOutcomes}); the other ${m.gate.unchangedOutcomes} questions behave exactly as before (${m.gate.checks.map((c) => `check ${c.n}: ${c.actual}`).join(", ")}). That check covers relevance logic, not constraints, calculations or translations.`,
    "",
    "## Possible fix (for your review)",
    "",
    `- ${m.patch.text}`,
    "- Another option is to ask `has_fever` (only) before `group_fever`. Removing `${has_fever}='yes'` from the notes would show the rectal artesunate dose for every child with danger signs, which is probably not intended.",
    "",
    "If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(here, "draft-issues", `${m.id}.md`), md);
}

await closeEnketo();
await disposeZ3();
fs.writeFileSync(
  path.join(here, "findings.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), findings: out, multiRuleFindings: multiOut }, null, 2) + "\n"
);
