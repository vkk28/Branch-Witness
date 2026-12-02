/**
 * Integration tests for the built CLI (`pnpm build` first): Escrow workflows, flowchart JSON,
 * the `repair` command (dungeon + WHO XForm with rxeval replay), and `--write` round-tripping
 * through `gate`. Exit codes are part of the contract (0 pass, 2 defect, 1 usage error).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const cli = path.join(root, "packages/branchwitness-cli/dist/cli.js");

function run(...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", timeout: 120_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("branchwitness CLI release features", () => {
  it("Escrow v2: check finds the arbitration soft-lock (exit 2); v1 passes the gate (exit 0)", () => {
    const v2 = run("check", "fixtures/escrow/escrow-v2-arbitration-deadlock.json", "--json");
    expect(v2.code).toBe(2);
    const res = JSON.parse(v2.out);
    expect(res.verdict).toBe("CONFIRMED_DEADLOCK");
    expect(res.deadlockKind).toBe("REACHABLE_SOFT_LOCK");
    const v1 = run("gate", "--mode", "bmc", "fixtures/escrow/escrow-v1.json");
    expect(v1.code).toBe(0);
    expect(v1.out).toContain("PASSED (PROVEN_SAFE_SCOPED)");
  });

  it("Escrow v2: repair certifies a fix and rejects close-without-receipt on Check 3", () => {
    const r = run("repair", "fixtures/escrow/escrow-v2-arbitration-deadlock.json", "--json");
    expect(r.code).toBe(0);
    const [run0] = JSON.parse(r.out);
    expect(run0.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(run0.certified.replay.engine).toBe("ir-interpreter");
    expect(run0.candidates.some((c: { status: string; label: string }) => c.status === "REJECTED_CHECK3" && c.label.includes('"close"'))).toBe(true);
  });

  it("repair --write on Room 1 writes a room that independently passes the 3-check gate", () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bw-")), "room1-repaired.json");
    const r = run("repair", "apps/crypt-lock/src/presets/room1-softlock.json", "--write", out);
    expect(r.code).toBe(0);
    expect(r.out).toContain("[REJECTED_CHECK3] Delete the Exit Gate");
    const gate = run("gate", "--mode", "bmc", out);
    expect(gate.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(out, "utf8")).tiles).toContain("bone_gate_east");
  });

  it("WHO v2.0 repair --target Id10304_a: certified candidates replay in rxeval, the upstream edit is rejected", () => {
    const r = run("repair", "fixtures/who-va/WHO_VA_2022_2_0.xml", "--target", "Id10304_a", "--json");
    expect(r.code).toBe(0);
    const [res] = JSON.parse(r.out);
    expect(res.target).toBe("Id10304_a");
    const certified = res.candidates.filter((c: { status: string }) => c.status === "CERTIFIED");
    expect(certified.length).toBeGreaterThanOrEqual(1);
    for (const c of certified) expect(c.replay.engine).toContain("rxeval");
    expect(res.candidates.some((c: { status: string }) => c.status === "REJECTED_CHECK3")).toBe(true);
    expect(res.scopeSummary).toContain("allowed to change: Id10304_a");
  });

  it("loads triage flowchart JSON and rejects unsupported artifacts with exit 1", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-"));
    const flow = path.join(dir, "flow.json");
    fs.writeFileSync(
      flow,
      JSON.stringify({
        id: "mini",
        name: "mini",
        nodes: [
          { id: "a", title: "A", question: "?", section: "Intake", options: ["yes", "no"], conditions: [] },
          { id: "b", title: "B", question: "?", section: "Red Flags", options: ["yes", "no"], conditions: [{ field: "a", op: "eq", value: "yes" }, { field: "a", op: "eq", value: "no" }] },
        ],
      })
    );
    const scan = run("scan", flow);
    expect(scan.code).toBe(2);
    expect(scan.out).toContain("Unreachable: 1");
    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(bad, "{}");
    expect(run("check", bad).code).toBe(1);
  });
});
