# Operational self-model and specialist bots

## Purpose

NyaNinja should know its real operational shape at the start of every agent run. This is runtime-derived system knowledge, not a claim of consciousness, hidden introspection or unrestricted computer access.

The self-model is built from trusted runtime objects:
- the actual ToolRegistry, including registered version, availability, risk, declared capabilities, effects and approval policy;
- the explicit capability allowlist supplied to this run;
- project, mission, attempt, repository and source-revision identity when supplied;
- Mission DAG executor/verifier bindings that pass the existing runtime checks;
- configured SubNinja specialist IDs and their actual read-only challenge mode;
- current run policy budgets and the existing run journal's receipt-state counts.

The model sees which tools are registered and eligible for this run, but this never grants permission. The trusted authorizer still rechecks every call. An unavailable or unconfigured integration is not silently described as present. A missing source revision, project identity or permission remains unknown.

The snapshot is inserted into the real agent context after checkpoint recovery, refreshed for each run, and journaled by digest as `system.self_model_snapshot`. It contains no executable functions, credentials, raw user messages or secret values.

## The specialist system: one Operator, many bounded workers

NyaNinja already has the foundations that should be composed rather than duplicated:

1. **One Operator and RunJournal** own identity, mission continuity, receipts and final status.
2. **Mission Task Graph** compiles a bounded dependency graph against trusted capability profiles. It supports at most 24 tasks and four-way parallelism. A dependency is usable only after its result is independently verified.
3. **Mission Task Dispatcher** binds a model-authored task to an Operator-configured tool and exact version. The plan cannot invent tool names, capabilities or permissions.
4. **SubNinja** runs independent read-only challenge specialists (Skeptic, Architect and Failure Hunter). Their findings are advisory; a missing or failed reviewer is not a pass.
5. **The existing isolated workspace and repair executors** perform the actual changes. Specialist identity must not bypass their write scope, sandbox, budget, approval or verification gates.

A future Bot Studio profile should therefore be a *role and policy binding* for work already executed by these systems—not a second agent runtime, Durable Object, project registry or memory database.

## Bot profile contract (next execution slice)

A useful profile needs:
- stable bot ID and version;
- role, objective and bounded task types;
- capability IDs/versions selected from trusted registry bindings;
- explicit read/write risk ceiling and permission set;
- model/provider preference only where configured and available;
- per-task token/cost/time limits;
- workspace and project scope;
- required independent verifier;
- reviewer/hand-off policy;
- owner approval requirements and pause/stop behavior.

The profile is descriptive until the Operator resolves every binding. Unknown IDs, unavailable tools, missing verifiers, incompatible versions or permissions above the profile ceiling must block dispatch. The UI must distinguish a saved draft from a configured bot, a queued task, a running worker, a verified result and an unknown outcome.

## Collaboration protocol

Bots should collaborate through mission-scoped, append-only events and verified task outputs, not an unrestricted private chat bus.

Each hand-off should bind:
- mission ID, task ID, bot ID/version and parent event/receipt;
- exact input digest and bounded context;
- requested output schema and verifier;
- budget, deadline, capability binding and write scope.

Useful message kinds include task assignment, finding, hand-off, challenge, approval request, blocked/unknown outcome and receipt reference. The Operator decides which messages become actionable. A bot cannot grant another bot authority, silently widen its scope, or mark its own work independently verified.

Parallel read-only research and review are good candidates. Concurrent writes to the same project revision must be serialized or isolated into separate snapshots/workspaces with a controlled integration step.

## Self-improvement loop

The long-term goal—specialists repeatedly building stronger NyaNinja candidates—is achievable only as a bounded experiment loop:

1. Freeze a source snapshot, requirements and evaluation rules.
2. Assign isolated specialist tasks: architecture, implementation, UX, browser behavior, security, cost and adversarial review.
3. Produce candidate changes in isolated workspaces; never give the candidate access to production secrets.
4. Run targeted tests, full verification, real browser/runtime checks and adversarial counterexamples against the same candidate digest.
5. Compare against a held-out baseline. A candidate that merely passes its own new tests is not enough.
6. Record failures, causal evidence and verified reusable patterns in the existing journal/pattern memory.
7. Promote only through the existing owner-controlled change and deployment path. Never auto-merge or auto-deploy a self-modifying candidate.

