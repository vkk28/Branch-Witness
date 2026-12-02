/**
 * Universal artifact loader for @branchwitness/cli and @branchwitness/mcp.
 *
 * Loads:
 *  - Raw `StateWorkflowIR` JSON (`*.ir.json` or `{ mode: "dag" | "bmc", vars: [...] }`)
 *  - CryptLock 2D Dungeon JSON (`{ width, height, tiles, exitGateRequires, ... }`)
 *  - ODK XForm XML (`*.xml`) or XLSForm spreadsheets (`*.xlsx` via vendor/rxform)
 *  - TriageWitness visual flowchart JSON (`{ nodes: [...] }`)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileCalculatedBinds } from "./xform-calculate.js";
import {
  computeQuotientPartition,
  E,
  type Expr,
  type IRClause,
  type IRMilestone,
  type IROutcome,
  type IRTransition,
  type IRVar,
  type ScalarValue,
  type StateWorkflowIR,
  type UnmodeledFeature,
} from "@branchwitness/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "../../..");

export type LoadedArtifactKind = "ir" | "dungeon" | "xform" | "flowchart";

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

// ---------- CryptLock Dungeon JSON -> StateWorkflowIR ----------

interface DungeonSpecLike {
  id: string;
  width: number;
  height: number;
  tiles: string[];
  exitGateRequires: {
    ironKey: boolean;
    brassKey?: boolean;
    lever: boolean;
    relic: boolean;
  };
  requiredMilestones?: Array<{
    id: string;
    label: string;
    varName: "hasRelic" | "hasIronKey" | "hasBrassKey" | "leverOn";
  }>;
  horizon?: number;
}

const PASSIVE_TILES = new Set(["floor", "start", "iron_key", "brass_key", "relic", "lever"]);

export function compileDungeonSpecToIR(room: DungeonSpecLike): StateWorkflowIR {
  const tileAt = (x: number, y: number): string =>
    x < 0 || y < 0 || x >= room.width || y >= room.height
      ? "wall"
      : room.tiles[y * room.width + x];
  const ck = (x: number, y: number) => `${x},${y}`;

  const chamberKeys: string[] = [];
  const coordByKey = new Map<string, { x: number; y: number }>();
  const findFirst = (kind: string): { x: number; y: number } | null => {
    for (let y = 0; y < room.height; y++) {
      for (let x = 0; x < room.width; x++) {
        if (tileAt(x, y) === kind) return { x, y };
      }
    }
    return null;
  };
  const findAll = (kind: string): Array<{ x: number; y: number }> => {
    const out: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < room.height; y++) {
      for (let x = 0; x < room.width; x++) {
        if (tileAt(x, y) === kind) out.push({ x, y });
      }
    }
    return out;
  };

  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const t = tileAt(x, y);
      const k = ck(x, y);
      coordByKey.set(k, { x, y });
      if (PASSIVE_TILES.has(t) || t === "exit") chamberKeys.push(k);
    }
  }

  const partition = computeQuotientPartition(chamberKeys, (k) => {
    const c = coordByKey.get(k)!;
    if (tileAt(c.x, c.y) === "exit") return [];
    const nbs: string[] = [];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (PASSIVE_TILES.has(tileAt(c.x + dx, c.y + dy))) nbs.push(ck(c.x + dx, c.y + dy));
    }
    return nbs;
  });

  const startCoord = findFirst("start") ?? { x: 1, y: 1 };
  const exitCoord = findFirst("exit");
  const startZone = partition.nodeToZone.get(ck(startCoord.x, startCoord.y)) ?? 0;
  const exitZone = exitCoord ? partition.nodeToZone.get(ck(exitCoord.x, exitCoord.y)) : undefined;

  const ironKeyCoord = findFirst("iron_key");
  const brassKeyCoord = findFirst("brass_key");
  const relicCoord = findFirst("relic");
  const leverCoord = findFirst("lever");
  const bridgeCoords = findAll("crumbling_bridge");

  const vars: IRVar[] = [
    { name: "zone", type: "int", min: 0, max: Math.max(0, partition.zoneCount - 1), initial: startZone, role: "state" },
  ];
  const initialState: Record<string, ScalarValue> = { zone: startZone };
  const milestonesSpec = room.requiredMilestones ?? [];

  if (ironKeyCoord || room.exitGateRequires.ironKey) {
    vars.push({ name: "hasIronKey", type: "bool", initial: false, role: "state" });
    initialState.hasIronKey = false;
  }
  if (brassKeyCoord || room.exitGateRequires.brassKey || findFirst("brass_door")) {
    vars.push({ name: "hasBrassKey", type: "bool", initial: false, role: "state" });
    initialState.hasBrassKey = false;
  }
  if (relicCoord || room.exitGateRequires.relic || milestonesSpec.some((m) => m.varName === "hasRelic")) {
    vars.push({ name: "hasRelic", type: "bool", initial: false, role: "state" });
    initialState.hasRelic = false;
  }
  if (leverCoord || room.exitGateRequires.lever || milestonesSpec.some((m) => m.varName === "leverOn")) {
    vars.push({ name: "leverOn", type: "bool", initial: false, role: "state" });
    initialState.leverOn = false;
  }
  bridgeCoords.forEach((_, idx) => {
    const bv = `bridge_${idx}_intact`;
    vars.push({ name: bv, type: "bool", initial: true, role: "state" });
    initialState[bv] = true;
  });

  const transitions: IRTransition[] = [];
  const structuralBlockers: NonNullable<StateWorkflowIR["structuralBlockers"]> = [];

  if (exitCoord && exitZone !== undefined) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nz = partition.nodeToZone.get(ck(exitCoord.x + dx, exitCoord.y + dy));
      if (nz !== undefined && nz !== exitZone) {
        transitions.push({
          id: `tr_exit_from_Z${nz}`,
          clauseId: `direct_exit_Z${nz}`,
          label: `Step directly into Exit from Zone ${nz}`,
          action: `step_exit_Z${nz}`,
          sourceRef: ck(exitCoord.x, exitCoord.y),
          guard: E.eq(E.var("zone"), E.int(nz)),
          updates: { zone: E.int(exitZone) },
        });
      }
    }
  }

  const addPickup = (
    coord: { x: number; y: number } | null,
    id: string,
    blockerId: string,
    varName: string,
    labelPrefix: string,
    action: string
  ) => {
    if (!coord) return;
    const z = partition.nodeToZone.get(ck(coord.x, coord.y));
    if (z === undefined) return;
    transitions.push({
      id: `tr_${id}`,
      clauseId: `${id}_loc`,
      label: `${labelPrefix} in Zone ${z}`,
      action,
      sourceRef: ck(coord.x, coord.y),
      guard: E.and(E.eq(E.var("zone"), E.int(z)), E.eq(E.var(varName), E.bool(false))),
      updates: { [varName]: E.bool(true) },
    });
    structuralBlockers.push({
      id: blockerId,
      label: `${labelPrefix} is only reachable in Zone ${z} (${coord.x},${coord.y})`,
      sourceRef: ck(coord.x, coord.y),
      relaxedTransition: {
        id: `tr_relax_${id}`,
        clauseId: blockerId,
        label: `Relax ${labelPrefix} location`,
        action: `relax_${action}`,
        guard: E.eq(E.var(varName), E.bool(false)),
        updates: { [varName]: E.bool(true) },
      },
    });
  };

  addPickup(ironKeyCoord, "iron_key", "iron_key_in_zone", "hasIronKey", "Iron Key", "pickup_iron_key");
  addPickup(brassKeyCoord, "brass_key", "brass_key_in_zone", "hasBrassKey", "Brass Key", "pickup_brass_key");
  addPickup(relicCoord, "relic", "altar_relic_in_zone", "hasRelic", "Altar Relic", "claim_altar_relic");
  addPickup(leverCoord, "lever", "lever_in_west_courtyard", "leverOn", "Courtyard Lever", "activate_courtyard_lever");

  const bridgeIdxMap = new Map(bridgeCoords.map((c, i) => [ck(c.x, c.y), i]));

  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const t = tileAt(x, y);
      const ref = ck(x, y);
      if (t === "bone_gate_east") {
        const wZ = partition.nodeToZone.get(ck(x - 1, y));
        const eZ = partition.nodeToZone.get(ck(x + 1, y));
        if (wZ !== undefined && eZ !== undefined) {
          transitions.push({
            id: `tr_bone_east_${x}_${y}`,
            clauseId: `bone_gate_east_${x}_${y}`,
            label: `One-Way Bone Gate (${x},${y}) East only`,
            action: `cross_bone_gate_east_${x}_${y}`,
            sourceRef: ref,
            guard: E.eq(E.var("zone"), E.int(wZ)),
            updates: { zone: E.int(eZ) },
          });
          structuralBlockers.push({
            id: `bone_gate_blocks_west_${x}_${y}`,
            label: `One-Way Bone Gate at (${x},${y}) blocks West return (Zone ${eZ} -> Zone ${wZ})`,
            sourceRef: ref,
            relaxedTransition: {
              id: `tr_relax_bone_west_${x}_${y}`,
              clauseId: `bone_gate_blocks_west_${x}_${y}`,
              label: "Allow West return through Bone Gate",
              action: `relax_bone_west_${x}_${y}`,
              guard: E.eq(E.var("zone"), E.int(eZ)),
              updates: { zone: E.int(wZ) },
            },
          });
        }
      } else if (t === "bone_gate_south") {
        const nZ = partition.nodeToZone.get(ck(x, y - 1));
        const sZ = partition.nodeToZone.get(ck(x, y + 1));
        if (nZ !== undefined && sZ !== undefined) {
          transitions.push({
            id: `tr_bone_south_${x}_${y}`,
            clauseId: `bone_gate_south_${x}_${y}`,
            label: `One-Way Bone Gate (${x},${y}) South only`,
            action: `cross_bone_gate_south_${x}_${y}`,
            sourceRef: ref,
            guard: E.eq(E.var("zone"), E.int(nZ)),
            updates: { zone: E.int(sZ) },
          });
          structuralBlockers.push({
            id: `bone_gate_blocks_north_${x}_${y}`,
            label: `One-Way Bone Gate at (${x},${y}) blocks North return (Zone ${sZ} -> Zone ${nZ})`,
            sourceRef: ref,
            relaxedTransition: {
              id: `tr_relax_bone_north_${x}_${y}`,
              clauseId: `bone_gate_blocks_north_${x}_${y}`,
              label: "Allow North return through Bone Gate",
              action: `relax_bone_north_${x}_${y}`,
              guard: E.eq(E.var("zone"), E.int(sZ)),
              updates: { zone: E.int(nZ) },
            },
          });
        }
      } else if (t === "crumbling_bridge") {
        const bIdx = bridgeIdxMap.get(ref)!;
        const bVar = `bridge_${bIdx}_intact`;
        const adj: number[] = [];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nz = partition.nodeToZone.get(ck(x + dx, y + dy));
          if (nz !== undefined && !adj.includes(nz)) adj.push(nz);
        }
        for (const a of adj) {
          for (const b of adj) {
            if (a === b) continue;
            transitions.push({
              id: `tr_bridge_${bIdx}_${a}_${b}`,
              clauseId: `crumbling_bridge_${bIdx}`,
              label: `Cross Crumbling Bridge (${x},${y}) Zone ${a} -> Zone ${b}`,
              action: `cross_bridge_${bIdx}_Z${a}_to_Z${b}`,
              sourceRef: ref,
              guard: E.and(E.eq(E.var("zone"), E.int(a)), E.eq(E.var(bVar), E.bool(true))),
              updates: { zone: E.int(b), [bVar]: E.bool(false) },
            });
          }
        }
        if (adj.length >= 2) {
          const [a, b] = adj;
          structuralBlockers.push({
            id: `crumbling_bridge_collapsed_${bIdx}`,
            label: `Crumbling Bridge at (${x},${y}) collapsed into chasm after crossing`,
            sourceRef: ref,
            relaxedTransition: {
              id: `tr_relax_bridge_${bIdx}`,
              clauseId: `crumbling_bridge_collapsed_${bIdx}`,
              label: "Keep Crumbling Bridge intact",
              action: `relax_bridge_${bIdx}`,
              guard: E.or(E.eq(E.var("zone"), E.int(a)), E.eq(E.var("zone"), E.int(b))),
              updates: { zone: E.ite(E.eq(E.var("zone"), E.int(a)), E.int(b), E.int(a)) },
            },
          });
        }
      } else if (t === "exit_gate" || t === "brass_door") {
        const adj: number[] = [];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nz = partition.nodeToZone.get(ck(x + dx, y + dy));
          if (nz !== undefined && !adj.includes(nz)) adj.push(nz);
        }
        const parts: Expr[] = [];
        if (t === "brass_door") {
          parts.push(E.eq(E.var("hasBrassKey"), E.bool(true)));
        } else {
          if (room.exitGateRequires.ironKey) parts.push(E.eq(E.var("hasIronKey"), E.bool(true)));
          if (room.exitGateRequires.brassKey) parts.push(E.eq(E.var("hasBrassKey"), E.bool(true)));
          if (room.exitGateRequires.lever) parts.push(E.eq(E.var("leverOn"), E.bool(true)));
          if (room.exitGateRequires.relic) parts.push(E.eq(E.var("hasRelic"), E.bool(true)));
        }
        const guard = parts.length === 0 ? E.bool(true) : parts.length === 1 ? parts[0] : E.and(...parts);
        for (const a of adj) {
          for (const b of adj) {
            if (a === b) continue;
            transitions.push({
              id: `tr_${t}_${x}_${y}_${a}_${b}`,
              clauseId: `${t}_guard_${x}_${y}`,
              label: `${t === "exit_gate" ? "Exit Gate" : "Brass Door"} (${x},${y})`,
              action: `unlock_${t}_${x}_${y}_Z${a}_to_Z${b}`,
              sourceRef: ref,
              guard: E.and(E.eq(E.var("zone"), E.int(a)), guard),
              updates: { zone: E.int(b) },
            });
          }
        }
        if (adj.length >= 2) {
          const [a, b] = adj;
          const addRelax = (id: string, label: string, dropKey: string) => {
            const rem: Expr[] = [];
            if (t === "exit_gate") {
              if (room.exitGateRequires.ironKey && dropKey !== "ironKey") rem.push(E.eq(E.var("hasIronKey"), E.bool(true)));
              if (room.exitGateRequires.brassKey && dropKey !== "brassKey") rem.push(E.eq(E.var("hasBrassKey"), E.bool(true)));
              if (room.exitGateRequires.lever && dropKey !== "lever") rem.push(E.eq(E.var("leverOn"), E.bool(true)));
              if (room.exitGateRequires.relic && dropKey !== "relic") rem.push(E.eq(E.var("hasRelic"), E.bool(true)));
            }
            const remGuard = rem.length === 0 ? E.bool(true) : rem.length === 1 ? rem[0] : E.and(...rem);
            structuralBlockers.push({
              id,
              label,
              sourceRef: ref,
              relaxedTransition: {
                id: `tr_relax_${id}`,
                clauseId: id,
                label: `Relax ${label}`,
                action: `relax_${id}`,
                guard: E.and(E.or(E.eq(E.var("zone"), E.int(a)), E.eq(E.var("zone"), E.int(b))), remGuard),
                updates: { zone: E.ite(E.eq(E.var("zone"), E.int(a)), E.int(b), E.int(a)) },
              },
            });
          };
          if (t === "brass_door") {
            addRelax(`brass_door_requires_key_${x}_${y}`, `Brass Door at (${x},${y}) requires Brass Key`, "brass");
          } else {
            if (room.exitGateRequires.lever) addRelax(`exit_gate_requires_lever_${x}_${y}`, `Exit Gate at (${x},${y}) requires Courtyard Lever active`, "lever");
            if (room.exitGateRequires.ironKey) addRelax(`exit_gate_requires_iron_key_${x}_${y}`, `Exit Gate at (${x},${y}) requires Iron Key`, "ironKey");
            if (room.exitGateRequires.relic) addRelax(`exit_gate_requires_relic_${x}_${y}`, `Exit Gate at (${x},${y}) requires Altar Relic`, "relic");
          }
        }
      }
    }
  }

  const requiredMilestones: IRMilestone[] = milestonesSpec.map((m) => ({
    id: m.id,
    clauseId: `milestone_${m.id}`,
    label: m.label,
    expr: E.eq(E.var(m.varName), E.bool(true)),
    timing: "at_goal",
  }));

  return {
    id: room.id,
    mode: "bmc",
    horizon: room.horizon ?? 10,
    vars,
    clauses: [],
    initialState,
    transitions,
    structuralBlockers,
    outcomes: [{ id: "exit", varName: "zone", label: "Sanctum Exit" }],
    goalExpr: exitZone !== undefined ? E.eq(E.var("zone"), E.int(exitZone)) : E.bool(false),
    requiredMilestones,
  };
}

// ---------- ODK XForm XML -> StateWorkflowIR ----------

function unescapeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

type Tok = { kind: string; value: string };

function tokenizeXPath(input: string): Tok[] {
  const tokens: Tok[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "(" || ch === ")" || ch === ",") { tokens.push({ kind: ch, value: ch }); i++; continue; }
    if (ch === "'" || ch === '"') {
      const q = ch; i++;
      let s = "";
      while (i < input.length && input[i] !== q) s += input[i++];
      if (i < input.length) i++;
      tokens.push({ kind: "STR", value: s });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === "!=" || two === "<=" || two === ">=") { tokens.push({ kind: "OP", value: two }); i += 2; continue; }
    if ("=<>+*".includes(ch)) { tokens.push({ kind: "OP", value: ch }); i++; continue; }
    if (ch === "/") {
      let p = "";
      while (i < input.length && /[A-Za-z0-9_./:-]/.test(input[i])) p += input[i++];
      tokens.push({ kind: "PATH", value: p });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(input[i + 1] ?? ""))) {
      let n = ch; i++;
      while (i < input.length && /[0-9.]/.test(input[i])) n += input[i++];
      tokens.push({ kind: "NUM", value: n });
      continue;
    }
    if (ch === "-") { tokens.push({ kind: "OP", value: "-" }); i++; continue; }
    if (/[A-Za-z_.]/.test(ch)) {
      let id = "";
      while (i < input.length && /[A-Za-z0-9_.:-]/.test(input[i])) id += input[i++];
      if (["and", "or", "div", "mod"].includes(id)) tokens.push({ kind: "OP", value: id });
      else tokens.push({ kind: "IDENT", value: id });
      continue;
    }
    i++;
  }
  tokens.push({ kind: "EOF", value: "" });
  return tokens;
}

export function compileXFormXml(xml: string, formId = "xform"): StateWorkflowIR {
  const labels: Record<string, string> = {};
  for (const m of xml.matchAll(/<text\s+id="([^"]+?):label"[^>]*>\s*<value[^>]*>([\s\S]*?)<\/value>/gi)) {
    if (!labels[m[1]]) labels[m[1]] = unescapeXml(m[2]).replace(/\s+/g, " ").trim();
  }
  const choices: Record<string, string[]> = {};
  for (const m of xml.matchAll(/<select1?\s+[^>]*ref="([^"]+)"[^>]*>([\s\S]*?)<\/select1?>/gi)) {
    const vals: string[] = [];
    for (const vm of m[2].matchAll(/<value>([^<]+)<\/value>/gi)) {
      const v = unescapeXml(vm[1]).trim();
      if (v && !vals.includes(v)) vals.push(v);
    }
    if (vals.length > 0) choices[m[1]] = vals;
  }

  interface BindRow { nodeset: string; shortName: string; type: string; relevant?: string; calculate?: string; label?: string; }
  const binds: BindRow[] = [];
  for (const m of xml.matchAll(/<bind\s+([^>]+?)\/>/g)) {
    const attrs: Record<string, string> = {};
    for (const am of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[am[1]] = unescapeXml(am[2]).trim();
    if (!attrs.nodeset) continue;
    const parts = attrs.nodeset.split("/").filter(Boolean);
    binds.push({
      nodeset: attrs.nodeset,
      shortName: parts[parts.length - 1] ?? attrs.nodeset,
      type: attrs.type ?? "group",
      relevant: attrs.relevant,
      calculate: attrs.calculate,
      label: labels[attrs.nodeset],
    });
  }

  const varIdByNodeset = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const b of binds) {
    const c = counts.get(b.shortName) ?? 0;
    counts.set(b.shortName, c + 1);
    varIdByNodeset.set(b.nodeset, c === 0 ? b.shortName : `${b.shortName}__${c}`);
  }

  const strVals = new Map<string, Set<string>>();
  const numVars = new Set<string>();
  const unmodeled: UnmodeledFeature[] = [];
  for (const b of binds) {
    const id = varIdByNodeset.get(b.nodeset)!;
    if (b.type === "int" || b.type === "decimal") numVars.add(id);
    if (choices[b.nodeset]) strVals.set(id, new Set(["", ...choices[b.nodeset]]));
  }

  const parseRel = (exprStr: string, curNs: string): Expr => {
    const toks = tokenizeXPath(exprStr);
    let pos = 0;
    const peek = () => toks[pos] ?? { kind: "EOF", value: "" };
    const next = () => toks[pos++] ?? { kind: "EOF", value: "" };
    const recLit = (a: Expr, b: Expr) => {
      if (a.op === "var" && b.op === "str") {
        let s = strVals.get(a.name);
        if (!s) { s = new Set([""]); strVals.set(a.name, s); }
        s.add(b.value);
      }
    };
    const resolvePath = (ns: string) => {
      const ex = varIdByNodeset.get(ns);
      if (ex) return ex;
      const parts = ns.split("/").filter(Boolean);
      const sn = parts[parts.length - 1] ?? ns;
      varIdByNodeset.set(ns, sn);
      return sn;
    };
    const parseOr = (): Expr => {
      const items = [parseAnd()];
      while (peek().kind === "OP" && peek().value === "or") { next(); items.push(parseAnd()); }
      return items.length === 1 ? items[0] : E.or(...items);
    };
    const parseAnd = (): Expr => {
      const items = [parseCmp()];
      while (peek().kind === "OP" && peek().value === "and") { next(); items.push(parseCmp()); }
      return items.length === 1 ? items[0] : E.and(...items);
    };
    const parseCmp = (): Expr => {
      const l = parseAdd();
      if (peek().kind === "OP" && ["=", "!=", "<", "<=", ">", ">="].includes(peek().value)) {
        const op = next().value;
        const r = parseAdd();
        recLit(l, r); recLit(r, l);
        if (["<", "<=", ">", ">="].includes(op)) {
          if (l.op === "var") numVars.add(l.name);
          if (r.op === "var") numVars.add(r.name);
        }
        if (op === "=") return E.eq(l, r);
        if (op === "!=") return E.neq(l, r);
        if (op === "<") return E.lt(l, r);
        if (op === "<=") return E.lte(l, r);
        if (op === ">") return E.gt(l, r);
        return E.gte(l, r);
      }
      return l;
    };
    const parseAdd = (): Expr => {
      let l = parsePrimary();
      while (peek().kind === "OP" && ["+", "-", "*", "div", "mod"].includes(peek().value)) {
        const op = next().value;
        const r = parsePrimary();
        if (op === "+") l = E.add(l, r);
        else if (op === "-") l = E.sub(l, r);
      }
      return l;
    };
    const parsePrimary = (): Expr => {
      const t = peek();
      if (t.kind === "(") { next(); const inner = parseOr(); if (peek().kind === ")") next(); return inner; }
      if (t.kind === "STR") { next(); return E.str(t.value); }
      if (t.kind === "NUM") { next(); return E.int(Math.round(Number(t.value))); }
      if (t.kind === "PATH") { next(); return E.var(resolvePath(t.value)); }
      if (t.kind === "IDENT") {
        const name = next().value;
        if (peek().kind === "(") {
          next();
          const args: Expr[] = [];
          if (peek().kind !== ")") {
            args.push(parseOr());
            while (peek().kind === ",") { next(); args.push(parseOr()); }
          }
          if (peek().kind === ")") next();
          const fn = name.toLowerCase();
          if (fn === "true") return E.bool(true);
          if (fn === "false") return E.bool(false);
          if (fn === "not" && args[0]) return E.not(args[0]);
          if (fn === "selected" && args[0] && args[1]) { recLit(args[0], args[1]); return E.eq(args[0], args[1]); }
          if (fn === "string-length" && args[0]) return E.ite(E.neq(args[0], E.str("")), E.int(1), E.int(0));
          if (fn === "if" && args.length >= 3) return E.ite(args[0], args[1], args[2]);
          if (fn === "int" || fn === "number") return args[0] ?? E.int(0);
          unmodeled.push({ id: `${curNs}:${name}`, reason: `Unmodeled XPath fn ${name}()`, sourceRef: curNs });
          return E.bool(true);
        }
        return name === "." ? E.var(resolvePath(curNs)) : E.var(name);
      }
      if (t.kind !== "EOF") next();
      return E.bool(true);
    };
    return parseOr();
  };

  const parsedRel = new Map<string, Expr>();
  for (const b of binds) {
    if (b.relevant) parsedRel.set(b.nodeset, parseRel(b.relevant, b.nodeset));
  }

  const isNumericInput = (id: string) => numVars.has(id) && !strVals.has(id);
  const inputEnumDomain = (id: string): string[] => {
    const ds = new Set(strVals.get(id) ?? ["", "yes", "no"]);
    ds.add("");
    if (!ds.has("no") && !ds.has("other")) ds.add("other");
    return ["", ...[...ds].filter((x) => x !== "").sort()];
  };
  const declareInput = (id: string): IRVar =>
    isNumericInput(id)
      ? { name: id, type: "int", min: 0, max: 120, initial: 0, role: "input" }
      : { name: id, type: "enum", domain: inputEnumDomain(id), initial: "", role: "input" };

  // Calculated nodes become derived variables tied to their `calculate` expression.
  const calc = compileCalculatedBinds(
    binds
      .filter((b) => b.calculate && b.type !== "group")
      .map((b) => {
        const id = varIdByNodeset.get(b.nodeset)!;
        return { id, nodeset: b.nodeset, calculate: b.calculate!, relVar: `rel__${id}` };
      }),
    {
      parseCondition: (text, ns) => parseRel(text, ns),
      resolvePath: (ns) => {
        const ex = varIdByNodeset.get(ns);
        if (ex) return ex;
        const sn = ns.split("/").filter(Boolean).pop() ?? ns;
        varIdByNodeset.set(ns, sn);
        return sn;
      },
      numericVars: numVars,
      stringValues: strVals,
      inputEnumDomain,
      isNumericInput,
    }
  );

  const splitAnd = (e: Expr): Expr[] => (e.op === "and" ? e.args.flatMap(splitAnd) : [e]);
  const fmt = (e: Expr): string => {
    if (e.op === "var") return e.name;
    if (e.op === "str") return `'${e.value}'`;
    if (e.op === "int" || e.op === "bool") return String(e.value);
    if (e.op === "not") return e.arg.op === "eq" ? `${fmt(e.arg.left)} != ${fmt(e.arg.right)}` : `NOT (${fmt(e.arg)})`;
    if (e.op === "eq") return `${fmt(e.left)} = ${fmt(e.right)}`;
    if (e.op === "neq") return `${fmt(e.left)} != ${fmt(e.right)}`;
    if (e.op === "lt") return `${fmt(e.left)} < ${fmt(e.right)}`;
    if (e.op === "gt") return `${fmt(e.left)} > ${fmt(e.right)}`;
    if (e.op === "and") return e.args.map(fmt).join(" AND ");
    if (e.op === "or") return `(${e.args.map(fmt).join(" OR ")})`;
    return e.op;
  };

  const bindSet = new Set(binds.map((b) => b.nodeset));
  const vars: IRVar[] = [];
  const clauses: IRClause[] = [];
  const outcomes: IROutcome[] = [];
  const declared = new Set<string>();
  const ensureVar = (v: IRVar) => { if (!declared.has(v.name)) { declared.add(v.name); vars.push(v); } };

  for (const b of binds) {
    const id = varIdByNodeset.get(b.nodeset)!;
    const relVar = `rel__${id}`;
    ensureVar({ name: relVar, type: "bool", role: "outcome" });

    if (b.type !== "group") {
      ensureVar(calc.derivedVars.get(id) ?? declareInput(id));
    }

    const parts = b.nodeset.split("/").filter(Boolean);
    const parentRelVars: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      const pref = "/" + parts.slice(0, i).join("/");
      if (bindSet.has(pref) && parsedRel.has(pref)) parentRelVars.push(`rel__${varIdByNodeset.get(pref)!}`);
    }

    const own = parsedRel.get(b.nodeset);
    const ownConjs = own ? splitAnd(own) : [];
    const allConjs = [...parentRelVars.map((pv) => E.eq(E.var(pv), E.bool(true))), ...ownConjs];

    if (allConjs.length === 0) {
      clauses.push({ id: `rel_always_${id}`, label: `${id} always relevant`, sourceRef: b.nodeset, kind: "guard", targetVar: relVar, expr: E.eq(E.var(relVar), E.bool(true)), trackForMus: false });
    } else {
      parentRelVars.forEach((pv, idx) => {
        clauses.push({ id: `parent_rel_${id}_${idx}`, label: `${id} requires parent group ${pv.replace(/^rel__/, "")}`, sourceRef: b.nodeset, kind: "guard", targetVar: relVar, expr: E.implies(E.eq(E.var(relVar), E.bool(true)), E.eq(E.var(pv), E.bool(true))), trackForMus: true });
      });
      ownConjs.forEach((c, idx) => {
        clauses.push({ id: `rel_${id}_c${idx + 1}`, label: `${id} requires ${fmt(c)}`, sourceRef: b.nodeset, kind: "guard", targetVar: relVar, expr: E.implies(E.eq(E.var(relVar), E.bool(true)), c), trackForMus: true });
      });
      clauses.push({
        id: `rel_iff_rev_${id}`,
        label: `${id} shown when all guards hold`,
        sourceRef: b.nodeset,
        kind: "binding",
        targetVar: relVar,
        expr: E.implies(allConjs.length === 1 ? allConjs[0] : E.and(...allConjs), E.eq(E.var(relVar), E.bool(true))),
        trackForMus: false,
      });
    }

    if (b.type !== "group" && !b.calculate && (own || parentRelVars.length > 0)) {
      const ansExpr = numVars.has(id) && !strVals.has(id) ? E.neq(E.var(id), E.int(0)) : E.neq(E.var(id), E.str(""));
      clauses.push({
        id: `forward_fill_${id}`,
        label: `${id} can only be answered when visible`,
        sourceRef: b.nodeset,
        kind: "invariant",
        targetVar: id,
        expr: E.implies(ansExpr, E.eq(E.var(relVar), E.bool(true))),
        trackForMus: false,
      });
    }

    outcomes.push({ id, varName: relVar, label: b.label ?? id, reachExpr: E.eq(E.var(relVar), E.bool(true)), sourceRef: b.nodeset });
  }

  for (const [, id] of varIdByNodeset.entries()) {
    if (!declared.has(id)) ensureVar(calc.derivedVars.get(id) ?? declareInput(id));
  }
  for (const v of calc.auxVars) ensureVar(v);
  clauses.push(...calc.clauses);

  return { id: formId, mode: "dag", vars, clauses, outcomes, unmodeled: [] };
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
      return { kind: "dungeon", path: abs, ir: compileDungeonSpecToIR(raw as DungeonSpecLike), raw };
    }
  }
  throw new Error(`Unsupported artifact format: ${filePath}`);
}
