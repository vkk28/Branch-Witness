/**
 * Playwright E2E assertions for the release upgrades (invoked by scripts/run-playwright-e2e.mjs).
 *
 * CryptLock: zero-click cold-boot Ghost Playtester (no audio before a gesture), live repair
 * synthesis on Room 1 / Room 4 / a trap drawn in the Live Tile Editor, share URLs (valid and
 * malformed), the Cyanotype Night theme, and the 3-Domain Skeleton Explorer.
 * TriageWitness: zero-click blind diff + replays, the live Catch-22 mini-interview, Markdown
 * report export, MUS-guided candidate patches (single form + flowchart), the explorer, strict
 * light theme, and the entry-chunk size after code-splitting @getodk/xforms-engine.
 */
import fs from "node:fs";
import path from "node:path";

const TILE = 68;
const GUTTER = 24;
const SPOOKY = /Ghost|Haunted|Exorcis|spook|Soft-Lock Curse/i;

async function textOf(page, selector) {
  return ((await page.textContent(selector)) ?? "").trim();
}

async function waitText(page, selector, needle, timeout = 45000) {
  await page.waitForFunction(
    ([sel, n]) => document.querySelector(sel)?.textContent?.includes(n),
    [selector, needle],
    { timeout }
  );
}

async function clickTile(page, roomWidth, x, y) {
  const canvas = page.locator('[data-testid="cryptlock-canvas"]');
  const box = await canvas.boundingBox();
  const scale = box.width / (roomWidth * TILE + GUTTER * 2);
  await canvas.click({ position: { x: (GUTTER + x * TILE + TILE / 2) * scale, y: (GUTTER + y * TILE + TILE / 2) * scale } });
}

async function candidateStatuses(page) {
  return page.$$eval('[data-testid="repair-candidate"]', (els) => els.map((e) => e.getAttribute("data-status")));
}

