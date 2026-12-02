/**
 * PR-ready Markdown verification report for TriageWitness.
 *
 * Pure function of already-computed results: it never re-runs a solver and never states more
 * than the results support. Every proof claim carries its scope (modeled DAG, Scoped Z3 UNSAT).
 */
import type {
  BlindDiffResult,
  DifferentialReplayResult,
  DivergenceFinding,
  RepairGateResult,
  RepairSynthesisResult,
  ScalarValue,
} from "@branchwitness/core/browser";
import type { XFormArtifact, XFormEngineReplay } from "@branchwitness/adapter-xform";

export interface ReportForm {
  role: "Baseline" | "Updated";
  label: string;
  sha256: string;
  bytes: number;
  binds: number;
  rxformMs: number;
}

export interface VerificationReportInput {
  generatedAt: string;
  z3Version: string;
  forms: ReportForm[];
  diff: BlindDiffResult;
  labels: Record<string, string>;
  witnessReplay?: { before: XFormEngineReplay[] | null; after: XFormEngineReplay[] | null } | null;
  dualReplay?: DifferentialReplayResult | null;
  ownerReviewDiff?: Array<{ kind: "meta" | "del" | "add"; text: string }>;
  ownerReviewGate?: RepairGateResult | null;
  synthesizedRepairs?: Array<{ outcomeId: string; result: RepairSynthesisResult<XFormArtifact> }>;
  appUrl?: string;
}

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

function inputsTable(inputs: Record<string, ScalarValue>, labels: Record<string, string>): string[] {
  const rows = Object.entries(inputs);
  if (rows.length === 0) return ["_(no answers needed)_"];
  return [
    "| Question | Answer |",
    "|---|---|",
    ...rows.map(([k, v]) => `| \`${k}\`${labels[k] ? ` ${esc(labels[k])}` : ""} | \`${String(v)}\` |`),
  ];
}

function replayLines(title: string, replays: XFormEngineReplay[] | null | undefined, target: string): string[] {
  if (!replays) return [`- ${title}: not replayed`];
  return replays.map(
    (r) =>
      `- ${title} · ${r.engineLabel}: \`${target}\` ${r.targetVisible ? "shown" : "hidden"}; ` +
      `${r.hiddenAnswered.length === 0 ? "every answer stays relevant" : `discards ${r.hiddenAnswered.join(", ")}`}` +
      `${r.skipped.length ? `; not in form: ${r.skipped.join(", ")}` : ""} (${r.elapsedMs} ms)`
  );
}

