/**
 * PR-ready Markdown verification report for one changed XLSForm / XForm (`branchwitness pr-report`).
 *
 * For a base and head version of a form it reports, all from real runs:
 *  - file SHA-256s and bind counts,
 *  - the Z3 blind diff (every modeled outcome, no target hint) with deletion-minimal MUS,
 *  - a replay of each divergence witness in milkway/rxeval 0.1.2 WASM on both versions,
 *  - questions in the head version that can never be asked (single-form scan),
 *  - MUS-guided candidate patches for those questions, each through the 3-check gate and a real
 *    engine replay, presented "For Owner Review" (nothing is applied).
 * Every claim carries its scope (modeled DAG, Scoped Z3 UNSAT).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import {
  discoverDagDivergences,
  scanDagReachability,
  type BlindDiffResult,
  type DagReachabilityScanResult,
  type ScalarValue,
} from "@branchwitness/core";
import { parseXFormXml, xformWitnessAnswers, type XFormArtifact, type XFormEngineReplay } from "@branchwitness/adapter-xform";
import { loadArtifactToIR, type LoadedArtifact } from "./artifact-loader.js";
import { synthesizeForArtifact, type RepairRun } from "./repair-runner.js";
import { replayWitnessInRxEvalNode } from "./xform-replay.js";

export const PR_REPORT_MARKER = "<!-- branchwitness-xform-pr-verify -->";

export interface PrReportInput {
  /** Repository path shown in the report (e.g. forms/who_va.xlsx). */
  displayPath: string;
  basePath?: string;
  headPath: string;
  /** Maximum unreachable questions to synthesize candidate patches for (default 3). */
  maxRepairs?: number;
}

export interface PrReportResult {
  markdown: string;
  /** True when the head introduces a question that can no longer be asked, or has dead questions the base did not. */
  regression: boolean;
  diff?: BlindDiffResult;
  scan: DagReachabilityScanResult;
  newlyUnreachable: string[];
  repairs: RepairRun[];
}

