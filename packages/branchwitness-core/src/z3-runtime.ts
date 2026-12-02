/**
 * Universal Z3 5.4.1 Runtime for Node.js (CLI, MCP, Tests) and Browser Web Workers.
 *
 * Uses `z3-solver`'s `killThreads(em)` during teardown so Node CLI commands and
 * Kiro `Stop` / `AgentStop` hooks exit cleanly without hanging on pthreads.
 */

import * as z3Solver from "z3-solver";
import type { Context, Z3HighLevel } from "z3-solver";

export interface Z3RuntimeHandle {
  z3: Z3HighLevel;
  ctx: Context;
  em: unknown;
  initMs: number;
}

let cachedHandlePromise: Promise<Z3RuntimeHandle> | null = null;
let cachedHandle: Z3RuntimeHandle | null = null;

/**
 * Lazily initializes Z3 5.4.1 once per process/worker and reuses the Context.
 * Accepts optional Emscripten `moduleOverrides` (e.g. `{ wasmBinary, mainScriptUrlOrBlob }`
 * inside a browser Web Worker streaming `z3-built.wasm.gz`).
 */
export async function getZ3Runtime(
  moduleOverrides?: Record<string, unknown>
): Promise<Z3RuntimeHandle> {
  if (cachedHandle) return cachedHandle;
  if (!cachedHandlePromise) {
    cachedHandlePromise = (async () => {
      const t0 = performance.now();
      const initFn = z3Solver.init as unknown as (
        overrides?: Record<string, unknown>
      ) => Promise<Z3HighLevel & { em?: unknown }>;
      const z3 = moduleOverrides ? await initFn(moduleOverrides) : await initFn();
      const ctx = new z3.Context("main");
      const em = (z3 as unknown as { em?: unknown }).em ?? null;
      const handle: Z3RuntimeHandle = {
        z3,
        ctx,
        em,
        initMs: +(performance.now() - t0).toFixed(2),
      };
      cachedHandle = handle;
      return handle;
    })();
  }
  return cachedHandlePromise;
}

/**
 * Explicitly terminates Z3 Emscripten pthreads so Node.js CLI processes and
 * Kiro hooks exit cleanly without hanging.
 */
export async function killZ3Threads(em: unknown): Promise<void> {
  if (!em || typeof em !== "object") return;
  const officialKill = (
    z3Solver as unknown as { killThreads?: (mod: unknown) => Promise<void> }
  ).killThreads;
  if (typeof officialKill === "function") {
    try {
      await officialKill(em);
      return;
    } catch {
      // Fall back to direct terminateAllThreads below
    }
  }
  const mod = em as { PThread?: { terminateAllThreads?: () => void } };
  try {
    mod.PThread?.terminateAllThreads?.();
  } catch {
    // Ignore Emscripten teardown errors on exit
  }
}

export async function disposeZ3(): Promise<void> {
  if (!cachedHandle && !cachedHandlePromise) return;
  try {
    const handle = cachedHandle ?? (await cachedHandlePromise);
    if (handle) {
      await killZ3Threads(handle.em);
    }
  } catch {
    // Ignore errors during shutdown
  } finally {
    cachedHandle = null;
    cachedHandlePromise = null;
  }
}
