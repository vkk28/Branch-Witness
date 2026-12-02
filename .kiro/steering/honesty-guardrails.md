---
inclusion: always
---

# Epistemic Honesty & Domain Copy Guardrails

These rules apply across every file, UI badge, CLI report, MCP response, and Kiro agent session in BranchWitness v4.0.

## 1. Typed Verdicts & Scoped Claims
- Every proof result MUST map to one of the 7 canonical typed verdicts in `@branchwitness/core`:
  - `CONFIRMED_DIVERGENCE`
  - `CONFIRMED_DEADLOCK`
  - `CONFIRMED_SPEC_VIOLATION`
  - `PROVEN_SAFE_SCOPED`
  - `ENGINE_SPLIT_DETECTED`
  - `INTENDED_CHANGE`
  - `UNKNOWN_UNMODELED`
- Never claim global "100% bug-free" certainty without attaching scope metadata (`DAG` cone or `BMC K=N`, `Scoped Z3 UNSAT`).
- Unmodeled XPath or domain constructs MUST surface explicitly as `UNKNOWN_UNMODELED` rather than silently defaulting to `false` or safe.

## 2. Domain-Respectful Tone Separation
- **`apps/triage-witness` (WHO 2022 Verbal Autopsy & Clinical Triage):**
  - Clinical Editorial Light Theme (`#FAF9F6`).
  - Frame WHO Verbal Autopsy traces strictly as **"Replay a family interview"** (a relative or caregiver answering about the deceased person).
  - **NEVER** use spooky, haunted, or ghost metaphors (e.g., *"Ghost Respondent"*, *"Haunted Form"*, *"Exorcise"*) anywhere in `apps/triage-witness` UI copy, tooltips, or badges.
  - Frame WHO `Id10304_a` patch output strictly as **"Verified Kiro Patch Preview (For Owner Review)"** — never claim WHO made an unauthorized mistake without citing DigitVA's independent `digitva-13x` clinical override.
- **`apps/crypt-lock` (2D Dungeon Studio):**
  - Atmospheric Torchlit Obsidian Theme (`#0D0F14`).
  - Kiroween theming (*Ghost Playtester*, *Soft-Lock Curse*, *3-Rune MUS Lock*, *Exorcise Deadlock*) belongs exclusively here.

## 3. Honest Performance & Cold-Load Framing
- Label sub-100 ms timing badges accurately as **local solve & replay time after one-time WASM load** (8.53 MiB (8.94 MB), 8,940,697-byte `z3-built.wasm.gz`).
- Always show an explicit download/decompression progress indicator on cold browser visit.
