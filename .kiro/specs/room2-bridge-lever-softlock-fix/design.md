# Room 2 Bridge Lever Soft-Lock Fix Bugfix Design

## Overview

The preset `apps/crypt-lock/src/presets/room2-bridge-trap.json` is a 12x3 grid with a single open corridor on row 1. The South Crypt Lever is at (1,1), Start at (3,1), the Crumbling Bridge at (5,1), the Altar Relic at (7,1), the Exit Gate at (9,1) and Exit at (10,1). The Exit Gate requires `lever = true` and `relic = true`. When the player steps off the bridge, `applyCardinalStep` in `crypt-engine.ts` records the bridge in `collapsedBridges`, and `canStepCardinal` then refuses to re-enter it. A player who crosses before pulling the lever can never return to (1,1), so the gate stays locked for good.

The fix is a data-only change to the preset. The `crumbling_bridge` tile at index 17 (x=5, y=1) becomes `floor`. This is the tile named by the MUS clause `crumbling_bridge_collapsed_0`. The repaired file `room2-bridge-repaired.json` already contains exactly this change, so implementation is to verify it against the three-check gate, not to author new content. No engine code, no `packages/branchwitness-core` code, and no gate requirements change.

Claims are scoped to the checked model (BMC K=10, scoped Z3 results) and use the typed verdicts from `@branchwitness/core`.

### Observed Verification (recorded before finalizing this design)

**Tool availability.** The `branchwitness-mcp` tool `check_deadlocks_and_mus` is configured in `.kiro/settings/mcp.json`, but it is not exposed as a callable tool in this subagent session. I could not call it through MCP. As a substitute I ran the CLI, `node packages/branchwitness-cli/dist/cli.js check <artifact> --json`. The MCP server (`packages/branchwitness-mcp/src/server.ts`, tool 3) calls `checkBmcDeadlocksAndMus(ir)` from `@branchwitness/core` for BMC artifacts, and the CLI `check` command runs the same core function on the same compiled IR. I did not diff the CLI path against the MCP path, so equivalence is inferred from reading the server source, not tested.

**Trap preset (`room2-bridge-trap.json`), run in this session:**

| Field | Observed |
|---|---|
| `verdict` | `CONFIRMED_DEADLOCK` |
| `deadlockKind` | `REACHABLE_SOFT_LOCK` |
| `goalReachable` | `true` (a winning trace exists when the lever is pulled first) |
| `horizon` | 10 |
| `cegarIterations` | 1 |
| `solveMs` | 342.11 (local solve time after WASM load; excludes the one-time 9.05 MB `z3-built.wasm.gz` load) |
| `trapTrace` | 1 macro-step: `cross_bridge_0_Z0_to_Z1` at (5,1) from the state `leverOn=false`, giving trap state `zone=1, hasRelic=false, leverOn=false, bridge_0_intact=false` |
| `mus.clauseIds` | `lever_in_west_courtyard`, `crumbling_bridge_collapsed_0`, `exit_gate_requires_lever_9_1` |
| `mus.isDeletionMinimal` | `true` (5 drops checked, 74.13 ms) |
| `scopeSummary` | Reachable soft-lock trap in 1 macro-steps + deletion-minimal 3-clause escape MUS (BMC K=10) |

Winning trace on the trap preset (lever first): `activate_courtyard_lever`, `cross_bridge_0_Z0_to_Z1`, `claim_altar_relic`, `unlock_exit_gate_9_1_Z1_to_Z2`. This shows the trap preset is not unwinnable, only that a reachable trap state exists.

**Repaired preset (`room2-bridge-repaired.json`), run in this session:** `verdict = PROVEN_SAFE_SCOPED`, `deadlockKind = NONE`, `goalReachable = true`, horizon 10, 2 CEGAR iterations, `solveMs` 214.29. Scope: scoped Z3 UNSAT, 0 reachable soft-locks within BMC K=10. A stored receipt also exists at `benchmarks/gate-receipts/room2-bridge-repaired-gate.json` (all three checks passed). I did not re-run `branchwitness gate` in this phase, so Check 3 for this feature is not freshly re-verified here; it is scheduled for the task phase.

