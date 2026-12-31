# Cognitive Memory incremental index — parked wrap-up

Status: parked — resume later
Inspected baseline: `main` `367e4bde0438b157b08e3c04f0df8cf2769e275f`
Date: 2026-12-31
This document records Phase 1 findings and the partial Phase 2 slice. It is not a production claim.

The Cognitive Memory and Continuity Engine keeps one authoritative path: journals, project records, Mission events, workspace files, method metadata and the operational self-model. Any index must stay a derived, rebuildable representation of those sources.

## Memory store map

| Memory | Authoritative source | Current read path | Full scan / recomputation |
|---|---|---|---|
| Project memory | `nyaninja:project-memory:record:*` (`src/core/project-memory.mjs` `createDurableObjectProjectMemoryStore`) | `list()`, `remember()`, `forget()`, `eraseMission()` | `all()` lists every `record:` key. Caps are 120 active / 200 archived, so the scan is small today, but every write and list still walks the prefix. |
| Conversation memory | Mission events (`src/core/durable-object-mission-store.mjs`) | `listRecentMissions()` timeline index; `buildProjectMemoryContext()` in `src/runner/project-memory-projection.mjs` | Timeline backfill pages Mission state until complete (2×1000 rows per call). Excerpt builder still walks retrieved events. |
| Mission working memory | In-run plan/findings + RunJournal (`src/core/mission-memory.mjs` `missionBrief`) | Context rebase in `src/core/agent-loop.mjs` | Brief is rebuilt on rebase from current receipts. |
| Method memory | Project-memory lessons `nyaninja/construction-method/v1`, `nyaninja/algorithm-method/v1` | `createConstructionMethodLibrary().hydrate()`, `createAlgorithmMethodLibrary().hydrate()` | Hydration calls `projectMemoryStore.list()` and rebuilds in-memory maps. |
| Cognitive skills / research | RunJournal + project-memory metadata (`src/reality/cognitive-skill-engine.mjs`, `src/reality/research-memory.mjs`) | `hydrate()`, `compileResearchMemory()` | Skill hydrate walks journal entries. Research memory is compiled from verified cycles. |
| Source code | Workspace rows with sha256/version (`src/core/durable-object-project-workspace-store.mjs` `listFiles`) | Manifest excerpt in conversation memory | `listFiles()` lists `file:` keys. |
| Associative relations | No dedicated store | Derived only | No persisted dependency graph today. |
| Self-model | Runtime registry, journal, capability graph (`src/core/system-self-model.mjs`, `src/core/system-context-packet.mjs`) | Injected before each model call in `runAgent()` | Snapshot is rebuilt from live runtime objects; digest is journaled. |

Identities already in use: project/Mission/run IDs, `mem_*` record IDs, journal `rN` IDs and SHA-256 hashes, workspace path + sha256 + version, method `identity` digests, checkpoint `goalDigest` / sequence.

Journals: `src/core/journal.mjs` `RunJournal` (append-only SHA-256 chain) and `src/core/durable-object-journal-store.mjs`. Checkpoints: `src/core/durable-object-agent-checkpoint-store.mjs`. Storage adapter: SQLite Durable Object `storage.kv` + `transactionSync` (`src/runner/durable-object-store.mjs`).

Open PRs that must stay read-only for this lane: #902, #908, #909–#914. Restricted files include `src/runner/chat-runtime.mjs`, `src/runner/worker-api.mjs`, `src/core/construction-method-memory.mjs`.

## Context assembly and compaction map

1. Chat start — `runNyaNinjaChat` in `src/runner/chat-runtime.mjs`:
   - `listProjectMemory()` → `selectProjectMemoryForMission()` → `renderProjectMemoryRecords()`
   - `listRecentMissions()` → `listMissionEvents()` → `buildProjectMemoryContext()`
2. Operator loop — `runAgent()` in `src/core/agent-loop.mjs`:
   - outbound window: `compactOutboundHistory()`, `compactToolMessage()`, `compactNamedFileEvidence()`
   - rebase: `missionBrief()` when `contextChars(messages) > maxContextChars`
   - images: `retireOldToolImages()`
   - self-model: `formatSystemSelfModel({ compact })`
3. Existing reuse already present: `compactOutboundHistory()` keeps a `stableForms` map so an already-sent tool result stays byte-stable unless a smaller window is required.

Goal of later work: minimal sufficient valid context, not maximal context. Reuse a segment only when source digest, revision and dependency edges are unchanged. Prefer owner records, receipts and verified experiences over model claims.

## Cloudflare capability matrix

Checked against `wrangler.jsonc` on `367e4bde` and Cloudflare docs on 2026-12-31. No resources were created. Production config was not changed.