Use Serpent Omega's useful research ideas—normalized failure fingerprints, decaying failure inertia, temporary strategy freezes, causal lineage and independent worktree verification—as bounded learning signals. Do not copy its prototype host-execution loop into production: its own documentation says its worktree execution is not yet a real sandbox. The Cloudflare sandbox and NyaNinja's existing verifier remain the execution boundary.

## Planka ZAC principles to preserve

Borrow the engineering invariants, not the whole prompt/rule package:
- intent, executed action and independently verified outcome are separate states;
- one bounded mission with explicit stop/continue, deadline and cost ceiling;
- durable event sequence and receipts;
- blocked, awaiting approval, unknown, failed and verified remain distinct;
- resume from the journal, never from a model's unsupported recollection.

These rules strengthen NyaNinja's existing Mission/RunJournal model. They do not justify adding a third truth system.

## Bot Profile execution path (implemented core)

The trusted Bot Profile contract is implemented in `src/core/bot-profiles.mjs` and is composed into the existing Mission path:

- `MISSION_BOT_PROFILES_JSON` is parsed and normalized as operator-owned configuration. The same trusted profile set is loaded by the Mission Durable Object and the Operator runtime.
- The Mission DAG compiler resolves each task's `worker: { id, version }` against that exact profile version. It checks the assigned capability ID/version, the profile's risk ceiling, permission set and workspace-scope rules. The normalized worker identity is included in the compiled plan digest.
- The Mission dispatcher re-resolves the worker profile before authorization/execution, then maps the task's exact capability version through the trusted `MISSION_TOOL_BINDINGS_JSON` binding to an exact registered tool version. A missing/stale profile, tool or binding fails closed. Write-risk bot tasks must use the isolated task-snapshot workspace path; a write tool outside that path is rejected before execution.
- The Mission commit binds the exact executor and independent-verifier tool names, versions, permissions and tool capabilities used by its assigned capability versions. Commander compares the current Durable Object digests for the capability profile, assigned Bot Profiles and assigned executor/verifier bindings before dispatch. A profile edit without a version bump, a capability-policy change, or a tool/verifier remap blocks the old committed mission instead of silently changing its authority.
- The existing `MISSION_TASK_VERIFIER_BINDINGS_JSON` and scheduler require independent verification before a dependency can hand its result to another task. Different bots can work in one Mission DAG, but a downstream bot receives only explicitly mapped fields from a completed, verified dependency. There is no unrestricted bot-to-bot messaging channel. The Operator remains the only authority.
- The runtime-derived self-model now reports each Bot Profile as `ready` or `blocked`, lists its exact executor/verifier bindings and versions, and explains missing bindings or disabled Mission execution. It distinguishes configured profiles from executable ones and from read-only SubNinja challenge specialists.
- The Durable Object stores a digest of only the exact bot-profile versions assigned to that Mission. Unassigned profile edits do not invalidate unrelated missions; changing an assigned profile without a version bump blocks dispatch.

The existing Mission Durable Object now owns a versioned Bot Registry. Deployment configuration seeds previously unseen trusted profile versions; it never overwrites an existing version or silently reactivates a retired profile. Owner-authorized project routes expose:
- `GET /v1/projects/{projectId}/bots?includeRetired=true` to inspect active profiles and history.
- `POST /v1/projects/{projectId}/bots` with `{ profile, expectedCurrentVersion }` to register a new immutable version. The expected version is a compare-and-swap guard; use `null` only when no version is currently active.
- `DELETE /v1/projects/{projectId}/bots/{id}` with `{ expectedCurrentVersion }` to retire the active version without deleting its history.

