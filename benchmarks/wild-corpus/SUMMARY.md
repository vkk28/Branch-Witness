# Wild XLSForm corpus scan

A read-only search for real skip-logic defects in public XLSForms that nobody had reported. Following manual workbook verification, the Apache-2.0 licensed finding was reported upstream at **[DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3)**. Every other confirmed finding is on a repository without a license and is kept as a local review draft in [`draft-issues/`](./draft-issues/). Nothing else was filed.

This page covers two waves:

- **Wave 1:** the first scan. It confirmed 4 defects, all single-field choice-code mismatches, and left one multi-rule lead unconfirmed.
- **Wave 2:** this run. It adds `select_multiple` modeling, Enketo as a third engine, and 20 actively maintained repositories. It re-ran the whole corpus.

## What changed in Wave 2

- **`select_multiple` is modeled soundly.** The compiler used to treat `<select>` like `<select1>`, so `selected(q,'a') and selected(q,'b')` was wrongly impossible. Wave 1 therefore excluded every candidate with a `select_multiple` in its cone. Now each option is its own Boolean, and an option is forced off while the question or an ancestor group is hidden. `count-selected()` is the number of ticked options, and an option missing from a static list can never be ticked. Witnesses are entered as space-separated answers. WHO VA calibration is unchanged: 470/470 binds, the 3-clause `Id10304_a` MUS, and 469/469 other outcomes in the owner-review gate.
- **Enketo is the third engine** ([`enketo-engine.mjs`](./enketo-engine.mjs)), because CHT and KoboToolbox run Enketo in production. It uses enketo-core 9.0.1 with enketo-transformer 4.2.0, run in headless Chrome. Chrome 158 no longer ships XSLT, so the transform runs on `xslt-polyfill`, which is libxslt compiled to WASM (Enketo's server build also uses libxslt). CHT forms are evaluated as CHT runs them: with CHT's own XPath functions, fetched from the pinned cht-core commit, and CHT's `excludeNonRelevant: true` setting. Everything is installed into `.engine-deps/` (gitignored, not in the root lockfile).
  - Most CHT forms fail to load in `@getodk/xforms-engine` ("Cycle detected"), so before Wave 2 they could only be checked in rxeval. Enketo is what confirmed most of the new findings.
- **Catch-22 classification.** A survivor is *multi-rule* when its deletion-minimal MUS has at least 2 relevance rules on at least 2 questions or groups. It is a *Catch-22* when every other question in that MUS can also be shown on its own, so no single rule is dead by itself (the WHO `Id10304_a` shape). [`verify-multirule.mjs`](./verify-multirule.mjs) then verifies such leads exhaustively in real engines.
- **20 actively maintained repositories** were added. They were found with GitHub repo, topic and code search, and each was last pushed on or after 2025-09-01. `build-manifest.mjs --add` appended them without re-pinning any Wave 1 repo, so every earlier finding still points at the exact commit it was verified on.

## Corpus

| | Wave 1 | Wave 2 (this run) |
|---|---:|---:|
| Repositories (pinned by commit) | 27 | 47 (+20, all actively maintained) |
| Actively maintained (pushed on or after 2025-09-01) | | 29 |
| Form files (pinned by SHA-256) | 533 | 839 (+306) |
| Forms loaded | 490 | 684 |
| Questions checked | 32,909 | 41,034 (Wave 2 repos: 8,125) |

- Every file is recorded in [`manifest.json`](./manifest.json) with its repo, commit SHA, path, license, SHA-256 and push date. 29 of the 47 repos have no license, so **no third-party file is committed**.
- `node build-manifest.mjs` re-downloads exactly the pinned files and checks their SHA-256s. In this run, 839/839 matched.
- The 155 files that did not load have no `survey` sheet, are not XLSForms, or use tool-specific types with no compiled XForm next to them.
- Loaded forms by format:
  - 235 `.xlsx` files compiled with rxform;
  - 122 `.xml` XForms;
  - 327 CHT workbooks with tool-specific types (`db:person`, `tel`), read through the repo's own compiled XForm.

## Pipeline

[`scan.mjs`](./scan.mjs) writes every stage locally to `scorecard.json`. That file is gitignored, like `typo-verification.json` and `multirule-verification.json`, so per-field data from unlicensed repos is not redistributed. Aggregated counts and verified findings are in this file and [`findings.json`](./findings.json).

1. **Production scan.** Z3 checks every question.
2. **Sound re-check** ([`sound-core.mjs`](./sound-core.mjs)).
   - It drops every rule the model does not encode exactly: calculations, arithmetic, relative paths, predicates, `instance()`, `jr:*`, date and string functions, and so on.
   - New in Wave 2: `selected()` on anything that is not a select control is also dropped, because it is a token test there. `count-selected()` is kept only on a `select_multiple`.
   - It widens integers to ±1e6 and adds an unlisted value to every choice list. The `select_multiple` encoding clauses are kept, because they only state XForms semantics.
   - Dropping a rule can only make a question *more* reachable.
3. **Exclusions:** constant conditions and relevance that is literally false (intentional retirements, by far the largest group), and repeats. `select_multiple` is no longer excluded.
4. **Real engines**, entered in form order as an interviewer would:
   - [milkway/rxeval 0.1.2 WASM](https://github.com/milkway/rxeval);
   - [@getodk/xforms-engine 1.1.1](https://github.com/getodk/web-forms) in Node;
   - Enketo (enketo-core 9.0.1).

   rxeval and at least one of the other two must load the form, and every engine that loads it must agree. A candidate must stay hidden for every combination of real answers of the conflicting questions (for a `select_multiple`, combinations of its options). It must also appear once one conflicting condition is removed.
5. **Choice-code typos** ([`verify-typos.mjs`](./verify-typos.mjs)). These are relevance conditions that compare a select question with a code that is not in its static choice list. To be confirmed, a typo must pass:
   - the raw `survey` / `choices` rows;
   - every real answer in the engines (question hidden);
   - the patched form in the engines (question shown).
6. **Multi-rule leads** ([`verify-multirule.mjs`](./verify-multirule.mjs)). The conflicting questions are expanded into the inputs that drive them, every combination is replayed in each context, and the owner-review patch must show the questions in the same engines.
7. **Manual review.** I read the raw rows of every survivor by hand. For each typo I wrote down the code I believe was meant, rather than taking the closest string.
8. **Owner-review patch.** For every confirmed finding, [`make-drafts.mjs`](./make-drafts.mjs) applies the fix and runs the 3-check gate. All 17 pass **UNSAT / SAT / UNSAT**. It then replays the engines once more: every affected question is shown on the patched form and hidden for every real answer on the original.
   - For the 8 findings that come from stage 5, Check 3 runs with each edited select_one field limited to its real choices. Without that, Z3 can make the impossible typo code itself an "answer" in which other questions change.

Calibration (`node scan.mjs --calibrate`): WHO VA v2.0 `Id10304_a` is found, classified multi-rule (3 rules on 2 questions), and confirmed in all three engines. WHO VA v1.1 comes out clean.

## Scorecard

| Stage | Wave 1 | Wave 2 (this run) |
|---|---:|---:|
| Questions checked | 32,909 | 41,034 |
| Unreachable in the production model | 3,128 | 3,745 |
| Dismissed by the sound re-check (model artifacts) | 2,452 | 2,772 |
| Excluded (intentional retirement / repeat; Wave 1 also `select_multiple`) | 671 | 912 |
| Unreachable after both, before engine replay | 5 | 54 (49 with a `select_multiple` in the cone) |
| …multi-rule MUS / Catch-22 | 5 / 5 (one form) | 9 / 6 (two forms) |
| …confirmed in real engines (stage 4) | 0 | 16 |
| …not confirmed: no second engine loaded the form / engine error / engines disagree | | 23 / 8 / 7 |
| Choice-code typo root causes with question impact, verified (stage 5) | 71 | 27\* |
| …confirmed in real engines and raw rows (or the compiled XForm when no workbook exists) | 8 codes | 12 |
| Multi-rule Catch-22 verified exhaustively (stage 6) | 0 | 1 (5 questions) |
| **Confirmed findings with a 3-check-gated owner-review patch** | **4 (16 questions)** | **17 (41 questions)** |

\* Fewer typo root causes reach stage 5 now because the `select_multiple` typos are caught earlier, as stage-4 survivors.

The false-positive filter still does most of the work: 98.6% of the production model's "unreachable" results did not survive. That is why nothing was reported straight from the solver.

### Wave 2 repositories, reported transparently

- The 20 new, actively maintained repositories contributed 306 files, 194 loaded forms and 8,125 questions.
- They produced **0** sound-unreachable multi-rule candidates and **0** Catch-22s.
- Their one confirmed defect is a choice-code swap in `anisalmiro/Dashboard_Vigilancia-Integrada` (finding 7 below).
- Across all 29 actively maintained repositories (Wave 1 and Wave 2), there is one multi-rule Catch-22 candidate. It is in `Raghavkarki/Possible-dhulikhel-cht-config` and is not confirmed (see *Leads* below).

## Confirmed findings

Every row passed the raw rows, real-engine replay (hidden for every real answer, shown on the patch) and the 3-check gate. "Engines" lists the engines that loaded the form. Full evidence is in [`findings.json`](./findings.json): pinned commit, SHA-256, raw rows, gate checks, witnesses and per-answer engine results.

### Multi-rule Catch-22 (what a single-field linter cannot find)

| # | Repo · file | Defect | Questions never asked | Engines | Draft |
|---|---|---|---:|---|---|
| 1 | `guilddigital/supervisor-config` · `forms/app/assessment.xlsx` (last push 2023-11-26) | The rectal artesunate pre-referral notes need `has_fever = 'yes'` and `child_has_danger_signs = 'yes'`. But `has_fever` is inside `group_fever`, which is shown only when `child_has_danger_signs = 'no'`. | 5 | Enketo (CHT functions), rxeval | [draft](./draft-issues/supervisor-assessment-rectal-artesunate.md) |

This is the Wave 1 lead, now confirmed:

- **Z3:** each of the 5 questions has a 4-rule MUS over 3 questions and groups, and `has_fever` and `group_fever` are each reachable on their own.
- **Raw rows:** 77, 100, 101 and 185–189.
- **Exhaustive replay:** 144 interviews per engine, covering every combination of the 4 always-asked danger-sign answers and `has_fever`, for children aged 10, 30 and 50 months. None showed a target.
  - rxeval lacks CHT's `difference-in-months()`, so it was given the ages CHT computes.
  - `@getodk/xforms-engine` refuses this form.
- **Patch:** clear `group_fever`'s relevance so fever is asked for every child. Both engines then show each note in its age band.
- **Gate:** UNSAT / SAT / UNSAT, with the 24 fever-dependent questions allowlisted and the other 188 of 212 proven unchanged.
- **Clinical reading:** removing `has_fever = 'yes'` from the notes would also pass Z3, but it would show the rectal artesunate dose for every child with danger signs, so the draft does not propose it.

### Single-field choice-code mismatches

| # | Repo · file | Defect | Questions | Engines | Draft |
|---|---|---|---:|---|---|
| 2 | `Raghavkarki/Possible-dhulikhel-cht-config` · `chronic_disease.xlsx` (active) | Five "Refer IMMEDIATELY" notes. The asthma note checks codes `1`/`2`/`3`, but the list uses names. Four hypertension notes check `severe_chest_pain`, `short_of_breath`, `leg_swelling` and `dizziness_faint`, which are not in the `select_multiple` list. | 5 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-chronic-disease-referral-notes.md) |
| 3 | `sacids/afydadata-backend` · `Animal_Surveillance_Weekly_Report.xml` | The brucellosis pig section requires species `pig`; the species list has no `pig`. | 7 | all three | [draft](./draft-issues/afyadata-weekly-brucellosis-pig.md) |
| 4 | `DIGI-UW/key-pops-config` · `c_imm.xlsx` | The pneumococcal review notes check the meningococcal codes `MN1`–`MN4`. | 4 | all three | [DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3) · [draft](./draft-issues/key-pops-c_imm-pneumococcal-codes.md) |
| 5 | `sacids/afydadata-backend` · `afyadata_mocambique.xml` | The clinical-conditions follow-up requires `'outro'`; the question offers only `sim` / `nao`. | 4 | all three | [draft](./draft-issues/afyadata-mocambique-condicoes-clinicas.md) |
| 6 | `Raghavkarki/Possible-dhulikhel-cht-config` · `pregnancy_screening_form.xlsx` (active) | The *Selected: Female Condom* section checks `fem_counsel`; the contraceptive list uses `fem_condom`. | 2 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-pregnancy-screening-female-condom.md) |
| 7 | `anisalmiro/Dashboard_Vigilancia-Integrada` · genomic surveillance XForm (active, **Wave 2**) | Two follow-ups use each other's codes: `tipo_patogeno = 'outro'` and `Equipam_usado = 'Virus'`. | 2 | all three | [draft](./draft-issues/vigilancia-genomica-swapped-codes.md) |
| 8 | `ktsolegnagbo/guinee-cht-dev` · `newborn_register.xlsx` | *Enter other reasons* requires `= 'c_others'` on a `select_multiple` whose option is `others`. | 2 | Enketo, rxeval | [draft](./draft-issues/guinee-newborn-register-other-reason.md) |
| 9 | `guilddigital/supervisor-config` · `anc_visit_follow_up.xlsx` | The *refused care* note and action check `refused_care`; the option is `refusing_care`. | 2 | Enketo, rxeval | [draft](./draft-issues/supervisor-anc-refusing-care.md) |
| 10 | `Raghavkarki/Possible-dhulikhel-cht-config` · `mid_d_form.xlsx` (active) | Rules check `died`; the option is `dead`. The `!= 'died'` rules are therefore always true. | 1 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-mid-d-form-dead-code.md) |
| 11 | `Raghavkarki/Possible-dhulikhel-cht-config` · `mi_form.xlsx` (active) | The note checks the misspelt stage `preperation`. | 1 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-mi-form-preparation-stage.md) |
| 12 | `Raghavkarki/Possible-dhulikhel-cht-config` · `chronic_disease.xlsx` (active) | A depression note checks `'no'`; the list uses `1` / `0`. | 1 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-chronic-disease-medicines-on-time.md) |
| 13 | `Raghavkarki/Possible-dhulikhel-cht-config` · `imamform.xlsx` (active) | A note checks `agrees_for_service = '1'`; the list is `yes` / `no`. | 1 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-imam-agrees-for-service.md) |
| 14 | `Raghavkarki/Possible-dhulikhel-cht-config` · `post_natal_care_form.xlsx` (active) | The iron/folic-acid note checks `'2'`; the list is `yes` / `no`. | 1 | Enketo, rxeval | [draft](./draft-issues/dhulikhel-pnc-iron-folic.md) |
| 15 | `ktsolegnagbo/guinee-cht-dev` · `pa_educational_talk.xlsx` (+ 2 sibling forms) | *Other field of activity* checks `other_diseases_domain`, which is not in the list. | 1 | Enketo, rxeval | [draft](./draft-issues/guinee-promotional-activity-other-domain.md) |
| 16 | `sacids/afydadata-backend` · `Animal_Disease_Reporting_Mech.xml` (+ `…Mech1.xml`) | The "other reason" box requires `'no'`; the list's other option is `other`. | 1 | all three | [draft](./draft-issues/afyadata-reporting-mech-other-reason.md) |
| 17 | `Datharm-Org/kano_mchtrack` · `tracing.xlsx` | *Additional notes* requires tracing outcome `'no'`, which is not an outcome. | 1 | Enketo, rxeval | [draft](./draft-issues/kano-tracing-additional-notes.md) |

