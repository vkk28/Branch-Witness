#!/usr/bin/env node
/**
 * Kiro `Stop` / `AgentStop` 3-Check Non-Vacuous Z3 Repair Gate Hook (exits code 2 on cheat/regression).
 *
 * Runs `branchwitness gate` on the target repair file specified by:
 *   - `BRANCHWITNESS_GATE_MODE` ("bmc" | "dag")
 *   - `BRANCHWITNESS_GATE_TARGET` (path to patched room JSON or patched XForm XML)
 *   - `BRANCHWITNESS_GATE_BASELINE` & `BRANCHWITNESS_GATE_OUTCOME` (for DAG mode)
 * or auto-detects modified CryptLock room JSON files in `apps/crypt-lock/src/presets/`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../..");
const cliBin = path.join(rootDir, "packages/branchwitness-cli/dist/cli.js");

if (!fs.existsSync(cliBin)) {
  console.error(`[Stop Repair Gate] CLI not built yet at ${cliBin}`);
  process.exit(0);
}

const mode = process.env.BRANCHWITNESS_GATE_MODE ?? "bmc";
const explicitTarget = process.env.BRANCHWITNESS_GATE_TARGET;

if (explicitTarget) {
  const args = [cliBin, "gate", "--mode", mode];
  if (mode === "bmc") {
    args.push(explicitTarget);
  } else {
    args.push(
      "--baseline",
      process.env.BRANCHWITNESS_GATE_BASELINE ?? "fixtures/who-va/WHO_VA_2022_2_0.xml",
      "--patched",
      explicitTarget,
      "--target",
      process.env.BRANCHWITNESS_GATE_OUTCOME ?? "Id10304_a"
    );
  }
  try {
    const out = execFileSync(process.execPath, args, { encoding: "utf8", cwd: rootDir });
    console.log(out.trim());
    process.exit(0);
  } catch (err) {
    const stdout = err.stdout?.toString?.() ?? "";
    const stderr = err.stderr?.toString?.() ?? "";
    console.error("[Stop Repair Gate REJECTED (exit 2)]\n" + stdout + stderr);
    process.exit(2);
  }
}

// Default: check git status for modified/untracked patched dungeon presets
let gitStatus = "";
try {
  gitStatus = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8", cwd: rootDir });
} catch {
  process.exit(0);
}

const candidates = gitStatus
  .split("\n")
  .map((l) => l.slice(3).trim())
  .filter((f) => /apps\/crypt-lock\/src\/presets\/.*(patched|repaired|candidate).*\.json$/.test(f));

for (const file of candidates) {
  if (!fs.existsSync(path.join(rootDir, file))) continue;
  try {
    const out = execFileSync(process.execPath, [cliBin, "gate", "--mode", "bmc", file], {
      encoding: "utf8",
      cwd: rootDir,
    });
    console.log(out.trim());
  } catch (err) {
    console.error(
      `[Stop Repair Gate REJECTED (exit 2)] ${file} failed 3-Check Z3 Gate:\n` +
        (err.stdout?.toString?.() ?? "") +
        (err.stderr?.toString?.() ?? "")
    );
    process.exit(2);
  }
}

process.exit(0);
