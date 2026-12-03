/**
 * CryptLock DomainAdapter — Compiles a 2D Dungeon Tilemap into a Quotient-Zone
 * Macro-Transition StateWorkflowIR for @branchwitness/core Z3 verification.
 *
 * Uses @branchwitness/core's generic `computeQuotientPartition` to collapse
 * contiguous open chambers into compact Macro-Zones Z_0 .. Z_m so Z3 proves
 * reachability, soft-locks, 3-Rune MUS cores, and anti-cheat gates in <40 ms.
 */

import {
  computeQuotientPartition,
  E,
  type DomainAdapter,
  type Expr,
  type IRMilestone,
  type IRTransition,
  type IRVar,
  type RepairDefect,
  type RepairProposal,
  type ScalarValue,
  type StateWorkflowIR,
  type WitnessTraceStep,
} from "@branchwitness/core/browser";
import {
  applyCardinalStep,
  coordKey,
  findAllTiles,
  findTile,
  replayMacroActions,
  tileAt,
} from "./crypt-engine.js";
import { proposeCryptLockRepairs } from "./repair.js";
import type {
  ConcreteReplayTrace,
  CryptEngineState,
  DungeonRoomSpec,
  GridCoord,
  TileKind,
} from "./types.js";

export interface CryptMacroStep {
  action: string;
  targetCoord: GridCoord;
  exitCoord?: GridCoord;
}

export interface CompiledDungeonMeta {
  nodeToZone: Map<string, number>;
  zones: Map<number, string[]>;
  zoneCentroids: Map<number, GridCoord>;
  bridgeCoords: GridCoord[];
  actionTargets: Map<string, { targetCoord: GridCoord; exitCoord?: GridCoord }>;
}

const PASSIVE_CHAMBER_TILES: Set<TileKind> = new Set([
  "floor",
  "start",
  "iron_key",
  "brass_key",
  "relic",
  "lever",
]);

function isChamberTile(kind: TileKind): boolean {
  return PASSIVE_CHAMBER_TILES.has(kind);
}

/** Whether removing `c` disconnects the chamber tiles adjacent to it (4-connectivity over chamber tiles). */
function isCutVertex(room: DungeonRoomSpec, c: GridCoord): boolean {
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const nbs = dirs
    .map(([dx, dy]) => ({ x: c.x + dx, y: c.y + dy }))
    .filter((n) => isChamberTile(tileAt(room, n.x, n.y)));
  if (nbs.length < 2) return false;
  const blocked = coordKey(c.x, c.y);
  const seen = new Set([coordKey(nbs[0].x, nbs[0].y)]);
  const queue = [nbs[0]];
  while (queue.length) {
    const p = queue.shift()!;
    for (const [dx, dy] of dirs) {
      const n = { x: p.x + dx, y: p.y + dy };
      const k = coordKey(n.x, n.y);
      if (k === blocked || seen.has(k) || !isChamberTile(tileAt(room, n.x, n.y))) continue;
      seen.add(k);
      queue.push(n);
    }
  }
  return nbs.some((n) => !seen.has(coordKey(n.x, n.y)));
}

/**
 * Compiles a 2D DungeonRoomSpec to a quotient-compressed BMC StateWorkflowIR
 * plus coordinate metadata for concrete replay & visual MUS rendering.
 */
