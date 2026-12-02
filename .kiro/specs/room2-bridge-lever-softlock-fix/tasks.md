# Implementation Plan

All solver claims are scoped to the checked model (BMC K=10, scoped Z3 results) and use the typed verdicts from `@branchwitness/core`. `packages/branchwitness-core` is not modified. Do not hand-edit receipts. Invoke `killThreads(api.em)` or `disposeSolver()` before any CLI or script exits so Z3 pthreads do not hang.

- [x] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Crossing the Crumbling Bridge With the Lever Off Soft-Locks Room 2
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that demonstrate the bug exists
  - **Scoped PBT Approach**: The bug is deterministic, so scope the property to the concrete failing case: any move sequence from Start (3,1) that steps off the bridge at (5,1) while `leverOn = false`
  - Create the test at `apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts` (outside `packages/branchwitness-core`, which must not import `apps/*`). Use `fast-check` (already a root devDependency) and the real `CryptEngine` from `apps/crypt-lock/src/adapter/crypt-engine.ts`
  - Use fast-check to generate move sequences over {N,S,E,W} up to length 10, filter by `isBugCondition(X)` from the design (steps off (5,1) while `leverOn = false`), and replay on the preset the test is pointed at
  - Assert the expected behavior from the design: from the final state, Exit stays reachable (BFS over the engine state space finds a path to `reachedExit`)
  - Run on UNFIXED code by pointing the property at `room2-bridge-trap.json`. Note that this task and the gate regression test in task 5 share one file. The property takes the preset as a parameter, and the fix-checking run in task 3.2 points it at `room2-bridge-repaired.json`
  - Also assert concrete cases on the trap preset: East x4 then West gives `blockedReason = "collapsed_bridge"` and `collapsedBridges = ["5,1"]`; after taking the relic at (7,1), moving East into (9,1) gives `exit_gate_locked`
  - Record the bridge step-back edge case (step onto (5,1), then West) as informational only. The concrete engine collapses the bridge, while the BMC IR models only a one-way crossing
  - Run the test on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists)
  - Document counterexamples found (for example, "East, East, East, East from Start leaves the player at (7,1) with `leverOn = false` and no path to Exit")
  - Mark task complete when the test is written, run, and the failure is documented
  - _Requirements: 1.1, 1.3_

- [x] 2. Re-run the solver check on the unfixed trap preset and record the MUS (BEFORE implementing fix)
  - Check whether the `branchwitness-mcp` tool `check_deadlocks_and_mus` is callable in this session (wired in `.kiro/settings/mcp.json`)
  - If available, call it through MCP on `apps/crypt-lock/src/presets/room2-bridge-trap.json` at BMC K=10 and record verdict, `deadlockKind`, `trapTrace`, `mus.clauseIds`, `mus.isDeletionMinimal` and `solveMs`
  - If the MCP tool is not callable, rebuild the CLI if `dist` may be stale (`pnpm build:core` and `pnpm build:cli`), then run `node packages/branchwitness-cli/dist/cli.js check apps/crypt-lock/src/presets/room2-bridge-trap.json --json`. State in the notes that this is the CLI path and that MCP/CLI equivalence is inferred from `packages/branchwitness-mcp/src/server.ts`, not tested
  - **EXPECTED OUTCOME**: verdict `CONFIRMED_DEADLOCK`, `deadlockKind = REACHABLE_SOFT_LOCK`, one-step `trapTrace`, deletion-minimal MUS `lever_in_west_courtyard`, `crumbling_bridge_collapsed_0`, `exit_gate_requires_lever_9_1`
  - If the MUS differs from the design, stop and revisit the design before applying any patch
  - Label `solveMs` as local Z3 solve time after the one-time 9.05 MB `z3-built.wasm.gz` load
  - Save the output as supporting evidence under `benchmarks/` only if the project convention for receipts allows it. Do not hand-edit it
  - _Requirements: 1.2, 2.2_

