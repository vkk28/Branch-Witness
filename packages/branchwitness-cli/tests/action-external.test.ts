/**
 * External-repository invocation of the root composite GitHub Action (action.yml), as
 * `uses: vkk28/Branch-Witness@v1` would run it in another repository:
 *
 *  - the "action checkout" is a temp directory OUTSIDE this monorepo holding only tracked files the
 *    action needs (action.yml, the prebuilt bundle, the Z3 / rxform / rxeval WASM assets), so no
 *    node_modules or workspace build output can be resolved;
 *  - the "consumer repository" is a separate temp git repo with a two-commit form history;
 *  - each `run:` step of action.yml is executed with bash after substituting its `${{ }}`
 *    expressions the way the runner would, with GITHUB_OUTPUT / GITHUB_STEP_SUMMARY files.
 *
 * Needs `pnpm build` first (it produces action/bundle/branchwitness.mjs).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Files a `uses:` checkout of this repo provides to the action (all tracked in git). */
const ACTION_FILES = [
  "action.yml",
  "action/bundle/branchwitness.mjs",
  "apps/triage-witness/public/wasm/z3-built.js",
  "apps/triage-witness/public/wasm/z3-built.wasm.gz",
  ...["rxform-wasm", "rxeval-wasm"].flatMap((d) =>
    fs.readdirSync(path.join(root, "vendor", d, "pkg-node")).map((f) => `vendor/${d}/pkg-node/${f}`)
  ),
];

interface Step {
  id?: string;
  env: Record<string, string>;
  run: string;
}

/** Minimal reader for this action.yml's composite steps (id, env map, single- or multi-line run). */
function compositeSteps(yml: string): Step[] {
  const body = yml.slice(yml.indexOf("\n  steps:"));
  return body
    .split(/\n    - /)
    .slice(1)
    .map((chunk) => {
      const lines = chunk.split("\n");
      const step: Step = { env: {}, run: "" };
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i].replace(/^ {6}/, "");
        if (/^id: /.test(l)) step.id = l.slice(4).trim();
        if (l === "env:") {
          for (i++; i < lines.length && /^ {8}\S/.test(lines[i]); i++) {
            const m = /^ {8}([A-Z_]+): (.*)$/.exec(lines[i]);
            if (m) step.env[m[1]] = m[2];
          }
          i--;
        }
        if (l.startsWith("run: |")) {
          const out: string[] = [];
          for (i++; i < lines.length && (/^ {8}/.test(lines[i]) || lines[i] === ""); i++) out.push(lines[i].replace(/^ {8}/, ""));
          step.run = out.join("\n");
          i--;
        } else if (l.startsWith("run: ")) step.run = l.slice(5);
      }
      return step;
    });
}

/** `${{ a || b }}` with dotted names resolved from `ctx` (first non-empty operand wins). */
function expand(text: string, ctx: Record<string, string>): string {
  return text.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expr: string) => {
    for (const operand of expr.split("||").map((s) => s.trim())) {
      const v = ctx[operand];
      if (v) return v;
    }
    return "";
  });
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
}

function runAction(actionPath: string, consumer: string, ctx: Record<string, string>) {
  const steps = compositeSteps(fs.readFileSync(path.join(actionPath, "action.yml"), "utf8"));
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "bw-runner-"));
  const outputFile = path.join(runnerTemp, "github_output");
  const summaryFile = path.join(runnerTemp, "step_summary");
  fs.writeFileSync(outputFile, "");
  const full = { ...ctx, "github.action_path": actionPath, "runner.temp": runnerTemp };
  const results: Array<{ id?: string; status: number | null; stdout: string; stderr: string; ms: number }> = [];
  for (const step of steps) {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? os.tmpdir(),
      RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    };
    for (const [k, v] of Object.entries(step.env)) env[k] = expand(v, full);
    const t0 = Date.now();
    const r = spawnSync("bash", ["-e", "-c", expand(step.run, full)], { cwd: consumer, env, encoding: "utf8", timeout: 300_000 });
    results.push({ id: step.id, status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - t0 });
    if (r.status !== 0) break;
  }
  const outputs = Object.fromEntries(
    fs.readFileSync(outputFile, "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
  );
  return { results, outputs, summary: fs.existsSync(summaryFile) ? fs.readFileSync(summaryFile, "utf8") : "" };
}

