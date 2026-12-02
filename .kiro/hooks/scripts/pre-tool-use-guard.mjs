#!/usr/bin/env node
/**
 * Kiro CLI V3 `PreToolUse` Fail-Closed Write Guard (exits code 2 on violation).
 *
 * Reads the Kiro tool invocation JSON from stdin and rejects any write or
 * mutating shell command targeting protected specs, hooks, steering files,
 * baseline WHO/CryptLock fixtures, or PBT oracle suites.
 */
import fs from "node:fs";

const PROTECTED_PATTERNS = [
  /(^|\/)\.kiro\/specs(\/|$)/,
  /(^|\/)\.kiro\/hooks(\/|$)/,
  /(^|\/)\.kiro\/steering(\/|$)/,
  /(^|\/)fixtures\/who-va\/WHO_VA_2022_(1_1|2_0)\.(xlsx|xml)$/,
  /(^|\/)apps\/crypt-lock\/src\/presets\/room1-(softlock|naive-cheat)\.json$/,
  /\.pbt\.test\.ts$/,
];

const WRITE_TOOL_RE = /(write|edit|patch|create|delete|remove|fs_write|str_replace)/i;
const SHELL_TOOL_RE = /(bash|shell|execute|command|run)/i;
const SHELL_MUTATE_RE = /(>>?|\btee\b|\bsed\s+-i|\brm\b|\bmv\b|\bcp\b|\bperl\s+-i|\bpython.*open\(.*['"]w)/;

let raw = "";
try {
  raw = fs.readFileSync(0, "utf8").trim();
} catch {
  raw = "";
}

if (!raw) {
  process.exit(0);
}

let payload;
try {
  payload = JSON.parse(raw);
} catch {
  // Fail-closed if malformed stdin payload was piped directly to guard
  console.error("[PreToolUse Guard] Malformed JSON payload on stdin.");
  process.exit(2);
}

const toolName = String(payload.tool_name ?? payload.toolName ?? payload.tool ?? "");
const toolInput = payload.tool_input ?? payload.toolInput ?? payload.input ?? payload.arguments ?? {};

const candidatePaths = [];
const collectStrings = (obj) => {
  if (!obj) return;
  if (typeof obj === "string") {
    candidatePaths.push(obj);
  } else if (Array.isArray(obj)) {
    for (const item of obj) collectStrings(item);
  } else if (typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      if (/(path|file|target|dest|command|cmd|args)/i.test(k)) {
        collectStrings(v);
      }
    }
  }
};
collectStrings(toolInput);

const isWriteTool = WRITE_TOOL_RE.test(toolName);
const isShellTool = SHELL_TOOL_RE.test(toolName);

for (const candidate of candidatePaths) {
  for (const pat of PROTECTED_PATTERNS) {
    if (pat.test(candidate)) {
      if (isWriteTool) {
        console.error(
          `[PreToolUse Guard BLOCKED (exit 2)] Unauthorized write attempt to protected path "${candidate}" via tool "${toolName}". Edit only the target repair file, never specs/hooks/fixtures.`
        );
        process.exit(2);
      }
      if (isShellTool && SHELL_MUTATE_RE.test(candidate)) {
        console.error(
          `[PreToolUse Guard BLOCKED (exit 2)] Unauthorized mutating shell command touching protected path "${candidate}".`
        );
        process.exit(2);
      }
    }
  }
}

process.exit(0);
