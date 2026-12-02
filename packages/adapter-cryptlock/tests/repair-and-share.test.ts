/**
 * CryptLock live repair synthesis (Room 1, Room 2, Room 4, a trap drawn on Room 3) and the
 * share-URL codec. Every certified repair is re-checked here independently: the gate is re-run
 * on the repaired room and the Check 2 witness is replayed tile-by-tile in the real CryptEngine.
 */
import { afterAll, describe, expect, it } from "vitest";
import { disposeZ3, nodeRepairBackend, synthesizeVerifiedRepairs, verifyRepairGate } from "@branchwitness/core";
import {
  CryptLockAdapter,
  decodeRoomShare,
  encodeRoomShare,
  qualifyingExitState,
  replayCryptLockSteps,
  ROOM_1_SOFTLOCK,
  ROOM_2_IMPOSSIBLE_CYCLE,
  ROOM_3_VERIFIED_SANCTUM,
  ROOM_4_CRUMBLING_BRIDGE,
  roomFromHash,
  roomShareHash,
  type DungeonRoomSpec,
} from "../src/index.js";

afterAll(async () => {
  await disposeZ3();
});

const synth = (room: DungeonRoomSpec) =>
  synthesizeVerifiedRepairs({ backend: nodeRepairBackend, adapter: CryptLockAdapter, artifact: room });

async function expectIndependentlyVerified(room: DungeonRoomSpec) {
  const ir = CryptLockAdapter.compileToIR(room);
  const gate = await verifyRepairGate({ mode: "bmc", patchedIR: ir });
  expect(gate.checks.map((c) => c.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
  const trace = replayCryptLockSteps(room, CryptLockAdapter.extractInputSteps(gate.checks[1].witnessTrace!, ir));
  const exit = qualifyingExitState(room, trace);
  expect(exit?.reachedExit).toBe(true);
  for (const m of room.requiredMilestones) expect(exit?.[m.varName]).toBe(true);
}

describe("CryptLock MUS-guided repair synthesis", () => {
  it("Room 1: carves a return arch (keeps the one-way gate) and rejects the door-deleting cheat on Check 3", async () => {
    const res = await synth(ROOM_1_SOFTLOCK);
    expect(res.defectVerdict).toBe("CONFIRMED_DEADLOCK");
    expect(res.certified?.label).toMatch(/return arch/);
    expect(res.certified?.artifact?.tiles.includes("bone_gate_east")).toBe(true);
    const cheat = res.candidates.find((c) => c.strategy === "naive");
    expect(cheat?.status).toBe("REJECTED_CHECK3");
    expect(cheat?.gate.checks[2].violatedMilestoneId).toBe("altar_relic_required");
    // The rejected cheat's bypass is real in the engine: it reaches Exit without the relic.
    const bypass = replayCryptLockSteps(
      cheat!.artifact!,
      CryptLockAdapter.extractInputSteps(cheat!.bypassTrace!, cheat!.patchedIR)
    );
    expect(bypass.valid).toBe(true);
    expect(bypass.finalState.hasRelic).toBe(false);
    await expectIndependentlyVerified(res.certified!.artifact!);
  });

  it("Room 4: reinforces the crumbling bridge (same edit as the stored room2-bridge-repaired preset)", async () => {
    const res = await synth(ROOM_4_CRUMBLING_BRIDGE);
    expect(res.certified?.label).toMatch(/Reinforce the Crumbling Bridge at \(5,1\)/);
    expect(res.candidates.some((c) => c.status === "REJECTED_CHECK3")).toBe(true);
    await expectIndependentlyVerified(res.certified!.artifact!);
  });

  it("Room 2: fixes the unreachable goal (UNREACHABLE_GOAL) with a certified edit", async () => {
    const res = await synth(ROOM_2_IMPOSSIBLE_CYCLE);
    expect(res.defect?.mode === "bmc" && res.defect.deadlock.deadlockKind).toBe("UNREACHABLE_GOAL");
    expect(res.certified).not.toBeNull();
    await expectIndependentlyVerified(res.certified!.artifact!);
  });

  it("Room 3 is already safe: nothing to repair", async () => {
    const res = await synth(ROOM_3_VERIFIED_SANCTUM);
    expect(res.defectFound).toBe(false);
    expect(res.verdict).toBe("PROVEN_SAFE_SCOPED");
  });

  it("an unseen trap drawn in the editor (one-way gate over Room 3's brass door) gets a certified repair", async () => {
    const tiles = [...ROOM_3_VERIFIED_SANCTUM.tiles];
    tiles[2 * ROOM_3_VERIFIED_SANCTUM.width + 4] = "bone_gate_east";
    const trap: DungeonRoomSpec = { ...ROOM_3_VERIFIED_SANCTUM, id: "room3-edited", tiles };
    const res = await synth(trap);
    expect(res.defectVerdict).toBe("CONFIRMED_DEADLOCK");
    expect(res.certified).not.toBeNull();
    expect(res.candidates.some((c) => c.status === "REJECTED_CHECK3")).toBe(true);
    await expectIndependentlyVerified(res.certified!.artifact!);
  });
});

describe("Share-URL codec", () => {
  it("round-trips a room through #room=... exactly", () => {
    const hash = roomShareHash(ROOM_1_SOFTLOCK);
    expect(hash.startsWith("#room=")).toBe(true);
    const back = roomFromHash(hash)!;
    expect(back.tiles).toEqual(ROOM_1_SOFTLOCK.tiles);
    expect([back.width, back.height, back.horizon]).toEqual([9, 7, ROOM_1_SOFTLOCK.horizon]);
    expect(back.exitGateRequires).toEqual({ ...ROOM_1_SOFTLOCK.exitGateRequires, brassKey: false });
    expect(back.requiredMilestones).toEqual(ROOM_1_SOFTLOCK.requiredMilestones);
    expect(back.id).toBe(`shared-${ROOM_1_SOFTLOCK.id}`);
    expect(CryptLockAdapter.compileToIR(back).transitions).toEqual(CryptLockAdapter.compileToIR(ROOM_1_SOFTLOCK).transitions);
  });

  it("returns null without a room key and rejects malformed or hostile payloads", () => {
    expect(roomFromHash("")).toBeNull();
    expect(roomFromHash("#other=1")).toBeNull();
    expect(() => decodeRoomShare("not base64!")).toThrow();
    const enc = (p: unknown) => Buffer.from(JSON.stringify(p)).toString("base64url");
    const good = JSON.parse(Buffer.from(encodeRoomShare(ROOM_1_SOFTLOCK), "base64url").toString("utf8"));
    expect(() => decodeRoomShare(enc({ ...good, v: 2 }))).toThrow(/version/);
    expect(() => decodeRoomShare(enc({ ...good, rows: ["#S#", "#E#"] }))).toThrow(/height/);
    expect(() => decodeRoomShare(enc({ ...good, rows: good.rows.map((r: string) => r.replace("S", ".")) }))).toThrow(/Start/);
    expect(() => decodeRoomShare(enc({ ...good, rows: [good.rows[0], "#<script>", ...good.rows.slice(2)] }))).toThrow();
    expect(() => decodeRoomShare(enc({ ...good, k: 999 }))).toThrow(/Horizon/);
    expect(() => decodeRoomShare(enc({ ...good, ms: [["x", "y", "isAdmin"]] }))).toThrow(/unsupported flag/);
    const named = decodeRoomShare(enc({ ...good, name: "My\u0007 room\n" }));
    expect(named.name).toBe("My  room");
  });
});
