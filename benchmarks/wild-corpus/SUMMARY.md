# Wild XLSForm corpus scan

A read-only search for real skip-logic defects in public XLSForms that nobody had reported. Following manual workbook verification, the Apache-2.0 licensed finding was reported upstream at **[DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3)**; the remaining three drafts in [`draft-issues/`](./draft-issues/) (on an unlicensed repo) are kept as local review drafts.

## Corpus

- **533 form files** from **27 public GitHub repositories**, each pinned to a commit. The repos cover WHO verbal autopsy, Community Health Toolkit (CHT) deployments in 8 countries, malaria and disease surveillance, One Health animal surveillance, HIV key-population services, immunization planning and household surveys.
- Every file is recorded in [`manifest.json`](./manifest.json) with its repo, commit SHA, path, license and SHA-256. 19 of the 27 repos have no license, so **no third-party file is committed**.
- `node build-manifest.mjs` re-downloads exactly the pinned files and checks their SHA-256s.
- **490 forms** loaded: 89 `.xlsx` through rxform, 97 `.xml`, and 304 CHT workbooks with tool-specific types (`db:person`, `tel`) via the repo's own compiled XForm.
- The other 43 files are not XLSForms (25 have no `survey` sheet) or are invalid.
- **32,909 questions** were checked.

## Pipeline

[`scan.mjs`](./scan.mjs) writes every stage locally to `scorecard.json` (gitignored so intermediate labels from unlicensed repos are not redistributed; aggregated counts and verified findings are in this file and [`findings.json`](./findings.json)).

1. **Production scan.** Z3 checks every question; **3,128** come back unreachable.
2. **Sound re-check** ([`sound-core.mjs`](./sound-core.mjs)). It drops every rule the model does not encode exactly: calculations, arithmetic, relative paths, predicates, `instance()`, `jr:*`, date and string functions, and so on. It also widens integers to ±1e6 and adds an unlisted value to every choice list. Dropping a rule can only make a question *more* reachable. **2,452** candidates were dismissed here as model artifacts.
3. **Exclusions.** These remove **671** candidates:
   - constant conditions and relevance that is literally false (intentional retirements, by far the largest group);
   - repeats, and `select_multiple` fields in the cone.

   **5** remain.
4. **Both real engines**, entered in form order as an interviewer would:
   - [milkway/rxeval 0.1.2 WASM](https://github.com/milkway/rxeval);
   - [@getodk/xforms-engine 1.1.1](https://github.com/getodk/web-forms) in Node.

   A candidate must stay hidden for every combination of real choices of the conflicting questions. It must also appear in both engines once one conflicting condition is removed.
5. **Choice-code typos.** A relevance condition that compares a select question with a code not in its static choice list. The scan found 130 root causes; 71 of them make at least one question unreachable, and those were checked by [`verify-typos.mjs`](./verify-typos.mjs). To be confirmed, a typo must pass:
   - the raw `survey` / `choices` rows;
   - every real choice in both engines (question hidden);
   - the patched form in both engines (question shown).
6. **Manual review.** I read the raw rows of every survivor by hand.
7. **Owner-review patch.** For every survivor, [`make-drafts.mjs`](./make-drafts.mjs) applies the proposed fix and runs `branchwitness gate --mode dag`. All four pass **UNSAT / SAT / UNSAT**: only the affected questions change. It then replays both engines once more.

Calibration (`node scan.mjs --calibrate`): WHO VA v2.0 `Id10304_a` is found and confirmed in both engines, and WHO VA v1.1 comes out clean.

## Scorecard

| Stage | Count |
|---|---:|
| Questions checked | 32,909 |
| Unreachable in the production model | 3,128 |
| Dismissed by the sound re-check (model artifacts) | 2,452 |
| Excluded (intentional retirement / repeat / `select_multiple`) | 671 |
| Unreachable after both, before engine replay | 5 |
| …confirmed in both engines | 0 (see *Lead not confirmed*) |
| Choice-code typo root causes that make a question unreachable | 71 |
| …not confirmed: the question could not be matched to a row in the repo's `.xlsx` (its compiled XForm differs from the workbook) | 20 |
| …not confirmed: an engine kept the question visible (13), could not load the form (8), or the form failed to compile for replay (22) | 43 |
| **…confirmed in both engines, raw rows, and an owner-review patch that passes the 3-check gate** | **8 codes, 4 distinct defects** |

The false-positive filter did most of the work. 99.8% of the production model's "unreachable" results did not survive. That is expected on forms full of calculations and CHT-specific XPath, and it is why nothing was reported straight from the solver.

## Confirmed defects (ranked by impact)

| # | Repo · file | Defect | Questions never asked | Draft |
|---|---|---|---:|---|
| 1 | `sacids/afydadata-backend` · `Animal_Surveillance_Weekly_Report.xml` | Brucellosis pig section requires species `pig`; the species list has no `pig` | 7 | [draft](./draft-issues/afyadata-weekly-brucellosis-pig.md) |
| 2 | `DIGI-UW/key-pops-config` · `c_imm.xlsx` (and its compiled `c_imm.xml`) | Pneumococcal review notes check meningococcal codes `MN1`–`MN4`; the pneumococcal list uses `PCV1`–`PCV4` | 4 | [DIGI-UW/key-pops-config#3](https://github.com/DIGI-UW/key-pops-config/issues/3) · [draft](./draft-issues/key-pops-c_imm-pneumococcal-codes.md) |
| 3 | `sacids/afydadata-backend` · `afyadata_mocambique.xml` | Clinical-conditions follow-up requires `'outro'`; the question only offers `sim` / `nao` | 4 | [draft](./draft-issues/afyadata-mocambique-condicoes-clinicas.md) |
| 4 | `sacids/afydadata-backend` · `Animal_Disease_Reporting_Mech.xml` (+ `…Mech1.xml`) | "Other reason" text box requires `'no'`; the list's other option is `other` | 1 (in 2 files) | [draft](./draft-issues/afyadata-reporting-mech-other-reason.md) |

Full evidence is in [`findings.json`](./findings.json): pinned commit, SHA-256, raw rows, gate checks, the witness interviews, and per-choice engine results.

Defect 2 is the only one from a licensed repo with a source workbook. The `sacids` files are compiled XForms with no `.xlsx` in the repo, so the raw-row check used the XForm itself. The repo was last pushed in March 2025, so check that the forms are still in use before filing.

## Lead not confirmed (not drafted)

`guilddigital/supervisor-config` · `forms/app/assessment.xlsx`:
- **The rows read like a real contradiction.** Five patient-summary notes require `has_fever = 'yes'` and `child_has_danger_signs = 'yes'`. But `has_fever` sits inside `group_fever`, which is only shown when `child_has_danger_signs = 'no'`.
- **Not confirmed, so not drafted.** `@getodk/xforms-engine` refuses to load the form ("Cycle detected in form's relevant and calculation logic"). The rxeval positive control did not show the notes either. Both required checks failed.
- **Next step:** check it by hand in the CHT/Enketo runtime the project actually uses.

## Reproduce

```bash
pnpm build
node benchmarks/wild-corpus/build-manifest.mjs     # downloads the pinned files into .cache/ (gitignored)
node benchmarks/wild-corpus/scan.mjs --calibrate   # WHO VA control
node benchmarks/wild-corpus/scan.mjs               # ~5 minutes, 4 forms in parallel
node benchmarks/wild-corpus/verify-typos.mjs
node benchmarks/wild-corpus/make-drafts.mjs
```

The first run installs a jsdom DOM shim into `.engine-deps/` (gitignored, not in the lockfile) so that `@getodk/xforms-engine` runs in Node.