**Interpretation of the MUS.** The three clauses together are the minimal reason the trap cannot escape: the lever lives only in zone 0, the bridge has collapsed so zone 0 is cut off, and the gate needs the lever. Removing any one clause removes the trap. The repair targets the bridge clause because the other two are protected progression (Check 3 forbids dropping the lever requirement, and moving the lever is a larger design change).

**Corrections to prior wording.** The `bugfix.md` mentions a "North Vault" and "Vault Key". The preset has neither, and the MUS names no such element. This design uses the preset's own terms (Altar Relic, South Crypt Lever).

## Glossary

- **Bug_Condition (C)**: A move sequence from Start that steps onto the Crumbling Bridge at (5,1) and off it while `leverOn = false`, so the bridge collapses and the lever at (1,1) is unreachable.
- **Property (P)**: After the fix there are zero reachable soft-lock states within BMC K=10, and Exit stays reachable by a concrete replayable trajectory that collects the relic and pulls the lever.
- **Preservation**: The Exit Gate still requires lever and relic, the `altar_relic_required` milestone, grid dimensions, horizon and all untouched tiles remain as before, and other presets keep their verdicts.
- **MUS**: Minimal unsatisfiable subset. Here, the deletion-minimal set of three clauses that explains why the trap state cannot reach Exit.
- **`crumbling_bridge`**: Tile kind that collapses into an impassable chasm once the player steps off it (`applyCardinalStep`, `canStepCardinal` in `apps/crypt-lock/src/adapter/crypt-engine.ts`).
- **`collapsedBridges`**: List of `"x,y"` keys in `CryptEngineState` marking collapsed bridge tiles.
- **`exitGateRequires`**: Preset field `{ ironKey, lever, relic }` read by `canUnlockExitGate`.
- **3-Check Repair Gate**: Check 1 UNSAT (defect gone), Check 2 SAT with concrete replay, Check 3 UNSAT (protected progression preserved).
- **F / F'**: The trap preset before the fix and the repaired preset after it.

## Bug Details

### Bug Condition

The bug manifests when the player moves east across the bridge before toggling the lever. Entering the bridge tile is allowed, and stepping off it adds `5,1` to `collapsedBridges`. From then on `canStepCardinal` rejects any move into (5,1) with `collapsed_bridge`. The lever tile is west of the bridge and Start, so every path back to it passes through (5,1) only if the player is east of it. With `leverOn = false` and the lever unreachable, `canUnlockExitGate` is false forever.

**Formal Specification:**
```
FUNCTION isBugCondition(X)
  INPUT: X of type MoveSequence starting at Start (3,1) in room2-bridge-trap
  OUTPUT: boolean

  RETURN EXISTS i such that
           X[i].from = (5,1)                    // steps off the crumbling bridge
           AND tileAt(room, 5, 1) = crumbling_bridge
           AND leverOn(stateAfter(X, i-1)) = false
         // consequence: (5,1) in collapsedBridges, lever (1,1) unreachable,
         // exit_gate_locked on every continuation
END FUNCTION
```

### Examples

