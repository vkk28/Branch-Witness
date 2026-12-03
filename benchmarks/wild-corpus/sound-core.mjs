/**
 * Sound re-check of "this question can never be asked" for wild XLSForms.
 *
 * The production compiler is tuned for useful answers on forms like WHO VA; on arbitrary forms some
 * constructs are approximated (calculations, arithmetic, relative paths, unsupported functions,
 * integer ranges 0..120, enum domains built from literals). Any approximation that ADDS constraints
 * could fake an "unreachable" result. This module builds an over-approximation that keeps only
 * clauses whose encoding is exact, so UNSAT here implies UNSAT in the real form:
 *
 *  - drops every clause of a bind whose raw relevant / calculate text contains a construct the XPath
 *    subset does not model exactly (relative paths, predicates, instance(), jr:*, arithmetic, dates,
 *    string functions, ...), and every calculate clause (derived values become free inputs);
 *  - drops clauses that are not well-typed Boolean conditions over declared variables;
 *  - widens integer variables to [-1e6, 1e6] and adds an unmentioned value to every enum domain,
 *    so real answers outside the model's literals are still representable. Integers are widened to
 *    [-1e6, 1e6]: calculated values such as day differences can be negative.
 * Dropping a clause only adds behaviours, so the result can only turn UNSAT into SAT, never the reverse.
 */
import { extractExprVars, sliceDagForOutcome } from "../../packages/branchwitness-core/dist/index.js";

export const OTHER_VALUE = "__unmentioned_choice__";

