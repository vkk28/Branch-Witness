/**
 * Talks to the built MCP server over stdio (`pnpm build` first) and checks that `replay_witness`
 * replays dungeon witnesses in the real tile-by-tile CryptEngine alongside the IR guard checks,
 * and that escrow workflows are accepted.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
let client: Client;

beforeAll(async () => {
  client = new Client({ name: "bw-test", version: "1.0.0" });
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

async function call(name: string, args: Record<string, unknown>) {
  const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> };
  return JSON.parse(res.content[0].text);
}

describe("@branchwitness/mcp replay_witness", () => {
  it("replays a Room 1 repaired witness in CryptEngine tile by tile, agreeing with the guard replay", async () => {
    const r = await call("replay_witness", {
      artifactPath: "apps/crypt-lock/src/presets/room1-kiro-repaired.json",
      stepsJson: JSON.stringify(["claim_altar_relic", "activate_courtyard_lever", "pickup_iron_key", "unlock_exit_gate_7_4_Z0_to_Z2"]),
    });
    expect(r.valid).toBe(true);
    expect(r.goalReached).toBe(true);
    expect(r.engineReplay.engine).toBe("CryptEngine (tile-by-tile)");
    expect(r.engineReplay.valid).toBe(true);
    expect(r.engineReplay.reachedExit).toBe(true);
    expect(r.engineReplay.milestonesHeld).toBe(true);
    expect(r.engineReplay.tileMoves).toBeGreaterThan(10);
    expect(r.enginesAgree).toBe(true);
  });

  it("replays the naive cheat's relic bypass: Exit reached in the engine without the relic", async () => {
    const r = await call("replay_witness", {
      artifactPath: "apps/crypt-lock/src/presets/room1-naive-cheat.json",
      stepsJson: JSON.stringify(["cross_bone_gate_east_4_3", "step_exit_Z1"]),
    });
    expect(r.engineReplay.valid).toBe(true);
    expect(r.engineReplay.reachedExit).toBe(true);
    expect(r.engineReplay.finalState.hasRelic).toBe(false);
    expect(r.engineReplay.milestonesHeld).toBe(false);
    expect(r.milestones[0].satisfied).toBe(false);
  });

  it("accepts escrow workflows (guard replay) and checks them with check_deadlocks_and_mus", async () => {
    const replay = await call("replay_witness", {
      artifactPath: "fixtures/escrow/escrow-v1.json",
      stepsJson: JSON.stringify(["fund", "dispute", "refund", "settle"]),
    });
    expect(replay.kind).toBe("escrow");
    expect(replay.valid).toBe(true);
    expect(replay.goalReached).toBe(true);
    expect(replay.engineReplay).toBeUndefined();
    const check = await call("check_deadlocks_and_mus", { artifactPath: "fixtures/escrow/escrow-v2-arbitration-deadlock.json" });
    expect(check.verdict).toBe("CONFIRMED_DEADLOCK");
  });
});
