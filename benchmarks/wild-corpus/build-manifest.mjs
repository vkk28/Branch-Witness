#!/usr/bin/env node
/**
 * Builds the wild XLSForm corpus manifest (benchmarks/wild-corpus/manifest.json).
 *
 * For each source repository: pins the current default-branch commit SHA, records the license,
 * lists .xlsx XLSForms (falling back to .xml XForms when a repo ships no .xlsx), downloads each file
 * at the pinned commit into .cache/ (gitignored: third-party workbooks are NOT committed), and
 * records its SHA-256. Re-running with an existing manifest re-downloads exactly the pinned files.
 *
 * Usage:  node benchmarks/wild-corpus/build-manifest.mjs [--refresh]   (needs `gh` auth for the API)
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cacheDir = path.join(here, ".cache");
const manifestPath = path.join(here, "manifest.json");
const MAX_PER_REPO = 30;
const MAX_DOWNLOADS_PER_REPO = 60;

/** Curated sources: real deployed or published survey / health-program forms (engine test fixtures excluded). */
const SOURCES = [
  { repo: "SwissTPH/WHO-VA", domain: "Verbal autopsy (WHO 2022 instrument)" },
  { repo: "SwissTPH/cdss_tchad", domain: "Clinical decision support (Chad)" },
  { repo: "medic/cht-core", domain: "Community health (CHT default + COVID-19 configs)", pathPrefix: "config/" },
  { repo: "medic/cht-pih-malawi-app", domain: "Community health workers (PIH Malawi)" },
  { repo: "medic/config-covid", domain: "COVID-19 community response (CHT)" },
  { repo: "medic/config-covid-vaccine-reference", domain: "COVID-19 vaccination (CHT reference)" },
  { repo: "DIGI-UW/key-pops-config", domain: "HIV key-population services (CHT)" },
  { repo: "DIGI-UW/mydhi-cht-config", domain: "mHealth (Jamaica, CHT)" },
  { repo: "Integrate-Health/ih-chws-cht-app", domain: "Community health workers (Togo, CHT)" },
  { repo: "IntelliSOFT-Consulting/cht-config", domain: "Community health (Kenya, CHT)" },
  { repo: "guilddigital/supervisor-config", domain: "Refugee-settlement VHT supervision (CHT)" },
  { repo: "Raghavkarki/Possible-dhulikhel-cht-config", domain: "Community health (Nepal, CHT)" },
  { repo: "ktsolegnagbo/guinee-cht-dev", domain: "Community health (Guinea, CHT)" },
  { repo: "SaadNamoune/HealthFlow-DZ", domain: "Primary care (Algeria, CHT)" },
  { repo: "Datharm-Org/kano_mchtrack", domain: "Maternal & child health (Kano, Nigeria)" },
  { repo: "dev-lynne/malaria-cht", domain: "Malaria case management (CHT)" },
  { repo: "AsinineFatuity/malaria-surveillance", domain: "Malaria surveillance (CHT)" },
  { repo: "Brink-Innovation/disease-surveillance", domain: "Disease surveillance (CHT)" },
  { repo: "sacids/afydadata-backend", domain: "One Health disease surveillance (Tanzania)" },
  { repo: "khalilurrrahmanridoykhan/ComMicPlanV2_BRAC_NEW_UPDATE", domain: "Immunization micro-planning (BRAC, Bangladesh)" },
  { repo: "cims-bioko/odk-forms", domain: "Malaria household surveys (Bioko Island)" },
  { repo: "OpenHDS/openhds-tablet", domain: "Health & demographic surveillance (HDSS)" },
  { repo: "unicefuganda/uSurvey", domain: "Household surveys (UNICEF Uganda)" },
  { repo: "getodk/sample-forms", domain: "ODK published sample forms", pathPrefix: "xml-examples/" },
  { repo: "Mohammed-ElDesouky/Fully-functional-KoboToolbox-surveys-xlsx", domain: "KoboToolbox surveys" },
  { repo: "brendenandoseh-code/cepa-household-survey-odk", domain: "Household survey (ODK)" },
  { repo: "moyinoluwaagbo/ckd-kobotoolbox-survey", domain: "Chronic kidney disease survey (Kobo)" },
];

const SKIP_PATH = /(^|\/)(test|tests|spec|fixtures?|node_modules|dist|build|\.github|translations?|i18n)(\/|$)|pom\.xml$|AndroidManifest|\/res\//i;

const gh = (args) => JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const cacheFile = (repo, commit, p) => path.join(cacheDir, repo.replace("/", "__"), commit.slice(0, 12), p);

