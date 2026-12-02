# Requirements Document

## Introduction

This feature rewrites the starter Domain Adapter at `templates/custom-adapter/src/index.ts` as a compact reference adapter for a 5-state escrow workflow with a version flag. Version `v1` is a deadlock-free escrow. Version `v2` adds an `Arbitration` state that makes the refund path unreachable from `Disputed`, which produces a subtle deadlock. A new fast-check property-based test at `templates/custom-adapter/adapter.pbt.test.ts` compares the results of `checkBmcDeadlocksAndMus` and `verifyRepairGate` from `@branchwitness/core` against an exhaustive breadth-first-search oracle. The adapter stays domain-agnostic with respect to `apps/*` and leaves `packages/branchwitness-core` unchanged.

All proof claims in this feature are scoped to the checked escrow model and to a bounded-model-checking horizon of K between 2 and 8 (`BMC K=N`, Scoped Z3 UNSAT). No claim of global correctness is made.

## Glossary

- **Custom_Adapter**: The module `templates/custom-adapter/src/index.ts` that implements `DomainAdapter` for the escrow workflow.
- **Escrow_Model**: The 5-state escrow state machine defined by Custom_Adapter, parameterized by Version_Flag, Refund_Flag, and Receipt_Flag.
- **Version_Flag**: A parameter with value `v1` or `v2` that selects the Escrow_Model transition set.
- **Refund_Flag**: A boolean parameter that enables or disables the refund transition in the Escrow_Model.
- **Receipt_Flag**: A boolean parameter that enables or disables the receipt-confirmation transition in the Escrow_Model.
- **Arbitration_State**: The additional escrow state present only when Version_Flag is `v2`, entered from `Disputed`.
- **Disputed_State**: The escrow state from which refund is reachable in `v1` and unreachable in `v2`.
- **Core**: The package `packages/branchwitness-core`, the domain-agnostic Z3 verification skeleton.
- **BMC_Checker**: The `checkBmcDeadlocksAndMus` function exported by Core.
- **Repair_Gate**: The `verifyRepairGate` function exported by Core, which runs the 3 checks (Check 1 `UNSAT`, Check 2 `SAT` plus concrete replay, Check 3 `UNSAT`).
- **BFS_Oracle**: An exhaustive breadth-first-search reachability implementation in the test file, computed directly from the Escrow_Model transitions and independent of Z3.
- **Horizon**: The BMC bound K, an integer from 2 to 8 inclusive.
- **PBT_Suite**: The test file `templates/custom-adapter/adapter.pbt.test.ts`.
- **Typed_Verdict**: One of `CONFIRMED_DIVERGENCE`, `CONFIRMED_DEADLOCK`, `CONFIRMED_SPEC_VIOLATION`, `PROVEN_SAFE_SCOPED`, `ENGINE_SPLIT_DETECTED`, `INTENDED_CHANGE`, `UNKNOWN_UNMODELED`.
- **Root_Test_Runner**: The Vitest configuration at `vitest.config.ts` invoked by `pnpm test`.

## Requirements

### Requirement 1: Compact escrow reference adapter

**User Story:** As an adapter author, I want a compact escrow reference adapter, so that I can copy a working example of the `DomainAdapter` contract.

#### Acceptance Criteria

1. THE Custom_Adapter SHALL be located at `templates/custom-adapter/src/index.ts` and SHALL contain fewer than 70 lines.
2. THE Custom_Adapter SHALL implement the `DomainAdapter` interface exported by Core.
3. THE Escrow_Model SHALL define exactly 5 states for Version_Flag `v1`.
4. THE Custom_Adapter SHALL import only from `@branchwitness/core` and from Node or language built-ins.
5. THE Custom_Adapter SHALL exclude all imports from `apps/*`, `triage-witness`, `crypt-lock`, `rxform`, `rxeval`, and `@getodk/xforms-engine`.
6. THE Custom_Adapter SHALL exclude clinical and dungeon vocabulary from identifiers, comments, and string literals.

