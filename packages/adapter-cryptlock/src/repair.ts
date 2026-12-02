/**
 * CryptLock MUS-guided repair proposals.
 *
 * Turns each clause of a deletion-minimal MUS (a structural blocker in the compiled room)
 * into concrete tile / rule edits. Proposals are NOT trusted: @branchwitness/core runs every
 * one through the 3-Check Repair Gate and replays its Check 2 witness in the real CryptEngine.
 *
 * Cost ladder (lower = more surgical):
 *   1  carve a return arch through one interior wall (keeps every puzzle element)
 *   2  replace a one-way gate / crumbling bridge with solid floor
 *   3  relocate an item into the trapped zone, or drop one Exit Gate requirement
 *   4  delete a gate outright (the naive "door-deleting" edit, usually caught by Check 3)
 */
import type { RepairDefect, RepairProposal } from "@branchwitness/core/browser";
import { compileDungeonWithMeta } from "./cryptlock-adapter.js";
import { coordKey, findTile, tileAt } from "./crypt-engine.js";
import type { DungeonRoomSpec, GridCoord, TileKind } from "./types.js";

const DIRS: Array<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const ITEM_LABEL: Partial<Record<TileKind, string>> = {
  iron_key: "Iron Key",
  brass_key: "Brass Key",
  relic: "Altar Relic",
  lever: "Courtyard Lever",
};

const REQUIREMENT_LABEL = {
  lever: "Courtyard Lever",
  ironKey: "Iron Key",
  relic: "Altar Relic",
  brassKey: "Brass Key",
} as const;

function withTiles(room: DungeonRoomSpec, edits: Array<{ at: GridCoord; kind: TileKind }>, suffix: string): DungeonRoomSpec {
  const tiles = [...room.tiles];
  for (const e of edits) tiles[e.at.y * room.width + e.at.x] = e.kind;
  return { ...room, id: `${room.id}-${suffix}`, tiles };
}

function isInterior(room: DungeonRoomSpec, c: GridCoord): boolean {
  return c.x > 0 && c.y > 0 && c.x < room.width - 1 && c.y < room.height - 1;
}

/** Interior wall tiles touching a tile of zone `a` and a tile of zone `b`, nearest to `near` first. */
function archSites(
  room: DungeonRoomSpec,
  nodeToZone: Map<string, number>,
  a: number,
  b: number,
  near: GridCoord
): GridCoord[] {
  const sites: GridCoord[] = [];
  for (let y = 1; y < room.height - 1; y++) {
    for (let x = 1; x < room.width - 1; x++) {
      if (tileAt(room, x, y) !== "wall") continue;
      let touchesA = false;
      let touchesB = false;
      for (const [dx, dy] of DIRS) {
        const z = nodeToZone.get(coordKey(x + dx, y + dy));
        // Exit tile is its own zone; an arch must never open straight onto the Exit.
        if (tileAt(room, x + dx, y + dy) === "exit") continue;
        if (z === a) touchesA = true;
        if (z === b) touchesB = true;
      }
      if (touchesA && touchesB) sites.push({ x, y });
    }
  }
  const dist = (c: GridCoord) => Math.abs(c.x - near.x) + Math.abs(c.y - near.y);
  return sites.sort((p, q) => dist(p) - dist(q) || p.y - q.y || p.x - q.x);
}

/** First plain floor tile of a zone (row-major), used as the drop site for a relocated item. */
function floorInZone(room: DungeonRoomSpec, zoneTiles: string[] | undefined): GridCoord | null {
  if (!zoneTiles) return null;
  const coords = zoneTiles
    .map((k) => {
      const [x, y] = k.split(",").map(Number);
      return { x, y };
    })
    .filter((c) => tileAt(room, c.x, c.y) === "floor")
    .sort((p, q) => p.y - q.y || p.x - q.x);
  return coords[0] ?? null;
}

