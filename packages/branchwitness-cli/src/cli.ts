#!/usr/bin/env node
/**
 * BranchWitness CLI (`branchwitness diff | scan | check | gate | repair | compile-spec`)
 *
 * Always invokes `disposeZ3()` (calling Z3 `killThreads`) in `finally` so
 * Emscripten worker pthreads never hang CI or Kiro `Stop` / `AgentStop` hooks.
 */

import fs from "node:fs";
import {
  checkBmcDeadlocksAndMus,
  checkDagReachabilityAndMus,
  compileEarsOrBugfixSpec,
  discoverDagDivergences,
  disposeZ3,
  scanDagReachability,
  verifyRepairGate,
} from "@branchwitness/core";
import type { DungeonRoomSpec } from "@branchwitness/adapter-cryptlock";
import type { TriageFlowchartSpec, XFormArtifact } from "@branchwitness/adapter-xform";
import { loadArtifactToIR } from "./artifact-loader.js";
import { buildPrReport, wrapPrComment } from "./pr-report.js";
import { runPrVerify } from "./pr-verify.js";
import { stripArtifacts, synthesizeForArtifact, writeVerifiedXlsx } from "./repair-runner.js";

function getFlagValue(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function positionalArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      if (["--mode", "--baseline", "--patched", "--target", "--outcome", "--allow", "--out", "--write", "--base", "--head", "--path", "--max-repairs"].includes(a)) {
        i++;
      }
      continue;
    }
    out.push(a);
  }
  return out;
}

function printHelp() {
  console.log(`BranchWitness v4.0 CLI — Client-Side Z3 Formal Verification

Usage:
  branchwitness diff <before> <after> [--allow <outcomeId>] [--json] [--out <file>]
  branchwitness scan <form.xml|xlsx> [--json] [--out <file>]     (questions that can never be asked)
  branchwitness check <artifact> [--outcome <outcomeId>] [--json] [--out <file>]
  branchwitness gate --mode bmc <patchedRoom.json> [--json] [--out <file>]
  branchwitness gate --mode dag --baseline <before.xml|xlsx> --patched <after.xml|xlsx> --target <outcomeId> [--allow <id>] [--json] [--out <file>]
  branchwitness repair <artifact> [--target <outcomeId>] [--write <file>] [--json] [--out <file>]
                                   (MUS-guided repair synthesis: each candidate must pass the 3-check
                                    gate AND replay concretely; --write saves the best certified repair.
                                    --write out.xlsx on an .xlsx input rewrites only the edited relevant
                                    cell, recompiles it with rxform, re-runs the gate and the replay)
  branchwitness pr-report --head <form> [--base <form>] [--path <repo path>] [--max-repairs N] [--out <file.md>]
                                   (Markdown PR report: SHA-256, blind diff + MUS, rxeval replay, scan,
                                    For Owner Review candidate patches; exit 2 when the head adds dead questions)
  branchwitness pr-verify          (CI / GitHub Action: every .xlsx / .xml changed between $BASE_SHA and
                                    $HEAD_SHA, one PR comment; env FAIL_ON_REGRESSION, POST_COMMENT, MAX_FORMS)
  branchwitness compile-spec <spec.md> [--json]
Artifacts: .xml / .xlsx XForms, CryptLock room JSON, triage flowchart JSON ({ nodes }),
           escrow workflow JSON ({ id, version, refund, receipt }), or raw StateWorkflowIR JSON.

Exit Codes:
  0  Verification passed / PROVEN_SAFE_SCOPED / INTENDED_CHANGE
  2  Defect, soft-lock, or anti-cheat repair gate violation (fail-closed for Kiro hooks)
  1  Usage or runtime error`);
}