export function compileDungeonWithMeta(room: DungeonRoomSpec): {
  ir: StateWorkflowIR;
  meta: CompiledDungeonMeta;
} {
  // 1. Collect all chamber tiles (and exit tile as its own zone so Goal == inExitZone!)
  const chamberKeys: string[] = [];
  const coordByKey = new Map<string, GridCoord>();

  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const t = tileAt(room, x, y);
      const k = coordKey(x, y);
      coordByKey.set(k, { x, y });
      if (isChamberTile(t) || t === "exit") {
        chamberKeys.push(k);
      }
    }
  }

  // The engine toggles the lever on EVERY step onto its tile. If the lever tile is the only link
  // between two parts of its chamber (a cut vertex), walking through it flips the lever, so it must
  // not be treated as passive floor: it becomes its own zone and entering it toggles leverOn.
  const leverTile = findTile(room, "lever");
  const leverIsCutVertex = leverTile !== null && isCutVertex(room, leverTile);
  const leverKey = leverTile ? coordKey(leverTile.x, leverTile.y) : null;

  // Partition open chamber tiles via @branchwitness/core's domain-agnostic Quotient Partitioner!
  // Exit tile stays in its own distinct zone so Goal predicate is simply `zone == exitZone`.
  const partition = computeQuotientPartition(chamberKeys, (k) => {
    const c = coordByKey.get(k)!;
    const t = tileAt(room, c.x, c.y);
    if (t === "exit") return [];
    if (leverIsCutVertex && k === leverKey) return [];
    const neighbors: string[] = [];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nx = c.x + dx;
      const ny = c.y + dy;
      const nt = tileAt(room, nx, ny);
      if (isChamberTile(nt) && !(leverIsCutVertex && coordKey(nx, ny) === leverKey)) {
        neighbors.push(coordKey(nx, ny));
      }
    }
    return neighbors;
  });

  const zoneCentroids = new Map<number, GridCoord>();
  for (const [zId, keys] of partition.zones.entries()) {
    const first = coordByKey.get(keys[0])!;
    zoneCentroids.set(zId, first);
  }

  const startCoord = findTile(room, "start") ?? { x: 1, y: 1 };
  const exitCoord = findTile(room, "exit");
  const startZone = partition.nodeToZone.get(coordKey(startCoord.x, startCoord.y)) ?? 0;
  const exitZone = exitCoord ? partition.nodeToZone.get(coordKey(exitCoord.x, exitCoord.y)) : undefined;

  const ironKeyCoord = findTile(room, "iron_key");
  const brassKeyCoord = findTile(room, "brass_key");
  const relicCoord = findTile(room, "relic");
  const leverCoord = findTile(room, "lever");
  const bridgeCoords = findAllTiles(room, "crumbling_bridge");

  const hasIronKeyTile = ironKeyCoord !== null;
  const hasBrassKeyTile = brassKeyCoord !== null;
  const hasRelicTile = relicCoord !== null;
  const hasLeverTile = leverCoord !== null;

  // 2. Declare compact finite state variables
  const vars: IRVar[] = [
    {
      name: "zone",
      type: "int",
      min: 0,
      max: Math.max(0, partition.zoneCount - 1),
      initial: startZone,
      role: "state",
    },
  ];
  const initialState: Record<string, ScalarValue> = { zone: startZone };

  if (hasIronKeyTile || room.exitGateRequires.ironKey) {
    vars.push({ name: "hasIronKey", type: "bool", initial: false, role: "state" });
    initialState.hasIronKey = false;
  }
  if (hasBrassKeyTile || room.exitGateRequires.brassKey || findTile(room, "brass_door")) {
    vars.push({ name: "hasBrassKey", type: "bool", initial: false, role: "state" });
    initialState.hasBrassKey = false;
  }
  if (hasRelicTile || room.exitGateRequires.relic || room.requiredMilestones.some((m) => m.varName === "hasRelic")) {
    vars.push({ name: "hasRelic", type: "bool", initial: false, role: "state" });
    initialState.hasRelic = false;
  }
  if (hasLeverTile || room.exitGateRequires.lever || room.requiredMilestones.some((m) => m.varName === "leverOn")) {
    vars.push({ name: "leverOn", type: "bool", initial: false, role: "state" });
    initialState.leverOn = false;
  }

  bridgeCoords.forEach((bc, idx) => {
    const bVar = `bridge_${idx}_intact`;
    vars.push({ name: bVar, type: "bool", initial: true, role: "state" });
    initialState[bVar] = true;
  });

  const transitions: IRTransition[] = [];
  const structuralBlockers: NonNullable<StateWorkflowIR["structuralBlockers"]> = [];
  const actionTargets = new Map<string, { targetCoord: GridCoord; exitCoord?: GridCoord }>();

  // 3. Direct adjacency between open chamber zones and the Exit tile
  if (exitCoord && exitZone !== undefined) {
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nx = exitCoord.x + dx;
      const ny = exitCoord.y + dy;
      const nz = partition.nodeToZone.get(coordKey(nx, ny));
      if (nz !== undefined && nz !== exitZone) {
        const action = `step_exit_Z${nz}`;
        transitions.push({
          id: `tr_exit_from_Z${nz}`,
          clauseId: `direct_exit_Z${nz}`,
          label: `Step directly into Sanctum Exit from Zone ${nz}`,
          action,
          sourceRef: coordKey(exitCoord.x, exitCoord.y),
          guard: E.eq(E.var("zone"), E.int(nz)),
          updates: { zone: E.int(exitZone) },
        });
        actionTargets.set(action, { targetCoord: exitCoord });
      }
    }
  }

  // 4. Intra-zone item pickups & lever activation
  if (ironKeyCoord) {
    const kz = partition.nodeToZone.get(coordKey(ironKeyCoord.x, ironKeyCoord.y));
    if (kz !== undefined) {
      const action = "pickup_iron_key";
      transitions.push({
        id: "tr_pickup_iron_key",
        clauseId: "iron_key_location",
        label: `Iron Key lies in Zone ${kz}`,
        action,
        sourceRef: coordKey(ironKeyCoord.x, ironKeyCoord.y),
        guard: E.and(E.eq(E.var("zone"), E.int(kz)), E.eq(E.var("hasIronKey"), E.bool(false))),
        updates: { hasIronKey: E.bool(true) },
      });
      actionTargets.set(action, { targetCoord: ironKeyCoord });
      structuralBlockers.push({
        id: "iron_key_in_zone",
        label: `Iron Key is only reachable inside Zone ${kz} (${ironKeyCoord.x},${ironKeyCoord.y})`,
        sourceRef: coordKey(ironKeyCoord.x, ironKeyCoord.y),
        relaxedTransition: {
          id: "tr_relax_iron_key_anywhere",
          clauseId: "iron_key_in_zone",
          label: "Relax Iron Key location constraint",
          action: "relax_pickup_iron_key",
          guard: E.eq(E.var("hasIronKey"), E.bool(false)),
          updates: { hasIronKey: E.bool(true) },
        },
      });
    }
  }

  if (brassKeyCoord) {
    const kz = partition.nodeToZone.get(coordKey(brassKeyCoord.x, brassKeyCoord.y));
    if (kz !== undefined) {
      const action = "pickup_brass_key";
      transitions.push({
        id: "tr_pickup_brass_key",
        clauseId: "brass_key_location",
        label: `Brass Key lies in Zone ${kz}`,
        action,
        sourceRef: coordKey(brassKeyCoord.x, brassKeyCoord.y),
        guard: E.and(E.eq(E.var("zone"), E.int(kz)), E.eq(E.var("hasBrassKey"), E.bool(false))),
        updates: { hasBrassKey: E.bool(true) },
      });
      actionTargets.set(action, { targetCoord: brassKeyCoord });
      structuralBlockers.push({
        id: "brass_key_in_zone",
        label: `Brass Key is only reachable inside Zone ${kz}`,
        sourceRef: coordKey(brassKeyCoord.x, brassKeyCoord.y),
        relaxedTransition: {
          id: "tr_relax_brass_key_anywhere",
          clauseId: "brass_key_in_zone",
          label: "Relax Brass Key location constraint",
          action: "relax_pickup_brass_key",
          guard: E.eq(E.var("hasBrassKey"), E.bool(false)),
          updates: { hasBrassKey: E.bool(true) },
        },
      });
    }
  }

  if (relicCoord) {
    const rz = partition.nodeToZone.get(coordKey(relicCoord.x, relicCoord.y));
    if (rz !== undefined) {
      const action = "claim_altar_relic";
      transitions.push({
        id: "tr_claim_relic",
        clauseId: "altar_relic_location",
        label: `Altar Relic lies in Zone ${rz}`,
        action,
        sourceRef: coordKey(relicCoord.x, relicCoord.y),
        guard: E.and(E.eq(E.var("zone"), E.int(rz)), E.eq(E.var("hasRelic"), E.bool(false))),
        updates: { hasRelic: E.bool(true) },
      });
      actionTargets.set(action, { targetCoord: relicCoord });
      structuralBlockers.push({
        id: "altar_relic_in_zone",
        label: `Altar Relic is only reachable inside Zone ${rz} (${relicCoord.x},${relicCoord.y})`,
        sourceRef: coordKey(relicCoord.x, relicCoord.y),
        relaxedTransition: {
          id: "tr_relax_relic_anywhere",
          clauseId: "altar_relic_in_zone",
          label: "Relax Altar Relic location constraint",
          action: "relax_claim_relic",
          guard: E.eq(E.var("hasRelic"), E.bool(false)),
          updates: { hasRelic: E.bool(true) },
        },
      });
    }
  }

  if (leverCoord) {
    const lz = partition.nodeToZone.get(coordKey(leverCoord.x, leverCoord.y));
    if (lz !== undefined && !leverIsCutVertex) {
      // Stepping onto the lever tile toggles it, in either direction, any number of times.
      transitions.push({
        id: "tr_activate_lever",
        clauseId: "lever_in_zone",
        label: `Courtyard Lever is in Zone ${lz} (step on it to switch it on)`,
        action: "activate_courtyard_lever",
        sourceRef: coordKey(leverCoord.x, leverCoord.y),
        guard: E.and(E.eq(E.var("zone"), E.int(lz)), E.eq(E.var("leverOn"), E.bool(false))),
        updates: { leverOn: E.bool(true) },
      });
      transitions.push({
        id: "tr_deactivate_lever",
        clauseId: "lever_in_zone",
        label: `Courtyard Lever is in Zone ${lz} (stepping on it again switches it off)`,
        action: "deactivate_courtyard_lever",
        sourceRef: coordKey(leverCoord.x, leverCoord.y),
        guard: E.and(E.eq(E.var("zone"), E.int(lz)), E.eq(E.var("leverOn"), E.bool(true))),
        updates: { leverOn: E.bool(false) },
      });
      actionTargets.set("activate_courtyard_lever", { targetCoord: leverCoord });
      actionTargets.set("deactivate_courtyard_lever", { targetCoord: leverCoord });
    } else if (lz !== undefined) {
      // Cut-vertex lever: its tile is a zone of its own. Entering it toggles; leaving does not.
      const adjacent = new Map<number, GridCoord>();
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const n = { x: leverCoord.x + dx, y: leverCoord.y + dy };
        const nz = partition.nodeToZone.get(coordKey(n.x, n.y));
        if (nz !== undefined && nz !== lz && !adjacent.has(nz)) adjacent.set(nz, n);
      }
      for (const [nz, n] of adjacent) {
        transitions.push({
          id: `tr_enter_lever_from_Z${nz}`,
          clauseId: "lever_in_zone",
          label: `Step onto the Courtyard Lever from Zone ${nz} (toggles it)`,
          action: `enter_lever_from_Z${nz}`,
          sourceRef: coordKey(leverCoord.x, leverCoord.y),
          guard: E.eq(E.var("zone"), E.int(nz)),
          updates: { zone: E.int(lz), leverOn: E.not(E.eq(E.var("leverOn"), E.bool(true))) },
        });
        actionTargets.set(`enter_lever_from_Z${nz}`, { targetCoord: leverCoord });
        transitions.push({
          id: `tr_leave_lever_to_Z${nz}`,
          clauseId: "lever_in_zone",
          label: `Step off the Courtyard Lever into Zone ${nz}`,
          action: `leave_lever_to_Z${nz}`,
          sourceRef: coordKey(n.x, n.y),
          guard: E.eq(E.var("zone"), E.int(lz)),
          updates: { zone: E.int(nz) },
        });
        actionTargets.set(`leave_lever_to_Z${nz}`, { targetCoord: n });
      }
    }
    if (lz !== undefined) {
      structuralBlockers.push({
        id: "lever_in_west_courtyard",
        label: `Courtyard Lever is only reachable in Zone ${lz} (${leverCoord.x},${leverCoord.y})`,
        sourceRef: coordKey(leverCoord.x, leverCoord.y),
        relaxedTransition: {
          id: "tr_relax_lever_anywhere",
          clauseId: "lever_in_west_courtyard",
          label: "Relax Courtyard Lever location constraint",
          action: "relax_activate_lever",
          guard: E.eq(E.var("leverOn"), E.bool(false)),
          updates: { leverOn: E.bool(true) },
        },
      });
    }
  }

  // 5. Guarded Interactive Edges connecting Quotient Zones (Doors, One-Way Bone Gates, Crumbling Bridges)
  const bridgeIndexByCoord = new Map(bridgeCoords.map((c, i) => [coordKey(c.x, c.y), i]));

  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const t = tileAt(room, x, y);
      const ck = coordKey(x, y);

      if (t === "bone_gate_east") {
        const westZ = partition.nodeToZone.get(coordKey(x - 1, y));
        const eastZ = partition.nodeToZone.get(coordKey(x + 1, y));
        if (westZ !== undefined && eastZ !== undefined) {
          const action = `cross_bone_gate_east_${x}_${y}`;
          transitions.push({
            id: `tr_bone_east_${x}_${y}`,
            clauseId: `bone_gate_east_${x}_${y}`,
            label: `One-Way Bone Gate (${x},${y}) passes East only (Zone ${westZ} -> Zone ${eastZ})`,
            action,
            sourceRef: ck,
            guard: E.eq(E.var("zone"), E.int(westZ)),
            updates: { zone: E.int(eastZ) },
          });
          actionTargets.set(action, {
            targetCoord: { x, y },
            exitCoord: { x: x + 1, y },
          });
          // Blocker for MUS: One-Way Bone Gate blocks West return!
          structuralBlockers.push({
            id: `bone_gate_blocks_west_${x}_${y}`,
            label: `One-Way Bone Gate at (${x},${y}) blocks West return (Zone ${eastZ} -> Zone ${westZ})`,
            sourceRef: ck,
            relaxedTransition: {
              id: `tr_relax_bone_west_${x}_${y}`,
              clauseId: `bone_gate_blocks_west_${x}_${y}`,
              label: "Allow West return through Bone Gate",
              action: `relax_bone_west_${x}_${y}`,
              guard: E.eq(E.var("zone"), E.int(eastZ)),
              updates: { zone: E.int(westZ) },
            },
          });
        }
      } else if (t === "bone_gate_south") {
        const northZ = partition.nodeToZone.get(coordKey(x, y - 1));
        const southZ = partition.nodeToZone.get(coordKey(x, y + 1));
        if (northZ !== undefined && southZ !== undefined) {
          const action = `cross_bone_gate_south_${x}_${y}`;
          transitions.push({
            id: `tr_bone_south_${x}_${y}`,
            clauseId: `bone_gate_south_${x}_${y}`,
            label: `One-Way Bone Gate (${x},${y}) passes South only (Zone ${northZ} -> Zone ${southZ})`,
            action,
            sourceRef: ck,
            guard: E.eq(E.var("zone"), E.int(northZ)),
            updates: { zone: E.int(southZ) },
          });
          actionTargets.set(action, {
            targetCoord: { x, y },
            exitCoord: { x, y: y + 1 },
          });
          structuralBlockers.push({
            id: `bone_gate_blocks_north_${x}_${y}`,
            label: `One-Way Bone Gate at (${x},${y}) blocks North return (Zone ${southZ} -> Zone ${northZ})`,
            sourceRef: ck,
            relaxedTransition: {
              id: `tr_relax_bone_north_${x}_${y}`,
              clauseId: `bone_gate_blocks_north_${x}_${y}`,
              label: "Allow North return through Bone Gate",
              action: `relax_bone_north_${x}_${y}`,
              guard: E.eq(E.var("zone"), E.int(southZ)),
              updates: { zone: E.int(northZ) },
            },
          });
        }
      } else if (t === "crumbling_bridge") {
        const bIdx = bridgeIndexByCoord.get(ck)!;
        const bVar = `bridge_${bIdx}_intact`;
        // Connect all adjacent zone pairs across this bridge (bidirectional, collapses bridge to false!)
        const adjZones: Array<{ z: number; coord: GridCoord }> = [];
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nz = partition.nodeToZone.get(coordKey(x + dx, y + dy));
          if (nz !== undefined) adjZones.push({ z: nz, coord: { x: x + dx, y: y + dy } });
        }
        for (const a of adjZones) {
          for (const b of adjZones) {
            if (a.z === b.z) continue;
            const action = `cross_bridge_${bIdx}_Z${a.z}_to_Z${b.z}`;
            transitions.push({
              id: `tr_bridge_${bIdx}_${a.z}_${b.z}`,
              clauseId: `crumbling_bridge_${bIdx}`,
              label: `Cross Crumbling Bridge (${x},${y}) from Zone ${a.z} -> Zone ${b.z} (collapses after 1 use)`,
              action,
              sourceRef: ck,
              guard: E.and(E.eq(E.var("zone"), E.int(a.z)), E.eq(E.var(bVar), E.bool(true))),
              updates: { zone: E.int(b.z), [bVar]: E.bool(false) },
            });
            actionTargets.set(action, { targetCoord: { x, y }, exitCoord: b.coord });
          }
        }
        // Blocker for MUS: bridge collapses after 1 crossing
        if (adjZones.length >= 2) {
          const [a, b] = adjZones;
          structuralBlockers.push({
            id: `crumbling_bridge_collapsed_${bIdx}`,
            label: `Crumbling Bridge at (${x},${y}) collapsed into chasm after crossing`,
            sourceRef: ck,
            relaxedTransition: {
              id: `tr_relax_bridge_${bIdx}`,
              clauseId: `crumbling_bridge_collapsed_${bIdx}`,
              label: "Keep Crumbling Bridge intact for return crossing",
              action: `relax_bridge_${bIdx}`,
              guard: E.or(E.eq(E.var("zone"), E.int(a.z)), E.eq(E.var("zone"), E.int(b.z))),
              updates: {
                zone: E.ite(E.eq(E.var("zone"), E.int(a.z)), E.int(b.z), E.int(a.z)),
              },
            },
          });
        }
      } else if (t === "exit_gate" || t === "brass_door") {
        const adjZones: Array<{ z: number; coord: GridCoord }> = [];
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nz = partition.nodeToZone.get(coordKey(x + dx, y + dy));
          if (nz !== undefined) adjZones.push({ z: nz, coord: { x: x + dx, y: y + dy } });
        }

        const guardParts: Expr[] = [];
        if (t === "brass_door") {
          guardParts.push(E.eq(E.var("hasBrassKey"), E.bool(true)));
        } else {
          if (room.exitGateRequires.ironKey) guardParts.push(E.eq(E.var("hasIronKey"), E.bool(true)));
          if (room.exitGateRequires.brassKey) guardParts.push(E.eq(E.var("hasBrassKey"), E.bool(true)));
          if (room.exitGateRequires.lever) guardParts.push(E.eq(E.var("leverOn"), E.bool(true)));
          if (room.exitGateRequires.relic) guardParts.push(E.eq(E.var("hasRelic"), E.bool(true)));
        }

        const gateGuard = guardParts.length === 0 ? E.bool(true) : guardParts.length === 1 ? guardParts[0] : E.and(...guardParts);

        for (const a of adjZones) {
          for (const b of adjZones) {
            if (a.z === b.z) continue;
            const action = `unlock_${t}_${x}_${y}_Z${a.z}_to_Z${b.z}`;
            transitions.push({
              id: `tr_${t}_${x}_${y}_${a.z}_${b.z}`,
              clauseId: `${t}_guard_${x}_${y}`,
              label: `${t === "exit_gate" ? "Exit Gate" : "Brass Door"} (${x},${y}) connects Zone ${a.z} <-> Zone ${b.z}`,
              action,
              sourceRef: ck,
              guard: E.and(E.eq(E.var("zone"), E.int(a.z)), gateGuard),
              updates: { zone: E.int(b.z) },
            });
            actionTargets.set(action, { targetCoord: { x, y }, exitCoord: b.coord });
          }
        }

        // Add granular structural blockers for each individual gate condition (so MUS is exact!)
        if (adjZones.length >= 2) {
          const addGateRelaxer = (id: string, label: string, droppedCond: keyof typeof room.exitGateRequires | "brass_door") => {
            const remParts: Expr[] = [];
            if (t === "exit_gate") {
              if (room.exitGateRequires.ironKey && droppedCond !== "ironKey") remParts.push(E.eq(E.var("hasIronKey"), E.bool(true)));
              if (room.exitGateRequires.brassKey && droppedCond !== "brassKey") remParts.push(E.eq(E.var("hasBrassKey"), E.bool(true)));
              if (room.exitGateRequires.lever && droppedCond !== "lever") remParts.push(E.eq(E.var("leverOn"), E.bool(true)));
              if (room.exitGateRequires.relic && droppedCond !== "relic") remParts.push(E.eq(E.var("hasRelic"), E.bool(true)));
            }
            const remGuard = remParts.length === 0 ? E.bool(true) : remParts.length === 1 ? remParts[0] : E.and(...remParts);
            const [a, b] = adjZones;
            structuralBlockers.push({
              id,
              label,
              sourceRef: ck,
              relaxedTransition: {
                id: `tr_relax_${id}`,
                clauseId: id,
                label: `Relax ${label}`,
                action: `relax_${id}`,
                guard: E.and(
                  E.or(E.eq(E.var("zone"), E.int(a.z)), E.eq(E.var("zone"), E.int(b.z))),
                  remGuard
                ),
                updates: {
                  zone: E.ite(E.eq(E.var("zone"), E.int(a.z)), E.int(b.z), E.int(a.z)),
                },
              },
            });
          };

          if (t === "brass_door") {
            addGateRelaxer(`brass_door_requires_key_${x}_${y}`, `Brass Door at (${x},${y}) requires Brass Key`, "brass_door");
          } else {
            if (room.exitGateRequires.lever) {
              addGateRelaxer(`exit_gate_requires_lever_${x}_${y}`, `Exit Gate at (${x},${y}) requires Courtyard Lever active`, "lever");
            }
            if (room.exitGateRequires.ironKey) {
              addGateRelaxer(`exit_gate_requires_iron_key_${x}_${y}`, `Exit Gate at (${x},${y}) requires Iron Key`, "ironKey");
            }
            if (room.exitGateRequires.relic) {
              addGateRelaxer(`exit_gate_requires_relic_${x}_${y}`, `Exit Gate at (${x},${y}) requires Altar Relic`, "relic");
            }
          }
        }
      }
    }
  }

  // Landing effects: a gate, bridge or door whose exit tile is the lever or an item applies the same
  // tile effect the engine applies when the player steps onto it (lever toggles, items are picked up).
  const landingEffects = (c: GridCoord | undefined): Record<string, Expr> => {
    if (!c) return {};
    const k = tileAt(room, c.x, c.y);
    if (k === "lever" && !leverIsCutVertex) return { leverOn: E.not(E.eq(E.var("leverOn"), E.bool(true))) };
    if (k === "iron_key") return { hasIronKey: E.bool(true) };
    if (k === "brass_key") return { hasBrassKey: E.bool(true) };
    if (k === "relic") return { hasRelic: E.bool(true) };
    return {};
  };
  for (const tr of transitions) {
    const target = actionTargets.get(tr.action);
    if (!target?.exitCoord) continue;
    const effects = landingEffects(target.exitCoord);
    for (const [v, e] of Object.entries(effects)) {
      if (!(v in tr.updates)) tr.updates[v] = e;
    }
  }

  const requiredMilestones: IRMilestone[] = room.requiredMilestones.map((m) => ({
    id: m.id,
    clauseId: `milestone_${m.id}`,
    label: m.label,
    expr: E.eq(E.var(m.varName), E.bool(true)),
    timing: "at_goal",
  }));

  const ir: StateWorkflowIR = {
    id: room.id,
    mode: "bmc",
    horizon: room.horizon ?? 10,
    vars,
    clauses: [],
    initialState,
    transitions,
    structuralBlockers,
    outcomes: [{ id: "exit", varName: "zone", label: "Sanctum Exit" }],
    goalExpr: exitZone !== undefined ? E.eq(E.var("zone"), E.int(exitZone)) : E.bool(false),
    requiredMilestones,
  };

  return {
    ir,
    meta: {
      nodeToZone: partition.nodeToZone,
      zones: partition.zones,
      zoneCentroids,
      bridgeCoords,
      actionTargets,
    },
  };
}

