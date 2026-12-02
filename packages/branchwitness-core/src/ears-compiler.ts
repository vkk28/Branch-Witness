/**
 * Domain-Agnostic EARS & 2026 Kiro `bugfix.md` Spec Compiler.
 *
 * Parses Kiro's 3-part `bugfix.md` schema:
 *   - Current Behavior  -> Defect check (Check 1)
 *   - Expected Behavior -> Qualifying reachability check (Check 2)
 *   - Unchanged Behavior -> Anti-cheat / regression preservation (Check 3)
 * and EARS statements (`WHEN ... THE ... SHALL ...`) into structured gate obligations.
 */

export interface CompiledSpecClause {
  id: string;
  section: "current_behavior" | "expected_behavior" | "unchanged_behavior" | "ears_requirement";
  rawText: string;
  trigger?: string;
  system?: string;
  obligation: string;
  gateCheck: 1 | 2 | 3;
  expectedZ3Result: "UNSAT" | "SAT";
  referencedIdentifiers: string[];
}

export interface CompiledSpecResult {
  specKind: "bugfix_md" | "ears_requirements";
  clauses: CompiledSpecClause[];
  protectedIdentifiers: string[];
  targetIdentifiers: string[];
  summary: string;
}

const IDENTIFIER_REGEX = /`([A-Za-z0-9_.\-/ ]+)`/g;

function extractIdentifiers(text: string): string[] {
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  IDENTIFIER_REGEX.lastIndex = 0;
  while ((m = IDENTIFIER_REGEX.exec(text)) !== null) {
    const clean = m[1].trim();
    if (clean.length > 0 && clean.length <= 64) {
      found.add(clean);
    }
  }
  return [...found];
}

export function compileEarsOrBugfixSpec(markdown: string): CompiledSpecResult {
  const lines = markdown.split(/\r?\n/);
  let currentSection: CompiledSpecClause["section"] = "ears_requirement";
  let isBugfix = false;
  const clauses: CompiledSpecClause[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Detect 2026 Kiro bugfix.md headings or labeled bullets
    const lower = line.toLowerCase();
    if (/^#{1,4}\s*.*current behavior/i.test(line) || /^[-*]\s*\**current behavior\**/i.test(line)) {
      currentSection = "current_behavior";
      isBugfix = true;
    } else if (/^#{1,4}\s*.*expected behavior/i.test(line) || /^[-*]\s*\**expected behavior\**/i.test(line)) {
      currentSection = "expected_behavior";
      isBugfix = true;
    } else if (/^#{1,4}\s*.*unchanged behavior/i.test(line) || /^[-*]\s*\**unchanged behavior\**/i.test(line)) {
      currentSection = "unchanged_behavior";
      isBugfix = true;
    }

    // Parse EARS clauses (WHEN/WHILE/IF ... THEN THE ... SHALL ...) without splitting inside parentheses
    const earsMatch = line.match(
      /(?:WHEN|WHILE|IF|WHERE)\s+(.+?)(?:,\s*THEN\s+(?:THE\s+)?|,\s*THE\s+)(.+?)\s+SHALL\s+(.+)/i
    );
    const simpleShall = !earsMatch && /\bSHALL\b/i.test(line);

    if (earsMatch || simpleShall) {
      const ids = extractIdentifiers(line);
      let gateCheck: 1 | 2 | 3 = 2;
      let expectedZ3Result: "UNSAT" | "SAT" = "SAT";

      if (currentSection === "unchanged_behavior") {
        gateCheck = 3;
        expectedZ3Result = "UNSAT";
      } else if (currentSection === "current_behavior") {
        gateCheck = 1;
        expectedZ3Result = "UNSAT";
      } else if (currentSection === "expected_behavior") {
        gateCheck = /ZERO\s+REACHABLE\s+SOFT-LOCK|NO\s+DEADLOCK|ZERO\s+SOFT-LOCK/i.test(line) ? 1 : 2;
        expectedZ3Result = gateCheck === 1 ? "UNSAT" : "SAT";
      } else if (/CONTINUE TO|UNCHANGED|PRESERV|MANDATORY|REQUIRE/i.test(line)) {
        gateCheck = 3;
        expectedZ3Result = "UNSAT";
      } else if (/ZERO\s+REACHABLE\s+SOFT-LOCK|NO\s+DEADLOCK|UNREACHABLE|ELIMINAT/i.test(line)) {
        gateCheck = 1;
        expectedZ3Result = "UNSAT";
      } else {
        gateCheck = 2;
        expectedZ3Result = "SAT";
      }

      clauses.push({
        id: `spec_clause_${clauses.length + 1}`,
        section: currentSection,
        rawText: line.replace(/^[-*]\s*/, ""),
        trigger: earsMatch?.[1]?.trim(),
        system: earsMatch?.[2]?.trim(),
        obligation: earsMatch?.[3]?.trim() ?? line,
        gateCheck,
        expectedZ3Result,
        referencedIdentifiers: ids,
      });
    }
  }

  const protectedIdentifiers = Array.from(
    new Set(clauses.filter((c) => c.gateCheck === 3).flatMap((c) => c.referencedIdentifiers))
  );
  const targetIdentifiers = Array.from(
    new Set(clauses.filter((c) => c.gateCheck !== 3).flatMap((c) => c.referencedIdentifiers))
  );

  return {
    specKind: isBugfix ? "bugfix_md" : "ears_requirements",
    clauses,
    protectedIdentifiers,
    targetIdentifiers,
    summary: `Compiled ${clauses.length} obligation(s) (${
      isBugfix ? "2026 Kiro bugfix.md" : "EARS requirements.md"
    }): Check1=${clauses.filter((c) => c.gateCheck === 1).length}, Check2=${
      clauses.filter((c) => c.gateCheck === 2).length
    }, Check3=${clauses.filter((c) => c.gateCheck === 3).length}`,
  };
}
