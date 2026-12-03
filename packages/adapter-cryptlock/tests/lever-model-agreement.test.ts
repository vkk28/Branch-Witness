/**
 * Model / engine agreement for CryptLock (focus: the Courtyard Lever).
 *
 * The real CryptEngine toggles the lever on EVERY step onto its tile. These tests check that the
 * compiled BMC StateWorkflowIR agrees with that behaviour:
 *
 *  1. Simulation (IR -> engine): for every IR-reachable state, replaying its shortest IR trace in
 *     CryptEngine either fails (the candidate is then not certified) or ends in the same zone, lever
 *     position and intact bridges. A successful replay can never disagree on the lever. Item flags
 *     (keys, relic) may only be HIGHER in the engine: walking a corridor that holds a key picks it up
 *     in transit, and items only enable moves. Pre-fix, this property failed: crossing a bridge onto
 *     the lever switched it on in the engine but not in the IR.
 *     Replays can fail when an item tile is the only corridor (the engine forces the pickup, so some
 *     IR orders are not walkable). That makes the IR over-approximate, which is the conservative
 *     direction: such witnesses are rejected (REJECTED_REPLAY), never certified.
 *  2. Coverage (engine -> IR), bridge-free rooms: every abstract state the engine can reach by
 *     cardinal moves is also IR-reachable, so a PROVEN_SAFE_SCOPED proof cannot miss an engine
 *     state (e.g. "lever switched back off").
 *
 * Known remaining gap, kept explicit: stepping onto a crumbling bridge and back collapses it in the
 * engine without crossing. The IR does not model that move, so property 2 is only asserted for rooms
 * without bridges.
 */
import { describe, expect, it } from "vitest";
import { evaluateExpr, initialBmcState, replayBmcActions, type ScalarValue, type StateWorkflowIR } from "@branchwitness/core";
import {
  applyCardinalStep,
  compileDungeonWithMeta,
  coordKey,
  createInitialEngineState,
  CRYPTLOCK_PRESETS,
  ROOM_1_KIRO_PATCHED,
  ROOM_1_NAIVE_CHEAT,
  ROOM_4_CRUMBLING_BRIDGE,
  replayCryptLockSteps,
  type CryptEngineState,
  type DungeonRoomSpec,
  type TileKind,
} from "../src/index.js";

type Env = Record<string, ScalarValue>;

const ITEM_FLAGS = new Set(["hasIronKey", "hasBrassKey", "hasRelic"]);

function withTiles(room: DungeonRoomSpec, id: string, edits: Array<[number, number, TileKind]>): DungeonRoomSpec {
  const tiles = [...room.tiles];
  for (const [x, y, k] of edits) tiles[y * room.width + x] = k;
  return { ...room, id, name: id, tiles };
}

/** The case found by the recorded kiro-cli session: Room 4 with the lever moved onto the bridge's east landing. */
const ROOM_4_LEVER_ON_LANDING = withTiles(ROOM_4_CRUMBLING_BRIDGE, "room4-lever-on-landing", [
  [1, 1, "floor"],
  [6, 1, "lever"],
]);
const room4Steps = (actions: string[]) =>
  [ROOM_4_LEVER_ON_LANDING, actions.map((action) => ({ action, targetCoord: { x: 0, y: 0 } }))] as const;

/** Lever right behind a one-way gate (gate exit lands on the lever tile). */
const ROOM_1_LEVER_BEHIND_GATE = withTiles(ROOM_1_KIRO_PATCHED, "room1-lever-behind-gate", [
  [1, 1, "floor"],
  [5, 3, "lever"],
]);

/** Lever on a single-tile corridor between two chambers (a cut vertex). */
const ROOM_4_LEVER_CORRIDOR = withTiles(ROOM_4_CRUMBLING_BRIDGE, "room4-lever-corridor", [
  [1, 1, "floor"],
  [4, 1, "lever"],
  [5, 1, "floor"],
]);

const ROOMS: DungeonRoomSpec[] = [
  ...CRYPTLOCK_PRESETS,
  ROOM_1_KIRO_PATCHED,
  ROOM_1_NAIVE_CHEAT,
  ROOM_4_LEVER_ON_LANDING,
  ROOM_1_LEVER_BEHIND_GATE,
  ROOM_4_LEVER_CORRIDOR,
];

const key = (ir: StateWorkflowIR, s: Env) => ir.vars.map((v) => `${v.name}=${String(s[v.name])}`).join("|");

/** All IR-reachable states with one shortest action trace each (plain BFS over guarded transitions). */
function irReachable(ir: StateWorkflowIR): Map<string, { state: Env; trace: string[] }> {
  const start = initialBmcState(ir);
  const seen = new Map([[key(ir, start), { state: start, trace: [] as string[] }]]);
  const queue = [start];
  while (queue.length) {
    const s = queue.shift()!;
    const { trace } = seen.get(key(ir, s))!;
    for (const t of ir.transitions ?? []) {
      if (evaluateExpr(t.guard, s) !== true) continue;
      const next: Env = { ...s };
      for (const [k, e] of Object.entries(t.updates)) next[k] = evaluateExpr(e, s);
      const k = key(ir, next);
      if (!seen.has(k)) {
        seen.set(k, { state: next, trace: [...trace, t.action] });
        queue.push(next);
      }
    }
  }
  return seen;
}

