/**
 * Enketo (enketo-core 9.0.1 + enketo-transformer 4.2.0) as a third real XForm runtime for verifying
 * wild-corpus findings. CHT and KoboToolbox both run Enketo in production.
 *
 * Enketo is a browser library: enketo-transformer's web build needs the browser's XSLTProcessor,
 * which jsdom lacks. So both packages are bundled once with esbuild into one IIFE and run inside
 * headless Chrome via Playwright (the same browser the repo's E2E suite uses). The packages are
 * installed on first use into benchmarks/wild-corpus/.engine-deps (gitignored, not in the root
 * lockfile) with --ignore-scripts (a git dependency of enketo-core otherwise tries to download
 * PhantomJS).
 *
 * Configuration: `excludeNonRelevant: true` (Enketo's JavaRosa-consistent mode: a non-relevant
 * value is treated as blank). This is CHT's own setting (cht-core webapp/src/js/enketo/config.js)
 * and matches ODK semantics and BranchWitness's forward-fill model. CHT's XPath functions are
 * registered as in CHT (see ensureChtExtensions); they only add functions, so non-CHT forms
 * evaluate exactly as in stock Enketo.
 * Widgets are stubbed out: they only change how inputs look, not relevance logic.
 *
 * Replay protocol (same as engines.mjs): a fresh form instance per replay; answers entered one at a
 * time in form order through the real HTML inputs (`change` events), and an answer is entered only
 * if its question is relevant at that moment.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formIndex, orderedAnswers, unresolvedAnswers } from "./engines.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const depsDir = path.join(here, ".engine-deps");
const bundlePath = path.join(depsDir, "enketo-bundle.v2.js");
export const ENKETO_CORE_VERSION = "9.0.1";
export const ENKETO_TRANSFORMER_VERSION = "4.2.0";
/** libxslt compiled to WASM: Chrome 158 no longer ships XSLTProcessor; Enketo's server build also uses libxslt. */
export const XSLT_POLYFILL_VERSION = "1.0.38";
export const ENKETO_LABEL = `enketo-core ${ENKETO_CORE_VERSION} (enketo-transformer ${ENKETO_TRANSFORMER_VERSION}, headless Chrome)`;

/**
 * CHT runs Enketo with its own XPath functions (to-bikram-sambat, difference-in-months, cht:*).
 * Their source is fetched once from the cht-core commit pinned in manifest.json (AGPL-3.0) into the
 * gitignored deps dir and registered exactly as CHT's OpenrosaXpathEvaluatorBinding does.
 */
const CHT_CORE_COMMIT = "4f275112a5bb045194646ecc6dc9b2748ba26d1e";
const CHT_EXT_URL = `https://raw.githubusercontent.com/medic/cht-core/${CHT_CORE_COMMIT}/webapp/src/js/enketo/medic-xpath-extensions.js`;
export const CHT_EXTENSIONS_LABEL = `CHT XPath extensions (medic/cht-core@${CHT_CORE_COMMIT.slice(0, 7)})`;

async function ensureChtExtensions(stubDir) {
  const file = path.join(stubDir, "medic-xpath-extensions.cjs");
  if (!fs.existsSync(file)) {
    const res = await fetch(CHT_EXT_URL);
    if (!res.ok) throw new Error(`could not fetch ${CHT_EXT_URL}: ${res.status}`);
    fs.writeFileSync(file, await res.text());
  }
  return file;
}

function ensureDeps() {
  const have = (p) => fs.existsSync(path.join(depsDir, "node_modules", p, "package.json"));
  if (have("enketo-core") && have("enketo-transformer") && have("xslt-polyfill") && have("moment") && have("bikram-sambat")) return;
  fs.mkdirSync(depsDir, { recursive: true });
  if (!fs.existsSync(path.join(depsDir, "package.json"))) {
    fs.writeFileSync(path.join(depsDir, "package.json"), JSON.stringify({ name: "bw-engine-deps", private: true }));
  }
  execFileSync(
    "npm",
    ["install", "--no-audit", "--no-fund", "--ignore-scripts", `enketo-core@${ENKETO_CORE_VERSION}`, `enketo-transformer@${ENKETO_TRANSFORMER_VERSION}`, `xslt-polyfill@${XSLT_POLYFILL_VERSION}`, "moment@2.30.1", "bikram-sambat@1.8.0"],
    { cwd: depsDir, stdio: "ignore" }
  );
}

