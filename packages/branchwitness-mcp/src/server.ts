#!/usr/bin/env node
/**
 * BranchWitness MCP Server (`@branchwitness/mcp`)
 *
 * Exposes 6 deterministic Z3 formal verification tools over stdio MCP to
 * Kiro IDE, Kiro CLI V3, and Kiro Crew:
 *   1. compile_ears_or_bugfix_spec
 *   2. discover_divergences
 *   3. check_deadlocks_and_mus
 *   4. replay_witness
 *   5. verify_repair_gate
 *   6. synthesize_verified_repairs
 */

import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  checkBmcDeadlocksAndMus,
  checkDagReachabilityAndMus,
  compileEarsOrBugfixSpec,
  discoverDagDivergences,
  disposeZ3,
  replayBmcActions,
  verifyRepairGate,
  type StateWorkflowIR,
} from "@branchwitness/core";
import {
  qualifyingExitState,
  replayCryptLockSteps,
  type DungeonRoomSpec,
} from "@branchwitness/adapter-cryptlock";
import { parseXFormXml, xformWitnessAnswers } from "@branchwitness/adapter-xform";
import {
  compileDungeonSpecToIR,
  compileXFormXml,
  loadArtifactToIR,
  loadRxEvalNode,
  RXEVAL_ENGINE_LABEL,
  stripArtifacts,
  synthesizeForArtifact,
} from "@branchwitness/cli";

const server = new McpServer({
  name: "branchwitness-mcp",
  version: "4.0.0",
});

/** Serializes concurrent MCP calls touching the shared Z3 WASM Context. */
let z3Queue: Promise<unknown> = Promise.resolve();
function withZ3Lock<T>(fn: () => Promise<T>): Promise<T> {
  const next = z3Queue.then(fn, fn);
  z3Queue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

// ---------- Real XForm replay via milkway/rxeval WASM (Node build, loaded by @branchwitness/cli) ----------

interface XFormBindIndex {
  /** Short field name -> every full nodeset path ending in that name. */
  byShortName: Map<string, string[]>;
  /** Full nodeset paths whose bind carries a `calculate` expression. */
  calculated: Set<string>;
  allPaths: Set<string>;
}

function indexXFormBinds(xml: string): XFormBindIndex {
  const byShortName = new Map<string, string[]>();
  const calculated = new Set<string>();
  const allPaths = new Set<string>();
  for (const m of xml.matchAll(/<bind\b([^>]*)>/g)) {
    const attrs = m[1];
    const nodeset = /\bnodeset="([^"]+)"/.exec(attrs)?.[1];
    if (!nodeset) continue;
    allPaths.add(nodeset);
    if (/\bcalculate="/.test(attrs)) calculated.add(nodeset);
    const short = nodeset.split("/").pop() ?? nodeset;
    const list = byShortName.get(short) ?? [];
    if (!list.includes(nodeset)) list.push(nodeset);
    byShortName.set(short, list);
  }
  return { byShortName, calculated, allPaths };
}

type XFormReplayStep = { label: string; sets: Record<string, string> };

/**
 * Accepts a witness map `{ field: value }` or an array of `{ label?, sets }` steps. select_multiple
 * option Booleans from a Z3 witness (`question#option: true`) become one space-separated answer;
 * options that cannot be named (outside a dynamic choice list) are reported in `unresolved`.
 */
function normalizeXFormSteps(parsed: unknown, xml: string, unresolved: Array<{ field: string; reason: string }>): XFormReplayStep[] {
  const summary = parseXFormXml(xml);
  const toSets = (obj: Record<string, unknown>) => {
    const scalar = Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, typeof v === "boolean" || typeof v === "number" ? v : String(v)])
    );
    const { answers, unresolved: missing } = xformWitnessAnswers(scalar, summary);
    for (const m of missing) unresolved.push({ field: m, reason: "select_multiple answer has no real choice value" });
    return Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, String(v)]));
  };
  if (Array.isArray(parsed)) {
    return parsed.map((s, i) => {
      if (!s || typeof s !== "object" || typeof (s as { sets?: unknown }).sets !== "object") {
        throw new Error(`XForm replay step ${i} must be an object with a "sets" map.`);
      }
      const step = s as { label?: unknown; sets: Record<string, unknown> };
      return { label: typeof step.label === "string" ? step.label : `step ${i}`, sets: toSets(step.sets) };
    });
  }
  if (parsed && typeof parsed === "object") {
    return [{ label: "witness", sets: toSets(parsed as Record<string, unknown>) }];
  }
  throw new Error("XForm stepsJson must be a { field: value } witness map or an array of { label, sets } steps.");
}

