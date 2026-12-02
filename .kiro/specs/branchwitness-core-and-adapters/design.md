# Design: BranchWitness Core and Domain Adapters

## Overview

The Core is a Z3 WASM verifier over `StateWorkflowIR`. Adapters translate domain artifacts to IR and replay witnesses in real engines. The Core never learns what a "room" or a "form field" is.

```
Artifact ──Adapter.compileToIR──▶ StateWorkflowIR ──▶ Core
                                                       ├─ validate + unmodeled scan
                                                       ├─ cone slicer / quotient cache
                                                       ├─ DAG encoder  ─▶ reachability, blind diff
                                                       ├─ BMC encoder  ─▶ two-phase soft-lock (CEGAR)
                                                       ├─ MUS extractor (assumption literals + deletion pass)
                                                       └─ repair gate (3 checks)
Witness ──Adapter.extractInputSteps──▶ steps ──Adapter.replay──▶ real engine trace
```

## Components

| Component | Location | Responsibility |
|---|---|---|
| Types / IR | `packages/branchwitness-core/src/types.ts` | IR, verdicts, result shapes, `E` builders |
| Slicer | core | Cone of influence, quotient cache, `ConeStats` |
| DAG engine | core | Outcome reachability, blind diff, minimized inputs |
| BMC engine | core | Phase 1 goal reachability, Phase 2 trap search, CEGAR loop |
| MUS extractor | core | Track clauses with assumption literals, then deletion-minimize |
| Repair gate | core | Check 1 (UNSAT), Check 2 (SAT + replay), Check 3 (UNSAT) |
| CLI / MCP | `branchwitness-cli`, `@branchwitness/mcp` | Tools: `discover_divergences`, `check_deadlocks_and_mus`, `verify_repair_gate`, `replay_witness`, `compile_ears_or_bugfix_spec` |
| Clinical adapter | `apps/triage-witness` | XLSForm/XML to DAG IR, rxform/xforms-engine replay |
| Dungeon adapter | `apps/crypt-lock` | Room JSON to BMC IR, tile-engine replay |
| Template | `templates/custom-adapter` | Reference adapter |

## Key Algorithms

**Slicing.** Start from outcome variables. Add variables from every clause whose `targetVar` is in the set, plus `dependsOn` and AST references. Iterate to fixpoint. Emit only these vars and clauses. Slicing is satisfiability-preserving because excluded clauses constrain only excluded variables.

**Blind diff.** For each outcome in both IRs: compare sliced cone hashes. Equal: skip. Different: solve `reach_before(x) XOR reach_after(x)` over shared inputs. `UNSAT` counts as proven unchanged. `SAT` yields a divergence, with inputs minimized by shrinking `role: "input"` variables first. For `BECAME_UNREACHABLE`, run MUS on the after-IR.

**Two-phase soft-lock.** Phase 1: unroll K steps, assert goal at some step. Phase 2: CEGAR. Find a state s reachable within K where the goal is not reachable within K from s. Each counterexample refines the abstraction until no trap or a trap is confirmed concretely.

**MUS.** Each tracked clause gets an assumption literal. On UNSAT take the core, then deletion-minimize: for each clause c in the core, check the core minus c. If UNSAT, drop c. If SAT, keep c. `checkedDrops` counts these checks.

**Repair gate.** Check 1 asserts the defect on the patched IR (expect UNSAT). Check 2 asserts target reachability (expect SAT) and hands the witness to the Adapter for replay. Check 3 asserts the negation of preservation: BMC mode, some `requiredMilestones` entry fails on a goal-reaching trace; DAG mode, some outcome outside the allowed set differs from baseline (expect UNSAT).

## Data Contracts

Result types are exactly those in `types.ts`: `DagReachabilityResult`, `BlindDiffResult`, `DivergenceFinding`, `BmcDeadlockResult`, `MUSResult`, `GateCheckResult`, `RepairGateResult`. Verdict mapping:

