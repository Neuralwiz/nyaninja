# Adaptive cognitive execution

Status: implemented candidate on `cursor/adaptive-cognitive-execution-d5f1`.  
Baseline `main`: `9a847af7b2243bb71e72d51c21915ccba9e69953`.  
Live paid Mission, production deploy, container startup, SSE and authentication timings: `not_run`.

This slice strengthens the existing Operator, ToolRegistry, named-file routing and Mission intelligence path. It does not add a second agent loop, scheduler, registry, journal or memory store.

## Profiled critical path

Local deterministic measurement on the baseline SHA, synthetic 79-tool catalog, Node 22:

| Stage | Cold | Warm p50 | Warm p95 |
|---|---|---|---|
| Chat routing / named-file / prompt assembly | 27.1 ms for 7 P0 prompts | 0.16 ms | 0.28 ms |
| `ToolRegistry.listForModel` | 0.06 ms | 0.04 ms | 0.11 ms |
| `composeMissionIntelligence` | 13.3 ms | 1.55 ms | 2.71 ms |
| `focusMissionTools` (includes intelligence) | 7.6 ms | 1.84 ms | 2.10 ms |
| Intelligence + focus in one decision | — | 2.71 ms | 3.21 ms |

After this candidate, identical intelligence reuse is warm p50 0.06 ms / p95 0.10 ms, and focused ranking on the local catalog is warm p50 0.47 ms / p95 0.96 ms. Local retrieval recall on the nine benchmark families is 1.00 after observation tools stay reachable. These are local deterministic measurements, not live Mission success.

The owner-to-first-action critical path is not local ranking. Ranking is milliseconds. The expensive step is the first model round used only to choose a tool. Named-file GitHub reads already skip that round when repository and exact path are known. `Läs src/core/agent-loop.mjs` still stopped with `REPOSITORY_UNKNOWN`, so a bound workspace read waited for the model.

`composeMissionIntelligence` was computed at least twice per decision: once inside tool focus and once in `buildCall`. A 79-tool catalog serialized to about 28.6k schema characters; the focused set was about 9.5k. Decision exposure could still exceed 16 tools when any `chat_asset_*` tool was present, because the whole asset family was kept.

Authentication, model request latency, container startup, SSE delivery, p50/p95 live tokens and settled cost remain `not_run` without an authorized live Mission.

## What changed

- Derived capability index over existing tool contracts, with precomputed lexical features and catalog-digest reuse.
- Tool ranking uses that index, required capabilities and argument/environment/strategy failure classes. An invalid argument or timeout does not blacklist the tool.
- Decision exposure keeps `chat_asset_*` tools for construction, preview and stored-model bind goals. Catalog size stays adaptive, repair goals keep the existing repair chain, and `capability_acquire` remains available.
- Compact outbound schemas are used only after the primary tools; full registry schemas remain authoritative at dispatch.
- Identical `composeMissionIntelligence` inputs reuse a digest-bound snapshot. Ranking reuses that same snapshot. A revision or receipt change recomputes. Cache identity includes unknown-write reconciliation fields.
- An unambiguous authorized workspace read of one to four exact paths can run through the existing dispatcher before the first model call. Independent reads use the existing parallel read path. Ambiguity, mutation, repair, verification wording and missing `workspace_read_file` stay on the Operator.
- Ranking reasons are journaled on the existing `mission.intelligence` receipt. Policy, lease, budget and idempotency are unchanged.

## Verification

Local unit tests cover index reuse, argument-versus-tool failure, cache identity, first-read dispatch, independent multi-file reads, adaptive catalog size, misleading descriptions and compact schemas. `scripts/run-adaptive-cognitive-benchmark.mjs` records retrieval recall and local latency. Live task success is `not_run`.

Open PRs #660 and #662 touch overlapping Operator/chat files and were left unmerged. Issues #59 and #134 remain open.
