#!/usr/bin/env node
/**
 * Records a real stdio MCP session against the built `@branchwitness/mcp` server (the same
 * command as `.kiro/settings/mcp.json`) exercising `synthesize_verified_repairs` across the
 * three domains:
 *   - CryptLock Room 1 (one-way gate soft-lock) and Room 4 (crumbling bridge) dungeons
 *   - WHO 2022 VA v2.0 XForm, target Id10304_a (replayed in milkway/rxeval 0.1.2 WASM, Node build)
 *   - Escrow v2 arbitration deadlock (finance)
 *
 * Writes the human-readable transcript to benchmarks/kiro-transcripts/06b-mus-repair-synthesis-stdio-mcp.log
 * and the machine-readable receipt to benchmarks/gate-receipts/mus-repair-synthesis-receipt.json.
 * Every number in the log comes from the server's JSON responses; nothing is hard-coded.
 *
 * Usage: pnpm build && pnpm record:repair-session
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const logPath = path.join(root, "benchmarks/kiro-transcripts/06b-mus-repair-synthesis-stdio-mcp.log");
const receiptPath = path.join(root, "benchmarks/gate-receipts/mus-repair-synthesis-receipt.json");
const mcpConfig = JSON.parse(fs.readFileSync(path.join(root, ".kiro/settings/mcp.json"), "utf8")).mcpServers.branchwitness;

const lines = [];
const log = (s = "") => {
  lines.push(s);
  console.log(s);
};

const commit = (() => {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
})();

const CASES = [
  { id: "room1-softlock", domain: "2D grid game level (BMC)", args: { artifactPath: "apps/crypt-lock/src/presets/room1-softlock.json" } },
  { id: "room4-crumbling-bridge", domain: "2D grid game level (BMC)", args: { artifactPath: "apps/crypt-lock/src/presets/room2-bridge-trap.json" } },
  { id: "who-va-2022-v2.0-Id10304_a", domain: "Clinical XLSForm (DAG)", args: { artifactPath: "fixtures/who-va/WHO_VA_2022_2_0.xml", targetOutcomeId: "Id10304_a" } },
  { id: "escrow-v2-arbitration", domain: "Finance escrow workflow (BMC)", args: { artifactPath: "fixtures/escrow/escrow-v2-arbitration-deadlock.json" } },
];

async function main() {
  const startedAt = new Date().toISOString();
  log("# BranchWitness: MUS-guided repair synthesis, recorded stdio MCP session");
  log(`# Recorded ${startedAt} at commit ${commit} by packages/branchwitness-mcp/scripts/record-repair-session.mjs`);
  log(`# Server command (from .kiro/settings/mcp.json): ${mcpConfig.command} ${mcpConfig.args.join(" ")}`);
  log("# Timings are local Z3 solve time in Node after the one-time WASM load.");
  log("");

  const client = new Client({ name: "branchwitness-session-recorder", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: mcpConfig.args, cwd: root }));
  const { tools } = await client.listTools();
  log(`[mcp] tools/list -> ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
  const autoApproved = tools.every((t) => mcpConfig.autoApprove.includes(t.name));
  log(`[mcp] all tools present in .kiro/settings/mcp.json autoApprove: ${autoApproved}`);
  log("");

  const receipt = { recordedAt: startedAt, commit, server: `${mcpConfig.command} ${mcpConfig.args.join(" ")}`, toolCount: tools.length, tools: tools.map((t) => t.name), cases: [] };

  for (const c of CASES) {
    log(`[tool] synthesize_verified_repairs ${JSON.stringify(c.args)}`);
    const t0 = Date.now();
    const res = await client.callTool({ name: "synthesize_verified_repairs", arguments: c.args });
    const wallMs = Date.now() - t0;
    if (res.isError) throw new Error(`${c.id}: ${res.content?.[0]?.text}`);
    const payload = JSON.parse(res.content[0].text);
    log(`[tool] status: Completed (${wallMs} ms wall) · kind=${payload.kind} · mode=${payload.mode}`);
    const caseReceipt = { id: c.id, domain: c.domain, args: c.args, wallMs, kind: payload.kind, mode: payload.mode, runs: [] };
    for (const run of payload.runs) {
      log(`  ${c.domain}${run.target ? ` · target ${run.target}` : ""}`);
      log(`  defect: ${run.defectVerdict}${run.defect?.mode === "bmc" ? ` (${run.defect.deadlock.deadlockKind})` : ""} -> ${run.verdict}`);
      log(`  MUS (${run.defect?.mus.clauses.length ?? 0}): ${(run.defect?.mus.clauses ?? []).map((m) => m.label).join(" ; ")}`);
      log(`  ${run.scopeSummary} · ${run.totalSolveMs} ms`);
      for (const cand of run.candidates) {
        const checks = cand.gate.checks.map((k) => k.actual).join(" / ");
        const replay = cand.replay ? ` · replay ${cand.replay.qualifies ? "qualifies" : "FAILS"} in ${cand.replay.engine}` : "";
        log(`   - [${cand.status}] ${cand.label} · checks ${checks}${replay}`);
        if (cand.patch) log(`       relevant: "${cand.patch.before}"\n              -> ${cand.patch.after ? `"${cand.patch.after}"` : "(removed)"}`);
        if (cand.status === "REJECTED_CHECK3") {
          const k3 = cand.gate.checks[2];
          if (k3.violatedMilestoneId) log(`       Check 3 bypass: milestone "${k3.violatedMilestoneId}" skipped in ${k3.witnessTrace?.length ?? 0} steps`);
          if (k3.divergentOutcomeIds?.length) log(`       Check 3 regression: ${k3.divergentOutcomeIds.length} other outcome(s) changed: ${k3.divergentOutcomeIds.join(", ")}`);
        }
        if (cand.status === "CERTIFIED" && cand.witnessInputs) log(`       qualifying interview: ${JSON.stringify(cand.witnessInputs)}`);
        if (cand.status === "CERTIFIED" && cand.witnessTrace) log(`       winning trace: ${cand.witnessTrace.map((s) => s.action).join(" -> ")}`);
      }
      log(`  best certified repair: ${run.certified?.label ?? "(none)"}`);
      caseReceipt.runs.push({
        target: run.target ?? null,
        defectVerdict: run.defectVerdict,
        verdict: run.verdict,
        musClauseIds: run.defect?.mus.clauseIds ?? [],
        scopeSummary: run.scopeSummary,
        totalSolveMs: run.totalSolveMs,
        gateCalls: run.gateCalls,
        best: run.certified?.label ?? null,
        candidates: run.candidates.map((cand) => ({
          label: cand.label,
          status: cand.status,
          verdict: cand.verdict,
          checks: cand.gate.checks.map((k) => k.actual),
          replay: cand.replay ? { engine: cand.replay.engine, qualifies: cand.replay.qualifies } : null,
          violatedMilestoneId: cand.gate.checks[2].violatedMilestoneId ?? null,
          divergentOutcomeCount: cand.gate.checks[2].divergentOutcomeIds?.length ?? 0,
          patch: cand.patch ?? null,
        })),
      });
    }
    receipt.cases.push(caseReceipt);
    log("");
  }

  await client.close();

  const byId = Object.fromEntries(receipt.cases.map((c) => [c.id, c.runs[0]]));
  const count = (run, s) => run.candidates.filter((x) => x.status === s).length;
  const who = byId["who-va-2022-v2.0-Id10304_a"];
  const whoId10334 = who.candidates.find((x) => x.label.startsWith("Id10334"));
  receipt.summary = {
    allDefectsCertified: receipt.cases.every((c) => c.runs.every((r) => r.verdict === "PROVEN_SAFE_SCOPED")),
    room1: { certified: count(byId["room1-softlock"], "CERTIFIED"), rejectedCheck3: count(byId["room1-softlock"], "REJECTED_CHECK3"), best: byId["room1-softlock"].best },
    room4: { certified: count(byId["room4-crumbling-bridge"], "CERTIFIED"), rejectedCheck3: count(byId["room4-crumbling-bridge"], "REJECTED_CHECK3"), best: byId["room4-crumbling-bridge"].best },
    whoId10304a: {
      certified: count(who, "CERTIFIED"),
      rejectedCheck3: count(who, "REJECTED_CHECK3"),
      id10334RelaxationStatus: whoId10334?.status ?? null,
      id10334RelaxationChangedOutcomes: whoId10334?.divergentOutcomeCount ?? null,
      replayEngine: who.candidates.find((x) => x.replay)?.replay.engine ?? null,
    },
    escrowV2: { certified: count(byId["escrow-v2-arbitration"], "CERTIFIED"), rejectedCheck3: count(byId["escrow-v2-arbitration"], "REJECTED_CHECK3"), best: byId["escrow-v2-arbitration"].best },
  };
  log("# Summary (from the responses above)");
  log(JSON.stringify(receipt.summary, null, 2));

  // Preserve hand-recorded kiro-cli session metadata if present in an existing receipt.
  if (fs.existsSync(receiptPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
      if (prev.transcripts && !receipt.transcripts) receipt.transcripts = prev.transcripts;
      if (prev.kiroCliSession && !receipt.kiroCliSession) receipt.kiroCliSession = prev.kiroCliSession;
    } catch {
      // ignore unreadable previous receipt
    }
  }

  fs.writeFileSync(logPath, lines.join("\n") + "\n", "utf8");
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  console.error(`\nWrote ${path.relative(root, logPath)} and ${path.relative(root, receiptPath)}`);
  process.exit(receipt.summary.allDefectsCertified ? 0 : 1);
}

main().catch((err) => {
  console.error("[record-repair-session]", err);
  process.exit(1);
});