async function ensureBundle() {
  ensureDeps();
  if (fs.existsSync(bundlePath)) return fs.readFileSync(bundlePath, "utf8");
  const esbuild = createRequire(path.join(root, "package.json"))("esbuild");
  const core = path.join(depsDir, "node_modules/enketo-core");
  const stubDir = path.join(depsDir, "enketo-stubs");
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(path.join(stubDir, "widgets.js"), "export default [];\n");
  // enketo-core's config.js reads its flags from window.location.search; pin them here instead.
  const cfg = fs
    .readFileSync(path.join(core, "config.js"), "utf8")
    .replace(/excludeNonRelevant:[^\n]*/, "excludeNonRelevant: true,")
    .replace(/computeAsync:[^\n]*/, "computeAsync: false,");
  fs.writeFileSync(path.join(stubDir, "config.js"), cfg);
  const chtExt = await ensureChtExtensions(stubDir);
  const ore = path.join(depsDir, "node_modules/openrosa-xpath-evaluator/src");
  fs.writeFileSync(
    path.join(stubDir, "xpath-binding.js"),
    [
      "// Same wiring as cht-core webapp/src/js/enketo/OpenrosaXpathEvaluatorBinding.js",
      `import ExtendedXpathEvaluator from ${JSON.stringify(path.join(ore, "extended-xpath.js"))};`,
      `import openrosaExtensions from ${JSON.stringify(path.join(ore, "openrosa-extensions.js"))};`,
      `import medicExtensions from ${JSON.stringify(chtExt)};`,
      'import moment from "moment";',
      'import { toBik_text } from "bikram-sambat";',
      "const chtScriptApi = { v1: { getExtensionLib: () => null } };",
      "medicExtensions.init(() => undefined, toBik_text, moment, chtScriptApi);",
      "export default function () {",
      "  const ore = openrosaExtensions();",
      "  ore.func = Object.assign(ore.func, medicExtensions.func);",
      "  ore.process = Object.assign(ore.process, medicExtensions.process);",
      "  const evaluator = new ExtendedXpathEvaluator(new XPathEvaluator(), ore);",
      "  this.xml.jsEvaluate = evaluator.evaluate;",
      "}",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(stubDir, "entry.js"),
    [
      `import { Form } from ${JSON.stringify(path.join(core, "src/js/form.js"))};`,
      `import { transform } from ${JSON.stringify(path.join(depsDir, "node_modules/enketo-transformer/dist/enketo-transformer/web/transformer.js"))};`,
      "window.BW_ENKETO = { Form, transform };",
    ].join("\n")
  );
  await esbuild.build({
    entryPoints: [path.join(stubDir, "entry.js")],
    bundle: true,
    format: "iife",
    platform: "browser",
    outfile: bundlePath,
    logLevel: "error",
    // Only reached through the deprecated Node-only `preprocess` option, which is never passed.
    external: ["libxslt"],
    nodePaths: [path.join(depsDir, "node_modules")],
    alias: {
      "enketo/config": path.join(stubDir, "config.js"),
      "enketo/widgets": path.join(stubDir, "widgets.js"),
      "enketo/translator": path.join(core, "src/js/fake-translator.js"),
      "enketo/dialog": path.join(core, "src/js/fake-dialog.js"),
      "enketo/file-manager": path.join(core, "src/js/file-manager.js"),
      "enketo/xpath-evaluator-binding": path.join(stubDir, "xpath-binding.js"),
    },
    loader: { ".svg": "text", ".png": "empty", ".woff": "empty", ".woff2": "empty", ".css": "empty", ".scss": "empty" },
  });
  return fs.readFileSync(bundlePath, "utf8");
}

const ORIGIN = "http://enketo.branchwitness.invalid";
let browserPromise = null;
async function browser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      const { chromium } = createRequire(path.join(root, "package.json"))("playwright");
      try {
        return await chromium.launch({ headless: true, channel: "chrome" });
      } catch {
        return await chromium.launch({ headless: true });
      }
    })();
  }
  return browserPromise;
}

