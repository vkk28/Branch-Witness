/**
 * Browser Web Worker RPC Protocol for streaming Z3 5.4.1 WASM (`z3-built.wasm.gz`).
 *
 * Keeps all Z3 SMT computation off the main UI thread so 60 fps canvas animations
 * and UI interactions never drop a frame.
 */

import type {
  BlindDiffResult,
  BmcDeadlockResult,
  DagReachabilityResult,
  DagReachabilityScanResult,
  RepairGateInput,
  RepairGateResult,
  StateWorkflowIR,
} from "./types.js";

export type Z3WorkerRequest =
  | { id: number; type: "init"; wasmGzUrl: string; z3ScriptUrl: string }
  | { id: number; type: "checkDagReachabilityAndMus"; ir: StateWorkflowIR; outcomeId: string }
  | { id: number; type: "scanDagReachability"; ir: StateWorkflowIR; outcomeIds?: string[] }
  | {
      id: number;
      type: "discoverDagDivergences";
      irBefore: StateWorkflowIR;
      irAfter: StateWorkflowIR;
      allowedOutcomeIds?: string[];
    }
  | { id: number; type: "checkBmcDeadlocksAndMus"; ir: StateWorkflowIR }
  | { id: number; type: "verifyRepairGate"; input: RepairGateInput };

export type Z3WorkerProgress = {
  type: "progress";
  stage: "downloading" | "decompressing" | "initializing" | "ready";
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  message: string;
};

/** Per-request progress for long-running batch calls (e.g. scanDagReachability). */
export type Z3WorkerTaskProgress = {
  type: "taskProgress";
  id: number;
  done: number;
  total: number;
};

export type Z3WorkerResponse =
  | Z3WorkerProgress
  | Z3WorkerTaskProgress
  | { id: number; ok: true; type: "init"; initMs: number; crossOriginIsolated: boolean }
  | { id: number; ok: true; type: "checkDagReachabilityAndMus"; result: DagReachabilityResult }
  | { id: number; ok: true; type: "scanDagReachability"; result: DagReachabilityScanResult }
  | { id: number; ok: true; type: "discoverDagDivergences"; result: BlindDiffResult }
  | { id: number; ok: true; type: "checkBmcDeadlocksAndMus"; result: BmcDeadlockResult }
  | { id: number; ok: true; type: "verifyRepairGate"; result: RepairGateResult }
  | { id: number; ok: false; error: string };
