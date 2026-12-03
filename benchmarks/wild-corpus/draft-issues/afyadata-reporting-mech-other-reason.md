<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# 'Other reason' text box requires code 'no', but the list's other option is 'other'

_Note for the reviewer: the repository was last pushed on 2025-03-26; check that the form is still in use before filing._

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`assets/forms/definition/Animal_Disease_Reporting_Mech.xml`](https://github.com/sacids/afydadata-backend/blob/1ebfd7c09200022e1239ac4621cdc82662671b9b/assets/forms/definition/Animal_Disease_Reporting_Mech.xml) at `1ebfd7c` (same issue in `assets/forms/definition/Animal_Disease_Reporting_Mech1.xml`)

## What happens

A respondent who picks *Other* is never asked to specify the reason, so that answer is lost.

Affected question: `other_reason_not_called_officer_visit_animal`.

## Where

- line 1571 (both `Animal_Disease_Reporting_Mech.xml` and `Animal_Disease_Reporting_Mech1.xml`): `other_reason_not_called_officer_visit_animal` has `relevant="(selected(/data/reason_not_called_officer_visit_animal, 'no'))"`
- `reason_not_called_officer_visit_animal` offers `vet_officer_not_avail_in_area`, `can_manage_on_my_own`, `vet_services_not_usefull`, `higher_cost`, `never_exp_challngs`, `other`

## How it was checked

- I entered every answer of `reason_not_called_officer_visit_animal` (each option, combinations of options for a multiple-choice question, and blank) in 3 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.

## Possible fix (for your review)

- `other_reason_not_called_officer_visit_animal`: change `'no'` to `'other'` in its relevance (same line in both files).

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
