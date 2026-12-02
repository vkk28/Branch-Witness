/**
 * Tool #6 `synthesize_verified_repairs` over real stdio MCP (`pnpm build` first), across the three
 * domains: dungeon rooms (BMC), the WHO 2022 VA v2.0 XForm (DAG, rxeval replay), and escrow (BMC).
 * Also checks that every tool the server lists is auto-approved in both MCP configs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
let client: Client;

beforeAll(async () => {
  client = new Client({ name: "bw-test-synth", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, "packages/branchwitness-mcp/dist/server.js")],
      cwd: root,
    })
  );
});

afterAll(async () => {
  await client?.close();
});

type Candidate = {
  label: string;
  status: string;
  gate: { checks: Array<{ actual: string; violatedMilestoneId?: string; divergentOutcomeIds?: string[] }> };
  replay: { engine: string; qualifies: boolean } | null;
  patch?: { nodeset: string; before: string; after: string | null };
  artifact?: { tiles: string[] };
};

async function synth(args: Record<string, unknown>) {
  const res = (await client.callTool({ name: "synthesize_verified_repairs", arguments: args })) as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  expect(res.isError).toBeFalsy();
  return JSON.parse(res.content[0].text) as {
    kind: string;
    mode: string;
    runs: Array<{
      target?: string;
      verdict: string;
      defectVerdict: string;
      summary: { certified: number; rejectedCheck3: number; best: string | null };
      candidates: Candidate[];
    }>;
  };
}

describe("@branchwitness/mcp synthesize_verified_repairs (Tool #6)", () => {
  it("lists 6 tools, all auto-approved in .kiro/settings/mcp.json and power/mcp.json", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "check_deadlocks_and_mus",
        "compile_ears_or_bugfix_spec",
        "discover_divergences",
        "replay_witness",
        "synthesize_verified_repairs",
        "verify_repair_gate",
      ].sort()
    );
    for (const cfg of [".kiro/settings/mcp.json", "power/mcp.json"]) {
      const approved: string[] = JSON.parse(fs.readFileSync(path.join(root, cfg), "utf8")).mcpServers.branchwitness.autoApprove;
      for (const t of tools) expect(approved).toContain(t.name);
    }
  });

  it("Room 1: certifies the return arch (CryptEngine replay) and rejects the door-deleting cheat on Check 3", async () => {
    const r = await synth({ artifactPath: "apps/crypt-lock/src/presets/room1-softlock.json" });
    expect(r.kind).toBe("dungeon");
    const [run] = r.runs;
    expect(run.defectVerdict).toBe("CONFIRMED_DEADLOCK");
    expect(run.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(run.summary.best).toMatch(/return arch/);
    const best = run.candidates.find((c) => c.label === run.summary.best)!;
    expect(best.replay).toMatchObject({ engine: "CryptLock 2D Dungeon Adapter", qualifies: true });
    expect(best.artifact?.tiles).toContain("bone_gate_east");
    const cheat = run.candidates.find((c) => c.label.includes("door-deleting"))!;
    expect(cheat.status).toBe("REJECTED_CHECK3");
    expect(cheat.gate.checks.map((k) => k.actual)).toEqual(["UNSAT", "SAT", "SAT"]);
    expect(cheat.gate.checks[2].violatedMilestoneId).toBe("altar_relic_required");
  });

  it("Room 4: reinforces the crumbling bridge", async () => {
    const [run] = (await synth({ artifactPath: "apps/crypt-lock/src/presets/room2-bridge-trap.json" })).runs;
    expect(run.summary.best).toMatch(/Reinforce the Crumbling Bridge at \(5,1\)/);
    expect(run.summary.rejectedCheck3).toBeGreaterThanOrEqual(1);
  });

  it("WHO v2.0 Id10304_a: 2 certified relevance patches replayed in rxeval; relaxing Id10334 changes 18 other outcomes (Check 3)", async () => {
    const r = await synth({ artifactPath: "fixtures/who-va/WHO_VA_2022_2_0.xml", targetOutcomeId: "Id10304_a" });
    expect(r.kind).toBe("xform");
    const [run] = r.runs;
    expect(run.target).toBe("Id10304_a");
    const certified = run.candidates.filter((c) => c.status === "CERTIFIED");
    expect(certified).toHaveLength(2);
    for (const c of certified) {
      expect(c.replay?.engine).toBe("milkway/rxeval 0.1.2 WASM");
      expect(c.patch?.nodeset).toBe("/data/consented/illhistory/pregnancy_women/Id10304_a");
      expect(c.gate.checks.map((k) => k.actual)).toEqual(["UNSAT", "SAT", "UNSAT"]);
    }
    const upstream = run.candidates.find((c) => c.label.startsWith("Id10334"))!;
    expect(upstream.status).toBe("REJECTED_CHECK3");
    expect(upstream.gate.checks[2].divergentOutcomeIds).toHaveLength(18);
    // Patched XForm bodies are not echoed back (only the one-line relevance diff).
    expect(JSON.stringify(r)).not.toContain("<h:html");
  });

  it("Escrow v2: certifies an arbitration-deadlock fix and rejects close-without-receipt on Check 3", async () => {
    const [run] = (await synth({ artifactPath: "fixtures/escrow/escrow-v2-arbitration-deadlock.json" })).runs;
    expect(run.defectVerdict).toBe("CONFIRMED_DEADLOCK");
    expect(run.verdict).toBe("PROVEN_SAFE_SCOPED");
    expect(run.summary.certified).toBeGreaterThanOrEqual(1);
    const bypass = run.candidates.find((c) => c.status === "REJECTED_CHECK3")!;
    expect(bypass.label).toContain('"close"');
    expect(bypass.gate.checks[2].violatedMilestoneId).toBe("receipt_mandatory");
    for (const c of run.candidates.filter((x) => x.status === "CERTIFIED")) {
      expect(c.replay).toMatchObject({ engine: "ir-interpreter", qualifies: true });
    }
  });

  it("reports an invalid artifact as a tool error instead of crashing the server", async () => {
    const res = (await client.callTool({
      name: "synthesize_verified_repairs",
      arguments: { artifactPath: "package.json" },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBe(true);
    // Server still answers afterwards.
    expect((await client.listTools()).tools.length).toBe(6);
  });
});
