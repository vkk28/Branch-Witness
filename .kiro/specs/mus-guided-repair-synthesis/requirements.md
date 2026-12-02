# Requirements Document

## Introduction

This feature adds MUS-guided repair synthesis to BranchWitness. Today Core can find a defect (a reachable soft-lock or unreachable goal in BMC mode, an unreachable outcome in DAG mode), explain it with a deletion-minimal MUS, and check one human-supplied repair with the 3-Check Repair Gate. This feature closes the loop: Core turns the MUS of any defect into candidate repairs, checks every candidate with the same gate, replays every surviving witness in a concrete runtime, and reports only fully verified candidates as certified.

The feature also moves the duplicated CryptLock and XForm compilers into shared workspace adapter packages, exposes synthesis through the CLI (`branchwitness repair`) and MCP (`synthesize_verified_repairs`, tool 6), and adds a 3-Domain Skeleton Explorer that shows a third, non-medical, non-game domain (the escrow reference adapter) running on the unchanged Core.

All proof claims are scoped to the checked model and horizon (`BMC K=N`, or the modeled DAG of a form, `Scoped Z3 UNSAT`). No claim of global correctness is made. Candidate patches for clinical forms are previews for the form owner and are never applied to a deployed form.

## Glossary

- **Core**: `packages/branchwitness-core`, the domain-agnostic Z3 verification skeleton.
- **Synthesizer**: `synthesizeVerifiedRepairs` in `packages/branchwitness-core/src/repair-synthesis.ts`.
- **Defect**: A `RepairDefect`: in BMC mode a `BmcDeadlockResult` with `deadlockKind` other than `NONE`; in DAG mode an outcome whose reachability check is `UNSAT`. Each carries its deletion-minimal MUS.
- **Proposal**: A `RepairProposal`, one candidate edit that relaxes one or more MUS clauses, either as an artifact edit or as an IR edit.
- **Repair_Gate**: `verifyRepairGate` (Check 1 `UNSAT`, Check 2 `SAT`, Check 3 `UNSAT`).
- **Concrete_Replay**: Replay of the Check 2 witness outside the solver: CryptEngine tile-by-tile for dungeon rooms, `@getodk/xforms-engine` and/or `milkway/rxeval` for XForms, the flowchart interpreter for triage flowcharts, Core's IR interpreter (`replayBmcActions`) otherwise.
- **Certified_Candidate**: A candidate that passes all three Repair_Gate checks and whose Concrete_Replay qualifies.
- **Allowed_Set**: In DAG mode, the outcomes Check 3 permits to change: the target plus every outcome that depends on the target and was itself unreachable in the baseline.
- **Shared_Adapters**: `packages/adapter-cryptlock` (`@branchwitness/adapter-cryptlock`) and `packages/adapter-xform` (`@branchwitness/adapter-xform`).
- **Skeleton_Explorer**: `packages/skeleton-explorer`, the 3-Domain Skeleton Explorer drawer rendered in both apps.
- **Typed_Verdict**: One of `CONFIRMED_DIVERGENCE`, `CONFIRMED_DEADLOCK`, `CONFIRMED_SPEC_VIOLATION`, `PROVEN_SAFE_SCOPED`, `ENGINE_SPLIT_DETECTED`, `INTENDED_CHANGE`, `UNKNOWN_UNMODELED`.

## Requirements

### Requirement 1: Domain-agnostic synthesis in Core

**User Story:** As an adapter author, I want Core to synthesize and verify repairs for any adapter, so that I get verified fixes without writing solver code.

#### Acceptance Criteria