| Product | Bound now? | Limits that matter | Decision |
|---|---|---|---|
| Durable Objects SQLite | Yes. `new_sqlite_classes` for RepairCoordinator, ExecutionAgent, RepairSandbox, ChatRunHost. Runtime uses `storage.kv`. | 10 GB/object; key+value ≤ 8 MB; SQL row ≤ 8 MB; 100 columns; 100 bound parameters; `transactionSync` atomic. FTS5/JSON/math supported. [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) | Use this. Same store as journals and project memory. |
| D1 | No | 10 GB/db; row ≤ 2 MB; no SQL `BEGIN`/`COMMIT` (`batch()` only); FTS5 supported. [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [D1 SQL](https://developers.cloudflare.com/d1/sql-api/sql-statements/) | Would be a new parallel store. Do not add. |
| Workers KV | No | Eventually consistent; 1 write/key/s. [KV limits](https://developers.cloudflare.com/kv/platform/limits/), [consistency](https://developers.cloudflare.com/kv/concepts/how-kv-works/) | Unsuitable for atomic checkpoints/tombstones. |
| R2 | Yes, `GAME_ASSETS` | Object ≤ 5 TiB; metadata 8 KiB. [R2 limits](https://developers.cloudflare.com/r2/platform/limits/) | Blob store, not a derived index. |
| Vectorize | No | 1536 dims; 10 KiB metadata; 10 metadata indexes; 64 B filter prefix; topK 50 with values. [limits](https://developers.cloudflare.com/vectorize/platform/limits/), [filtering](https://developers.cloudflare.com/vectorize/reference/metadata-filtering/) | Not required for digest/dependency recall. Would be a new store. |
| Queues | No | 128 KB messages; at-least-once. [limits](https://developers.cloudflare.com/queues/platform/limits/) | Journals already are the change feed. |
| Workflows | No | Step result 1 MiB. [limits](https://developers.cloudflare.com/workflows/reference/limits/) | Not a memory index. |

Chosen design: one derived incremental index on the existing project Durable Object KV namespace. Change feed = authoritative writes/journals. Entries keyed by stable identity + digest + revision. Dependency edges invalidate dependents to `needs_reverification`. Deletes write tombstones that reject stale replay. Checkpoint updates in the same `transactionSync` as a batch. Rebuild-from-scratch must equal the incremental snapshot digest.

## Partial implementation already on this branch

Parked code, not a completed Phase 2:

- `src/core/incremental-memory-index.mjs` — derived index core
- `src/core/incremental-context.mjs` — segment reuse and minimal assembly helpers
- Project memory writes maintain the derived index; `list()` still returns authoritative records so the external contract stays intact
- `renderProjectMemoryRecords()`, `buildProjectMemoryContext()`, `missionBrief()`, `compactOutboundHistory()` call the reuse helpers
- `test/incremental-memory-index.test.mjs`

Restricted files were not modified.

## Measurements already taken

Local deterministic unit run before park (no paid model calls):

- After the upsert-default repair, parked unit tests passed: `test/incremental-memory-index.test.mjs`, `test/project-memory.test.mjs`, `test/project-memory-projection.test.mjs` (32/32).
- Local in-memory harness, one correction among unchanged rows, recall query `lantern`, limit 20:

| Records | Full index ms | Incremental update ms | Reused | Recall ms | Recall tokens | Hits | Rebuild equivalent |
|---|---|---|---|---|---|---|---|
| 100 | 13 | 2 | 99 | 1 | 90 | 20 | true |
| 1,000 | 62 | 47 | 999 | 5 | 94 | 20 | true |
| 10,000 | `not_run` | `not_run` | `not_run` | `not_run` | `not_run` | `not_run` | `not_run` |
| 100,000 | `not_run` | `not_run` | `not_run` | `not_run` | `not_run` | `not_run` | `not_run` |

- Context quality fixture kept both labeled facts after goal-minimal assembly and did not increase token count versus the unbounded render of the same four records. Paid model calls: 0.
- Live Worker, browser, CI `verify`, and production: `not_run`.

## Resume here

1. Keep the parked unit suite green: `node --test --test-force-exit test/incremental-memory-index.test.mjs test/project-memory.test.mjs test/project-memory-projection.test.mjs`.
2. Reconfirm interruption resume and tombstone replay on the parked core before expanding callers.
3. Measure 10,000 and 100,000 only after the owner resumes this lane. Record indexing cost, recall latency, estimated tokens and correctness. Keep 100k out of the default fast check if it exceeds the patch budget.
5. Wire remaining memories through the same core without changing external contracts: method hydrate, workspace file digests, skill/research hydrate, self-model digest. Do not edit #902/#908/#909–#914 files until those PRs land.
6. Pass `goal` from chat context assembly only after the restricted chat-runtime lane is free; until then keep the existing `renderProjectMemoryRecords(records, { missionId })` contract.
7. Run `node scripts/run-fast-check.mjs` and exact-head `verify`. Do not merge or deploy from this parked branch without owner authorization.