async function run(): Promise<number> {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === "-h" || cmd === "--help") {
    printHelp();
    return 0;
  }

  const jsonMode = hasFlag(rest, "--json");
  const outFile = getFlagValue(rest, "--out");
  const emit = (payload: unknown, humanText: string) => {
    const jsonStr = JSON.stringify(payload, null, 2);
    if (outFile) fs.writeFileSync(outFile, jsonStr + "\n", "utf8");
    if (jsonMode) console.log(jsonStr);
    else console.log(humanText);
  };

  if (cmd === "compile-spec") {
    const pos = positionalArgs(rest);
    if (!pos[0]) throw new Error("Missing <spec.md> path");
    const md = fs.readFileSync(pos[0], "utf8");
    const compiled = compileEarsOrBugfixSpec(md);
    emit(compiled, `${compiled.summary}\nProtected: ${compiled.protectedIdentifiers.join(", ") || "(none)"}`);
    return 0;
  }

  if (cmd === "diff") {
    const pos = positionalArgs(rest);
    if (pos.length < 2) throw new Error("Usage: branchwitness diff <before> <after>");
    const allow = getFlagValue(rest, "--allow");
    const before = loadArtifactToIR(pos[0]);
    const after = loadArtifactToIR(pos[1]);
    const result = await discoverDagDivergences(before.ir, after.ir, {
      allowedOutcomeIds: allow ? allow.split(",").map((s) => s.trim()) : [],
    });

    const lines = [
      `[BranchWitness Diff] Verdict: ${result.verdict} (${result.totalSolveMs} ms)`,
      `  Outcomes checked: ${result.totalOutcomesChecked} | Proven unchanged: ${result.provenUnchangedCount} | Divergences: ${result.divergences.length}`,
      ...result.divergences.map(
        (d) =>
          `  - ${d.outcomeId} [${d.verdict}] (${d.kind}): MUS=${d.musAfter?.clauses.map((c) => c.label).join(" ; ") ?? "n/a"}`
      ),
    ];
    emit(result, lines.join("\n"));
    return result.verdict === "PROVEN_SAFE_SCOPED" || result.verdict === "INTENDED_CHANGE" ? 0 : 2;
  }

  if (cmd === "scan") {
    const pos = positionalArgs(rest);
    if (!pos[0]) throw new Error("Usage: branchwitness scan <form.xml|xlsx>");
    const loaded = loadArtifactToIR(pos[0]);
    if (loaded.ir.mode !== "dag") throw new Error("scan supports DAG artifacts (XForm / XLSForm / flowchart) only");
    const result = await scanDagReachability(loaded.ir);
    const lines = [
      `[BranchWitness Scan] ${loaded.ir.id} -> ${result.verdict} (${result.totalSolveMs} ms)`,
      `  Outcomes checked: ${result.totalOutcomesChecked} | Reachable: ${result.reachableCount} | Unreachable: ${result.unreachable.length} | Unknown: ${result.unknown.length}`,
      ...result.unreachable.flatMap((u) => [
        `  - ${u.outcomeId}${u.label ? ` "${u.label}"` : ""}`,
        ...(u.mus?.clauses ?? []).map((c, i) => `      ${i + 1}. ${c.label}`),
      ]),
    ];
    emit(result, lines.join("\n"));
    return result.verdict === "PROVEN_SAFE_SCOPED" ? 0 : 2;
  }

  if (cmd === "check") {
    const pos = positionalArgs(rest);
    if (!pos[0]) throw new Error("Usage: branchwitness check <artifact> [--outcome <id>]");
    const loaded = loadArtifactToIR(pos[0]);
    if (loaded.ir.mode === "bmc") {
      const result = await checkBmcDeadlocksAndMus(loaded.ir);
      const lines = [
        `[BranchWitness Check] ${loaded.ir.id} -> ${result.verdict} (${result.deadlockKind}) in ${result.solveMs} ms`,
        `  Goal reachable: ${result.goalReachable} | Horizon K=${result.horizon} | CEGAR=${result.cegarIterations}`,
        ...(result.trapTrace ? [`  Trap trace: ${result.trapTrace.map((s) => s.action).join(" -> ")}`] : []),
        ...(result.mus
          ? [`  Deletion-minimal MUS (${result.mus.clauses.length} clauses):`, ...result.mus.clauses.map((c, i) => `    ${i + 1}. ${c.label}`)]
          : []),
      ];
      emit(result, lines.join("\n"));
      return result.verdict === "PROVEN_SAFE_SCOPED" ? 0 : 2;
    } else {
      const outcomeId = getFlagValue(rest, "--outcome") ?? loaded.ir.outcomes[0]?.id;
      if (!outcomeId) throw new Error("No outcomes found in DAG artifact");
      const result = await checkDagReachabilityAndMus(loaded.ir, outcomeId);
      const lines = [
        `[BranchWitness Check] ${loaded.ir.id}:${outcomeId} -> ${result.verdict} (${result.status}) in ${result.solveMs} ms`,
        ...(result.mus
          ? [`  Deletion-minimal MUS (${result.mus.clauses.length} clauses):`, ...result.mus.clauses.map((c, i) => `    ${i + 1}. ${c.label}`)]
          : []),
      ];
      emit(result, lines.join("\n"));
      return result.verdict === "PROVEN_SAFE_SCOPED" ? 0 : 2;
    }
  }

  if (cmd === "gate") {
    const mode = getFlagValue(rest, "--mode") ?? "bmc";
    if (mode === "bmc") {
      const pos = positionalArgs(rest);
      const targetFile = getFlagValue(rest, "--patched") ?? pos[0];
      if (!targetFile) throw new Error("Usage: branchwitness gate --mode bmc <patchedRoom.json>");
      const loaded = loadArtifactToIR(targetFile);
      const result = await verifyRepairGate({ mode: "bmc", patchedIR: loaded.ir });
      const lines = [
        `[BranchWitness 3-Check Repair Gate] ${result.passed ? "PASSED" : "REJECTED"} (${result.verdict}) in ${result.totalSolveMs} ms`,
        ...result.checks.map(
          (c) => `  Check ${c.checkNumber} [${c.passed ? "PASS" : "FAIL"}] (${c.actual}, expected ${c.expected}): ${c.detail}`
        ),
      ];
      emit(result, lines.join("\n"));
      return result.passed ? 0 : 2;
    } else {
      const basePath = getFlagValue(rest, "--baseline");
      const patchedPath = getFlagValue(rest, "--patched");
      const targetId = getFlagValue(rest, "--target");
      const allow = getFlagValue(rest, "--allow");
      if (!basePath || !patchedPath || !targetId) {
        throw new Error("Usage: branchwitness gate --mode dag --baseline <file> --patched <file> --target <outcomeId>");
      }
      const baseline = loadArtifactToIR(basePath);
      const patched = loadArtifactToIR(patchedPath);
      const result = await verifyRepairGate({
        mode: "dag",
        baselineIR: baseline.ir,
        patchedIR: patched.ir,
        targetOutcomeId: targetId,
        allowedChangedOutcomes: allow ? allow.split(",").map((s) => s.trim()) : [targetId],
      });
      const lines = [
        `[BranchWitness 3-Check Repair Gate] ${result.passed ? "PASSED" : "REJECTED"} (${result.verdict}) in ${result.totalSolveMs} ms`,
        ...result.checks.map(
          (c) => `  Check ${c.checkNumber} [${c.passed ? "PASS" : "FAIL"}] (${c.actual}, expected ${c.expected}): ${c.detail}`
        ),
      ];
      emit(result, lines.join("\n"));
      return result.passed ? 0 : 2;
    }
  }

  if (cmd === "pr-verify") {
    // Every changed form between BASE_SHA and HEAD_SHA (env); see pr-verify.ts and action.yml.
    return (await runPrVerify()).exitCode;
  }

  if (cmd === "pr-report") {
    const headPath = getFlagValue(rest, "--head");
    if (!headPath) throw new Error("Usage: branchwitness pr-report --head <form> [--base <form>] [--path <repo path>]");
    const res = await buildPrReport({
      headPath,
      basePath: getFlagValue(rest, "--base"),
      displayPath: getFlagValue(rest, "--path") ?? headPath,
      maxRepairs: Number(getFlagValue(rest, "--max-repairs") ?? 3),
    });
    const md = hasFlag(rest, "--section") ? res.markdown : wrapPrComment([res.markdown], {});
    if (outFile) fs.writeFileSync(outFile, md, "utf8");
    if (jsonMode) {
      console.log(
        JSON.stringify(
          { regression: res.regression, newlyUnreachable: res.newlyUnreachable, diffVerdict: res.diff?.verdict ?? null, scanVerdict: res.scan.verdict },
          null,
          2
        )
      );
    } else if (!outFile) {
      console.log(md);
    }
    return res.regression ? 2 : 0;
  }
  if (cmd === "repair") {
    const pos = positionalArgs(rest);
    if (!pos[0]) throw new Error("Usage: branchwitness repair <artifact> [--target <outcomeId>] [--write <file>]");
    const loaded = loadArtifactToIR(pos[0]);
    const runs = await synthesizeForArtifact(loaded, getFlagValue(rest, "--target"));
    const writeTo = getFlagValue(rest, "--write");
    const lines: string[] = [];
    for (const { target, result } of runs) {
      lines.push(
        `[BranchWitness Repair] ${loaded.ir.id}${target ? `:${target}` : ""} -> ${result.verdict} (${result.totalSolveMs} ms)`,
        `  ${result.scopeSummary}`
      );
      if (result.defect) lines.push(`  Defect MUS: ${result.defect.mus.clauses.map((c) => c.label).join(" ; ") || "(none)"}`);
      for (const c of result.candidates) {
        lines.push(
          `  - [${c.status}] ${c.label} (cost ${c.cost}) checks ${c.gate.checks.map((k) => k.actual).join("/")}` +
            (c.replay ? ` · replay ${c.replay.qualifies ? "qualifies" : "FAILS"} in ${c.replay.engine}` : "")
        );
      }
      if (result.certified) lines.push(`  Best certified repair: ${result.certified.label}`);
    }
    if (writeTo) {
      const best = runs.find((r) => r.result.certified)?.result.certified;
      if (!best) throw new Error("--write: no certified repair to write");
      const art = best.artifact as XFormArtifact | DungeonRoomSpec | TriageFlowchartSpec | undefined;
      if (writeTo.toLowerCase().endsWith(".xlsx")) {
        // Surgical one-cell workbook edit, accepted only after the round-trip checks pass.
        const run = runs.find((r) => r.result.certified)!;
        const res = await writeVerifiedXlsx(loaded, run.result, run.target!, writeTo);
        lines.push(...res.lines);
        if (!res.ok) {
          emit(runs.map((r) => ({ target: r.target, ...stripArtifacts(r.result) })), lines.join("\n"));
          return 2;
        }
      } else {
        const text =
          art && "xml" in art ? art.xml : JSON.stringify(art ?? best.patchedIR, null, 2) + "\n";
        fs.writeFileSync(writeTo, text, "utf8");
        lines.push(`  Wrote certified repair to ${writeTo}`);
      }
    }
    emit(
      runs.map((r) => ({ target: r.target, ...stripArtifacts(r.result) })),
      lines.join("\n")
    );
    return runs.every((r) => !r.result.defectFound || r.result.certified) ? 0 : 2;
  }
  throw new Error(`Unknown command: ${cmd}`);
}

let exitCode = 0;
try {
  exitCode = await run();
} catch (err) {
  console.error("[BranchWitness CLI Error]", err instanceof Error ? err.message : String(err));
  exitCode = 1;
} finally {
  await disposeZ3();
}
process.exit(exitCode);
