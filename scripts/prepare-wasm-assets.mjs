#!/usr/bin/env node
/**
 * Prepares browser WASM assets & Cloudflare Pages COOP/COEP `_headers` for both standalone apps:
 *  - Compresses `z3-built.wasm` -> `z3-built.wasm.gz` (8.53 MiB (8.94 MB), 8,940,697 bytes; well under CF Pages 25 MiB limit)
 *  - Copies unbundled `z3-built.js` alongside `z3-built.wasm.gz`
 *  - Copies `rxform_wasm` and `rxeval_wasm` packages into `apps/triage-witness`
 *  - Copies WHO 2022 VA `.xlsx` fixtures into `apps/triage-witness/public/fixtures/`
 *  - Writes COOP/COEP `_headers` into both standalone app `public/_headers` files
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const z3BuildDir = path.join(rootDir, "packages/branchwitness-core/node_modules/z3-solver/build");
const z3WasmSrc = path.join(z3BuildDir, "z3-built.wasm");
const z3JsSrc = path.join(z3BuildDir, "z3-built.js");

if (!fs.existsSync(z3WasmSrc) || !fs.existsSync(z3JsSrc)) {
  console.error("z3-solver build files not found. Run `pnpm install` first.");
  process.exit(1);
}

console.log("Gzipping z3-built.wasm (level 9)...");
const rawWasm = fs.readFileSync(z3WasmSrc);
const gzWasm = zlib.gzipSync(rawWasm, { level: 9 });
const rawMB = (rawWasm.length / (1024 * 1024)).toFixed(2);
const gzMB = (gzWasm.length / (1024 * 1024)).toFixed(2);
console.log(`z3-built.wasm: ${rawMB} MiB raw -> ${gzMB} MiB gzipped (< 25 MiB Cloudflare limit: ${gzWasm.length < 25 * 1024 * 1024})`);

const headersContent = `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin

/wasm/*
  Cache-Control: public, max-age=31536000, immutable
  Cross-Origin-Resource-Policy: same-origin
`;

for (const appName of ["crypt-lock", "triage-witness"]) {
  const pubDir = path.join(rootDir, "apps", appName, "public");
  const wasmDir = path.join(pubDir, "wasm");
  fs.mkdirSync(wasmDir, { recursive: true });

  fs.writeFileSync(path.join(wasmDir, "z3-built.wasm.gz"), gzWasm);
  fs.copyFileSync(z3JsSrc, path.join(wasmDir, "z3-built.js"));
  fs.writeFileSync(path.join(pubDir, "_headers"), headersContent, "utf8");
  console.log(`Prepared apps/${appName}/public/wasm/z3-built.{js,wasm.gz} + _headers`);
}

// Copy rxform-wasm and rxeval-wasm into apps/triage-witness/public/wasm/
const triageWasmDir = path.join(rootDir, "apps/triage-witness/public/wasm");
for (const pkg of [
  { dir: "vendor/rxform-wasm/pkg", files: ["rxform_wasm.js", "rxform_wasm_bg.wasm"] },
  { dir: "vendor/rxeval-wasm/pkg", files: ["rxeval_wasm.js", "rxeval_wasm_bg.wasm"] },
]) {
  for (const f of pkg.files) {
    const src = path.join(rootDir, pkg.dir, f);
    if (!fs.existsSync(src)) {
      console.error(`Missing compiled WASM file: ${src}`);
      process.exit(1);
    }
    fs.copyFileSync(src, path.join(triageWasmDir, f));
  }
}
console.log("Prepared apps/triage-witness/public/wasm/{rxform_wasm,rxeval_wasm}.{js,wasm}");

// Copy WHO 2022 VA .xlsx fixtures into apps/triage-witness/public/fixtures/
const triageFixturesDir = path.join(rootDir, "apps/triage-witness/public/fixtures");
fs.mkdirSync(triageFixturesDir, { recursive: true });
// WHO_VA_2022_2_0_fix_3eb71a0.xlsx = SwissTPH/WHO-VA@3eb71a0 (13 Nov 2026), WHO's fix for issue #94
for (const fx of ["WHO_VA_2022_1_1.xlsx", "WHO_VA_2022_2_0.xlsx", "WHO_VA_2022_2_0_fix_3eb71a0.xlsx"]) {
  fs.copyFileSync(
    path.join(rootDir, "fixtures/who-va", fx),
    path.join(triageFixturesDir, fx)
  );
}
console.log("Prepared apps/triage-witness/public/fixtures/WHO_VA_2022_{1_1,2_0,2_0_fix_3eb71a0}.xlsx");
