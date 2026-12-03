<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Motivational-interviewing note for the 'preparation' stage checks the misspelt code 'preperation'

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`config-nssd-migration-perinatal_workflow/forms/app/mi_form.xlsx`](https://github.com/Raghavkarki/Possible-dhulikhel-cht-config/blob/69e4f86326e9f84a877460e2e06eb6597dc2335d/config-nssd-migration-perinatal_workflow/forms/app/mi_form.xlsx) at `69e4f86`

## What happens

The stage-of-change list uses `preparation`; the note on row 467 checks `preperation`, so it is never shown.

Affected question: `generated_note_name_467`.

## Where

- `survey` row 68: `select_one c4` `stages`
- `survey` row 467: relevance `${stages} = 'preperation'`
- `choices` list `c4`: `pre_contemplation`, `contemplation`, `preparation`, `action`, `maintenance`

## How it was checked

- I entered every answer of `stages` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT; the edited field was limited to its real choices for this check). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- row 467: `${stages} = 'preparation'`.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
