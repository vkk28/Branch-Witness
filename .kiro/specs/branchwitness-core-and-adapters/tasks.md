# Tasks: BranchWitness Core and Domain Adapters

Status legend: `[ ]` not started, `[~]` in progress, `[x]` done. Statuses reflect what was observed when this spec was written: the MCP tools run and return results on the fixtures, so the engine exists. Test and lint tasks were not verified here and are left open.

## Wave 1: IR and Validation
- [ ] 1.1 Finalize `types.ts` IR, verdict enum, and `E` builders (Req 1)
- [ ] 1.2 IR validator: undeclared variables, bmc required fields (Req 1.2, 1.5)
- [ ] 1.3 `unmodeled` propagation into cone results (Req 1.6, 1.7)

## Wave 2: Slicing and DAG Engine
- [ ] 2.1 Cone-of-influence slicer with fixpoint and `ConeStats` (Req 2.1 to 2.3)
- [ ] 2.2 Quotient cache keyed by cone hash (Req 2.5)
- [ ] 2.3 DAG reachability with minimized inputs (Req 3.4)
- [ ] 2.4 Blind diff with syntactic skip and XOR proof (Req 3.1 to 3.3, 3.7)
- [ ] 2.5 `allowedOutcomeIds` mapping to `INTENDED_CHANGE` (Req 3.6)

## Wave 3: BMC and MUS
- [ ] 3.1 BMC encoder with frame axiom (Req 1.4)
- [ ] 3.2 Phase 1 goal reachability (Req 4.1, 4.2)
- [ ] 3.3 Phase 2 trap search with CEGAR (Req 4.3 to 4.5)
- [ ] 3.4 MUS via assumption literals plus deletion pass (Req 4.6, 4.7)
- [ ] 3.5 Unknown/timeout maps to `UNKNOWN_UNMODELED` (Req 4.9)

## Wave 4: Repair Gate and Fixes from Baseline Runs
- [ ] 4.1 Check 1 (UNSAT) for BMC and DAG (Req 5.2)
- [ ] 4.2 Check 2 (SAT + Adapter replay) and `ENGINE_SPLIT_DETECTED` (Req 5.3, 5.4)
- [ ] 4.3 Check 3 for milestones and for non-allowed outcomes (Req 5.5 to 5.7)
- [ ] 4.4 Reject repairs that delete protected milestones (Req 5.9)
- [ ] 4.5 Fix Room 1 MUS: tool returned an empty MUS with `isDeletionMinimal: false` while `scopeSummary` claimed deletion-minimal. Populate the blocking clauses (One-Way Bone Gate, Courtyard Lever) and make the summary text consistent (Req 4.6 to 4.8)
- [ ] 4.6 Reconcile blind-diff verdict: tool returned `CONFIRMED_DEADLOCK` for an `Id10304_a` `BECAME_UNREACHABLE` divergence; decide whether this is `CONFIRMED_DIVERGENCE` per design verdict table and align code or table
- [ ] 4.7 CLI/MCP: `killThreads(api.em)` or `disposeSolver()` on exit; serialize concurrent tool calls (parallel calls failed with "can't execute multiple async functions at the same time") (Req 6.6)

## Wave 5: Adapters
- [ ] 5.1 `apps/crypt-lock` adapter: room JSON to BMC IR, tile-engine replay
- [ ] 5.2 `apps/triage-witness` adapter: XLSForm/XML to DAG IR, xforms-engine replay
- [ ] 5.3 `templates/custom-adapter` reference adapter
- [ ] 5.4 Copy review: triage-witness uses "Replay a family interview"; spooky copy only in crypt-lock (Req 7.5 to 7.7)
- [ ] 5.5 Timing badge wording and WASM download progress indicator (Req 7.3, 7.4)

## Wave 6: Property-Based and Isolation Verification
- [x] 6.1 Seeded random mini-dungeon generator (state space under 2^16)
- [x] 6.2 Seeded random mini-form generator
- [x] 6.3 Exhaustive BFS oracle for BMC and DAG
- [~] 6.4 PBT P1: Z3 equals BFS on 200+ mini-dungeons and 200+ mini-forms (Req 8.1). Suite runs 110 + 110 (fixed seeds); raise numRuns to reach 200 each
- [~] 6.5 PBT P2: MUS deletion-minimality including the empty-MUS rule. Minimality covered; empty-MUS rule not asserted separately
- [x] 6.6 PBT P3: anti-cheat soundness with mutation cases
- [ ] 6.7 Static test P4: zero Core domain imports and vocabulary, plus injected-violation mutation test
- [ ] 6.8 Golden tests: Room 1 trap in 1 step, WHO VA 469 unchanged and `Id10304_a` MUS of 3 clauses
- [ ] 6.9 Wire `pnpm lint:boundaries` and `.kiro/hooks/post-file-save-boundary.json` into CI

## Wave 7: Bugfix Specs and Release
- [ ] 7.1 Compile `cryptlock-room1-softlock/bugfix.md` into gate obligations
- [ ] 7.2 Compile `who-va-id10304a/bugfix.md` into gate obligations
- [ ] 7.3 Run `verify_repair_gate` on each proposed patch
- [ ] 7.4 Release audit against honesty guardrails
