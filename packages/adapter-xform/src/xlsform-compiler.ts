/**
 * TriageWitness Domain Adapter — ODK XForm XML -> StateWorkflowIR Compiler.
 *
 * Parses ODK XForm `<bind>` elements, `<itext>` question labels, choice domains,
 * and XPath 1.0 `relevant` / `calculate` expressions into `@branchwitness/core`'s
 * domain-agnostic DAG `StateWorkflowIR`.
 *
 * Enforces ODK forward-fill relevance semantics: a non-calculated input question
 * can only carry a non-empty answer if its own relevance guard (and all ancestor
 * group relevance guards) evaluate to true.
 */

import {
  E,
  type Expr,
  type IRClause,
  type IROutcome,
  type IRVar,
  type ScalarValue,
  type StateWorkflowIR,
  type UnmodeledFeature,
} from "@branchwitness/core/browser";
import { compileCalculatedBinds } from "./xform-calculate.js";

export interface ParsedXFormBind {
  nodeset: string;
  shortName: string;
  type: string;
  relevant?: string;
  calculate?: string;
  required?: string;
  constraint?: string;
  label?: string;
}

/** One `<select1>` (select_one) or `<select>` (select_multiple) control from the XForm body. */
export interface XFormSelectInfo {
  kind: "select1" | "select";
  /** Choice values in form order (inline `<item>`s or a static `instance('list')/root/item` itemset). */
  choices: string[];
  /**
   * True when `choices` is the complete, fixed list: inline items, or an itemset over an inline
   * secondary instance with no predicate (no choice_filter, no external `src`). False for dynamic
   * itemsets, where the model cannot assume an option outside `choices` is impossible.
   */
  static: boolean;
}

export interface ParsedXFormSummary {
  formId: string;
  bindCount: number;
  binds: ParsedXFormBind[];
  labels: Record<string, string>;
  /** Inline `<item>` choice values of `<select1>` and `<select>` controls (unchanged legacy view). */
  choicesByNodeset: Record<string, string[]>;
  /** Every select control by nodeset, with its kind and resolved choice list. */
  selects: Record<string, XFormSelectInfo>;
}

// ---------------------------------------------------------------------------------------------
// select_multiple naming: each modeled option of a `<select>` question is its own Boolean IR
// variable `<questionId>#<option>`. `#` cannot occur in an XML element name, so the first `#`
// always separates the question from the option.
// ---------------------------------------------------------------------------------------------
export const MULTI_SELECT_SEP = "#";
/** Dynamic choice lists only: "some option outside the modeled values is ticked". */
export const MULTI_UNLISTED = "__unlisted__";
/** `count-selected(q)`, a derived integer. */
export const MULTI_COUNT = "__count__";
/** Dynamic choice lists only: how many ticked options lie outside the modeled values. */
export const MULTI_EXTRA = "__extra__";
/** Whole-value enum label for "a combination of ticked options not listed in the domain". */
export const MULTI_FILLER = "__multi__";

export const multiSelectVar = (questionId: string, option: string) => `${questionId}${MULTI_SELECT_SEP}${option}`;

/** Splits `<questionId>#<option>` (option may itself contain `#`); null for any other name. */
export function parseMultiSelectVar(name: string): { question: string; option: string } | null {
  const i = name.indexOf(MULTI_SELECT_SEP);
  if (i <= 0 || i === name.length - 1) return null;
  return { question: name.slice(0, i), option: name.slice(i + 1) };
}

/** Choice values of each select control, resolving static itemsets over inline secondary instances. */
function parseSelects(xml: string): Record<string, XFormSelectInfo> {
  const instances = new Map<string, { src?: string; body: string }>();
  for (const m of xml.matchAll(/<instance\b([^>]*?)(?:\/>|>([\s\S]*?)<\/instance>)/g)) {
    const id = /\bid="([^"]+)"/.exec(m[1])?.[1];
    if (!id) continue;
    instances.set(id, { src: /\bsrc="([^"]+)"/.exec(m[1])?.[1], body: m[2] ?? "" });
  }
  const out: Record<string, XFormSelectInfo> = {};
  for (const m of xml.matchAll(/<(select1?)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const ref = /\bref="([^"]+)"/.exec(m[2])?.[1]?.trim();
    if (!ref) continue;
    const kind = m[1] as "select" | "select1";
    const body = m[3];
    const itemset = /<itemset\s+[^>]*?nodeset="([^"]+)"[^>]*>([\s\S]*?)<\/itemset>/.exec(body);
    if (!itemset) {
      const vals = [...body.matchAll(/<value>([^<]+)<\/value>/g)].map((v) => unescapeXml(v[1]).trim()).filter(Boolean);
      out[ref] = { kind, choices: [...new Set(vals)], static: vals.length > 0 };
      continue;
    }
    const list = /^\s*instance\('([^']+)'\)\/root\/item\s*$/.exec(unescapeXml(itemset[1]))?.[1];
    const inst = list ? instances.get(list) : undefined;
    const valueRef = /<value\s+ref="([^"]+)"/.exec(itemset[2])?.[1] ?? "name";
    if (!inst || inst.src || !/^[A-Za-z_][\w.-]*$/.test(valueRef)) {
      out[ref] = { kind, choices: [], static: false };
      continue;
    }
    const re = new RegExp(`<${valueRef}>([^<]*)</${valueRef}>`, "g");
    const vals = [...inst.body.matchAll(re)].map((v) => unescapeXml(v[1]).trim()).filter(Boolean);
    out[ref] = { kind, choices: [...new Set(vals)], static: vals.length > 0 };
  }
  return out;
}