async function download(repo, commit, p) {
  const file = cacheFile(repo, commit, p);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const url = `https://raw.githubusercontent.com/${repo}/${commit}/${p.split("/").map(encodeURIComponent).join("/")}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

async function build() {
  const files = [];
  const repos = [];
  for (const src of SOURCES) {
    let meta;
    try {
      meta = gh([`repos/${src.repo}`]);
    } catch (err) {
      console.log(`skip ${src.repo}: ${String(err).slice(0, 120)}`);
      continue;
    }
    const commit = gh([`repos/${src.repo}/commits/${meta.default_branch}`]).sha;
    const tree = gh([`repos/${src.repo}/git/trees/${commit}?recursive=1`]).tree.filter((t) => t.type === "blob");
    const inScope = (p) => (!src.pathPrefix || p.startsWith(src.pathPrefix)) && !SKIP_PATH.test(p);
    const xlsx = tree.filter((t) => /\.xlsx$/i.test(t.path) && inScope(t.path) && !/~\$/.test(t.path));
    // Compiled XForms live in form folders; other .xml (configs, build files, translations) is skipped unread.
    const xml = tree.filter((t) => /\.xml$/i.test(t.path) && inScope(t.path) && /(^|\/)(forms?|xforms?|xml-examples)\//i.test(t.path));
    const xlsxBases = new Set(xlsx.map((t) => t.path.replace(/\.xlsx$/i, "")));
    // The repo's own compiled XForm next to an .xlsx (e.g. CHT configs compiled with cht-conf) is
    // pinned too: it is the fallback when a workbook uses tool-specific types (db:person, tel, ...).
    const xmlByBase = new Map(xml.map((t) => [t.path.replace(/\.xml$/i, ""), t]));
    // Prefer the XLSForm source; use a compiled .xml only when no .xlsx with the same basename exists.
    const picked = [...xlsx, ...xml.filter((t) => !xlsxBases.has(t.path.replace(/\.xml$/i, "")))]
      .sort((a, b) => a.path.localeCompare(b.path));
    const seen = new Set();
    let kept = 0;
    let downloads = 0;
    for (const t of picked) {
      if (kept >= MAX_PER_REPO || downloads >= MAX_DOWNLOADS_PER_REPO) break;
      if (seen.has(t.sha)) continue; // identical blob already in the corpus
      let buf;
      downloads++;
      try {
        buf = await download(src.repo, commit, t.path);
      } catch (err) {
        console.log(`  download failed ${t.path}: ${err.message}`);
        continue;
      }
      if (/\.xml$/i.test(t.path) && !/<h:html[\s>]/.test(buf.toString("utf8", 0, 6000))) continue; // not an XForm
      if (/\.xlsx$/i.test(t.path) && buf.subarray(0, 2).toString() !== "PK") continue;
      seen.add(t.sha);
      kept++;
      let fallbackXml;
      const sib = /\.xlsx$/i.test(t.path) ? xmlByBase.get(t.path.replace(/\.xlsx$/i, "")) : undefined;
      if (sib) {
        try {
          const sb = await download(src.repo, commit, sib.path);
          if (/<h:html[\s>]/.test(sb.toString("utf8", 0, 6000))) fallbackXml = { path: sib.path, bytes: sb.length, sha256: sha256(sb) };
        } catch {
          // sibling not downloadable: no fallback
        }
      }
      files.push({
        ...(fallbackXml ? { fallbackXml } : {}),
        repo: src.repo,
        commit,
        path: t.path,
        format: t.path.toLowerCase().endsWith(".xlsx") ? "xlsx" : "xml",
        bytes: buf.length,
        sha256: sha256(buf),
        url: `https://github.com/${src.repo}/blob/${commit}/${t.path.split("/").map(encodeURIComponent).join("/")}`,
      });
    }
    repos.push({
      repo: src.repo,
      domain: src.domain,
      commit,
      license: meta.license?.spdx_id ?? "NONE (all rights reserved; file not redistributed)",
      defaultBranch: meta.default_branch,
      pushedAt: meta.pushed_at,
      formsInManifest: kept,
      formsAvailable: picked.length,
    });
    console.log(`${src.repo}@${commit.slice(0, 7)} ${meta.license?.spdx_id ?? "no-license"}: ${kept}/${picked.length} forms`);
  }
  const manifest = {
    builtAt: new Date().toISOString(),
    note: "Third-party files are referenced by repo, pinned commit, path and SHA-256 only. They are downloaded to .cache/ (gitignored) and are not committed to this repository.",
    maxPerRepo: MAX_PER_REPO,
    repos,
    files,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\n${files.length} forms from ${repos.length} repositories -> ${path.relative(process.cwd(), manifestPath)}`);
}

/** Re-download the pinned files of an existing manifest and verify their SHA-256. */
async function hydrate() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  let bad = 0;
  for (const f of manifest.files) {
    const buf = await download(f.repo, f.commit, f.path);
    if (sha256(buf) !== f.sha256) {
      bad++;
      console.log(`SHA-256 mismatch: ${f.repo}/${f.path}`);
    }
  }
  console.log(`${manifest.files.length - bad}/${manifest.files.length} pinned files present with matching SHA-256`);
  if (bad) process.exit(1);
}

export { cacheFile };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (fs.existsSync(manifestPath) && !process.argv.includes("--refresh")) await hydrate();
  else await build();
}
