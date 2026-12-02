# Bugfix Spec: WHO VA 2022.2.0 `Id10304_a` Unreachable

## Summary

Blind diff of `fixtures/who-va/WHO_VA_2022_1_1.xml` vs `fixtures/who-va/WHO_VA_2022_2_0.xml` (`discover_divergences`, DAG scope, 470 outcomes) found one change: `Id10304_a` ("Did she faint when she had the sharp abdominal pain?") was reachable in 2022.1.1 and is unreachable in 2022.2.0. The other 469 outcomes are structurally identical and Z3-verified unchanged. The deletion-minimal MUS (3 drops checked) is:

- `rel_Id10304_a_c1`: `Id10304_a` requires `Id10334 = 'yes'`
- `rel_Id10304_a_c2`: `Id10304_a` requires `Id10305 = 'yes'`
- `rel_Id10334_c2`: `Id10334` requires `Id10305 != 'yes'`

The last two clauses jointly contradict the first: `Id10334 = 'yes'` needs `Id10305 != 'yes'` while `Id10304_a` also needs `Id10305 = 'yes'`.

Framing: the 2022.2.0 form is treated as a WHO release with a conflict that DigitVA independently overrides clinically (`digitva-13x`). This spec does not claim WHO made an unauthorized mistake. Any patch output is a "Verified Kiro Patch Preview (For Owner Review)". Interview traces are "Replay a family interview" (a relative or caregiver answering about the deceased person).

## Current Behavior

1. WHEN a family interview in WHO VA 2022.2.0 answers `Id10334` with `yes`, THE form SHALL require `Id10305` not equal to `yes` for `Id10334` to be shown (`rel_Id10334_c2`).
2. WHEN `Id10304_a` is evaluated in WHO VA 2022.2.0, THE form SHALL require both `Id10334 = 'yes'` (`rel_Id10304_a_c1`) and `Id10305 = 'yes'` (`rel_Id10304_a_c2`).
3. THE form SHALL therefore make `Id10304_a` unreachable for every input assignment (`reachableAfter: false`), including the blind-diff witness inputs `Id10013=yes, Id10019=female, Id10304=yes, Id10313=dk, Id10334=other, ageInYears2=50, isAdult=1`.
4. WHILE WHO VA 2022.1.1 is used, THE form SHALL make `Id10304_a` reachable with the same witness inputs (`reachableBefore: true`).
5. DigitVA applies an independent clinical override (`digitva-13x`) for this item; the XForm logic itself carries no such override.

## Expected Behavior

1. WHEN the patched WHO VA 2022.2.0 form is analyzed, THE verifier SHALL find no input assignment that makes the MUS clauses jointly block `Id10304_a`, i.e. `Id10304_a` unreachable is `UNSAT`.
2. WHEN the patched form is analyzed, THE verifier SHALL find at least one family-interview input assignment that reaches `Id10304_a`, and the real XForms engine SHALL replay it with `Id10304_a` relevant.
3. THE patch SHALL resolve the contradiction among `Id10304_a` requiring `Id10334 = 'yes'`, `Id10304_a` requiring `Id10305 = 'yes'`, and `Id10334` requiring `Id10305 != 'yes'` by changing only the relevance expressions of those items.
4. THE tool output SHALL label the patch "Verified Kiro Patch Preview (For Owner Review)" and SHALL cite DigitVA `digitva-13x` as the independent clinical override. THE output SHALL NOT use spooky or haunted copy and SHALL NOT assert that WHO made an unauthorized mistake.
5. THE tool output SHALL scope its claim to "DAG blind diff across 470 outcomes, Scoped Z3 UNSAT".

## Unchanged Behavior (Regression Prevention)

1. THE 469 outcomes other than `Id10304_a` SHALL CONTINUE TO have identical reachability to the unpatched 2022.2.0 form and the baseline (`469/469` unrelated binds preserved).
2. THE `Id10334` relevance SHALL CONTINUE TO behave as in 2022.2.0 for every input unless the patch is listed as the sole allowed change (`allowedChangedOutcomes` = `["Id10304_a"]`); any change to `Id10334` or `Id10305` reachability SHALL fail Check 3.
3. THE `Id10305` item SHALL CONTINUE TO be reachable with its 2022.2.0 relevance.
4. THE patch SHALL NOT make `Id10304_a` reachable by deleting the item, by setting its relevance to `true()` globally, or by removing `Id10334` or `Id10305`.
5. THE form's pregnancy-women section structure and the other questions under `/data/consented/illhistory/pregnancy_women/` SHALL CONTINUE TO be unchanged.
6. THE input domain for `Id10019` (female) and `ageInYears2` SHALL CONTINUE TO gate the section as in 2022.2.0.

## Verdict Scope

Reported verdict for the divergence is a changed-reachability finding (`CONFIRMED_DIVERGENCE` per the typed verdict table; the current tool returned `CONFIRMED_DEADLOCK`, see core tasks 4.6). Any "safe" result applies only to the DAG cone of the 470 outcomes checked.
