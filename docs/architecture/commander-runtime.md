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

## Implemented persistence boundary

The existing per-project SQLite Durable Object now provides atomic mission event append, sequence/version allocation, idempotency conflict detection and projection updates through `durable-object-mission-store.mjs`. The authenticated Worker currently exposes mission creation, message append and mission/event reads. This is a code-level integration; deployment and live Commander use are not yet proven.

## Deliberate non-claims

Durable task leases, task-state transitions, worker spawning, pause/resume/cancel propagation, restart recovery, cost reservation, specialist model invocation and browser/GitHub/Cloudflare task adapters are not implemented. `deriveTaskReadiness()` and `selectReadyTasks()` remain pure decision functions, not a dispatcher.

## Plan-commit security gate

The mission plan boundary is now enforced in the existing SQLite Durable Object path:

- The Worker exposes authenticated `understanding`, `plan` and `execution` mission routes. Every mutation requires its own idempotency key.
- The caller submits only an untrusted plan proposal. The Durable Object recompiles it against `MISSION_CAPABILITY_PROFILES_JSON`, a trusted environment configuration that is never accepted from the request body.
- The compiler enforces mission/project identity, registered capability IDs and exact versions, permission subsets, risk ceilings, dependency integrity, bounded task counts and deterministic topological ordering.
- The event stores the normalized compiled plan, its SHA-256 digest and a digest of the trusted capability-profile snapshot. The mission projection retains the same values.
- The reducer independently checks compiled-plan digest integrity and mission/project binding. `mission.execution_started` requires the exact committed plan digest; missing or changed digests fail closed.
- If trusted capability profiles are absent, plan commit is rejected with `MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED`. Do not add permissive defaults merely to make the route green.

The configuration value must be provisioned as a Cloudflare Worker environment variable containing a JSON array of trusted profiles. Each profile has an `id`, `version`, `permissions`, and `maxRisk` (`read`, `write` or `external`); `approvalRequired` may additionally force owner approval. Profile changes intentionally change the profile digest on subsequent plan commits.

This closes the plan-commit integrity gap. It does **not** implement task dispatch, durable leases, specialist execution, or restart recovery. Those remain separate gates. The Worker/DO deployment and a live mission round-trip still need operational verification.

## Next integration gate

Bind the agent loop's tool idempotency store to the existing per-project Durable Object, with atomic create/update and explicit recovery of `started` records to `unknown`/reconciliation after process loss. Then add bounded dispatch only after every task transition can be tied to the committed plan digest, capability version, mission sequence, idempotency key and run identity. Restart recovery must reconcile every task left running/unknown; it must not replay side effects merely because a lease expired.
