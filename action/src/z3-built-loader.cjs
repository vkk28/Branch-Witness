/**
 * Replaces `require("./z3-built")` inside z3-solver when the CLI is bundled for the GitHub Action.
 *
 * The action checkout has no node_modules. Z3 5.4.1 is loaded from the two Z3 assets this repo
 * already tracks for the web apps (byte-identical to z3-solver 5.4.1's build/z3-built.js and
 * build/z3-built.wasm): the gzipped WASM is decompressed once into RUNNER_TEMP (or the OS temp
 * dir) next to a `.cjs` copy of the Emscripten glue, because the glue locates its WASM and starts
 * its pthread workers from its own file path.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const root = process.env.BRANCHWITNESS_ROOT;
if (!root) throw new Error("BRANCHWITNESS_ROOT is not set (the bundle entry sets it to the action checkout)");
const assets = path.join(root, "apps/triage-witness/public/wasm");
const gzPath = path.join(assets, "z3-built.wasm.gz");
const glue = path.join(assets, "z3-built.js");
const gz = fs.readFileSync(gzPath);
const tag = crypto.createHash("sha256").update(gz).update(fs.readFileSync(glue)).digest("hex").slice(0, 16);
const dir = path.join(process.env.RUNNER_TEMP || os.tmpdir(), `branchwitness-z3-5.4.1-${tag}`);
const js = path.join(dir, "z3-built.cjs");
const wasm = path.join(dir, "z3-built.wasm");

if (!fs.existsSync(js) || !fs.existsSync(wasm)) {
  fs.mkdirSync(dir, { recursive: true });
  // Write-then-rename so parallel processes never read a half-written file.
  const tmpWasm = `${wasm}.${process.pid}.tmp`;
  fs.writeFileSync(tmpWasm, zlib.gunzipSync(gz));
  fs.renameSync(tmpWasm, wasm);
  const tmpJs = `${js}.${process.pid}.tmp`;
  fs.copyFileSync(glue, tmpJs);
  fs.renameSync(tmpJs, js);
}

module.exports = require(js);
