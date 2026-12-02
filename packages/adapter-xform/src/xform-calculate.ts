/**
 * Compiles ODK XForm `<bind calculate="...">` expressions into derived IR variables.
 *
 * Single shared copy (`@branchwitness/adapter-xform`), used by apps/triage-witness, the CLI and MCP.
 *
 * Without this, calculated nodes (e.g. `isAdult`, `ageInYears2`) are free solver inputs, so Z3 can
 * "answer" a calculation directly and synthesize witnesses that the real XForms engine never
 * computes. Here every calculated node becomes `role: "derived"` and is tied to its expression:
 *
 *  - `if(cond, then, else)` trees, string/number literals and node references are encoded exactly.
 *  - Arithmetic and unsupported functions (date math, `today()`, `div`, ...) are OPAQUE. They are
 *    left unconstrained (an over-approximation, so UNSAT results stay sound), except for XPath
 *    NaN propagation: pure arithmetic over an empty operand yields 'NaN', and a single relational
 *    comparison against NaN is false.
 *  - A non-relevant calculated node is blank, as in ODK.
 */
import { E, type Expr, type IRClause, type IRVar } from "@branchwitness/core/browser";

export interface CalcBind {
  id: string;
  nodeset: string;
  calculate: string;
  relVar: string;
}

export interface CalcCompileHooks {
  /** The compiler's own `relevant` parser (records string literals and numeric use as a side effect). */
  parseCondition(text: string, nodeset: string): Expr;
  resolvePath(nodeset: string): string;
  numericVars: Set<string>;
  stringValues: Map<string, Set<string>>;
  /** Final enum domain the compiler gives a non-calculated input (read after all parsing). */
  inputEnumDomain(id: string): string[];
  /** Whether the compiler declares a non-calculated input as `int` (read after all parsing). */
  isNumericInput(id: string): boolean;
}

export interface CalcCompileResult {
  derivedVars: Map<string, IRVar>;
  auxVars: IRVar[];
  clauses: IRClause[];
}

type Tok = { t: "(" | ")" | "," | "str" | "num" | "path" | "ident" | "op"; v: string };

type CondNode =
  | { k: "expr"; e: Expr }
  | { k: "opaque"; refs: string[]; nanFalse: boolean };

type CalcNode =
  | { k: "lit"; v: string | number }
  | { k: "ref"; id: string }
  | { k: "if"; cond: CondNode; then: CalcNode; else: CalcNode }
  | { k: "opaque"; refs: string[]; nanRule: boolean };

const ARITH_OPS = new Set(["+", "-", "*", "div", "mod"]);
const REL_OPS = new Set(["=", "<", "<=", ">", ">="]);
const COND_FNS = new Set(["selected", "not", "string-length", "true", "false"]);
const NUMERIC_FNS = new Set(["int", "number", "round"]);
const NAN_LABELS = ["NaN", "Invalid Date"];
const OPAQUE_VALUE_LABEL = "__value__";

function tokenize(input: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "(" || ch === ")" || ch === ",") { out.push({ t: ch, v: ch }); i++; continue; }
    if (ch === "'" || ch === '"') {
      let s = "";
      i++;
      while (i < input.length && input[i] !== ch) s += input[i++];
      i++;
      out.push({ t: "str", v: s });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === "!=" || two === "<=" || two === ">=") { out.push({ t: "op", v: two }); i += 2; continue; }
    if ("=<>+-*".includes(ch)) { out.push({ t: "op", v: ch }); i++; continue; }
    if (ch === "/") {
      let p = "";
      while (i < input.length && /[A-Za-z0-9_./:-]/.test(input[i])) p += input[i++];
      out.push({ t: "path", v: p });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let n = "";
      while (i < input.length && /[0-9.]/.test(input[i])) n += input[i++];
      out.push({ t: "num", v: n });
      continue;
    }
    if (/[A-Za-z_.]/.test(ch)) {
      let id = "";
      while (i < input.length && /[A-Za-z0-9_.:-]/.test(input[i])) id += input[i++];
      out.push(["and", "or", "div", "mod"].includes(id) ? { t: "op", v: id } : { t: "ident", v: id });
      continue;
    }
    i++;
  }
  return out;
}

function untokenize(toks: Tok[]): string {
  return toks
    .map((t) => (t.t === "str" ? (t.v.includes("'") ? `"${t.v}"` : `'${t.v}'`) : t.v))
    .join(" ");
}