### Requirement 2: Version flag and subtle v2 deadlock

**User Story:** As an adapter author, I want a version flag that switches between a safe and a deadlocking escrow, so that I can see how a subtle regression appears in verification.

#### Acceptance Criteria

1. WHERE Version_Flag is `v1`, THE Escrow_Model SHALL permit a transition from Disputed_State to a refunded terminal state when Refund_Flag is enabled.
2. WHERE Version_Flag is `v2`, THE Escrow_Model SHALL include Arbitration_State as a sixth state.
3. WHERE Version_Flag is `v2`, THE Escrow_Model SHALL route every outgoing transition of Disputed_State to Arbitration_State.
4. WHERE Version_Flag is `v2`, THE Escrow_Model SHALL provide no path from Arbitration_State to the refunded terminal state.
5. WHERE Version_Flag is `v2` and Refund_Flag is enabled, THE Escrow_Model SHALL leave the refund transition defined in the transition table while remaining unreachable from Disputed_State.
6. WHEN a state in the Escrow_Model has no enabled outgoing transition and is not a terminal state, THE Escrow_Model SHALL classify that state as a deadlock state.

### Requirement 3: StateWorkflowIR generation

**User Story:** As an adapter author, I want the adapter to expose the escrow as a StateWorkflowIR, so that Core can verify it without domain knowledge.

#### Acceptance Criteria

1. WHEN the Custom_Adapter receives a Version_Flag, Refund_Flag, and Receipt_Flag, THE Custom_Adapter SHALL produce a `StateWorkflowIR` describing the corresponding Escrow_Model.
2. THE Custom_Adapter SHALL declare a goal state corresponding to successful settlement.
3. WHEN Receipt_Flag is disabled, THE Escrow_Model SHALL omit the receipt-confirmation transition from the generated `StateWorkflowIR`.
4. WHEN Refund_Flag is disabled, THE Escrow_Model SHALL omit the refund transition from the generated `StateWorkflowIR`.
5. IF the Custom_Adapter receives a Version_Flag other than `v1` or `v2`, THEN THE Custom_Adapter SHALL report the verdict `UNKNOWN_UNMODELED`.

### Requirement 4: Property-based test structure

**User Story:** As a maintainer, I want a property-based test comparing Core against an exhaustive oracle, so that the reference adapter demonstrates the correctness of Core's verdicts within a stated scope.

#### Acceptance Criteria

1. THE PBT_Suite SHALL be located at `templates/custom-adapter/adapter.pbt.test.ts`.
2. THE PBT_Suite SHALL use fast-check with `numRuns` set to 100.
3. THE PBT_Suite SHALL generate Version_Flag from `v1` and `v2`, Refund_Flag and Receipt_Flag as booleans, and Horizon as an integer from 2 to 8 inclusive.
4. THE PBT_Suite SHALL contain a test title that includes the text "PBT" and a test title that includes the text "Correctness Property".
5. THE PBT_Suite SHALL implement BFS_Oracle over the Escrow_Model transitions without calling Core solver functions.
6. THE PBT_Suite SHALL call `disposeZ3` from Core in an `afterAll` hook.
7. WHEN the PBT_Suite finishes, THE PBT_Suite SHALL leave no Z3 worker pthreads running.

### Requirement 5: BMC verdicts versus BFS oracle

**User Story:** As a maintainer, I want BMC verdicts checked against the oracle, so that deadlock and goal-reachability results are shown to agree with exhaustive search.

#### Acceptance Criteria

