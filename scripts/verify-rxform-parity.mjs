#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const rxformBin = path.join(rootDir, "vendor/rxform/target/release/rxform");
const pyBin = path.join(rootDir, ".venv/bin/python");
const fixtures = [
  {
    name: "WHO_VA_2022_1_1",
    xlsx: path.join(rootDir, "fixtures/who-va/WHO_VA_2022_1_1.xlsx"),
    outXml: path.join(rootDir, "fixtures/who-va/WHO_VA_2022_1_1.xml"),
  },
  {
    name: "WHO_VA_2022_2_0",
    xlsx: path.join(rootDir, "fixtures/who-va/WHO_VA_2022_2_0.xlsx"),
    outXml: path.join(rootDir, "fixtures/who-va/WHO_VA_2022_2_0.xml"),
  },
];

function parseBinds(xml) {
  const binds = new Map();
  const bindRegex = /<bind\s+([^>]+?)\/>/g;
  let match;
  while ((match = bindRegex.exec(xml)) !== null) {
    const attrsStr = match[1];
    const attrs = {};
    const attrRegex = /([\w:-]+)="([^"]*)"/g;
    let am;
    while ((am = attrRegex.exec(attrsStr)) !== null) {
      attrs[am[1]] = am[2]
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .trim();
    }
    if (attrs.nodeset) {
      binds.set(attrs.nodeset, attrs);
    }
  }
  return binds;
}

const report = {
  generatedAt: new Date().toISOString(),
  rxformCommit: "06a3d46f + Section.required group-bind patch",
  pyxformVersion: "4.5.0",
  results: [],
};

let allPassed = true;

for (const fx of fixtures) {
  const t0 = performance.now();
  const rxXml = execFileSync(rxformBin, ["--stdout", fx.xlsx], {
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
  });
  const rxMs = +(performance.now() - t0).toFixed(2);
  fs.writeFileSync(fx.outXml, rxXml, "utf8");

  const pyCode = `
import sys, tempfile, os
from pyxform.xls2xform import xls2xform_convert
fd, tmp_path = tempfile.mkstemp(suffix=".xml")
os.close(fd)
try:
    xls2xform_convert(sys.argv[1], tmp_path, validate=False)
    with open(tmp_path, "r", encoding="utf-8") as f:
        sys.stdout.write(f.read())
finally:
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
`;
  const t1 = performance.now();
  const pyXml = execFileSync(pyBin, ["-c", pyCode, fx.xlsx], {
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
  });
  const pyMs = +(performance.now() - t1).toFixed(2);

  const rxBinds = parseBinds(rxXml);
  const pyBinds = parseBinds(pyXml);

  const mismatches = [];
  const semanticKeys = ["type", "relevant", "required", "calculate", "constraint", "readonly"];

  for (const [nodeset, pyAttrs] of pyBinds.entries()) {
    const rxAttrs = rxBinds.get(nodeset);
    if (!rxAttrs) {
      mismatches.push({ nodeset, reason: "missing_in_rxform", pyAttrs });
      continue;
    }
    for (const k of semanticKeys) {
      const pv = pyAttrs[k] ?? "";
      const rv = rxAttrs[k] ?? "";
      if (pv !== rv) {
        mismatches.push({ nodeset, attr: k, pyxform: pv, rxform: rv });
      }
    }
  }
  for (const nodeset of rxBinds.keys()) {
    if (!pyBinds.has(nodeset)) {
      mismatches.push({ nodeset, reason: "extra_in_rxform", rxAttrs: rxBinds.get(nodeset) });
    }
  }

  const matchedCount = pyBinds.size - new Set(mismatches.map((m) => m.nodeset)).size;
  const pass = mismatches.length === 0 && pyBinds.size === rxBinds.size;
  if (!pass) allPassed = false;

  report.results.push({
    fixture: fx.name,
    pyxformBindCount: pyBinds.size,
    rxformBindCount: rxBinds.size,
    matchedBinds: matchedCount,
    parityRatio: `${matchedCount}/${pyBinds.size}`,
    rxformNativeMs: rxMs,
    pyxformMs: pyMs,
    pass,
    mismatches: mismatches.slice(0, 20),
  });

  console.log(
    `[${pass ? "PASS" : "FAIL"}] ${fx.name}: rxform=${rxBinds.size} binds (${rxMs} ms) vs pyxform=${pyBinds.size} binds (${pyMs} ms) -> parity ${matchedCount}/${pyBinds.size} (mismatches: ${mismatches.length})`
  );
  if (mismatches.length > 0) {
    console.log("Sample mismatches:", JSON.stringify(mismatches.slice(0, 5), null, 2));
  }
}

fs.mkdirSync(path.join(rootDir, "benchmarks"), { recursive: true });
fs.writeFileSync(
  path.join(rootDir, "benchmarks/rxform-pyxform-parity.json"),
  JSON.stringify(report, null, 2) + "\n",
  "utf8"
);

if (!allPassed) {
  process.exit(1);
}
