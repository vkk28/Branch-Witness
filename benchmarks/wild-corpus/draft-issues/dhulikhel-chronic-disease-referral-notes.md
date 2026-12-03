<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# "Refer IMMEDIATELY" asthma and hypertension notes check symptom codes that the symptom lists do not have

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`config-nssd-migration-perinatal_workflow/forms/app/chronic_disease.xlsx`](https://github.com/Raghavkarki/Possible-dhulikhel-cht-config/blob/69e4f86326e9f84a877460e2e06eb6597dc2335d/config-nssd-migration-perinatal_workflow/forms/app/chronic_disease.xlsx) at `69e4f86`

## What happens

Five "Refer IMMEDIATELY" notes can never appear. The asthma referral note checks the codes `1`, `2`, `3`, but the asthma symptom list uses names. Four hypertension referral notes check `severe_chest_pain`, `short_of_breath`, `leg_swelling` and `dizziness_faint`; the list has `chest_pain` and none of the other three, so a patient who reports those symptoms is never shown the referral advice.

Affected questions: `generated_note_name_84`, `generated_note_name_187`, `generated_note_name_188`, `generated_note_name_189`, `generated_note_name_190`. (These are the names cht-conf gives the unnamed note rows 84 and 187–190 in the compiled XForm.)

## Where

- `survey` row 84 (note *Refer IMMEDIATELY to the hospital…*): relevance `selected(${asthma_counseling_asthma_symptoms}, '1') or … '2' or … '3'`
- `survey` row 83: `asthma_counseling_asthma_symptoms` is `select_multiple q8`; `choices` rows 40–43: `q8` = `wakeup_night`, `symptoms_not_controlled`, `trouble_speaking`, `none` (no `1`, `2`, `3`)
- `survey` rows 187–190 (referral notes): `selected(${hypertension_counsel_hypertension_symptoms}, 'severe_chest_pain')`, `'short_of_breath'`, `'leg_swelling'`, `'dizziness_faint'`
- `survey` row 178: `hypertension_counsel_hypertension_symptoms` is `select_multiple q21`; `choices` rows 100–106: `q21` = `blur_vision`, `severe_headache`, `chest_pain`, `unilateral_weakness`, `palpitations`, `none`

## How it was checked

- I entered every answer of `asthma_counseling_asthma_symptoms` / `hypertension_counsel_hypertension_symptoms` (each option, combinations of options for a multiple-choice question, and blank) in 2 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.
- @getodk/xforms-engine could not load this form (it reports a cycle in CHT's `inputs` logic), so it is not among the engines above.

## Possible fix (for your review)

- Row 84: replace `'1'`, `'2'`, `'3'` with `'wakeup_night'`, `'symptoms_not_controlled'`, `'trouble_speaking'` (assuming the codes follow the list order).
- Row 187: replace `'severe_chest_pain'` with `'chest_pain'`.
- Rows 188–190: add `short_of_breath`, `leg_swelling` and `dizziness_faint` to the `q21` choice list (or point the notes at existing options, e.g. `unilateral_weakness` / `palpitations`, if that is what was meant).

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