function replayXFormWithRxEval(opts: {
  artifactPath: string;
  xml: string;
  parsedSteps: unknown;
  targetOutcomeId?: string;
  watchFields?: string[];
}) {
  const rx = loadRxEvalNode();
  const index = indexXFormBinds(opts.xml);
  const unresolved: Array<{ field: string; reason: string }> = [];

  const resolve = (field: string): string | null => {
    if (field.startsWith("/")) {
      if (index.allPaths.has(field)) return field;
      unresolved.push({ field, reason: "no <bind> with this nodeset" });
      return null;
    }
    const candidates = index.byShortName.get(field) ?? [];
    if (candidates.length === 1) return candidates[0];
    unresolved.push({
      field,
      reason: candidates.length === 0 ? "no <bind> ending in this name" : `ambiguous: ${candidates.join(", ")}`,
    });
    return null;
  };

  const steps = normalizeXFormSteps(opts.parsedSteps, opts.xml, unresolved);
  // Keys are reported back using the caller's own field names.
  const nameToPath = new Map<string, string>();
  const calculatedRequests: Array<{ field: string; path: string; requested: string }> = [];
  const rxSteps = steps.map((step) => {
    const sets: Record<string, string> = {};
    for (const [field, value] of Object.entries(step.sets)) {
      const p = resolve(field);
      if (!p) continue;
      nameToPath.set(field, p);
      if (index.calculated.has(p)) {
        // Calculated binds are recomputed by the engine; check them instead of overwriting.
        calculatedRequests.push({ field, path: p, requested: value });
      } else {
        sets[p] = value;
      }
    }
    return { label: step.label, sets };
  });

  for (const field of [...(opts.watchFields ?? []), ...(opts.targetOutcomeId ? [opts.targetOutcomeId] : [])]) {
    const p = resolve(field);
    if (p) nameToPath.set(field, p);
  }

  const t0 = performance.now();
  const raw = rx.replay_sequence_json(
    opts.xml,
    JSON.stringify(rxSteps),
    JSON.stringify([...new Set(nameToPath.values())])
  );
  const elapsedMs = +(performance.now() - t0).toFixed(2);
  const rows = JSON.parse(raw) as Array<{
    step_index: number;
    label: string;
    values: Record<string, string>;
    relevant: Record<string, boolean>;
    failed_count?: number;
  }>;

  const project = (row: (typeof rows)[number]) => {
    const relevant: Record<string, boolean> = {};
    const values: Record<string, string> = {};
    for (const [field, p] of nameToPath) {
      relevant[field] = Boolean(row.relevant[p]);
      values[field] = row.values[p] ?? "";
    }
    return { relevant, values };
  };

  const stepResults = rows.map((row) => ({
    stepIndex: row.step_index,
    label: row.label,
    failedCount: row.failed_count ?? 0,
    ...project(row),
  }));
  const final = stepResults[stepResults.length - 1] ?? { relevant: {}, values: {}, failedCount: 0 };
  const inputFields = new Set(steps.flatMap((s) => Object.keys(s.sets)));
  // Inputs the engine evaluated as non-relevant: their answers would be blank in an ODK submission,
  // so any relevance that depends on them is not a genuine qualifying path.
  const nonRelevantInputs = [...inputFields].filter(
    (f) => nameToPath.has(f) && final.relevant[f] === false
  );
  const calculatedFields = calculatedRequests.map((c) => ({
    field: c.field,
    requested: c.requested,
    evaluated: final.values[c.field] ?? "",
    matches: (final.values[c.field] ?? "") === c.requested,
  }));
  const failedCount = stepResults.reduce((n, s) => n + s.failedCount, 0);
  const valid = unresolved.length === 0 && failedCount === 0;
  const targetRelevant = opts.targetOutcomeId ? (final.relevant[opts.targetOutcomeId] ?? null) : null;

  return {
    artifact: opts.artifactPath,
    kind: "xform",
    engine: RXEVAL_ENGINE_LABEL,
    engineVersion: rx.rxeval_version(),
    /** The replay ran: every field resolved and the engine reported no failed evaluations. */
    valid,
    /**
     * The witness is a genuine qualifying path in the real engine: the target is relevant, every answered
     * input is itself relevant, and every requested calculated value matches what the engine computed.
     */
    qualifies:
      opts.targetOutcomeId !== undefined
        ? valid &&
          targetRelevant === true &&
          nonRelevantInputs.length === 0 &&
          calculatedFields.every((c) => c.matches)
        : null,
    replayedSteps: stepResults.length,
    elapsedMs,
    target: opts.targetOutcomeId ? { id: opts.targetOutcomeId, relevant: targetRelevant } : undefined,
    allInputsRelevant: nonRelevantInputs.length === 0,
    nonRelevantInputs,
    calculatedFields,
    unresolvedFields: unresolved,
    resolvedPaths: Object.fromEntries(nameToPath),
    relevant: final.relevant,
    values: final.values,
    steps: stepResults,
  };
}