export async function closeEnketo() {
  if (browserPromise) {
    const b = await browserPromise;
    browserPromise = null;
    await b.close();
  }
}

/** In-page helpers (serialized into the page). */
const PAGE_HELPERS = String.raw`
window.BW = {
  html: null, model: null, form: null,
  async load(xform) {
    const t = await window.BW_ENKETO.transform({ xform });
    this.html = t.form; this.model = t.model;
    // External secondary instances: 'last-saved' is the blank primary instance (what Enketo Express
    // supplies for a new record); any other external file (CSV/XML attachments, CHT contact-summary)
    // is not available here and is supplied empty, which is reported back as a stub.
    const doc = new DOMParser().parseFromString(t.model, "text/xml");
    const primary = doc.querySelector("instance > *");
    this.stubbed = [];
    this.external = [...doc.querySelectorAll("instance[src]")].filter((i) => i.children.length === 0).map((i) => {
      const src = i.getAttribute("src") || "";
      const last = /last-saved/.test(src);
      if (!last) this.stubbed.push(i.id || src);
      const xml = last && primary ? new XMLSerializer().serializeToString(primary) : "<root/>";
      return { id: i.id, xml: new DOMParser().parseFromString(xml, "text/xml") };
    });
    return this.fresh();
  },
  fresh() {
    document.body.innerHTML = this.html;
    const el = document.querySelector("form.or");
    this.form = new window.BW_ENKETO.Form(el, { modelStr: this.model, external: this.external }, {});
    const errors = this.form.init();
    return errors.map(String);
  },
  els(path) {
    return [...document.querySelectorAll('[name="' + CSS.escape(path) + '"], [data-name="' + CSS.escape(path) + '"]')];
  },
  chains: {},
  relevant(path) {
    const els = this.els(path);
    if (els.length > 0) return els.some((e) => !e.closest(".disabled"));
    // No body element (e.g. a group that only exists in the model): evaluate the node's own and its
    // ancestors' bind relevance with Enketo's XPath evaluator against Enketo's live model.
    const chain = this.chains[path];
    if (!chain) return null;
    try {
      return chain.every(([ns, expr]) => this.form.model.evaluate(expr, "boolean", ns, 0, true) === true);
    } catch (e) {
      return null;
    }
  },
  set(path, value) {
    const els = this.els(path).filter((e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName));
    if (els.length === 0) return false;
    const vals = String(value).split(" ").filter(Boolean);
    const first = els[0];
    if (first.type === "radio" || first.type === "checkbox") {
      let hit = false;
      for (const e of els) {
        const on = first.type === "radio" ? e.value === String(value) : vals.includes(e.value);
        e.checked = on;
        hit = hit || on;
      }
      if (!hit) return false;
      first.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    if (first.tagName === "SELECT") {
      let hit = false;
      for (const o of first.options) { o.selected = first.multiple ? vals.includes(o.value) : o.value === String(value); hit = hit || o.selected; }
      if (!hit) return false;
    } else {
      first.value = String(value);
    }
    first.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  },
  replay(answers, targetPath, chains, extraTargets) {
    this.chains = chains || {};
    this.fresh();
    const skipped = [];
    const unset = [];
    for (const a of answers) {
      if (this.relevant(a.path) !== true) { skipped.push(a.name); continue; }
      if (!this.set(a.path, a.value)) unset.push(a.name);
    }
    const targets = Object.fromEntries((extraTargets || []).map((p) => [p, this.relevant(p) === true]));
    return {
      targets,
      targetVisible: this.relevant(targetPath) === true,
      targetFound: this.relevant(targetPath) !== null,
      hidden: [...new Set([...skipped, ...answers.filter((a) => this.relevant(a.path) !== true).map((a) => a.name)])],
      unset,
    };
  },
};`;

