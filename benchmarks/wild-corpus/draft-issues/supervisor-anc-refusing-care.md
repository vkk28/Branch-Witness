<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# 'Refused care' note and action check 'refused_care'; the pregnancy-status option is 'refusing_care'

_Note for the reviewer: the repository was last pushed on 2023-11-26; check that the form is still in use before filing._

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`forms/app/anc_visit_follow_up.xlsx`](https://github.com/guilddigital/supervisor-config/blob/61a4977aa7071f0cb8e8df3869cacfb75bc8f432/forms/app/anc_visit_follow_up.xlsx) at `61a4977`

## What happens

Rows 70–71 require `${pregnancy_status} = 'refused_care'`; the `select_pregnancy_status` list uses `refusing_care`, so the note and the follow-up action are never shown.

Affected questions: `note_reported_refused_care`, `refused_care_action`.

## Where

- `survey` row 45: `select_one select_pregnancy_status` `pregnancy_status`
- `survey` row 70 (`note_reported_refused_care`): relevance `${pregnancy_status} = ‘refused_care’`
- `survey` row 71 (`refused_care_action`): relevance `${pregnancy_status} = ‘refused_care’`
- `choices` list `select_pregnancy_status`: `still_pregnant`, `delivered`, `miscarriage`, `abortion`, `refusing_care`, `migrated`, `died`

## How it was checked

- I entered every answer of `pregnancy_status` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT; the edited field was limited to its real choices for this check). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- rows 70–71: `${pregnancy_status} = 'refusing_care'`.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
