#!/usr/bin/env node
/**
 * XLSForm / XForm pull-request verification from a monorepo checkout (built CLI in
 * packages/branchwitness-cli/dist). The logic lives in `branchwitness pr-verify`
 * (packages/branchwitness-cli/src/pr-verify.ts); the root composite GitHub Action (action.yml)
 * runs the same command from the prebuilt single-file bundle in action/bundle/.
 *
 * Env: see pr-verify.ts (BASE_SHA, HEAD_SHA, PR_NUMBER, GITHUB_TOKEN, REPORT_PATH, MAX_FORMS,
 *      POST_COMMENT, FAIL_ON_REGRESSION, ...).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(toolRoot, "packages/branchwitness-cli/dist/cli.js");
const r = spawnSync(process.execPath, [cli, "pr-verify"], { stdio: "inherit" });
process.exit(r.status ?? 1);