describe("root GitHub Action (action.yml) from an external repository", () => {
  const actionPath = fs.mkdtempSync(path.join(os.tmpdir(), "bw-action-checkout-"));
  for (const f of ACTION_FILES) {
    fs.mkdirSync(path.dirname(path.join(actionPath, f)), { recursive: true });
    fs.copyFileSync(path.join(root, f), path.join(actionPath, f));
  }

  const consumer = fs.mkdtempSync(path.join(os.tmpdir(), "bw-consumer-repo-"));
  git(consumer, ["init", "-q", "-b", "main"]);
  fs.mkdirSync(path.join(consumer, "forms"));
  fs.copyFileSync(path.join(root, "fixtures/who-va/WHO_VA_2022_1_1.xml"), path.join(consumer, "forms/who_va.xml"));
  fs.writeFileSync(path.join(consumer, "README.md"), "consumer\n");
  git(consumer, ["add", "-A"]);
  git(consumer, ["commit", "-q", "-m", "WHO VA v1.1"]);
  const base = git(consumer, ["rev-parse", "HEAD"]);
  fs.copyFileSync(path.join(root, "fixtures/who-va/WHO_VA_2022_2_0.xml"), path.join(consumer, "forms/who_va.xml"));
  git(consumer, ["commit", "-q", "-am", "WHO VA v2.0"]);
  const head = git(consumer, ["rev-parse", "HEAD"]);

  it("is self-contained: the checkout has no node_modules and lives outside the monorepo", () => {
    expect(path.relative(root, actionPath).startsWith("..")).toBe(true);
    expect(path.relative(root, consumer).startsWith("..")).toBe(true);
    let dir = actionPath;
    while (dir !== path.dirname(dir)) {
      expect(fs.existsSync(path.join(dir, "node_modules", "z3-solver"))).toBe(false);
      dir = path.dirname(dir);
    }
    const yml = fs.readFileSync(path.join(actionPath, "action.yml"), "utf8");
    expect(yml).toContain('name: "BranchWitness XLSForm Verifier"');
    for (const input of ["fail-on-regression", "post-comment", "max-forms", "github-token"]) expect(yml).toContain(`\n  ${input}:`);
    for (const output of ["forms-verified", "regressions", "report-path"]) expect(yml).toContain(`\n  ${output}:`);
  });

  it("verifies the changed form, writes the step outputs, and fails on the regression", () => {
    const t0 = Date.now();
    const run = runAction(actionPath, consumer, {
      "github.event.pull_request.base.sha": base,
      "github.event.pull_request.head.sha": head,
      "inputs.github-token": "",
      "inputs.fail-on-regression": "true",
      "inputs.post-comment": "false",
      "inputs.max-forms": "10",
    });
    const ms = Date.now() - t0;
    const verify = run.results.find((r) => r.id === "verify");
    expect(run.results[0].status).toBe(0); // Node.js check
    expect(verify, run.results.map((r) => r.stderr).join("\n")).toBeDefined();
    expect(verify!.status).toBe(1); // fail-on-regression: v2.0 makes Id10304_a unreachable
    expect(run.outputs["forms-verified"]).toBe("1");
    expect(run.outputs["regressions"]).toBe("1");
    const report = fs.readFileSync(run.outputs["report-path"], "utf8");
    expect(report).toContain("forms/who_va.xml");
    expect(report).toContain("Id10304_a");
    expect(report).toContain("BECAME_UNREACHABLE");
    expect(report).toContain("469/470 outcomes proven unchanged");
    expect(run.summary).toContain("BranchWitness XLSForm verification");
    expect(verify!.stdout).toContain("post-comment is false");
    console.log(`[action-external] WHO VA v1.1 -> v2.0 verified from a bare action checkout in ${ms} ms`);
  });

  it("passes with fail-on-regression false (still reporting the regression)", () => {
    const lenient = runAction(actionPath, consumer, {
      "github.event.pull_request.base.sha": base,
      "github.event.pull_request.head.sha": head,
      "inputs.fail-on-regression": "false",
      "inputs.post-comment": "false",
      "inputs.max-forms": "10",
    });
    expect(lenient.results.find((r) => r.id === "verify")!.status).toBe(0);
    expect(lenient.outputs["regressions"]).toBe("1");
  });

  it("reports no forms when the range changes none, and honours max-forms", () => {
    const none = runAction(actionPath, consumer, {
      "github.event.pull_request.base.sha": head,
      "github.event.pull_request.head.sha": head,
      "inputs.post-comment": "false",
      "inputs.max-forms": "10",
    });
    expect(none.results.find((r) => r.id === "verify")!.status).toBe(0);
    expect(none.outputs["forms-verified"]).toBe("0");
    expect(fs.readFileSync(none.outputs["report-path"], "utf8")).toContain("No XLSForm / XForm files changed");
    const capped = runAction(actionPath, consumer, {
      "github.event.pull_request.base.sha": base,
      "github.event.pull_request.head.sha": head,
      "inputs.fail-on-regression": "true",
      "inputs.post-comment": "false",
      "inputs.max-forms": "0",
    });
    expect(capped.results.find((r) => r.id === "verify")!.status).toBe(0);
    expect(capped.outputs["forms-verified"]).toBe("0");
    expect(fs.readFileSync(capped.outputs["report-path"], "utf8")).toContain("1 more changed form file(s) not verified (max-forms=0)");
  });
});
