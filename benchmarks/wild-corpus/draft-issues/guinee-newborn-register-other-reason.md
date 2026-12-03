<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# "Enter other reasons" requires reference pattern = 'c_others'; the list's option is 'others', and = cannot match a multi-select

_Note for the reviewer: the repository was last pushed on 2024-10-03; check that the form is still in use before filing._

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`forms/app/newborn_register.xlsx`](https://github.com/ktsolegnagbo/guinee-cht-dev/blob/cea744f392ee18a2999aee6cf583776d6e0855c7/forms/app/newborn_register.xlsx) at `cea744f` (same issue in `forms/app/newborn_followup.xlsx`)

## What happens

The other-reason text box (and the summary line that repeats it) can never appear. Besides the code mismatch, `=` on a `select_multiple` is only true when that option is the only one ticked; `selected()` tests whether it is among the ticked options.

Affected questions: `c_reference_pattern_other`, `s_others`.

## Where

- `survey` row 120: `c_reference_pattern_other` (*Enter other reasons*) has relevance `${c_reference_pattern} = 'c_others'`
- `survey` row 119: `c_reference_pattern` is `select_multiple reference_pattern_list`; `choices` rows 26–40 end with `others` (no `c_others`)
- `survey` row 249: the summary note `s_others` requires `${c_reference_pattern_other}!=''`, so it can never appear either

## How it was checked

- I entered every answer of `c_reference_pattern` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- `survey` row 120: change the relevance to `selected(${c_reference_pattern}, 'others')`.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
