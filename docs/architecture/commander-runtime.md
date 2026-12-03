# Commander Runtime — first execution contract

Status: deterministic task-graph kernel and atomic mission event persistence are implemented and covered by CI. Durable specialist execution, dispatcher integration and user-facing Commander routing remain unimplemented.

## Ownership

The Commander remains the only user-facing Operator. A mission owns one immutable plan digest, one mission event stream and one authoritative project/policy context. Specialist runs are bounded execution identities, not new Operators and not independent long-term memory or journal owners.

The existing `mission-state.mjs` reducer remains the lifecycle authority. `durable-object-mission-store.mjs` appends events, allocates sequence/version and updates the projection atomically in the existing per-project `RepairCoordinator` SQLite Durable Object. Idempotency conflicts fail closed. The existing RunJournal and Proof Protocol remain the execution-evidence authority. No second mission engine, scheduler service, journal or credential vault is introduced.

## Task graph contract

A `nyaninja/mission-plan/v1` plan contains a mission/project identity, a maximum parallelism (1–4), and at most 24 tasks. Each task pins an exact registered capability ID and version, bounded context, output schema, dependencies, requested permissions and risk class.

Compilation is deterministic and fail-closed:

- duplicate IDs, unknown dependencies, self-edges and cycles are rejected;
- capability versions must exist in trusted runtime configuration;
- requested permissions must be a subset of the registered capability profile;
- task risk cannot exceed the profile risk ceiling;
- external actions always require owner approval;
- the compiled plan receives a SHA-256 digest over canonical normalized content.

The plan is an execution request, not an authorization source. A model cannot register a capability, raise its risk ceiling or grant itself permissions.

## Dispatch and verification semantics

`deriveTaskReadiness()` and `selectReadyTasks()` are pure decision functions. They do not execute tasks.

Independent ready tasks can be selected concurrently up to the plan's configured bound. A dependent task is unlocked only after every dependency has a completed result with an independently recorded `verification.status = passed`. A completed-but-unverified result is explicitly `needs_verification`; it is never treated as success. Failed, cancelled or blocked dependencies block downstream work.

## Deliberate non-claims

This first slice does not yet provide durable task leases, worker spawning, pause/resume/cancel propagation, restart recovery, cost reservation, event append, specialist model invocation or browser/GitHub/Cloudflare adapters. Those must be connected to the existing mission event store and per-project Durable Object boundary before the Commander can claim autonomous multi-agent execution.

## Next integration gate

Connect the compiled plan to an atomic mission checkpoint/event append path. Persist each task transition with mission sequence, plan digest, capability version, idempotency key and run identity. Only then add a bounded dispatcher using isolated execution adapters. Restart recovery must reconcile any task left running/unknown; it must not replay side effects merely because a lease expired.