| Situation | Verdict |
|---|---|
| Blind diff reachability changed, not allowlisted | `CONFIRMED_DIVERGENCE` |
| Blind diff changed, allowlisted | `INTENDED_CHANGE` |
| Trap state or unreachable goal | `CONFIRMED_DEADLOCK` |
| Milestone or spec clause violated | `CONFIRMED_SPEC_VIOLATION` |
| No counterexample within scope | `PROVEN_SAFE_SCOPED` |
| Real engine disagrees with Z3 | `ENGINE_SPLIT_DETECTED` |
| Unmodeled construct or solver unknown | `UNKNOWN_UNMODELED` |

## Observed Baseline (tool runs, recorded during spec authoring)

- `check_deadlocks_and_mus` on `room1-softlock.json`: `CONFIRMED_DEADLOCK`, `REACHABLE_SOFT_LOCK`, trap after 1 step (`cross_bone_gate_east_4_3` with `leverOn=false`), winning trace of 5 steps, BMC K=10. The returned MUS is empty with `isDeletionMinimal: false` and `checkedDrops: 0`, although `scopeSummary` claims a "deletion-minimal 0-clause escape MUS". This conflicts with Requirement 4.8 and the 3-Rune MUS Lock framing. Tracked as task 4.5.
- `discover_divergences` on WHO VA 2022.1.1 vs 2022.2.0: 470 outcomes, 469 structurally identical and 469 Z3-verified unchanged, one finding `Id10304_a` `BECAME_UNREACHABLE`, MUS `{rel_Id10304_a_c1, rel_Id10304_a_c2, rel_Id10334_c2}`, deletion-minimal with 3 drops, cone 940 to 39 vars and 2219 to 95 clauses, 166 ms total. The overall verdict returned was `CONFIRMED_DEADLOCK`; the verdict table above maps a changed-reachability finding to `CONFIRMED_DIVERGENCE`. Tracked as task 4.6.

## Correctness Properties

**P1: Z3 equals the exhaustive BFS oracle.** For every randomly generated mini-dungeon (BMC) and mini-form (DAG) from a seeded generator, the Core's reachability, soft-lock, and divergence results equal those of an independent exhaustive search over the full state space. Run at least 200 cases per mode (400+ total), fixed seeds recorded, with shrinking enabled. Compared: goal reachable (bool), deadlock kind, set of trap states exists, and for DAG, per-outcome reachability before and after. Generator bounds keep state spaces under 2^16 so BFS is complete. Validates Requirements 2.4, 3.3, 4.1 to 4.5.

**P2: MUS deletion-minimality.** For every UNSAT result with a MUS: (a) conjunction of MUS clauses with the fixed (untracked) context is UNSAT; (b) for each clause c, the set minus c with the fixed context is SAT (checked by the BFS oracle independently of Z3); (c) `isDeletionMinimal` is true only when (a) and (b) hold; (d) an empty MUS never carries `isDeletionMinimal: true` unless the fixed context alone is UNSAT. Validates Requirements 4.6 to 4.8.

**P3: Anti-cheat soundness.** For every generated repair, the gate returns `passed: true` only if, by exhaustive oracle, (a) the defect is unreachable, (b) a goal-reaching trace exists, and (c) every required milestone holds on every goal-reaching trace (BMC) or every non-allowed outcome keeps its baseline reachability (DAG). Mutation cases the gate MUST reject: removing the protected milestone's transition, making the goal trivially true, deleting the exit guard, and loosening unrelated binds. Validates Requirement 5.

**P4: Zero Core domain imports.** A static test parses every source file under `packages/branchwitness-core` and asserts: no import specifier matches `apps/`, `triage-witness`, `crypt-lock`, `rxform`, `rxeval`, `@getodk/xforms-engine`; and no identifier or string matches the domain vocabulary denylist. Mutation test: injecting a forbidden import must make `pnpm lint:boundaries` exit non-zero. Validates Requirement 6.

## Error Handling

- Invalid IR: throw a typed validation error before solving.
- Solver unknown or timeout: `UNKNOWN_UNMODELED`, never safe.
- Replay disagreement: `ENGINE_SPLIT_DETECTED` with both traces.
- WASM load failure: surface an error with retry; do not fall back to a fake result.

## Testing Strategy

Unit tests per component. Property tests P1 to P4 with `fast-check`, seeds logged. Golden tests on the two real fixtures above. CLI test asserts the process exits without hanging after `killThreads`.