/** IR variable id of every bind, as the compiler assigns them (`name`, then `name__1`, ...). */
export function xformVarIds(summary: Pick<ParsedXFormSummary, "binds">): Map<string, string> {
  const ids = new Map<string, string>();
  const used = new Map<string, number>();
  for (const b of summary.binds) {
    const n = used.get(b.shortName) ?? 0;
    used.set(b.shortName, n + 1);
    ids.set(b.nodeset, n === 0 ? b.shortName : `${b.shortName}__${n}`);
  }
  return ids;
}

/**
 * Turns a Z3 witness into answers a real XForm engine accepts: every select_multiple question
 * modeled as per-option Booleans becomes one space-separated value (ticked options in choice
 * order, the XForms serialization used by @getodk/xforms-engine, rxeval and Enketo). Helper
 * variables are dropped. `unresolved` lists answers that cannot be expressed with a real choice
 * value (an option outside a dynamic choice list), so a replay can report them instead of
 * silently entering something else.
 */
export function xformWitnessAnswers(
  inputs: Record<string, ScalarValue>,
  xmlOrSummary?: string | ParsedXFormSummary
): { answers: Record<string, ScalarValue>; unresolved: string[] } {
  const summary = typeof xmlOrSummary === "string" ? parseXFormXml(xmlOrSummary) : xmlOrSummary;
  const choiceOrder = new Map<string, string[]>();
  if (summary) {
    for (const [ns, id] of xformVarIds(summary)) {
      const sel = summary.selects[ns];
      if (sel) choiceOrder.set(id, sel.choices);
    }
  }
  const ticked = new Map<string, string[]>();
  const unresolved: string[] = [];
  const answers: Record<string, ScalarValue> = {};
  for (const [k, v] of Object.entries(inputs)) {
    const mv = parseMultiSelectVar(k);
    if (!mv) continue;
    const list = ticked.get(mv.question) ?? [];
    ticked.set(mv.question, list);
    if (mv.option === MULTI_COUNT || mv.option === MULTI_EXTRA) continue;
    if (v !== true) continue;
    if (mv.option === MULTI_UNLISTED) unresolved.push(`${mv.question} (an option outside its modeled choice list)`);
    else list.push(mv.option);
  }
  for (const [k, v] of Object.entries(inputs)) {
    if (parseMultiSelectVar(k)) continue;
    if (ticked.has(k)) continue; // value comes from its option Booleans below
    if (v === MULTI_FILLER) {
      unresolved.push(`${k} (some combination of ticked options)`);
      continue;
    }
    answers[k] = v;
  }
  for (const [q, opts] of ticked) {
    if (opts.length === 0) continue;
    const order = choiceOrder.get(q) ?? [];
    const rank = (o: string) => (order.indexOf(o) < 0 ? order.length : order.indexOf(o));
    answers[q] = [...new Set(opts)].sort((a, b) => rank(a) - rank(b)).join(" ");
  }
  return { answers, unresolved };
}

function unescapeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Extracts all `<bind>` elements, English `<itext>` labels, and choice lists from ODK XForm XML.
 */
export function parseXFormXml(xml: string, formId = "xform"): ParsedXFormSummary {
  const labels: Record<string, string> = {};
  const itextRegex = /<text\s+id="([^"]+?):label"[^>]*>\s*<value[^>]*>([\s\S]*?)<\/value>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = itextRegex.exec(xml)) !== null) {
    const ns = tm[1].trim();
    const val = unescapeXml(tm[2]).replace(/\s+/g, " ").trim();
    if (!labels[ns]) labels[ns] = val;
  }

  // Collect explicit choice values from <select1 ref="..."> and <select ref="...">
  const choicesByNodeset: Record<string, string[]> = {};
  const selectRegex = /<select1?\s+[^>]*ref="([^"]+)"[^>]*>([\s\S]*?)<\/select1?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = selectRegex.exec(xml)) !== null) {
    const ref = sm[1].trim();
    const body = sm[2];
    const vals: string[] = [];
    const valRegex = /<value>([^<]+)<\/value>/gi;
    let vm: RegExpExecArray | null;
    while ((vm = valRegex.exec(body)) !== null) {
      const v = unescapeXml(vm[1]).trim();
      if (v && !vals.includes(v)) vals.push(v);
    }
    if (vals.length > 0) choicesByNodeset[ref] = vals;
  }

  const binds: ParsedXFormBind[] = [];
  const bindRegex = /<bind\s+([^>]+?)\/>/g;
  let bm: RegExpExecArray | null;
  while ((bm = bindRegex.exec(xml)) !== null) {
    const attrs: Record<string, string> = {};
    const attrRegex = /([\w:-]+)="([^"]*)"/g;
    let am: RegExpExecArray | null;
    while ((am = attrRegex.exec(bm[1])) !== null) {
      attrs[am[1]] = unescapeXml(am[2]).trim();
    }
    if (!attrs.nodeset) continue;
    const parts = attrs.nodeset.split("/").filter(Boolean);
    const shortName = parts[parts.length - 1] ?? attrs.nodeset;
    binds.push({
      nodeset: attrs.nodeset,
      shortName,
      type: attrs.type ?? "group",
      relevant: attrs.relevant,
      calculate: attrs.calculate,
      required: attrs.required,
      constraint: attrs.constraint,
      label: labels[attrs.nodeset],
    });
  }

  return {
    formId,
    bindCount: binds.length,
    binds,
    labels,
    choicesByNodeset,
    selects: parseSelects(xml),
  };
}

