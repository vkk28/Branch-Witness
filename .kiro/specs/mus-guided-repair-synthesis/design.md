# Design Document: MUS-Guided Repair Synthesis

## Overview

Repair synthesis is a thin orchestration layer over primitives Core already has: deadlock / reachability checks with deletion-minimal MUS extraction, and the 3-Check Repair Gate. The new code decides *which* candidates to check and *what counts as verified*; adapters decide *how* to express an edit in their artifact. Adapters never decide whether an edit is acceptable.

```mermaid
flowchart LR
    A["Artifact (room / XForm / flowchart / escrow / IR)"] --> D["Defect check + deletion-minimal MUS"]
    D --> P["proposeRepairs(artifact, defect)\nor IR-level relaxations"]
    P --> G["verifyRepairGate\nCheck 1 UNSAT · Check 2 SAT · Check 3 UNSAT"]
    G -->|all pass| R["Concrete replay of Check 2 witness\nCryptEngine · rxeval · xforms-engine · flowchart · IR interpreter"]
    G -->|Check 3 fails| X["REJECTED_CHECK3\n+ bypass trace / divergent outcomes"]
    G -->|Check 1 fails only| C["chain one follow-up edit\n(depth + 1)"]
    R -->|qualifies| OK["CERTIFIED"]
    R -->|does not qualify| RR["REJECTED_REPLAY"]
```

## Architecture

| Layer | Location | Responsibility |
|---|---|---|
| Orchestration | `packages/branchwitness-core/src/repair-synthesis.ts` | Search over proposals, gate every candidate, replay, rank, classify |
| Solver backend | `RepairSolverBackend` (`nodeRepairBackend` in Node, `Z3WorkerClient` in browsers) | `checkBmcDeadlocksAndMus`, `checkDagReachabilityAndMus`, `verifyRepairGate` |
| IR interpreter | `packages/branchwitness-core/src/replay.ts` (`evaluateExpr`, `replayBmcActions`) | Solver-independent replay for adapters without a runtime |
| Grid-room edits | `packages/adapter-cryptlock/src/repair.ts` | MUS clause id -> tile / rule edits with a cost ladder |
| Form edits | `packages/adapter-xform/src/xform-repair.ts` | Single-conjunct `relevant` edits, with a compile-back equality check |
| Flowchart edits | `packages/adapter-xform/src/triage-flowchart.ts` | Single-rule removals + fixpoint interpreter |
| Runner | `packages/branchwitness-cli/src/repair-runner.ts` | Picks adapter + replay per artifact kind; shared by CLI `repair` and MCP tool 6 |
| UI | `apps/crypt-lock/src/App.tsx`, `apps/triage-witness/src/components/RepairCandidates.tsx` | Run in the Z3 worker, show certified and rejected candidates |
| Explorer | `packages/skeleton-explorer` | Three domains, one IR, live escrow verification |

### Key decisions

- **Backend injection instead of a new worker message.** `synthesizeVerifiedRepairs` is pure TypeScript calling three existing primitives, so browsers reuse the existing worker RPC and Node calls the solver directly. No new worker protocol, no domain code in Core.
- **Adapters propose, Core disposes.** `DomainAdapter.proposeRepairs` and `isQualifyingReplay` are optional. Without them Core falls back to IR relaxations and its IR interpreter, so the escrow adapter (no `proposeRepairs`) still gets verified repairs.
- **Replay is mandatory for certification.** A gate pass alone is `REJECTED_REPLAY` (`UNKNOWN_UNMODELED`) when there is no runtime, because a Z3 witness the real engine cannot reproduce is not a qualifying run.
- **DAG Allowed_Set is computed, not guessed.** Outcomes that depend on the target and were already unreachable may come back with it (e.g. `urgent_ob_escalation` behind `sharp_pain_faint`); everything else must stay unchanged.
- **Worker requests are serialized.** Zero-click boot issues overlapping requests; interleaving them on the shared Z3 context produced "Sort mismatch" errors, so the worker queues requests.

## Components and Interfaces

```ts
interface RepairSolverBackend {
  checkBmcDeadlocksAndMus(ir): Promise<BmcDeadlockResult>;
  checkDagReachabilityAndMus(ir, outcomeId): Promise<DagReachabilityResult>;
  verifyRepairGate(input): Promise<RepairGateResult>;
}

interface DomainAdapter<TArtifact, TInputStep, TTrace> {
  // ...existing compileToIR / extractInputSteps / replay
  proposeRepairs?(artifact, defect: RepairDefect, ir): RepairProposal<TArtifact>[];
  isQualifyingReplay?(artifact, trace, { targetOutcomeId, ir }): boolean;
}

synthesizeVerifiedRepairs({ backend, adapter?, artifact?, ir?, targetOutcomeId?, baselineIR?,
  allowedChangedOutcomes?, maxCandidates = 8, maxDepth = 2, replayCandidate?, onCandidate? })
  -> RepairSynthesisResult { defectFound, defectVerdict, verdict, candidates[], certified, gateCalls, scopeSummary }
```

MCP tool 6:

```text
synthesize_verified_repairs { artifactPath, targetOutcomeId?, maxTargets?, maxCandidates?, maxDepth? }
  -> { artifact, kind, mode, runs: [{ target?, summary, defect, candidates[], certified, scopeSummary }] }
```

