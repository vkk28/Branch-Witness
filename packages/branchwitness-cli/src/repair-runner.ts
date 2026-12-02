/**
 * Shared repair-synthesis runner for the CLI (`branchwitness repair`) and the MCP server
 * (`synthesize_verified_repairs`). Picks the adapter and concrete replay for each artifact kind:
 *  - dungeon room JSON -> CryptLock adapter, replay in the real tile-by-tile CryptEngine
 *  - escrow workflow JSON -> escrow reference adapter, replay in Core's IR interpreter
 *  - raw BMC StateWorkflowIR -> Core IR-level relaxations, IR interpreter replay
 *  - XForm .xml / .xlsx -> single-clause relevance edits, replay in milkway/rxeval Node WASM
 *  - triage flowchart JSON -> single-rule edits, replay in the flowchart interpreter
 */
import path from "node:path";
import {
  nodeRepairBackend,
  scanDagReachability,
  synthesizeVerifiedRepairs,
  type RepairSynthesisResult,
} from "@branchwitness/core";
import { CryptLockAdapter, type DungeonRoomSpec } from "@branchwitness/adapter-cryptlock";
import {
  createXFormAdapter,
  TriageFlowchartAdapter,
  xformReplayVerifier,
  type TriageFlowchartSpec,
  type XFormArtifact,
} from "@branchwitness/adapter-xform";
import { EscrowAdapter, type EscrowWorkflow } from "@branchwitness/custom-adapter";
import type { LoadedArtifact } from "./artifact-loader.js";
import { replayWitnessInRxEvalNode } from "./xform-replay.js";

export interface RepairRunOptions {
  /** DAG only: outcome to revive. Without it, the first `maxTargets` unreachable outcomes are repaired. */
  target?: string;
  maxTargets?: number;
  maxCandidates?: number;
  maxDepth?: number;
}

export interface RepairRun {
  target?: string;
  result: RepairSynthesisResult<unknown>;
}

/** Drops bulky artifact bodies (patched XML) and IRs from JSON output; verdicts and patch diffs stay. */
export function stripArtifacts(result: RepairSynthesisResult<unknown>) {
  const slim = (c: RepairSynthesisResult<unknown>["candidates"][number]) => {
    const { artifact, patchedIR: _ir, ...rest } = c;
    const a = artifact as Partial<XFormArtifact> | undefined;
    return a && "xml" in a ? { ...rest, patch: a.patch } : { ...rest, artifact };
  };
  return {
    ...result,
    candidates: result.candidates.map(slim),
    certified: result.certified ? slim(result.certified) : null,
  };
}

export async function synthesizeForArtifact(
  loaded: LoadedArtifact,
  targetOrOptions?: string | RepairRunOptions
): Promise<RepairRun[]> {
  const opts: RepairRunOptions =
    typeof targetOrOptions === "string" ? { target: targetOrOptions } : (targetOrOptions ?? {});
  const backend = nodeRepairBackend;
  const tuning = { maxCandidates: opts.maxCandidates, maxDepth: opts.maxDepth };

  if (loaded.ir.mode === "bmc") {
    const result =
      loaded.kind === "dungeon"
        ? await synthesizeVerifiedRepairs({ backend, adapter: CryptLockAdapter, artifact: loaded.raw as DungeonRoomSpec, ...tuning })
        : loaded.kind === "escrow"
          ? await synthesizeVerifiedRepairs({ backend, adapter: EscrowAdapter, artifact: loaded.raw as EscrowWorkflow, ...tuning })
          : await synthesizeVerifiedRepairs({ backend, ir: loaded.ir, ...tuning });
    return [{ result: result as RepairSynthesisResult<unknown> }];
  }

  const targets = opts.target
    ? [opts.target]
    : (await scanDagReachability(loaded.ir)).unreachable.map((u) => u.outcomeId).slice(0, opts.maxTargets ?? 5);
  const runs: RepairRun[] = [];
  for (const t of targets) {
    let result: RepairSynthesisResult<unknown>;
    if (loaded.kind === "xform") {
      const artifact: XFormArtifact = { id: path.basename(loaded.path), xml: loaded.xml! };
      result = await synthesizeVerifiedRepairs({
        backend,
        adapter: createXFormAdapter(replayWitnessInRxEvalNode),
        artifact,
        targetOutcomeId: t,
        replayCandidate: xformReplayVerifier(replayWitnessInRxEvalNode),
        ...tuning,
      });
    } else if (loaded.kind === "flowchart") {
      result = await synthesizeVerifiedRepairs({
        backend,
        adapter: TriageFlowchartAdapter,
        artifact: loaded.raw as TriageFlowchartSpec,
        targetOutcomeId: t,
        ...tuning,
      });
    } else {
      result = await synthesizeVerifiedRepairs({ backend, ir: loaded.ir, targetOutcomeId: t, ...tuning });
    }
    runs.push({ target: t, result });
  }
  return runs;
}