- [x] 3. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Protected Progression and Untouched Tiles
  - **IMPORTANT**: Follow observation-first methodology
  - Observe on the UNFIXED trap preset: lever-first routes (West to (1,1), then East to Exit with the relic) reach Exit with `hasRelic = true` and `leverOn = true`; sequences confined to x <= 4 never collapse a bridge; `canUnlockExitGate` is false without the relic or without the lever
  - Add the properties to `apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts` using fast-check, parameterized by preset
  - Property: for random move sequences where NOT `isBugCondition`, the observed outcome (position, `hasRelic`, `leverOn`, `reachedExit`, `blockedReason`) is recorded on the trap preset and, in the cross-preset comparison from task 4.2, must equal the repaired preset. `collapsedBridges` is excluded from equality by design
  - Property: for random sequences up to length 10, any sequence that reaches Exit has `hasRelic` and `leverOn` both true
  - Unit-style checks: `exitGateRequires` is `{ ironKey: false, lever: true, relic: true }`, milestone `altar_relic_required` (`varName: hasRelic`), width 12, height 3, horizon 10
  - Run the tests on UNFIXED code (trap preset)
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - Mark task complete when the tests are written, run, and passing on unfixed code
  - _Requirements: 3.1, 3.2_

- [x] 4. Fix for Room 2 Crumbling Bridge / South Crypt Lever soft-lock

  - [x] 4.1 Verify the fix artifact and tile diff
    - The fix is data-only and `apps/crypt-lock/src/presets/room2-bridge-repaired.json` already exists. Do not rewrite it unless the review finds an inaccuracy
    - Confirm `tiles[17]` (x=5, y=1) is `floor` in the repaired preset and `crumbling_bridge` in the trap preset
    - Confirm that no other tile differs, and that `exitGateRequires`, `requiredMilestones`, width, height and horizon match between the two presets
    - Confirm the `id`, `name`, `subtitle` and `description` of the repaired preset describe the single-tile change accurately, and fix them only if they do not
    - Leave `room2-bridge-trap.json` unchanged. It is the defect fixture and Check 1 on it must keep returning `CONFIRMED_DEADLOCK`
    - Do not modify engine code or `packages/branchwitness-core`. Run `pnpm lint:boundaries` to confirm the isolation invariant holds
    - Note for the owner: the repair removes the bridge hazard from Room 2. Keeping the bridge as a hazard would be a scope change to confirm with the owner. The "North Vault" and "Vault Key" mentioned in the original report do not exist in the preset
    - _Bug_Condition: isBugCondition(X) where X steps off (5,1) while leverOn = false_
    - _Expected_Behavior: no reachable soft-lock at BMC K=10 and Exit reachable with a replayable trace_
    - _Preservation: exitGateRequires, milestone, grid size, horizon and all tiles except index 17 unchanged_
    - _Requirements: 2.1, 2.2, 2.3, 3.1, 3.2_

  - [x] 4.2 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - No Reachable Soft-Lock After Bridge Reinforcement
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - Point the same property at `room2-bridge-repaired.json`
    - The test from task 1 encodes the expected behavior. When it passes, the expected behavior is satisfied
    - **EXPECTED OUTCOME**: Test PASSES (confirms bug is fixed)
    - _Requirements: 2.1, 2.3_

  - [x] 4.3 Verify preservation tests still pass
    - **Property 2: Preservation** - Protected Progression and Untouched Tiles
    - **IMPORTANT**: Re-run the SAME tests from task 3 - do NOT write new tests
    - Run the preservation tests against the repaired preset, including the trap-versus-repaired comparison for sequences where NOT `isBugCondition`
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.1, 3.2_

- [x] 5. Re-run the check on the repaired preset through branchwitness-mcp
  - Check whether `check_deadlocks_and_mus` is callable through the `branchwitness-mcp` server in this session
  - If available, call it on `apps/crypt-lock/src/presets/room2-bridge-repaired.json` at BMC K=10 and record verdict, `deadlockKind`, `goalReachable`, CEGAR iterations and `solveMs`
  - If not available, use `node packages/branchwitness-cli/dist/cli.js check apps/crypt-lock/src/presets/room2-bridge-repaired.json --json` and state in the notes that MCP was not callable
  - **EXPECTED OUTCOME**: verdict `PROVEN_SAFE_SCOPED`, `deadlockKind = NONE`, `goalReachable = true`, scope "scoped Z3 UNSAT, 0 reachable soft-locks within BMC K=10". Do not describe this as global bug-freeness
  - If the verdict differs, stop and report, and do not refresh the receipt
  - _Requirements: 2.1, 2.3_

