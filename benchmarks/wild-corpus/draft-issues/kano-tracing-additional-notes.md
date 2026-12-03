<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Tracing 'additional notes' requires outcome 'no', which is not a tracing outcome

_Note for the reviewer: the repository was last pushed on 2024-05-18; check that the form is still in use before filing._

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`forms/app/tracing.xlsx`](https://github.com/Datharm-Org/kano_mchtrack/blob/4849b3e807475dcb800c470c1f76206a3cd7f760/forms/app/tracing.xlsx) at `4849b3e`

## What happens

Row 18 requires `selected(${tracing_outcome}, 'no')`; the `tracing_outcome` list has `yes_ok`, `yes_not_found`, `yes_off_network_care` and `not_traced`, so the notes field is never asked.

Affected question: `additional_notes`.

## Where

- `survey` row 17: `select_one tracing_outcome` `tracing_outcome`
- `survey` row 18 (`additional_notes`): relevance `selected(${tracing_outcome}, 'no')`
- `choices` list `tracing_outcome`: `yes_ok`, `yes_not_found`, `yes_off_network_care`, `not_traced`

## How it was checked

- I entered every answer of `tracing_outcome` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT; the edited field was limited to its real choices for this check). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- row 18: use the intended outcome code, probably `'not_traced'`.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
