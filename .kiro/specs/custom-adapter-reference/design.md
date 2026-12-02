# Design Document

## Overview

This feature rewrites `templates/custom-adapter/src/index.ts` as a compact (<70 line) reference `DomainAdapter` for a versioned escrow workflow, and replaces `templates/custom-adapter/tests/adapter.pbt.test.ts` with a new flat file `templates/custom-adapter/adapter.pbt.test.ts` that cross-checks `checkBmcDeadlocksAndMus` and `verifyRepairGate` from `@branchwitness/core` against an independent breadth-first-search (BFS) oracle written directly in the test file.

Confirmed facts that drive this design (read directly from source):

- `checkBmcDeadlocksAndMus(ir: StateWorkflowIR): Promise<BmcDeadlockResult>` — `packages/branchwitness-core/src/solver.ts:1054`. `BmcDeadlockResult` (`types.ts`) has fields `verdict`, `deadlockKind: "NONE" | "UNREACHABLE_GOAL" | "REACHABLE_SOFT_LOCK"`, `goalReachable: boolean`, `winningTrace?`, `trapTrace?`, `trapState?`, `mus?`, `cegarIterations`, `horizon`, `solveMs`, `scopeSummary`.
- `verifyRepairGate(input: RepairGateInput): Promise<RepairGateResult>` — `solver.ts:1253`. `RepairGateResult` has `passed: boolean`, `verdict`, `checks: [GateCheckResult, GateCheckResult, GateCheckResult]`, `totalSolveMs`, `scopeSummary`. Each `GateCheckResult` has `checkNumber: 1|2|3`, `expected: "UNSAT"|"SAT"`, `actual: "UNSAT"|"SAT"|"UNKNOWN"`, `passed`, `detail`, optional `witnessTrace`, `mus`, `violatedMilestoneId`.
- `disposeZ3(): Promise<void>` is defined in `z3-runtime.ts` and re-exported from `packages/branchwitness-core/src/index.ts` via `export * from "./z3-runtime.js"`.
- Root `vitest.config.ts` `test.include` is `["packages/**/*.test.ts", "apps/**/*.test.ts", "templates/**/*.test.ts"]`. A file at `templates/custom-adapter/adapter.pbt.test.ts` matches `templates/**/*.test.ts`; a file inside `templates/custom-adapter/tests/` also matches today, so Requirement 7.1/7.2 are about relocation, not discoverability per se — the old location must be deleted.
- Root `package.json` devDependencies pin `fast-check@^3.23.2` and `vitest@^3.1.1`; both are present as hoisted packages in root `node_modules` (`fast-check@3.23.2`, `vitest@3.2.7...`). `pnpm-workspace.yaml` includes `templates/*`, and `templates/custom-adapter/node_modules/@branchwitness/core` is a symlink into `packages/branchwitness-core`, confirming workspace resolution is live without adding local devDependencies to the template's `package.json`.
- `templates/custom-adapter/tsconfig.json` extends `../../tsconfig.base.json` with `"include": ["src/**/*.ts"]` only. This does **not** cover a test file living at the template root (`adapter.pbt.test.ts`, outside `src/`), so this design adds `"adapter.pbt.test.ts"` to `include`.

## Architecture

```
templates/custom-adapter/
├── src/
│   └── index.ts              # EscrowAdapter: DomainAdapter<EscrowWorkflow, ...> (<70 lines)
├── adapter.pbt.test.ts       # NEW location — BFS oracle + fast-check PBT suite
├── tsconfig.json             # include widened to cover the root-level test file
├── package.json               # description/line-count text corrected
└── README.md                  # Typed_Verdict-based copy, no Kiroween theming
```

`templates/custom-adapter/tests/adapter.pbt.test.ts` is deleted (Requirement 7.1).

No changes are made under `packages/branchwitness-core/**` (Requirement 7.4). The adapter imports only from `@branchwitness/core` and Node/language built-ins (Requirement 1.4), consistent with the Core Skeleton Isolation Policy.

### Component responsibilities

