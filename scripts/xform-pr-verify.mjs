#!/usr/bin/env node
/**
 * XLSForm / XForm pull-request verification (used by .github/workflows/xform-pr-verify.yml).
 *
 * 1. Lists .xlsx / .xml files added, modified or renamed between BASE_SHA and HEAD_SHA.
 * 2. For each one that is a form, runs `branchwitness pr-report` (blind diff against the base
 *    version, rxeval replay, single-form scan, For Owner Review candidate patches).
 * 3. Writes the combined Markdown to the job summary and to $REPORT_PATH, and creates or updates
 *    ONE pull-request comment (found by its hidden marker). On fork PRs the token is read-only,
 *    so the comment step is skipped with a warning and the job summary still has the report.
 *
 * Env: BASE_SHA, HEAD_SHA (required), PR_NUMBER, GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL,
 *      GITHUB_STEP_SUMMARY, GITHUB_SERVER_URL, GITHUB_RUN_ID, REPORT_PATH, MAX_FORMS (default 10),
 *      FAIL_ON_REGRESSION ("true" by default: exit 1 when a PR makes a question unreachable).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(toolRoot, "packages/branchwitness-cli/dist/cli.js");
const { wrapPrComment, PR_REPORT_MARKER } = await import(path.join(toolRoot, "packages/branchwitness-cli/dist/pr-report.js"));

const env = process.env;
const BASE = env.BASE_SHA;
const HEAD = env.HEAD_SHA ?? "HEAD";
const MAX_FORMS = Number(env.MAX_FORMS ?? 10);
const FAIL_ON_REGRESSION = (env.FAIL_ON_REGRESSION ?? "true") === "true";
const SKIP = [/^node_modules\//, /\/node_modules\//, /^vendor\//, /(^|\/)dist\//, /^benchmarks\//, /^\.github\//];

if (!BASE) {
  console.error("BASE_SHA is required");
  process.exit(1);
}
const SHA_RE = /^[0-9a-fA-F]{7,40}$|^HEAD$/;
if (!SHA_RE.test(BASE) || !SHA_RE.test(HEAD)) {
  console.error("BASE_SHA / HEAD_SHA must be commit SHAs");
  process.exit(1);
}

const git = (args, opts = {}) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });

/** [{ status, oldPath, path }] for added / modified / renamed form files. */
function changedForms() {
  const out = git(["diff", "--name-status", "--find-renames", "--diff-filter=AMR", `${BASE}...${HEAD}`, "--", "*.xlsx", "*.xml"]);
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
function looksLikeForm(file) {
  if (file.endsWith(".xml")) {
    const head = fs.readFileSync(file, "utf8").slice(0, 4000);
    return /<h:html/.test(head) && /xforms/i.test(head);
  }
  return true; // .xlsx: rxform decides (non-XLSForm workbooks fail to convert and are reported as skipped)
}

function writeBase(oldPath, dir) {
  try {
    const buf = execFileSync("git", ["show", `${BASE}:${oldPath}`], { maxBuffer: 64 * 1024 * 1024 });
    const file = path.join(dir, `base${path.extname(oldPath)}`);
    fs.writeFileSync(file, buf);
    return file;
  } catch {
    return undefined; // file did not exist at base
  }
}

async function upsertComment(body) {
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
  let existing = null;
  for (let page = 1; page <= 10 && !existing; page++) {
    const res = await fetch(`${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`, { headers });
    if (!res.ok) break;
    const list = await res.json();
    existing = list.find((c) => typeof c.body === "string" && c.body.includes(PR_REPORT_MARKER)) ?? null;
    if (list.length < 100) break;
  }
  const res = existing
    ? await fetch(`${api}/repos/${repo}/issues/comments/${existing.id}`, { method: "PATCH", headers, body: JSON.stringify({ body }) })
    : await fetch(`${api}/repos/${repo}/issues/${pr}/comments`, { method: "POST", headers, body: JSON.stringify({ body }) });
  if (res.ok) {
    console.log(`${existing ? "Updated" : "Posted"} PR comment: ${(await res.json()).html_url}`);
  } else {
    // Fork PRs get a read-only token; the job summary still carries the full report.
    console.log(`::warning::Could not ${existing ? "update" : "post"} the PR comment (${res.status}). The report is in the job summary.`);
  }
}

const forms = changedForms();
console.log(`Changed form files: ${forms.length ? forms.map((f) => f.path).join(", ") : "(none)"}`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bw-pr-"));
const sections = [];
let regressions = 0;
let errors = 0;

for (const f of forms.slice(0, MAX_FORMS)) {
  if (!fs.existsSync(f.path) || !looksLikeForm(f.path)) {
    console.log(`Skipping ${f.path} (not an XForm)`);
    continue;
  }
  const dir = fs.mkdtempSync(path.join(tmp, "f-"));
  const basePath = f.status === "A" ? undefined : writeBase(f.oldPath, dir);
  const out = path.join(dir, "section.md");
  const args = [cli, "pr-report", "--section", "--head", f.path, "--path", f.path, "--out", out, "--json"];
  if (basePath) args.push("--base", basePath);
  console.log(`Verifying ${f.path}${basePath ? ` against ${BASE.slice(0, 7)}:${f.oldPath}` : " (new file)"} ...`);
  const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 15 * 60 * 1000 });
  if (r.status === 0 || r.status === 2) {
    sections.push(fs.readFileSync(out, "utf8"));
    if (r.status === 2) regressions++;
    console.log(r.stdout.trim());
  } else {
    errors++;
    const msg = (r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ");
    sections.push(`### \`${f.path}\` · ⚠️ Not verified\n\nBranchWitness could not load this file: ${msg.replace(/[<>]/g, "")}\n`);
    console.log(`::warning::${f.path}: ${msg}`);
  }
}
if (forms.length > MAX_FORMS) sections.push(`_${forms.length - MAX_FORMS} more changed form file(s) not verified (MAX_FORMS=${MAX_FORMS})._`);

const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
  ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
  : undefined;
const body = sections.length
  ? wrapPrComment(sections, { commit: HEAD === "HEAD" ? git(["rev-parse", "--short", "HEAD"]).trim() : HEAD.slice(0, 7), runUrl })
  : `${PR_REPORT_MARKER}\n## BranchWitness XLSForm verification\n\nNo XLSForm / XForm files changed in this PR.\n`;

if (env.REPORT_PATH) fs.writeFileSync(env.REPORT_PATH, body, "utf8");
if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, body + "\n");
if (sections.length) await upsertComment(body);

console.log(`Forms verified: ${sections.length - errors} · regressions: ${regressions} · not verified: ${errors}`);
process.exit(FAIL_ON_REGRESSION && regressions > 0 ? 1 : 0);
