/**
 * Universal artifact loader for @branchwitness/cli and @branchwitness/mcp.
 *
 * Loads:
 *  - Raw `StateWorkflowIR` JSON (`*.ir.json` or `{ mode: "dag" | "bmc", vars: [...] }`)
 *  - CryptLock 2D Dungeon JSON (`{ width, height, tiles, exitGateRequires, ... }`)
 *  - ODK XForm XML (`*.xml`) or XLSForm spreadsheets (`*.xlsx` via vendor/rxform)
 *  - TriageWitness visual flowchart JSON (`{ nodes: [...] }`)
 *  - Escrow reference workflow JSON (`{ id, version: "v1" | "v2", refund, receipt }`)
 *
 * Every compiler comes from a shared workspace adapter package, so the CLI, MCP server and
 * both web apps compile the same artifact to the same StateWorkflowIR.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StateWorkflowIR } from "@branchwitness/core";
import { CryptLockAdapter, type DungeonRoomSpec } from "@branchwitness/adapter-cryptlock";
import {
  compileTriageFlowchartToIR,
  compileXFormXmlToIR,
  type TriageFlowchartSpec,
} from "@branchwitness/adapter-xform";
import { EscrowAdapter, type EscrowWorkflow } from "@branchwitness/custom-adapter";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/**
 * Root that holds the vendored WASM assets (vendor/rxform-wasm, vendor/rxeval-wasm). The prebuilt
 * single-file bundle used by the GitHub Action sets BRANCHWITNESS_ROOT to the action checkout.
 */
export const REPO_ROOT = process.env.BRANCHWITNESS_ROOT ?? path.resolve(__dirname, "../../..");

export type LoadedArtifactKind = "ir" | "dungeon" | "xform" | "flowchart" | "escrow";

export interface LoadedArtifact {
  kind: LoadedArtifactKind;
  path: string;
  ir: StateWorkflowIR;
  raw?: unknown;
  xml?: string;
}

interface RxFormNodeModule {
  convert_xlsform_bytes(bytes: Uint8Array, fallbackName: string): string;
  rxform_version(): string;
}

let cachedRxFormNode: RxFormNodeModule | null = null;

function loadRxFormNode(): RxFormNodeModule | null {
  if (cachedRxFormNode) return cachedRxFormNode;
  const wasmNodePath = path.join(REPO_ROOT, "vendor/rxform-wasm/pkg-node/rxform_wasm.js");
  if (!fs.existsSync(wasmNodePath)) return null;
  const require = createRequire(import.meta.url);
  cachedRxFormNode = require(wasmNodePath) as RxFormNodeModule;
  return cachedRxFormNode;
}

/** rxform on in-memory workbook bytes (Node WASM build). */
export function convertXlsxBytesViaRxform(bytes: Uint8Array, fallbackName: string): string {
  const rxformWasm = loadRxFormNode();
  if (!rxformWasm) throw new Error("rxform Node WASM build not found (vendor/rxform-wasm/pkg-node)");
  return rxformWasm.convert_xlsform_bytes(bytes, fallbackName);
}

export function convertXlsxToXmlViaRxform(xlsxPath: string): string {
  const rxformWasm = loadRxFormNode();
  if (rxformWasm) {
    const bytes = new Uint8Array(fs.readFileSync(xlsxPath));
    const fallbackName = path.basename(xlsxPath, path.extname(xlsxPath));
    return rxformWasm.convert_xlsform_bytes(bytes, fallbackName);
  }
  const rxformBin = path.join(REPO_ROOT, "vendor/rxform/target/release/rxform");
  if (!fs.existsSync(rxformBin)) {
    throw new Error(
      `rxform converter not found (checked vendor/rxform-wasm/pkg-node/rxform_wasm.js and ${rxformBin})`
    );
  }
  return execFileSync(rxformBin, ["--stdout", xlsxPath], {
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
  });
}

/** CryptLock room JSON -> BMC StateWorkflowIR (shared `@branchwitness/adapter-cryptlock` compiler). */
export function compileDungeonSpecToIR(room: Pick<DungeonRoomSpec, "id" | "width" | "height" | "tiles" | "exitGateRequires"> & Partial<DungeonRoomSpec>): StateWorkflowIR {
  return CryptLockAdapter.compileToIR({
    name: room.id,
    subtitle: "",
    description: "",
    requiredMilestones: [],
    ...room,
  } as DungeonRoomSpec);
}

/** ODK XForm XML -> DAG StateWorkflowIR (shared `@branchwitness/adapter-xform` compiler). */
export function compileXFormXml(xml: string, formId = "xform"): StateWorkflowIR {
  return compileXFormXmlToIR(xml, formId).ir;
}

export function isEscrowWorkflow(raw: unknown): raw is EscrowWorkflow {
  const r = raw as Partial<EscrowWorkflow> | null;
  return Boolean(r && typeof r === "object" && "version" in r && typeof r.refund === "boolean" && typeof r.receipt === "boolean");
}

export function loadArtifactToIR(filePath: string): LoadedArtifact {
  const abs = path.resolve(filePath);
  const ext = path.extname(abs).toLowerCase();

  if (ext === ".xlsx" || ext === ".xls" || ext === ".ods") {
    const xml = convertXlsxToXmlViaRxform(abs);
    const ir = compileXFormXml(xml, path.basename(abs));
    return { kind: "xform", path: abs, ir, xml };
  }
  if (ext === ".xml") {
    const xml = fs.readFileSync(abs, "utf8");
    const ir = compileXFormXml(xml, path.basename(abs));
    return { kind: "xform", path: abs, ir, xml };
  }
  if (ext === ".json") {
    const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
    if (raw && (raw.mode === "dag" || raw.mode === "bmc") && Array.isArray(raw.vars)) {
      return { kind: "ir", path: abs, ir: raw as StateWorkflowIR, raw };
    }
    if (raw && typeof raw.width === "number" && Array.isArray(raw.tiles)) {
      return { kind: "dungeon", path: abs, ir: compileDungeonSpecToIR(raw), raw };
    }
    if (isEscrowWorkflow(raw)) {
      return { kind: "escrow", path: abs, ir: EscrowAdapter.compileToIR(raw), raw };
    }
    if (raw && Array.isArray(raw.nodes)) {
      return { kind: "flowchart", path: abs, ir: compileTriageFlowchartToIR(raw as TriageFlowchartSpec), raw };
    }
  }
  throw new Error(`Unsupported artifact format: ${filePath}`);
}
