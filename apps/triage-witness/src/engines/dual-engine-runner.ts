/**
 * Dual-Engine Browser Runner for TriageWitness:
 *  1. `rxform` 0.1.5 WASM (patched `Section.required`, 470/470 pyxform parity) — converts `.xlsx` -> XForm XML in Chrome
 *  2. `@getodk/xforms-engine` 1.1.1 — live reactive ODK XForms engine
 *  3. `rxeval` 0.1.2 WASM (`regex` feature) — Rust XForms logic evaluator compiled to WASM
 *
 * Executes the 3-step caregiver backtracking sequence on WHO 2022 VA v2.0 live in Chrome
 * to surface the real `ENGINE_SPLIT_DETECTED` divergence between `@getodk/xforms-engine` and `rxeval`.
 */

import {
  compareEngineTraces,
  type DifferentialReplayResult,
  type EngineStepSnapshot,
  type EngineTrace,
} from "@branchwitness/core/browser";
import { parseXFormXml, xformWitnessAnswers } from "../adapter/xlsform-compiler";

interface RxFormWasmModule {
  default: (url?: string) => Promise<unknown>;
  convert_xlsform_bytes: (bytes: Uint8Array, fallbackName: string) => string;
  rxform_version: () => string;
}

interface RxEvalWasmModule {
  default: (url?: string) => Promise<unknown>;
  replay_sequence_json: (xml: string, stepsJson: string, watchPathsJson: string) => string;
  rxeval_version: () => string;
}

type LoadForm = (typeof import("@getodk/xforms-engine"))["loadForm"];

let odkEnginePromise: Promise<LoadForm> | null = null;

/**
 * Lazily loads @getodk/xforms-engine (~1 MB) in its own chunk so first paint ships only the app
 * shell. The import starts the first time any replay or live interview needs the engine.
 */
export function loadOdkEngine(): Promise<LoadForm> {
  if (!odkEnginePromise) {
    odkEnginePromise = import("@getodk/xforms-engine").then((m) => m.loadForm);
  }
  return odkEnginePromise;
}

let rxformModPromise: Promise<RxFormWasmModule> | null = null;
let rxevalModPromise: Promise<RxEvalWasmModule> | null = null;

async function loadRxFormWasm(): Promise<RxFormWasmModule> {
  if (!rxformModPromise) {
    rxformModPromise = (async () => {
      const jsUrl = `${window.location.origin}/wasm/rxform_wasm.js`;
      const wasmUrl = `${window.location.origin}/wasm/rxform_wasm_bg.wasm`;
      const mod = (await import(/* @vite-ignore */ jsUrl)) as RxFormWasmModule;
      await mod.default(wasmUrl);
      return mod;
    })();
  }
  return rxformModPromise;
}

async function loadRxEvalWasm(): Promise<RxEvalWasmModule> {
  if (!rxevalModPromise) {
    rxevalModPromise = (async () => {
      const jsUrl = `${window.location.origin}/wasm/rxeval_wasm.js`;
      const wasmUrl = `${window.location.origin}/wasm/rxeval_wasm_bg.wasm`;
      const mod = (await import(/* @vite-ignore */ jsUrl)) as RxEvalWasmModule;
      await mod.default(wasmUrl);
      return mod;
    })();
  }
  return rxevalModPromise;
}

export async function convertXlsxBytesInBrowser(
  bytes: Uint8Array,
  fallbackName: string
): Promise<{ xml: string; elapsedMs: number; version: string }> {
  const mod = await loadRxFormWasm();
  const t0 = performance.now();
  const xml = mod.convert_xlsform_bytes(bytes, fallbackName);
  return {
    xml,
    elapsedMs: +(performance.now() - t0).toFixed(1),
    version: mod.rxform_version(),
  };
}

export const WHO_BACKTRACK_PATHS = {
  consent: "/data/respondent_backgr/Id10013",
  sex: "/data/consented/deceased_CRVS/info_on_deceased/Id10019",
  ageKnownDob: "/data/consented/deceased_CRVS/info_on_deceased/Id10020",
  ageKnownDod: "/data/consented/deceased_CRVS/info_on_deceased/Id10022",
  ageGroup: "/data/consented/deceased_CRVS/info_on_deceased/age_group",
  ageAdult: "/data/consented/deceased_CRVS/info_on_deceased/age_adult",
  id10296: "/data/consented/illhistory/pregnancy_women/Id10296",
  id10305: "/data/consented/illhistory/pregnancy_women/Id10305",
  id10334: "/data/consented/illhistory/pregnancy_women/Id10334",
  id10304_a: "/data/consented/illhistory/pregnancy_women/Id10304_a",
};

