/**
 * Unit tests for the PR-ready Markdown verification report (pure function) and SHA-256 helper.
 */
import { describe, expect, it } from "vitest";
import type { BlindDiffResult, RepairGateResult } from "@branchwitness/core/browser";
import { buildVerificationReport, sha256Hex } from "../src/report/markdown-report.js";

const diff: BlindDiffResult = {
  verdict: "CONFIRMED_DEADLOCK",
  totalOutcomesChecked: 470,
  syntacticallyIdenticalSkipped: 469,
  provenUnchangedCount: 469,
  unmodeled: [],
  totalSolveMs: 370.1,
  scopeSummary: "DAG blind diff across 470 outcomes (469 structurally identical, 469 Z3-verified unchanged)",
  divergences: [
    {
      outcomeId: "Id10304_a",
      label: "(Id10304_a) Did she faint when she had the sharp abdominal pain?",
      verdict: "CONFIRMED_DEADLOCK",
      kind: "BECAME_UNREACHABLE",
      reachableBefore: true,
      reachableAfter: false,
      witnessInputs: { Id10013: "yes", Id10304: "yes" },
      beforeValue: true,
      afterValue: false,
      musAfter: {
        clauseIds: ["rel_Id10304_a_c1"],
        clauses: [{ id: "rel_Id10304_a_c1", label: "Id10304_a requires Id10334 = 'yes'", sourceRef: "/data/x/Id10304_a" }],
        isDeletionMinimal: true,
        checkedDrops: 1,
        solveMs: 20,
      },
      coneStats: { originalVarCount: 900, slicedVarCount: 40, originalClauseCount: 1500, slicedClauseCount: 60 },
      solveMs: 30,
    },
  ],
};

const gate: RepairGateResult = {
  passed: true,
  verdict: "PROVEN_SAFE_SCOPED",
  totalSolveMs: 500,
  scopeSummary: "3-Check DAG Repair Gate (470 outcomes checked): ALL 3 PASSED",
  checks: [
    { checkNumber: 1, name: "Defect Eliminated", expected: "UNSAT", actual: "UNSAT", passed: true, solveMs: 1, detail: "ok" },
    { checkNumber: 2, name: "Qualifying Path", expected: "SAT", actual: "SAT", passed: true, solveMs: 1, detail: "ok" },
    { checkNumber: 3, name: "Unchanged | Behavior", expected: "UNSAT", actual: "UNSAT", passed: true, solveMs: 1, detail: "469/469 unchanged" },
  ],
};

describe("buildVerificationReport", () => {
  const sha = "a".repeat(64);
  const md = buildVerificationReport({
    generatedAt: "2026-12-03T00:00:00.000Z",
    z3Version: "5.4.1",
    forms: [
      { role: "Baseline", label: "v1.1.xlsx", sha256: sha, bytes: 128175, binds: 470, rxformMs: 40 },
      { role: "Updated", label: "v2.0.xlsx", sha256: "b".repeat(64), bytes: 792785, binds: 470, rxformMs: 60 },
    ],
    diff,
    labels: {},
    witnessReplay: {
      before: [{ engineLabel: "@getodk/xforms-engine 1.1.1", targetVisible: true, hiddenAnswered: [], skipped: [], elapsedMs: 5 }],
      after: [{ engineLabel: "milkway/rxeval 0.1.2 WASM", targetVisible: false, hiddenAnswered: [], skipped: [], elapsedMs: 3 }],
    },
    ownerReviewDiff: [
      { kind: "del", text: "- relevant=old" },
      { kind: "add", text: "+ relevant=new" },
    ],
    ownerReviewGate: gate,
  });

  it("contains file hashes, scoped Z3 claims, the MUS, engine replays and the owner-review diff", () => {
    expect(md).toContain(`| \`${sha}\` |`);
    expect(md).toContain("128,175 B");
    expect(md).toContain("Z3 5.4.1");
    expect(md).toContain("469/470 outcomes proven unchanged (Scoped Z3 UNSAT)");
    expect(md).toContain("Deletion-minimal MUS (1 clauses");
    expect(md).toContain("Id10304_a requires Id10334 = 'yes'");
    expect(md).toContain("Replay a family interview");
    expect(md).toContain("Baseline · @getodk/xforms-engine 1.1.1: `Id10304_a` shown");
    expect(md).toContain("Updated · milkway/rxeval 0.1.2 WASM: `Id10304_a` hidden");
    expect(md).toContain("## Verified Kiro Patch Preview (For Owner Review)");
    expect(md).toContain("```diff\n- relevant=old\n+ relevant=new\n```");
    expect(md).toContain("**PASSED**");
    // Table cells are escaped so a pipe in a check name cannot break the Markdown table.
    expect(md).toContain("Unchanged \\| Behavior");
  });

  it("uses clinical, scoped copy only", () => {
    expect(md).not.toMatch(/ghost|haunt|exorcis|spook|100% bug-free/i);
    expect(md).toContain("scoped to the modeled DAG");
  });
});

describe("sha256Hex", () => {
  it("matches the standard test vector for 'abc'", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });
});
