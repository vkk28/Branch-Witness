/**
 * CryptLock Domain Types (Strictly isolated to apps/crypt-lock; never imported by branchwitness-core).
 */

export type TileKind =
  | "floor"
  | "wall"
  | "start"
  | "exit"
  | "iron_key"
  | "brass_key"
  | "relic"
  | "lever"
  | "exit_gate"
  | "brass_door"
  | "bone_gate_east"
  | "bone_gate_south"
  | "crumbling_bridge";

export interface GridCoord {
  x: number;
  y: number;
}

export interface DungeonRoomSpec {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  width: number;
  height: number;
  /** Row-major grid of TileKind strings, length = width * height. */
  tiles: TileKind[];
  /** Exit gate unlock conditions (default: requires iron_key, lever, and relic). */
  exitGateRequires: {
    ironKey: boolean;
    brassKey?: boolean;
    lever: boolean;
    relic: boolean;
  };
  /** Protected progression milestones checked by Check 3 of the 3-Check Repair Gate. */
  requiredMilestones: Array<{
    id: string;
    label: string;
    varName: "hasRelic" | "hasIronKey" | "hasBrassKey" | "leverOn";
  }>;
  horizon?: number;
}

export interface ConcreteMoveStep {
  stepIndex: number;
  action: string;
  from: GridCoord;
  to: GridCoord;
  pathTiles: GridCoord[];
  event?: string;
}

export interface CryptEngineState {
  pos: GridCoord;
  hasIronKey: boolean;
  hasBrassKey: boolean;
  hasRelic: boolean;
  leverOn: boolean;
  collapsedBridges: string[];
  reachedExit: boolean;
  moveCount: number;
}

export interface ConcreteReplayTrace {
  valid: boolean;
  steps: ConcreteMoveStep[];
  finalState: CryptEngineState;
  allTilePositions: GridCoord[];
  elapsedMs: number;
}
