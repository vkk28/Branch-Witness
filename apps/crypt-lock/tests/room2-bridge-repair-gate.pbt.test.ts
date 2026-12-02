/**
 * Task 1 — Bug Condition Exploration (Property 1) for room2-bridge-lever-softlock-fix.
 *
 * Runs against the UNFIXED preset room2-bridge-trap.json. The property test is EXPECTED TO FAIL
 * on the trap preset: that failure confirms the soft-lock. Re-point PRESET_FILE at
 * room2-bridge-repaired.json to check the fix.
 *
 * Scope: concrete CryptEngine, move sequences up to length 10 (matches BMC K=10), exhaustive BFS
 * over engine states for reachability. Not a global proof.
 *
 * **Validates: Requirements 1.1, 1.3**
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  applyCardinalStep,
  coordKey,
  createInitialEngineState,
} from "../src/adapter/crypt-engine.js";
import type { CryptEngineState, DungeonRoomSpec } from "../src/adapter/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const loadPreset = (file: string): DungeonRoomSpec =>
  JSON.parse(readFileSync(join(here, "../src/presets", file), "utf8")) as DungeonRoomSpec;

const PRESET_FILE = "room2-bridge-trap.json"; // UNFIXED
const REPAIRED_PRESET_FILE = "room2-bridge-repaired.json";
const BRIDGE = { x: 5, y: 1 };

type Dir = "N" | "S" | "E" | "W";
const DELTA: Record<Dir, [number, number]> = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] };
const DIRS: Dir[] = ["N", "S", "E", "W"];

function replay(room: DungeonRoomSpec, moves: Dir[]) {
  let state = createInitialEngineState(room);
  let bugCondition = false;
  for (const m of moves) {
    const [dx, dy] = DELTA[m];
    const from = state.pos;
    const res = applyCardinalStep(room, state, dx, dy);
    if (res.moved) {
      if (from.x === BRIDGE.x && from.y === BRIDGE.y && !state.leverOn) bugCondition = true;
      state = res.next;
    }
  }
  return { state, bugCondition };
}

const stateKey = (s: CryptEngineState) =>
  `${s.pos.x},${s.pos.y}|${+s.hasIronKey}${+s.hasBrassKey}${+s.hasRelic}${+s.leverOn}|${[...s.collapsedBridges].sort().join(";")}`;

/** BFS over the concrete engine state space (finite: tiny grid, few flags). */
function exitReachable(room: DungeonRoomSpec, from: CryptEngineState): boolean {
  if (from.reachedExit) return true;
  const seen = new Set([stateKey(from)]);
  const queue = [from];
  while (queue.length) {
    const s = queue.shift()!;
    for (const d of DIRS) {
      const [dx, dy] = DELTA[d];
      const r = applyCardinalStep(room, s, dx, dy);
      if (!r.moved) continue;
      if (r.next.reachedExit) return true;
      const k = stateKey(r.next);
      if (!seen.has(k)) {
        seen.add(k);
        queue.push(r.next);
      }
    }
  }
  return false;
}

describe("Property 1: Bug Condition — Exit stays reachable after stepping off the bridge with lever off", () => {
  const exploration = (room: DungeonRoomSpec) =>
    fc.property(fc.array(fc.constantFrom(...DIRS), { maxLength: 10 }), (moves) => {
      const { state, bugCondition } = replay(room, moves);
      fc.pre(bugCondition);
      return exitReachable(room, state);
    });

  it("holds for all bug-condition sequences on the repaired preset (task 4.2: PASSES)", () => {
    fc.assert(exploration(loadPreset(REPAIRED_PRESET_FILE)), { numRuns: 500 });
  });

  it("[trap] property is falsified on the unfixed trap preset (documented expected failure)", () => {
    const result = fc.check(exploration(loadPreset(PRESET_FILE)), { numRuns: 500 });
    expect(result.failed).toBe(true);
  });
});

