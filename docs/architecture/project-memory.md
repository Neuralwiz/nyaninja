# Project Memory v1

## Purpose

Project Memory gives the normal chat agent bounded continuity across separate chat Missions belonging to the same project. It is retrieved from the existing per-project RepairCoordinator Durable Object and Mission event journal. It does not create a second database, agent identity, or autonomous memory service.

## Retrieval path

1. The authenticated chat request resolves its project through the existing owner-access credential and project-scoped Durable Object.
2. The current Mission is excluded from historical retrieval because its current conversation is already supplied through the normal Mission history.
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

## Current limits

Project Memory v1 is retrieval-based, not an LLM-written project summary. It carries recent user intent and historical assistant responses with explicit source labels. It does not yet extract durable decisions, architecture facts, TODOs, unresolved hypotheses, or evidence-backed claims into typed memory records. Those belong in a later version with explicit provenance, freshness, applicability and invalidation rules.

The current Studio indicator reports how many prior sessions and message excerpts were loaded. The full Mission Library/search/switcher is a separate follow-up; this feature does not yet expose a conversation browser.
