# Mission Agent Collective

## Design invariant

Agent collaboration is a capability of the existing Mission, not a second orchestration platform.

- The committed Mission plan is the authority for task and worker assignment.
- The task store is the authority for active task claims.
- The Mission run lease is the authority for the active run generation.
- The Mission event journal is the only durable message history.
- The model may propose messages and work, but cannot grant itself identity, permissions, a task claim, or a run fence.

## Message admission

A message is accepted only when all of the following hold:

1. Project, Mission, plan digest, task ID, claim ID and run fence are present.
2. The sender is the worker assigned to that exact task in the committed compiled plan.
3. The task claim is still running, matches the supplied claim ID and has not expired.
4. The Mission run lease is still running and matches run ID, attempt ID and generation.
5. The assigned Bot Profile versions are still active and match the committed Bot Profile digest.
6. A direct recipient is assigned to the same committed Mission plan; broadcast is explicit.
7. The Mission remains in an executable state and the message digest is valid.

The Durable Object Mission store repeats the critical task-claim, Bot Profile and run-generation checks inside the same SQLite transaction that appends the event. The earlier authorization check is useful for clear denials; it is not the final race boundary.

## Persistence and replay

Messages are ordinary `mission.agent_message` events. They inherit the Mission sequence, append-only event history and idempotency transaction. Message IDs are idempotent within a Mission. The canonical message body is SHA-256-bound and validated again by the Mission reducer.

Inbox reads are filtered by project, Mission, plan digest, direct recipient or explicit broadcast, and are separately authorized against the reader's current task claim and run generation.

## Current boundary

Assigned read-only worker tasks now invoke a bounded specialist model loop through the existing Mission dispatcher and provider adapter. Each worker receives only its committed task tool plus the scoped inbox/send tools, and its result is accepted only when its own run-local receipts prove successful use of the assigned tool. Send/read operations carry the trusted worker profile, active task claim, plan digest and Mission run fence; the coordinator lease is rechecked before worker tool execution. Write-capable tasks remain on the existing isolated per-task workspace path, with candidate review and revision-CAS integration. The live team UI and richer long-term learning remain follow-up work; neither is simulated by decorative agent labels.

## Required acceptance coverage

- Concurrent senders cannot reuse a message ID with different content.
- Two independent specialist workers execute concurrently under one Mission and exchange journal-backed findings.
- A dependent critical reviewer reads both findings, can issue a challenge, and records a review before the independent task verifier accepts the result.
- Specialist answer policies validate only that worker's own run-local receipts, preventing cross-worker proof contamination.
- Parallel write tasks receive separate snapshots and can integrate disjoint reviewed edits concurrently through revision-CAS rebase.
- A task claim from another task or worker cannot send.
- A stale task lease cannot send or read.
- A previous Mission run generation cannot send after takeover.
- Retired or superseded Bot Profile versions cannot send.
- A recipient outside the compiled plan cannot receive a direct message.
- Journal replay preserves ordering and digest integrity.
- A failed verifier or missing proof never becomes a successful task result.