/**
 * Loads a form in Enketo once; returns a replay function (same shape as engines.mjs odkSession)
 * or the load / transform error.
 */
export async function enketoSession(xml) {
  const bundle = await ensureBundle();
  const b = await browser();
  const page = await b.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  // A private origin served from disk, so the polyfill can fetch its WASM next to itself.
  const polyfillDir = path.join(depsDir, "node_modules/xslt-polyfill");
  const files = {
    "/index.html": ["text/html; charset=utf-8", "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>"],
    "/xslt-polyfill.min.js": ["text/javascript; charset=utf-8", fs.readFileSync(path.join(polyfillDir, "xslt-polyfill.min.js"))],
  };
  await page.route(`${ORIGIN}/**`, (route) => {
    const f = files[new URL(route.request().url()).pathname];
    return f ? route.fulfill({ status: 200, contentType: f[0], body: f[1] }) : route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/index.html`);
  await page.addScriptTag({ url: `${ORIGIN}/xslt-polyfill.min.js` });
  await page.waitForFunction(() => Boolean(window.xsltPolyfillReady), null, { timeout: 30_000 });
  await page.evaluate(() => window.xsltPolyfillReady());
  await page.addScriptTag({ content: bundle });
  await page.addScriptTag({ content: PAGE_HELPERS });
  let loadErrors;
  try {
    loadErrors = await page.evaluate((x) => window.BW.load(x), xml);
  } catch (err) {
    await page.close();
    return { error: `enketo load failed: ${String(err.message ?? err).split("\n")[0].slice(0, 200)}` };
  }
  if (loadErrors.length) {
    await page.close();
    return { error: `enketo init errors: ${loadErrors.join("; ").slice(0, 200)}` };
  }
  const index = formIndex(xml);
  /** [nodeset, relevant] of a node and each ancestor that has a relevant expression. */
  const chainOf = (p) =>
    index.summary.binds
      .filter((b) => b.relevant && (p === b.nodeset || p.startsWith(b.nodeset + "/")))
      .map((b) => [b.nodeset, b.relevant]);
  return {
    async replay(inputs, target) {
      const answers = orderedAnswers(index, inputs);
      const tp = index.pathOf.get(target);
      const chains = Object.fromEntries([tp, ...answers.map((a) => a.path)].map((p) => [p, chainOf(p)]));
      const r = await page.evaluate(([a, t, c]) => window.BW.replay(a, t, c), [answers, tp, chains]);
      return {
        engine: ENKETO_LABEL,
        targetVisible: r.targetVisible,
        targetFound: r.targetFound,
        hidden: r.hidden,
        unset: r.unset,
        failed: r.unset.length,
        unresolved: unresolvedAnswers(index, inputs),
      };
    },
    pageErrors,
    /** One replay, reading the visibility of several targets at the end (short names -> boolean). */
    async replayMany(inputs, targets) {
      const answers = orderedAnswers(index, inputs);
      const paths = targets.map((t) => index.pathOf.get(t));
      const chains = Object.fromEntries([...paths, ...answers.map((a) => a.path)].map((p) => [p, chainOf(p)]));
      const r = await page.evaluate(([a, t, c, x]) => window.BW.replay(a, t, c, x), [answers, paths[0], chains, paths]);
      return { visible: Object.fromEntries(targets.map((t, i) => [t, r.targets[paths[i]]])), hidden: r.hidden, unset: r.unset };
    },
    stubbedInstances: await page.evaluate(() => window.BW.stubbed),
    close: () => page.close(),
  };
}