// ============================================================================
// Lightweight XPath 1.0 Recursive-Descent Parser -> StateWorkflowIR Expr AST
// ============================================================================

type TokenKind =
  | "LPAREN"
  | "RPAREN"
  | "COMMA"
  | "OP"
  | "STRING"
  | "NUMBER"
  | "PATH"
  | "IDENT"
  | "EOF";

interface Token {
  kind: TokenKind;
  value: string;
}

function tokenizeXPath(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "LPAREN", value: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "RPAREN", value: ")" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "COMMA", value: "," });
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let str = "";
      while (i < len && input[i] !== quote) {
        str += input[i++];
      }
      if (i < len) i++;
      tokens.push({ kind: "STRING", value: str });
      continue;
    }
    // Two-char operators
    const two = input.slice(i, i + 2);
    if (two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ kind: "OP", value: two });
      i += 2;
      continue;
    }
    if (ch === "=" || ch === "<" || ch === ">" || ch === "+" || ch === "*") {
      tokens.push({ kind: "OP", value: ch });
      i++;
      continue;
    }
    // Path starting with /
    if (ch === "/") {
      let pathStr = "";
      while (i < len && /[A-Za-z0-9_./:-]/.test(input[i])) {
        pathStr += input[i++];
      }
      tokens.push({ kind: "PATH", value: pathStr });
      continue;
    }
    // Number (including optional leading minus when unary)
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(input[i + 1] ?? ""))) {
      let num = ch;
      i++;
      while (i < len && /[0-9.]/.test(input[i])) {
        num += input[i++];
      }
      tokens.push({ kind: "NUMBER", value: num });
      continue;
    }
    if (ch === "-") {
      tokens.push({ kind: "OP", value: "-" });
      i++;
      continue;
    }
    // Identifier / keyword / relative dot
    if (/[A-Za-z_.]/.test(ch)) {
      let ident = "";
      while (i < len && /[A-Za-z0-9_.:-]/.test(input[i])) {
        ident += input[i++];
      }
      if (ident === "and" || ident === "or" || ident === "div" || ident === "mod") {
        tokens.push({ kind: "OP", value: ident });
      } else {
        tokens.push({ kind: "IDENT", value: ident });
      }
      continue;
    }
    // Skip unknown punctuation
    i++;
  }
  tokens.push({ kind: "EOF", value: "" });
  return tokens;
}

interface XPathCompileContext {
  varIdByNodeset: Map<string, string>;
  observedStringValues: Map<string, Set<string>>;
  numericVars: Set<string>;
  unmodeled: UnmodeledFeature[];
  currentNodeset: string;
  multi?: MultiSelectModel;
}

/**
 * select_multiple (`<select>`) encoding. A question referenced by any expression gets one Boolean
 * per option (all options of a static list; for a dynamic list, every literal the form mentions
 * plus one `__unlisted__` Boolean for anything else), tied to its whole-value enum variable:
 *
 *  - `selected(q, 'o')`   -> `q#o` (an option missing from a static list is pinned to false)
 *  - `count-selected(q)`  -> `q#__count__` = number of true option Booleans (+ `__extra__` for
 *                            unlisted options of a dynamic list)
 *  - `q = ''`             <-> no option ticked
 *  - `q = 'a'`            <-> exactly `a` ticked; `q = 'a b'` -> exactly `a` and `b` ticked;
 *                            a value with a token outside a static list is impossible
 *  - forward fill: an option can only be ticked while `q` (and every ancestor group) is relevant.
 *
 * Every constraint is implied by XForms semantics, so the encoding never removes a real answer.
 */
class MultiSelectModel {
  private touched = new Set<string>();
  private literals = new Map<string, Set<string>>();
  private counted = new Set<string>();

  constructor(private info: Map<string, XFormSelectInfo & { nodeset: string }>) {}

  isMulti(id: string): boolean {
    return this.info.has(id);
  }