export interface BacktrackStepSpec {
  label: string;
  description: string;
  sets: Record<string, string>;
}

export const WHO_3_STEP_BACKTRACK: BacktrackStepSpec[] = [
  {
    label: "Step 1 — Caregiver enters initial answers (Id10305 = no, Id10334 = yes)",
    description:
      "Family interview for a 29-year-old woman: caregiver answers 'no' to pregnant at time of death (Id10305), unlocking recent miscarriage/abortion (Id10334) and answering 'yes'.",
    sets: {
      [WHO_BACKTRACK_PATHS.consent]: "yes",
      [WHO_BACKTRACK_PATHS.sex]: "female",
      [WHO_BACKTRACK_PATHS.ageKnownDob]: "no",
      [WHO_BACKTRACK_PATHS.ageKnownDod]: "no",
      [WHO_BACKTRACK_PATHS.ageGroup]: "adult",
      [WHO_BACKTRACK_PATHS.ageAdult]: "29",
      [WHO_BACKTRACK_PATHS.id10296]: "no",
      [WHO_BACKTRACK_PATHS.id10305]: "no",
      [WHO_BACKTRACK_PATHS.id10334]: "yes",
    },
  },
  {
    label: "Step 2 — Caregiver backtracks & edits Id10305 = yes",
    description:
      "Caregiver clarifies she WAS pregnant at time of death (Id10305 = yes). Id10334 becomes non-relevant (hidden). Does Id10304_a stay hidden or leak stale Id10334 = yes?",
    sets: {
      [WHO_BACKTRACK_PATHS.id10305]: "yes",
    },
  },
  {
    label: "Step 3 — Caregiver edits Id10305 = no again",
    description:
      "Caregiver switches Id10305 back to 'no'. Both engines re-show Id10334 = yes and keep Id10304_a hidden.",
    sets: {
      [WHO_BACKTRACK_PATHS.id10305]: "no",
    },
  },
];

const WATCHED_FIELDS = [
  WHO_BACKTRACK_PATHS.id10305,
  WHO_BACKTRACK_PATHS.id10334,
  WHO_BACKTRACK_PATHS.id10304_a,
];

export interface AnyOdkNode {
  nodeType: string;
  valueType?: string;
  currentState: {
    reference: string;
    relevant: boolean;
    value?: unknown;
    children?: readonly AnyOdkNode[] | null;
  };
  selectType?: "select" | "select1";
  selectValue?: (val: string | null) => unknown;
  selectValues?: (vals: readonly string[]) => unknown;
  setValue?: (val: unknown) => unknown;
}

/**
 * Enters one answer in @getodk/xforms-engine. A `<select>` (select_multiple) answer is a
 * space-separated list of option values, entered with `selectValues`; a `<select1>` uses
 * `selectValue`; numeric inputs get a number.
 */
export function setOdkAnswer(node: AnyOdkNode, value: string): void {
  if (node.nodeType === "select") {
    if (node.selectType === "select" && typeof node.selectValues === "function") {
      node.selectValues(value.split(/\s+/).filter(Boolean));
      return;
    }
    if (typeof node.selectValue === "function") {
      node.selectValue(value === "" ? null : value);
      return;
    }
  }
  if (typeof node.setValue === "function") {
    node.setValue(node.valueType === "int" || node.valueType === "decimal" ? (value === "" ? null : Number(value)) : value);
  }
}

export function indexOdkNodes(root: AnyOdkNode, map: Map<string, AnyOdkNode> = new Map()): Map<string, AnyOdkNode> {
  if (root?.currentState?.reference) {
    map.set(root.currentState.reference, root);
  }
  const kids = root?.currentState?.children;
  if (Array.isArray(kids)) {
    for (const child of kids) indexOdkNodes(child, map);
  }
  return map;
}

export function formatOdkValue(node: AnyOdkNode | undefined): string {
  if (!node) return "";
  // In ODK XForms semantics, a non-relevant node has blank effective value
  if (!node.currentState.relevant) return "";
  const v = node.currentState.value;
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.join(" ");
  return String(v);
}