1. THE Synthesizer SHALL accept either a `DomainAdapter` with an artifact or a raw `StateWorkflowIR`, in both `bmc` and `dag` mode.
2. THE Synthesizer SHALL take its solver primitives from an injected `RepairSolverBackend`, so that the same code runs in Node (`nodeRepairBackend`) and in the browser (`Z3WorkerClient`).
3. WHEN the input has no Defect, THE Synthesizer SHALL return `defectFound: false` with the original Typed_Verdict and SHALL gate-check no candidates.
4. WHEN the adapter implements `proposeRepairs`, THE Synthesizer SHALL obtain Proposals from it; OTHERWISE THE Synthesizer SHALL use IR-level relaxations (structural blocker `relaxedTransition`s and trapped-state guard extensions in BMC mode; single guard-clause removal in DAG mode).
5. THE Synthesizer SHALL run every Proposal through the Repair_Gate before reporting it.
6. THE Core package SHALL contain zero domain imports and zero domain vocabulary, verified by `node scripts/check-core-boundaries.mjs`.

### Requirement 2: Certification and rejection

**User Story:** As a reviewer, I want each candidate labeled with exactly why it was accepted or rejected, so that a cheating repair can never be reported as a fix.

#### Acceptance Criteria

1. THE Synthesizer SHALL report a candidate as `CERTIFIED` only WHEN all three Repair_Gate checks pass AND its Concrete_Replay qualifies.
2. WHEN Check 3 fails, THE Synthesizer SHALL report the candidate as `REJECTED_CHECK3` with Typed_Verdict `CONFIRMED_SPEC_VIOLATION` and SHALL include the bypass trace (BMC) or the divergent outcome ids (DAG).
3. WHEN all three checks pass but no concrete runtime is available, THE Synthesizer SHALL report `REJECTED_REPLAY` with Typed_Verdict `UNKNOWN_UNMODELED` rather than certifying the candidate.
4. WHEN all three checks pass but the Concrete_Replay does not qualify, THE Synthesizer SHALL report `REJECTED_REPLAY` with Typed_Verdict `ENGINE_SPLIT_DETECTED`.
5. WHEN a candidate keeps protected behavior and the goal reachable but the defect persists (`REJECTED_CHECK1`), THE Synthesizer SHALL chain one follow-up edit at the next depth, up to `maxDepth` (default 2).
6. THE Synthesizer SHALL select as best the Certified_Candidate with the lowest depth, then lowest cost, then shortest witness.
7. WHILE in DAG mode, THE Repair_Gate's Check 3 SHALL compare against the unpatched baseline and SHALL allow only the Allowed_Set to change.

### Requirement 3: CryptLock live repair synthesis

**User Story:** As a level designer, I want a verified fix for whatever room I have loaded, so that I can repair rooms I drew myself.

#### Acceptance Criteria

1. THE CryptLock adapter SHALL map each MUS clause kind (one-way gate, crumbling bridge, Exit Gate requirement, Brass Door, item location) to at least one tile or rule edit, with a cost ladder from return arch (1) to gate deletion (4).
2. WHEN the user clicks Synthesize Verified Repair, THE CryptLock app SHALL run the Synthesizer on the loaded room in the Z3 Web Worker, including presets, shared links, and rooms edited in the Live Tile Editor.
3. WHEN a `REJECTED_CHECK3` candidate exists, THE CryptLock app SHALL animate its bypass trace before applying the best Certified_Candidate.
4. WHEN a Certified_Candidate is applied, THE CryptLock app SHALL animate its Check 2 witness as replayed in CryptEngine.
5. WHEN Room 1 is repaired, THE Synthesizer SHALL certify a return arch that keeps the One-Way Bone Gate and SHALL reject deleting the Exit Gate on Check 3 (`altar_relic_required` bypassed).

### Requirement 4: Single-clause candidate patches for forms and flowcharts

**User Story:** As a clinical form owner, I want candidate patches for an unreachable question that provably leave every other question unchanged, so that I can review a minimal fix.

#### Acceptance Criteria

