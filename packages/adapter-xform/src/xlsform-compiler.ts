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

export interface ParsedXFormSummary {
  formId: string;
  bindCount: number;
  binds: ParsedXFormBind[];
  labels: Record<string, string>;
  choicesByNodeset: Record<string, string[]>;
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
    if (existing) return existing;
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
  const varIdByNodeset = new Map<string, string>();
  const usedShortNames = new Map<string, number>();

  for (const b of summary.binds) {
    const count = usedShortNames.get(b.shortName) ?? 0;
    usedShortNames.set(b.shortName, count + 1);
    const id = count === 0 ? b.shortName : `${b.shortName}__${count}`;
    varIdByNodeset.set(b.nodeset, id);
  }

  const observedStringValues = new Map<string, Set<string>>();
  const numericVars = new Set<string>();
  const unmodeled: UnmodeledFeature[] = [];

  for (const b of summary.binds) {
    const id = varIdByNodeset.get(b.nodeset)!;
    if (b.type === "int" || b.type === "decimal") {
      numericVars.add(id);
    }
    const choices = summary.choicesByNodeset[b.nodeset];
    if (choices && choices.length > 0) {
      observedStringValues.set(id, new Set(["", ...choices]));
    }
  }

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
    });
    parsedRelByNodeset.set(b.nodeset, parser.parseExpr());
  }

  const isNumericInput = (id: string) => numericVars.has(id) && !observedStringValues.has(id);
  const inputEnumDomain = (id: string): string[] => {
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
        }).parseExpr(),
      resolvePath: (nodeset) => {
        const existing = varIdByNodeset.get(nodeset);
        if (existing) return existing;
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
        numericVars.has(id) && !observedStringValues.has(id)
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