function resolveIR(opts: {
  artifactPath?: string;
  inlineJson?: string;
  inlineXml?: string;
}): StateWorkflowIR {
  if (opts.artifactPath) {
    return loadArtifactToIR(opts.artifactPath).ir;
  }
  if (opts.inlineXml) {
    return compileXFormXml(opts.inlineXml, "inline_xform");
  }
  if (opts.inlineJson) {
    const parsed = JSON.parse(opts.inlineJson);
    if ((parsed.mode === "dag" || parsed.mode === "bmc") && Array.isArray(parsed.vars)) {
      return parsed as StateWorkflowIR;
    }
    if (typeof parsed.width === "number" && Array.isArray(parsed.tiles)) {
      return compileDungeonSpecToIR(parsed);
    }
  }
  throw new Error("Provide one of artifactPath, inlineJson, or inlineXml.");
}

// Tool 1: compile_ears_or_bugfix_spec
server.tool(
  "compile_ears_or_bugfix_spec",
  "Compiles a Kiro 2026 bugfix.md (Current / Expected / Unchanged Behavior) or EARS requirements.md spec into structured 3-Check Z3 Repair Gate obligations.",
  {
    specPath: z.string().optional().describe("Path to bugfix.md or requirements.md"),
    specMarkdown: z.string().optional().describe("Inline markdown contents if specPath is omitted"),
  },
  async ({ specPath, specMarkdown }) => {
    const content = specPath ? fs.readFileSync(path.resolve(specPath), "utf8") : (specMarkdown ?? "");
    const compiled = compileEarsOrBugfixSpec(content);
    return {
      content: [{ type: "text", text: JSON.stringify(compiled, null, 2) }],
    };
  }
);

