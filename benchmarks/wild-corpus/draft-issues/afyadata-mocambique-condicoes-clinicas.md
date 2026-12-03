<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# 'Especifique' clinical conditions require condicoes_clinicas = 'outro', which is not an option (sim / nao)

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`assets/forms/definition/afyadata_mocambique.xml`](https://github.com/sacids/afydadata-backend/blob/1ebfd7c09200022e1239ac4621cdc82662671b9b/assets/forms/definition/afyadata_mocambique.xml) at `1ebfd7c`

## What happens

When a participant *does* have associated clinical conditions (`sim`), the follow-up list that specifies them never appears, and neither do the chronic respiratory disease questions that depend on it.

Affected questions: `condicoes_clinicas_list`, `condicoes_clinicas_outras`, `doenca_respiratoria`, `doenca_respiratoria_outra`.

## Where

- `condicoes_clinicas_list` bind: `relevant=" /data/CONSENTIU/PARTE4/condicoes_clinicas  = 'outro'"`
- `<select1 ref="/data/CONSENTIU/PARTE4/condicoes_clinicas">` offers `sim` and `nao` only
- `condicoes_clinicas_outras`, `doenca_respiratoria` and `doenca_respiratoria_outra` depend on `condicoes_clinicas_list`

## How it was checked

- I entered every option of `condicoes_clinicas` (`sim`, `nao`, and blank) in two XForm engines, [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1 and [rxeval](https://github.com/milkway/rxeval) 0.1.2. In none of those runs was `condicoes_clinicas_list` shown.
- With the change below, the same engines show it for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.

## Possible fix (for your review)

- `condicoes_clinicas_list`: change the relevance to `${condicoes_clinicas} = 'sim'`.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