async function cryptLockChecks(browser, baseUrl, screenshotDir) {
  const r = {};
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Count AudioContext constructions to prove no audio starts before a user gesture.
  await page.addInitScript(() => {
    window.__audioContexts = 0;
    const Orig = window.AudioContext;
    if (Orig) {
      window.AudioContext = class extends Orig {
        constructor(...args) {
          super(...args);
          window.__audioContexts++;
        }
      };
    }
  });

  // 1. Zero-click: ghost animates into the Room 1 soft-lock once WASM loads, with no clicks.
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForFunction(
    () => Number(document.querySelector('[data-testid="cryptlock-canvas"]')?.getAttribute("data-ghost-tiles")) > 0,
    null,
    { timeout: 60000 }
  );
  r.zeroClickGhostTiles = Number(await page.getAttribute('[data-testid="cryptlock-canvas"]', "data-ghost-tiles"));
  r.zeroClickGhostKind = await page.getAttribute('[data-testid="viewport"]', "data-ghost-kind");
  r.zeroClickStatus = (await textOf(page, '[data-testid="status-log"]')).includes("Zero-click");
  r.audioContextsBeforeGesture = await page.evaluate(() => window.__audioContexts);
  r.zeroClickGhost = r.zeroClickGhostTiles > 1 && r.zeroClickGhostKind === "trap" && r.zeroClickStatus;
  r.noAudioBeforeGesture = r.audioContextsBeforeGesture === 0;
  await page.screenshot({ path: path.join(screenshotDir, "crypt-lock-zero-click.png"), fullPage: true });

  // 2. Live repair synthesis on Room 1: rejected Check 3 cheat + certified repair applied & animated.
  await page.click('[data-testid="synthesize-repair-btn"]');
  await page.waitForSelector('[data-testid="repair-synthesis-results"]', { timeout: 60000 });
  const room1Statuses = await candidateStatuses(page);
  await waitText(page, ".pane-title", "Verified Repair", 20000);
  await page.waitForFunction(
    () => document.querySelector('[data-testid="viewport"]')?.getAttribute("data-ghost-kind") === "solution",
    null,
    { timeout: 20000 }
  );
  await waitText(page, '[data-testid="verdict-card"]', "PROVEN_SAFE_SCOPED", 30000);
  r.room1Synthesis = {
    statuses: room1Statuses,
    certified: room1Statuses.includes("CERTIFIED"),
    rejectedCheck3: room1Statuses.includes("REJECTED_CHECK3"),
    applied: (await textOf(page, ".pane-title")).includes("Verified Repair"),
  };
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(screenshotDir, "crypt-lock-live-repair.png"), fullPage: true });

  // 3. Room 4 (crumbling bridge): certified surgical repair reinforces the bridge.
  await page.click('[data-testid="preset-cryptlock-room2-bridge-trap"]');
  await waitText(page, '[data-testid="verdict-card"]', "CONFIRMED_DEADLOCK", 30000);
  await page.click('[data-testid="synthesize-repair-btn"]');
  await page.waitForSelector('[data-testid="repair-synthesis-results"]', { timeout: 60000 });
  const room4Statuses = await candidateStatuses(page);
  const room4Text = await textOf(page, '[data-testid="repair-synthesis-results"]');
  await waitText(page, ".pane-title", "Verified Repair", 20000);
  r.room4Synthesis = {
    statuses: room4Statuses,
    certified: room4Statuses.includes("CERTIFIED"),
    reinforcesBridge: room4Text.includes("Reinforce the Crumbling Bridge"),
  };

  // 4. Custom trap drawn in the Live Tile Editor (Room 3 + One-Way Bone Gate over the Brass Door).
  await page.click('[data-testid="preset-cryptlock-room3-verified-sanctum"]');
  await waitText(page, '[data-testid="verdict-card"]', "Scoped Z3 UNSAT", 30000);
  await page.click('[data-testid="toggle-editor-btn"]');
  await clickTile(page, 9, 4, 2);
  await waitText(page, '[data-testid="verdict-card"]', "CONFIRMED_DEADLOCK", 30000);
  r.customTrapDetected = true;

  // 5. Share Room URL (custom room), then open it in a fresh page: same room, re-proven locally.
  await page.click('[data-testid="share-room-btn"]');
  const hash = await page.evaluate(() => window.location.hash);
  r.shareHashWritten = hash.startsWith("#room=");
  const shared = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const sharedErrors = [];
  shared.on("pageerror", (e) => sharedErrors.push(e.message));
  await shared.goto(`${baseUrl}${hash}`, { waitUntil: "networkidle" });
  await waitText(shared, '[data-testid="verdict-card"]', "CONFIRMED_DEADLOCK", 60000);
  await shared.waitForFunction(
    () => Number(document.querySelector('[data-testid="cryptlock-canvas"]')?.getAttribute("data-ghost-tiles")) > 1,
    null,
    { timeout: 30000 }
  );
  r.sharedRoomLoaded = (await textOf(shared, '[data-testid="status-log"]')).length > 0 && sharedErrors.length === 0;
  await shared.goto(`${baseUrl}#room=not-a-valid-room!!`, { waitUntil: "networkidle" });
  r.malformedShareRejected = (await textOf(shared, '[data-testid="status-log"]')).includes("Share link ignored");
  await shared.close();

  // Synthesis on the custom trap (back on the first page).
  await page.click('[data-testid="toggle-editor-btn"]');
  await page.click('[data-testid="synthesize-repair-btn"]');
  await page.waitForSelector('[data-testid="repair-synthesis-results"]', { timeout: 60000 });
  const customStatuses = await candidateStatuses(page);
  r.customTrapSynthesis = { statuses: customStatuses, certified: customStatuses.includes("CERTIFIED") };

  // 6. Cyanotype Night theme (CryptLock only), then back to the light default.
  await page.click('[data-testid="theme-toggle"]');
  await page.waitForTimeout(260); // let 0.12s button color transition settle cleanly
  const night = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? null,
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  await page.screenshot({ path: path.join(screenshotDir, "crypt-lock-cyanotype.png"), fullPage: true });
  await page.click('[data-testid="theme-toggle"]');
  const day = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? null,
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  const luminance = (rgb) => (rgb.match(/\d+/g) ?? []).slice(0, 3).reduce((a, b) => a + Number(b), 0);
  r.cyanotypeTheme = night.theme === "cyanotype" && luminance(night.bg) < 200 && day.theme === null && luminance(day.bg) > 700;

  // 7. 3-Domain Skeleton Explorer: escrow v2 deadlock, v1 safe, bad repair caught on Check 3, synthesis.
  await page.click('[data-testid="open-skeleton-explorer"]');
  await page.waitForSelector('[data-testid="skeleton-explorer"]');
  const explorerRows = await page.$$eval('[data-testid="skx-ir-table"] tbody tr', (rows) => rows.length);
  await waitText(page, '[data-testid="skx-verdict"]', "CONFIRMED_DEADLOCK", 30000);
  await page.click('[data-testid="skx-synthesize"]');
  await waitText(page, '[data-testid="skx-synthesis"]', "CERTIFIED", 60000);
  await page.click('[data-testid="skx-version-v1"]');
  await waitText(page, '[data-testid="skx-verdict"]', "PROVEN_SAFE_SCOPED", 30000);
  await page.click('[data-testid="skx-cheat"]');
  await waitText(page, '[data-testid="skx-gate"]', "3 · FAIL", 30000);
  r.skeletonExplorer = { rows: explorerRows, ok: explorerRows === 3 };
  await page.screenshot({ path: path.join(screenshotDir, "crypt-lock-skeleton-explorer.png"), fullPage: false });

  r.pageErrors = errors;
  await page.close();
  r.passed = Boolean(
    r.zeroClickGhost &&
      r.noAudioBeforeGesture &&
      r.room1Synthesis.certified &&
      r.room1Synthesis.rejectedCheck3 &&
      r.room1Synthesis.applied &&
      r.room4Synthesis.certified &&
      r.room4Synthesis.reinforcesBridge &&
      r.customTrapDetected &&
      r.customTrapSynthesis.certified &&
      r.shareHashWritten &&
      r.sharedRoomLoaded &&
      r.malformedShareRejected &&
      r.cyanotypeTheme &&
      r.skeletonExplorer.ok &&
      errors.length === 0
  );
  return r;
}

