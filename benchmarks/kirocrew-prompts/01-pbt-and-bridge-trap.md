You are working inside `/Users/varunkashyap/Desktop/BranchWitness` (BranchWitness v4.0 — Kiroween 2026 submission).

Complete these three real engineering tasks end-to-end and verify with commands:

1. **Starter Adapter Exhaustive BFS Oracle PBT Suite:**
   - Read `templates/custom-adapter/src/index.ts` and `packages/branchwitness-core/src/solver.ts`.
   - Create `templates/custom-adapter/tests/adapter.pbt.test.ts` using `vitest` and `fast-check` (with `disposeZ3()` in `afterAll`) proving across `numRuns: 100` generated workflow mutations that `@branchwitness/core`'s `checkBmcDeadlocksAndMus` and `verifyRepairGate` agree 100% with an independent exhaustive BFS state-graph oracle (including verifying Check 3 rejects milestone bypasses when `requireReceiptBeforeClose` is removed!).
   - Run `pnpm test` and confirm every test passes cleanly.

2. **Crumbling-Bridge Soft-Lock Preset & 3-Check Verified Repair:**
   - Read `apps/crypt-lock/src/presets/room1-softlock.json` and `packages/branchwitness-cli/src/artifact-loader.ts`.
   - Create `apps/crypt-lock/src/presets/room2-bridge-trap.json` modeling a Crumbling Bridge + South Lever soft-lock (crossing the `crumbling_bridge` before pulling the lever traps the player with a reachable soft-lock), and run `node packages/branchwitness-cli/dist/cli.js check apps/crypt-lock/src/presets/room2-bridge-trap.json` to confirm `CONFIRMED_DEADLOCK` + deletion-minimal MUS.
   - Create `apps/crypt-lock/src/presets/room2-bridge-repaired.json` fixing the soft-lock surgically without deleting the locked Exit Gate or `Altar Relic` milestone, and run `node packages/branchwitness-cli/dist/cli.js gate --mode bmc apps/crypt-lock/src/presets/room2-bridge-repaired.json --json --out benchmarks/gate-receipts/room2-bridge-repaired-gate.json` confirming ALL 3 Z3 checks pass (`UNSAT` / `SAT` / `UNSAT`).

3. **Save Project Lessons & Invariants to Kiro Crew Memory:**
   - Save BranchWitness v4.0's core invariants into Kiro Crew memory (zero domain imports in `packages/branchwitness-core`, 470/470 `rxform` parity, domain-respectful `"Replay a family interview"` copy in `apps/triage-witness`, and 3-check non-vacuous anti-cheat gate).

Finish with a crisp verification summary of all test counts and gate verdicts.