| Component | Responsibility |
|---|---|
| `EscrowAdapter` (`src/index.ts`) | Implements `DomainAdapter<EscrowWorkflow, string, EscrowTrace>`. Compiles `(version, refund, receipt)` into a `StateWorkflowIR` in `"bmc"` mode. Provides `extractInputSteps` and `replay` for witness traces. |
| `EscrowWorkflow` | Plain data type: `{ id: string; version: "v1" | "v2"; refund: boolean; receipt: boolean }`. |
| BFS_Oracle (`adapter.pbt.test.ts`) | Pure-TypeScript exhaustive reachability over the same transition semantics, computed independently of Z3, used as the ground truth the PBT suite compares Core's output against. |
| PBT_Suite (`adapter.pbt.test.ts`) | fast-check property driving `version`, `refund`, `receipt`, `horizon` generators; asserts Core's verdicts/fields equal the oracle's; calls `disposeZ3` in `afterAll`. |

## Escrow State Model

5 states for `v1`: `Created(0)`, `Funded(1)`, `Disputed(2)`, `Closed(3)` plus `Refunded(1)` reuse — to keep exactly 5 *distinct* states while matching Requirement 1.3 ("exactly 5 states for `v1`"), the model uses: `Created(0)`, `Funded(1)`, `Disputed(2)`, `Closed(3)`, and a nonzero integer flag `receiptIssued` is modeled as a second boolean variable (not a state), so the `state` enum itself has exactly 5 values: `0=Created, 1=Funded, 2=Disputed, 3=Closed, 4=Refunded`.

- `v1` transitions:
  - `fund`: `Created → Funded`
  - `issue_receipt` (if `receipt`): `Funded → Funded` with `hasReceipt := true`
  - `dispute`: `Funded → Disputed`
  - `close` (requires `hasReceipt` iff `receipt` enabled... see note below): `Funded → Closed`
  - `refund` (if `refund` enabled): `Disputed → Refunded`
- `v2` adds state `5=Arbitration` (Requirement 2.2, sixth state). Every outgoing transition of `Disputed` is routed to `Arbitration` instead of its `v1` target (Requirement 2.3): `dispute`'s target is unaffected (it's incoming), but `refund`'s source `Disputed` is replaced by routing `Disputed → Arbitration` unconditionally, and `Arbitration` has no transition to `Refunded` (Requirement 2.4). The `refund` transition itself remains defined in the transition table with its original guard (`state == Disputed`), satisfying Requirement 2.5 ("left in the transition table while unreachable"), because once `v2` routes `Disputed → Arbitration` as the only enabled move, `Disputed` is never revisited and the dormant `refund` transition's guard is never satisfied.

