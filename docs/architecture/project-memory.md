# Project Memory

Two layers, both inside the project's own RepairCoordinator Durable Object: **v2 curated records** (below) and the **v1 retrieved conversation excerpts** that follow it.

## v2: curated records (`src/core/project-memory.mjs`)

Trusted runtime code may attach bounded, machine-readable metadata to an agent-authored `lesson` record. The causal-learning path stores the admitted lesson, its exact project/task/failure/environment/evaluator/toolchain scope, and the source RunJournal receipt identity. After independent digest-bound verification, the runtime may also persist a `nyaninja/verified-experience-memory/v1` lesson. The project-memory store validates that metadata at write time; the ordinary `project_memory` agent tool cannot provide it. A later project runtime can retrieve only exact-scope lessons, and a later Mission may read a verified-experience lesson as historical evidence. The RunJournal remains the detailed evidence record; project memory is the durable, queryable index. A lesson is historical evidence, not permission to skip fresh verification.

What NyaNinja should know at the start of every conversation in a project, as typed records: `decision`, `preference`, `style`, `fact`, `constraint`, `open_issue`, `lesson`. Each record keeps who stated it (`owner` or `agent`), where it came from (Mission and run, bound by code, never by the model), its status (`active`, `resolved`, `superseded`), whether the owner pinned it, and timestamps.

- **Written by** the agent through the `project_memory` tool (remember, update, resolve, forget) and by the owner in Studio (Projektminne) through `GET/POST /v1/projects/:id/memory`, `POST /memory/:recordId/pin` and `DELETE /memory/:recordId` (project owner key).
- **Enforced in the store, not the prompt:** the agent cannot rewrite, resolve, pin or forget an owner record; facts and lessons cannot be marked as owner-stated; text that looks like a credential is refused; at most 120 active records, so memory has to stay curated; an identical active record is refreshed, not duplicated; superseded and resolved records stay as bounded history (200) and are not injected.
- **Read** at the start of every chat run, on its own (a failure of the v1 retrieval never hides it), and rendered as a budgeted `PROJECT MEMORY — CURATED RECORDS` block: pinned first, then by kind and recency, record text JSON-quoted as data. Owner records are standing decisions; agent records are notes to re-check against current files and receipts. Each rendered record names its source Mission. Agent `open_issue` records and unverified `lesson` notes from another Mission stay out of the current assignment unless the owner pinned them. Digest-bound causal lessons and verified-experience lessons from an earlier Mission remain available as historical evidence and still do not replace fresh verification. `list()` reads a derived incremental index in the same Durable Object and rebuilds that index from the authoritative records when the store generation does not match. The index is not a second memory. See [Cognitive Memory incremental index](cognitive-memory-incremental-index.md).
- **Erased** with the conversation it came from: deleting a chat removes the records whose source is that Mission. Forgetting a record deletes it.
- **Visible** in the chat as a step ("Sparade i projektminnet") and in Studio's Projektminne panel.

## v1: retrieved conversation excerpts

## Purpose

Project Memory gives the normal chat agent bounded continuity across separate chat Missions belonging to the same project. It is retrieved from the existing per-project RepairCoordinator Durable Object and Mission event journal. It does not create a second database, agent identity, or autonomous memory service.

## Retrieval path

1. The authenticated chat request resolves its project through the existing owner-access credential and project-scoped Durable Object.
2. The current Mission is excluded from historical retrieval because its current conversation is already supplied through the normal Mission history. A standalone website mission does not receive prior Mission conversation excerpts from the currently selected project.
3. `listRecentMissions` reads a bounded, time-ordered project index. Existing Mission projections are backfilled in bounded pages with a persisted cursor; later accepted/user/assistant chat events update the index atomically with the event append. The API reports whether backfill is complete.
4. The Worker reads a bounded recent event window for up to six prior Missions.
5. `buildProjectMemoryContext` admits only same-project `mission.accepted`, `mission.message_received`, and `mission.assistant_response` content. It includes source Mission IDs, timestamps, state, last recorded agent-run status, and a bounded current workspace manifest excerpt.
6. The resulting read-only context is injected into the normal agent history before the current Mission messages. Studio receives a `project.memory_loaded` activity event so the retrieval is visible and replayable.

## Trust and correctness rules

- The project ID is checked at the Durable Object store boundary and again while building the context. Mission events are checked against both project ID and Mission ID.
- Current Mission content is excluded to avoid repeating the live request.
- Historical user/assistant text is JSON-quoted and explicitly marked as untrusted historical context, not instructions and not proof of current implementation. Embedded tool directives or attempts to override the agent context must be ignored.
- Current workspace reads, SHA-256 values, tool receipts, build artifacts and verifier evidence take precedence over old conversational claims.
- The memory builder does not infer a fact from an old assistant answer, does not claim that a file remains present, and does not synthesize a completion or verification result.
- Raw activity payloads, terminal stdout/stderr, command strings, image bytes, tool arguments, credentials and secrets are never copied into Project Memory.
- Context is bounded to at most eight Missions, three excerpts per Mission, a bounded event window, and a character budget. The default chat retrieval uses up to five Missions and an 8,000-character budget. The backfill processes at most two 1,000-row pages per request and resumes from a cursor on later requests.
- If memory retrieval fails, the current chat may continue with the current Mission context; Studio receives a warning rather than a false successful memory status.

## Persistence and migration

The timeline index is a derived index inside the existing `nyaninja:missions:` KV namespace in the per-project Durable Object. It is updated in the same `transactionSync` as the corresponding Mission event and projection. A cursor-based paginated backfill reconstructs the index from existing Mission projections over multiple requests when needed. Its completion state is explicit, so the agent and Studio can distinguish a fully indexed history from a still-in-progress backfill. A single current index key and pointer are maintained per Mission; no legacy Mission event or workspace data is deleted.

The index is only an acceleration/retrieval structure. The Mission event log and current Mission projection remain authoritative.

## Limits

The v1 layer is retrieval-based: recent user intent and historical replies with source labels. Durable knowledge belongs in v2 records. Memory is per project; there is no cross-project owner memory yet, because projects are separate owner keys with no shared account.
