/**
 * CryptEngine — Deterministic 2D Dungeon Interpreter & <0.2 ms A* Path Expander.
 *
 * Used both for interactive WASD/Arrow gameplay AND for concretely replaying
 * Z3-synthesized macro-witnesses so the Ghost Playtester walks tile-by-tile at 60 fps.
 */

import type {
  ConcreteMoveStep,
  ConcreteReplayTrace,
  CryptEngineState,
  DungeonRoomSpec,
  GridCoord,
  TileKind,
} from "./types.js";

export function tileAt(room: DungeonRoomSpec, x: number, y: number): TileKind {
  if (x < 0 || y < 0 || x >= room.width || y >= room.height) return "wall";
  return room.tiles[y * room.width + x];
}

export function findTile(room: DungeonRoomSpec, kind: TileKind): GridCoord | null {
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      if (tileAt(room, x, y) === kind) return { x, y };
    }
  }
  return null;
}

export function findAllTiles(room: DungeonRoomSpec, kind: TileKind): GridCoord[] {
  const out: GridCoord[] = [];
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      if (tileAt(room, x, y) === kind) out.push({ x, y });
    }
  }
  return out;
}

export function coordKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function createInitialEngineState(room: DungeonRoomSpec): CryptEngineState {
  const start = findTile(room, "start") ?? { x: 1, y: 1 };
  return {
    pos: { ...start },
    hasIronKey: false,
    hasBrassKey: false,
    hasRelic: false,
    leverOn: false,
    collapsedBridges: [],
    reachedExit: false,
    moveCount: 0,
  };
}

export function canUnlockExitGate(room: DungeonRoomSpec, state: CryptEngineState): boolean {
  const req = room.exitGateRequires;
  if (req.ironKey && !state.hasIronKey) return false;
  if (req.brassKey && !state.hasBrassKey) return false;
  if (req.lever && !state.leverOn) return false;
  if (req.relic && !state.hasRelic) return false;
  return true;
}

/**
 * Checks whether a single cardinal step from (fx, fy) to (tx, ty) is legal.
 */
export function canStepCardinal(
  room: DungeonRoomSpec,
  state: CryptEngineState,
  from: GridCoord,
  to: GridCoord
): { ok: boolean; reason?: string } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return { ok: false, reason: "non_adjacent" };

  const fromTile = tileAt(room, from.x, from.y);
  const toTile = tileAt(room, to.x, to.y);

  if (toTile === "wall") return { ok: false, reason: "wall" };

  // Collapsed crumbling bridge acts as an impassable chasm
  if (toTile === "crumbling_bridge" && state.collapsedBridges.includes(coordKey(to.x, to.y))) {
    return { ok: false, reason: "collapsed_bridge" };
  }

  // One-Way Bone Gate (East): can only be entered moving East (dx === +1) and exited East (dx === +1)
  if (toTile === "bone_gate_east" && dx !== 1) {
    return { ok: false, reason: "bone_gate_blocks_west" };
  }
  if (fromTile === "bone_gate_east" && dx !== 1) {
    return { ok: false, reason: "bone_gate_blocks_west" };
  }

  // One-Way Bone Gate (South): can only be crossed moving South (dy === +1)
  if (toTile === "bone_gate_south" && dy !== 1) {
    return { ok: false, reason: "bone_gate_blocks_north" };
  }
  if (fromTile === "bone_gate_south" && dy !== 1) {
    return { ok: false, reason: "bone_gate_blocks_north" };
  }

  if (toTile === "exit_gate" && !canUnlockExitGate(room, state)) {
    return { ok: false, reason: "exit_gate_locked" };
  }
  if (toTile === "brass_door" && !state.hasBrassKey) {
    return { ok: false, reason: "brass_door_locked" };
  }

  return { ok: true };
}

/**
 * Applies a single cardinal step (dx, dy) in the concrete CryptEngine.
 */
