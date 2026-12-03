/**
 * `branchwitness pr-verify`: verifies every XLSForm / XForm a pull request adds or changes and
 * posts one PR comment. Used by this repo's workflow (scripts/xform-pr-verify.mjs) and by the root
 * composite GitHub Action (`uses: vkk28/Branch-Witness@v1`), which runs the prebuilt single-file
 * bundle of this CLI so external repositories need no install or build.
 *
 * 1. Lists .xlsx / .xml files added, modified or renamed between BASE_SHA and HEAD_SHA (fetching
 *    the base commit first when a shallow checkout lacks it).
 * 2. For each form, runs `branchwitness pr-report` in its own process (blind diff against the base
 *    version, rxeval replay, single-form scan, For Owner Review candidate patches). One process per
 *    form keeps Z3's pthread pool isolated and torn down per form.
 * 3. Writes the combined Markdown to the job summary and REPORT_PATH, creates or updates ONE PR
 *    comment (found by its hidden marker) when POST_COMMENT is "true", and writes the step outputs
 *    `forms-verified`, `regressions` and `report-path` to GITHUB_OUTPUT.
 *
 * Env: BASE_SHA, HEAD_SHA (default HEAD), PR_NUMBER, GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL,
 *      GITHUB_STEP_SUMMARY, GITHUB_OUTPUT, GITHUB_SERVER_URL, GITHUB_RUN_ID, REPORT_PATH,
 *      MAX_FORMS (default 10), POST_COMMENT (default "true"),
 *      FAIL_ON_REGRESSION (default "true": exit 1 when a PR makes a question unreachable).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PR_REPORT_MARKER, wrapPrComment } from "./pr-report.js";

export interface PrVerifySummary {
  formsVerified: number;
  regressions: number;
  notVerified: number;
  reportPath: string;
  exitCode: number;
}

const SKIP = [/^node_modules\//, /\/node_modules\//, /^vendor\//, /(^|\/)dist\//, /^benchmarks\//, /^\.github\//];
const SHA_RE = /^[0-9a-fA-F]{7,40}$|^HEAD$/;

const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function hasCommit(sha: string): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** A shallow `actions/checkout` has no base commit; fetch just that commit (and its tree). */
function ensureCommit(sha: string) {
  if (sha === "HEAD" || hasCommit(sha)) return;
  try {
    execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", sha], { stdio: "ignore" });
  } catch {
    // reported below when git diff fails
  }
}

interface ChangedForm {
  status: string;
  oldPath: string;
  path: string;
}

function changedForms(base: string, head: string): ChangedForm[] {
  // Three-dot (changes on the PR branch since the merge base) when history allows it; a shallow
  // checkout without a merge base falls back to comparing the two trees directly.
  const diff = (range: string[]) =>
    git(["diff", "--name-status", "--find-renames", "--diff-filter=AMR", ...range, "--", "*.xlsx", "*.xml"]);
  let out: string;
  try {
    out = diff([`${base}...${head}`]);
  } catch {
    out = diff([base, head]);
  }
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("\t");
      const status = parts[0][0];
      return status === "R" ? { status, oldPath: parts[1], path: parts[2] } : { status, oldPath: parts[1], path: parts[1] };
    })
    .filter((f) => !SKIP.some((re) => re.test(f.path)));
}

/** Cheap check that a file is an XForm / XLSForm before spending solver time on it. */
function looksLikeForm(file: string): boolean {
  if (file.endsWith(".xml")) {
    const head = fs.readFileSync(file, "utf8").slice(0, 4000);
    return /<h:html/.test(head) && /xforms/i.test(head);
  }
  return true; // .xlsx: rxform decides (non-XLSForm workbooks fail to convert and are reported as not verified)
}

function writeBase(base: string, oldPath: string, dir: string): string | undefined {
  try {
    const buf = execFileSync("git", ["show", `${base}:${oldPath}`], { maxBuffer: 64 * 1024 * 1024 });
    const file = path.join(dir, `base${path.extname(oldPath)}`);
    fs.writeFileSync(file, buf);
    return file;
  } catch {
    return undefined; // file did not exist at base
  }
}

