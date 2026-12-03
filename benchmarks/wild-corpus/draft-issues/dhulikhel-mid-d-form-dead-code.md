<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Absence-reason rules check 'died'; the list's option is 'dead'

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`config-nssd-migration-perinatal_workflow/forms/app/mid_d_form.xlsx`](https://github.com/Raghavkarki/Possible-dhulikhel-cht-config/blob/69e4f86326e9f84a877460e2e06eb6597dc2335d/config-nssd-migration-perinatal_workflow/forms/app/mid_d_form.xlsx) at `69e4f86`

## What happens

The note on row 42 requires `${reason_absence} = 'died'`, but the list uses `dead`, so it is never shown. The same code appears in rows 45, 48, 168 and 189: there `!= 'died'` is always true, so the counselling, final-conversation and next-visit sections are also shown for a patient recorded as `dead` (row 45 also requires `= 'died' and = 'migrated'` at once, and row 189 checks `'migration'` instead of `'migrated'`).

Affected question: `generated_note_name_42`.

## Where

- `survey` row 41: `select_one q2` `reason_absence`
- `survey` row 42: relevance `${reason_absence} = 'died'`
- `survey` row 45 (`remove_patient`): relevance `${reason_absence} = 'died' and ${reason_absence} = 'migrated'`
- `survey` row 48 (`group_assessment_counselling`): relevance `${reason_absence} != 'migrated' and ${reason_absence} != 'died'`
- `survey` row 168 (`final_conversation`): relevance `${reason_absence} != 'migrated' and ${reason_absence} != 'died'`
- `survey` row 189 (`group_assessment_nextvisit`): relevance `${reason_absence} != 'migration' and ${reason_absence} != 'died'`
- `choices` list `q2`: `gone_for_work`, `back_6_month`, `back_in_1_year`, `migrated`, `dead`, `location_unknown`

## How it was checked

- I entered every answer of `reason_absence` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT; the edited field was limited to its real choices for this check). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- row 42: `${reason_absence} = 'dead'` (and the same code in rows 45, 48, 168 and 189).

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