The existing project-access cookie/key authorization is required for every route. The Worker stamps the owner actor from the authorized project identity; callers cannot self-assert an owner actor. The runtime reads active profiles from this durable registry before constructing the Operator, so a newly registered version becomes eligible for subsequent Missions without introducing a second registry or job engine. Already committed Missions remain pinned to their original profile and tool digests. The registry is bounded to 32 active profile identities and 1,000 immutable version records per project; capacity is reported as a conflict rather than silently pruning audit history.

Bot profiles can be bootstrapped from trusted Worker configuration and are managed through the owner-authorized, versioned Bot Registry API in the project Durable Object. The profile shape is:

```json
[
  {
    "id": "researcher",
    "version": "1.0.0",
    "role": "Research specialist",
    "description": "Collects source-bound facts for the Operator.",
    "mode": "mission_worker",
    "maxRisk": "read",
    "capabilities": [
      { "id": "research", "version": "1.0.0" }
    ],
    "permissions": ["web.read"],
    "workspaceScope": "none",
    "limits": {
      "maxParallelTasks": 1,
      "maxModelCostMicroUsd": 250000,
      "maxExecutionMs": 180000,
      "maxSteps": 12,
      "maxOutputBytes": 65536
    },
    "independentReviewRequired": true
  }
]
```

A Mission task can pin that exact profile with `worker: { "id": "researcher", "version": "1.0.0" }`, omit `worker` for deterministic least-privilege automatic selection, or set `worker: null` to opt out. The capability must also exist at that exact version in `MISSION_CAPABILITY_PROFILES_JSON`, and the matching executor/verifier must exist in `MISSION_TOOL_BINDINGS_JSON` and `MISSION_TASK_VERIFIER_BINDINGS_JSON`. Write-risk profiles must use `workspaceScope: "task_snapshot"`.

This is an executable Bot Profile → Mission Task → Operator dispatch path. The compiler chooses only active, exact capability/version matches and pins the chosen profile plus effective limits into the compiled plan digest. The durable task store enforces project-wide concurrency per bot profile version, even across separate Missions; execution time and output limits remain per task. Model-consuming task tools receive `modelCostBudget`, bot-scoped for assigned workers and Mission-scoped otherwise, backed by the same Mission Durable Object cost ledger. Model spend is cumulative per bot version within a Mission. The main Operator/Planner and SubNinja review calls remain on the Mission-wide budget. The dispatcher exposes only mapped dependency values plus provenance metadata; raw bot-to-bot messaging is not allowed. Production configuration and a successful live Mission proof remain separate requirements.

## Current implementation boundary

The operational self-model is injected into each agent run and journaled by digest. It describes actual registered tools, per-run capability filtering, mission execution readiness, configured read-only SubNinja specialists, configured task-worker profiles, budgets and recent receipt outcomes.

Task-worker execution now includes deterministic automatic selection, version-pinned per-bot limits, scoped model-cost reservations, independently verified dependency handoffs and a journal-linked source evidence digest. It does **not** create an independent persistent model loop per bot or a free-form bot chat bus. Engineering work continues through the existing isolated workspace, repository, terminal and verifier adapters. Production still requires exact Worker capability, executor and verifier configuration and a successful live Mission proof.


## Engineering Bot profile preset

`createEngineeringBotProfile()` provides a safe role template for repository engineering. It does not create permissions or register itself automatically. The owner supplies the exact capability IDs, versions and permission set already present in `MISSION_CAPABILITY_PROFILES_JSON` and the matching executor/verifier bindings.

The preset requires `maxRisk: write`, `workspaceScope: task_snapshot` and independent review. It defaults to one project-wide parallel task for this profile version, a 250,000-micro-USD per-Mission model ceiling, a three-minute task limit, twelve worker steps and a 64-KiB result cap. It can therefore use the existing repository/workspace inspection, isolated edit, terminal/test and Change Capsule paths only when those exact tools are configured. The Operator retains the final review and promotion authority.


The operational self-model is refreshed before every model turn with the current Mission plan, findings, next step, budget position and newly appended journal receipts. It remains descriptive context only and never grants permissions or overrides the trusted authorizer.
