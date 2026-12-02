# Requirements: BranchWitness Core and Domain Adapters

## Introduction

`@branchwitness/core` is a domain-agnostic Z3 (WASM) verification skeleton. Domain Adapters (`apps/triage-witness`, `apps/crypt-lock`, `templates/custom-adapter`) compile their artifacts to `StateWorkflowIR` and own all domain semantics. Every result carries one of seven typed verdicts and an explicit scope.

Glossary:
- **Core**: `packages/branchwitness-core`.
- **IR**: `StateWorkflowIR` as defined in `packages/branchwitness-core/src/types.ts` (`mode: "dag" | "bmc"`).
- **Adapter**: an implementation of `DomainAdapter<TArtifact, TInputStep, TTrace, TExport>`.
- **MUS**: minimal unsatisfiable subset of tracked clause ids.
- **Verdict**: one of `CONFIRMED_DIVERGENCE`, `CONFIRMED_DEADLOCK`, `CONFIRMED_SPEC_VIOLATION`, `PROVEN_SAFE_SCOPED`, `ENGINE_SPLIT_DETECTED`, `INTENDED_CHANGE`, `UNKNOWN_UNMODELED`.

## Requirement 1: StateWorkflowIR

**User Story:** As an adapter author, I want one IR for acyclic guarded logic and bounded transition systems, so that the Core verifies both without domain knowledge.

1. THE Core SHALL accept an IR containing `vars` (`bool`, `int`, `enum`), `clauses` (`guard`, `binding`, `transition`, `invariant`, `goal`, `progression`, `constraint`), and `outcomes`.
2. WHEN `mode` is `"bmc"`, THE Core SHALL require `horizon`, `initialState`, `transitions`, and `goalExpr`.
3. WHEN `mode` is `"dag"`, THE Core SHALL treat each `IROutcome` as a reachability query over the clause set.
4. WHEN a transition omits a variable from `updates`, THE Core SHALL apply the frame axiom `v_{t+1} = v_t`.
5. WHEN an IR contains a variable reference that is not declared in `vars`, THE Core SHALL reject the IR with a validation error naming the variable.
6. WHERE an adapter lists a construct in `unmodeled`, THE Core SHALL report `UNKNOWN_UNMODELED` for every result whose cone includes that construct.
7. THE Core SHALL NOT silently default an unmodeled construct to `false` or safe.

## Requirement 2: Quotient and Cone-of-Influence Slicing

**User Story:** As a user checking a large form, I want only relevant variables and clauses sent to Z3, so that solves stay fast.

1. WHEN the Core checks an outcome, THE Core SHALL compute the cone of influence from `varName`, `reachExpr`, `targetVar`, `dependsOn`, and AST variable references.
2. THE Core SHALL pass only cone variables and clauses to the solver.
3. THE Core SHALL report `ConeStats` (`originalVarCount`, `slicedVarCount`, `originalClauseCount`, `slicedClauseCount`) with every result.
4. THE Core SHALL guarantee that slicing preserves satisfiability: a sliced query is SAT if and only if the unsliced query is SAT.
5. WHEN two outcomes have the same cone, THE Core SHALL reuse the quotient (cached sliced encoding).

## Requirement 3: Blind Differential Discovery

**User Story:** As a form owner, I want to diff two versions with no hint about where the change is, so that unintended regressions surface.

1. WHEN given a baseline IR and an updated IR, THE Core SHALL check every outcome in the union of both outcome sets without target hints.
2. WHEN an outcome's cone is syntactically identical in both IRs, THE Core SHALL skip the solver and count it in `syntacticallyIdenticalSkipped`.
3. WHEN an outcome's cone differs syntactically, THE Core SHALL ask Z3 whether a input assignment exists where reachability differs, and SHALL count the outcome in `provenUnchangedCount` only on `UNSAT`.
4. WHEN reachability differs, THE Core SHALL emit a `DivergenceFinding` of kind `BECAME_UNREACHABLE`, `BECAME_REACHABLE`, or `GUARD_CHANGED`, with minimized `witnessInputs`.
5. WHEN an outcome became unreachable, THE Core SHALL attach a deletion-minimal `musAfter`.
6. WHERE the caller lists `allowedOutcomeIds`, THE Core SHALL classify divergences on those outcomes as `INTENDED_CHANGE`.
7. THE Core SHALL set `scopeSummary` to state the number of outcomes checked and the DAG scope.

## Requirement 4: Two-Phase Soft-Lock Detection and Deletion-Minimal MUS

**User Story:** As a level designer, I want to know whether a player can reach a state from which the goal is impossible, and why.

