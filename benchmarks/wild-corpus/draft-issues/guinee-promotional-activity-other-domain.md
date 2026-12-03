<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# "Other field of activity" asks for code 'other_diseases_domain', which the activity list does not offer

_Note for the reviewer: the repository was last pushed on 2024-10-03; check that the form is still in use before filing._

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`forms/app/pa_educational_talk.xlsx`](https://github.com/ktsolegnagbo/guinee-cht-dev/blob/cea744f392ee18a2999aee6cf583776d6e0855c7/forms/app/pa_educational_talk.xlsx) at `cea744f` (same issue in `forms/app/pa_home_visit.xlsx`, `forms/app/pa_individual_talk.xlsx`)

## What happens

The free-text *What is the others field of activity?* question can never be asked, because no option of the activity list has the code it checks.

Affected question: `other_activity_domain`.

## Where

- `pa_educational_talk.xlsx` `survey` row 63 (`pa_home_visit.xlsx` row 91): `other_activity_domain` has relevance `selected(${activity_domain},'other_diseases_domain')`
- `survey` row 62 (row 90): `activity_domain` is `select_multiple activity_domains`
- `choices` rows 6–11: `activity_domains` = `maternel_childhealth`, `education`, `gbv`, `nutrition`, `water_hygiene`, `disease_control` (no `other_diseases_domain`)

## How it was checked

- I entered every answer of `activity_domain` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- Add an `other_diseases_domain` option (e.g. *Other*) to the `activity_domains` choice list, or point the relevance at the intended existing code.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