## Data Models

- `RepairDefect`: `{ mode: "bmc", deadlock, mus } | { mode: "dag", targetOutcomeId, reach, mus }`.
- `RepairProposal`: `{ id, label, relaxedClauseIds, cost, strategy?, artifact? | ir? }`.
- `VerifiedRepairCandidate`: proposal fields plus `depth`, `chain`, `patchedIR`, `gate`, `status`, `verdict`, `replay`, `witnessTrace` / `witnessInputs`, `bypassTrace`, `divergentOutcomeIds`, `allowedChangedOutcomes`, `summary`.
- Status -> Typed_Verdict: `CERTIFIED` -> `PROVEN_SAFE_SCOPED`; `REJECTED_CHECK3` -> `CONFIRMED_SPEC_VIOLATION`; `REJECTED_REPLAY` -> `ENGINE_SPLIT_DETECTED` (replay ran, did not qualify) or `UNKNOWN_UNMODELED` (no runtime); `REJECTED_CHECK1/2` -> `CONFIRMED_DEADLOCK`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Certification implies the full gate and a qualifying replay

*For any* candidate with status `CERTIFIED`, its gate checks are exactly `UNSAT / SAT / UNSAT` and `replay.qualifies` is `true`.

**Validates: Requirements 2.1**

### Property 2: No certified milestone bypass

*For any* BMC candidate with status `CERTIFIED`, re-running `verifyRepairGate` on its patched IR yields Check 3 `UNSAT`, and its Check 2 witness replayed in the domain runtime ends at the goal with every protected milestone held.

**Validates: Requirements 2.1, 2.2, 3.5**

### Property 3: Rejections carry their evidence

*For any* candidate with status `REJECTED_CHECK3`, the result includes a non-empty bypass trace (BMC) or a non-empty list of divergent outcome ids outside the Allowed_Set (DAG), and its Typed_Verdict is `CONFIRMED_SPEC_VIOLATION`.

**Validates: Requirements 2.2, 2.7**

### Property 4: No runtime, no certificate

*For any* DAG synthesis run without a concrete replay, no candidate is `CERTIFIED`; gate-passing candidates are `REJECTED_REPLAY` with `UNKNOWN_UNMODELED`.

**Validates: Requirements 2.3**

### Property 5: Single-clause form edits are exact

*For any* XForm proposal, the patched XForm compiles to the original guard set of that question minus exactly the removed conjunct, and every other bind is byte-identical.

**Validates: Requirements 4.1**

### Property 6: Safe inputs are left alone

*For any* artifact whose defect check returns no defect, synthesis returns `defectFound: false`, the original verdict, and zero gate calls.

**Validates: Requirements 1.3**

### Property 7: Independent re-verification of `--write`

*For any* room written by `branchwitness repair --write`, `branchwitness gate --mode bmc` on that file exits 0.

**Validates: Requirements 6.2**

### Property 8: Shared adapters preserve results

The CLI blind diff and scan on the WHO fixtures produce the same verdicts, counts, divergent outcome and MUS clause set after the adapter move as before it.

**Validates: Requirements 5.4**

## Error Handling

- Adapter proposals that fail to compile are skipped, not reported as certified.
- Invalid share links (`#room=`) are rejected with a message; the default room loads instead.
- MCP errors (unsupported artifact, missing target) are returned as tool errors; the server keeps serving.
- Proposals are deduplicated by their chain of ids; IR fallbacks never extend a transition added by an earlier repair step.

## Testing Strategy

- **Core unit tests** (`packages/branchwitness-core/tests/repair-synthesis.test.ts`): synthetic BMC trap (certified return edge, Check 3 rejection, safe input, IR fallback without blockers) and synthetic DAG (guard relaxation, dependents, no-runtime rejection). Properties 1, 3, 4, 6.
- **CryptLock** (`packages/adapter-cryptlock/tests/repair-and-share.test.ts`): Rooms 1, 2, 4 and an editor-drawn trap; every certified repair is re-gated and replayed in CryptEngine; share codec round-trip and hostile payloads. Property 2.
- **XForm / flowchart** (`packages/adapter-xform/tests/xform-repair.test.ts`): conjunct splitting, bind rewriting, WHO `Id10304_a` proposals, flowchart synthesis and replay. Property 5.
- **CLI** (`packages/branchwitness-cli/tests/cli-release.test.ts`) and `pnpm test:cli-smoke`: escrow, `repair`, `--write` + `gate`. Properties 7, 8.
- **MCP** (`packages/branchwitness-mcp/tests/synthesize-repairs.test.ts`, `replay-witness.test.ts`): tool 6 across all three domains over stdio; CryptEngine `replay_witness`.
- **Browser E2E** (`scripts/e2e/release-features.e2e.mjs`): synthesis in both apps, zero-click boot, Skeleton Explorer, live interview, share links, report export.
- **Recorded session** (`pnpm record:repair-session`): stdio MCP transcript `benchmarks/kiro-transcripts/06-mus-repair-synthesis.log` and receipt `benchmarks/gate-receipts/mus-repair-synthesis-receipt.json`.