export function applyCardinalStep(
  room: DungeonRoomSpec,
  state: CryptEngineState,
  dx: number,
  dy: number
): { next: CryptEngineState; moved: boolean; event?: string; blockedReason?: string } {
  const from = state.pos;
  const to = { x: from.x + dx, y: from.y + dy };
  const check = canStepCardinal(room, state, from, to);
  if (!check.ok) {
    return { next: state, moved: false, blockedReason: check.reason };
  }

  const fromTile = tileAt(room, from.x, from.y);
  const toTile = tileAt(room, to.x, to.y);

  const collapsedBridges = [...state.collapsedBridges];
  let event: string | undefined;

  // Crumbling bridge collapses behind the player as they step off it!
  if (fromTile === "crumbling_bridge") {
    const k = coordKey(from.x, from.y);
    if (!collapsedBridges.includes(k)) {
      collapsedBridges.push(k);
      event = "Crumbling Bridge collapsed!";
    }
  }

  let hasIronKey = state.hasIronKey;
  let hasBrassKey = state.hasBrassKey;
  let hasRelic = state.hasRelic;
  let leverOn = state.leverOn;

  if (toTile === "iron_key" && !hasIronKey) {
    hasIronKey = true;
    event = "Picked up Iron Key";
  } else if (toTile === "brass_key" && !hasBrassKey) {
    hasBrassKey = true;
    event = "Picked up Brass Key";
  } else if (toTile === "relic" && !hasRelic) {
    hasRelic = true;
    event = "Claimed Altar Relic";
  } else if (toTile === "lever") {
    leverOn = !leverOn;
    event = leverOn ? "Activated Courtyard Lever" : "Deactivated Courtyard Lever";
  } else if (toTile === "bone_gate_east") {
    event = "Crossed One-Way Bone Gate (East)";
  } else if (toTile === "bone_gate_south") {
    event = "Crossed One-Way Bone Gate (South)";
  } else if (toTile === "exit_gate") {
    event = "Unlocked Exit Gate";
  } else if (toTile === "exit") {
    event = "Reached Sanctum Exit!";
  }

  const next: CryptEngineState = {
    pos: to,
    hasIronKey,
    hasBrassKey,
    hasRelic,
    leverOn,
    collapsedBridges,
    reachedExit: toTile === "exit",
    moveCount: state.moveCount + 1,
  };

  return { next, moved: true, event };
}

interface BfsFloorOptions {
  allowTargetTile: boolean;
  allowKeyTransit: boolean;
  allowOneWayTransit: boolean;
  allowRelicTransit: boolean;
}

function bfsFloorPath(
  room: DungeonRoomSpec,
  state: CryptEngineState,
  from: GridCoord,
  to: GridCoord,
  opts: BfsFloorOptions
): GridCoord[] | null {
  if (from.x === to.x && from.y === to.y) return [from];
  const queue: Array<{ pos: GridCoord; path: GridCoord[] }> = [{ pos: from, path: [from] }];
  const visited = new Set<string>([coordKey(from.x, from.y)]);
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  while (queue.length > 0) {
    const { pos, path } = queue.shift()!;
    for (const [dx, dy] of dirs) {
      const nx = pos.x + dx;
      const ny = pos.y + dy;
      const k = coordKey(nx, ny);
      if (visited.has(k)) continue;
      const isGoal = nx === to.x && ny === to.y;
      const t = tileAt(room, nx, ny);
      if (t === "wall") continue;

      // Prefer non-mutating open tiles; fall back progressively when an item or
      // one-way gate lies directly on the only connecting corridor. Lever is never
      // passively transited because stepping on it toggles leverOn.
      const walkablePassive =
        t === "floor" ||
        t === "start" ||
        (t === "iron_key" && (state.hasIronKey || opts.allowKeyTransit)) ||
        (t === "brass_key" && (state.hasBrassKey || opts.allowKeyTransit)) ||
        (t === "relic" && (state.hasRelic || opts.allowRelicTransit)) ||
        ((t === "bone_gate_east" || t === "bone_gate_south") && opts.allowOneWayTransit) ||
        (t === "exit_gate" && canUnlockExitGate(room, state)) ||
        (t === "brass_door" && state.hasBrassKey);

      if (!isGoal && !walkablePassive) continue;
      if (isGoal && !opts.allowTargetTile && !walkablePassive) continue;

      const stepCheck = canStepCardinal(room, state, pos, { x: nx, y: ny });
      if (!stepCheck.ok) continue;

      const nextPath = [...path, { x: nx, y: ny }];
      if (isGoal) return nextPath;
      visited.add(k);
      queue.push({ pos: { x: nx, y: ny }, path: nextPath });
    }
  }
  return null;
}

/**
 * Fast BFS/A* tile pathfinder inside open floor tiles (for expanding macro-steps to exact tiles).
 * First attempts a strictly non-mutating corridor, then progressively relaxes transit across
 * key tiles, directional bone gates, and (only when explicitly authorized by the trace)
 * relic tiles sitting inside a single-tile choke point.
 */
