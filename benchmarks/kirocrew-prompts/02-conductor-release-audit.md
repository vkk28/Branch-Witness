Act in Kiro Crew Conductor mode to perform a real cross-repository release verification across:
- Main monorepo: `/Users/varunkashyap/Desktop/BranchWitness`
- Companion Kiro Crew app: `/Users/varunkashyap/Desktop/branchwitness-watch`

Verify all of the following with real commands and write a concise, evidence-backed audit report to `/Users/varunkashyap/Desktop/BranchWitness/benchmarks/KIROCREW_CONDUCTOR_AUDIT.md`:
1. Confirm `node scripts/check-core-boundaries.mjs` reports `0 domain imports, 0 violations` on `packages/branchwitness-core`.
2. Trigger a live scan against the running `branchwitness-watch` backend (`POST http://127.0.0.1:9100/scan` or `GET http://127.0.0.1:9100/state`) and inspect the returned stateful SHA watermarks (`SwissTPH/WHO-VA` and `vkk28/Branch-Witness`) and Z3 MUS alerts.
3. Run `pnpm audit:zero-dq` and confirm 10/10 Zero-Disqualification checks pass.
4. Audit Screen 1 copy in `apps/triage-witness/src/App.tsx` vs `.kiro/steering/honesty-guardrails.md` (confirming `"Replay a family interview"`, zero spooky metaphors, and scoped Z3 claims).

Write the structured markdown report with exact observed outputs and timestamps.