Goal state: `Closed` (settlement). `Refunded` is a terminal non-goal state (not a deadlock — it is an intentional terminal resolution path, so it is excluded from deadlock classification by giving it a self-loop no-op, consistent with how `checkBmcDeadlocksAndMus`'s no-op/stutter semantics treat terminal states as non-deadlocked as long as they are not required to progress).

`Arbitration` in `v2` has no outgoing transition to `Closed` or `Refunded`, so it is a true deadlock state once entered and `Disputed` is reachable — this is the intended subtle regression the feature demonstrates.

### Flags and omission (Requirement 3.3, 3.4)

- When `receipt` is disabled, the adapter omits the `issue_receipt` transition from the `transitions` array entirely (not just disabling its guard), and `close`'s guard does not reference `hasReceipt`.
- When `refund` is disabled, the adapter omits the `refund` transition entirely.
- `requiredMilestones` is set for `v1`/`v2` when `receipt` is enabled: `hasReceipt == true` must hold at the goal step, mirroring the pattern already used by the existing starter adapter's `receipt_mandatory` milestone. This gives Requirement 6.3 (Check 3 / protected progression) a concrete milestone to verify.

### Unknown version (Requirement 3.5)

`compileToIR` throws a typed sentinel (`UnmodeledVersionError`) is avoided to keep the adapter minimal; instead, `compileToIR` returns an `StateWorkflowIR` whose `unmodeled` array contains an entry describing the unrecognized version, and the adapter's public verification path (used by the PBT suite and documented in the README) treats a non-`"v1"|"v2"` version by short-circuiting to the verdict `UNKNOWN_UNMODELED` before calling into Core, per Requirement 3.5 and Requirement 8.3's "surface `UNKNOWN_UNMODELED` instead of reporting the construct as safe."

## Components and Interfaces

```typescript
// templates/custom-adapter/src/index.ts
import {
  E,
  type DomainAdapter,
  type IRTransition,
  type ScalarValue,
  type StateWorkflowIR,
  type WitnessTraceStep,
} from "@branchwitness/core";

export interface EscrowWorkflow {
  id: string;
  version: "v1" | "v2";
  refund: boolean;
  receipt: boolean;
}

export interface EscrowTrace {
  reachedClosed: boolean;
  steps: string[];
}

// State ints: 0=Created 1=Funded 2=Disputed 3=Closed 4=Refunded 5=Arbitration(v2 only)
export const EscrowAdapter: DomainAdapter<EscrowWorkflow, string, EscrowTrace> = {
  id: "escrow-reference",
  name: "Escrow Reference Adapter",
  compileToIR(wf: EscrowWorkflow): StateWorkflowIR { /* ... <70 total lines for file ... */ },
  extractInputSteps(witness): string[] { /* map WitnessTraceStep[] -> action[] */ },
  replay(wf, steps): EscrowTrace { /* pure re-simulation, independent of Z3 */ },
};
```

```typescript
// templates/custom-adapter/adapter.pbt.test.ts
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { checkBmcDeadlocksAndMus, disposeZ3, verifyRepairGate } from "@branchwitness/core";
import { EscrowAdapter, type EscrowWorkflow } from "./src/index.js";

// BFS_Oracle: plain-TS exhaustive reachability, independent of Core/Z3.
type OracleState = { s: number; receipted: boolean };
function successors(wf: EscrowWorkflow, st: OracleState): OracleState[] { /* ... */ }
function reachableWithin(wf: EscrowWorkflow, from: OracleState, k: number): Map<string, OracleState> { /* BFS */ }
function oracle(wf: EscrowWorkflow, k: number) { /* goalReachable, deadlockKind, trap-ness */ }

describe("Escrow reference adapter PBT: Core vs exhaustive BFS oracle", () => {
  afterAll(async () => { await disposeZ3(); });
  const arb = fc.record({
    version: fc.constantFrom("v1", "v2"),
    refund: fc.boolean(),
    receipt: fc.boolean(),
    horizon: fc.integer({ min: 2, max: 8 }),
  });
  it("PBT: checkBmcDeadlocksAndMus agrees with BFS oracle (Correctness Property) (100 runs)", async () => {
    await fc.assert(fc.asyncProperty(arb, async ({ horizon, ...flags }) => { /* ... */ }), { numRuns: 100 });
  });
  it("PBT: verifyRepairGate agrees with BFS oracle (Correctness Property) (100 runs)", async () => {
    await fc.assert(fc.asyncProperty(arb, async ({ horizon, ...flags }) => { /* ... */ }), { numRuns: 100 });
  });
});
```

Both test titles contain the literal substrings `"PBT"` and `"Correctness Property"` (Requirement 4.4), and `pnpm test:pbt`'s `--grep "PBT|Correctness Property|Oracle"` (existing root `package.json` script) will match them.

## Data Models

`StateWorkflowIR` (unchanged, from Core): `mode: "bmc"`, `horizon`, `vars: IRVar[]` (`state: int[0..5]`, `hasReceipt: bool`), `initialState`, `transitions: IRTransition[]`, `outcomes`, `goalExpr: E.eq(E.var("state"), E.int(3))`, `requiredMilestones`, `unmodeled`.

`EscrowWorkflow` is the adapter's only domain artifact type; it is a flat, serializable record with no nested state, matching `DomainAdapter<TArtifact, ...>`'s `compileToIR(artifact: TArtifact)` contract.

## Error Handling

- Unrecognized `version` values are handled by returning `UNKNOWN_UNMODELED` rather than throwing, satisfying Requirement 3.5 and the "never silently default to safe" rule in the honesty guardrails.
- `verifyRepairGate`'s `"bmc"` branch already returns `verdict: "CONFIRMED_SPEC_VIOLATION"` when Check 3 fails and `"CONFIRMED_DEADLOCK"` when Checks 1/2 fail (confirmed at `solver.ts:1340`-ish, the `allPassed`/`verdict` ternary following Check 3's construction) — the PBT suite asserts against these existing Core semantics rather than reimplementing verdict selection.
- Candidate repairs that remove the `Disputed` state or the goal state are represented in the test file as hand-built `StateWorkflowIR` patches (not generated by `EscrowAdapter`), and the suite asserts `verifyRepairGate` rejects them (`passed === false`), per Requirement 6.4.