export function findFloorPath(
  room: DungeonRoomSpec,
  state: CryptEngineState,
  from: GridCoord,
  to: GridCoord,
  allowTargetTile = true,
  transitPolicy?: { allowRelicTransit?: boolean; allowOneWayTransit?: boolean }
): GridCoord[] | null {
  const allowOneWay = transitPolicy?.allowOneWayTransit ?? true;
  const allowRelic = transitPolicy?.allowRelicTransit ?? false;
  return (
    bfsFloorPath(room, state, from, to, {
      allowTargetTile,
      allowKeyTransit: false,
      allowOneWayTransit: false,
      allowRelicTransit: false,
    }) ??
    bfsFloorPath(room, state, from, to, {
      allowTargetTile,
      allowKeyTransit: true,
      allowOneWayTransit: false,
      allowRelicTransit: false,
    }) ??
    (allowOneWay
      ? bfsFloorPath(room, state, from, to, {
          allowTargetTile,
          allowKeyTransit: true,
          allowOneWayTransit: true,
          allowRelicTransit: false,
        })
      : null) ??
    (allowRelic
      ? bfsFloorPath(room, state, from, to, {
          allowTargetTile,
          allowKeyTransit: true,
          allowOneWayTransit: allowOneWay,
          allowRelicTransit: true,
        })
      : null)
  );
}

/**
 * Concretely replays a sequence of macro-actions (synthesized by Z3) on the real CryptEngine,
 * expanding each macro-step into exact tile-by-tile movement for the 60 fps Ghost Playtester.
 */
export function replayMacroActions(
  room: DungeonRoomSpec,
  macroTargets: Array<{ action: string; targetCoord: GridCoord; exitCoord?: GridCoord }>
): ConcreteReplayTrace {
  const t0 = performance.now();
  let state = createInitialEngineState(room);
  const steps: ConcreteMoveStep[] = [];
  const allTilePositions: GridCoord[] = [{ ...state.pos }];
  let valid = true;

  // Only allow transiting an uncollected Altar Relic tile if the trace itself plans to claim it.
  // Anti-cheat bypass counterexamples never include claim_altar_relic, so relic avoidance remains strict.
  const plansRelic = macroTargets.some((m) => m.action === "claim_altar_relic");

  for (let i = 0; i < macroTargets.length; i++) {
    const mt = macroTargets[i];
    const startPos = { ...state.pos };

    // If a monotonic pickup was already collected along an earlier corridor, record it cleanly
    // without an artificial detour back to an already-empty tile.
    if (
      (mt.action === "claim_altar_relic" && state.hasRelic) ||
      (mt.action === "pickup_iron_key" && state.hasIronKey) ||
      (mt.action === "pickup_brass_key" && state.hasBrassKey)
    ) {
      steps.push({
        stepIndex: i,
        action: mt.action,
        from: startPos,
        to: startPos,
        pathTiles: [startPos],
        event: `${mt.action} (collected in transit)`,
      });
      continue;
    }

    // Lever toggles while already standing on the lever: step off onto a neighbouring floor tile
    // and back on (the engine toggles on every step onto the lever tile, never on leaving it).
    const isToggle = mt.action === "activate_courtyard_lever" || mt.action === "deactivate_courtyard_lever";
    if (isToggle && state.pos.x === mt.targetCoord.x && state.pos.y === mt.targetCoord.y) {
      const here = { ...state.pos };
      let toggled = false;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const n = tileAt(room, here.x + dx, here.y + dy);
        if (n !== "floor" && n !== "start") continue;
        const off = applyCardinalStep(room, state, dx, dy);
        if (!off.moved) continue;
        const on = applyCardinalStep(room, off.next, -dx, -dy);
        if (!on.moved) continue;
        state = on.next;
        allTilePositions.push({ ...off.next.pos }, { ...state.pos });
        steps.push({
          stepIndex: i,
          action: mt.action,
          from: here,
          to: { ...state.pos },
          pathTiles: [here, { ...off.next.pos }, { ...state.pos }],
          event: on.event,
        });
        toggled = true;
        break;
      }
      if (!toggled) {
        valid = false;
        break;
      }
      continue;
    }

    const path = findFloorPath(room, state, state.pos, mt.targetCoord, true, {
      allowRelicTransit: plansRelic,
      allowOneWayTransit: true,
    });
    if (!path) {
      valid = false;
      break;
    }

    const fullPath = [...path];
    if (mt.exitCoord && (mt.exitCoord.x !== mt.targetCoord.x || mt.exitCoord.y !== mt.targetCoord.y)) {
      fullPath.push(mt.exitCoord);
    }

    let lastEvent: string | undefined;
    for (let p = 1; p < fullPath.length; p++) {
      const prev = fullPath[p - 1];
      const next = fullPath[p];
      const res = applyCardinalStep(room, state, next.x - prev.x, next.y - prev.y);
      if (!res.moved) {
        valid = false;
        break;
      }
      state = res.next;
      if (res.event) lastEvent = res.event;
      allTilePositions.push({ ...state.pos });
    }

    steps.push({
      stepIndex: i,
      action: mt.action,
      from: startPos,
      to: { ...state.pos },
      pathTiles: fullPath,
      event: lastEvent,
    });

    if (!valid) break;
  }

  return {
    valid,
    steps,
    finalState: state,
    allTilePositions,
    elapsedMs: +(performance.now() - t0).toFixed(2),
  };
}
