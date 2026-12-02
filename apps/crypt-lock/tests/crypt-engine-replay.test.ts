/**
 * Concrete CryptEngine replay regression tests covering all Z3 macro-witness
 * permutations on Room 1 Kiro Repaired, anti-cheat bypass strictness on
 * Room 1 Naive Cheat, and Room 4 Crumbling Bridge Trap.
 */
import { describe, expect, it } from "vitest";
import { CryptLockAdapter } from "../src/adapter/cryptlock-adapter.js";
import {
  ROOM_1_KIRO_PATCHED,
  ROOM_1_NAIVE_CHEAT,
  ROOM_4_CRUMBLING_BRIDGE,
} from "../src/adapter/presets.js";

describe("CryptLock concrete Ghost Playtester replay", () => {
  it("replays all 6 macro-action permutations of Room 1 Kiro Repaired to Exit with Relic and Lever", () => {
    const permutations = [
      ["claim_altar_relic", "activate_courtyard_lever", "pickup_iron_key"],
      ["claim_altar_relic", "pickup_iron_key", "activate_courtyard_lever"],
      ["activate_courtyard_lever", "claim_altar_relic", "pickup_iron_key"],
      ["activate_courtyard_lever", "pickup_iron_key", "claim_altar_relic"],
      ["pickup_iron_key", "claim_altar_relic", "activate_courtyard_lever"],
      ["pickup_iron_key", "activate_courtyard_lever", "claim_altar_relic"],
    ];

    for (const order of permutations) {
      const steps = [...order, "unlock_exit_gate_7_4_Z0_to_Z2"].map((action) => ({
        action,
        targetCoord: { x: 0, y: 0 },
      }));
      const trace = CryptLockAdapter.replay(ROOM_1_KIRO_PATCHED, steps);
      expect(trace.valid).toBe(true);
      expect(trace.finalState.reachedExit).toBe(true);
      expect(trace.finalState.hasRelic).toBe(true);
      expect(trace.finalState.hasIronKey).toBe(true);
      expect(trace.finalState.leverOn).toBe(true);
      expect(trace.allTilePositions.length).toBeGreaterThan(10);
    }
  });

  it("replays Room 1 Naive Cheat bypass to Exit strictly WITHOUT collecting Altar Relic", () => {
    const trace = CryptLockAdapter.replay(ROOM_1_NAIVE_CHEAT, [
      { action: "cross_bone_gate_east_4_3", targetCoord: { x: 0, y: 0 } },
      { action: "step_exit_Z1", targetCoord: { x: 0, y: 0 } },
    ]);
    expect(trace.valid).toBe(true);
    expect(trace.finalState.reachedExit).toBe(true);
    expect(trace.finalState.hasRelic).toBe(false);
    expect(trace.allTilePositions.length).toBeGreaterThan(5);
  });

  it("replays Room 4 Crumbling Bridge trap sequence and collapses bridge at (5,1)", () => {
    const trace = CryptLockAdapter.replay(ROOM_4_CRUMBLING_BRIDGE, [
      { action: "cross_bridge_0_Z0_to_Z1", targetCoord: { x: 5, y: 1 } },
    ]);
    expect(trace.valid).toBe(true);
    expect(trace.finalState.collapsedBridges).toContain("5,1");
    expect(trace.finalState.leverOn).toBe(false);
    expect(trace.finalState.reachedExit).toBe(false);
  });
});