- [x] 6. Refresh the repair-gate receipt
  - Run `node packages/branchwitness-cli/dist/cli.js gate --mode bmc apps/crypt-lock/src/presets/room2-bridge-repaired.json --json --out benchmarks/gate-receipts/room2-bridge-repaired-gate.json`
  - Do not hand-edit the receipt. Check that the CLI exit code is 0 and that the process exits without hanging (Z3 pthreads disposed)
  - Read the refreshed `benchmarks/gate-receipts/room2-bridge-repaired-gate.json` and confirm: Check 1 `UNSAT`, Check 2 `SAT` with a witness trace that replays in the real `CryptEngine`, Check 3 `UNSAT` for both "Exit without relic" and "Exit without lever"
  - Review the `git diff` of the receipt. Expected differences are timings and timestamps only, labeled as local solve and replay time after the one-time WASM load. Any change in verdict or check status needs investigation
  - Confirm the `stop-repair-gate` hook accepts the receipt
  - _Requirements: 2.1, 2.2, 2.3, 3.1, 3.4_

- [x] 7. Add the fast-check / repair-gate regression test for Checks 1, 2 and 3
  - **Property 3: Regression** - Room 2 Repair Gate Checks 1, 2 and 3
  - Extend `apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts`. Include "PBT" or "Correctness Property" in the `describe` name so `pnpm test:pbt` picks it up. Confirm the root `vitest` config includes `apps/**/tests`, and adjust the include only if it does not
  - Check 1: assert `checkBmcDeadlocksAndMus` (or the adapter equivalent) on the repaired preset returns `PROVEN_SAFE_SCOPED` with `deadlockKind = NONE` at K=10, and on the trap preset returns `CONFIRMED_DEADLOCK` with the 3-clause MUS above
  - Check 2: assert the gate's witness trace for the repaired preset is non-empty, ends at Exit, and replays in `CryptEngine` with `hasRelic` and `leverOn` true at Exit. Add a fast-check property that every move sequence the engine accepts into Exit on the repaired preset carries both flags
  - Check 3: assert "Exit reached without relic" and "Exit reached without lever" are both UNSAT at K=10 on the repaired preset
  - Anti-cheat: assert a candidate that drops `lever` from `exitGateRequires` (a copy of the repaired preset with the requirement removed, the naive cheat) is rejected by the gate. Also assert the stored `room1-naive-cheat` gate result is still rejected
  - Preset diff: assert exactly one tile index (17) differs between the trap and repaired presets, going from `crumbling_bridge` to `floor`
  - Other presets: assert `room1-softlock`, `room1-patched`, `room1-kiro-repaired` and `room1-naive-cheat` keep their existing typed verdicts from their stored receipts
  - Dispose the solver (`disposeSolver()` or `killThreads(api.em)`) in `afterAll` so the test runner exits cleanly
  - If the Z3 WASM cannot load in the vitest environment, report that limitation rather than mocking the solver. A mocked solver would not support the claims above
  - Run: `pnpm vitest run apps/crypt-lock/tests/room2-bridge-repair-gate.pbt.test.ts`
  - **EXPECTED OUTCOME**: All tests PASS on the repaired preset
  - _Requirements: 2.1, 2.2, 2.3, 3.1, 3.3, 3.4_

- [x] 8. Checkpoint - Ensure all tests pass
  - Run `pnpm test`, `pnpm test:pbt` and `pnpm lint:boundaries`
  - Confirm `git status` shows changes only in the new test file, the refreshed receipt and, if needed, the repaired preset metadata. `room2-bridge-trap.json` and `packages/branchwitness-core` must be unchanged
  - Ensure all tests pass, ask the user if questions arise.