1. WHEN checking a BMC IR, THE Core SHALL run Phase 1: determine whether the goal is reachable within `horizon` steps.
2. IF the goal is unreachable within `horizon`, THEN THE Core SHALL return `deadlockKind: "UNREACHABLE_GOAL"` with `CONFIRMED_DEADLOCK`.
3. WHEN the goal is reachable, THE Core SHALL run Phase 2: search for a state reachable within `horizon` from which the goal is unreachable within `horizon`.
4. IF such a trap state exists, THEN THE Core SHALL return `deadlockKind: "REACHABLE_SOFT_LOCK"`, `CONFIRMED_DEADLOCK`, a `winningTrace`, a `trapTrace`, and `trapState`.
5. IF no trap state exists, THEN THE Core SHALL return `PROVEN_SAFE_SCOPED` and a `scopeSummary` stating `BMC K=<horizon>`.
6. WHEN a trap or unreachable result is produced, THE Core SHALL extract a MUS over tracked clause ids using assumption literals.
7. THE Core SHALL verify deletion-minimality: removing any single clause from the MUS makes the remaining set satisfiable, and `checkedDrops` SHALL equal the MUS size.
8. IF the extracted MUS is empty or cannot be verified minimal, THEN THE Core SHALL set `isDeletionMinimal` to `false` and SHALL NOT present the result as a minimal explanation.
9. WHEN the solver returns unknown or times out, THE Core SHALL return `UNKNOWN_UNMODELED` rather than `PROVEN_SAFE_SCOPED`.

## Requirement 5: Non-Vacuous 3-Check Repair Gate

**User Story:** As a maintainer, I want repairs accepted only when they remove the defect without cheating.

1. WHEN a repair is submitted, THE Core SHALL run Check 1, Check 2, and Check 3 and return `RepairGateResult.checks` in that order.
2. Check 1 (Defect Eliminated): THE Core SHALL pass only if the defect query on the patched IR is `UNSAT`.
3. Check 2 (Non-Vacuous Reachability): THE Core SHALL pass only if the target outcome query on the patched IR is `SAT` and the witness exists as a concrete trace.
4. WHEN Check 2 passes, THE Adapter SHALL replay the witness in the real runtime engine and THE gate SHALL report `ENGINE_SPLIT_DETECTED` if the engine disagrees.
5. Check 3 (Unchanged Behavior): THE Core SHALL pass only if the query "some protected milestone or unrelated outcome is violated" on the patched IR is `UNSAT`.
6. WHEN in `dag` mode, THE Core SHALL compare every outcome outside `allowedChangedOutcomes` (default `[targetOutcomeId]`) against `baselineIR`.
7. WHEN in `bmc` mode, THE Core SHALL check every `requiredMilestones` entry (`at_goal` or `along_path`).
8. IF any check is not passed, THEN THE gate SHALL return `passed: false` and SHALL NOT allow Stop or AgentStop completion.
9. THE gate SHALL reject a repair that removes a protected milestone from the IR, rather than treating the removal as a pass.

## Requirement 6: Core Isolation

**User Story:** As an architect, I want the Core to stay reusable across domains.

1. THE Core SHALL NOT import from `apps/*`, `triage-witness`, `crypt-lock`, `rxform`, `rxeval`, or `@getodk/xforms-engine`.
2. THE Core SHALL NOT contain dungeon or clinical vocabulary in identifiers, strings, or comments.
3. WHEN a file in `packages/branchwitness-core` is saved, THE boundary hook SHALL run the isolation check.
4. WHEN `pnpm lint:boundaries` finds a violation, THE build SHALL fail.
5. THE Adapter SHALL implement `DomainAdapter` and SHALL own compilation, input extraction, and replay.
6. WHEN the CLI finishes, THE CLI SHALL call `killThreads(api.em)` or `disposeSolver()` before exit.

## Requirement 7: Epistemic Honesty

**User Story:** As a reader of results, I want claims scoped to what was checked.

1. THE Core SHALL map every result to one of the seven typed verdicts.
2. THE Core SHALL NOT emit a global "bug-free" claim; every `PROVEN_SAFE_SCOPED` SHALL carry scope metadata (`DAG` cone or `BMC K=N`, `Scoped Z3 UNSAT`).
3. THE UI SHALL label sub-100 ms badges as local solve and replay time after the one-time 9.05 MB `z3-built.wasm.gz` load.
4. WHEN the WASM binary is not cached, THE UI SHALL show a download and decompression progress indicator.
5. THE `apps/triage-witness` UI SHALL use "Replay a family interview" and SHALL NOT use spooky or haunted copy.
6. THE `apps/crypt-lock` UI SHALL be the only place using Ghost Playtester, Soft-Lock Curse, 3-Rune MUS Lock, and Exorcise Deadlock copy.
7. THE `apps/triage-witness` UI SHALL label `Id10304_a` patch output "Verified Kiro Patch Preview (For Owner Review)".

## Requirement 8: Verification by Property-Based Testing

1. THE test suite SHALL compare Z3 results to an exhaustive BFS oracle on at least 200 random mini-dungeons and mini-forms.
2. THE test suite SHALL check MUS deletion-minimality, anti-cheat soundness, and zero Core domain imports (see design.md P1 to P4).