describe("Concrete cases on the trap preset (reproduce the bug in the real engine)", () => {
  const room = loadPreset("room2-bridge-trap.json");

  it("East x4 then West x2: first West lands on (6,1), second is collapsed_bridge", () => {
    // Note: the spec says "East x4 then West", but Start is (3,1), so East x4 ends at (7,1).
    // One West reaches (6,1); the blocked step is the second West.
    let state = createInitialEngineState(room);
    for (let i = 0; i < 4; i++) state = applyCardinalStep(room, state, 1, 0).next;
    expect(state.pos).toEqual({ x: 7, y: 1 });
    state = applyCardinalStep(room, state, -1, 0).next;
    expect(state.pos).toEqual({ x: 6, y: 1 });
    const r = applyCardinalStep(room, state, -1, 0);
    expect(r.moved).toBe(false);
    expect(r.blockedReason).toBe("collapsed_bridge");
    expect(r.next.collapsedBridges).toEqual(["5,1"]);
    expect(r.next.leverOn).toBe(false);
  });

  it("East x3 (to 6,1) then West: blocked with collapsed_bridge", () => {
    let state = createInitialEngineState(room);
    for (let i = 0; i < 3; i++) state = applyCardinalStep(room, state, 1, 0).next;
    expect(state.pos).toEqual({ x: 6, y: 1 });
    expect(state.collapsedBridges).toEqual([coordKey(5, 1)]);
    const r = applyCardinalStep(room, state, -1, 0);
    expect(r.moved).toBe(false);
    expect(r.blockedReason).toBe("collapsed_bridge");
    expect(r.next.collapsedBridges).toEqual(["5,1"]);
    expect(r.next.leverOn).toBe(false);
    expect(r.next.reachedExit).toBe(false);
  });

  it("after taking the relic at (7,1), East into (9,1) is exit_gate_locked", () => {
    let state = createInitialEngineState(room);
    for (let i = 0; i < 4; i++) state = applyCardinalStep(room, state, 1, 0).next;
    expect(state.pos).toEqual({ x: 7, y: 1 });
    expect(state.hasRelic).toBe(true);
    state = applyCardinalStep(room, state, 1, 0).next; // (8,1)
    const r = applyCardinalStep(room, state, 1, 0); // (9,1)
    expect(r.moved).toBe(false);
    expect(r.blockedReason).toBe("exit_gate_locked");
  });

  it("[informational] bridge step-back: stepping West off (5,1) also collapses it in the engine", () => {
    let state = createInitialEngineState(room);
    state = applyCardinalStep(room, state, 1, 0).next; // (4,1)
    state = applyCardinalStep(room, state, 1, 0).next; // (5,1) bridge
    const r = applyCardinalStep(room, state, -1, 0); // back to (4,1)
    // Recorded, not asserted as correct/incorrect behaviour: the BMC IR does not model returning.
    console.info(
      `[info] bridge step-back: moved=${r.moved} pos=${JSON.stringify(r.next.pos)} collapsed=${JSON.stringify(r.next.collapsedBridges)}`
    );
    expect(r.moved).toBe(true);
  });
});

/* ------------------------------------------------------------------------------------------------
 * Task 3 — Preservation (Property 2), observation-first.
 *
 * Separate describe blocks: run with `-t "Property 2"` to run only these. They are expected to
 * PASS on the unfixed trap preset (baseline behaviour to preserve).
 *
 * **Validates: Requirements 3.1, 3.2**
 * ---------------------------------------------------------------------------------------------- */
import { canUnlockExitGate } from "../src/adapter/crypt-engine.js";

const TRAP_FILE = "room2-bridge-trap.json";
const REPAIRED_FILE = "room2-bridge-repaired.json";
/** Preset the preservation properties are pointed at (trap = unfixed baseline). */
const PRESERVATION_PRESET = TRAP_FILE;

