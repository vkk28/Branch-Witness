# BranchWitness v4.0 Release Audit (release-reviewer)

Scope: items 2 to 5 of `.kiro/steering/release-audit.md`, as requested. Item 1 (repo hygiene: LICENSE, `.kiro` tracking, repo URLs) was not part of this run.

## Verdict
Technical gates pass. Copy audit has 3 non-blocking findings (below). Recommend sign-off after the owner accepts or fixes them.

## 1. Core isolation: PASS
`node scripts/check-core-boundaries.mjs` (exit 0):
`[PASS] 11 files, 28 imports inspected, 0 domain imports, 0 violations.`

## 2. 3-Check repair gate (`verify_repair_gate`)
| Artifact | Mode | C1 | C2 | C3 | Result |
|---|---|---|---|---|---|
| `room1-kiro-repaired.json` | bmc, K=10 | UNSAT | SAT (4-step trace: relic, lever, key, exit gate) | UNSAT (`Altar Relic` mandatory) | PASS, `PROVEN_SAFE_SCOPED` |
| `room1-naive-cheat.json` | bmc, K=10 | UNSAT | SAT (2 steps) | **SAT** | REJECTED, `CONFIRMED_SPEC_VIOLATION` |
| `WHO_VA_2022_2_0_kiro_review.xml` vs `WHO_VA_2022_2_0.xml`, `Id10304_a` | dag | UNSAT | SAT (witness: Id10013=yes, Id10019=female, Id10304=yes, Id10313=dk, Id10334=other, ageInYears2=50) | UNSAT (469/469 other outcomes unchanged, no divergent IDs) | PASS, `PROVEN_SAFE_SCOPED` |

The cheat's Check 3 counterexample is `cross_bone_gate_east_4_3` then `step_exit_Z1`. It reaches Exit with `hasRelic=false`, violating milestone `altar_relic_required`. This is the expected failure.

Solve times: 486.29 ms (room 1 repair), 316.25 ms (WHO), 267.21 ms (cheat). These are local times after WASM load.

## 3. Screen 1 copy audit vs `honesty-guardrails.md`
Passes:
- `apps/triage-witness/src/App.tsx`: grep for ghost, haunt, spook, curse, exorcis, rune, dungeon and crypt returns 0 matches.
- The triage app uses "Replay a family interview" for both v1.1 and v2.0 panels (lines 454, 484).
- The triage app cites DigitVA `digitva-13x` (line 416).
- Both apps show an explicit cold-load progress bar (triage line 305, crypt-lock line 371).
- Both apps label timings as post-load ("(post-load)", "local solve").
- Kiroween terms (Ghost Playtester, Exorcise Soft-Lock) appear only in `apps/crypt-lock`.
- No unscoped "bug-free" claims. "Runs 100% locally" in the triage app is a privacy statement, not a proof claim.

Findings (none blocking):
1. **Triage lacks a `Scoped Z3 UNSAT` badge.** The checklist item 4 requires one in both apps. `apps/crypt-lock` has it (line 522). `apps/triage-witness` has no "Scoped" or DAG scope label on Screen 1. It shows only `LOCKED OUT (UNSAT)` and the verdict badge.
2. **Cold-load copy omits the size.** Neither app mentions the 9.05 MB `z3-built.wasm.gz`. Progress text comes from the worker message. The shipped file is 8,940,697 bytes, about 8.53 MiB, so confirm whether "9.05 MB" in the guardrails matches the shipped build.
3. **Patch preview heading differs from the guardrail wording.** The exact string "Verified Kiro Patch Preview (For Owner Review)" appears only in a code comment (line 608). The UI shows a `FOR CLINICAL OWNER REVIEW` badge and the heading "Verified Kiro flow-patcher Repair Preview". The intent is met, but the wording is not "strictly" the guardrail text.

## 4. Headers and E2E report
- `apps/crypt-lock/dist/_headers` and `apps/triage-witness/dist/_headers` are identical and both set COOP `same-origin`, COEP `require-corp` and CORP `same-origin` on `/*`. Both also set immutable caching on `/wasm/*`.
- `z3-built.wasm.gz` is 8,940,697 bytes in both dists, far below 25 MiB.
- `benchmarks/playwright-e2e-report.json` (2026-12-02T12:15:48Z) has `passed: true`, `crossOriginIsolated: true` for both apps and `pageErrors: []` for both. It also records:
  - Crypt-lock: room 1 deadlock detected, 3-rune MUS present, cheat rejected on Check 3, Kiro patch passed all 3 checks.
  - Triage: `Id10304_a` discovered, 3-clause MUS, family-interview copy present, zero spooky copy, DigitVA citation present, live dual-engine split detected, WHO patch passed all 3 checks.
- Note: `randomControlZeroOf220` is `false` in the report. The code renders a "reached v1.1" count from 220 random trials. The report does not state what `false` means. If the intended claim is that random sampling finds 0 of 220, this flag contradicts it. The owner should check this.
- The report is dated before the dist files (Dec 2 17:49), so it may predate the current build. Re-run Playwright if the dist changed since then.

## Not verified here
Repo hygiene (checklist item 1) and a fresh Playwright run were not executed. The working tree has uncommitted changes: `benchmarks/zero-dq-audit.json` modified, plus untracked room2 presets, `benchmarks/KIRO_INVARIANT_REVIEW.md`, gate receipts, kirocrew prompts and adapter tests.