**Totals:** 17 findings hiding 41 questions. Findings 3, 4, 5 and 16 are the Wave 1 four, now re-verified with Enketo as well. The other 13 are new. 8 of the 17 are in actively maintained repositories.

**Before filing:**

- Each draft notes when a repository was last pushed before 2025-09-01, and when it has no license.
- The `sacids` and `anisalmiro` files are compiled XForms with no `.xlsx` in the repo, so the raw-row check used the XForm itself.
- The `anisalmiro` form sits in an ODK Briefcase storage folder of a dashboard repository, so confirm it is the deployed definition before filing.

## Leads (not confirmed, not drafted)

- **`Raghavkarki/Possible-dhulikhel-cht-config` · `pregnancy_screening_form.xlsx`, `continue_pss_test_no_upt_display` (active repo).**
  - **The Catch-22.** The note *Do not do a urine pregnancy test* (row 295) requires pregnancy symptoms `'no'`. Its group `continue_pss_test` (row 293) is shown only when symptoms are `'yes'` or `'suspected_pregnancy'`.
  - **Evidence.** Z3 proves a 3-rule MUS over 2 questions and groups, and the group is reachable on its own. Enketo and rxeval keep the note hidden for every answer.
  - **Why it is not confirmed.** The note also requires `${continue_pss_test_upt_criteria} = 0`, where that field is a `hidden` row with no calculation (row 294), so it is always blank. No single-rule patch shows the note without inverting its meaning, so there is no gate-passing owner-review patch and no draft.