const moveSeq = (max: number) => fc.array(fc.constantFrom(...DIRS), { maxLength: max });

interface Outcome {
  pos: { x: number; y: number };
  hasRelic: boolean;
  leverOn: boolean;
  reachedExit: boolean;
  blockedReason: string | undefined;
}

/** Per-step observable outcome. collapsedBridges is deliberately excluded. */
function trace(room: DungeonRoomSpec, moves: Dir[]) {
  let state = createInitialEngineState(room);
  const outcomes: Outcome[] = [];
  let bugCondition = false;
  let sawCollapsedBlock = false;
  let maxX = state.pos.x;
  let everCollapsed = false;
  for (const m of moves) {
    const [dx, dy] = DELTA[m];
    const from = state.pos;
    const res = applyCardinalStep(room, state, dx, dy);
    if (res.moved) {
      if (from.x === BRIDGE.x && from.y === BRIDGE.y && !state.leverOn) bugCondition = true;
      state = res.next;
      maxX = Math.max(maxX, state.pos.x);
      if (state.collapsedBridges.length > 0) everCollapsed = true;
    }
    if (res.blockedReason === "collapsed_bridge") sawCollapsedBlock = true;
    outcomes.push({
      pos: { ...state.pos },
      hasRelic: state.hasRelic,
      leverOn: state.leverOn,
      reachedExit: state.reachedExit,
      blockedReason: res.blockedReason,
    });
  }
  return { state, outcomes, bugCondition, sawCollapsedBlock, maxX, everCollapsed };
}

describe("Property 2: Preservation — observed baseline on the unfixed trap preset (unit checks)", () => {
  const room = loadPreset(PRESERVATION_PRESET);
  const walk = (moves: Dir[]) => trace(room, moves);

  it("lever-first route reaches Exit with hasRelic and leverOn true", () => {
    const moves: Dir[] = ["W", "W", ...Array<Dir>(9).fill("E")]; // (3,1)->(1,1) lever ->(10,1) exit
    const t = walk(moves);
    expect(t.bugCondition).toBe(false);
    expect(t.state.pos).toEqual({ x: 10, y: 1 });
    expect(t.state.reachedExit).toBe(true);
    expect(t.state.hasRelic).toBe(true);
    expect(t.state.leverOn).toBe(true);
  });

  it("sequences confined to x<=4 never collapse a bridge", () => {
    const t = walk(["E", "W", "W", "W", "E", "N", "S", "E"]);
    expect(t.maxX).toBeLessThanOrEqual(4);
    expect(t.state.collapsedBridges).toEqual([]);
  });

  it("canUnlockExitGate is false without relic or without lever, true with both", () => {
    const base = createInitialEngineState(room);
    expect(canUnlockExitGate(room, base)).toBe(false);
    expect(canUnlockExitGate(room, { ...base, hasRelic: true })).toBe(false);
    expect(canUnlockExitGate(room, { ...base, leverOn: true })).toBe(false);
    expect(canUnlockExitGate(room, { ...base, hasRelic: true, leverOn: true })).toBe(true);
  });

  it("static preset facts: exitGateRequires, milestone, 12x3, horizon 10", () => {
    expect(room.exitGateRequires).toEqual({ ironKey: false, lever: true, relic: true });
    expect(room.requiredMilestones).toEqual([
      expect.objectContaining({ id: "altar_relic_required", varName: "hasRelic" }),
    ]);
    expect(room.width).toBe(12);
    expect(room.height).toBe(3);
    expect(room.horizon).toBe(10);
  });
});