// Tool 2: discover_divergences
server.tool(
  "discover_divergences",
  "Blind differential discovery (zero target hints) between two versions of a DAG workflow / XLSForm (.xlsx, .xml, or StateWorkflowIR JSON). Pinpoints behavioral regressions, deadlocked fields, and deletion-minimal MUS cores.",
  {
    beforePath: z.string().describe("Path to baseline artifact (.xlsx, .xml, or .ir.json)"),
    afterPath: z.string().describe("Path to updated artifact (.xlsx, .xml, or .ir.json)"),
    allowedOutcomeIds: z.array(z.string()).optional().describe("Optional list of allowlisted outcome IDs"),
  },
  async ({ beforePath, afterPath, allowedOutcomeIds }) => {
    const result = await withZ3Lock(async () => {
      const before = loadArtifactToIR(beforePath);
      const after = loadArtifactToIR(afterPath);
      return discoverDagDivergences(before.ir, after.ir, { allowedOutcomeIds });
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// Tool 3: check_deadlocks_and_mus
server.tool(
  "check_deadlocks_and_mus",
  "Checks reachability and reachable soft-lock traps on a bounded state workflow / CryptLock dungeon JSON or DAG outcome, extracting a deletion-minimal MUS over conflicting clauses.",
  {
    artifactPath: z.string().optional().describe("Path to dungeon room JSON, XForm XML/XLSX, or StateWorkflowIR JSON"),
    inlineJson: z.string().optional().describe("Inline dungeon JSON or StateWorkflowIR JSON"),
    outcomeId: z.string().optional().describe("Target outcome ID when checking a DAG artifact"),
  },
  async ({ artifactPath, inlineJson, outcomeId }) => {
    const result = await withZ3Lock(async () => {
      const ir = resolveIR({ artifactPath, inlineJson });
      return ir.mode === "bmc"
        ? checkBmcDeadlocksAndMus(ir)
        : checkDagReachabilityAndMus(ir, outcomeId ?? ir.outcomes[0]?.id ?? "");
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

function replayBmcTrace(ir: StateWorkflowIR, artifactPath: string, kind: string, parsedSteps: unknown) {
  const actions: string[] = Array.isArray(parsedSteps)
    ? parsedSteps.map((s) => (typeof s === "string" ? s : String((s as { action?: unknown })?.action ?? "")))
    : [];
  const r = replayBmcActions(ir, actions);
  return {
    artifact: artifactPath,
    kind,
    guardsChecked: true,
    replayedSteps: r.steps.length,
    valid: r.valid,
    goalReached: r.goalReached,
    milestones: r.milestones,
    finalState: r.finalState,
    steps: r.steps,
    actions,
  };
}

/**
 * Real 2D CryptEngine replay: expands every macro action into exact tile-by-tile moves and
 * applies each cardinal step in the same engine the browser game uses (walls, one-way gates,
 * collapsing bridges, locked gates, item pickups).
 */
function replayDungeonInCryptEngine(room: DungeonRoomSpec, actions: string[]) {
  const trace = replayCryptLockSteps(
    room,
    actions.map((action) => ({ action, targetCoord: { x: 0, y: 0 } }))
  );
  const exitState = qualifyingExitState(room, trace);
  const final = exitState ?? trace.finalState;
  return {
    engine: "CryptEngine (tile-by-tile)",
    valid: trace.valid,
    reachedExit: final.reachedExit,
    milestonesHeld: exitState !== null,
    finalState: final,
    tileMoves: Math.max(0, trace.allTilePositions.length - 1),
    elapsedMs: trace.elapsedMs,
    steps: trace.steps.map((s) => ({
      action: s.action,
      from: s.from,
      to: s.to,
      tiles: s.pathTiles.length,
      event: s.event,
    })),
  };
}

// Tool 4: replay_witness
server.tool(
  "replay_witness",
  "Concretely replays a synthesized witness trajectory or input assignment outside the solver. BMC workflows (dungeon rooms, escrow, raw IR) check every transition guard and evaluate all state updates step-by-step (reporting goalReached and milestone satisfaction); dungeon rooms are ALSO replayed tile-by-tile in the real 2D CryptEngine (`engineReplay`, with `enginesAgree`). XForm XML/XLSX witnesses are evaluated in the real milkway/rxeval 0.1.2 WASM engine, returning evaluated relevance and values.",
  {
    artifactPath: z.string().describe("Path to dungeon room JSON, escrow workflow JSON, BMC StateWorkflowIR JSON, or XForm XML/XLSX"),
    stepsJson: z
      .string()
      .describe(
        "Dungeon/escrow/BMC: JSON array of macro actions. XForm: { field: value } witness map or array of { label, sets } steps; fields may be short names (Id10013) or full nodeset paths."
      ),
    targetOutcomeId: z.string().optional().describe("XForm only: field whose evaluated relevance is reported as `target`"),
    watchFields: z.array(z.string()).optional().describe("XForm only: extra fields to report relevance and values for"),
  },
  async ({ artifactPath, stepsJson, targetOutcomeId, watchFields }) => {
    const loaded = loadArtifactToIR(artifactPath);
    const parsedSteps = JSON.parse(stepsJson);

    if (loaded.ir.mode === "bmc") {
      const guardReplay = replayBmcTrace(loaded.ir, loaded.path, loaded.kind, parsedSteps);
      const result =
        loaded.kind === "dungeon"
          ? (() => {
              const engineReplay = replayDungeonInCryptEngine(loaded.raw as DungeonRoomSpec, guardReplay.actions);
              return {
                ...guardReplay,
                engineReplay,
                enginesAgree:
                  guardReplay.valid === engineReplay.valid && guardReplay.goalReached === engineReplay.reachedExit,
              };
            })()
          : guardReplay;
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }

    if (loaded.kind === "xform") {
      const xml = loaded.xml ?? fs.readFileSync(path.resolve(artifactPath), "utf8");
      const result = replayXFormWithRxEval({
        artifactPath: loaded.path,
        xml,
        parsedSteps,
        targetOutcomeId,
        watchFields,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }

    throw new Error(
      `replay_witness supports dungeon rooms, escrow workflows, BMC StateWorkflowIR JSON, and XForm XML/XLSX artifacts; got kind "${loaded.kind}".`
    );
  }
);

// Tool 5: verify_repair_gate
server.tool(
  "verify_repair_gate",
  "Runs the Non-Vacuous 3-Check Z3 Repair Gate: Check 1 (UNSAT defect gone), Check 2 (SAT target reachable), Check 3 (UNSAT anti-cheat / unchanged behavior preserved). Catches naive door-deleting cheats and unintended clinical regressions.",
  {
    mode: z.enum(["bmc", "dag"]).describe("Verification mode: 'bmc' for dungeon/state-machine rooms, 'dag' for XLSForm/WHO VA patches"),
    patchedPath: z.string().describe("Path to patched room JSON or patched XForm XML/XLSX"),
    baselinePath: z.string().optional().describe("Required for 'dag' mode: baseline XForm XML/XLSX to verify all other outcomes stay unchanged"),
    targetOutcomeId: z.string().optional().describe("Required for 'dag' mode: outcome ID being repaired (e.g. 'Id10304_a')"),
    allowedChangedOutcomes: z.array(z.string()).optional().describe("Optional allowlisted changed outcome IDs in 'dag' mode"),
  },
  async ({ mode, patchedPath, baselinePath, targetOutcomeId, allowedChangedOutcomes }) => {
    const result = await withZ3Lock(async () => {
      const patched = loadArtifactToIR(patchedPath);
      if (mode === "bmc") {
        return verifyRepairGate({ mode: "bmc", patchedIR: patched.ir });
      }
      if (!baselinePath || !targetOutcomeId) {
        throw new Error("DAG repair gate requires baselinePath and targetOutcomeId.");
      }
      const baseline = loadArtifactToIR(baselinePath);
      return verifyRepairGate({
        mode: "dag",
        baselineIR: baseline.ir,
        patchedIR: patched.ir,
        targetOutcomeId,
        allowedChangedOutcomes,
      });
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// Tool 6: synthesize_verified_repairs
server.tool(
  "synthesize_verified_repairs",
  "MUS-guided repair synthesis: extracts the deletion-minimal MUS of a defect, turns each MUS clause into candidate edits (adapter-level for dungeon rooms, XForms, triage flowcharts and escrow workflows; IR-level relaxations for raw BMC IR), runs EVERY candidate through the 3-Check Repair Gate (UNSAT / SAT / UNSAT), and replays survivors concretely (CryptEngine tile-by-tile, milkway/rxeval 0.1.2 WASM, flowchart interpreter, or Core's IR interpreter). Only candidates passing all three checks AND the replay are CERTIFIED; candidates that bypass a protected milestone or change other outcomes are reported as REJECTED_CHECK3. Read-only: proposes patches, never writes files.",
  {
    artifactPath: z
      .string()
      .describe("Dungeon room JSON, escrow workflow JSON, triage flowchart JSON, BMC StateWorkflowIR JSON, or XForm .xml/.xlsx"),
    targetOutcomeId: z
      .string()
      .optional()
      .describe("DAG artifacts (XForm / flowchart): the unreachable outcome to revive, e.g. 'Id10304_a'. Omit to repair the first unreachable outcomes found by a scan."),
    maxTargets: z.number().int().min(1).max(10).optional().describe("DAG without targetOutcomeId: how many unreachable outcomes to repair (default 3)"),
    maxCandidates: z.number().int().min(1).max(16).optional().describe("Candidates gate-checked per search level (default 8)"),
    maxDepth: z.number().int().min(1).max(3).optional().describe("Maximum chained edits per candidate (default 2)"),
  },
  async ({ artifactPath, targetOutcomeId, maxTargets, maxCandidates, maxDepth }) => {
    const runs = await withZ3Lock(async () => {
      const loaded = loadArtifactToIR(artifactPath);
      const results = await synthesizeForArtifact(loaded, {
        target: targetOutcomeId,
        maxTargets: maxTargets ?? 3,
        maxCandidates,
        maxDepth,
      });
      return { loaded, results };
    });
    const payload = {
      artifact: runs.loaded.path,
      kind: runs.loaded.kind,
      mode: runs.loaded.ir.mode,
      runs: runs.results.map((r) => ({
        target: r.target,
        summary: {
          defectFound: r.result.defectFound,
          defectVerdict: r.result.defectVerdict,
          verdict: r.result.verdict,
          certified: r.result.candidates.filter((c) => c.status === "CERTIFIED").length,
          rejectedCheck3: r.result.candidates.filter((c) => c.status === "REJECTED_CHECK3").length,
          gateCalls: r.result.gateCalls,
          best: r.result.certified?.label ?? null,
        },
        ...stripArtifacts(r.result),
      })),
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    };
  }
);

async function shutdown() {
  await disposeZ3();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const transport = new StdioServerTransport();
await server.connect(transport);