1. THE XForm adapter SHALL propose, for each MUS clause that is one conjunct of a question's `relevant` expression, exactly one XForm with that conjunct removed, and SHALL discard any edit whose compiled guards differ from the original guards minus that one.
2. THE TriageWitness app SHALL present candidates as "For Owner Review" and SHALL NOT apply them to any deployed form.
3. WHEN WHO 2022 VA v2.0 `Id10304_a` is repaired, THE Synthesizer SHALL certify the two single-guard removals on `Id10304_a` (replayed in `milkway/rxeval 0.1.2 WASM` in Node) and SHALL reject removing `Id10334`'s `Id10305` guard on Check 3 because 18 other outcomes change.
4. THE flowchart adapter SHALL replay candidates in a fixpoint interpreter and SHALL qualify a replay only WHEN the target is asked and no answered node is hidden.
5. THE TriageWitness app SHALL use no spooky metaphors in synthesis copy.

### Requirement 5: Shared adapter packages

**User Story:** As a maintainer, I want one copy of each compiler, so that the web apps, CLI and MCP server cannot drift apart.

#### Acceptance Criteria

1. THE CryptLock compiler, CryptEngine, presets, repair proposals, and share codec SHALL live only in `@branchwitness/adapter-cryptlock`.
2. THE XForm compiler, calculate encoder, flowchart adapter, and XForm repair proposals SHALL live only in `@branchwitness/adapter-xform`.
3. THE files under `apps/*/src/adapter/` SHALL only re-export the Shared_Adapters, so that existing imports (including existing `*.pbt.test.ts` suites) keep working unchanged.
4. THE CLI blind diff on WHO v1.1 vs v2.0 SHALL report the same verdict, outcome counts, divergent outcome and MUS clause set as before the move.

### Requirement 6: CLI and MCP surfaces

**User Story:** As a Kiro agent, I want repair synthesis as a tool, so that a `flow-patcher` session can request verified candidates instead of guessing edits.

#### Acceptance Criteria

1. THE CLI SHALL provide `branchwitness repair <artifact> [--target <id>] [--write <file>]`, exiting 0 WHEN every defect has a Certified_Candidate and 2 otherwise.
2. WHEN `--write` is given, THE CLI SHALL write the best Certified_Candidate, and that file SHALL pass `branchwitness gate`.
3. THE MCP server SHALL expose `synthesize_verified_repairs` as its sixth tool, supporting dungeon JSON, XForm `.xml`/`.xlsx` (rxeval Node WASM replay), flowchart JSON, escrow workflow JSON, and BMC StateWorkflowIR JSON.
4. THE `synthesize_verified_repairs` tool SHALL be read-only and SHALL NOT echo full patched XForm bodies (only the one-line relevance diff).
5. THE `.kiro/settings/mcp.json` and `power/mcp.json` files SHALL list all six tools in `autoApprove`.
6. THE MCP `replay_witness` tool SHALL replay dungeon witnesses in CryptEngine tile by tile in addition to the IR guard replay, and SHALL report `enginesAgree`.

### Requirement 7: 3-Domain Skeleton Explorer

**User Story:** As a judge or new contributor, I want to see a third, unrelated domain on the same Core, so that I can confirm the skeleton is domain-free.

#### Acceptance Criteria

1. THE Skeleton_Explorer SHALL be reachable from a header button and from the audit drawer in both apps.
2. THE Skeleton_Explorer SHALL show three domains (the host app's two adapters plus the escrow adapter) compiling to `StateWorkflowIR`, with mode, variable, rule, outcome and milestone counts.
3. WHEN the user changes escrow parameters (version, refund, receipt, receipt-guard bypass), THE Skeleton_Explorer SHALL re-run `checkBmcDeadlocksAndMus` and `verifyRepairGate` in the host's Z3 worker.
4. WHEN the receipt-guard bypass is applied, THE Repair_Gate SHALL fail Check 3.
5. THE Skeleton_Explorer SHALL use neutral copy suitable for the clinical app.

### Requirement 8: Worker request ordering

**User Story:** As a user of zero-click boot, I want overlapping solver requests to be safe, so that automatic runs and clicks cannot corrupt the shared Z3 context.

#### Acceptance Criteria

1. THE Core Web Worker SHALL process requests strictly in arrival order, one at a time.
2. WHEN two requests overlap, THE Core Web Worker SHALL return the same results as running them sequentially.