describe("Property 2: Preservation — protected progression (property, per preset)", () => {
  for (const file of [PRESERVATION_PRESET, REPAIRED_FILE]) {
    it(`[${file}] any sequence (len<=10) that reaches Exit has hasRelic and leverOn true`, () => {
      const room = loadPreset(file);
      fc.assert(
        fc.property(moveSeq(10), (moves) => {
          let state = createInitialEngineState(room);
          for (const m of moves) {
            const [dx, dy] = DELTA[m];
            state = applyCardinalStep(room, state, dx, dy).next;
            if (state.reachedExit && !(state.hasRelic && state.leverOn)) return false;
          }
          return true;
        }),
        { numRuns: 1000 }
      );
    });

    it(`[${file}] sequences confined to x<=4 never collapse a bridge`, () => {
      const room = loadPreset(file);
      fc.assert(
        fc.property(moveSeq(10), (moves) => {
          const t = trace(room, moves);
          fc.pre(t.maxX <= 4);
          return !t.everCollapsed && t.state.collapsedBridges.length === 0;
        }),
        { numRuns: 500 }
      );
    });
  }
});

describe("Property 2: Preservation — non-bug-condition outcomes recorded on trap equal repaired preset", () => {
  // The design says F and F' agree for all NOT isBugCondition sequences. Observation shows that is
  // too broad: a lever-first sequence that crosses the bridge and walks back West is NOT a bug
  // condition, yet the trap engine blocks re-entry (collapsed_bridge) while the repaired preset
  // allows it. The equivalence is therefore asserted only for sequences where the trap run never
  // hits a collapsed bridge, and the divergence is pinned in its own test below.
  it("agree on position, hasRelic, leverOn, reachedExit, blockedReason at every step", () => {
    const trap = loadPreset(TRAP_FILE);
    const repaired = loadPreset(REPAIRED_FILE);
    fc.assert(
      fc.property(moveSeq(10), (moves) => {
        const a = trace(trap, moves);
        fc.pre(!a.bugCondition && !a.sawCollapsedBlock);
        const b = trace(repaired, moves);
        expect(b.outcomes).toEqual(a.outcomes);
        return true;
      }),
      { numRuns: 1000 }
    );
  });

  it("[observed divergence] lever on, cross bridge, step back West: trap blocks, repaired allows", () => {
    const trap = loadPreset(TRAP_FILE);
    const repaired = loadPreset(REPAIRED_FILE);
    // (3,1) W W -> lever (1,1); E x5 -> (6,1) (bridge collapses in trap); W -> (5,1)
    const moves: Dir[] = ["W", "W", "E", "E", "E", "E", "E", "W"];
    const a = trace(trap, moves);
    const b = trace(repaired, moves);
    expect(a.bugCondition).toBe(false);
    expect(a.outcomes.at(-1)!.blockedReason).toBe("collapsed_bridge");
    expect(b.outcomes.at(-1)!.blockedReason).toBeUndefined();
    expect(b.outcomes.at(-1)!.pos).toEqual({ x: 5, y: 1 });
  });
});

/* ------------------------------------------------------------------------------------------------
 * Task 7 — Regression (Property 3): Room 2 repair gate, Checks 1, 2 and 3.
 *
 * Evidence labels used in test names:
 *   [Z3]     = real Z3 WASM result via @branchwitness/core (scoped to BMC K=10, not a global proof)
 *   [ENGINE] = exhaustive concrete CryptEngine BFS to depth 10 (replay evidence, NOT a Z3 UNSAT)
 *
 * Finding from task 6, kept explicit here: the preset's requiredMilestones only contain
 * `altar_relic_required` (hasRelic). `leverOn` is NOT a gate milestone, so the stored gate receipt
 * has no "Exit without lever" result. The gate, core and presets are not modified. The lever check
 * below builds the IR through the adapter, appends a leverOn milestone to an in-memory spec copy,
 * and runs the unmodified core gate on it. That is a separate scoped Z3 query, not the stored receipt.
 *
 * **Validates: Requirements 2.1, 2.2, 2.3, 3.1, 3.3, 3.4**
 * ---------------------------------------------------------------------------------------------- */
import { afterAll } from "vitest";
import {
  checkBmcDeadlocksAndMus,
  disposeZ3,
  verifyRepairGate,
} from "@branchwitness/core";
import { CryptLockAdapter } from "../src/adapter/cryptlock-adapter.js";