function findingSection(d: DivergenceFinding, input: VerificationReportInput): string[] {
  const out = [
    `### \`${d.outcomeId}\` — ${d.kind}`,
    "",
    `> ${esc(input.labels[d.outcomeId] ?? d.label ?? d.outcomeId)}`,
    "",
    `- Verdict: \`${d.verdict}\` (reachable before: ${d.reachableBefore}, after: ${d.reachableAfter})`,
    `- Cone of influence: ${d.coneStats.originalVarCount} → ${d.coneStats.slicedVarCount} variables (${d.coneStats.slicedClauseCount} clauses) · ${d.solveMs} ms post-load`,
    "",
    "**Replay a family interview (Z3 witness, caregiver answers):**",
    "",
    ...inputsTable(d.witnessInputs, input.labels),
    "",
  ];
  if (d.musAfter && d.musAfter.clauses.length > 0) {
    out.push(
      `**Deletion-minimal MUS (${d.musAfter.clauses.length} clauses; dropping any one makes the question reachable):**`,
      "",
      ...d.musAfter.clauses.map((c, i) => `${i + 1}. ${esc(c.label)} — \`${c.id}\`${c.sourceRef ? ` (\`${c.sourceRef}\`)` : ""}`),
      ""
    );
  }
  return out;
}

export function buildVerificationReport(input: VerificationReportInput): string {
  const { diff } = input;
  const lines: string[] = [
    "# BranchWitness verification report",
    "",
    `Generated ${input.generatedAt} by TriageWitness${input.appUrl ? ` (${input.appUrl})` : ""}. ` +
      "All checks ran locally in the browser; no form or answer left the machine.",
    "",
    "## Scope",
    "",
    `- Solver: Z3 ${input.z3Version} (WebAssembly, Web Worker). Timings are local solve time after the one-time WASM load.`,
    `- Model: ${diff.scopeSummary}. Claims hold for the modeled DAG of each instrument (relevance, calculates, forward-fill answering).`,
    `- Result: \`${diff.verdict}\` · ${diff.provenUnchangedCount}/${diff.totalOutcomesChecked} outcomes proven unchanged (Scoped Z3 UNSAT) · ${diff.divergences.length} divergence(s) · ${diff.totalSolveMs} ms`,
    diff.unmodeled.length > 0
      ? `- Unmodeled constructs (\`UNKNOWN_UNMODELED\`, left unconstrained): ${diff.unmodeled.map((u) => `\`${u.id}\``).join(", ")}`
      : "- Unmodeled constructs: none reported",
    "",
    "## Instruments",
    "",
    "| Role | File | SHA-256 | Size | Binds | rxform compile |",
    "|---|---|---|---|---|---|",
    ...input.forms.map(
      (f) =>
        `| ${f.role} | ${esc(f.label)} | \`${f.sha256}\` | ${f.bytes.toLocaleString("en-US")} B | ${f.binds} | ${f.rxformMs} ms |`
    ),
    "",
    "## Findings",
    "",
  ];

  if (diff.divergences.length === 0) {
    lines.push("No modeled outcome changes between the two instruments (Scoped Z3 UNSAT).", "");
  } else {
    for (const d of diff.divergences) lines.push(...findingSection(d, input));
  }

  const first = diff.divergences[0];
  if (first && input.witnessReplay) {
    lines.push(
      "## Engine replay of the Z3 witness",
      "",
      ...replayLines("Baseline", input.witnessReplay.before, first.outcomeId),
      ...replayLines("Updated", input.witnessReplay.after, first.outcomeId),
      ""
    );
  }
  if (input.dualReplay) {
    lines.push(
      "## Caregiver edit sequence in two engines",
      "",
      `- Verdict: \`${input.dualReplay.verdict}\` (${input.dualReplay.enginesAgree ? "engines agree" : `${input.dualReplay.splits.length} split(s)`})`,
      ...input.dualReplay.traces.map((t) => `- ${t.engineLabel}: ${t.steps.length} steps in ${t.elapsedMs} ms`),
      ...input.dualReplay.splits.map(
        (sp) =>
          `- Step ${sp.stepIndex + 1} \`${sp.fieldId}\` ${sp.kind}: ${sp.engineA.engineId} visible=${sp.engineA.visible} value=${String(sp.engineA.value ?? "")} vs ${sp.engineB.engineId} visible=${sp.engineB.visible} value=${String(sp.engineB.value ?? "")}`
      ),
      ""
    );
  }

  if (input.ownerReviewDiff && input.ownerReviewDiff.length > 0) {
    lines.push(
      "## Verified Kiro Patch Preview (For Owner Review)",
      "",
      "Proposed for the clinical form owner; not applied to any deployed form.",
      "",
      "```diff",
      ...input.ownerReviewDiff.map((l) => l.text),
      "```",
      ""
    );
    if (input.ownerReviewGate) {
      lines.push(
        `3-check repair gate: **${input.ownerReviewGate.passed ? "PASSED" : "REJECTED"}** (\`${input.ownerReviewGate.verdict}\`, ${input.ownerReviewGate.scopeSummary}, ${input.ownerReviewGate.totalSolveMs} ms)`,
        "",
        "| # | Check | Expected | Result | Detail |",
        "|---|---|---|---|---|",
        ...input.ownerReviewGate.checks.map(
          (c) => `| ${c.checkNumber} | ${esc(c.name)} | ${c.expected} | ${c.passed ? "PASS" : "FAIL"} (${c.actual}) | ${esc(c.detail)} |`
        ),
        ""
      );
    } else {
      lines.push("_The 3-check repair gate was not run for this patch._", "");
    }
  }

  for (const r of input.synthesizedRepairs ?? []) {
    lines.push(`## MUS-guided candidate patches for \`${r.outcomeId}\` (For Owner Review)`, "", `${r.result.scopeSummary}.`, "");
    for (const c of r.result.candidates) {
      const patch = c.artifact?.patch;
      lines.push(
        `- **${c.status}** · ${esc(c.label)} · checks ${c.gate.checks.map((k) => k.actual).join(" / ")}` +
          (c.replay ? ` · replay ${c.replay.qualifies ? "qualifies" : "fails"} in ${c.replay.engine}` : "")
      );
      if (patch) {
        lines.push(
          "",
          "  ```diff",
          `  - relevant="${patch.before}"`,
          patch.after ? `  + relevant="${patch.after}"` : "  + (relevant removed)",
          "  ```"
        );
      }
    }
    lines.push("");
  }

  lines.push(
    "---",
    "",
    "Proof claims are scoped to the modeled DAG of each instrument and to the listed engines. " +
      "BranchWitness reports what changed and why; whether a change is clinically intended is for the form owner to decide."
  );
  return lines.join("\n") + "\n";
}

/** Lower-case hex SHA-256 of a byte array (Web Crypto; works in browsers and Node 20+). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
