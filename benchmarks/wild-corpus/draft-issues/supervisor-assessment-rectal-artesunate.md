<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Rectal artesunate pre-referral notes need fever = yes, but fever is only asked when there are no danger signs

_Note for the reviewer: the repository was last pushed on 2023-11-26; check that the form is still in use before filing._

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`forms/app/assessment.xlsx`](https://github.com/guilddigital/supervisor-config/blob/61a4977aa7071f0cb8e8df3869cacfb75bc8f432/forms/app/assessment.xlsx) at `61a4977` (checked on the repo's compiled `forms/app/assessment.xml`)

## What happens

The patient-summary notes for a child with **general danger signs and fever** (*General Danger Signs*, *Treat with Rectal Artesunate 100mg* 1 / 2 capsules, *Help Caregiver give dose*, and the *pre-referral treatment given?* question) require both `${has_fever} = 'yes'` and `${child_has_danger_signs} = 'yes'`. But `has_fever` is inside `group_fever`, which is only shown when `${child_has_danger_signs} = 'no'`. So a child with danger signs is never asked about fever, and the rectal artesunate instructions can never appear.

Affected questions: `general_signs_header`, `s_note_prereferral_treatment_danger_sign`, `s_note_prereferral_treatment_danger_sign2`, `s_note_prereferral_treatment_danger_sign_instruction`, `danger_sign_prereferral_treatment_given`.

## Where

- `survey` row 77: `calculate child_has_danger_signs`
- `survey` row 100: `begin group group_fever` with relevance `${child_has_danger_signs} = 'no'`
- `survey` row 101: `select_one select_yes_no has_fever`
- `survey` row 185: `note general_signs_header` with relevance `${has_fever}=’yes’ and ${child_has_danger_signs}=’yes’ and ${patient_age_in_months} >= 48 and ${patient_age_in_months} <=60`
- `survey` row 186: `note s_note_prereferral_treatment_danger_sign` with relevance `${has_fever}=’yes’ and ${child_has_danger_signs}=’yes’ and ${patient_age_in_months} >= 4 and ${patient_age_in_years} <=2`
- `survey` row 187: `note s_note_prereferral_treatment_danger_sign2` with relevance `${has_fever}=’yes’ and ${child_has_danger_signs}=’yes’ and ${patient_age_in_years} > 2 and ${patient_age_in_months} <=60`
- `survey` row 188: `note s_note_prereferral_treatment_danger_sign_instruction` with relevance `${has_fever}=’yes’ and ${child_has_danger_signs} = 'yes' and ${patient_age_in_months} >= 4 and ${patient_age_in_months} <=60`
- `survey` row 189: `select_one select_yes_no danger_sign_prereferral_treatment_given` with relevance `${has_fever}=’yes’ and ${child_has_danger_signs} = 'yes' and ${patient_age_in_months} >= 4 and ${patient_age_in_months} <=60`

## How it was checked

- The [Z3](https://github.com/Z3Prover/z3) solver proves that no answer sequence shows these questions, and that the smallest set of conflicting rules is the four above (4 rules on 3 questions / groups). `has_fever` and `group_fever` can each be shown on their own; only the combination is impossible.
- I replayed every combination of the four always-asked danger-sign answers (yes / no) and of `has_fever` (yes / no / blank) for children aged 10, 30 and 50 months: 144 interviews in each of two XForm engines, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1 with CHT's own XPath functions and CHT's `excludeNonRelevant` setting) and [rxeval](https://github.com/milkway/rxeval) 0.1.2. None of them showed any of the affected questions. (rxeval does not implement CHT's `difference-in-months()`, so the ages were given to it directly.) @getodk/xforms-engine could not load the form (it reports a cycle in the `inputs` logic).
- With the change below, both engines show the notes for a child with danger signs and fever, in the age band each note is meant for. Z3 confirms that the change affects only the fever questions and the notes that read them (24 of 212); the other 188 questions behave exactly as before (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers relevance logic, not constraints, calculations or translations.

## Possible fix (for your review)

- `survey` row 100 (`begin group group_fever`): clear the `relevant` cell `${child_has_danger_signs} = 'no'`, so *Does the child have fever?* is asked whether or not the child has danger signs.
- Another option is to ask `has_fever` (only) before `group_fever`. Removing `${has_fever}='yes'` from the notes would show the rectal artesunate dose for every child with danger signs, which is probably not intended.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