## Repository and Tooling Changes

- Delete `templates/custom-adapter/tests/adapter.pbt.test.ts` (Requirement 7.1).
- Create `templates/custom-adapter/adapter.pbt.test.ts` (new flat location), matched by root `vitest.config.ts`'s `templates/**/*.test.ts` glob (Requirement 7.2) — no change to `vitest.config.ts` is required since the glob already covers this path.
- Update `templates/custom-adapter/tsconfig.json`'s `include` to `["src/**/*.ts", "adapter.pbt.test.ts"]` so `tsc -p tsconfig.json` type-checks the relocated test file.
- Update `templates/custom-adapter/package.json`'s `description` to drop the stale "60-line" claim (Requirement 7.5); no script changes needed since `pnpm test` is invoked from the repository root against `vitest.config.ts`, not per-package.
- Update `templates/custom-adapter/README.md`: replace the "~60 lines" claim with "<70 lines", update the file reference for the test suite to `adapter.pbt.test.ts` (no longer under `tests/`), describe every verification result using one of the 7 `Typed_Verdict`s, state that `PROVEN_SAFE_SCOPED` is scoped to `BMC K=N` and does not imply global correctness, and confirm no Kiroween-themed copy is present (Requirements 7.5, 8.1, 8.2, 8.4).
- `pnpm lint:boundaries` (`scripts/check-core-boundaries.mjs`) is expected to report zero violations because no file under `packages/branchwitness-core` changes and the adapter imports only `@branchwitness/core` (Requirement 7.6).

## Testing Strategy

**Unit/example tests** (in `adapter.pbt.test.ts`, alongside the property tests):
- Fixed `v2` + `refund` enabled example asserting `CONFIRMED_DEADLOCK` with a non-empty MUS once `Disputed` is reached (Requirement 5.5).
- Fixed example where a candidate repair deletes the `Disputed` state, asserting `verifyRepairGate` rejects it (Requirement 6.4).
- Fixed example verifying an unrecognized `version` value yields `UNKNOWN_UNMODELED` without calling Core (Requirement 3.5).

**Property tests**: the two `fc.asyncProperty` blocks described above, each with `numRuns: 100`, generators for `version ∈ {v1,v2}`, `refund: boolean`, `receipt: boolean`, `horizon ∈ [2,8]` (Requirement 4.2, 4.3).

**Teardown**: `afterAll(() => disposeZ3())` ensures no Z3 worker pthreads remain after the suite completes (Requirement 4.6, 4.7), following the Node CLI Pthread Hygiene rule in `AGENTS.md`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Deadlock kind matches BFS oracle

For any generated `version`, `refund`, `receipt`, and `horizon` in `[2,8]`, the `deadlockKind` field returned by `checkBmcDeadlocksAndMus` on the compiled escrow IR equals the deadlock kind (`"NONE"`, `"UNREACHABLE_GOAL"`, or `"REACHABLE_SOFT_LOCK"`) computed by the independent BFS oracle within the same horizon.

**Validates: Requirements 5.1**

### Property 2: Goal reachability matches BFS oracle

For any generated `version`, `refund`, `receipt`, and `horizon` in `[2,8]`, the `goalReachable` field returned by `checkBmcDeadlocksAndMus` equals whether the BFS oracle finds a path from the initial state to the `Closed` goal state within the same horizon.

**Validates: Requirements 5.2**

### Property 3: Zero reachable deadlocks implies PROVEN_SAFE_SCOPED with BMC scope metadata

