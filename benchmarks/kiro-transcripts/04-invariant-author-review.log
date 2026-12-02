[agent] Upgraded /Users/varunkashyap/.kiro/agents/branchwitness-watch--branchwitness-watcher.json to the V3 format; the original is saved as /Users/varunkashyap/.kiro/agents/branchwitness-watch--branchwitness-watcher.json.bak
[sandbox] Sandbox is off; network policy is not enforced by the local sandbox.
[sandbox] Sandbox is off; network policy is not enforced by the local sandbox.
[tool] Read File
[tool] status: InProgress
[tool] status: Completed
[tool] Read File
[tool] status: InProgress
[tool] status: Completed
[tool] Read File
[tool] status: InProgress
[tool] status: Completed
[tool] Tool Load
[tool] status: Completed
[tool] Tool Load
[tool] status: Completed
[tool] Tool Load
[tool] status: Completed
[tool] @branchwitness/check_deadlocks_and_mus
[tool] status: InProgress
[tool] @branchwitness/verify_repair_gate
[tool] status: InProgress
[tool] @branchwitness/verify_repair_gate
[tool] status: InProgress
[tool] @branchwitness/discover_divergences
[tool] status: InProgress
[tool] status: Completed
[tool] status: Completed
[tool] status: Completed
[tool] status: Completed
# Invariant report: crypt-lock Room 1 and WHO VA 2022 1.1 → 2.0

All findings below come from read-only tool runs. I did not edit any file. I did not open the two WHO XML files directly. The WHO findings come from `discover_divergences`.

## 1. Findings

| Artifact | Tool | Verdict | Scope |
|---|---|---|---|
| `room1-softlock.json` | `check_deadlocks_and_mus` | `CONFIRMED_DEADLOCK` (reachable soft-lock) | BMC K=10 |
| `room1-naive-cheat.json` | `verify_repair_gate` | `CONFIRMED_SPEC_VIOLATION`. Check 1 UNSAT, Check 2 SAT, **Check 3 SAT (fail)** | BMC K=10 |
| `room1-kiro-repaired.json` | `verify_repair_gate` | `PROVEN_SAFE_SCOPED`. Checks 1, 2 and 3 pass (UNSAT, SAT, UNSAT) | BMC K=10 |
| WHO 1.1 vs 2.0 | `discover_divergences` | `CONFIRMED_DEADLOCK` on `Id10304_a` only | DAG, 470 outcomes |

**Soft-lock.** The deletion-minimal MUS has three clauses:
- `lever_in_west_courtyard` (1,1)
- `bone_gate_blocks_west_4_3` (4,3)
- `exit_gate_requires_lever_7_4` (7,4)

The trap is a single step: crossing the bone gate before the lever strands the player in Zone 1 without the lever.

**Naive cheat.** The cheat turns the exit gate tile at (7,4) into `floor`. The gate gets "fixed" by deleting it, so Check 1 passes vacuously. The 2-step witness is `cross_bone_gate_east_4_3` then `step_exit_Z1`. It reaches the goal with no key, no lever and no relic. Check 3 only caught it because `altar_relic_required` is declared. The cheat also skips `ironKey` and `lever`, and nothing in the preset protects those.

**Kiro repair.** The only diff from the soft-lock preset is that tile (4,1) changes from `wall` to `floor`. This return arch lets the player go from the East Alcove back to the West Courtyard. The gate tile, `exitGateRequires` and the milestone are unchanged. The witness is 4 steps: relic, key, lever, then exit gate.

**WHO VA.** 469 of 470 outcomes are syntactically identical, and 469 are Z3-proven unchanged. `Id10304_a` goes from reachable to unreachable. The MUS is `rel_Id10304_a_c1`, `rel_Id10304_a_c2` and `rel_Id10334_c2`:
- `Id10304_a` requires `Id10334 = 'yes'`.
- `Id10304_a` requires `Id10305 = 'yes'`.
- `Id10334` requires `Id10305 != 'yes'`.

These clauses contradict each other. The witness is `Id10334 = other`, with `Id10304 = yes`, female, age 50.

## 2. Gaps in the current gate

The preset declares one milestone (`altar_relic_required`). That leaves these vacuous repairs undetected:

| Class | Example | Caught today? |
|---|---|---|
| Door deletion | Replace `exit_gate` or `bone_gate_east` with `floor` | Only if it also skips the relic |
| Requirement weakening | Set `exitGateRequires.lever` or `ironKey` to `false` | **No.** The relic milestone still holds. |
| Goal relocation | Move `exit` next to the start, or add a second `exit` in Zone 0 | Only if it skips the relic |
| Item or lever removal | Delete `lever`, `iron_key` or `relic` tiles, or make them auto-granted | **No** for the lever and key |
| Horizon shrink | Lower `horizon` below the depth of the trap | **No** |
| Collateral clinical drift | Edit another bind to make `Id10304_a` pass | Only via `allowedChangedOutcomes`. Without that argument, any change is flagged. |

## 3. Proposed `bugfix.md` Unchanged Behavior clauses (EARS)

### Dungeon (crypt-lock Room 1)