const repoRoot = join(here, "../../..");
const readReceipt = (name: string) =>
  JSON.parse(readFileSync(join(repoRoot, "benchmarks/gate-receipts", name), "utf8"));

const withLeverMilestone = (room: DungeonRoomSpec): DungeonRoomSpec => ({
  ...room,
  requiredMilestones: [
    ...room.requiredMilestones,
    { id: "lever_required", label: "South Crypt Lever must be on before Exit", varName: "leverOn" },
  ],
});

/** Exhaustive BFS (depth <= maxDepth) over concrete engine states; returns every state that reached Exit. */
function exitStatesWithin(room: DungeonRoomSpec, maxDepth: number): CryptEngineState[] {
  const start = createInitialEngineState(room);
  const seen = new Set([stateKey(start)]);
  let frontier = [start];
  const exits: CryptEngineState[] = [];
  for (let depth = 0; depth < maxDepth; depth++) {
    const nextFrontier: CryptEngineState[] = [];
    for (const s of frontier) {
      for (const d of DIRS) {
        const [dx, dy] = DELTA[d];
        const r = applyCardinalStep(room, s, dx, dy);
        if (!r.moved) continue;
        if (r.next.reachedExit) exits.push(r.next);
        const k = stateKey(r.next);
        if (!seen.has(k)) {
          seen.add(k);
          nextFrontier.push(r.next);
        }
      }
    }
    frontier = nextFrontier;
  }
  return exits;
}