/** Constructs whose presence in a bind's raw relevant/calculate means the parse may not be exact. */
const IMPURE_TEXT = [
  /\.\.\//, // relative paths
  /(^|[\s(,=!<>])\.(?![\w/])/, // context node "."
  /\$\{/, // unconverted XLSForm references
  /\[/, // predicates
  /\binstance\s*\(/,
  /\bjr:/,
  /\bcurrent\s*\(/,
  /\bposition\s*\(/,
  /\bindexed-repeat\s*\(/,
  /\bcount\s*\(/,
  /\bcoalesce\s*\(/,
  /\bconcat\s*\(/,
  /\bsubstr(ing)?(-before|-after)?\s*\(/,
  /\bcontains\s*\(/,
  /\bstarts-with\s*\(/,
  /\bregex\s*\(/,
  /\bpulldata\s*\(/,
  /\b(today|now|date|decimal-date-time|decimal-date|format-date|date-time)\s*\(/,
  /\b(sum|min|max|round|abs|pow|int|number|boolean|string|translate|normalize-space|uuid|once|random|cht:[\w-]+)\s*\(/,
  /\bselected-at\s*\(/,
  /\bif\s*\(/,
  /\s\*\s|\bdiv\b|\bmod\b|[^<>!=\s]\s*-\s+\d|\+/, // arithmetic
  /\d+\.\d+/, // decimals (parser rounds them)
];

function stripStrings(text) {
  return text.replace(/'[^']*'|"[^"]*"/g, "''");
}

/**
 * @param selects Map nodeset -> { kind: "select" | "select1" } (choiceValues(xml)). `selected()` is
 *   exact only on a select control (token test on a select_multiple, equality on a select_one);
 *   on a text or calculated value it is a token test the equality encoding does not model.
 *   `count-selected()` is exact only on a select_multiple (sum of option Booleans).
 */
export function impurityReasons(text, selects = new Map()) {
  if (!text) return [];
  const t = stripStrings(text);
  const out = [];
  for (const re of IMPURE_TEXT) if (re.test(t)) out.push(re.source);
  for (const m of t.matchAll(/\bselected\s*\(\s*([^,)\s]+)\s*,/g)) {
    if (!selects.has(m[1])) out.push(`selected() on a non-select value (${m[1]})`);
  }
  for (const m of t.matchAll(/\bcount-selected\s*\(\s*([^)\s]+)\s*\)/g)) {
    if (selects.get(m[1])?.kind !== "select") out.push(`count-selected() on a non-select_multiple value (${m[1]})`);
  }
  if (/\bcount-selected\s*\(/.test(t) && !/\bcount-selected\s*\(\s*[^)\s]+\s*\)/.test(t)) out.push("count-selected() with a computed argument");
  // string-length is exact only as a non-empty test.
  const sl = t.match(/string-length\s*\([^)]*\)\s*(=|!=|>=|>|<=|<)\s*(\d+)/g) ?? [];
  for (const m of sl) {
    const [, op, n] = m.match(/(=|!=|>=|>|<=|<)\s*(\d+)$/);
    const ok = (op === ">" && n === "0") || (op === "=" && n === "0") || (op === "!=" && n === "0") || (op === ">=" && n === "1") || (op === "<" && n === "1");
    if (!ok) out.push(`string-length ${op} ${n}`);
  }
  if (/string-length/.test(t) && sl.length === 0) out.push("bare string-length");
  return out;
}

const REL_OPS = new Set(["lt", "lte", "gt", "gte"]);

/** Type of an expression: "bool" | "int" | "enum:<var>" | "str" | null (ill-typed / unknown). */
function typeOf(e, vars) {
  switch (e.op) {
    case "bool":
      return "bool";
    case "int":
      return "int";
    case "str":
      return "str";
    case "var": {
      const v = vars.get(e.name);
      if (!v) return null;
      return v.type === "enum" ? `enum:${e.name}` : v.type;
    }
    case "not":
      return typeOf(e.arg, vars) === "bool" ? "bool" : null;
    case "and":
    case "or":
      return e.args.every((a) => typeOf(a, vars) === "bool") ? "bool" : null;
    case "implies":
      return typeOf(e.premise, vars) === "bool" && typeOf(e.conclusion, vars) === "bool" ? "bool" : null;
    case "eq":
    case "neq": {
      const l = typeOf(e.left, vars);
      const r = typeOf(e.right, vars);
      if (!l || !r) return null;
      const enumOf = (t) => (t.startsWith("enum:") ? t.slice(5) : null);
      if (enumOf(l) || enumOf(r)) {
        const other = enumOf(l) ? r : l;
        return other === "str" || other.startsWith("enum:") ? "bool" : null;
      }
      return l === r ? "bool" : null;
    }
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return typeOf(e.left, vars) === "int" && typeOf(e.right, vars) === "int" ? "bool" : null;
    case "inSet":
      return typeOf(e.expr, vars) ? "bool" : null;
    default:
      return null; // ite / add / sub: not exact in relevance
  }
}

function hasArith(e) {
  if (e.op === "add" || e.op === "sub" || e.op === "ite") return true;
  for (const k of ["arg", "left", "right", "premise", "conclusion", "expr", "cond", "thenBranch", "elseBranch"]) if (e[k] && hasArith(e[k])) return true;
  return (e.args ?? []).some(hasArith);
}

/**
 * @param ir      compiled DAG IR
 * @param binds   parseXFormXml(xml).binds
 * @param context { repeatNodesets: string[], selectMultipleNodesets: Set<string> }
 */
export function buildSoundIR(ir, binds, context) {
  const bindByNodeset = new Map(binds.map((b) => [b.nodeset, b]));
  const impureBind = new Map();
  for (const b of binds) {
    const reasons = [...impurityReasons(b.relevant, context.selects), ...(b.calculate ? ["calculate"] : [])];
    if (reasons.length) impureBind.set(b.nodeset, reasons);
  }
  const vars = new Map(
    ir.vars.map((v) => {
      if (v.type === "int") return [v.name, { ...v, min: -1_000_000, max: 1_000_000 }];
      if (v.type === "enum") return [v.name, { ...v, domain: [...new Set([...(v.domain ?? [""]), OTHER_VALUE])] }];
      return [v.name, v];
    })
  );
  const dropped = [];
  const kept = [];
  for (const c of ir.clauses) {
    let why = null;
    // select_multiple encoding clauses (msel_*) state XForms semantics of the control itself
    // (option <-> value, count-selected, forward fill, options absent from a static list); they do
    // not depend on the question's own relevance text, so they are kept as exact.
    if (c.id.startsWith("msel_")) {
      if ([...extractExprVars(c.expr)].some((n) => !vars.has(n))) dropped.push({ id: c.id, why: "undeclared variable" });
      else kept.push(c);
      continue;
    }
    if (c.id.startsWith("calc_") || c.id.startsWith("nan_")) why = "calculate";
    else if (c.sourceRef && impureBind.has(c.sourceRef)) why = `bind text: ${impureBind.get(c.sourceRef).join(", ")}`;
    else if (typeOf(c.expr, vars) !== "bool") why = "not a well-typed Boolean condition";
    else if (hasArith(c.expr)) why = "arithmetic";
    else if ([...extractExprVars(c.expr)].some((n) => !vars.has(n))) why = "undeclared variable";
    if (why) dropped.push({ id: c.id, why });
    else kept.push(c);
  }
  return {
    ir: { ...ir, id: `${ir.id}#sound`, vars: [...vars.values()], clauses: kept, unmodeled: [] },
    dropped,
    impureBind,
    bindByNodeset,
  };
}

/** select_multiple questions in an outcome's cone (for reporting; no longer an exclusion). */
export function selectMultipleInCone(soundIR, outcomeId, binds, context) {
  const byShort = new Map();
  for (const b of binds) if (!byShort.has(b.shortName)) byShort.set(b.shortName, b.nodeset);
  const out = new Set();
  for (const v of sliceDagForOutcome(soundIR, outcomeId).vars) {
    const q = v.name.split("#")[0];
    const vns = byShort.get(q);
    if (vns && context.selectMultipleNodesets.has(vns)) out.add(q);
  }
  return [...out];
}

/** Exclusion reasons for a candidate outcome (repeats, intentional retirement). */
export function exclusionReasons(soundIR, outcomeId, mus, binds, context) {
  const reasons = [];
  const outcome = soundIR.outcomes.find((o) => o.id === outcomeId);
  const ns = outcome?.sourceRef ?? "";
  if (context.repeatNodesets.some((r) => ns === r || ns.startsWith(r + "/"))) reasons.push("inside a repeat");
  const cone = sliceDagForOutcome(soundIR, outcomeId);
  const byShort = new Map();
  for (const b of binds) if (!byShort.has(b.shortName)) byShort.set(b.shortName, b.nodeset);
  for (const v of cone.vars) {
    const vns = byShort.get(v.name.split("#")[0]);
    // select_multiple fields are modeled exactly now (per-option Booleans); with
    // `context.excludeSelectMultiple` the old Wave 1 exclusion is reproduced for comparison.
    if (context.excludeSelectMultiple && vns && context.selectMultipleNodesets.has(vns)) reasons.push(`select_multiple in cone (${v.name})`);
    if (vns && context.repeatNodesets.some((r) => vns.startsWith(r + "/"))) reasons.push(`repeat field in cone (${v.name})`);
  }
  for (const c of mus?.clauses ?? []) {
    const clause = soundIR.clauses.find((x) => x.id === c.id);
    if (!clause) continue;
    const conj = clause.expr.op === "implies" ? clause.expr.conclusion : clause.expr;
    if (extractExprVars(conj).size === 0) reasons.push(`constant condition (${c.label}): intentional retirement`);
  }
  // Raw relevant of the question or an ancestor that is literally false.
  const FALSY = /^\s*(0|false\(\)|false|'1'\s*=\s*'2'|"1"\s*=\s*"2"|1\s*=\s*2|0\s*=\s*1|'a'\s*=\s*'b')\s*$/i;
  for (const b of binds) {
    if ((ns === b.nodeset || ns.startsWith(b.nodeset + "/")) && b.relevant && FALSY.test(b.relevant)) {
      reasons.push(`relevant literally false on ${b.nodeset}: intentional`);
    }
  }
  return [...new Set(reasons)];
}

/** Nodesets of <repeat> and of select_multiple questions, from the XForm body. */
export function formStructure(xml) {
  const repeatNodesets = [...xml.matchAll(/<repeat\b[^>]*\bnodeset="([^"]+)"/g)].map((m) => m[1]);
  const selectMultipleNodesets = new Set([...xml.matchAll(/<select\b(?!1)[^>]*\bref="([^"]+)"/g)].map((m) => m[1]));
  return { repeatNodesets, selectMultipleNodesets };
}

/** Real choice values per select nodeset (inline <item>s or itemset secondary instances). */
export function choiceValues(xml) {
  const lists = new Map();
  for (const m of xml.matchAll(/<instance\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/instance>/g)) {
    const names = [...m[2].matchAll(/<name>([^<]*)<\/name>/g)].map((n) => n[1].trim()).filter(Boolean);
    if (names.length) lists.set(m[1], [...new Set(names)]);
  }
  const out = new Map();
  for (const m of xml.matchAll(/<(select1?)\b[^>]*\bref="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
    const inline = [...m[3].matchAll(/<value>([^<]+)<\/value>/g)].map((v) => v[1].trim());
    const list = /<itemset\s+nodeset="instance\('([^']+)'\)/.exec(m[3])?.[1];
    const vals = inline.length ? inline : list ? lists.get(list) ?? [] : [];
    const dynamic = /<itemset\b/.test(m[3]) && !/^instance\('[^']+'\)\/root\/item$/.test(/<itemset\s+nodeset="([^"]+)"/.exec(m[3])?.[1] ?? "");
    out.set(m[2], { kind: m[1], values: [...new Set(vals)], dynamic });
  }
  return out;
}
