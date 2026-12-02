# Oracle PBT Summary

Suite: `packages/branchwitness-core/tests/oracle.pbt.test.ts` (Vitest + fast-check, `pnpm test`, 12 tests, ~23 s, all pass).
It uses only `StateWorkflowIR`. Oracles never call Z3. Seeds are fixed and logged.

| Property | Runs | Oracle | Result |
|---|---|---|---|
| P1a BMC (K=6, 3-4 zones, 2 flags, one-way/gated/toggle edges) | 110 | Exhaustive state graph, forward BFS and backward winning fixpoint | `goalReachable`, `deadlockKind` and trap state match. Mix: 44 NONE, 52 UNREACHABLE_GOAL, 14 REACHABLE_SOFT_LOCK |
| P1b DAG (3-4 inputs, nested ite guards, mutated after-IR) | 110 | Brute-force truth table | Per-outcome reachability, divergence set, kind and before/after reachability match |
| P2 MUS | 25 DAG + 25 BMC | Brute-force SAT of MUS and of MUS minus each clause; BFS for BMC relaxations | `isDeletionMinimal` true, MUS UNSAT, every single drop SAT |
| P3 gate | 40 random + mutation cases | Oracle for the 3 obligations | Bypass mutations give CONFIRMED_SPEC_VIOLATION on Check 3. Valid repairs give PROVEN_SAFE_SCOPED. DAG collateral change rejected |

Total fast-check runs: 285, 0 failures. `disposeZ3()` runs in `afterAll`.
Scope: claims hold for the generated models and horizon K=6 only.
Gaps: task 6.4 asks for 200+ per mode (this has 110). Empty-MUS rule is not asserted separately.