async function triageChecks(browser, baseUrl, screenshotDir) {
  const r = {};
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // 0. First-paint bundle: the entry module stays under Vite's 500 kB warning size.
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const entrySrc = await page.getAttribute('script[type="module"][src]', "src");
  const entryBytes = entrySrc ? (await (await fetch(new URL(entrySrc, baseUrl))).arrayBuffer()).byteLength : Infinity;
  r.entryChunkKB = +(entryBytes / 1024).toFixed(1);
  r.entryUnderBudget = entryBytes < 500 * 1024;

  // 1. Zero-click: Sections 02-04 populate with no clicks.
  await page.waitForSelector('[data-testid="discovery-results"]', { timeout: 90000 });
  await page.waitForSelector('[data-testid="dual-engine-scrubber"]', { timeout: 60000 });
  await page.waitForSelector('[data-testid="who-gate-results"]', { timeout: 60000 });
  r.zeroClickSections = {
    finding: (await textOf(page, '[data-testid="discovery-results"]')).includes("Id10304_a"),
    engineReplay: (await textOf(page, '[data-testid="engine-split-badge"]')).includes("ENGINE_SPLIT_DETECTED"),
    gate: (await textOf(page, '[data-testid="who-gate-results"]')).includes("ALL 3 Z3 CHECKS PASSED"),
  };
  r.lightTheme = await page.evaluate(
    () => !document.documentElement.dataset.theme && getComputedStyle(document.body).backgroundColor === "rgb(250, 249, 246)"
  );

  // 2. Live Catch-22 mini-interview.
  await page.waitForFunction(
    () => {
      const b = document.querySelector('[data-testid="live-load-witness"]');
      return b && !b.hasAttribute("disabled");
    },
    null,
    { timeout: 60000 }
  );
  await page.click('[data-testid="live-load-witness"]');
  await waitText(page, '[data-testid="live-before-Id10304_a"]', "ASKED", 20000);
  const afterWitness = await textOf(page, '[data-testid="live-after-Id10304_a"]');
  await page.click('[data-testid="live-load-conflict"]');
  await waitText(page, '[data-testid="live-after-Id10305"]', "shown", 20000);
  await page.click('[data-testid="live-answer-Id10305-no"]');
  await waitText(page, '[data-testid="live-after-Id10334"]', "shown", 20000);
  await page.click('[data-testid="live-answer-Id10334-yes"]');
  const afterNoYes = await textOf(page, '[data-testid="live-after-Id10304_a"]');
  await page.click('[data-testid="live-answer-Id10305-yes"]');
  await waitText(page, '[data-testid="live-after-Id10334"]', "hidden", 20000);
  const afterYes = await textOf(page, '[data-testid="live-after-Id10304_a"]');
  r.liveInterview = {
    witnessAskedInBaseline: true,
    lockedAfterWitness: afterWitness.includes("LOCKED OUT"),
    lockedWithId10305NoId10334Yes: afterNoYes.includes("LOCKED OUT"),
    lockedWithId10305Yes: afterYes.includes("LOCKED OUT"),
  };
  await page.locator('[data-testid="live-interview"]').screenshot({ path: path.join(screenshotDir, "triage-witness-live-interview.png") });

  // 3. Markdown report export.
  const [download] = await Promise.all([page.waitForEvent("download"), page.click('[data-testid="export-report-btn"]')]);
  const reportPath = await download.path();
  const md = reportPath ? fs.readFileSync(reportPath, "utf8") : "";
  r.markdownReport = {
    filename: download.suggestedFilename(),
    hasSha256: /\| `[0-9a-f]{64}` \|/.test(md),
    hasZ3Scope: md.includes("Z3 5.4.1") && md.includes("Scoped Z3 UNSAT"),
    hasMus: md.includes("Deletion-minimal MUS"),
    hasEngineReplay: md.includes("@getodk/xforms-engine") && md.includes("rxeval"),
    hasOwnerReviewDiff: md.includes("Verified Kiro Patch Preview (For Owner Review)") && md.includes("```diff"),
    zeroSpooky: !SPOOKY.test(md),
  };

  // 4. Check one form: MUS-guided single-clause candidate patches for Id10304_a.
  await page.click('[data-testid="tab-single-form"]');
  await page.click('[data-testid="scan-form-btn"]');
  await page.waitForSelector('[data-testid="scan-results"]', { timeout: 90000 });
  await page.click('[data-testid="synthesize-repair-Id10304_a"]');
  await page.waitForSelector('[data-testid="scan-results"] [data-testid="repair-results"]', { timeout: 90000 });
  const scanStatuses = await candidateStatuses(page);
  const scanRepairText = await textOf(page, '[data-testid="repair-results"]');
  r.singleFormRepairs = {
    statuses: scanStatuses,
    certified: scanStatuses.filter((s) => s === "CERTIFIED").length === 2,
    rejectedCheck3: scanStatuses.includes("REJECTED_CHECK3"),
    ownerReviewCopy: scanRepairText.includes("FOR OWNER REVIEW"),
    bothEnginesReplayed: scanRepairText.includes("@getodk/xforms-engine") && scanRepairText.includes("rxeval"),
  };
  await page.screenshot({ path: path.join(screenshotDir, "triage-witness-candidate-patches.png"), fullPage: true });

  // 4b. Download Patched .xlsx (For Owner Review): rxform recompile + 3-check gate + both engines first.
  const [xlsxDownload] = await Promise.all([
    page.waitForEvent("download", { timeout: 120000 }),
    page.locator('[data-testid="download-patched-xlsx-btn"]').first().click(),
  ]);
  await page.waitForSelector('[data-testid="patched-xlsx-status"]', { timeout: 120000 });
  const xlsxStatus = await page.getAttribute('[data-testid="patched-xlsx-status"]', "data-status");
  const xlsxStatusText = await textOf(page, '[data-testid="patched-xlsx-status"]');
  const xlsxPath = await xlsxDownload.path();
  const xlsxBytes = xlsxPath ? fs.readFileSync(xlsxPath) : Buffer.alloc(0);
  r.patchedXlsxDownload = {
    filename: xlsxDownload.suggestedFilename(),
    status: xlsxStatus,
    isZip: xlsxBytes.subarray(0, 2).toString() === "PK",
    bytes: xlsxBytes.length,
    gatePassed: xlsxStatusText.includes("Check 1: UNSAT · Check 2: SAT · Check 3: UNSAT"),
    bothEngines: xlsxStatusText.includes("@getodk/xforms-engine") && xlsxStatusText.includes("rxeval"),
    singleCell: /only cell [A-Z]+\d+ of the survey sheet changed/.test(xlsxStatusText),
  };

  // 5. Triage flowchart editor: candidates for the locked node, apply one, node becomes SAT.
  await page.click('[data-testid="tab-triage-map"]');
  await waitText(page, '[data-testid="flow-node-sharp_pain_faint"]', "UNSAT", 30000);
  await page.click('[data-testid="synthesize-flow-repair-sharp_pain_faint"]');
  await page.waitForSelector('[data-testid="flow-node-sharp_pain_faint"] [data-testid="repair-results"]', { timeout: 30000 });
  const flowStatuses = await candidateStatuses(page);
  await page.click('[data-testid="flow-node-sharp_pain_faint"] [data-testid="apply-repair-btn"]');
  await waitText(page, '[data-testid="flow-node-sharp_pain_faint"]', "SAT (", 30000);
  r.flowchartRepairs = {
    statuses: flowStatuses,
    certified: flowStatuses.includes("CERTIFIED"),
    rejectedCheck3: flowStatuses.includes("REJECTED_CHECK3"),
    appliedBecameSat: true,
  };

  // 6. Explorer (clinical-safe copy) + zero spooky copy anywhere in the DOM.
  await page.click('[data-testid="open-skeleton-explorer"]');
  await page.waitForSelector('[data-testid="skeleton-explorer"]');
  await waitText(page, '[data-testid="skx-verdict"]', "CONFIRMED_DEADLOCK", 30000);
  const rows = await page.$$eval('[data-testid="skx-ir-table"] tbody tr', (els) => els.length);
  const body = (await page.textContent("body")) ?? "";
  r.skeletonExplorer = { rows, ok: rows === 3 };
  r.zeroSpookyCopy = !SPOOKY.test(body);

  r.pageErrors = errors;
  await page.close();
  r.passed = Boolean(
    r.entryUnderBudget &&
      r.zeroClickSections.finding &&
      r.zeroClickSections.engineReplay &&
      r.zeroClickSections.gate &&
      r.lightTheme &&
      r.liveInterview.lockedAfterWitness &&
      r.liveInterview.lockedWithId10305NoId10334Yes &&
      r.liveInterview.lockedWithId10305Yes &&
      Object.values(r.markdownReport).every((v) => v === true || typeof v === "string") &&
      r.singleFormRepairs.certified &&
      r.singleFormRepairs.rejectedCheck3 &&
      r.singleFormRepairs.ownerReviewCopy &&
      r.singleFormRepairs.bothEnginesReplayed &&
      r.patchedXlsxDownload.status === "ok" &&
      r.patchedXlsxDownload.isZip &&
      r.patchedXlsxDownload.gatePassed &&
      r.patchedXlsxDownload.bothEngines &&
      r.patchedXlsxDownload.singleCell &&
      /_owner_review\.xlsx$/.test(r.patchedXlsxDownload.filename) &&
      r.flowchartRepairs.certified &&
      r.flowchartRepairs.rejectedCheck3 &&
      r.skeletonExplorer.ok &&
      r.zeroSpookyCopy &&
      errors.length === 0
  );
  return r;
}

export async function runReleaseFeatureChecks(browser, { cryptUrl, triageUrl, screenshotDir }) {
  console.log("\n=== Playwright E2E 3/4: CryptLock release features ===");
  const cryptLock = await cryptLockChecks(browser, cryptUrl, screenshotDir);
  console.log(JSON.stringify(cryptLock, null, 2));
  console.log("\n=== Playwright E2E 4/4: TriageWitness release features ===");
  const triageWitness = await triageChecks(browser, triageUrl, screenshotDir);
  console.log(JSON.stringify(triageWitness, null, 2));
  return { cryptLock, triageWitness, passed: cryptLock.passed && triageWitness.passed };
}
