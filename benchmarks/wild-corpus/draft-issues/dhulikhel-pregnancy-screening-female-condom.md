<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# "Selected: Female Condom" follow-up group checks code 'fem_counsel'; the contraceptive list uses 'fem_condom'

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`config-nssd-migration-perinatal_workflow/forms/app/pregnancy_screening_form.xlsx`](https://github.com/Raghavkarki/Possible-dhulikhel-cht-config/blob/69e4f86326e9f84a877460e2e06eb6597dc2335d/config-nssd-migration-perinatal_workflow/forms/app/pregnancy_screening_form.xlsx) at `69e4f86`

## What happens

A woman who reports using female condoms never sees the *Selected: Female Condom* section (its note, row 240, included); the parallel sections for condom, pills, injectables and the other methods use their list codes correctly.

Affected questions: `continue_pss_contraceptive_related_fem_condom_used`, `generated_note_name_240`. (`generated_note_name_240` is the compiled name of the unnamed note on row 240.)

## Where

- `survey` row 239: `begin group continue_pss_contraceptive_related_fem_condom_used` (*Selected: Female Condom*) has relevance `selected(${continue_pss_contraceptive_related_contraceptive_current}, 'fem_counsel')`
- `survey` row 174: `continue_pss_contraceptive_related_contraceptive_current` is `select_multiple q15`
- `choices` rows 59–71: `q15` has `fem_condom` (row 67) and no `fem_counsel`

## How it was checked

- I entered every answer of `continue_pss_contraceptive_related_contraceptive_current` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- `survey` row 239: replace `'fem_counsel'` with `'fem_condom'` in the `relevance` column.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
