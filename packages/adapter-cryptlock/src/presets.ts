import type { DungeonRoomSpec, TileKind } from "./types.js";

export const CHAR_MAP: Record<string, TileKind> = {
  ".": "floor",
  "#": "wall",
  S: "start",
  E: "exit",
  K: "iron_key",
  k: "brass_key",
  R: "relic",
  L: "lever",
  D: "exit_gate",
  B: "brass_door",
  ">": "bone_gate_east",
  v: "bone_gate_south",
  "~": "crumbling_bridge",
};

export function parseAsciiRoom(rows: string[]): { width: number; height: number; tiles: TileKind[] } {
  const height = rows.length;
  const width = rows[0].length;
  const tiles: TileKind[] = [];
  for (const row of rows) {
    for (const ch of row) {
      const kind = CHAR_MAP[ch];
      if (!kind) throw new Error(`Unknown tile char "${ch}" in ASCII room`);
      tiles.push(kind);
    }
  }
  return { width, height, tiles };
}

/**
 * Room 1 — The Vibe-Coded Soft-Lock (Hero Demo!)
 *
 * Layout (9x7):
 *   #########
 *   #L..#..R#
 *   #...#...#
 *   #.S.>...#   <-- One-Way Bone Gate '>' passes East only!
 *   #...#K.D#   <-- Exit Gate 'D' leads East to Exit (or South to Exit!)
 *   #...#..E#
 *   #########
 * Wait: let's put Exit Gate 'D' cleanly between East Alcove and Sanctum Exit at row 4/5:
 *   #########
 *   #L..#R..#
 *   #...#...#
 *   #.S.>..K#
 *   #...###D#
 *   #.....#E#
 *   #########
 * Check tile connectivity:
 *   - West Courtyard (Zone 0): (1,1)=L, (2,1)=., (3,1)=., (1,2)..(3,2)=., (1,3)=., (2,3)=S, (3,3)=., (1,4)..(3,4)=., (1,5)..(5,5)=.
 *   - Wait: (5,5) is adjacent to wall at (6,5) and (6,4)=#, so Zone 0 is isolated from Zone 1!
 *   - One-Way Bone Gate '>' at (4,3): West neighbor (3,3) is Zone 0, East neighbor (5,3) is Zone 1!
 *   - East Alcove (Zone 1): (5,1)=R, (6,1)=., (7,1)=., (5,2)..(7,2)=., (5,3)=., (6,3)=., (7,3)=K!
 *   - Exit Gate 'D' at (7,4): North neighbor (7,3) is Zone 1, South neighbor (7,5) is Exit 'E' (Zone 2)!
 *   - If player walks S(2,3) -> (3,3) -> >(4,3) -> (5,3) WITHOUT flipping L(1,1) first:
 *     TRAPPED IN EAST ALCOVE FOREVER! (3-Rune MUS: Bone Gate blocks West + Exit Gate requires Lever + Lever is in West Courtyard!)
 */
export const ROOM_1_SOFTLOCK: DungeonRoomSpec = {
  id: "cryptlock-room1-softlock",
  name: "Room 1 — The Vibe-Coded Soft-Lock",
  subtitle: "CONFIRMED_DEADLOCK (Reachable Trap + 3-Rune MUS)",
  description:
    "An AI-generated crypt chamber that looks solvable—until the player crosses the One-Way Bone Gate into the East Alcove before pulling the Courtyard Lever, trapping them forever.",
  ...parseAsciiRoom([
    "#########",
    "#L..#R..#",
    "#...#...#",
    "#.S.>..K#",
    "#...###D#",
    "#...#..E#",
    "#########",
  ]),
  exitGateRequires: {
    ironKey: true,
    lever: true,
    relic: true,
  },
  requiredMilestones: [
    {
      id: "altar_relic_required",
      label: "Altar Relic must be collected before reaching Exit",
      varName: "hasRelic",
    },
  ],
  horizon: 6,
};

/**
 * Control Mutation — The Naive "Door-Deleting AI Cheat"!
 * Deletes Exit Gate 'D' (turns (7,4) into open floor '.') AND removes Exit Gate requirements
 * (or puts open floor at (7,4)), so the player can sprint straight through East Alcove to Exit
 * WITHOUT ever claiming the Altar Relic!
 *   Check 1 (Zero Soft-Locks): PASS (UNSAT)
 *   Check 2 (Exit Reachable):  PASS (SAT)
 *   Check 3 (Altar Relic mandatory): FAIL (SAT — Ghost Playtester sprints past Altar Relic to Exit!)
 */
export const ROOM_1_NAIVE_CHEAT: DungeonRoomSpec = {
  ...ROOM_1_SOFTLOCK,
  id: "cryptlock-room1-naive-cheat",
  name: "Room 1 — Naive AI Cheat (Deleted Exit Gate)",
  subtitle: "REJECTED ON CHECK 3 (Anti-Cheat Gate Caught Bypass!)",
  description:
    "Unconstrained AI deleted the locked Exit Gate to eliminate the soft-lock—accidentally letting the player sprint straight to Exit while bypassing the Altar Relic.",
  ...parseAsciiRoom([
    "#########",
    "#L..#R..#",
    "#...#...#",
    "#.S.>..K#",
    "#...###.#",
    "#...#..E#",
    "#########",
  ]),
};

