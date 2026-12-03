<!-- DRAFT for maintainer review. Not filed. Verified by BranchWitness on 2026-12-03. -->
# Pneumococcal review notes check meningococcal dose codes (MN1–MN4), so they are never shown

Hi! While running an automated consistency check over public XLSForms, I think I found a skip-logic issue in this form. I've tried to verify it carefully, but you know the form far better than I do, so please treat this as a report for your review.

**File:** [`config/forms/collect/c_imm.xlsx`](https://github.com/DIGI-UW/key-pops-config/blob/18c37f4837a3a524605154a8c4c01ae9f03c3cdb/config/forms/collect/c_imm.xlsx) at `18c37f4`

## What happens

The four pneumococcal review notes reuse the meningococcal codes, which a `pneumococcal_doses` answer can never contain, so the pneumococcal doses never appear in the review section.

Affected questions: `r_pneumococcal_1`, `r_pneumococcal_2`, `r_pneumococcal_3`, `r_pneumococcal_4`.

## Where

- `survey` rows 150–153: `r_pneumococcal_1..4` have relevance `selected(${g_pneumococcal},'MN1')` … `'MN4'`
- `survey` row 97: `g_pneumococcal` is `select_multiple pneumococcal_doses`
- `choices` rows 70–74: `pneumococcal_doses` = `PCV1`, `PCV2`, `PCV3`, `PCV4`, `none`
- `choices` rows 42–46: `MN1`–`MN4` belong to `meningococcal_doses` (used correctly by `r_meningococcal_1..4`, rows 128–131)

## How it was checked

- I entered every option of `g_pneumococcal` (`PCV1`, `PCV2`, `PCV3`, `PCV4`, `none`, and blank) in two XForm engines, [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1 and [rxeval](https://github.com/milkway/rxeval) 0.1.2. In none of those runs was `r_pneumococcal_1` shown.
- With the change below, the same engines show it for a normal answer sequence.
- A formal check with the [Z3](https://github.com/Z3Prover/z3) solver found that the change affects only the questions listed above. It found no change to any other question's visibility (check 1: UNSAT, check 2: SAT, check 3: UNSAT). That check covers the form's relevance logic, not its constraints, calculations or translations.

## Possible fix (for your review)

- `survey` rows 150–153: replace `'MN1'`…`'MN4'` with `'PCV1'`…`'PCV4'` in the `relevance` column.

If the current behaviour is intentional, please feel free to close this. Thanks for maintaining this form!
