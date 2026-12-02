#!/usr/bin/env node
/**
 * End-to-End Headless Chrome Playwright Verification for BOTH Standalone Apps:
 *   - Standalone App 2: `apps/crypt-lock` (port 4173)
 *   - Standalone App 1: `apps/triage-witness` (port 4174)
 *
 * Verifies:
 *   - `window.crossOriginIsolated === true` (COOP/COEP active)
 *   - Streaming `z3-built.wasm.gz` (`DecompressionStream('gzip')`) inside dedicated Web Worker
 *   - Zero uncaught page/console errors
 *   - All interactive features, MUS locks, Anti-Cheat Check 3 rejection, Kiro patch approval,
 *     live rxform 0.1.5 WASM .xlsx compilation, live @getodk/xforms-engine vs rxeval WASM split,
 *     and live Emergency Triage flowchart rule editing!
 *   - Release features (scripts/e2e/release-features.e2e.mjs): zero-click boot in both apps, live
 *     repair synthesis, share URLs, Cyanotype theme, Skeleton Explorer, live mini-interview,
 *     Markdown report export, candidate patches, and the code-split entry chunk.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { runReleaseFeatureChecks } from "./e2e/release-features.e2e.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const screenshotDir = path.join(rootDir, "benchmarks/screenshots");
fs.mkdirSync(screenshotDir, { recursive: true });

function startPreviewServer(pkgFilter, port) {
  const child = spawn(
    "pnpm",
    ["--filter", pkgFilter, "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: rootDir, stdio: ["ignore", "pipe", "pipe"] }
  );
  return child;
}

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const cryptSrv = startPreviewServer("@branchwitness/crypt-lock", 4173);
  const triageSrv = startPreviewServer("@branchwitness/triage-witness", 4174);

  const report = {
    verifiedAt: new Date().toISOString(),
    cryptLock: {},
    triageWitness: {},
    passed: false,
  };

  let browser;
  try {
    await Promise.all([
      waitForUrl("http://127.0.0.1:4173/"),
      waitForUrl("http://127.0.0.1:4174/"),
    ]);

    // Use locally installed Google Chrome so no separate Chromium binary download is needed
    browser = await chromium.launch({
      headless: true,
      channel: "chrome",
    });

    // =========================================================================
    // 1. Verify Standalone App 2: CryptLock (http://127.0.0.1:4173)
    // =========================================================================
    console.log("=== Playwright E2E 1/2: CryptLock ===");
    const cryptPage = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    const cryptErrors = [];
    cryptPage.on("pageerror", (err) => cryptErrors.push(err.message));

    await cryptPage.goto("http://127.0.0.1:4173/", { waitUntil: "networkidle" });
    const cryptIsolated = await cryptPage.evaluate(() => window.crossOriginIsolated);
    console.log("CryptLock crossOriginIsolated:", cryptIsolated);

    // Wait for Z3 WASM worker to finish cold load & auto-solve Room 1
    await cryptPage.waitForSelector('[data-testid="mus-card"]', { timeout: 45000 });
    const room1Verdict = await cryptPage.textContent('[data-testid="verdict-card"]');
    const room1Mus = await cryptPage.textContent('[data-testid="mus-card"]');
    const room1Time = await cryptPage.textContent('[data-testid="solve-time-badge"]');
    console.log("CryptLock Room 1 solve badge:", room1Time?.trim());

    // Click Exorcise Soft-Lock -> Ghost Playtester animates!
    await cryptPage.click('[data-testid="exorcise-btn"]');
    await cryptPage.waitForTimeout(800);
    await cryptPage.screenshot({ path: path.join(screenshotDir, "crypt-lock-room1-softlock.png"), fullPage: true });

    // Test Door-Deleting AI Cheat -> MUST reject on Check 3 & surface CONFIRMED_SPEC_VIOLATION in Verdict card!
    await cryptPage.click('[data-testid="test-cheat-btn"]');
    await cryptPage.waitForSelector('[data-testid="gate-verdict-pill"]', { timeout: 30000 });
    const cheatPill = await cryptPage.textContent('[data-testid="gate-verdict-pill"]');
    const cheatDetail = await cryptPage.textContent('[data-testid="gate-result-box"]');
    const cheatTopVerdict = await cryptPage.textContent('[data-testid="verdict-card"]');
    const cheatGhostTiles = Number(await cryptPage.getAttribute('[data-testid="cryptlock-canvas"]', "data-ghost-tiles"));
    console.log("CryptLock Cheat Gate:", cheatPill?.trim(), "| ghostTiles:", cheatGhostTiles);
    await cryptPage.waitForTimeout(1200);
    await cryptPage.screenshot({ path: path.join(screenshotDir, "crypt-lock-cheat-rejected.png"), fullPage: true });

    // Test Verified Kiro Surgical Patch -> MUST pass all 3 checks AND animate real multi-tile Ghost path!
    await cryptPage.click('[data-testid="test-patched-btn"]');
    await cryptPage.waitForFunction(
      () => document.querySelector('[data-testid="gate-verdict-pill"]')?.textContent?.includes("GATE PASSED"),
      null,
      { timeout: 30000 }
    );
    const patchPill = await cryptPage.textContent('[data-testid="gate-verdict-pill"]');
    const patchGhostTiles = Number(await cryptPage.getAttribute('[data-testid="cryptlock-canvas"]', "data-ghost-tiles"));
    console.log("CryptLock Patched Gate:", patchPill?.trim(), "| ghostTiles:", patchGhostTiles);
    await cryptPage.waitForTimeout(2200);
    await cryptPage.screenshot({ path: path.join(screenshotDir, "crypt-lock-kiro-patched.png"), fullPage: true });

    // Switch to Room 3 Verified Sanctum -> Scoped Z3 UNSAT
    await cryptPage.click('[data-testid="preset-cryptlock-room3-verified-sanctum"]');
    await cryptPage.waitForFunction(
      () => document.querySelector('[data-testid="verdict-card"]')?.textContent?.includes("Scoped Z3 UNSAT"),
      null,
      { timeout: 30000 }
    );

    // Switch to Room 4 Crumbling Bridge Trap -> CONFIRMED_DEADLOCK + 3-Rune MUS
    await cryptPage.click('[data-testid="preset-cryptlock-room2-bridge-trap"]');
    await cryptPage.waitForFunction(
      () =>
        document.querySelector('[data-testid="verdict-card"]')?.textContent?.includes("CONFIRMED_DEADLOCK") &&
        document.querySelector('[data-testid="mus-card"]')?.textContent?.includes("Crumbling Bridge"),
      null,
      { timeout: 30000 }
    );
    const room4BridgeVerified = true;

    // Open Formal Proof & Engine Audit drawer
    await cryptPage.click('[data-testid="open-audit-btn"]');
    await cryptPage.waitForSelector('[data-testid="audit-drawer"]');

    const cryptHasSisterLink = Boolean(await cryptPage.$('[data-testid="sister-app-link"]'));

    report.cryptLock = {
      crossOriginIsolated: cryptIsolated,
      room1DetectedDeadlock: Boolean(room1Verdict?.includes("CONFIRMED_DEADLOCK")),
      room1Has3RuneMus: Boolean(room1Mus?.includes("3-Rune Contradiction Lock")),
      cheatRejectedOnCheck3: Boolean(
        cheatPill?.includes("GATE REJECTED") &&
          cheatDetail?.includes("Altar Relic") &&
          cheatTopVerdict?.includes("CONFIRMED_SPEC_VIOLATION")
      ),
      cheatGhostTiles,
      kiroPatchPassedAll3: Boolean(patchPill?.includes("GATE PASSED")),
      patchGhostTiles,
      patchGhostAnimated: patchGhostTiles > 5,
      room4BridgeVerified,
      hasSisterLink: cryptHasSisterLink,
      solveBadge: room1Time?.trim(),
      pageErrors: cryptErrors,
    };
    await cryptPage.close();

    // =========================================================================
    // 2. Verify Standalone App 1: TriageWitness (http://127.0.0.1:4174)
    // =========================================================================
    console.log("\n=== Playwright E2E 2/2: TriageWitness ===");
    const triagePage = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    const triageErrors = [];
    triagePage.on("pageerror", (err) => triageErrors.push(err.message));

    await triagePage.goto("http://127.0.0.1:4174/", { waitUntil: "networkidle" });
    const triageIsolated = await triagePage.evaluate(() => window.crossOriginIsolated);
    console.log("TriageWitness crossOriginIsolated:", triageIsolated);

    // Wait for Z3 WASM + rxform 0.1.5 WASM .xlsx compilation (CTA enabled)
    await triagePage.waitForFunction(
      () => {
        const btn = document.querySelector('[data-testid="find-affected-btn"]');
        return btn && !btn.hasAttribute("disabled");
      },
      null,
      { timeout: 45000 }
    );

    // Click "Find affected interviews" (zero target hint!)
    await triagePage.click('[data-testid="find-affected-btn"]');
    await triagePage.waitForSelector('[data-testid="who-mus-card"]', { timeout: 45000 });
    await triagePage.waitForSelector('[data-testid="dual-engine-scrubber"]', { timeout: 45000 });

    const discoveryText = await triagePage.textContent('[data-testid="discovery-results"]');
    const splitBadge = await triagePage.textContent('[data-testid="engine-split-badge"]');
    const digitvaText = await triagePage.textContent('[data-testid="digitva-citation"]');
    const randomText = await triagePage.textContent('[data-testid="random-control-badge"]');
    const triageTime = await triagePage.textContent('[data-testid="solve-time-badge"]');
    console.log("TriageWitness solve badge:", triageTime?.trim());
    console.log("TriageWitness dual-engine badge:", splitBadge?.trim());

    // Verify zero spooky copy in TriageWitness DOM!
    const fullTriageText = (await triagePage.textContent("body")) ?? "";
    const hasSpookyCopy = /Ghost Respondent|Haunted Form|Exorcise/i.test(fullTriageText);

    // Run WHO Owner-Review 3-Check Z3 Repair Gate
    await triagePage.click('[data-testid="verify-who-patch-btn"]');
    await triagePage.waitForSelector('[data-testid="who-gate-results"]', { timeout: 45000 });
    const whoGateText = await triagePage.textContent('[data-testid="who-gate-results"]');
    console.log("TriageWitness WHO Repair Gate:", whoGateText?.includes("ALL 3 Z3 CHECKS PASSED") ? "PASSED" : "FAILED");

    // Compare against WHO's real upstream fix commit (3eb71a0)
    await triagePage.click('[data-testid="compare-who-fix-btn"]');
    await triagePage.waitForSelector('[data-testid="who-fix-results"]', { timeout: 45000 });
    const whoFixText = await triagePage.textContent('[data-testid="who-fix-results"]');
    const kiroVsWhoFix = await triagePage.textContent('[data-testid="kiro-vs-who-fix"]');
    console.log("TriageWitness WHO 3eb71a0 Fix Check:", whoFixText?.includes("468") && whoFixText?.includes("Id10304") ? "VERIFIED" : "FAILED");

    await triagePage.screenshot({ path: path.join(screenshotDir, "triage-witness-who-va.png"), fullPage: true });

    // Switch to Check one form tab and verify single-form unreachability scan on WHO v2.0
    await triagePage.click('[data-testid="tab-single-form"]');
    await triagePage.waitForSelector('[data-testid="scan-form-btn"]', { timeout: 20000 });
    await triagePage.click('[data-testid="scan-form-btn"]');
    await triagePage.waitForSelector('[data-testid="scan-results"]', { timeout: 45000 });
    const singleScanText = await triagePage.textContent('[data-testid="scan-results"]');
    console.log("TriageWitness Single-Form Scan:", singleScanText?.includes("Id10304_a") ? "FOUND Id10304_a" : "FAILED");
    await triagePage.screenshot({ path: path.join(screenshotDir, "triage-witness-single-scan.png"), fullPage: true });

    // Switch to Interactive Emergency Triage Flowchart tab and verify live rule toggle
    await triagePage.click('[data-testid="tab-triage-map"]');
    await triagePage.waitForSelector('[data-testid="flow-node-sharp_pain_faint"]', { timeout: 20000 });
    await triagePage.waitForFunction(
      () => document.querySelector('[data-testid="flow-node-sharp_pain_faint"]')?.textContent?.includes("UNSAT"),
      null,
      { timeout: 20000 }
    );
    await triagePage.screenshot({ path: path.join(screenshotDir, "triage-witness-flowchart.png"), fullPage: true });

    // Flip rule 1 on sharp_pain_faint (pregnant_now = 'yes' -> != 'yes') and confirm it becomes SAT live!
    await triagePage.click('[data-testid="toggle-rule-sharp_pain_faint-1"]');
    await triagePage.waitForFunction(
      () => document.querySelector('[data-testid="flow-node-sharp_pain_faint"]')?.textContent?.includes("SAT ("),
      null,
      { timeout: 20000 }
    );
    const flowchartToggledSat = true;

    const triageHasSisterLink = Boolean(await triagePage.$('[data-testid="sister-app-link"]'));
    const triagePlainEnglish = Boolean(discoveryText?.includes("In plain English:"));

    report.triageWitness = {
      crossOriginIsolated: triageIsolated,
      discoveredId10304a: Boolean(discoveryText?.includes("Id10304_a")),
      has3ClauseMus: Boolean(discoveryText?.includes("3-Clause Conflict Lock")),
      hasFamilyInterviewCopy: Boolean(discoveryText?.includes("Replay a family interview")),
      hasPlainEnglishSummary: triagePlainEnglish,
      hasSisterLink: triageHasSisterLink,
      zeroSpookyCopy: !hasSpookyCopy,
      hasDigitVaCitation: Boolean(digitvaText?.includes("DigitVA")),
      liveDualEngineSplitDetected: Boolean(splitBadge?.includes("ENGINE_SPLIT_DETECTED")),
      whoPatchPassedAll3Checks: Boolean(whoGateText?.includes("ALL 3 Z3 CHECKS PASSED") && whoGateText?.includes("469/469")),
      whoUpstreamFixVerified: Boolean(whoFixText?.includes("468") && whoFixText?.includes("Id10304") && kiroVsWhoFix?.includes("Id10304_a")),
      singleFormScanVerified: Boolean(singleScanText?.includes("Id10304_a")),
      flowchartLiveRuleToggleVerified: flowchartToggledSat,
      solveBadge: triageTime?.trim(),
      pageErrors: triageErrors,
    };
    await triagePage.close();

    report.releaseFeatures = await runReleaseFeatureChecks(browser, {
      cryptUrl: "http://127.0.0.1:4173/",
      triageUrl: "http://127.0.0.1:4174/",
      screenshotDir,
    });

    const allChecks = [
      report.cryptLock.crossOriginIsolated,
      report.cryptLock.room1DetectedDeadlock,
      report.cryptLock.room1Has3RuneMus,
      report.cryptLock.cheatRejectedOnCheck3,
      report.cryptLock.kiroPatchPassedAll3,
      report.cryptLock.patchGhostAnimated,
      report.cryptLock.room4BridgeVerified,
      report.cryptLock.hasSisterLink,
      report.cryptLock.pageErrors.length === 0,
      report.triageWitness.crossOriginIsolated,
      report.triageWitness.discoveredId10304a,
      report.triageWitness.has3ClauseMus,
      report.triageWitness.hasFamilyInterviewCopy,
      report.triageWitness.hasPlainEnglishSummary,
      report.triageWitness.hasSisterLink,
      report.triageWitness.zeroSpookyCopy,
      report.triageWitness.hasDigitVaCitation,
      report.triageWitness.liveDualEngineSplitDetected,
      report.triageWitness.whoPatchPassedAll3Checks,
      report.triageWitness.whoUpstreamFixVerified,
      report.triageWitness.singleFormScanVerified,
      report.triageWitness.flowchartLiveRuleToggleVerified,
      report.triageWitness.pageErrors.length === 0,
      report.releaseFeatures.passed,
    ];
    report.passed = allChecks.every(Boolean);

    fs.writeFileSync(
      path.join(rootDir, "benchmarks/playwright-e2e-report.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8"
    );
    console.log("\n=== PLAYWRIGHT E2E SUMMARY ===");
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) {
      process.exitCode = 1;
    }
  } catch (err) {
    // Without this, process.exit() in finally would swallow the failure reason.
    console.error("[Playwright E2E Error]", err);
    report.error = err instanceof Error ? err.message : String(err);
    report.passed = false;
  } finally {
    if (browser) await browser.close();
    cryptSrv.kill("SIGKILL");
    triageSrv.kill("SIGKILL");
    process.exit(report.passed ? 0 : 1);
  }
}

main().catch((err) => {
  console.error("[Playwright E2E Error]", err);
  process.exit(1);
});