- **`SwissTPH/cdss_tchad` · `cpon.xlsx` (20 questions) and `adult.xlsx` (2) (active repo).**
  - **The pattern.** Rules such as `${coloration_bb} = 'paleur' and ${coloration_bb} = 'ictere'` require a `select_multiple` to equal two different values at once. Z3 proves them unreachable once `select_multiple` is modeled.
  - **Why they are not confirmed.** Only rxeval loads these forms. Enketo stops on a relative `date(../inputs/…)` calculation, and `@getodk/xforms-engine` reports a syntax error.
- **Other unconfirmed survivors:** 23 had no second engine that loaded the form, 8 had an engine error, and 7 showed an engine disagreement. All are listed in the local `scorecard.json`.

## Reproduce

```bash
pnpm build
node benchmarks/wild-corpus/build-manifest.mjs     # downloads the pinned files into .cache/ (gitignored)
node benchmarks/wild-corpus/scan.mjs --calibrate   # WHO VA control (three engines)
node benchmarks/wild-corpus/scan.mjs               # ~25 minutes, 6 forms in parallel (SCAN_CONCURRENCY=6)
node benchmarks/wild-corpus/verify-typos.mjs
node benchmarks/wild-corpus/verify-multirule.mjs
node benchmarks/wild-corpus/make-drafts.mjs
# add repositories without re-pinning existing ones:
node benchmarks/wild-corpus/build-manifest.mjs --add
# Wave 1 behaviour (exclude select_multiple cones) for comparison:
node benchmarks/wild-corpus/scan.mjs --exclude-select-multiple
```

The first run installs the engine dependencies into `.engine-deps/`: a jsdom shim for `@getodk/xforms-engine`, plus enketo-core, enketo-transformer, xslt-polyfill, moment and bikram-sambat for Enketo. It installs them with `--ignore-scripts`, and they stay out of the root lockfile. Enketo needs a local Google Chrome, or Playwright's Chromium.