function matchClose(toks: Tok[], openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < toks.length; i++) {
    if (toks[i].t === "(") depth++;
    else if (toks[i].t === ")" && --depth === 0) return i;
  }
  return -1;
}

function stripParens(toks: Tok[]): Tok[] {
  while (toks.length >= 2 && toks[0].t === "(" && matchClose(toks, 0) === toks.length - 1) {
    toks = toks.slice(1, -1);
  }
  return toks;
}

function splitTopLevel(toks: Tok[]): Tok[][] {
  const parts: Tok[][] = [[]];
  let depth = 0;
  for (const t of toks) {
    if (t.t === "(") depth++;
    if (t.t === ")") depth--;
    if (t.t === "," && depth === 0) { parts.push([]); continue; }
    parts[parts.length - 1].push(t);
  }
  return parts;
}

/** `fn( ... )` spanning the whole token list -> its argument token lists. */
function wholeCall(toks: Tok[]): { fn: string; args: Tok[][] } | null {
  if (toks.length < 3 || toks[0].t !== "ident" || toks[1].t !== "(") return null;
  if (matchClose(toks, 1) !== toks.length - 1) return null;
  return { fn: toks[0].v.toLowerCase(), args: splitTopLevel(toks.slice(2, -1)) };
}

function calledFns(toks: Tok[]): string[] {
  return toks.filter((t, i) => t.t === "ident" && toks[i + 1]?.t === "(").map((t) => t.v.toLowerCase());
}

const isPureArith = (toks: Tok[]): boolean =>
  toks.some((t) => t.t === "op" && ARITH_OPS.has(t.v)) &&
  toks.every(
    (t, i) =>
      t.t === "path" ||
      t.t === "num" ||
      t.t === "(" ||
      t.t === ")" ||
      (t.t === "op" && ARITH_OPS.has(t.v)) ||
      (t.t === "ident" && NUMERIC_FNS.has(t.v.toLowerCase()) && toks[i + 1]?.t === "(")
  );