  touch(id: string) {
    if (this.info.has(id)) this.touched.add(id);
  }

  option(id: string, opt: string): Expr {
    this.touch(id);
    const set = this.literals.get(id) ?? new Set<string>();
    set.add(opt);
    this.literals.set(id, set);
    return E.eq(E.var(multiSelectVar(id, opt)), E.bool(true));
  }

  count(id: string): Expr {
    this.touch(id);
    this.counted.add(id);
    return E.var(multiSelectVar(id, MULTI_COUNT));
  }

  /**
   * Whole-value enum domain: blank, the filler for "any other combination", each single option of
   * a static list (so a calculation copying the answer keeps the exact value) and every literal the
   * form compares the question with.
   */
  domain(id: string, literals: Iterable<string>): string[] {
    const info = this.info.get(id);
    const vals = new Set([...(info?.static ? info.choices : []), ...literals].filter((v) => v !== "" && v !== MULTI_FILLER));
    return ["", MULTI_FILLER, ...[...vals].sort()];
  }

  build(domainOf: (id: string) => string[]): { vars: IRVar[]; clauses: IRClause[] } {
    const vars: IRVar[] = [];
    const clauses: IRClause[] = [];
    const isTrue = (v: string) => E.eq(E.var(v), E.bool(true));
    const isFalse = (v: string) => E.eq(E.var(v), E.bool(false));
    const any = (xs: Expr[]) => (xs.length === 0 ? E.bool(false) : xs.length === 1 ? xs[0] : E.or(...xs));
    const all = (xs: Expr[]) => (xs.length === 0 ? E.bool(true) : xs.length === 1 ? xs[0] : E.and(...xs));
    const push = (id: string, suffix: string, label: string, targetVar: string, expr: Expr, kind: IRClause["kind"] = "binding") =>
      clauses.push({ id: `msel_${id}_${suffix}`, label, sourceRef: this.info.get(id)!.nodeset, kind, targetVar, expr, trackForMus: false });

    for (const id of this.touched) {
      const info = this.info.get(id)!;
      const domain = domainOf(id);
      const referenced = [...(this.literals.get(id) ?? [])];
      const tokensOf = (v: string) => [...new Set(v.trim().split(/\s+/).filter(Boolean))];
      const domainTokens = domain.filter((v) => v !== "" && v !== MULTI_FILLER).flatMap(tokensOf);
      const options = info.static ? info.choices : [...new Set([...referenced, ...domainTokens])];
      const absent = info.static ? [...new Set([...referenced, ...domainTokens])].filter((o) => !info.choices.includes(o)) : [];
      const optVars = options.map((o) => multiSelectVar(id, o));
      const unlisted = info.static ? null : multiSelectVar(id, MULTI_UNLISTED);
      const ticked = [...optVars, ...(unlisted ? [unlisted] : [])];
      const relTrue = E.eq(E.var(`rel__${id}`), E.bool(true));

      ticked.forEach((v, k) => {
        vars.push({ name: v, type: "bool", initial: false, role: "input" });
        push(id, `ff_${k}`, `${v} can only be ticked while ${id} is visible`, v, E.implies(isTrue(v), relTrue), "invariant");
      });
      absent.forEach((o, k) => {
        const v = multiSelectVar(id, o);
        vars.push({ name: v, type: "bool", initial: false, role: "input" });
        push(id, `absent_${k}`, `'${o}' is not an option of ${id} (static choice list)`, v, isFalse(v), "invariant");
      });

      const none = E.not(any(ticked.map(isTrue)));
      push(id, "empty", `${id} is blank exactly when no option is ticked`, id,
        E.and(E.implies(E.eq(E.var(id), E.str("")), none), E.implies(none, E.eq(E.var(id), E.str("")))));
      push(id, "filler", `${id} = '${MULTI_FILLER}' means some option is ticked`, id,
        E.implies(E.eq(E.var(id), E.str(MULTI_FILLER)), any(ticked.map(isTrue))));
      domain.forEach((val, k) => {
        if (val === "" || val === MULTI_FILLER) return;
        const tokens = tokensOf(val);
        const isVal = E.eq(E.var(id), E.str(val));
        if (info.static && tokens.some((t) => !info.choices.includes(t))) {
          push(id, `val_${k}`, `${id} can never equal '${val}' (not a combination of its choices)`, id, E.implies(isVal, E.bool(false)));
          return;
        }
        const exact = all([
          ...options.map((o, j) => (tokens.includes(o) ? isTrue(optVars[j]) : isFalse(optVars[j]))),
          ...(unlisted ? [isFalse(unlisted)] : []),
        ]);
        push(id, `val_${k}`, `${id} = '${val}' means exactly ${tokens.join(", ")} ticked`, id, E.implies(isVal, exact));
        if (tokens.length === 1) push(id, `val_rev_${k}`, `exactly ${tokens[0]} ticked means ${id} = '${val}'`, id, E.implies(exact, isVal));
      });

      if (this.counted.has(id)) {
        const cnt = multiSelectVar(id, MULTI_COUNT);
        const extra = unlisted ? multiSelectVar(id, MULTI_EXTRA) : null;
        vars.push({ name: cnt, type: "int", min: 0, max: extra ? options.length + 1000 : options.length, initial: 0, role: "derived" });
        let sum: Expr = E.int(0);
        for (const v of optVars) sum = E.add(sum, E.ite(isTrue(v), E.int(1), E.int(0)));
        if (extra) {
          vars.push({ name: extra, type: "int", min: 0, max: 1000, initial: 0, role: "input" });
          sum = E.add(sum, E.var(extra));
          push(id, "extra", `${extra} counts the ticked options outside the modeled list`, extra,
            E.and(E.implies(isTrue(unlisted!), E.gte(E.var(extra), E.int(1))), E.implies(E.gte(E.var(extra), E.int(1)), isTrue(unlisted!))));
        }
        push(id, "count", `count-selected(${id}) = number of ticked options`, cnt, E.eq(E.var(cnt), sum));
      }
    }
    return { vars, clauses };
  }
}

