/**
 * Live mini-interview: one real @getodk/xforms-engine instance per form version, answered one
 * question at a time the way an interviewer would (a hidden question cannot be answered).
 * Used by Section 02 so reviewers can toggle answers and watch questions appear or lock out.
 */
import { parseXFormXml } from "../adapter/xlsform-compiler";
import { formatOdkValue, indexOdkNodes, loadOdkEngine, type AnyOdkNode } from "./dual-engine-runner";

export interface LiveQuestion {
  name: string;
  label?: string;
  kind: "select" | "number" | "computed" | "text";
  options: string[];
}

export interface LiveCell {
  inForm: boolean;
  relevant: boolean;
  value: string;
}

export interface LiveInterviewSession {
  readonly engineLabel: string;
  /** Enters an answer if the question is currently relevant. Returns false when it is hidden. */
  answer(name: string, value: string): boolean;
  /** Starts a fresh form instance (all answers blank). */
  reset(): void;
  read(names: string[]): Record<string, LiveCell>;
}

interface BindInfo {
  nodeset: string;
  type: string;
  calculate?: string;
  label?: string;
  choices: string[];
  order: number;
}

/**
 * Choice values for `<select1>` questions that use `<itemset nodeset="instance('LIST')/root/item">`
 * (pyxform / rxform output for choice lists): reads `<name>` of each item in that secondary instance.
 */
function itemsetChoices(xml: string): Record<string, string[]> {
  const listValues = new Map<string, string[]>();
  for (const m of xml.matchAll(/<instance\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/instance>/g)) {
    const names = [...m[2].matchAll(/<name>([^<]*)<\/name>/g)].map((n) => n[1].trim()).filter(Boolean);
    if (names.length > 0) listValues.set(m[1], [...new Set(names)]);
  }
  const out: Record<string, string[]> = {};
  for (const m of xml.matchAll(/<select1?\s+[^>]*ref="([^"]+)"[^>]*>([\s\S]*?)<\/select1?>/g)) {
    const list = /<itemset\s+nodeset="instance\('([^']+)'\)/.exec(m[2])?.[1];
    const values = list ? listValues.get(list) : undefined;
    if (values) out[m[1]] = values;
  }
  return out;
}

function indexBinds(xml: string): Map<string, BindInfo> {
  const summary = parseXFormXml(xml);
  const fromItemsets = itemsetChoices(xml);
  const out = new Map<string, BindInfo>();
  summary.binds.forEach((b, order) => {
    if (out.has(b.shortName)) return;
    out.set(b.shortName, {
      nodeset: b.nodeset,
      type: b.type,
      calculate: b.calculate,
      label: b.label,
      choices: summary.choicesByNodeset[b.nodeset] ?? fromItemsets[b.nodeset] ?? [],
      order,
    });
  });
  return out;
}

export async function createLiveInterview(xml: string): Promise<LiveInterviewSession> {
  const loadForm = await loadOdkEngine();
  const loaded = await loadForm(xml);
  if (loaded.status === "failure") {
    throw new Error(`@getodk/xforms-engine failed to load XForm: ${String(loaded.error)}`);
  }
  const binds = indexBinds(xml);
  let nodes = indexOdkNodes(loaded.createInstance().root as unknown as AnyOdkNode);
  const nodeOf = (name: string) => {
    const b = binds.get(name);
    return b ? nodes.get(b.nodeset) : undefined;
  };

  return {
    engineLabel: "@getodk/xforms-engine 1.1.1",
    reset() {
      nodes = indexOdkNodes(loaded.createInstance().root as unknown as AnyOdkNode);
    },
    answer(name, value) {
      const node = nodeOf(name);
      if (!node || !node.currentState.relevant || binds.get(name)?.calculate) return false;
      if (node.nodeType === "select" && typeof node.selectValue === "function") {
        node.selectValue(value === "" ? null : value);
      } else if (typeof node.setValue === "function") {
        node.setValue(node.valueType === "int" || node.valueType === "decimal" ? (value === "" ? null : Number(value)) : value);
      }
      return true;
    },
    read(names) {
      const out: Record<string, LiveCell> = {};
      for (const name of names) {
        const node = nodeOf(name);
        out[name] = node
          ? { inForm: true, relevant: Boolean(node.currentState.relevant), value: formatOdkValue(node) }
          : { inForm: false, relevant: false, value: "" };
      }
      return out;
    },
  };
}

/** Question metadata (labels, answer choices, kind) for the live table, in form order. */
export function describeLiveQuestions(xml: string, names: string[]): LiveQuestion[] {
  const binds = indexBinds(xml);
  return [...new Set(names)]
    .sort((a, b) => (binds.get(a)?.order ?? 1e9) - (binds.get(b)?.order ?? 1e9))
    .map((name) => {
      const b = binds.get(name);
      const kind: LiveQuestion["kind"] = b?.calculate
        ? "computed"
        : b && (b.type === "int" || b.type === "decimal")
          ? "number"
          : b && b.choices.length > 0
            ? "select"
            : "text";
      return { name, label: b?.label, kind, options: b?.choices ?? [] };
    });
}

/** Enters a witness in form order, skipping answers to questions that are hidden at that moment. */
export function enterInFormOrder(
  session: LiveInterviewSession,
  questions: LiveQuestion[],
  answers: Record<string, string>
): string[] {
  const skipped: string[] = [];
  for (const q of questions) {
    const v = answers[q.name];
    if (v === undefined || v === "") continue;
    if (!session.answer(q.name, v)) skipped.push(q.name);
  }
  return skipped;
}