1. WHEN BMC_Checker is invoked for a generated Version_Flag, Refund_Flag, Receipt_Flag, and Horizon, THE PBT_Suite SHALL assert that the `deadlockKind` field equals the deadlock kind computed by BFS_Oracle within Horizon.
2. WHEN BMC_Checker is invoked for a generated Version_Flag, Refund_Flag, Receipt_Flag, and Horizon, THE PBT_Suite SHALL assert that the `goalReachable` field equals the goal reachability computed by BFS_Oracle within Horizon.
3. WHEN BFS_Oracle finds zero reachable deadlock states within Horizon, THE PBT_Suite SHALL assert that BMC_Checker reports the Typed_Verdict `PROVEN_SAFE_SCOPED` with scope metadata naming `BMC K=N` for the generated Horizon.
4. WHEN BFS_Oracle finds at least one reachable deadlock state within Horizon, THE PBT_Suite SHALL assert that BMC_Checker reports the Typed_Verdict `CONFIRMED_DEADLOCK`.
5. WHEN the generated Version_Flag is `v2` and Refund_Flag is enabled and Horizon is large enough for BFS_Oracle to reach Arbitration_State from the initial state, THE PBT_Suite SHALL assert that BMC_Checker reports `CONFIRMED_DEADLOCK` with a non-empty minimal unsatisfiable subset.

### Requirement 6: Repair gate versus BFS oracle

**User Story:** As a maintainer, I want the 3-check repair gate compared to the oracle, so that repairs of the `v2` deadlock are shown to be non-vacuous.

#### Acceptance Criteria

1. WHEN Repair_Gate is invoked on a candidate repair of the `v2` Escrow_Model, THE PBT_Suite SHALL assert that Check 1 reports `UNSAT` if and only if BFS_Oracle finds zero reachable deadlock states in the patched model within Horizon.
2. WHEN Repair_Gate is invoked on a candidate repair, THE PBT_Suite SHALL assert that Check 2 reports `SAT` with a concrete replay if and only if BFS_Oracle finds a path from the initial state to the goal state within Horizon.
3. WHEN Repair_Gate is invoked on a candidate repair, THE PBT_Suite SHALL assert that Check 3 reports `UNSAT` if and only if BFS_Oracle confirms that every protected progression requirement of the original model is preserved in the patched model.
4. IF a candidate repair removes the `Disputed` state or the goal state, THEN THE PBT_Suite SHALL assert that Repair_Gate rejects the repair.
5. THE PBT_Suite SHALL name the asserted result of each Repair_Gate comparison using a Typed_Verdict and SHALL state the Horizon scope in the assertion message.

### Requirement 7: Repository layout and test discovery

**User Story:** As a maintainer, I want the repository layout and tooling to match the new test location, so that `pnpm test` runs the suite cleanly.

#### Acceptance Criteria

1. WHEN the feature is complete, THE repository SHALL contain no file at `templates/custom-adapter/tests/adapter.pbt.test.ts`.
2. THE Root_Test_Runner SHALL discover `templates/custom-adapter/adapter.pbt.test.ts` through its `include` globs.
3. WHEN `pnpm test` is run from the repository root, THE Root_Test_Runner SHALL complete with zero failing tests and zero unhandled errors.
4. THE feature SHALL leave all files under `packages/branchwitness-core` unmodified.
5. IF `templates/custom-adapter/README.md` or `templates/custom-adapter/package.json` references the removed test path, the former 60-line limit, or the former adapter behavior, THEN THE feature SHALL update the conflicting text to match the new adapter and test location.
6. WHEN `pnpm lint:boundaries` is run from the repository root, THE boundary linter SHALL report zero violations for Core and for Custom_Adapter.

### Requirement 8: Typed and scoped claims

**User Story:** As a reader of verification output, I want claims to be typed and scoped, so that no result is read as a global guarantee.

#### Acceptance Criteria

1. THE README at `templates/custom-adapter/README.md` SHALL describe every verification result using a Typed_Verdict.
2. THE README at `templates/custom-adapter/README.md` SHALL state that `PROVEN_SAFE_SCOPED` applies to the Escrow_Model within `BMC K=N` and does not imply global correctness.
3. IF a construct in the Escrow_Model cannot be encoded by Core, THEN THE Custom_Adapter SHALL surface the verdict `UNKNOWN_UNMODELED` instead of reporting the construct as safe.
4. THE README at `templates/custom-adapter/README.md` SHALL exclude Kiroween-themed copy.