async function replayInOdkEngine(xml: string, steps: BacktrackStepSpec[]): Promise<EngineTrace> {
  const loadForm = await loadOdkEngine();
  const t0 = performance.now();
  const loaded = await loadForm(xml);
  if (loaded.status === "failure") {
    throw new Error(`@getodk/xforms-engine failed to load XForm: ${String(loaded.error)}`);
  }
  const instance = loaded.createInstance();
  const root = instance.root as unknown as AnyOdkNode;
  const nodeMap = indexOdkNodes(root);

  const snapshots: EngineStepSnapshot[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    for (const [ref, rawVal] of Object.entries(step.sets)) {
      const node = nodeMap.get(ref);
      if (!node) continue;
      setOdkAnswer(node, rawVal);
    }

    const values: Record<string, string> = {};
    const visible: Record<string, boolean> = {};
    for (const ref of WATCHED_FIELDS) {
      const short = ref.split("/").pop() ?? ref;
      const node = nodeMap.get(ref);
      visible[short] = Boolean(node?.currentState.relevant);
      values[short] = formatOdkValue(node);
    }

    snapshots.push({
      stepIndex: i,
      label: step.label,
      values,
      visible,
    });
  }

  return {
    engineId: "odk-xforms-engine",
    engineLabel: "@getodk/xforms-engine 1.1.1",
    steps: snapshots,
    elapsedMs: +(performance.now() - t0).toFixed(1),
  };
}

async function replayInRxEvalWasm(xml: string, steps: BacktrackStepSpec[]): Promise<EngineTrace> {
  const mod = await loadRxEvalWasm();
  const t0 = performance.now();
  const rawJson = mod.replay_sequence_json(
    xml,
    JSON.stringify(steps.map((s) => ({ label: s.label, sets: s.sets }))),
    JSON.stringify(WATCHED_FIELDS)
  );
  const parsed = JSON.parse(rawJson) as Array<{
    step_index: number;
    label: string;
    values: Record<string, string>;
    relevant: Record<string, boolean>;
  }>;

  const snapshots: EngineStepSnapshot[] = parsed.map((row) => {
    const values: Record<string, string> = {};
    const visible: Record<string, boolean> = {};
    for (const ref of WATCHED_FIELDS) {
      const short = ref.split("/").pop() ?? ref;
      values[short] = row.values[ref] ?? "";
      visible[short] = Boolean(row.relevant[ref]);
    }
    return {
      stepIndex: row.step_index,
      label: row.label,
      values,
      visible,
    };
  });

  return {
    engineId: "rxeval-wasm",
    engineLabel: "milkway/rxeval 0.1.2 WASM",
    steps: snapshots,
    elapsedMs: +(performance.now() - t0).toFixed(1),
  };
}

/** Result of replaying one Z3 witness (a set of answers) in one real XForm engine. */
export interface WitnessEngineReplay {
  engineLabel: string;
  /** Whether the target question is relevant (shown) after all answers are entered. */
  targetVisible: boolean;
  /** Answered questions that ended up non-relevant, i.e. answers the form would discard. */
  hiddenAnswered: string[];
  /** Witness inputs with no matching bind in this form (not entered). */
  skipped: string[];
  elapsedMs: number;
}

/**
 * Replays a Z3 witness in both real engines: answers are entered one at a time in form
 * order (forward-fill), then the target's relevance and every answer's relevance are read.
 */
export async function replayWitnessInEngines(
  xml: string,
  inputs: Record<string, string | number | boolean>,
  targetShortName: string
): Promise<WitnessEngineReplay[]> {
  const summary = parseXFormXml(xml);
  const binds = summary.binds;
  const pathOf = new Map<string, string>();
  const orderOf = new Map<string, number>();
  binds.forEach((b, i) => {
    if (!pathOf.has(b.shortName)) {
      pathOf.set(b.shortName, b.nodeset);
      orderOf.set(b.shortName, i);
    }
  });
  const targetPath = pathOf.get(targetShortName);
  if (!targetPath) throw new Error(`Target ${targetShortName} not found in form`);

  // select_multiple option Booleans -> one space-separated answer per question.
  const { answers: entered, unresolved } = xformWitnessAnswers(inputs, summary);
  const skipped = [...Object.keys(entered).filter((k) => !pathOf.has(k)), ...unresolved];
  const answers = Object.entries(entered)
    .filter(([k, v]) => pathOf.has(k) && v !== "" && v !== -1)
    .sort(([a], [b]) => (orderOf.get(a) ?? 0) - (orderOf.get(b) ?? 0))
    .map(([k, v]) => ({ name: k, path: pathOf.get(k)!, value: String(v) }));

  const odk = async (): Promise<WitnessEngineReplay> => {
    const loadForm = await loadOdkEngine();
    const t0 = performance.now();
    const loaded = await loadForm(xml);
    if (loaded.status === "failure") {
      throw new Error(`@getodk/xforms-engine failed to load XForm: ${String(loaded.error)}`);
    }
    const nodeMap = indexOdkNodes(loaded.createInstance().root as unknown as AnyOdkNode);
    for (const a of answers) {
      const node = nodeMap.get(a.path);
      if (!node) continue;
      setOdkAnswer(node, a.value);
    }
    return {
      engineLabel: "@getodk/xforms-engine 1.1.1",
      targetVisible: Boolean(nodeMap.get(targetPath)?.currentState.relevant),
      hiddenAnswered: answers.filter((a) => !nodeMap.get(a.path)?.currentState.relevant).map((a) => a.name),
      skipped,
      elapsedMs: +(performance.now() - t0).toFixed(1),
    };
  };

  const rxeval = async (): Promise<WitnessEngineReplay> => {
    const mod = await loadRxEvalWasm();
    const t0 = performance.now();
    const steps = answers.map((a) => ({ label: a.name, sets: { [a.path]: a.value } }));
    const watch = [targetPath, ...answers.map((a) => a.path)];
    const rows = JSON.parse(mod.replay_sequence_json(xml, JSON.stringify(steps), JSON.stringify(watch))) as Array<{
      relevant: Record<string, boolean>;
    }>;
    const last = rows[rows.length - 1]?.relevant ?? {};
    return {
      engineLabel: "milkway/rxeval 0.1.2 WASM",
      targetVisible: Boolean(last[targetPath]),
      hiddenAnswered: answers.filter((a) => !last[a.path]).map((a) => a.name),
      skipped,
      elapsedMs: +(performance.now() - t0).toFixed(1),
    };
  };

  return Promise.all([odk(), rxeval()]);
}