- Trap: from Start (3,1) move East to (4,1), (5,1), (6,1). The bridge collapses. Moving West from (6,1) returns `collapsed_bridge`. The player may claim the relic at (7,1), but the gate at (9,1) returns `exit_gate_locked` forever. The checker reports `CONFIRMED_DEADLOCK`.
- Trap, lever first: West to (1,1) (lever on), East across the bridge, relic, gate, Exit. This succeeds. It is the winning trace observed above and is not a bug case.
- Trap, relic first without lever: cross the bridge, take the relic at (7,1). The player holds the relic but still cannot satisfy `lever`. Still the bug condition.
- Edge, bridge entered but not exited: step onto (5,1) and step back West. No collapse occurs because `fromTile` was not the bridge when the step began on the east side, and the stepping-off rule applies when leaving (5,1). Stepping off westward from (5,1) does collapse it in the concrete engine, so this case needs attention in the exploratory tests (see Testing Strategy). The BMC model treats crossing as `cross_bridge_0_Z0_to_Z1` and does not model returning, so the two models can differ here. That is a modeling gap in F, not something the fix has to resolve, because F' has no collapsing tile.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- The Exit Gate requires the lever and the Altar Relic. `exitGateRequires` stays `{ ironKey: false, lever: true, relic: true }`.
- The `altar_relic_required` milestone (`varName: hasRelic`) stays.
- Width 12, height 3, horizon 10 stay.
- All tiles other than index 17 stay byte-identical: walls, lever at index 13, Start at 15, relic at 19, exit gate at 21, exit at 22.
- `room1-softlock`, `room1-patched`, `room1-kiro-repaired` and `room1-naive-cheat` keep their current typed verdicts.
- Repair candidates that drop the gate, drop a requirement or delete the relic keep being rejected by the 3-check gate.

**Scope:**
All inputs that do not step off the bridge with the lever off are unaffected by the fix in outcome terms. This includes:
- Move sequences that pull the lever before crossing.
- Move sequences that never touch (5,1).
- All other presets and the engine code paths for other tile kinds (`bone_gate_*`, `brass_door`, keys).

The expected correct behavior itself is stated in Property 1 below.

## Hypothesized Root Cause

The root cause is confirmed for this model by the MUS, so these are ordered by evidence rather than as open guesses.

1. **One-way collapse tile placed on the only path between the lever and the goal (confirmed)**: The corridor has no alternate route. The lever at (1,1) sits in zone 0, and the bridge is the only link between zone 0 and the zones holding the relic and gate. The MUS clauses `lever_in_west_courtyard` and `crumbling_bridge_collapsed_0` capture this.
2. **Gate requirement depends on a state that can become unreachable (confirmed)**: `exit_gate_requires_lever_9_1` makes the lever mandatory. This requirement is correct and protected, so it is not the defect.
3. **Engine behavior is consistent with the preset, so it is not the cause (checked by reading code)**: `applyCardinalStep` and `canStepCardinal` implement the stated collapse rule correctly. The defect is in level data, not engine logic.
4. **Model/engine divergence on bridge re-entry (open, not the cause of this bug)**: The BMC IR models crossing as a one-way zone transition, while the concrete engine collapses on any step off (5,1). This does not affect the fix because F' contains no collapsing tile. It is recorded so that a future mixed preset (a bridge plus a lever) is checked against the engine as well.

## Correctness Properties

Property 1: Bug Condition - No Reachable Soft-Lock After Bridge Reinforcement

_For any_ move sequence X from Start in the repaired room where the original bug condition holds (the player crosses the tile that was the Crumbling Bridge with the lever off), the fixed room SHALL keep the lever reachable and Exit reachable, so that `check_deadlocks_and_mus` at BMC K=10 returns UNSAT for reachable soft-lock states (verdict `PROVEN_SAFE_SCOPED`), and at least one trajectory (pull the lever, collect the Altar Relic, pass the gate, reach Exit) is SAT and replays successfully in the real `CryptEngine`.

**Validates: Requirements 2.1, 2.2, 2.3**

Property 2: Preservation - Protected Progression and Untouched Tiles

_For any_ input where the bug condition does NOT hold, and for every reachable state of the repaired room, the fixed room SHALL behave as the original room does: Exit is unreachable without the relic and unreachable without the active lever (both UNSAT at BMC K=10), all tiles other than index 17 are unchanged, the milestone and horizon are unchanged, and the four Room 1 presets keep their existing typed verdicts.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4**

## Fix Implementation

### Changes Required

Assuming the MUS analysis is correct:

