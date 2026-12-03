<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Two follow-up questions use each other's codes ('outro' / 'Virus'), so neither is ever asked

_The repository has no license: this draft quotes only the rows needed to describe the issue._

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`raw/ODK Briefcase Storage/forms/Formulario da  Componente  Genomica _IDS_/Formulario da  Componente  Genomica _IDS_.xml`](https://github.com/anisalmiro/Dashboard_Vigilancia-Integrada/blob/90aa6a6185a90339452e89e54bb85f6b1b479aa2/raw/ODK Briefcase Storage/forms/Formulario da  Componente  Genomica _IDS_/Formulario da  Componente  Genomica _IDS_.xml) at `90aa6a6`

## What happens

`Virus` is asked only when the pathogen type is `'outro'`, a code the pathogen list does not have (it offers `Virus`, `Bacterias`, `Parasitas`, `Fungos`, `Outros`). `Equipam_usado_other` is asked only when the sequencing equipment is `'Virus'`, which is a pathogen code, not an equipment option (`Oxford_nanopore`, `Ilumina`, `Thermo_Fischer`, `outro`). The two codes look swapped, so neither follow-up can ever be asked.

Affected questions: `Virus`, `Equipam_usado_other`.

## Where

- XForm bind `/data/Ident/Virus`: relevant `/data/Ident/tipo_patogeno  = 'outro'`
- XForm `/data/Ident/tipo_patogeno` offers `Virus`, `Bacterias`, `Parasitas`, `Fungos`, `Outros`
- XForm bind `/data/Ident/Equipam_usado_other`: relevant `/data/Ident/Equipam_usado  = 'Virus'`
- XForm `/data/Ident/Equipam_usado` offers `Oxford_nanopore`, `Ilumina`, `Thermo_Fischer`, `outro`

## How it was checked

- I entered every answer of `tipo_patogeno` / `Equipam_usado` (each option, combinations of options for a multiple-choice question, and blank) in 3 XForm engines: [rxeval](https://github.com/milkway/rxeval) 0.1.2, [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1, [Enketo](https://github.com/enketo/enketo) (enketo-core 9.0.1, with CHT's XPath functions). In none of those runs was any affected question shown.
- With the change below, the same engines show the questions for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT; the edited field was limited to its real choices for this check). That check covers the form's relevance logic, not its constraints, calculations or translations.

## Possible fix (for your review)

- `Virus`: `${tipo_patogeno} = 'Virus'`; `Equipam_usado_other`: `${Equipam_usado} = 'outro'`.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