class XPathParser {
  private pos = 0;

  constructor(
    private tokens: Token[],
    private ctx: XPathCompileContext
  ) {}

  private peek(): Token {
    return this.tokens[this.pos] ?? { kind: "EOF", value: "" };
  }

  private next(): Token {
    return this.tokens[this.pos++] ?? { kind: "EOF", value: "" };
  }

  parseExpr(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    const items: Expr[] = [this.parseAnd()];
    while (this.peek().kind === "OP" && this.peek().value === "or") {
      this.next();
      items.push(this.parseAnd());
    }
    return items.length === 1 ? items[0] : E.or(...items);
  }

  private parseAnd(): Expr {
    const items: Expr[] = [this.parseCompare()];
    while (this.peek().kind === "OP" && this.peek().value === "and") {
      this.next();
      items.push(this.parseCompare());
    }
    return items.length === 1 ? items[0] : E.and(...items);
  }

  private parseCompare(): Expr {
    const left = this.parseAdd();
    const tok = this.peek();
    if (tok.kind === "OP" && ["=", "!=", "<", "<=", ">", ">="].includes(tok.value)) {
      this.next();
      const right = this.parseAdd();
      this.recordLiteralDomain(left, right);
      this.recordLiteralDomain(right, left);

      if (["<", "<=", ">", ">="].includes(tok.value)) {
        if (left.op === "var") this.ctx.numericVars.add(left.name);
        if (right.op === "var") this.ctx.numericVars.add(right.name);
      }

      let cmp: Expr;
      switch (tok.value) {
        case "=":
          return E.eq(left, right);
        case "!=":
          return E.neq(left, right);
        case "<":
          cmp = E.lt(left, right);
          break;
        case "<=":
          cmp = E.lte(left, right);
          break;
        case ">":
          cmp = E.gt(left, right);
          break;
        case ">=":
          cmp = E.gte(left, right);
          break;
        default:
          return left;
      }

      // XPath 1.0 NaN semantics: a blank/unanswered numeric node (encoded as -1) evaluates
      // every relational comparison (<, <=, >, >=) to false rather than comparing -1 < C.
      const nonNanGuards: Expr[] = [];
      if (left.op === "var") nonNanGuards.push(E.neq(left, E.int(-1)));
      if (right.op === "var") nonNanGuards.push(E.neq(right, E.int(-1)));
      return nonNanGuards.length > 0 ? E.and(...nonNanGuards, cmp) : cmp;
    }
    return left;
  }

  private recordLiteralDomain(varSide: Expr, litSide: Expr) {
    if (varSide.op === "var" && litSide.op === "str") {
      let set = this.ctx.observedStringValues.get(varSide.name);
      if (!set) {
        set = new Set([""]);
        this.ctx.observedStringValues.set(varSide.name, set);
      }
      set.add(litSide.value);
    }
  }

  private parseAdd(): Expr {
    let left = this.parsePrimary();
    while (
      this.peek().kind === "OP" &&
      ["+", "-", "*", "div", "mod"].includes(this.peek().value)
    ) {
      const op = this.next().value;
      const right = this.parsePrimary();
      if (left.op === "var") this.ctx.numericVars.add(left.name);
      if (right.op === "var") this.ctx.numericVars.add(right.name);
      if (op === "+") left = E.add(left, right);
      else if (op === "-") left = E.sub(left, right);
      else if (left.op === "int" && right.op === "int") {
        if (op === "*") left = E.int(left.value * right.value);
        else if (op === "div" && right.value !== 0) left = E.int(Math.trunc(left.value / right.value));
        else if (op === "mod" && right.value !== 0) left = E.int(left.value % right.value);
      }
    }
    return left;
  }

