#!/usr/bin/env node
/**
 * CLI `scan` / `gate` / `repair` smoke checks for CI. Each case asserts the exit code contract
 * (0 = verified, 2 = defect or rejected repair) and a fragment of the output, so a regression in
 * either the verdict or the fail-closed exit code fails the build.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "packages/branchwitness-cli/dist/cli.js");

const cases = [
  { name: "scan WHO v2.0 finds Id10304_a", args: ["scan", "fixtures/who-va/WHO_VA_2022_2_0.xml"], code: 2, expect: "Id10304_a" },
  { name: "scan WHO v1.1 (.xlsx via rxform) is clean", args: ["scan", "fixtures/who-va/WHO_VA_2022_1_1.xlsx"], code: 0, expect: "Unreachable: 0" },
  {
    name: "gate DAG: owner-review patch keeps 469/469",
    args: ["gate", "--mode", "dag", "--baseline", "fixtures/who-va/WHO_VA_2022_2_0.xml", "--patched", "fixtures/who-va/WHO_VA_2022_2_0_kiro_review.xml", "--target", "Id10304_a"],
    code: 0,
    expect: "469/469",
  },
  { name: "gate BMC: Room 1 repaired passes", args: ["gate", "--mode", "bmc", "apps/crypt-lock/src/presets/room1-kiro-repaired.json"], code: 0, expect: "PASSED" },
  { name: "gate BMC: naive cheat rejected on Check 3", args: ["gate", "--mode", "bmc", "apps/crypt-lock/src/presets/room1-naive-cheat.json"], code: 2, expect: "CONFIRMED_SPEC_VIOLATION" },
  { name: "gate BMC: Room 2 bridge trap rejected", args: ["gate", "--mode", "bmc", "apps/crypt-lock/src/presets/room2-bridge-trap.json"], code: 2, expect: "REJECTED" },
  { name: "check escrow v2 deadlock", args: ["check", "fixtures/escrow/escrow-v2-arbitration-deadlock.json"], code: 2, expect: "REACHABLE_SOFT_LOCK" },
  { name: "gate escrow v1 passes", args: ["gate", "--mode", "bmc", "fixtures/escrow/escrow-v1.json"], code: 0, expect: "PASSED" },
  { name: "repair Room 1 soft-lock certifies a repair", args: ["repair", "apps/crypt-lock/src/presets/room1-softlock.json"], code: 0, expect: "Best certified repair" },
];

let failed = 0;
for (const c of cases) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [cli, ...c.args], { cwd: root, encoding: "utf8", timeout: 180_000 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const ok = r.status === c.code && out.includes(c.expect);
  if (!ok) failed++;
  console.log(`[${ok ? "PASS" : "FAIL"}] ${c.name} (exit ${r.status}, expected ${c.code}; ${Date.now() - t0} ms)`);
  if (!ok) console.log(out.split("\n").slice(0, 20).join("\n"));
}
console.log(`\nCLI smoke: ${cases.length - failed}/${cases.length} passed`);
process.exit(failed === 0 ? 0 : 1);
