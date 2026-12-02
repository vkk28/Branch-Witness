/**
 * Domain-Agnostic Browser Web Worker Entrypoint for Z3 5.4.1 WASM.
 *
 * Streams `z3-built.wasm.gz` (< 9.1 MB) via `fetch()` + `DecompressionStream('gzip')`
 * with real byte progress reporting, attaches unbundled `z3-built.js`, and runs
 * all `@branchwitness/core` Z3 proof primitives off the main UI thread.
 */

import {
  checkBmcDeadlocksAndMus,
  checkDagReachabilityAndMus,
  discoverDagDivergences,
  scanDagReachability,
  verifyRepairGate,
} from "./solver.js";
import type { Z3WorkerProgress, Z3WorkerRequest, Z3WorkerResponse } from "./worker-protocol.js";
import { getZ3Runtime } from "./z3-runtime.js";

function post(msg: Z3WorkerResponse): void {
  (globalThis as unknown as { postMessage: (m: Z3WorkerResponse) => void }).postMessage(msg);
}

async function fetchAndDecompressWasmGz(
  url: string,
  onProgress: (p: Z3WorkerProgress) => void
): Promise<Uint8Array> {
  const resp = await fetch(url);
  if (!resp.ok || !resp.body) {
    throw new Error(`Failed to fetch Z3 WASM archive (${resp.status}): ${url}`);
  }
  const contentLength = Number(resp.headers.get("content-length") ?? "0");
  const totalBytes = contentLength > 0 ? contentLength : 8_950_000;
  let loadedBytes = 0;

  onProgress({
    type: "progress",
    stage: "downloading",
    loadedBytes: 0,
    totalBytes,
    percent: 2,
    message: "Downloading Z3 5.4.1 WebAssembly archive (gzip)...",
  });

  const progressStream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loadedBytes += chunk.byteLength;
      const pct = Math.min(82, Math.max(5, Math.round((loadedBytes / totalBytes) * 80)));
      onProgress({
        type: "progress",
        stage: "downloading",
        loadedBytes,
        totalBytes,
        percent: pct,
        message: `Streaming Z3 WASM (${(loadedBytes / (1024 * 1024)).toFixed(1)} / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB)...`,
      });
      controller.enqueue(chunk);
    },
  });

  // Note: If a CDN already served Content-Encoding: gzip, browser auto-decompresses;
  // inspect gzip magic bytes (0x1f 0x8b) before invoking DecompressionStream('gzip').
  const compressedChunks: Uint8Array[] = [];
  const reader = resp.body.pipeThrough(progressStream).getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) compressedChunks.push(value);
  }

  let totalLen = 0;
  for (const c of compressedChunks) totalLen += c.byteLength;
  const rawBuf = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of compressedChunks) {
    rawBuf.set(c, offset);
    offset += c.byteLength;
  }

  const isGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
  if (!isGzip) {
    return rawBuf;
  }

  onProgress({
    type: "progress",
    stage: "decompressing",
    loadedBytes: totalBytes,
    totalBytes,
    percent: 88,
    message: "Decompressing Z3 WASM via DecompressionStream('gzip')...",
  });

  const ds = new DecompressionStream("gzip");
  const decompStream = new Blob([rawBuf]).stream().pipeThrough(ds);
  const ab = await new Response(decompStream).arrayBuffer();
  return new Uint8Array(ab);
}

