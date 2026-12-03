<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Brucellosis pig section requires species 'pig', which is not an option, so it is never asked

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`assets/forms/definition/Animal_Surveillance_Weekly_Report.xml`](https://github.com/sacids/afydadata-backend/blob/1ebfd7c09200022e1239ac4621cdc82662671b9b/assets/forms/definition/Animal_Surveillance_Weekly_Report.xml) at `1ebfd7c`

## What happens

No answer to *species affected by brucellosis* can select `pig`, so the pig counts (affected, deaths, at risk, treated, vaccinated, slaughtered) can never be reported.

Affected questions: `brucellosis_pig`, `brucellosis_pig_affected`, `brucellosis_pig_deaths`, `brucellosis_pig_atRisk`, `brucellosis_pig_treated`, `brucellosis_pig_vaccinated`, `brucellosis_pig_slaughtered`.

## Where

- lines 1812–1818: `brucellosis_pig` and its six count fields have `relevant="(selected(/data/species_brucellosis, 'pig'))"`
- line 2261: `<select ref="/data/species_brucellosis">` offers `cattle`, `goat`, `sheep`, `dog`, `donkey` only

## How it was checked

- I entered every option of `species_brucellosis` (`cattle`, `goat`, `sheep`, `dog`, `donkey`, and blank) in two XForm engines, [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1 and [rxeval](https://github.com/milkway/rxeval) 0.1.2. In none of those runs was `brucellosis_pig` shown.
- With the change below, the same engines show it for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.

## Possible fix (for your review)

- Add a `pig` option to the `species_brucellosis` choice list (in the source XLSForm: a `choices` row with that list name and `name` = `pig`).
- Alternative, if pigs are intentionally out of scope: remove the `brucellosis_pig` group.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