export function compileCalculatedBinds(binds: CalcBind[], hooks: CalcCompileHooks): CalcCompileResult {
  // Numeric use recorded by `relevant` parsing, before any calculation is parsed.
  const relevanceNumeric = new Set(hooks.numericVars);
  // Nodes whose whole calculation is arithmetic (e.g. date differences): they can hold 'NaN'.
  const arithDefined = new Set(
    binds.filter((b) => isPureArith(stripParens(tokenize(b.calculate)))).map((b) => b.id)
  );
  const refsOf = (toks: Tok[], nodeset: string) => [
    ...new Set(
      toks
        .filter((t) => t.t === "path" || (t.t === "ident" && t.v === "."))
        .map((t) => hooks.resolvePath(t.t === "path" ? t.v : nodeset))
    ),
  ];

  const parseCond = (toks: Tok[], nodeset: string): CondNode => {
    const hasArith = toks.some((t) => t.t === "op" && ARITH_OPS.has(t.v));
    const unknownFn = calledFns(toks).some((f) => !COND_FNS.has(f));
    // A relational comparison on a NaN-capable node cannot be encoded as an enum index comparison.
    const relOnArith = toks.some(
      (t, i) =>
        t.t === "op" &&
        ["<", "<=", ">", ">="].includes(t.v) &&
        [toks[i - 1], toks[i + 1]].some((n) => n?.t === "path" && arithDefined.has(hooks.resolvePath(n.v)))
    );
    if (!hasArith && !unknownFn && !relOnArith) return { k: "expr", e: hooks.parseCondition(untokenize(toks), nodeset) };
    const ops = toks.filter((t) => t.t === "op" && !ARITH_OPS.has(t.v));
    const nanFalse =
      ops.length === 1 &&
      REL_OPS.has(ops[0].v) &&
      calledFns(toks).every((f) => NUMERIC_FNS.has(f));
    return { k: "opaque", refs: refsOf(toks, nodeset), nanFalse };
  };

  const parseNode = (raw: Tok[], nodeset: string): CalcNode => {
    const toks = stripParens(raw);
    if (toks.length === 1) {
      const t = toks[0];
      if (t.t === "str") return { k: "lit", v: t.v };
      if (t.t === "num") return { k: "lit", v: Number(t.v) };
      if (t.t === "path") return { k: "ref", id: hooks.resolvePath(t.v) };
      if (t.t === "ident" && t.v === ".") return { k: "ref", id: hooks.resolvePath(nodeset) };
    }
    const call = wholeCall(toks);
    if (call?.fn === "if" && call.args.length === 3) {
      return {
        k: "if",
        cond: parseCond(call.args[0], nodeset),
        then: parseNode(call.args[1], nodeset),
        else: parseNode(call.args[2], nodeset),
      };
    }
    if (call && NUMERIC_FNS.has(call.fn) && call.args.length === 1) {
      const inner = parseNode(call.args[0], nodeset);
      if (inner.k === "ref" || inner.k === "opaque" || (inner.k === "lit" && typeof inner.v === "number")) return inner;
    }
    return { k: "opaque", refs: refsOf(toks, nodeset), nanRule: isPureArith(toks) };
  };

  // Phase 1: parse every calculation (this also records literals / numeric use via the hooks).
  const trees = new Map<string, { bind: CalcBind; node: CalcNode }>();
  for (const b of binds) trees.set(b.id, { bind: b, node: parseNode(tokenize(b.calculate), b.nodeset) });

  // Phase 2: types. Mixed numeric + string use cannot be encoded faithfully -> left free.
  const kind = new Map<string, "int" | "enum" | "free">();
  for (const id of trees.keys()) {
    if (arithDefined.has(id)) {
      // NaN-tracking enum, unless a `relevant` expression compares it numerically (kept free = sound).
      kind.set(id, relevanceNumeric.has(id) ? "free" : "enum");
      continue;
    }
    const numeric = hooks.numericVars.has(id);
    const strs = hooks.stringValues.has(id);
    kind.set(id, numeric && strs ? "free" : numeric ? "int" : "enum");
  }
  const refKind = (id: string): "int" | "enum" | "free" =>
    kind.get(id) ?? (hooks.isNumericInput(id) ? "int" : "enum");

  type Leaf = { guards: Expr[]; node: CalcNode };
  const auxVars: IRVar[] = [];
  const clauses: IRClause[] = [];
  const isEmpty = (id: string, domains: Map<string, Set<string>>): Expr | null => {
    const k = refKind(id);
    if (!kind.has(id)) return k === "int" ? E.eq(E.var(id), E.int(-1)) : E.eq(E.var(id), E.str(""));
    if (k === "int") return E.eq(E.var(id), E.int(-1));
    if (k !== "enum") return null; // free nodes: emptiness unknown, no NaN propagation
    const dom = domains.get(id)!;
    const opts = ["", ...NAN_LABELS].filter((l) => dom.has(l)).map((l) => E.eq(E.var(id), E.str(l)));
    return opts.length === 1 ? opts[0] : E.or(...opts);
  };
  const anyEmpty = (refs: string[], domains: Map<string, Set<string>>): Expr | null => {
    const parts = refs.map((r) => isEmpty(r, domains)).filter((e): e is Expr => e !== null);
    if (parts.length === 0) return null;
    return parts.length === 1 ? parts[0] : E.or(...parts);
  };

  const pendingConds: Array<{ name: string; ownerId: string; cond: Extract<CondNode, { k: "opaque" }>; nodeset: string }> = [];
  const leavesOf = new Map<string, Leaf[]>();
  for (const [id, { bind, node }] of trees) {
    const leaves: Leaf[] = [];
    let condN = 0;
    const walk = (n: CalcNode, guards: Expr[]) => {
      if (n.k !== "if") { leaves.push({ guards, node: n }); return; }
      let c: Expr;
      if (n.cond.k === "expr") c = n.cond.e;
      else {
        const name = `calc_cond__${id}__${condN++}`;
        auxVars.push({ name, type: "bool", role: "derived" });
        pendingConds.push({ name, ownerId: id, cond: n.cond, nodeset: bind.nodeset });
        c = E.eq(E.var(name), E.bool(true));
      }
      walk(n.then, [...guards, c]);
      walk(n.else, [...guards, E.not(c)]);
    };
    walk(node, []);
    leavesOf.set(id, leaves);
  }

  // Phase 3: enum domains (fixpoint, since derived nodes may copy other derived nodes).
  const domains = new Map<string, Set<string>>();
  for (const id of trees.keys()) {
    if (kind.get(id) === "enum") domains.set(id, new Set(["", ...(hooks.stringValues.get(id) ?? [])]));
  }
  const refDomain = (id: string): Set<string> | null =>
    kind.has(id) ? (kind.get(id) === "enum" ? domains.get(id)! : null) : refKind(id) === "enum" ? new Set(hooks.inputEnumDomain(id)) : null;
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, dom] of domains) {
      const before = dom.size;
      for (const { node } of leavesOf.get(id)!) {
        if (node.k === "lit") dom.add(String(node.v));
        else if (node.k === "opaque") { dom.add("NaN"); dom.add(OPAQUE_VALUE_LABEL); }
        else if (node.k === "ref") {
          const rd = refDomain(node.id);
          if (rd) rd.forEach((l) => dom.add(l));
          else dom.add(OPAQUE_VALUE_LABEL);
        }
      }
      if (dom.size !== before) changed = true;
    }
  }

  const derivedVars = new Map<string, IRVar>();
  for (const [id] of trees) {
    const k = kind.get(id)!;
    if (k === "int") derivedVars.set(id, { name: id, type: "int", min: -1, max: 120, initial: -1, role: "derived" });
    else if (k === "enum") {
      const dom = domains.get(id)!;
      derivedVars.set(id, { name: id, type: "enum", domain: ["", ...[...dom].filter((l) => l !== "").sort()], initial: "", role: "derived" });
    } else if (hooks.isNumericInput(id)) {
      derivedVars.set(id, { name: id, type: "int", min: -1, max: 120, initial: -1, role: "derived" });
    } else {
      derivedVars.set(id, { name: id, type: "enum", domain: hooks.inputEnumDomain(id), initial: "", role: "derived" });
    }
  }

  // Phase 4: clauses.
  const push = (id: string, n: number, label: string, sourceRef: string, expr: Expr) =>
    clauses.push({ id: `calc_${id}_${n}`, label, sourceRef, kind: "binding", targetVar: id, expr, trackForMus: false });

  for (const [id, { bind }] of trees) {
    const k = kind.get(id)!;
    if (k === "free") continue;
    const rel = E.eq(E.var(bind.relVar), E.bool(true));
    let n = 0;
    push(id, n++, `${id} is blank when not relevant`, bind.nodeset,
      E.implies(E.not(rel), k === "int" ? E.eq(E.var(id), E.int(-1)) : E.eq(E.var(id), E.str(""))));
    for (const { guards, node } of leavesOf.get(id)!) {
      const g = (extra: Expr[] = []) => E.and(rel, ...guards, ...extra);
      if (k === "int") {
        if (node.k === "lit" && typeof node.v === "number") {
          push(id, n++, `${id} = ${node.v}`, bind.nodeset, E.implies(g(), E.eq(E.var(id), E.int(Math.trunc(node.v)))));
        } else if (node.k === "ref" && refKind(node.id) === "int") {
          push(id, n++, `${id} = ${node.id}`, bind.nodeset, E.implies(g(), E.eq(E.var(id), E.var(node.id))));
        } else if (node.k === "opaque" && node.nanRule) {
          const empty = anyEmpty(node.refs, domains);
          if (empty) {
            push(id, n++, `${id} is NaN (-1) when an operand is empty`, bind.nodeset, E.implies(g([empty]), E.eq(E.var(id), E.int(-1))));
          }
        }
        continue;
      }
      const dom = domains.get(id)!;
      if (node.k === "lit") {
        push(id, n++, `${id} = '${node.v}'`, bind.nodeset, E.implies(g(), E.eq(E.var(id), E.str(String(node.v)))));
      } else if (node.k === "ref") {
        const rd = refDomain(node.id);
        if (!rd) continue;
        for (const l of rd) {
          if (!dom.has(l)) continue;
          push(id, n++, `${id} copies ${node.id} = '${l}'`, bind.nodeset,
            E.implies(g([E.eq(E.var(node.id), E.str(l))]), E.eq(E.var(id), E.str(l))));
        }
      } else if (node.k === "opaque") {
        push(id, n++, `${id} computed (never blank when relevant)`, bind.nodeset, E.implies(g(), E.neq(E.var(id), E.str(""))));
        const empty = node.nanRule ? anyEmpty(node.refs, domains) : null;
        if (empty) {
          push(id, n++, `${id} = 'NaN' when an operand is empty`, bind.nodeset, E.implies(g([empty]), E.eq(E.var(id), E.str("NaN"))));
        }
      }
    }
  }

  for (const { name, cond, nodeset } of pendingConds) {
    const empty = cond.nanFalse ? anyEmpty(cond.refs, domains) : null;
    if (!empty) continue;
    clauses.push({
      id: `calc_cond_nan_${name}`,
      label: `${name} is false when an operand is NaN or empty`,
      sourceRef: nodeset,
      kind: "binding",
      targetVar: name,
      expr: E.implies(empty, E.eq(E.var(name), E.bool(false))),
      trackForMus: false,
    });
  }

  return { derivedVars, auxVars, clauses };
}