async function upsertComment(env: NodeJS.ProcessEnv, body: string) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, PR_NUMBER: pr } = env;
  if (!token || !repo || !pr) {
    console.log("No GITHUB_TOKEN / GITHUB_REPOSITORY / PR_NUMBER: skipping the PR comment.");
    return;
  }
  const api = env.GITHUB_API_URL ?? "https://api.github.com";
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
  let existing: { id: number } | null = null;
  for (let page = 1; page <= 10 && !existing; page++) {
    const res = await fetch(`${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`, { headers });
    if (!res.ok) break;
    const list = (await res.json()) as Array<{ id: number; body?: string }>;
    existing = list.find((c) => typeof c.body === "string" && c.body.includes(PR_REPORT_MARKER)) ?? null;
    if (list.length < 100) break;
  }
  const res = existing
    ? await fetch(`${api}/repos/${repo}/issues/comments/${existing.id}`, { method: "PATCH", headers, body: JSON.stringify({ body }) })
    : await fetch(`${api}/repos/${repo}/issues/${pr}/comments`, { method: "POST", headers, body: JSON.stringify({ body }) });
  if (res.ok) {
    console.log(`${existing ? "Updated" : "Posted"} PR comment: ${((await res.json()) as { html_url?: string }).html_url}`);
  } else {
    // Fork PRs get a read-only token; the job summary still carries the full report.
    console.log(`::warning::Could not ${existing ? "update" : "post"} the PR comment (${res.status}). The report is in the job summary.`);
  }
}

export async function runPrVerify(env: NodeJS.ProcessEnv = process.env, cliPath = process.argv[1]): Promise<PrVerifySummary> {
  const base = env.BASE_SHA;
  const head = env.HEAD_SHA || "HEAD";
  const maxForms = Number(env.MAX_FORMS || 10);
  const failOnRegression = (env.FAIL_ON_REGRESSION ?? "true") === "true";
  const postComment = (env.POST_COMMENT ?? "true") === "true";
  if (!base) throw new Error("BASE_SHA is required");
  if (!SHA_RE.test(base) || !SHA_RE.test(head)) throw new Error("BASE_SHA / HEAD_SHA must be commit SHAs");
  if (/^0+$/.test(base)) throw new Error("BASE_SHA is all zeros (first push of a branch): nothing to compare against; run on pull_request");
  ensureCommit(base);
  ensureCommit(head);

  const forms = changedForms(base, head);
  console.log(`Changed form files: ${forms.length ? forms.map((f) => f.path).join(", ") : "(none)"}`);
  const tmp = fs.mkdtempSync(path.join(env.RUNNER_TEMP || os.tmpdir(), "bw-pr-"));
  const reportPath = env.REPORT_PATH || path.join(tmp, "branchwitness-xform-report.md");
  const sections: string[] = [];
  let regressions = 0;
  let errors = 0;
  for (const f of forms.slice(0, maxForms)) {
    if (!fs.existsSync(f.path) || !looksLikeForm(f.path)) {
      console.log(`Skipping ${f.path} (not an XForm)`);
      continue;
    }
    const dir = fs.mkdtempSync(path.join(tmp, "f-"));
    const basePath = f.status === "A" ? undefined : writeBase(base, f.oldPath, dir);
    const out = path.join(dir, "section.md");
    const args = [cliPath, "pr-report", "--section", "--head", f.path, "--path", f.path, "--out", out, "--json"];
    if (basePath) args.push("--base", basePath);
    console.log(`Verifying ${f.path}${basePath ? ` against ${base.slice(0, 7)}:${f.oldPath}` : " (new file)"} ...`);
    const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 15 * 60 * 1000, env });
    if (r.status === 0 || r.status === 2) {
      sections.push(fs.readFileSync(out, "utf8"));
      if (r.status === 2) regressions++;
      console.log(r.stdout.trim());
    } else {
      errors++;
      const msg = (r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ");
      sections.push(`### \`${f.path}\` · ⚠ Not verified\n\nBranchWitness could not load this file: ${msg.replace(/[<>]/g, "")}\n`);
      console.log(`::warning::${f.path}: ${msg}`);
    }
  }
  if (forms.length > maxForms) sections.push(`_${forms.length - maxForms} more changed form file(s) not verified (max-forms=${maxForms})._`);
  const runUrl =
    env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : undefined;
  const body = sections.length
    ? wrapPrComment(sections, { commit: head === "HEAD" ? git(["rev-parse", "--short", "HEAD"]).trim() : head.slice(0, 7), runUrl })
    : `${PR_REPORT_MARKER}\n## BranchWitness XLSForm verification\n\nNo XLSForm / XForm files changed in this PR.\n`;
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, body, "utf8");
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, body + "\n");
  if (sections.length && postComment) await upsertComment(env, body);
  else if (sections.length) console.log("post-comment is false: the report is in the job summary and report-path.");

  const formsVerified = sections.length - errors - (forms.length > maxForms ? 1 : 0);
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, `forms-verified=${formsVerified}\nregressions=${regressions}\nreport-path=${reportPath}\n`);
  }
  console.log(`Forms verified: ${formsVerified} · regressions: ${regressions} · not verified: ${errors}`);
  return {
    formsVerified,
    regressions,
    notVerified: errors,
    reportPath,
    exitCode: failOnRegression && regressions > 0 ? 1 : 0,
  };
}