**File**: `apps/crypt-lock/src/presets/room2-bridge-trap.json` (kept unchanged as the defect fixture) and `apps/crypt-lock/src/presets/room2-bridge-repaired.json` (the fix artifact, already present).

**Function**: none (data change only).

**Specific Changes**:
1. **Bridge tile**: In the repaired preset, `tiles[17]` (x=5, y=1) is `floor` instead of `crumbling_bridge`. This is the only tile that differs from the trap preset.
   - The trap preset stays as the regression fixture, because Check 1 on it must keep returning `CONFIRMED_DEADLOCK`.
2. **Gate requirements**: No change. `exitGateRequires` stays `{ ironKey: false, lever: true, relic: true }`.
3. **Milestone and horizon**: No change.
4. **Metadata**: `id`, `name`, `subtitle` and `description` of the repaired preset describe the single-tile change. No edit is needed unless the review below finds an inaccuracy.
5. **Receipt**: Re-run `branchwitness gate --mode bmc apps/crypt-lock/src/presets/room2-bridge-repaired.json --json --out benchmarks/gate-receipts/room2-bridge-repaired-gate.json` in the task phase to refresh the receipt with all three checks. Do not hand-edit receipts.

**Alternatives considered:**

| Option | Result | Decision |
|---|---|---|
| Replace the bridge tile with `floor` (chosen) | Removes the MUS clause `crumbling_bridge_collapsed_0`. One-tile diff. Keeps lever and relic requirements. | Chosen |
| Move the lever east of the bridge | Removes the lever-location clause but moves protected progression. Larger diff. | Rejected |
| Drop `lever` from `exitGateRequires` | Removes the third clause, but deletes a protected requirement. Fails Check 3 (this is the naive cheat). | Rejected |
| Make the bridge not collapse unless the lever is on | Needs engine and IR changes in code outside this bug's scope. | Rejected |

**Design trade-off.** The chosen fix removes the bridge mechanic from Room 2, so the preset no longer exercises it. This is acceptable for a safety repair, but the owner may prefer a variant that keeps the bridge as a hazard. That would be a scope change to confirm with the owner, not something this design assumes.

## Testing Strategy

### Validation Approach

Two phases. First, surface counterexamples on the unfixed trap preset to confirm the root cause. Then verify the fix with the 3-check gate and check preservation. All solver claims are scoped to BMC K=10.

### Exploratory Bug Condition Checking

**Goal**: Confirm the root cause on F before relying on the fix. Result so far: confirmed by the CLI run recorded above (`CONFIRMED_DEADLOCK`, deletion-minimal 3-clause MUS). The MCP tool itself was not callable, so the task phase should repeat the check through MCP if it is available there.

**Test Plan**: Run `check_deadlocks_and_mus` (or the CLI `check`) on `room2-bridge-trap.json`, and replay the trap move sequence in the concrete `CryptEngine`.

**Test Cases**:
1. **Solver soft-lock**: `check` on the trap preset returns `CONFIRMED_DEADLOCK` with `trapTrace` of one step and a 3-clause MUS (observed).
2. **Concrete trap replay**: From Start, move East four times, then West. Expect `blockedReason = "collapsed_bridge"`, `collapsedBridges = ["5,1"]`, `leverOn = false`, and no Exit (will reproduce the bug in the real engine).
3. **Concrete gate lock**: After the trap replay, take the relic at (7,1) and move East into (9,1). Expect `exit_gate_locked` (will reproduce the bug).
4. **Edge, bridge step-back**: Step onto (5,1) and then West. Record whether the concrete engine collapses the bridge (it does by code reading) and compare to the BMC IR (may diverge from the IR; informational).

**Expected Counterexamples**:
- The trap state `zone=1, hasRelic=false, leverOn=false, bridge_0_intact=false` is reachable in one macro-step.
- Possible causes if any of this fails to reproduce: a change to the engine's collapse rule, a change to the IR compiler's bridge modeling, or a stale `dist` build of the CLI.