const sha256 = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const code = (s: string) => "`" + s.replace(/`/g, "'") + "`";

function labelsOf(loaded: LoadedArtifact): Record<string, string> {
  const out: Record<string, string> = {};
  if (!loaded.xml) return out;
  for (const b of parseXFormXml(loaded.xml).binds) if (b.label && !out[b.shortName]) out[b.shortName] = b.label;
  return out;
}

function inputsTable(inputs: Record<string, ScalarValue>, labels: Record<string, string>): string[] {
  const rows = Object.entries(inputs);
  if (rows.length === 0) return ["_(no answers needed)_"];
  return [
    "| Question | Answer |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${code(k)}${labels[k] ? ` ${esc(labels[k]).slice(0, 90)}` : ""} | ${code(String(v))} |`),
  ];
}

function replayLine(version: string, target: string, r: XFormEngineReplay[] | { error: string }): string {
  if ("error" in r) return `- ${version}: replay failed (${esc(r.error)})`;
  return r
    .map(
      (e) =>
        `- ${version} · ${e.engineLabel}: ${code(target)} **${e.targetVisible ? "shown" : "hidden"}**; ` +
        (e.hiddenAnswered.length === 0 ? "every answer stays relevant" : `discards ${e.hiddenAnswered.join(", ")}`) +
        (e.skipped.length ? `; not in this version: ${e.skipped.join(", ")}` : "")
    )
    .join("\n");
}

async function safeReplay(xml: string | undefined, inputs: Record<string, ScalarValue>, target: string) {
  if (!xml) return { error: "no XForm XML" };
  try {
    return await replayWitnessInRxEvalNode(xml, inputs, target);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

export async function buildPrReport(input: PrReportInput): Promise<PrReportResult> {
  const head = loadArtifactToIR(input.headPath);
  if (head.kind !== "xform") throw new Error(`${input.displayPath} is not an XForm / XLSForm`);
  const base = input.basePath ? loadArtifactToIR(input.basePath) : undefined;
  if (base && base.kind !== "xform") throw new Error(`base version of ${input.displayPath} is not an XForm / XLSForm`);
  const labels = { ...(base ? labelsOf(base) : {}), ...labelsOf(head) };

  const diff = base ? await discoverDagDivergences(base.ir, head.ir) : undefined;
  const scan = await scanDagReachability(head.ir);
  const baseScan = base ? await scanDagReachability(base.ir) : undefined;
  const deadBefore = new Set(baseScan?.unreachable.map((u) => u.outcomeId) ?? []);
  const newlyUnreachable = scan.unreachable.map((u) => u.outcomeId).filter((id) => !deadBefore.has(id));
  const becameUnreachable = diff?.divergences.filter((d) => d.kind === "BECAME_UNREACHABLE").map((d) => d.outcomeId) ?? [];
  const regression = becameUnreachable.length > 0 || (base ? newlyUnreachable.length > 0 : scan.unreachable.length > 0);

  const repairTargets = scan.unreachable.map((u) => u.outcomeId).slice(0, input.maxRepairs ?? 3);
  const repairs: RepairRun[] = [];
  for (const t of repairTargets) repairs.push(...(await synthesizeForArtifact(head, { target: t })));

  const lines: string[] = [];
  const status = regression ? "🔴 Needs owner review" : "🟢 No newly unreachable questions";
  lines.push(`### ${code(input.displayPath)} · ${status}`, "");
  lines.push("| Version | SHA-256 | Size | Binds |", "|---|---|---|---|");
  if (base && input.basePath) {
    lines.push(
      `| Base | ${code(sha256(input.basePath))} | ${fs.statSync(input.basePath).size.toLocaleString("en-US")} B | ${base.xml ? parseXFormXml(base.xml).bindCount : "?"} |`
    );
  }
  lines.push(
    `| Head | ${code(sha256(input.headPath))} | ${fs.statSync(input.headPath).size.toLocaleString("en-US")} B | ${head.xml ? parseXFormXml(head.xml).bindCount : "?"} |`,
    ""
  );

  if (diff) {
    lines.push(
      `**Blind diff:** ${code(diff.verdict)} · ${diff.provenUnchangedCount}/${diff.totalOutcomesChecked} outcomes proven unchanged (Scoped Z3 UNSAT) · ${diff.divergences.length} changed · ${diff.totalSolveMs} ms`,
      ""
    );
    for (const d of diff.divergences.slice(0, 10)) {
      lines.push(
        `<details${d.kind === "BECAME_UNREACHABLE" ? " open" : ""}><summary><b>${esc(d.outcomeId)}</b> · ${d.kind} · ${code(d.verdict)}</summary>`,
        "",
        `> ${esc(labels[d.outcomeId] ?? d.label ?? d.outcomeId)}`,
        "",
        "**Replay a family interview / respondent (Z3 witness):**",
        "",
        ...inputsTable(xformWitnessAnswers(d.witnessInputs, head.xml).answers, labels),
        ""
      );
      lines.push(replayLine("Base", d.outcomeId, await safeReplay(base?.xml, d.witnessInputs, d.outcomeId)));
      lines.push(replayLine("Head", d.outcomeId, await safeReplay(head.xml, d.witnessInputs, d.outcomeId)), "");
      if (d.musAfter && d.musAfter.clauses.length > 0) {
        lines.push(
          `**Why (deletion-minimal MUS, ${d.musAfter.clauses.length} rules; dropping any one makes it reachable):**`,
          "",
          ...d.musAfter.clauses.map((c, i) => `${i + 1}. ${esc(c.label)} (${code(c.id)})`),
          ""
        );
      }
      lines.push("</details>", "");
    }
    if (diff.divergences.length > 10) lines.push(`_…and ${diff.divergences.length - 10} more changed outcomes._`, "");
  } else {
    lines.push("_New file: no base version to diff; single-form scan only._", "");
  }

  lines.push(
    `**Single-form scan (head):** ${scan.reachableCount}/${scan.totalOutcomesChecked} questions can be asked · ${scan.unreachable.length} can never be asked` +
      (base ? ` (${newlyUnreachable.length} new in this PR)` : "") +
      ` · ${scan.totalSolveMs} ms`,
    ""
  );
  for (const run of repairs) {
    const target = run.target!;
    const u = scan.unreachable.find((x) => x.outcomeId === target);
    lines.push(`<details open><summary><b>${esc(target)}</b> can never be asked${deadBefore.has(target) ? " (already in base)" : ""}</summary>`, "");
    lines.push(`> ${esc(labels[target] ?? u?.label ?? target)}`, "");
    if (u?.mus) lines.push(...u.mus.clauses.map((c, i) => `${i + 1}. ${esc(c.label)}`), "");
    lines.push(`**Candidate patches (For Owner Review)** · ${esc(run.result.scopeSummary)}`, "");
    for (const c of run.result.candidates) {
      const patch = (c.artifact as XFormArtifact | undefined)?.patch;
      const badge = c.status === "CERTIFIED" ? "✅ Verified candidate" : c.status === "REJECTED_CHECK3" ? "❌ Rejected (Check 3)" : `❌ ${c.status}`;
      lines.push(`- ${badge}: ${esc(c.label)} · checks ${c.gate.checks.map((k) => k.actual).join(" / ")}${c.replay ? ` · replay ${c.replay.qualifies ? "qualifies" : "fails"} in ${c.replay.engine}` : ""}`);
      if (c.status === "REJECTED_CHECK3" && c.divergentOutcomeIds?.length) {
        lines.push(`  - Would also change ${c.divergentOutcomeIds.length} other question(s): ${c.divergentOutcomeIds.slice(0, 12).join(", ")}${c.divergentOutcomeIds.length > 12 ? ", …" : ""}`);
      }
      if (patch && c.status === "CERTIFIED") {
        lines.push("", "  ```diff", `  - relevant="${patch.before}"`, patch.after ? `  + relevant="${patch.after}"` : "  + (relevant removed)", "  ```");
      }
    }
    lines.push("", "</details>", "");
  }
  if (scan.unreachable.length > repairTargets.length) {
    lines.push(`_${scan.unreachable.length - repairTargets.length} more unreachable question(s) not repaired in this report._`, "");
  }

  return { markdown: lines.join("\n"), regression, diff, scan, newlyUnreachable, repairs };
}

/** Wraps per-file sections into one PR comment body (kept under GitHub's 65,536-character limit). */
export function wrapPrComment(sections: string[], meta: { commit?: string; runUrl?: string }): string {
  const header = [
    PR_REPORT_MARKER,
    "## BranchWitness XLSForm verification",
    "",
    "Every result below was computed by Z3 5.4.1 (WebAssembly) in this CI run on the modeled DAG of each form " +
      "(relevance, calculates, forward-fill answering). Witnesses are replayed in milkway/rxeval 0.1.2 WASM. " +
      "Candidate patches are for the form owner to review; nothing was changed in this PR." +
      (meta.commit ? ` Head commit ${code(meta.commit)}.` : "") +
      (meta.runUrl ? ` [Run log](${meta.runUrl}).` : ""),
    "",
  ].join("\n");
  const footer =
    "\n---\n<sub>Scope: Scoped Z3 UNSAT over the modeled DAG. Unsupported XPath functions are left unconstrained, so an \"unreachable\" result stays sound; " +
    "whether a change is clinically intended is for the form owner to decide.</sub>\n";
  let body = header + sections.join("\n---\n\n") + footer;
  const LIMIT = 65_000;
  if (body.length > LIMIT) body = body.slice(0, LIMIT - footer.length - 80) + "\n\n_…report truncated; see the job summary artifact for the full text._\n" + footer;
  return body;
}
