# Bugfix Requirements Document

## Introduction

The Room 2 preset `apps/crypt-lock/src/presets/room2-bridge-trap.json` (12x3 grid, BMC horizon K=10) contains a Soft-Lock Curse. The player starts between the South Crypt Lever (west, 2 tiles from Start) and a Crumbling Bridge (east, 2 tiles from Start). If the player crosses the bridge before pulling the lever, the bridge collapses behind them. The lever then becomes unreachable and the Exit Gate, which requires both the lever and the Altar Relic, stays locked forever. The player is stuck in a reachable state with no path to Exit.

The preset and its repaired counterpart `room2-bridge-repaired.json` both exist in the workspace, so no preset needs to be created. The repaired preset changes only the bridge tile (`crumbling_bridge` becomes `floor`).

Terminology note for this spec. The bug report mentions a "North Vault" and a "Vault Key". The existing preset has neither. It is a single-row corridor, and the protected progression item is the **Altar Relic** (`hasRelic`, milestone `altar_relic_required`, `ironKey: false`). This document uses the preset's actual terms. Requirement 3.1 protects the Altar Relic and South Crypt Lever. If a Vault Key is intended as a new mechanic, that is a scope change to confirm with the owner.

Claims in this spec are scoped to the checked model (BMC K=10, scoped Z3 results) and use the typed verdicts from `@branchwitness/core`. Nothing here claims global bug-freeness. `packages/branchwitness-core` is not modified.

### Bug Condition

```pascal
FUNCTION isBugCondition(X)
  INPUT: X of type MoveSequence from Start in room2-bridge-trap
  OUTPUT: boolean

  // The player steps onto the Crumbling Bridge while lever = false.
  // The bridge then collapses, so the lever tile is no longer reachable
  // and the Exit Gate requirement (lever AND relic) can never be satisfied.
  RETURN X crosses crumbling_bridge AND lever_active(X, at crossing) = false
END FUNCTION
```

### Property: Fix Checking

```pascal
FOR ALL X WHERE isBugCondition(X) DO
  result <- room2'(X)
  ASSERT no_reachable_softlock(result)           // Check 1: UNSAT at BMC K=10
  AND exit_reachable_with_replay(room2')         // Check 2: SAT + concrete replay
END FOR
```

### Property: Preservation Checking

```pascal
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT room2(X) = room2'(X)
END FOR

// Check 3: protected progression preserved
ASSERT NOT reachable(Exit AND NOT hasRelic)      // UNSAT at BMC K=10
ASSERT NOT reachable(Exit AND NOT lever_active)  // UNSAT at BMC K=10
```

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the player crosses the Crumbling Bridge before toggling the South Crypt Lever THEN the system collapses the bridge and leaves the player in a reachable soft-lock state from which no path to Exit exists.

1.2 WHEN the checker runs `check_deadlocks_and_mus` on `room2-bridge-trap.json` at BMC K=10 THEN the system returns `CONFIRMED_DEADLOCK` (SAT: a reachable soft-lock state exists) instead of a proven-safe result.

1.3 WHEN the soft-lock is reached THEN the system leaves the lever unreachable and the Exit Gate locked permanently, so Exit is unreachable from that state.

### Expected Behavior (Correct)

2.1 WHEN the player enters from Start under any valid move sequence, including one that crosses the bridge before the lever is pulled, THEN the system SHALL have zero reachable soft-lock states, shown by an UNSAT result from `check_deadlocks_and_mus` on the patched artifact at BMC K=10 (verdict `PROVEN_SAFE_SCOPED`).

2.2 WHEN the deletion-minimal MUS is extracted from the unpatched preset before any patch is applied THEN the system SHALL record that MUS, and the patch SHALL change only the tile or mechanism named by that MUS.

2.3 WHEN the patched room is checked for Exit reachability THEN the system SHALL report SAT, with at least one concrete trajectory (collect Altar Relic, pull South Crypt Lever, reach Exit) that replays successfully in the real crypt engine.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the player reaches Exit THEN the system SHALL CONTINUE TO require both the South Crypt Lever to be active and the Altar Relic to be collected (`exitGateRequires: lever = true, relic = true`). This must be shown by an UNSAT result for "Exit reached without relic" and for "Exit reached without lever" at BMC K=10, so that a vacuous repair that deletes the gate or drops a requirement fails the gate.

3.2 WHEN the player moves through walls, floor, Start, Exit Gate and Exit tiles that the patch does not touch THEN the system SHALL CONTINUE TO behave exactly as before, including the 12x3 grid dimensions, the `altar_relic_required` milestone and the horizon of 10.

3.3 WHEN the other presets (`room1-softlock`, `room1-patched`, `room1-kiro-repaired`, `room1-naive-cheat`) are checked THEN the system SHALL CONTINUE TO return their existing typed verdicts.

3.4 WHEN a repair candidate fails any of the three gate checks (Check 1 UNSAT, Check 2 SAT with concrete replay, Check 3 UNSAT) THEN the system SHALL CONTINUE TO reject it, for example the naive cheat that removes the exit requirements.
