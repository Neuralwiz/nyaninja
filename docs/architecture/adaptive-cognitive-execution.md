# Adaptive cognitive execution

Status: recovered onto the engineering-core consolidation candidate.  
This slice strengthens the existing Operator, ToolRegistry, named-file routing, capability projection and Mission intelligence path. It does not add a second agent loop, scheduler, registry, journal, capability index or memory store.

## What is connected

- Catalog-digest reuse lives on the existing `capability-projection.mjs` projection.
- Tool ranking uses that projection, required capabilities and argument/environment/strategy failure classes. An invalid argument or timeout does not blacklist the tool.
- Decision exposure keeps observation tools reachable. Catalog size stays adaptive. `capability_acquire` remains available.
- Compact outbound schemas are used only after the primary tools; full registry schemas remain authoritative at dispatch.
- Identical `composeMissionIntelligence` inputs reuse a digest-bound snapshot. Ranking reuses that same snapshot.
- An unambiguous authorized workspace read of one to four exact paths can run through the existing dispatcher before the first model call. Independent reads use the existing parallel read path.
- Ranking reasons are journaled on the existing `mission.intelligence` receipt.

## Verification

Local deterministic tests live in `test/adaptive-cognitive-execution.test.mjs`. The local benchmark is `npm run adaptive:cognitive`. Live paid Mission, production deploy, container startup, SSE and authentication timings remain `not_run` without an authorized live Mission.