async function loadZ3BootstrapScript(z3ScriptUrl: string): Promise<void> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g.initZ3 === "function") return;

  const resp = await fetch(z3ScriptUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Z3 script (${resp.status}): ${z3ScriptUrl}`);
  }
  const source = await resp.text();
  // Evaluate Emscripten factory in worker scope and expose globalThis.initZ3 (and global.initZ3)
  const factory = new Function(`${source}\nreturn initZ3;`) as () => unknown;
  const initZ3Fn = factory();
  g.initZ3 = initZ3Fn;
  if (!g.global) g.global = globalThis;
  (g.global as Record<string, unknown>).initZ3 = initZ3Fn;
}

export function attachZ3WorkerListener(): void {
  const workerSelf = globalThis as unknown as {
    onmessage: ((ev: MessageEvent<Z3WorkerRequest>) => void) | null;
    location: Location;
    crossOriginIsolated?: boolean;
  };

  // All requests share one Z3 Context, and every primitive awaits between solver calls. Running two
  // requests interleaved corrupts that shared state, so requests are processed strictly in order.
  let queue: Promise<void> = Promise.resolve();
  workerSelf.onmessage = (ev: MessageEvent<Z3WorkerRequest>) => {
    const req = ev.data;
    queue = queue.then(
      () => handleRequest(req),
      () => handleRequest(req)
    );
  };

  const handleRequest = async (req: Z3WorkerRequest): Promise<void> => {
    try {
      if (req.type === "init") {
        const t0 = performance.now();
        const wasmAbsUrl = new URL(req.wasmGzUrl, workerSelf.location.origin).href;
        const scriptAbsUrl = new URL(req.z3ScriptUrl, workerSelf.location.origin).href;

        const wasmBinary = await fetchAndDecompressWasmGz(wasmAbsUrl, post);
        await loadZ3BootstrapScript(scriptAbsUrl);

        post({
          type: "progress",
          stage: "initializing",
          loadedBytes: wasmBinary.byteLength,
          totalBytes: wasmBinary.byteLength,
          percent: 95,
          message: "Initializing Z3 5.4.1 SMT engine in Web Worker...",
        });

        await getZ3Runtime({
          wasmBinary,
          mainScriptUrlOrBlob: scriptAbsUrl,
          locateFile: (file: string) =>
            file.endsWith(".js") ? scriptAbsUrl : new URL(`/wasm/${file}`, workerSelf.location.origin).href,
        });

        const initMs = +(performance.now() - t0).toFixed(1);
        post({
          type: "progress",
          stage: "ready",
          loadedBytes: wasmBinary.byteLength,
          totalBytes: wasmBinary.byteLength,
          percent: 100,
          message: `Z3 5.4.1 WASM ready (${initMs} ms cold load)`,
        });
        post({
          id: req.id,
          ok: true,
          type: "init",
          initMs,
          crossOriginIsolated: Boolean(workerSelf.crossOriginIsolated),
        });
        return;
      }

      if (req.type === "checkDagReachabilityAndMus") {
        const result = await checkDagReachabilityAndMus(req.ir, req.outcomeId);
        post({ id: req.id, ok: true, type: "checkDagReachabilityAndMus", result });
        return;
      }

      if (req.type === "scanDagReachability") {
        let lastPost = 0;
        const result = await scanDagReachability(req.ir, {
          outcomeIds: req.outcomeIds,
          onProgress: (done, total) => {
            const now = performance.now();
            if (done === total || now - lastPost > 100) {
              lastPost = now;
              post({ type: "taskProgress", id: req.id, done, total });
            }
          },
        });
        post({ id: req.id, ok: true, type: "scanDagReachability", result });
        return;
      }

      if (req.type === "discoverDagDivergences") {
        const result = await discoverDagDivergences(req.irBefore, req.irAfter, {
          allowedOutcomeIds: req.allowedOutcomeIds,
        });
        post({ id: req.id, ok: true, type: "discoverDagDivergences", result });
        return;
      }

      if (req.type === "checkBmcDeadlocksAndMus") {
        const result = await checkBmcDeadlocksAndMus(req.ir);
        post({ id: req.id, ok: true, type: "checkBmcDeadlocksAndMus", result });
        return;
      }

      if (req.type === "verifyRepairGate") {
        const result = await verifyRepairGate(req.input);
        post({ id: req.id, ok: true, type: "verifyRepairGate", result });
        return;
      }
    } catch (err) {
      post({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