  private parsePrimary(): Expr {
    const tok = this.peek();

    if (tok.kind === "LPAREN") {
      this.next();
      const inner = this.parseExpr();
      if (this.peek().kind === "RPAREN") this.next();
      return inner;
    }

    if (tok.kind === "STRING") {
      this.next();
      return E.str(tok.value);
    }

    if (tok.kind === "NUMBER") {
      this.next();
      return E.int(Math.round(Number(tok.value)));
    }

    if (tok.kind === "PATH") {
      this.next();
      const varName = this.resolvePath(tok.value);
      return E.var(varName);
    }

    if (tok.kind === "IDENT") {
      const name = this.next().value;
      if (this.peek().kind === "LPAREN") {
        this.next(); // consume '('
        const args: Expr[] = [];
        if (this.peek().kind !== "RPAREN") {
          args.push(this.parseExpr());
          while (this.peek().kind === "COMMA") {
            this.next();
            args.push(this.parseExpr());
          }
        }
        if (this.peek().kind === "RPAREN") this.next();
        return this.compileFunction(name, args);
      }
      if (name === ".") {
        return E.var(this.resolvePath(this.ctx.currentNodeset));
      }
      return E.var(name);
    }

    // Fallback for unexpected tokens
    if (tok.kind !== "EOF") this.next();
    return E.bool(true);
  }

  private resolvePath(nodeset: string): string {
    const existing = this.ctx.varIdByNodeset.get(nodeset);
    if (existing) {
      this.ctx.multi?.touch(existing);
      return existing;
    }
    const parts = nodeset.split("/").filter(Boolean);
    const shortName = parts[parts.length - 1] ?? nodeset;
    this.ctx.varIdByNodeset.set(nodeset, shortName);
    return shortName;
  }

  private compileFunction(name: string, args: Expr[]): Expr {
    const fn = name.toLowerCase();
    if (fn === "true") return E.bool(true);
    if (fn === "false") return E.bool(false);
    if (fn === "not" && args.length >= 1) {
      return E.not(args[0]);
    }
    if (fn === "selected" && args.length >= 2) {
      // select_multiple: one Boolean per option (a select_one value is a single token, so `=` is exact).
      if (args[0].op === "var" && args[1].op === "str" && this.ctx.multi?.isMulti(args[0].name)) {
        return this.ctx.multi.option(args[0].name, args[1].value);
      }
      this.recordLiteralDomain(args[0], args[1]);
      return E.eq(args[0], args[1]);
    }
    if (fn === "string-length" && args.length >= 1) {
      // string-length(x) > 0 modeled as 1 when x != '' else 0
      return E.ite(E.neq(args[0], E.str("")), E.int(1), E.int(0));
    }
    if (fn === "int" || fn === "number" || fn === "round") {
      return args[0] ?? E.int(0);
    }
    if (fn === "if" && args.length >= 3) {
      return E.ite(args[0], args[1], args[2]);
    }
    if (fn === "count-selected" && args.length >= 1) {
      if (args[0].op === "var" && this.ctx.multi?.isMulti(args[0].name)) return this.ctx.multi.count(args[0].name);
      return E.ite(E.neq(args[0], E.str("")), E.int(1), E.int(0));
    }

    // Honest reporting for unmodeled custom XPath functions (regex, pulldata, date math, etc.)
    this.ctx.unmodeled.push({
      id: `${this.ctx.currentNodeset}:${name}`,
      reason: `Unmodeled XPath function "${name}()" in ${this.ctx.currentNodeset}`,
      sourceRef: this.ctx.currentNodeset,
    });
    return E.bool(true);
  }
}

/** Splits top-level `and` AST nodes into atomic conjuncts for crisp deletion-minimal MUS cores. */
function splitConjuncts(expr: Expr): Expr[] {
  if (expr.op === "and") {
    return expr.args.flatMap(splitConjuncts);
  }
  return [expr];
}

function formatExprHuman(expr: Expr): string {
  switch (expr.op) {
    case "bool":
      return String(expr.value);
    case "int":
      return String(expr.value);
    case "str":
      return `'${expr.value}'`;
    case "var":
      return expr.name;
    case "not":
      if (expr.arg.op === "eq") {
        return `${formatExprHuman(expr.arg.left)} != ${formatExprHuman(expr.arg.right)}`;
      }
      return `NOT (${formatExprHuman(expr.arg)})`;
    case "eq":
      return `${formatExprHuman(expr.left)} = ${formatExprHuman(expr.right)}`;
    case "neq":
      return `${formatExprHuman(expr.left)} != ${formatExprHuman(expr.right)}`;
    case "lt":
      return `${formatExprHuman(expr.left)} < ${formatExprHuman(expr.right)}`;
    case "lte":
      return `${formatExprHuman(expr.left)} <= ${formatExprHuman(expr.right)}`;
    case "gt":
      return `${formatExprHuman(expr.left)} > ${formatExprHuman(expr.right)}`;
    case "gte":
      return `${formatExprHuman(expr.left)} >= ${formatExprHuman(expr.right)}`;
    case "and":
      return expr.args.map(formatExprHuman).join(" AND ");
    case "or":
      return `(${expr.args.map(formatExprHuman).join(" OR ")})`;
    default:
      return expr.op;
  }
}