/** Engine state projected onto the IR's variables; null while standing on a gate / bridge tile. */
function abstractEngine(room: DungeonRoomSpec, ir: StateWorkflowIR, e: CryptEngineState): Env | null {
  const { meta } = compileDungeonWithMeta(room);
  const zone = meta.nodeToZone.get(coordKey(e.pos.x, e.pos.y));
  if (zone === undefined) return null;
  const out: Env = { zone };
  for (const v of ir.vars) {
    if (v.name === "zone") continue;
    const m = v.name.match(/^bridge_(\d+)_intact$/);
    if (m) {
      const c = meta.bridgeCoords[Number(m[1])];
      out[v.name] = !e.collapsedBridges.includes(coordKey(c.x, c.y));
    } else {
      out[v.name] = e[v.name as keyof CryptEngineState] as ScalarValue;
    }
  }
  return out;
}

describe("CryptLock IR agrees with CryptEngine on lever toggling", () => {
  it("lever is modeled as a toggle (activate + deactivate) and gate landings apply tile effects", () => {
    const actions = compileDungeonWithMeta(ROOM_4_LEVER_ON_LANDING).ir.transitions!.map((t) => t.action);
    expect(actions).toContain("activate_courtyard_lever");
    expect(actions).toContain("deactivate_courtyard_lever");
    const cross = compileDungeonWithMeta(ROOM_4_LEVER_ON_LANDING).ir.transitions!.find((t) => t.action === "cross_bridge_0_Z0_to_Z1")!;
    expect(Object.keys(cross.updates).sort()).toEqual(["bridge_0_intact", "leverOn", "zone"]);
  });

  it("regression (kiro-cli session 06): the bridge landing switches the lever on, so 'walk back to activate' is no longer a valid IR plan", () => {
    const ir = compileDungeonWithMeta(ROOM_4_LEVER_ON_LANDING).ir;
    const bad = ["cross_bridge_0_Z0_to_Z1", "claim_altar_relic", "activate_courtyard_lever", "unlock_exit_gate_9_1_Z1_to_Z2"];
    const good = ["cross_bridge_0_Z0_to_Z1", "claim_altar_relic", "unlock_exit_gate_9_1_Z1_to_Z2"];
    expect(replayBmcActions(ir, bad).valid).toBe(false);
    const irGood = replayBmcActions(ir, good);
    expect(irGood.valid && irGood.goalReached).toBe(true);
    const engine = replayCryptLockSteps(...room4Steps(good));
    expect(engine.valid).toBe(true);
    expect(engine.finalState.leverOn && engine.finalState.hasRelic).toBe(true);
  });

  it("a lever on the only corridor becomes its own zone (entering it toggles)", () => {
    const corridor = withTiles(ROOM_4_CRUMBLING_BRIDGE, "lever-corridor", [
      [1, 1, "floor"],
      [4, 1, "lever"],
      [5, 1, "floor"],
    ]);
    const actions = compileDungeonWithMeta(corridor).ir.transitions!.map((t) => t.action);
    expect(actions.some((a) => a.startsWith("enter_lever_from_Z"))).toBe(true);
    expect(actions).not.toContain("activate_courtyard_lever");
  });

  for (const room of ROOMS) {
    it(`simulation: every IR-reachable state replays to the same engine state (${room.id})`, () => {
      const ir = compileDungeonWithMeta(room).ir;
      const mismatches: string[] = [];
      for (const { state, trace } of irReachable(ir).values()) {
        const replay = replayCryptLockSteps(
          room,
          trace.map((action) => ({ action, targetCoord: { x: 0, y: 0 } }))
        );
        if (!replay.valid) continue; // conservative: not walkable in the engine -> never certified
        const got = abstractEngine(room, ir, replay.finalState);
        const agrees =
          got !== null &&
          ir.vars.every((v) =>
            ITEM_FLAGS.has(v.name) ? state[v.name] !== true || got[v.name] === true : got[v.name] === state[v.name]
          );
        if (!agrees) {
          mismatches.push(`[${trace.join(" > ")}] IR ${key(ir, state)} vs engine ${got ? key(ir, got) : `invalid replay`}`);
        }
      }
      expect(mismatches).toEqual([]);
    });
  }

  for (const room of ROOMS.filter((r) => !r.tiles.includes("crumbling_bridge"))) {
    it(`coverage: every engine-reachable abstract state is IR-reachable (${room.id})`, () => {
      const ir = compileDungeonWithMeta(room).ir;
      const irKeys = new Set(irReachable(ir).keys());
      const ek = (s: CryptEngineState) =>
        `${s.pos.x},${s.pos.y}|${+s.hasIronKey}${+s.hasBrassKey}${+s.hasRelic}${+s.leverOn}`;
      const start = createInitialEngineState(room);
      const seen = new Set([ek(start)]);
      const queue = [start];
      const missing = new Set<string>();
      while (queue.length) {
        const s = queue.shift()!;
        const abs = abstractEngine(room, ir, s);
        if (abs && !irKeys.has(key(ir, abs))) missing.add(key(ir, abs));
        if (s.reachedExit) continue;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const r = applyCardinalStep(room, s, dx, dy);
          if (r.moved && !seen.has(ek(r.next))) {
            seen.add(ek(r.next));
            queue.push(r.next);
          }
        }
      }
      expect([...missing]).toEqual([]);
    });
  }
});