export function proposeCryptLockRepairs(room: DungeonRoomSpec, defect: RepairDefect): RepairProposal<DungeonRoomSpec>[] {
  if (defect.mode !== "bmc") return [];
  const { meta } = compileDungeonWithMeta(room);
  const zoneOf = (c: GridCoord) => meta.nodeToZone.get(coordKey(c.x, c.y));
  const out: RepairProposal<DungeonRoomSpec>[] = [];
  const seenIds = new Set<string>();
  const push = (p: RepairProposal<DungeonRoomSpec>) => {
    if (seenIds.has(p.id)) return;
    seenIds.add(p.id);
    out.push(p);
  };

  const trappedZone =
    typeof defect.deadlock.trapState?.zone === "number"
      ? (defect.deadlock.trapState.zone as number)
      : zoneOf(findTile(room, "start") ?? { x: 1, y: 1 });

  const addArches = (clauseId: string, a: number, b: number, near: GridCoord, what: string, kind: "return" | "side") => {
    const site = archSites(room, meta.nodeToZone, a, b, near)[0];
    if (!site) return;
    push({
      id: `arch_${site.x}_${site.y}`,
      label:
        kind === "return"
          ? `Carve a return arch at (${site.x},${site.y}) linking Zone ${b} back to Zone ${a} (keeps the ${what})`
          : `Carve a side passage at (${site.x},${site.y}) between Zone ${a} and Zone ${b} (keeps the ${what})`,
      relaxedClauseIds: [clauseId],
      cost: 1,
      strategy: "surgical",
      artifact: withTiles(room, [{ at: site, kind: "floor" }], `arch-${site.x}-${site.y}`),
    });
  };

  for (const clauseId of defect.mus.clauseIds) {
    let m: RegExpMatchArray | null;

    if ((m = clauseId.match(/^bone_gate_blocks_(west|north)_(\d+)_(\d+)$/))) {
      const gate = { x: Number(m[2]), y: Number(m[3]) };
      const before = m[1] === "west" ? { x: gate.x - 1, y: gate.y } : { x: gate.x, y: gate.y - 1 };
      const after = m[1] === "west" ? { x: gate.x + 1, y: gate.y } : { x: gate.x, y: gate.y + 1 };
      const za = zoneOf(before);
      const zb = zoneOf(after);
      if (za !== undefined && zb !== undefined) addArches(clauseId, za, zb, gate, "One-Way Bone Gate", "return");
      push({
        id: `open_gate_${gate.x}_${gate.y}`,
        label: `Replace the One-Way Bone Gate at (${gate.x},${gate.y}) with open floor`,
        relaxedClauseIds: [clauseId],
        cost: 2,
        strategy: "structural",
        artifact: withTiles(room, [{ at: gate, kind: "floor" }], `open-gate-${gate.x}-${gate.y}`),
      });
      continue;
    }

    if ((m = clauseId.match(/^crumbling_bridge_collapsed_(\d+)$/))) {
      const bridge = meta.bridgeCoords[Number(m[1])];
      if (!bridge) continue;
      const adj = [...new Set(DIRS.map(([dx, dy]) => zoneOf({ x: bridge.x + dx, y: bridge.y + dy })).filter((z) => z !== undefined))];
      if (adj.length >= 2) addArches(clauseId, adj[0] as number, adj[1] as number, bridge, "Crumbling Bridge", "return");
      push({
        id: `reinforce_bridge_${bridge.x}_${bridge.y}`,
        label: `Reinforce the Crumbling Bridge at (${bridge.x},${bridge.y}) into solid stone floor`,
        relaxedClauseIds: [clauseId],
        cost: 2,
        strategy: "structural",
        artifact: withTiles(room, [{ at: bridge, kind: "floor" }], `reinforce-${bridge.x}-${bridge.y}`),
      });
      continue;
    }

    if ((m = clauseId.match(/^exit_gate_requires_(lever|iron_key|relic)_(\d+)_(\d+)$/))) {
      const key = m[1] === "iron_key" ? "ironKey" : (m[1] as "lever" | "relic");
      const gate = { x: Number(m[2]), y: Number(m[3]) };
      push({
        id: `drop_requirement_${key}`,
        label: `Drop the Exit Gate's ${REQUIREMENT_LABEL[key]} requirement`,
        relaxedClauseIds: [clauseId],
        cost: 3,
        strategy: "rule-change",
        artifact: {
          ...room,
          id: `${room.id}-no-${key}`,
          exitGateRequires: { ...room.exitGateRequires, [key]: false },
        },
      });
      push({
        id: `delete_exit_gate_${gate.x}_${gate.y}`,
        label: `Delete the Exit Gate at (${gate.x},${gate.y}) (naive door-deleting edit)`,
        relaxedClauseIds: [clauseId],
        cost: 4,
        strategy: "naive",
        artifact: withTiles(room, [{ at: gate, kind: "floor" }], `delete-gate-${gate.x}-${gate.y}`),
      });
      continue;
    }

    if ((m = clauseId.match(/^brass_door_requires_key_(\d+)_(\d+)$/))) {
      const door = { x: Number(m[1]), y: Number(m[2]) };
      const adj = [...new Set(DIRS.map(([dx, dy]) => zoneOf({ x: door.x + dx, y: door.y + dy })).filter((z) => z !== undefined))];
      if (adj.length >= 2) addArches(clauseId, adj[0] as number, adj[1] as number, door, "Brass Door", "side");
      push({
        id: `delete_brass_door_${door.x}_${door.y}`,
        label: `Remove the Brass Door at (${door.x},${door.y})`,
        relaxedClauseIds: [clauseId],
        cost: 3,
        strategy: "rule-change",
        artifact: withTiles(room, [{ at: door, kind: "floor" }], `no-door-${door.x}-${door.y}`),
      });
      continue;
    }

    const itemKind: TileKind | null =
      clauseId === "iron_key_in_zone"
        ? "iron_key"
        : clauseId === "brass_key_in_zone"
          ? "brass_key"
          : clauseId === "altar_relic_in_zone"
            ? "relic"
            : clauseId === "lever_in_west_courtyard"
              ? "lever"
              : null;
    if (itemKind) {
      const from = findTile(room, itemKind);
      const to = trappedZone !== undefined ? floorInZone(room, meta.zones.get(trappedZone)) : null;
      if (!from || !to || !isInterior(room, to)) continue;
      const name = ITEM_LABEL[itemKind] ?? itemKind;
      push({
        id: `move_${itemKind}_${to.x}_${to.y}`,
        label: `Move the ${name} from (${from.x},${from.y}) to (${to.x},${to.y}) in Zone ${trappedZone}`,
        relaxedClauseIds: [clauseId],
        cost: 3,
        strategy: "relocation",
        artifact: withTiles(
          room,
          [
            { at: from, kind: "floor" },
            { at: to, kind: itemKind },
          ],
          `move-${itemKind}`
        ),
      });
    }
  }
  return out;
}
