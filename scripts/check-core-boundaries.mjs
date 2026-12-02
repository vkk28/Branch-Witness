#!/usr/bin/env node
/**
 * AST-based Core Boundary Isolation Check (also invoked by `.kiro/hooks/post-file-save-boundary.json`).
 *
 * Verifies that `packages/branchwitness-core/src/**` contains ZERO imports from
 * `apps/*`, domain adapters, or domain-specific libraries/vocabulary.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const coreSrcDir = path.join(rootDir, "packages/branchwitness-core/src");

const FORBIDDEN_IMPORT_PATTERNS = [
  /apps\//i,
  /triage-witness/i,
  /crypt-lock/i,
  /rxform/i,
  /rxeval/i,
  /@getodk/i,
  /xlsform/i,
  /who-va/i,
  /dungeon/i,
  /crypt/i,
  /clinical/i,
  /triage/i,
];

const FORBIDDEN_DOMAIN_TERMS = [
  /\bId10304_a\b/,
  /\bId10334\b/,
  /\bId10305\b/,
  /\bDigitVA\b/i,
  /\bCryptLock\b/i,
  /\bTriageWitness\b/i,
  /\bAltar\s*Relic\b/i,
  /\bBone\s*Gate\b/i,
];

function walkTsFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

async function main() {
  let ts = null;
  try {
    ts = await import("typescript");
  } catch {
    ts = null;
  }

  const files = walkTsFiles(coreSrcDir);
  const violations = [];
  let totalImportsInspected = 0;

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(rootDir, file);

    // 1. AST import & export-from extraction (with regex fallback before pnpm install)
    const specifiers = [];
    if (ts) {
      const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
      const visit = (node) => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifiers.push(node.moduleSpecifier.text);
        } else if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
          node.arguments.length > 0 &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          specifiers.push(node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    } else {
      const re = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|require\(["']([^"']+)["']\)/g;
      let m;
      while ((m = re.exec(content)) !== null) {
        specifiers.push(m[1] || m[2]);
      }
    }

    totalImportsInspected += specifiers.length;
    for (const spec of specifiers) {
      for (const pat of FORBIDDEN_IMPORT_PATTERNS) {
        if (pat.test(spec)) {
          violations.push({ file: rel, kind: "FORBIDDEN_IMPORT", detail: spec });
        }
      }
    }

    // 2. Domain vocabulary leakage check
    for (const term of FORBIDDEN_DOMAIN_TERMS) {
      if (term.test(content)) {
        violations.push({ file: rel, kind: "DOMAIN_TERM_LEAK", detail: term.toString() });
      }
    }
  }

  const summary = {
    checkedAt: new Date().toISOString(),
    filesScanned: files.length,
    importsInspected: totalImportsInspected,
    domainImports: violations.filter((v) => v.kind === "FORBIDDEN_IMPORT").length,
    violations,
    passed: violations.length === 0,
  };

  if (violations.length > 0) {
    console.error("[CORE BOUNDARY VIOLATION]", JSON.stringify(summary, null, 2));
    process.exit(2);
  }

  console.log(
    `[PASS] Core boundary isolation verified: ${summary.filesScanned} files, ${summary.importsInspected} imports inspected, 0 domain imports, 0 violations.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