/**
 * Official CryptLock DomainAdapter implementing @branchwitness/core's DomainAdapter contract.
 */
export const CryptLockAdapter: DomainAdapter<
  DungeonRoomSpec,
  CryptMacroStep,
  ConcreteReplayTrace,
  string
> = {
  id: "crypt-lock",
  name: "CryptLock 2D Dungeon Adapter",

  compileToIR(room: DungeonRoomSpec): StateWorkflowIR {
    return compileDungeonWithMeta(room).ir;
  },

  extractInputSteps(
    witness: Record<string, ScalarValue> | WitnessTraceStep[],
    _ir: StateWorkflowIR
  ): CryptMacroStep[] {
    if (!Array.isArray(witness)) return [];
    return witness.map((step) => {
      const coords = step.sourceRef?.split(",").map(Number);
      const targetCoord =
        coords && coords.length === 2 && !Number.isNaN(coords[0])
          ? { x: coords[0], y: coords[1] }
          : { x: 0, y: 0 };
      return {
        action: step.action,
        targetCoord,
      };
    });
  },

  replay(room: DungeonRoomSpec, steps: CryptMacroStep[]): ConcreteReplayTrace {
    return replayCryptLockSteps(room, steps);
  },

  exportArtifact(room: DungeonRoomSpec): string {
    return JSON.stringify(room, null, 2);
  },

  proposeRepairs(room: DungeonRoomSpec, defect: RepairDefect): RepairProposal<DungeonRoomSpec>[] {
    return proposeCryptLockRepairs(room, defect);
  },

  /**
   * A replay qualifies when the real CryptEngine walked every tile of the witness, ended on
   * (or one legal step from) the Exit, and holds every protected milestone flag.
   */
  isQualifyingReplay(room: DungeonRoomSpec, trace: ConcreteReplayTrace): boolean {
    return qualifyingExitState(room, trace) !== null;
  },
};

/** Synchronous CryptEngine replay of macro steps (resolves each action to its compiled target tiles). */
export function replayCryptLockSteps(room: DungeonRoomSpec, steps: CryptMacroStep[]): ConcreteReplayTrace {
  const { meta } = compileDungeonWithMeta(room);
  const enriched = steps.map((s) => {
    const lookup = meta.actionTargets.get(s.action);
    return {
      action: s.action,
      targetCoord: lookup?.targetCoord ?? s.targetCoord,
      exitCoord: lookup?.exitCoord ?? s.exitCoord,
    };
  });
  return replayMacroActions(room, enriched);
}

/** Final engine state on the Exit for a valid replay (taking one last cardinal step if needed). */
export function qualifyingExitState(room: DungeonRoomSpec, trace: ConcreteReplayTrace): CryptEngineState | null {
  if (!trace.valid) return null;
  let final = trace.finalState;
  if (!final.reachedExit) {
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const step = applyCardinalStep(room, final, dx, dy);
      if (step.moved && step.next.reachedExit) {
        final = step.next;
        break;
      }
    }
  }
  if (!final.reachedExit) return null;
  return room.requiredMilestones.every((m) => final[m.varName] === true) ? final : null;
}