### Fix Checking

**Goal**: For all inputs where the bug condition holds in F, the fixed room F' has no soft-lock and still reaches Exit.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := room2_repaired(X)
  ASSERT no_reachable_softlock(result)                 // Check 1: UNSAT at K=10
  ASSERT EXISTS trace reaching Exit
         AND replay_in_CryptEngine(trace).valid = true // Check 2: SAT + replay
END FOR
```

Run `branchwitness gate --mode bmc apps/crypt-lock/src/presets/room2-bridge-repaired.json --json` and require exit code 0, verdict `PROVEN_SAFE_SCOPED`, Check 1 `UNSAT`, Check 2 `SAT` with a witness trace that replays in the engine.

### Preservation Checking

**Goal**: For all inputs where the bug condition does not hold, F' behaves as F.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT room2_trap(X) = room2_repaired(X)
END FOR

ASSERT NOT reachable(Exit AND NOT hasRelic)      // Check 3a: UNSAT at K=10
ASSERT NOT reachable(Exit AND NOT leverOn)       // Check 3b: UNSAT at K=10
```

**Testing Approach**: Property-based testing fits preservation because the input space is move sequences, and random sequences cover wall bumps, gate refusals and ordering variants that hand-written cases miss. Because the grid is tiny, sequences can also be enumerated exhaustively up to a bound as a complement.

**Test Plan**: Observe F on lever-first sequences and on sequences that never reach (5,1), then assert F' gives the same positions, flags and blocked reasons.

**Test Cases**:
1. **Lever-first equivalence**: Sequences that pull the lever before stepping onto (5,1) produce the same final state in F and F' (position, `hasRelic`, `leverOn`, `reachedExit`). `collapsedBridges` differs by design, so it is excluded from equality.
2. **West-side equivalence**: Sequences confined to x <= 4 produce identical states in F and F'.
3. **Protected progression**: No sequence in F' reaches Exit without both the relic and the lever. Check 3a and 3b are UNSAT at K=10.
4. **Tile diff**: A direct comparison shows only `tiles[17]` differs between the two presets, and `exitGateRequires`, `requiredMilestones`, width, height and horizon match.
5. **Other presets**: `check` on the four Room 1 presets returns the same verdicts as the stored receipts.
6. **Anti-cheat**: A candidate that removes `lever` from `exitGateRequires` is rejected by the gate (Check 3 fails), consistent with `room1-naive-cheat`.

### Unit Tests

- Concrete engine: trap replay produces `collapsed_bridge` and `exit_gate_locked` on F.
- Concrete engine: the lever-first route reaches Exit on F and F'.
- Preset diff test: exactly one tile index differs, and it goes from `crumbling_bridge` to `floor`.
- `canUnlockExitGate` still returns false without the relic or without the lever on F'.

### Property-Based Tests

- Random move sequences up to length 10 over {N,S,E,W}: for sequences where F' reaches Exit, `hasRelic` and `leverOn` are both true.
- Random move sequences that satisfy NOT isBugCondition: F and F' agree on position, `hasRelic`, `leverOn` and `reachedExit` at every step.
- Random sequences on F' never end in a state from which Exit is unreachable (no soft-lock), checked against a BFS over the engine state space.

### Integration Tests

- Run `branchwitness gate --mode bmc` on the repaired preset and compare the fresh receipt with `benchmarks/gate-receipts/room2-bridge-repaired-gate.json`.
- Run `branchwitness check` on all six crypt-lock presets and confirm each typed verdict is as expected (trap: `CONFIRMED_DEADLOCK`, repaired: `PROVEN_SAFE_SCOPED`).
- In the crypt-lock UI, load the repaired preset and confirm the Ghost Playtester replay reaches Exit. Timing badges must read as local solve and replay time after the one-time WASM load.
- Confirm the CLI exits cleanly (Z3 pthreads are disposed via `killThreads` or `disposeSolver`) so hooks do not hang.