/**
 * Compiles an ODK XForm XML document (e.g., WHO 2022 Verbal Autopsy v1.1 or v2.0)
 * into `@branchwitness/core`'s domain-agnostic DAG `StateWorkflowIR`.
 */
export function compileXFormXmlToIR(xml: string, formId = "xform"): {
  ir: StateWorkflowIR;
  summary: ParsedXFormSummary;
} {
  const summary = parseXFormXml(xml, formId);
  const varIdByNodeset = xformVarIds(summary);

  const observedStringValues = new Map<string, Set<string>>();
  const numericVars = new Set<string>();
  const unmodeled: UnmodeledFeature[] = [];
  const multiInfo = new Map<string, XFormSelectInfo & { nodeset: string }>();

  for (const b of summary.binds) {
    const id = varIdByNodeset.get(b.nodeset)!;
    const sel = summary.selects[b.nodeset];
    if (sel?.kind === "select" && b.type !== "group" && !b.calculate) {
      // select_multiple: modeled with per-option Booleans; its enum only holds compared literals.
      multiInfo.set(id, { ...sel, nodeset: b.nodeset });
      continue;
    }
    if (b.type === "int" || b.type === "decimal") {
      numericVars.add(id);
    }
    const choices = summary.choicesByNodeset[b.nodeset];
    if (choices && choices.length > 0) {
      observedStringValues.set(id, new Set(["", ...choices]));
    }
  }
  const multi = new MultiSelectModel(multiInfo);

  // First pass: parse every `relevant` expression to discover referenced variables & string literals
  const parsedRelByNodeset = new Map<string, Expr>();
  for (const b of summary.binds) {
    if (!b.relevant) continue;
    const tokens = tokenizeXPath(b.relevant);
    const parser = new XPathParser(tokens, {
      varIdByNodeset,
      observedStringValues,
      numericVars,
      unmodeled,
      currentNodeset: b.nodeset,
      multi,
    });
    parsedRelByNodeset.set(b.nodeset, parser.parseExpr());
  }

  const isNumericInput = (id: string) => !multi.isMulti(id) && numericVars.has(id) && !observedStringValues.has(id);
  const inputEnumDomain = (id: string): string[] => {
    if (multi.isMulti(id)) return multi.domain(id, observedStringValues.get(id) ?? []);
    const domainSet = new Set(observedStringValues.get(id) ?? ["", "yes", "no"]);
    // Guarantee standard choices + "" (unanswered) are present
    domainSet.add("");
    if (domainSet.size === 1) {
      domainSet.add("yes");
      domainSet.add("no");
    }
    // Guarantee an "other" value exists for != 'yes' witnesses
    if (!domainSet.has("no") && !domainSet.has("other")) {
      domainSet.add("other");
    }
    return ["", ...[...domainSet].filter((v) => v !== "").sort()];
  };
  const declareInput = (id: string): IRVar =>
    isNumericInput(id)
      ? { name: id, type: "int", min: -1, max: 120, initial: -1, role: "input" }
      : { name: id, type: "enum", domain: inputEnumDomain(id), initial: "", role: "input" };

  // Calculated nodes become derived variables tied to their `calculate` expression,
  // so Z3 cannot "answer" a calculation directly.
  const calc = compileCalculatedBinds(
    summary.binds
      .filter((b) => b.calculate && b.type !== "group")
      .map((b) => {
        const id = varIdByNodeset.get(b.nodeset)!;
        return { id, nodeset: b.nodeset, calculate: b.calculate!, relVar: `rel__${id}` };
      }),
    {
      parseCondition: (text, nodeset) =>
        new XPathParser(tokenizeXPath(text), {
          varIdByNodeset,
          observedStringValues,
          numericVars,
          unmodeled,
          currentNodeset: nodeset,
          multi,
        }).parseExpr(),
      resolvePath: (nodeset) => {
        const existing = varIdByNodeset.get(nodeset);
        if (existing) {
          multi.touch(existing);
          return existing;
        }
        const shortName = nodeset.split("/").filter(Boolean).pop() ?? nodeset;
        varIdByNodeset.set(nodeset, shortName);
        return shortName;
      },
      numericVars,
      stringValues: observedStringValues,
      inputEnumDomain,
      isNumericInput,
    }
  );

  // Build ancestor-path map so child questions inherit ancestor group relevance!
  const bindNodesetSet = new Set(summary.binds.map((b) => b.nodeset));
  const getParentBindNodesets = (nodeset: string): string[] => {
    const parts = nodeset.split("/").filter(Boolean);
    const parents: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      const prefix = "/" + parts.slice(0, i).join("/");
      if (bindNodesetSet.has(prefix) && parsedRelByNodeset.has(prefix)) {
        parents.push(prefix);
      }
    }
    return parents;
  };

  const vars: IRVar[] = [];
  const clauses: IRClause[] = [];
  const outcomes: IROutcome[] = [];
  const declaredVars = new Set<string>();

  const ensureVar = (v: IRVar) => {
    if (declaredVars.has(v.name)) return;
    declaredVars.add(v.name);
    vars.push(v);
  };

  for (const b of summary.binds) {
    const id = varIdByNodeset.get(b.nodeset)!;
    const relVarName = `rel__${id}`;

    // Declare relevance Boolean outcome variable for every bind
    ensureVar({
      name: relVarName,
      type: "bool",
      role: "outcome",
    });

    // Declare input/value variable (or derived variable for calculated nodes) for non-group leaf binds
    if (b.type !== "group") {
      ensureVar(calc.derivedVars.get(id) ?? declareInput(id));
    }

    // Collect relevance conjuncts (parent group relevance + own relevance)
    const ownRel = parsedRelByNodeset.get(b.nodeset);
    const parentNodesets = getParentBindNodesets(b.nodeset);
    const parentRelVars = parentNodesets.map((pns) => `rel__${varIdByNodeset.get(pns)!}`);

    const ownConjuncts = ownRel ? splitConjuncts(ownRel) : [];
    const allConjuncts: Expr[] = [
      ...parentRelVars.map((pv) => E.eq(E.var(pv), E.bool(true))),
      ...ownConjuncts,
    ];

    if (allConjuncts.length === 0) {
      clauses.push({
        id: `rel_always_${id}`,
        label: `${id} is always relevant`,
        sourceRef: b.nodeset,
        kind: "guard",
        targetVar: relVarName,
        expr: E.eq(E.var(relVarName), E.bool(true)),
        trackForMus: false,
      });
    } else {
      // Split forward implications (rel__id => conjunct_k) into atomic MUS-trackable clauses!
      parentRelVars.forEach((pv, idx) => {
        clauses.push({
          id: `parent_rel_${id}_${idx}`,
          label: `${id} requires parent group ${pv.replace(/^rel__/, "")} to be visible`,
          sourceRef: b.nodeset,
          kind: "guard",
          targetVar: relVarName,
          expr: E.implies(E.eq(E.var(relVarName), E.bool(true)), E.eq(E.var(pv), E.bool(true))),
          trackForMus: true,
        });
      });

      ownConjuncts.forEach((conj, idx) => {
        clauses.push({
          id: `rel_${id}_c${idx + 1}`,
          label: `${id} requires ${formatExprHuman(conj)}`,
          sourceRef: b.nodeset,
          kind: "guard",
          targetVar: relVarName,
          expr: E.implies(E.eq(E.var(relVarName), E.bool(true)), conj),
          trackForMus: true,
        });
      });

      // Reverse biconditional direction: (allConjuncts) => rel__id
      // Untracked for MUS (cannot contribute to UNSAT of rel__id=true, needed for XOR diff!)
      clauses.push({
        id: `rel_iff_rev_${id}`,
        label: `${id} becomes visible when all guards hold`,
        sourceRef: b.nodeset,
        kind: "binding",
        targetVar: relVarName,
        expr: E.implies(
          allConjuncts.length === 1 ? allConjuncts[0] : E.and(...allConjuncts),
          E.eq(E.var(relVarName), E.bool(true))
        ),
        trackForMus: false,
      });
    }

    // Forward-fill ODK XForms axiom: a non-calculated question can only hold an answer if it was relevant!
    // Attached to `targetVar: id` so slicing pulls in `rel__id` automatically whenever `id` is referenced!
    if (b.type !== "group" && !b.calculate && (ownRel || parentRelVars.length > 0)) {
      const answeredExpr =
        isNumericInput(id)
          ? E.neq(E.var(id), E.int(-1))
          : E.neq(E.var(id), E.str(""));
      clauses.push({
        id: `forward_fill_${id}`,
        label: `${id} can only be answered in forward mode when ${id} is visible`,
        sourceRef: b.nodeset,
        kind: "invariant",
        targetVar: id,
        expr: E.implies(answeredExpr, E.eq(E.var(relVarName), E.bool(true))),
        trackForMus: false,
      });
    }

    outcomes.push({
      id,
      varName: relVarName,
      label: b.label ?? id,
      reachExpr: E.eq(E.var(relVarName), E.bool(true)),
      sourceRef: b.nodeset,
    });
  }

  // Declare any referenced variables that had no explicit <bind> (e.g. respondent_backgr/Id10013 if missing)
  for (const id of varIdByNodeset.values()) {
    if (!declaredVars.has(id)) ensureVar(calc.derivedVars.get(id) ?? declareInput(id));
  }
  for (const v of calc.auxVars) ensureVar(v);
  clauses.push(...calc.clauses);
  const multiModel = multi.build(inputEnumDomain);
  for (const v of multiModel.vars) ensureVar(v);
  clauses.push(...multiModel.clauses);

  return {
    ir: {
      id: formId,
      mode: "dag",
      vars,
      clauses,
      outcomes,
      unmodeled: [], // Relevance-cone unmodeled functions can be tracked selectively when inside active cones
    },
    summary,
  };
}
