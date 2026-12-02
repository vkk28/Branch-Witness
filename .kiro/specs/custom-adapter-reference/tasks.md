# Implementation Plan: Custom Adapter Reference

## Overview

Implementation language: TypeScript (per design). The plan rewrites `templates/custom-adapter/src/index.ts` as a compact (<70 lines) escrow `DomainAdapter`, builds the relocated PBT suite `templates/custom-adapter/adapter.pbt.test.ts` (BFS oracle plus fast-check properties), then fixes repository layout and docs. `packages/branchwitness-core` is not modified. All proof claims are scoped to the escrow model and `BMC K=N` for K in 2..8.

## Tasks

- [x] 1. Rewrite the escrow reference adapter
  - [x] 1.1 Implement `EscrowWorkflow`, state constants, and `compileToIR` in `templates/custom-adapter/src/index.ts`
    - Replace the starter adapter; import only from `@branchwitness/core`
    - 5 states for `v1` (Created, Funded, Disputed, Closed, Refunded); `v2` adds Arbitration and routes every Disputed outgoing transition to it, with the refund transition left defined in the table
    - Omit `issue_receipt` when `receipt` is off and `refund` when `refund` is off; goal is `state == Closed`; add the receipt milestone in `requiredMilestones` when `receipt` is on
    - Keep Refunded as a non-deadlocked terminal; no clinical or dungeon vocabulary
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 3.1, 3.2, 3.3, 3.4_

  - [x] 1.2 Implement `extractInputSteps`, `replay`, and unmodeled-version handling
    - `extractInputSteps` maps `WitnessTraceStep[]` to action names; `replay` re-simulates without Z3
    - A version other than `v1`/`v2` yields an `unmodeled` entry and the verdict `UNKNOWN_UNMODELED` without calling Core
    - Confirm the whole file stays under 70 lines
    - _Requirements: 1.1, 3.5, 8.3_

- [x] 2. Build the PBT suite at the new location
  - [x] 2.1 Create `templates/custom-adapter/adapter.pbt.test.ts` with the BFS oracle and scaffolding
    - Implement `successors`, `reachableWithin`, and `oracle` (goalReachable, deadlockKind, reachable deadlock states, milestone preservation) in plain TypeScript without calling Core solver functions
    - Define the shared fast-check arbitrary (`version` in v1/v2, `refund`, `receipt` booleans, `horizon` integer 2..8) and `numRuns: 100`
    - Add `afterAll(() => disposeZ3())`
    - Use test titles containing "PBT" and "Correctness Property"
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7_

  - [x]* 2.2 Write property test for deadlock kind
    - **Property 1: Deadlock kind matches BFS oracle**
    - **Validates: Requirements 5.1**

  - [x]* 2.3 Write property test for goal reachability
    - **Property 2: Goal reachability matches BFS oracle**
    - **Validates: Requirements 5.2**

  - [x]* 2.4 Write property test for scoped safe verdict
    - **Property 3: Zero reachable deadlocks implies PROVEN_SAFE_SCOPED with BMC scope metadata**
    - **Validates: Requirements 5.3**

  - [x]* 2.5 Write property test for confirmed deadlock verdict
    - **Property 4: At least one reachable deadlock implies CONFIRMED_DEADLOCK**
    - **Validates: Requirements 5.4**

  - [x]* 2.6 Write property test for the v2 Arbitration MUS
    - **Property 5: v2 Arbitration deadlock yields a non-empty MUS**
    - **Validates: Requirements 5.5**

  - [x]* 2.7 Write property test for repair gate Check 1
    - **Property 6: Repair gate Check 1 agrees with oracle zero-deadlock reachability**
    - Name each asserted result with a Typed_Verdict and state the Horizon scope in the assertion message
    - **Validates: Requirements 6.1, 6.5**

  - [x]* 2.8 Write property test for repair gate Check 2
    - **Property 7: Repair gate Check 2 agrees with oracle goal-path existence**
    - **Validates: Requirements 6.2, 6.5**

  - [x]* 2.9 Write property test for repair gate Check 3
    - **Property 8: Repair gate Check 3 agrees with oracle milestone preservation**
    - **Validates: Requirements 6.3, 6.5**

  - [x]* 2.10 Write property test for unrecognized versions
    - **Property 9: Unrecognized version never silently reports safety**
    - **Validates: Requirements 3.5, 8.3**

  - [x]* 2.11 Write property test for flag-conditional transitions
    - **Property 10: Flag-disabled transitions are absent from the compiled IR**
    - **Validates: Requirements 3.3, 3.4**

  - [x]* 2.12 Write unit tests for fixed examples
    - `v2` with refund enabled gives `CONFIRMED_DEADLOCK` with a non-empty MUS
    - A hand-built repair that removes `Disputed` or the goal state is rejected by `verifyRepairGate`
    - An unrecognized version gives `UNKNOWN_UNMODELED`
    - _Requirements: 5.5, 6.4, 3.5_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Repository layout and docs
  - [x] 4.1 Delete `templates/custom-adapter/tests/adapter.pbt.test.ts`
    - Remove the now-empty `tests/` directory if nothing else is in it
    - Leave `vitest.config.ts` unchanged; the `templates/**/*.test.ts` glob already discovers the new file
    - _Requirements: 7.1, 7.2_

  - [x] 4.2 Update `templates/custom-adapter/tsconfig.json`
    - Set `include` to `["src/**/*.ts", "adapter.pbt.test.ts"]`
    - _Requirements: 7.2_

  - [x] 4.3 Update `templates/custom-adapter/package.json`
    - Remove references to the old test path, the 60-line limit, and the former adapter behavior
    - _Requirements: 7.5_

  - [x] 4.4 Update `templates/custom-adapter/README.md`
    - Replace the "~60 lines" claim with "<70 lines" and point to `adapter.pbt.test.ts`
    - Describe every result with a Typed_Verdict; state that `PROVEN_SAFE_SCOPED` applies within `BMC K=N` and does not imply global correctness
    - No Kiroween-themed copy
    - _Requirements: 7.5, 8.1, 8.2, 8.4_

- [x] 5. Final checkpoint - Ensure all tests pass
  - Run `pnpm test` and `pnpm lint:boundaries` from the repository root; confirm zero failures, zero unhandled errors, zero boundary violations, and no changes under `packages/branchwitness-core`.
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 7.3, 7.4, 7.6_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Task 2.1 is not optional because Requirements 4 and 7 require the test file to exist at the new path
- Each task references specific requirements for traceability
- Property tests validate universal correctness properties; unit tests cover fixed examples
- Claims stay scoped to the escrow model and `BMC K=N`

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3"] },
    { "id": 5, "tasks": ["2.4"] },
    { "id": 6, "tasks": ["2.5"] },
    { "id": 7, "tasks": ["2.6"] },
    { "id": 8, "tasks": ["2.7"] },
    { "id": 9, "tasks": ["2.8"] },
    { "id": 10, "tasks": ["2.9"] },
    { "id": 11, "tasks": ["2.10"] },
    { "id": 12, "tasks": ["2.11"] },
    { "id": 13, "tasks": ["2.12"] },
    { "id": 14, "tasks": ["3"] },
    { "id": 15, "tasks": ["4.1", "4.2", "4.3", "4.4"] },
    { "id": 16, "tasks": ["5"] }
  ]
}
```