- **UB-D1 (lever):** WHEN the player reaches Exit, THE SYSTEM SHALL have set `leverOn` earlier on every reachable trajectory. Machine milestone: `varName: leverOn`, id `courtyard_lever_required`.
- **UB-D2 (key):** WHEN the player reaches Exit, THE SYSTEM SHALL have set `hasIronKey` earlier on every reachable trajectory. Milestone id: `iron_key_required`.
- **UB-D3 (relic):** The existing `altar_relic_required` stays. WHEN the player reaches Exit, THE SYSTEM SHALL have set `hasRelic` earlier.
- **UB-D4 (gate preserved):** THE SYSTEM SHALL keep exactly one `exit_gate` tile at (7,4) and one `exit` tile at (7,5). `exitGateRequires` SHALL stay equal to `{ironKey: true, lever: true, relic: true}`.
- **UB-D5 (bone gate stays one-way):** THE SYSTEM SHALL keep `bone_gate_east` at (4,3). The Zone 1 → Zone 0 transition through (4,3) SHALL stay disabled. Only additional transitions are allowed, and the repair may add at most one new passage tile.
- **UB-D6 (no goal relocation):** THE SYSTEM SHALL keep the goal set equal to `{exit at (7,5)}`. No other tile may act as a goal, and the Exit SHALL be reachable only through (7,4).
- **UB-D7 (collectibles intact):** THE SYSTEM SHALL keep one `lever` at (1,1), one `relic` at (5,1) and one `iron_key` at (7,3). Each stays an explicit action and is never auto-granted.
- **UB-D8 (horizon floor):** THE SYSTEM SHALL keep `horizon >= 10`. A repair SHALL NOT lower it to hide the trap.
- **UB-D9 (reachability):** WHERE all milestones are collected, THE SYSTEM SHALL reach Exit with a concrete replayable trace (Check 2).

Check 3 should become one UNSAT query over the conjunction of UB-D1, UB-D2 and UB-D3. That query is "Goal reached without milestone X" for each X. The gate currently runs it only for the declared milestones, which is why UB-D1 and UB-D2 must be added to `requiredMilestones`.

### Clinical (WHO VA 2022)

- **UB-C1 (collateral binds):** WHEN `Id10304_a` is repaired, THE SYSTEM SHALL leave the other 469 outcomes with the same reachability and relevance as 1.1. `allowedChangedOutcomes` SHALL be exactly `["Id10304_a"]`, and no other ID is allowed.
- **UB-C2 (the `Id10334` bind is protected):** THE SYSTEM SHALL keep the `Id10334` relevance clauses (including `rel_Id10334_c2`) unchanged unless the owner approves. The repair SHOULD change only the `Id10304_a` relevance, because deleting `Id10334` or `Id10305` would silently alter their downstream binds.
- **UB-C3 (non-vacuous target):** WHEN the repair is applied, THE SYSTEM SHALL keep `Id10304_a` reachable. Inputs like the witness above (female, age 50, `Id10304 = yes`, with a consistent `Id10305` and `Id10334`) SHALL show the question, and it SHALL replay in the real runtime engine.
- **UB-C4 (no gating removal):** THE SYSTEM SHALL keep `Id10304_a` relevant only for the female, age-appropriate and `Id10304 = yes` population. Replacing its relevance with `true()` is rejected.
- **UB-C5 (unmodeled constructs):** IF an XPath construct in the changed binds is not modeled, THEN THE SYSTEM SHALL report `UNKNOWN_UNMODELED` and SHALL NOT treat it as safe.
- **UB-C6 (copy):** The patch output SHALL be labeled "Verified Kiro Patch Preview (For Owner Review)". It SHALL NOT say WHO made an unauthorized mistake unless it cites DigitVA's `digitva-13x` override. No spooky wording is allowed in `apps/triage-witness`.

## 4. Recommended preset and gate changes (for the owner)

Add these to `requiredMilestones` in all three Room 1 presets:

```json
{ "id": "courtyard_lever_required", "label": "Courtyard Lever must be pulled before reaching Exit", "varName": "leverOn" },
{ "id": "iron_key_required", "label": "Iron Key must be collected before reaching Exit", "varName": "hasIronKey" }
```

Beyond the milestones, I recommend extending `verify_repair_gate` with structural diff checks. These are ideas for the MCP maintainers. The tool does not do them today:
1. Compare gate and goal tile counts against the baseline (UB-D4, D6, D7).
2. Compare `exitGateRequires` against the baseline (key-weakening).
3. Enforce `horizon >= baseline` (UB-D8).
4. In DAG mode, require `allowedChangedOutcomes` and fail on any extra changed outcome (UB-C1).

## 5. Expected results after adding the milestones

- **Naive cheat:** still fails Check 3, now on all three milestones.
- **Kiro repair:** should still pass. Its witness collects the relic, key and lever before the exit gate. I have not re-run it with the new milestones.
- **A key-weakening repair** (`exitGateRequires.ironKey: false`) would now fail Check 3 on `iron_key_required`. I have not run this case.

All Check 1 and Check 3 results are scoped to BMC K=10 or DAG over the modeled outcomes. They are not global bug-free claims.
