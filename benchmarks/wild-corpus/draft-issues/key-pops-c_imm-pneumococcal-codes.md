<!-- Filed upstream by @vkk28 with BranchWitness attribution. Verified on 2026-12-03. -->
# Pneumococcal review notes check meningococcal dose codes (MN1–MN4), so they are never shown

Hi! While running a consistency scan over public XLSForms with [BranchWitness](https://github.com/vkk28/Branch-Witness) (an open-source Z3 WebAssembly XLSForm skip-logic verifier), I spotted what looks like a copy-paste code mismatch in `c_imm`. You know this deployment far better than I do, so please treat this purely as a report for your review.

**Files (pinned at commit `18c37f4`):**
- Source workbook: [`config/forms/collect/c_imm.xlsx`](https://github.com/DIGI-UW/key-pops-config/blob/18c37f4837a3a524605154a8c4c01ae9f03c3cdb/config/forms/collect/c_imm.xlsx)
- Compiled XForm: [`config/forms/collect/c_imm.xml#L5205-L5208`](https://github.com/DIGI-UW/key-pops-config/blob/18c37f4837a3a524605154a8c4c01ae9f03c3cdb/config/forms/collect/c_imm.xml#L5205-L5208)

## What happens

The four pneumococcal summary notes in `group_review_vaccines` (`r_pneumococcal_1` … `r_pneumococcal_4`) check `selected(${g_pneumococcal}, 'MN1')` … `'MN4'` instead of `'PCV1'` … `'PCV4'`. Because `g_pneumococcal` only offers `PCV1`–`PCV4` and `none`, the pneumococcal doses never appear on the immunization review screen.

## Exact locations

- `c_imm.xlsx` `survey` rows 150–153 (`relevant` column) / `c_imm.xml` lines 5205–5208: `r_pneumococcal_1..4` have `selected(${g_pneumococcal},'MN1')` … `'MN4'`
- `c_imm.xlsx` `survey` row 97: `g_pneumococcal` is `select_multiple pneumococcal_doses` (and its `constraint` checks `'PCV1'` … `'PCV4'`)
- `c_imm.xlsx` `choices` rows 70–74: `pneumococcal_doses` = `PCV1`, `PCV2`, `PCV3`, `PCV4`, `none`
- `c_imm.xlsx` `choices` rows 42–46: `MN1`–`MN4` belong to `meningococcal_doses` (used by `r_meningococcal_1..4` on `survey` rows 128–131)

## How it was verified

- Tested every option of `g_pneumococcal` (`PCV1`, `PCV2`, `PCV3`, `PCV4`, `none`, and blank) in both [@getodk/xforms-engine](https://github.com/getodk/web-forms) 1.1.1 and [milkway/rxeval](https://github.com/milkway/rxeval) 0.1.2 — `r_pneumococcal_1..4` remained hidden in all runs.
- Replacing `'MN1'`–`'MN4'` with `'PCV1'`–`'PCV4'` makes `r_pneumococcal_1..4` appear as expected in both engines, and a Z3 equivalence check over the modeled relevance DAG confirmed none of the other 131 outcomes' visibility changes (`UNSAT / SAT / UNSAT`).

## Suggested fix (for your review)

- In `config/forms/collect/c_imm.xlsx` (`survey` rows 150–153, `relevant` column), replace `'MN1'`…`'MN4'` with `'PCV1'`…`'PCV4'` and recompile `config/forms/collect/c_imm.xml`.

If the current behavior is intentional or this form is retired, please feel free to close this. Thank you for maintaining this openly!
