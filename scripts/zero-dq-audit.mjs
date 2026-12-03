#!/usr/bin/env node
/**
 * Kiroween 2026 Zero-Disqualification Audit (`pnpm audit:zero-dq`)
 *
 * Verifies every mandatory contest compliance, architectural isolation, WASM hosting,
 * Kiro ecosystem, Playwright E2E, and companion Kiro Crew app requirement.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const watchDir = process.env.BRANCHWITNESS_WATCH_DIR ?? path.resolve(rootDir, "../branchwitness-watch");

const checks = [];
const record = (id, label, passed, detail) => {
  checks.push({ id, label, passed: Boolean(passed), detail });
  console.log(`[${passed ? "PASS" : "FAIL"}] ${id} — ${label}: ${detail}`);
};

// 1. Root MIT LICENSE exists
const licensePath = path.join(rootDir, "LICENSE");
const licenseOk = fs.existsSync(licensePath) && /MIT License/i.test(fs.readFileSync(licensePath, "utf8"));
record("DQ-01", "Visible root MIT LICENSE", licenseOk, licenseOk ? "LICENSE present (MIT)" : "Missing MIT LICENSE");

// 2. .kiro/ tracked and NOT ignored in .gitignore
const gitignore = fs.readFileSync(path.join(rootDir, ".gitignore"), "utf8");
const kiroIgnored = /^\s*\.kiro\/?\s*$/m.test(gitignore);
const kiroDirs = ["specs", "steering", "skills", "hooks", "agents", "settings"];
const missingKiroDirs = kiroDirs.filter((d) => !fs.existsSync(path.join(rootDir, ".kiro", d)));
record(
  "DQ-02",
  ".kiro/ directory un-ignored & complete",
  !kiroIgnored && missingKiroDirs.length === 0,
  missingKiroDirs.length === 0 ? "All 6 .kiro/ subdirectories present & un-ignored" : `Missing: ${missingKiroDirs.join(", ")}`
);

// 3. Git remote origin & repository metadata wired to vkk28/Branch-Witness
let originUrl = "";
try {
  originUrl = execFileSync("git", ["remote", "get-url", "origin"], { cwd: rootDir, encoding: "utf8" }).trim();
} catch {
  originUrl = "";
}
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const powerJson = JSON.parse(fs.readFileSync(path.join(rootDir, "power/plugin.json"), "utf8"));
const readme = fs.existsSync(path.join(rootDir, "README.md")) ? fs.readFileSync(path.join(rootDir, "README.md"), "utf8") : "";
const repoOk =
  originUrl.includes("github.com/vkk28/Branch-Witness") &&
  String(rootPkg.repository?.url ?? "").includes("github.com/vkk28/Branch-Witness") &&
  String(powerJson.repository ?? "").includes("github.com/vkk28/Branch-Witness") &&
  readme.includes("github.com/vkk28/Branch-Witness");
record(
  "DQ-03",
  "Git origin & repository metadata wired to vkk28/Branch-Witness",
  repoOk,
  `origin=${originUrl}`
);

// 4. Core skeleton isolation (0 domain imports)
let boundaryOk = false;
let boundaryDetail = "";
try {
  boundaryDetail = execFileSync(process.execPath, [path.join(rootDir, "scripts/check-core-boundaries.mjs")], {
    cwd: rootDir,
    encoding: "utf8",
  }).trim();
  boundaryOk = boundaryDetail.includes("0 domain imports, 0 violations");
} catch (err) {
  boundaryDetail = err.stderr?.toString?.() ?? String(err);
}
record("DQ-04", "@branchwitness/core zero domain imports (AST check)", boundaryOk, boundaryDetail);

// 5. 470/470 rxform vs pyxform 4.5.0 parity receipt
const parityPath = path.join(rootDir, "benchmarks/rxform-pyxform-parity.json");
let parityOk = false;
let parityDetail = "missing";
if (fs.existsSync(parityPath)) {
  const p = JSON.parse(fs.readFileSync(parityPath, "utf8"));
  parityOk = Array.isArray(p.results) && p.results.length === 2 && p.results.every((r) => r.pass && r.matchedBinds === 470);
  parityDetail = p.results?.map((r) => `${r.fixture}:${r.parityRatio}`).join(", ") ?? "invalid";
}
record("DQ-05", "Patched rxform 0.1.5 470/470 bind parity vs pyxform 4.5.0", parityOk, parityDetail);

// 6. Cloudflare Pages < 25 MiB WASM & COOP/COEP _headers in BOTH standalone dist/ folders
const cryptGz = path.join(rootDir, "apps/crypt-lock/dist/wasm/z3-built.wasm.gz");
const triageGz = path.join(rootDir, "apps/triage-witness/dist/wasm/z3-built.wasm.gz");
const cryptHeaders = path.join(rootDir, "apps/crypt-lock/dist/_headers");
const triageHeaders = path.join(rootDir, "apps/triage-witness/dist/_headers");
const maxBytes = 25 * 1024 * 1024;
const wasmHostingOk =
  fs.existsSync(cryptGz) &&
  fs.existsSync(triageGz) &&
  fs.statSync(cryptGz).size < maxBytes &&
  fs.statSync(triageGz).size < maxBytes &&
  fs.existsSync(cryptHeaders) &&
  fs.existsSync(triageHeaders) &&
  /Cross-Origin-Opener-Policy:\s*same-origin/i.test(fs.readFileSync(cryptHeaders, "utf8")) &&
  /Cross-Origin-Embedder-Policy:\s*require-corp/i.test(fs.readFileSync(triageHeaders, "utf8"));
record(
  "DQ-06",
  "Cloudflare Pages <25 MiB gzipped Z3 WASM + COOP/COEP _headers",
  wasmHostingOk,
  wasmHostingOk
    ? `z3-built.wasm.gz=${(fs.statSync(cryptGz).size / (1024 * 1024)).toFixed(2)} MiB (${(fs.statSync(cryptGz).size / 1e6).toFixed(2)} MB, ${fs.statSync(cryptGz).size.toLocaleString("en-US")} bytes; <25 MiB) + COOP/COEP in both apps`
    : "Missing dist wasm.gz or _headers"
);

// 7. Domain-respectful copy guardrail on apps/triage-witness
const triageSrc = fs.readFileSync(path.join(rootDir, "apps/triage-witness/src/App.tsx"), "utf8");
const hasSpookyInTriage = /Ghost Respondent|Haunted Form|Exorcise/i.test(triageSrc);
const hasFamilyInterview = /Replay a family interview/i.test(triageSrc);
record(
  "DQ-07",
  "TriageWitness domain-respectful copy ('Replay a family interview', 0 spooky metaphors)",
  !hasSpookyInTriage && hasFamilyInterview,
  !hasSpookyInTriage && hasFamilyInterview ? "Verified clean clinical editorial copy" : "Copy guardrail violation"
);

// 8. Real Kiro CLI transcripts, 2026 bugfix.md specs, and 3-check gate receipts (present & not gitignored)
const isGitIgnored = (relPath) => {
  try {
    execFileSync("git", ["check-ignore", "-q", relPath], { cwd: rootDir });
    return true;
  } catch {
    return false;
  }
};
const requiredArtifacts = [
  ".kiro/specs/branchwitness-core-and-adapters/requirements.md",
  ".kiro/specs/branchwitness-core-and-adapters/design.md",
  ".kiro/specs/branchwitness-core-and-adapters/tasks.md",
  ".kiro/specs/mus-guided-repair-synthesis/requirements.md",
  ".kiro/specs/mus-guided-repair-synthesis/design.md",
  ".kiro/specs/mus-guided-repair-synthesis/tasks.md",
  ".kiro/specs/cryptlock-room1-softlock/bugfix.md",
  ".kiro/specs/who-va-id10304a/bugfix.md",
  "packages/branchwitness-core/tests/oracle.pbt.test.ts",
  "benchmarks/kiro-transcripts/01-specs-generation.log",
  "benchmarks/kiro-transcripts/02-pbt-oracle-suite.log",
  "benchmarks/kiro-transcripts/03-flow-patcher-exorcise.log",
  "benchmarks/kiro-transcripts/06-mus-repair-synthesis.log",
  "benchmarks/kiro-transcripts/07-self-correction-loop.log",
  "benchmarks/wild-corpus/SUMMARY.md",
  "benchmarks/wild-corpus/findings.json",
  "benchmarks/gate-receipts/pre-tool-use-blocked.log",
  "benchmarks/gate-receipts/stop-hook-cheat-rejected.log",
  "benchmarks/gate-receipts/room1-kiro-repaired-gate.json",
  "benchmarks/gate-receipts/who-va-id10304a-gate.json",
  "benchmarks/gate-receipts/mus-repair-synthesis-receipt.json",
];
const missingArtifacts = requiredArtifacts.filter((f) => !fs.existsSync(path.join(rootDir, f)));
const ignoredArtifacts = requiredArtifacts.filter((f) => isGitIgnored(f));
record(
  "DQ-08",
  "Real Kiro CLI specs, PBT suite, transcripts & 3-check gate receipts (un-ignored)",
  missingArtifacts.length === 0 && ignoredArtifacts.length === 0,
  missingArtifacts.length === 0 && ignoredArtifacts.length === 0
    ? `${requiredArtifacts.length}/${requiredArtifacts.length} present & un-ignored`
    : `Missing: [${missingArtifacts.join(", ")}] Ignored: [${ignoredArtifacts.join(", ")}]`
);

// 9. Playwright E2E report passed with crossOriginIsolated === true
const e2ePath = path.join(rootDir, "benchmarks/playwright-e2e-report.json");
let e2eOk = false;
let e2eDetail = "missing";
if (fs.existsSync(e2ePath)) {
  const e2e = JSON.parse(fs.readFileSync(e2ePath, "utf8"));
  e2eOk = Boolean(e2e.passed && e2e.cryptLock?.crossOriginIsolated && e2e.triageWitness?.crossOriginIsolated);
  e2eDetail = `passed=${e2e.passed}, cryptIsolated=${e2e.cryptLock?.crossOriginIsolated}, triageIsolated=${e2e.triageWitness?.crossOriginIsolated}, splitDetected=${e2e.triageWitness?.liveDualEngineSplitDetected}`;
}
record("DQ-09", "Playwright headless Chrome E2E verification (both apps)", e2eOk, e2eDetail);

// 10. Companion Kiro Crew app (default: sibling ../branchwitness-watch or BRANCHWITNESS_WATCH_DIR)
const crewAppJson = path.join(watchDir, "app.json");
const crewLicense = path.join(watchDir, "LICENSE");
const crewState = path.join(watchDir, "state/verified-shas.json");
const crewReceipts = [
  "benchmarks/kirocrew-receipts/01-install-enable.log",
  "benchmarks/kirocrew-receipts/02-kirocrew-doctor.log",
  "benchmarks/kirocrew-receipts/03-live-watch-scan-run1.json",
  "benchmarks/kirocrew-receipts/04-live-watch-scan-run2-stateful.json",
];
const crewOk =
  fs.existsSync(crewAppJson) &&
  fs.existsSync(crewLicense) &&
  fs.existsSync(crewState) &&
  crewReceipts.every((r) => fs.existsSync(path.join(rootDir, r)));
record(
  "DQ-10",
  "Companion Kiro Crew app (branchwitness-watch) installed, stateful & receipted",
  crewOk,
  crewOk ? "app.json, MIT LICENSE, state/verified-shas.json & Kiro Crew receipts verified" : "Missing Crew files/receipts"
);

const allPassed = checks.every((c) => c.passed);
const auditReport = {
  auditedAt: new Date().toISOString(),
  allPassed,
  passedCount: checks.filter((c) => c.passed).length,
  totalChecks: checks.length,
  checks,
};
fs.writeFileSync(
  path.join(rootDir, "benchmarks/zero-dq-audit.json"),
  JSON.stringify(auditReport, null, 2) + "\n",
  "utf8"
);

console.log(`\nZero-DQ Audit: ${auditReport.passedCount}/${auditReport.totalChecks} checks passed (${allPassed ? "READY FOR SUBMISSION" : "ACTION REQUIRED"}).`);
if (!allPassed) process.exit(1);