describe("PBT Correctness Property 3: Room 2 repair gate regression (Checks 1, 2, 3)", () => {
  const trap = loadPreset(TRAP_FILE);
  const repaired = loadPreset(REPAIRED_FILE);

  afterAll(async () => {
    await disposeZ3(); // killThreads on Z3 WASM pthreads so the runner exits cleanly
  });

  it("[Z3] Check 1 repaired: PROVEN_SAFE_SCOPED, deadlockKind NONE, goal reachable (BMC K=10)", async () => {
    const res = await checkBmcDeadlocksAndMus(CryptLockAdapter.compileToIR(repaired));
    expect(res.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(res.deadlockKind).toBe("NONE");
    expect(res.goalReachable).toBe(true);
    expect(res.horizon).toBe(10);
  });

  it("[Z3] Check 1 trap: CONFIRMED_DEADLOCK with the 3-clause deletion-minimal MUS (BMC K=10)", async () => {
    const res = await checkBmcDeadlocksAndMus(CryptLockAdapter.compileToIR(trap));
    expect(res.verdict).toBe("CONFIRMED_DEADLOCK");
    expect(res.deadlockKind).toBe("REACHABLE_SOFT_LOCK");
    expect([...res.mus!.clauseIds].sort()).toEqual(
      ["crumbling_bridge_collapsed_0", "exit_gate_requires_lever_9_1", "lever_in_west_courtyard"].sort()
    );
    expect(res.mus!.isDeletionMinimal).toBe(true);
  });

  it("[Z3] live gate on repaired: passes with UNSAT / SAT / UNSAT and matches the stored receipt", async () => {
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: CryptLockAdapter.compileToIR(repaired) });
    expect(gate.passed).toBe(true);
    expect(gate.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(gate.checks.map((c) => c.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
    const stored = readReceipt("room2-bridge-repaired-gate.json");
    expect(stored.passed).toBe(true);
    expect(stored.verdict).toBe(gate.verdict);
    expect(stored.checks.map((c: { actual: string }) => c.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
  });

  it("[Z3 + ENGINE REPLAY] Check 2: witness trace is non-empty, reaches Exit, replays with hasRelic and leverOn", async () => {
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: CryptLockAdapter.compileToIR(repaired) });
    const witness = gate.checks[1].witnessTrace!;
    expect(witness.length).toBeGreaterThan(0);
    const ir = CryptLockAdapter.compileToIR(repaired);
    // Last witness step moves the zone variable to the goal zone (Exit zone) with both flags set.
    const last = witness[witness.length - 1];
    expect(last.stateAfter.hasRelic).toBe(true);
    expect(last.stateAfter.leverOn).toBe(true);
    expect(ir.goalExpr).toBeDefined();
    const replay = CryptLockAdapter.replay(repaired, CryptLockAdapter.extractInputSteps(witness, ir));
    expect(replay.valid).toBe(true);
    expect(replay.finalState.hasRelic).toBe(true);
    expect(replay.finalState.leverOn).toBe(true);
    // Take the last tile step out of the gate to Exit: the macro-step ends at the gate tile (9,1).
    const final = applyCardinalStep(repaired, replay.finalState, 1, 0);
    const exitState = replay.finalState.reachedExit ? replay.finalState : final.next;
    expect(exitState.reachedExit).toBe(true);
    expect(exitState.hasRelic && exitState.leverOn).toBe(true);
  });

  it("[ENGINE] Check 2 property: every move sequence the engine accepts into Exit on repaired carries hasRelic and leverOn", () => {
    fc.assert(
      fc.property(moveSeq(10), (moves) => {
        let state = createInitialEngineState(repaired);
        for (const m of moves) {
          const [dx, dy] = DELTA[m];
          state = applyCardinalStep(repaired, state, dx, dy).next;
          if (state.reachedExit && !(state.hasRelic && state.leverOn)) return false;
        }
        return true;
      }),
      { numRuns: 1000 }
    );
  });

  it("[ENGINE] Check 2: Exit is reachable on repaired (non-vacuous), and a lever-off bridge crossing still reaches Exit", () => {
    expect(exitStatesWithin(repaired, 20).length).toBeGreaterThan(0);
    // Bug-condition route: cross with lever off, walk back to the lever, return east to Exit.
    const bug: Dir[] = [...Array<Dir>(3).fill("E"), ...Array<Dir>(5).fill("W"), ...Array<Dir>(10).fill("E")];
    const b = trace(repaired, bug);
    expect(b.bugCondition).toBe(true);
    expect(b.state.reachedExit).toBe(true);
    expect(b.state.leverOn && b.state.hasRelic).toBe(true);
  });

  it("[Z3] Check 3 (relic): gate reports Exit-without-relic UNSAT; milestone is altar_relic_required only", async () => {
    expect(repaired.requiredMilestones.map((m) => m.varName)).toEqual(["hasRelic"]);
    const gate = await verifyRepairGate({ mode: "bmc", patchedIR: CryptLockAdapter.compileToIR(repaired) });
    expect(gate.checks[2].actual).toBe("UNSAT");
    expect(gate.checks[2].passed).toBe(true);
    expect(gate.checks[2].detail).toContain("1 required progression milestone");
  });

  it("[Z3, separate query, NOT in stored receipt] Check 3 (lever): Exit-without-lever UNSAT via an in-memory leverOn milestone", async () => {
    const gate = await verifyRepairGate({
      mode: "bmc",
      patchedIR: CryptLockAdapter.compileToIR(withLeverMilestone(repaired)),
    });
    expect(gate.checks[2].detail).toContain("2 required progression milestone");
    expect(gate.checks[2].actual).toBe("UNSAT");
    expect(gate.passed).toBe(true);
  });

  it("[ENGINE REPLAY, not Z3] Check 3 (lever + relic): exhaustive BFS to depth 10 finds no Exit without both flags on repaired", () => {
    const exits = exitStatesWithin(repaired, 10);
    expect(exits.filter((s) => !s.leverOn)).toEqual([]);
    expect(exits.filter((s) => !s.hasRelic)).toEqual([]);
  });

  it("Anti-cheat: dropping lever from exitGateRequires is NOT rejected by the stored-milestone gate; it IS caught by the lever Z3 query", async () => {
    const cheat: DungeonRoomSpec = {
      ...repaired,
      exitGateRequires: { ...repaired.exitGateRequires, lever: false },
    };
    // Actual gate behavior (reported, not forced): leverOn is not a milestone, so the stock gate
    // has no clause that can reject this candidate.
    const stock = await verifyRepairGate({ mode: "bmc", patchedIR: CryptLockAdapter.compileToIR(cheat) });
    expect(stock.passed).toBe(true);
    expect(stock.checks[2].actual).toBe("UNSAT");
    // With the lever as an in-memory milestone, Z3 finds Exit reachable without the lever.
    const strict = await verifyRepairGate({
      mode: "bmc",
      patchedIR: CryptLockAdapter.compileToIR(withLeverMilestone(cheat)),
    });
    expect(strict.passed).toBe(false);
    expect(strict.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
    expect(strict.checks[2].actual).toBe("SAT");
    expect(strict.checks[2].violatedMilestoneId).toBe("lever_required");
    // Engine-replay corroboration: the cheat room lets the player exit with the lever off.
    expect(exitStatesWithin(cheat, 10).some((s) => !s.leverOn)).toBe(true);
  });

  it("Anti-cheat: stored room1-naive-cheat gate result remains rejected (CONFIRMED_SPEC_VIOLATION, Check 3 SAT)", async () => {
    const stored = readReceipt("room1-naive-cheat-gate.json");
    expect(stored.passed).toBe(false);
    expect(stored.verdict).toBe("CONFIRMED_SPEC_VIOLATION");
    expect(stored.checks[2].actual).toBe("SAT");
    const live = await verifyRepairGate({
      mode: "bmc",
      patchedIR: CryptLockAdapter.compileToIR(loadPreset("room1-naive-cheat.json")),
    });
    expect(live.passed).toBe(false);
    expect(live.verdict).toBe(stored.verdict);
  });

  it("Preset diff: exactly tile index 17 differs, crumbling_bridge -> floor; other fields unchanged", () => {
    const diffs = trap.tiles.flatMap((t, i) => (t !== repaired.tiles[i] ? [i] : []));
    expect(diffs).toEqual([17]);
    expect(trap.tiles[17]).toBe("crumbling_bridge");
    expect(repaired.tiles[17]).toBe("floor");
    expect(repaired.tiles.length).toBe(trap.tiles.length);
    expect(repaired.exitGateRequires).toEqual(trap.exitGateRequires);
    expect(repaired.requiredMilestones).toEqual(trap.requiredMilestones);
    expect([repaired.width, repaired.height, repaired.horizon]).toEqual([trap.width, trap.height, trap.horizon]);
  });

  it("[Z3] Room 1 presets keep their verdicts (softlock/patched vs. recorded verdicts, kiro-repaired/naive-cheat vs. stored receipts)", async () => {
    const check = (f: string) => checkBmcDeadlocksAndMus(CryptLockAdapter.compileToIR(loadPreset(f)));
    expect((await check("room1-softlock.json")).verdict).toBe("CONFIRMED_DEADLOCK");
    expect((await check("room1-patched.json")).verdict).toBe("PROVEN_SAFE_SCOPED");
    for (const [preset, receipt] of [
      ["room1-kiro-repaired.json", "room1-kiro-repaired-gate.json"],
      ["room1-naive-cheat.json", "room1-naive-cheat-gate.json"],
    ]) {
      const stored = readReceipt(receipt);
      const live = await verifyRepairGate({
        mode: "bmc",
        patchedIR: CryptLockAdapter.compileToIR(loadPreset(preset)),
      });
      expect(live.verdict).toBe(stored.verdict);
      expect(live.passed).toBe(stored.passed);
      expect(live.checks.map((c) => c.actual)).toEqual(stored.checks.map((c: { actual: string }) => c.actual));
    }
  });
});
