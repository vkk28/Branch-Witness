/**
 * Node-side concrete XForm replay in the real milkway/rxeval 0.1.2 WASM engine (Node build).
 * Shared by `branchwitness repair` and the MCP `replay_witness` tool.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ScalarValue } from "@branchwitness/core";
import { parseXFormXml, xformWitnessAnswers, type XFormEngineReplay } from "@branchwitness/adapter-xform";
import { REPO_ROOT } from "./artifact-loader.js";

export const RXEVAL_ENGINE_LABEL = "milkway/rxeval 0.1.2 WASM";
export const RXEVAL_NODE_PATH = path.join(REPO_ROOT, "vendor/rxeval-wasm/pkg-node/rxeval_wasm.js");

export interface RxEvalNodeModule {
  replay_sequence_json(xformXml: string, stepsJson: string, watchPathsJson: string): string;
  rxeval_version(): string;
}

let rxevalModule: RxEvalNodeModule | null = null;

export function loadRxEvalNode(): RxEvalNodeModule {
  if (rxevalModule) return rxevalModule;
  if (!fs.existsSync(RXEVAL_NODE_PATH)) {
    throw new Error(
      `rxeval Node WASM build not found at ${RXEVAL_NODE_PATH}. Build it with wasm-pack (--target nodejs) into vendor/rxeval-wasm/pkg-node.`
    );
  }
  const require = createRequire(import.meta.url);
  rxevalModule = require(RXEVAL_NODE_PATH) as RxEvalNodeModule;
  return rxevalModule;
}

/**
 * Enters a witness one answer at a time in form order (forward-fill), then reads whether the
 * target and every answered question are relevant in rxeval. select_multiple answers are entered
 * as space-separated option values.
 */
export async function replayWitnessInRxEvalNode(
  xml: string,
  inputs: Record<string, ScalarValue>,
  targetShortName: string
): Promise<XFormEngineReplay[]> {
  const rx = loadRxEvalNode();
  const summary = parseXFormXml(xml);
  const binds = summary.binds;
  // select_multiple option Booleans -> one space-separated answer per question.
  const { answers: entered, unresolved } = xformWitnessAnswers(inputs, summary);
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
  const skipped = [...Object.keys(entered).filter((k) => !pathOf.has(k)), ...unresolved];
  const answers = Object.entries(entered)
    .filter(([k, v]) => pathOf.has(k) && v !== "" && v !== -1)
    .sort(([a], [b]) => (orderOf.get(a) ?? 0) - (orderOf.get(b) ?? 0))
    .map(([k, v]) => ({ name: k, path: pathOf.get(k)!, value: String(v) }));

  const t0 = performance.now();
  const rows = JSON.parse(
    rx.replay_sequence_json(
      xml,
      JSON.stringify(answers.map((a) => ({ label: a.name, sets: { [a.path]: a.value } }))),
      JSON.stringify([targetPath, ...answers.map((a) => a.path)])
    )
  ) as Array<{ relevant: Record<string, boolean> }>;
  const last = rows[rows.length - 1]?.relevant ?? {};
  return [
    {
      engineLabel: RXEVAL_ENGINE_LABEL,
      targetVisible: Boolean(last[targetPath]),
      hiddenAnswered: answers.filter((a) => !last[a.path]).map((a) => a.name),
      skipped,
      elapsedMs: +(performance.now() - t0).toFixed(2),
    },
  ];
}
