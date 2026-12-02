# Bugfix Spec: Crypt Lock Room 1 Soft-Lock

## Summary

In `apps/crypt-lock/src/presets/room1-softlock.json`, a player who crosses the One-Way Bone Gate into the East Alcove before pulling the Courtyard Lever can never satisfy the Exit Gate requirements. Verified by `check_deadlocks_and_mus` (`CONFIRMED_DEADLOCK`, `REACHABLE_SOFT_LOCK`, BMC K=10): the trap is reached in 1 step (`cross_bone_gate_east_4_3`) from the start with `leverOn=false`, giving trap state `zone=1, hasIronKey=false, hasRelic=false, leverOn=false`. A 5-step winning trace exists: lever, cross bone gate, iron key, altar relic, exit gate.

## Current Behavior

1. WHEN the player crosses the One-Way Bone Gate while `leverOn` is false, THE room SHALL move the player to zone 1 with no transition back to zone 0.
2. WHILE the player is in zone 1 and `leverOn` is false, THE Courtyard Lever SHALL be unreachable, so `leverOn` can never become true.
3. WHEN the player stands in the trap state, THE Exit Gate SHALL stay locked, because it requires `ironKey`, `lever`, and `relic` all true.
4. WHEN the trap state is reached, THE room SHALL offer no path to Exit within the horizon K=10.
5. THE checker currently returns an empty MUS (`isDeletionMinimal: false`, `checkedDrops: 0`) for this trap, so the 3-Rune MUS Lock cannot name the blocking clauses.

## Expected Behavior

1. WHEN the player is in zone 1 and `leverOn` is false, THE room SHALL provide a way to set `leverOn` to true or to return to the Courtyard, so the Exit Gate requirements remain satisfiable.
2. WHEN the patched room is checked, THE verifier SHALL find at least one trace that collects the Iron Key, pulls the Courtyard Lever, claims the Altar Relic, passes the Exit Gate, and reaches Exit, and the tile engine SHALL replay it concretely.
3. WHEN the player crosses the One-Way Bone Gate with `leverOn` false, THE room SHALL NOT strand the player. This MAY be done by making the lever reachable from the East Alcove or by making the gate cross-able only after the lever is pulled.
4. WHEN the unpatched room is checked, THE verifier SHALL report its MUS with a non-empty set naming the One-Way Bone Gate and the Courtyard Lever clauses and `isDeletionMinimal: true`.

## Unchanged Behavior (Regression Prevention)

1. THE Exit Gate SHALL CONTINUE TO require `ironKey` true, `lever` true, and `relic` true before the player can pass it.
2. THE Altar Relic SHALL CONTINUE TO be mandatory before Exit: no trace reaches Exit with `hasRelic` false.
3. THE One-Way Bone Gate SHALL CONTINUE TO block the return path from zone 1 to zone 0 unless the repair explicitly changes it per Expected Behavior 3.
4. THE existing 5-step winning trace (lever, cross bone gate, iron key, altar relic, exit gate) SHALL CONTINUE TO reach Exit.
5. THE room layout (9x7 tiles), start position (2,3), and Exit position (7,5) SHALL CONTINUE TO be unchanged.
6. THE repair SHALL NOT satisfy the goal by removing the Altar Relic, the Iron Key, or the lever requirement from `exitGateRequires`.

## Verdict Scope

Results are scoped to `BMC K=10` over this room model. A passing gate means `PROVEN_SAFE_SCOPED` at that horizon, not a global guarantee.