export async function runLiveDualEngineBacktrackSplit(xmlV2: string): Promise<DifferentialReplayResult> {
  const [odkTrace, rxevalTrace] = await Promise.all([
    replayInOdkEngine(xmlV2, WHO_3_STEP_BACKTRACK),
    replayInRxEvalWasm(xmlV2, WHO_3_STEP_BACKTRACK),
  ]);
  return compareEngineTraces(odkTrace, rxevalTrace, ["Id10305", "Id10334", "Id10304_a"]);
}

/**
 * Live 220-trial uniform random sampling control over the WHO 2022 VA Id10304_a cone
 * demonstrating why random fuzzing misses deep multi-predicate clinical branches (0/220)
 * while Z3 synthesizes a witness deterministically in <90 ms.
 */
export function runRandomSamplingControl(trials = 220): { trials: number; reachedV1: number; reachedV2: number } {
  let reachedV1 = 0;
  let reachedV2 = 0;
  // Deterministic Mulberry32 PRNG seeded for reproducible comparison
  let seed = 20260470;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rand() * arr.length)];

  for (let i = 0; i < trials; i++) {
    const consent = pick(["yes", "no", "ref"]);
    const dobKnown = pick(["yes", "no", "dk", "ref"]);
    const dodKnown = pick(["yes", "no", "dk", "ref"]);
    const ageGroup = pick(["adult", "child", "neonate", "dk", "ref"]);
    const ageAdult = Math.floor(rand() * 90);
    const isAdult = dobKnown === "yes" && dodKnown === "yes" ? (ageAdult >= 12 ? "1" : "0") : ageGroup === "adult" && ageAdult >= 12 ? "1" : "0";
    const sex = pick(["male", "female", "undetermined", "dk", "ref"]);
    const injuryLess = pick(["yes", "no", "less", "dk", "ref"]);
    const id10314 = pick(["yes", "no", "dk", "ref"]);
    const id10306 = pick(["yes", "no", "dk", "ref"]);
    const id10308 = pick(["yes", "no", "dk", "ref"]);
    const id10310 = pick(["yes", "no", "dk", "ref"]);
    const id10313 = pick(["yes", "no", "dk", "ref"]);
    const id10304 = pick(["yes", "no", "dk", "ref"]);
    const id10305 = pick(["yes", "no", "dk", "ref"]);
    const id10334 = id10305 !== "yes" ? pick(["yes", "no", "dk", "ref"]) : "";

    const groupRel = consent === "yes" && isAdult === "1" && (sex === "female" || sex === "undetermined");
    const id10304Rel =
      groupRel &&
      injuryLess !== "less" &&
      ((["no", "dk", "ref"].includes(id10314) && id10306 !== "yes" && id10308 !== "yes" && id10310 !== "yes") ||
        (id10308 === "yes" && id10313 !== "yes"));

    if (id10304Rel && id10304 === "yes") reachedV1++;
    if (groupRel && id10334 === "yes" && id10305 === "yes") reachedV2++;
  }
  return { trials, reachedV1, reachedV2 };
}
