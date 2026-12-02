/**
 * Main-thread typed RPC client for the `@branchwitness/core` Z3 Web Worker.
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
import type { Z3WorkerProgress, Z3WorkerRequest, Z3WorkerResponse } from "./worker-protocol.js";

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
type RequestPayload = DistributiveOmit<Z3WorkerRequest, "id">;

export class Z3WorkerClient {
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private progressListeners = new Set<(p: Z3WorkerProgress) => void>();
  private taskProgressListeners = new Map<number, (done: number, total: number) => void>();
  private readyPromise: Promise<{ initMs: number; crossOriginIsolated: boolean }> | null = null;

  constructor(private worker: Worker) {
    this.worker.onmessage = (ev: MessageEvent<Z3WorkerResponse>) => {
      const msg = ev.data;
      if ("type" in msg && msg.type === "progress") {
        for (const fn of this.progressListeners) fn(msg);
        return;
      }
      if ("type" in msg && msg.type === "taskProgress") {
        this.taskProgressListeners.get(msg.id)?.(msg.done, msg.total);
        return;
      }
      this.taskProgressListeners.delete(msg.id);
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (!msg.ok) {
        entry.reject(new Error(msg.error));
      } else if (msg.type === "init") {
        entry.resolve({ initMs: msg.initMs, crossOriginIsolated: msg.crossOriginIsolated });
      } else {
        entry.resolve(msg.result);
      }
    };
    this.worker.onerror = (ev) => {
      const err = new Error(`Z3 Worker error: ${ev.message}`);
      for (const entry of this.pending.values()) entry.reject(err);
      this.pending.clear();
      this.taskProgressListeners.clear();
    };
  }

  onProgress(listener: (p: Z3WorkerProgress) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private call<T>(req: RequestPayload, onTaskProgress?: (done: number, total: number) => void): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      if (onTaskProgress) this.taskProgressListeners.set(id, onTaskProgress);
      this.worker.postMessage({ ...req, id });
    });
  }

  init(
    wasmGzUrl = "/wasm/z3-built.wasm.gz",
    z3ScriptUrl = "/wasm/z3-built.js"
  ): Promise<{ initMs: number; crossOriginIsolated: boolean }> {
    if (!this.readyPromise) {
      this.readyPromise = this.call({ type: "init", wasmGzUrl, z3ScriptUrl });
    }
    return this.readyPromise;
  }

  async checkDagReachabilityAndMus(
    ir: StateWorkflowIR,
    outcomeId: string
  ): Promise<DagReachabilityResult> {
    await this.init();
    return this.call({ type: "checkDagReachabilityAndMus", ir, outcomeId });
  }

  /** Reachability of every outcome in one DAG workflow (no baseline), with per-outcome progress. */
  async scanDagReachability(
    ir: StateWorkflowIR,
    options?: { outcomeIds?: string[]; onProgress?: (done: number, total: number) => void }
  ): Promise<DagReachabilityScanResult> {
    await this.init();
    return this.call({ type: "scanDagReachability", ir, outcomeIds: options?.outcomeIds }, options?.onProgress);
  }

  async discoverDagDivergences(
    irBefore: StateWorkflowIR,
    irAfter: StateWorkflowIR,
    allowedOutcomeIds?: string[]
  ): Promise<BlindDiffResult> {
    await this.init();
    return this.call({ type: "discoverDagDivergences", irBefore, irAfter, allowedOutcomeIds });
  }

  async checkBmcDeadlocksAndMus(ir: StateWorkflowIR): Promise<BmcDeadlockResult> {
    await this.init();
    return this.call({ type: "checkBmcDeadlocksAndMus", ir });
  }

  async verifyRepairGate(input: RepairGateInput): Promise<RepairGateResult> {
    await this.init();
    return this.call({ type: "verifyRepairGate", input });
  }

  dispose(): void {
    this.worker.terminate();
  }
}