For any generated `version`, `refund`, `receipt`, and `horizon`, if the BFS oracle finds zero reachable deadlock states within that horizon, then `checkBmcDeadlocksAndMus` reports verdict `PROVEN_SAFE_SCOPED` with a `scopeSummary` naming `BMC K=N` for that horizon.

**Validates: Requirements 5.3**

### Property 4: At least one reachable deadlock implies CONFIRMED_DEADLOCK

For any generated `version`, `refund`, `receipt`, and `horizon`, if the BFS oracle finds at least one reachable deadlock state within that horizon, then `checkBmcDeadlocksAndMus` reports verdict `CONFIRMED_DEADLOCK`.

**Validates: Requirements 5.4**

### Property 5: v2 Arbitration deadlock yields a non-empty MUS

For any generated `refund = true`, `receipt`, and `horizon` large enough for the BFS oracle to reach `Arbitration` from the initial state when `version = "v2"`, `checkBmcDeadlocksAndMus` reports `CONFIRMED_DEADLOCK` with a `mus.clauseIds` array that is non-empty.

**Validates: Requirements 5.5**

### Property 6: Repair gate Check 1 agrees with oracle zero-deadlock reachability

For any candidate repair IR and horizon, Check 1 of `verifyRepairGate` reports `"UNSAT"` (i.e. `checks[0].actual === "UNSAT"`) if and only if the BFS oracle finds zero reachable deadlock states in the patched model within that horizon.

**Validates: Requirements 6.1**

### Property 7: Repair gate Check 2 agrees with oracle goal-path existence

For any candidate repair IR and horizon, Check 2 of `verifyRepairGate` reports `"SAT"` with a non-empty witness trace if and only if the BFS oracle finds a path from the initial state to the goal state within that horizon.

**Validates: Requirements 6.2**

### Property 8: Repair gate Check 3 agrees with oracle milestone preservation

For any candidate repair IR and horizon, Check 3 of `verifyRepairGate` reports `"UNSAT"` if and only if the BFS oracle confirms that every protected progression milestone of the original model is preserved (never bypassed on any oracle-discovered path to the goal) in the patched model.

**Validates: Requirements 6.3**

### Property 9: Unrecognized version never silently reports safety

For any `version` value other than `"v1"` or `"v2"`, the adapter reports the verdict `UNKNOWN_UNMODELED` and never reports `PROVEN_SAFE_SCOPED` or any other verdict implying safety.

**Validates: Requirements 3.5, 8.3**

### Property 10: Flag-disabled transitions are absent from the compiled IR

For any `version`, `horizon`, and boolean `refund`/`receipt` flags, the compiled `StateWorkflowIR`'s `transitions` array contains a receipt-confirmation transition if and only if `receipt` is enabled, and contains a refund transition if and only if `refund` is enabled.

**Validates: Requirements 3.3, 3.4**

## Property Reflection

- Properties 1 and 2 are kept distinct because `deadlockKind` and `goalReachable` are independent fields that could diverge under an implementation bug (e.g. correct reachability but mis-classified deadlock kind); neither subsumes the other.
- Properties 3 and 4 are restatements of Property 1 specialized to the `"NONE"` vs. non-`"NONE"` cases, but they add the verdict-and-scope-metadata assertion (`PROVEN_SAFE_SCOPED`/`CONFIRMED_DEADLOCK` plus `BMC K=N` text) that Property 1 does not check, so they are kept as separate, non-redundant properties per Requirements 5.3/5.4's explicit verdict-naming language.
- Property 5 is a specialized instance of Property 4 restricted to the `v2`+`refund`+reachable-Arbitration case, but it additionally asserts a non-empty MUS, which Property 4 does not — kept separate to satisfy Requirement 5.5 precisely.
- Properties 6, 7, and 8 each cover a different one of the three independent repair-gate checks; none subsumes another since each targets a distinct `checks[n]` field and a distinct oracle computation (deadlock-freedom, goal-path existence, milestone preservation).
- Property 9 and Property 10 cover adapter-level compilation behavior (unmodeled input handling, flag-conditional transition presence) that is orthogonal to the Core-vs-oracle comparisons in Properties 1–8, so neither is redundant with them.
