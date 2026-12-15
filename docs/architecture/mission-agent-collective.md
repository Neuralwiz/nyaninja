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

Assigned read-only worker tasks now run a bounded specialist model loop through the existing Mission dispatcher. Each worker receives only its exact bound read tool plus two scoped collaboration tools (send and inbox); the runtime injects trusted profile identity, active task claim, plan digest and Mission run fence. Unassigned tasks receive no messaging capability. The specialist model is an injected provider adapter (currently xAI), uses the Mission model-cost budget, has bounded steps/time/tool calls, and must return schema-valid output backed by a successful assigned-tool receipt. Write tasks continue through the existing isolated task-workspace executor rather than this read-only model loop. Multi-provider routing, independent worker workspaces and the live team UI remain follow-up work.

## Required acceptance coverage

- Concurrent senders cannot reuse a message ID with different content.
- A task claim from another task or worker cannot send.
- A stale task lease cannot send or read.
- A previous Mission run generation cannot send after takeover.
- Retired or superseded Bot Profile versions cannot send.
- A recipient outside the compiled plan cannot receive a direct message.
- Journal replay preserves ordering and digest integrity.
- A failed verifier or missing proof never becomes a successful task result.
