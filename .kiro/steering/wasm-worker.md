---
inclusion: fileMatch
fileMatchPattern: "**/solver/**"
---

# Z3 WASM Worker & Node Thread Hygiene

## Browser Worker Requirements
1. Never block the main browser thread with Z3 SMT solving. Run Z3 5.4.1 inside a dedicated Web Worker.
2. Serve `z3-built.wasm.gz` (< 10 MB, well under Cloudflare Pages' 25 MiB static asset limit) alongside unbundled `z3-built.js` and stream-decompress via `DecompressionStream('gzip')` into `wasmBinary`.
3. Require COOP/COEP headers (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`) in both Vite dev/preview configs and Cloudflare Pages `_headers` so `crossOriginIsolated === true`.

## Node CLI & Hook Requirements
1. Always invoke `disposeZ3()` (calling `killZ3Threads(em)` / `PThread.terminateAllThreads()`) before terminating `branchwitness-cli` or hook subprocesses so Z3 Emscripten worker pthreads never hang CI or Kiro `Stop` hooks.
2. Deletion-minimal MUS extraction MUST verify that dropping any single returned `ClauseId` restores satisfiability (`SAT`).
