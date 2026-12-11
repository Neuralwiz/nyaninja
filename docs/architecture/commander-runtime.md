# Commander Runtime — first execution contract

Status: deterministic task-graph kernel and atomic mission event persistence are implemented and covered by CI. Durable specialist execution, dispatcher integration and user-facing Commander routing remain unimplemented.

## Ownership

The Commander remains the only user-facing Operator. A mission owns one immutable plan digest, one mission event stream and one authoritative project/policy context. Specialist runs are bounded execution identities, not new Operators and not independent long-term memory or journal owners.

The existing `mission-state.mjs` reducer remains the lifecycle authority. `durable-object-mission-store.mjs` appends events, allocates sequence/version and updates the projection atomically in the existing per-project `RepairCoordinator` SQLite Durable Object. Idempotency conflicts fail closed. The existing RunJournal and Proof Protocol remain the execution-evidence authority. RunJournal append-if-absent conflicts now trigger rehydration and bounded retry, allowing separate Worker runtimes to serialize concurrent appends against the same SQLite chain tip without forking or overwriting it. No second mission engine, scheduler service, journal or credential vault is introduced.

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

## Agent-loop idempotency on the same Durable Object

The project runtime now injects a remote idempotency adapter backed by the same per-project SQLite Durable Object as the mission store and RunJournal:

- A tool call is atomically reserved with an execution ID and bounded lease before the side effect starts.
- A duplicate arriving while the lease is live is recorded as `in_progress`; it cannot steal the lease or execute the tool again.
- A completed record is reported as `duplicate` on resume; the tool is not executed again.
- A stale `started` record whose lease expired is atomically changed to `unknown`. The system does not guess whether the side effect happened and does not replay it.
- Updates are bound to the original execution ID, terminal state cannot be downgraded, and records are size-bounded.
- The journal remains the evidence chain; the idempotency store is execution coordination state, not a second journal or proof registry.

The local/default `createNyaNinjaRuntime` still uses memory idempotency unless a store is supplied. The project-scoped `createProjectNyaNinjaRuntime` requires the coordinator's durable idempotency methods and fails closed if they are unavailable. The same project DO is also the cross-runtime serialization point for RunJournal appends: concurrent writers rehydrate after a key collision and retry from the committed hash tip.

## Deliberate non-claims

The Commander dispatcher executes compiled tasks through the existing ToolRegistry and durable task store. Worker profiles are bounded execution identities, not independent Operators or long-lived model sessions. Automatic least-privilege selection, per-profile concurrency/time/output/step limits, bot-scoped model-cost reservations and verified handoffs are integrated into the same Mission path. `deriveTaskReadiness()` and `selectReadyTasks()` remain pure decision functions used by the durable scheduler; no second queue or dispatcher has been introduced.

## Plan-commit security gate

The mission plan boundary is now enforced in the existing SQLite Durable Object path:

- The Worker exposes authenticated `understanding`, `plan` and `execution` mission routes. Every mutation requires its own idempotency key.
- The caller submits only an untrusted plan proposal. The Durable Object recompiles it against `MISSION_CAPABILITY_PROFILES_JSON`, a trusted environment configuration that is never accepted from the request body.
- The compiler enforces mission/project identity, registered capability IDs and exact versions, permission subsets, risk ceilings, dependency integrity, bounded task counts and deterministic topological ordering.
- The event stores the normalized compiled plan, its SHA-256 digest and a digest of the trusted capability-profile snapshot. The mission projection retains the same values.
- The reducer independently checks compiled-plan digest integrity and mission/project binding. `mission.execution_started` requires the exact committed plan digest; missing or changed digests fail closed.
- If trusted capability profiles are absent, plan commit is rejected with `MISSION_CAPABILITY_PROFILES_NOT_CONFIGURED`. Do not add permissive defaults merely to make the route green.

The configuration value must be provisioned as a Cloudflare Worker environment variable containing a JSON array of trusted profiles. Each profile has an `id`, `version`, `permissions`, and `maxRisk` (`read`, `write` or `external`); `approvalRequired` may additionally force owner approval. Profile changes intentionally change the profile digest on subsequent plan commits.

This closes the plan-commit integrity gap. The later task-dispatch, durable-lease, worker-profile, approval and verification integrations are documented in `mission-task-execution.md` and `operational-self-model-and-bots.md`. Their code-level presence is not proof of a successful live production run; the deployed Worker/DO path still requires operational verification.

## Next integration gate

Remaining gate: prove the full deployed Worker → project DO → Operator → Mission scheduler → bound executor → independent verifier path with a real Mission, including concurrent bot claims, budget exhaustion, handoff replay, crash recovery and exact source-receipt correlation. Keep `unknown` quarantined; an expired task lease must never authorize repeating a side effect. Do not claim production readiness until those receipts exist.


## Current bot execution contract

- Omitted `worker`: the trusted compiler selects the least-privileged active profile with an exact capability/version match and compatible risk/permissions.
- Explicit `worker: { id, version }`: pins that profile version. Explicit `worker: null`: no bot assignment.
- Effective limits are included in the compiled plan digest: per-Mission bot model spend, project-wide parallel tasks per bot profile version, per-task execution time, step count and result bytes.
- The existing task store atomically enforces project-wide per-bot-version concurrency across Missions. The existing cost ledger tracks the Mission ceiling and per-bot version ceilings; expired reservations are charged conservatively.
- Verified direct dependencies are passed as mapped argument values plus `nyaninja/knowledge-handoff/v1` metadata. The source evidence digest binds mission/project/plan/task, bot/capability versions, result digest and independent verification digest. When available, the RunJournal source receipt hash is also attached.
- Every model-consuming task adapter must reserve and settle through `executionContext.modelCostBudget`, which is bot-scoped for assigned workers and Mission-scoped otherwise. No adapter may bypass the Mission budget or self-certify verification.