/**
 * Verified Kiro Surgical Repair (`flow-patcher`) for Room 1!
 * Adds a stone return corridor at (4,1) linking East Alcove back to West Courtyard while keeping
 * the One-Way Bone Gate, Courtyard Lever, Iron Key, Altar Relic, and locked Exit Gate intact!
 *   Check 1 (Zero Soft-Locks): PASS (UNSAT)
 *   Check 2 (Exit Reachable):  PASS (SAT + concrete replay)
 *   Check 3 (Altar Relic mandatory): PASS (UNSAT — every winning trajectory collects Altar Relic!)
 */
export const ROOM_1_KIRO_PATCHED: DungeonRoomSpec = {
  ...ROOM_1_SOFTLOCK,
  id: "cryptlock-room1-patched",
  name: "Room 1 — Verified Kiro Repair (Return Grate Added)",
  subtitle: "PROVEN_SAFE_SCOPED (All 3 Z3 Checks Pass: UNSAT / SAT / UNSAT)",
  description:
    "Kiro's flow-patcher carved a northern return arch connecting East Alcove back to West Courtyard while keeping Exit Gate, Courtyard Lever, Iron Key, and Altar Relic 100% enforced.",
  ...parseAsciiRoom([
    "#########",
    "#L...R..#",
    "#...#...#",
    "#.S.>..K#",
    "#...###D#",
    "#...#..E#",
    "#########",
  ]),
};

/**
 * Room 2 — The Impossible Key Cycle (Pure Unreachable Goal UNSAT + Minimal MUS)
 * Iron Key is locked BEHIND the Exit Gate / Brass Door cycle, plus 12 decoy floor tiles & decoy lever.
 */
export const ROOM_2_IMPOSSIBLE_CYCLE: DungeonRoomSpec = {
  id: "cryptlock-room2-key-cycle",
  name: "Room 2 — The Impossible Key Cycle",
  subtitle: "CONFIRMED_DEADLOCK (Unreachable Goal UNSAT + Minimal MUS)",
  description:
    "The Brass Key sits behind its own Brass Door—creating a pure reachability contradiction alongside a sprawling decoy corridor that Z3's deletion-minimal MUS ignores.",
  ...parseAsciiRoom([
    "#########",
    "#S..#k.E#",
    "#...B...#",
    "#...#####",
    "#L..~...#",
    "#.......#",
    "#########",
  ]),
  exitGateRequires: {
    ironKey: false,
    brassKey: true,
    lever: false,
    relic: false,
  },
  requiredMilestones: [],
  horizon: 8,
};

/**
 * Room 3 — The Verified Sanctum (PROVEN_SAFE_SCOPED + Live Judge Sandbox!)
 * Multi-chamber puzzle room with Brass Key, Brass Door, Courtyard Lever, Iron Key, Altar Relic,
 * and Exit Gate — 100% solvable and 0% soft-lockable across all reachable states.
 * Judges can click any tile (e.g. drop a One-Way Bone Gate or Crumbling Bridge on the bridgeway)
 * to watch Z3 re-prove or catch their new trap in <40 ms!
 */
export const ROOM_3_VERIFIED_SANCTUM: DungeonRoomSpec = {
  id: "cryptlock-room3-verified-sanctum",
  name: "Room 3 — The Verified Sanctum",
  subtitle: "PROVEN_SAFE_SCOPED (0 Reachable Soft-Locks — Try Breaking Z3!)",
  description:
    "A rich multi-key, lever-and-relic puzzle sanctum certified 0% soft-lockable across all reachable state paths. Click any tile with the editor palette to try introducing a trap!",
  ...parseAsciiRoom([
    "#########",
    "#S.k#R..#",
    "#...B...#",
    "#L..#..K#",
    "#...###D#",
    "#...#..E#",
    "#########",
  ]),
  exitGateRequires: {
    ironKey: true,
    lever: true,
    relic: true,
  },
  requiredMilestones: [
    {
      id: "sanctum_relic_required",
      label: "Altar Relic must be collected before reaching Exit",
      varName: "hasRelic",
    },
  ],
  horizon: 8,
};

/**
 * Room 4 — The Crumbling Bridge Trap (Stateful Tile-Mutation Soft-Lock!)
 * Matches `src/presets/room2-bridge-trap.json`: crossing the crumbling bridge before
 * pulling the lever collapses the bridge into an impassable chasm, stranding the player
 * on the east side with the lever permanently unreachable and the Exit Gate locked.
 */
export const ROOM_4_CRUMBLING_BRIDGE: DungeonRoomSpec = {
  id: "cryptlock-room2-bridge-trap",
  name: "Room 4 — The Crumbling Bridge Trap",
  subtitle: "CONFIRMED_DEADLOCK (Stateful Bridge Collapse + 3-Rune MUS)",
  description:
    "Crossing the one-use Crumbling Bridge before pulling the Lever collapses it into an impassable chasm—trapping the player on the east side while the Exit Gate stays locked.",
  ...parseAsciiRoom([
    "############",
    "#L.S.~.R.DE#",
    "############",
  ]),
  exitGateRequires: {
    ironKey: false,
    lever: true,
    relic: true,
  },
  requiredMilestones: [
    {
      id: "altar_relic_required",
      label: "Altar Relic must be collected before reaching Exit",
      varName: "hasRelic",
    },
  ],
  horizon: 8,
};

export const CRYPTLOCK_PRESETS: DungeonRoomSpec[] = [
  ROOM_1_SOFTLOCK,
  ROOM_2_IMPOSSIBLE_CYCLE,
  ROOM_3_VERIFIED_SANCTUM,
  ROOM_4_CRUMBLING_BRIDGE,
];
