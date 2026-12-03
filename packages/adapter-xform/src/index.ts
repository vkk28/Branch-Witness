/**
 * @branchwitness/adapter-xform — the single shared copy of the ODK XForm / XLSForm compiler,
 * the calculate encoder, and the clinical triage flowchart adapter.
 * Consumed by apps/triage-witness (browser), @branchwitness/cli and @branchwitness/mcp (Node).
 */
export * from "./xlsform-compiler.js";
export * from "./xform-calculate.js";
export * from "./triage-flowchart.js";
export * from "./xform-repair.js";
export * from "./xlsx-patch.js";
