# Verified Mission Task Execution

## Purpose

The mission DAG compiler already produces a deterministic, capability-checked plan. The existing scheduler supplies the bounded execution path that drives ready tasks through authorization, execution, independent verification and durable settlement.

It is an Operator capability, not a second job engine. The scheduler consumes the existing compiled plan and an adapter over the existing per-project storage boundary.

## Execution contract

```text
compiled plan
  -> derive readiness
  -> authorize task
  -> atomically claim task lease
  -> execute task with deterministic idempotency key
  -> bound and digest result
  -> independently verify exact result digest
  -> atomically settle claim
  -> release dependents only on digest-bound passed verification
```

The scheduler validates the compiled plan digest before it accesses task state. It never trusts a model-provided plan as compiled authority.

## Durable task store

`createDurableObjectMissionTaskStore` uses the existing per-project SQLite Durable Object storage API:

- State keys are scoped by project ID, mission ID and compiled plan digest.
- Claims are unique per task and carry an owner, claim ID and expiry.
- Claim creation and the global parallelism check occur in one `transactionSync`.
- Settlement requires the exact claim ID and a still-valid lease.
- New claims and renewals must expire strictly in the future and may extend no more than 20 minutes from the trusted observation time. This bounds stale or malformed lease inputs even when a caller is misconfigured; the scheduler's shorter task/deferred-run limits remain authoritative.
- A lease that expires before settlement is converted to `unknown`. Confirmed cancellation before dispatch is durably recorded as `cancelled`; uncertain in-flight effects remain `unknown`.
- Existing terminal or ambiguous task rows cannot be claimed again under the same plan digest.

The in-memory adapter is a reference/test path; it is not evidence of durable production settlement.

## Safety and correctness rules

1. **Authorization precedes claiming and execution.** A task requiring approval from its compiled capability profile, the selected tool's approval policy, or its external/destructive effects is held before a task lease is claimed. The scheduler treats the explicit `OWNER_APPROVAL_REQUIRED` result as an approval pause even when the compiled task itself did not carry `requiresApproval`. Other policy denials remain blocked, not mislabeled as approval requests.
2. **Parallelism is enforced by storage.** The compiled plan's maximum is checked atomically, not merely by one scheduler process.
3. **Dependencies require independent verification.** A completed task unlocks dependent work only if its independent passed verdict names the same SHA-256 digest that is recomputed from its stored result. Missing or changed evidence remains `needs_verification`, including legacy status-only records; it never becomes a new execution attempt. Runner settlements bind the canonical task projection separately from the original signed Runner result and receipt digests. The same frontier assessment governs both the durable continuation decision and the fresh Operator focus, so newly running, uncertain, unverified or approval-paused work cannot leak into `nextReadyTasks`. The focus includes a task-state digest, status counts, reasons and an explicit observation requirement; it is not a permission grant.
4. **Ambiguous outcomes fail closed.** Executor errors, timeouts and expired leases become `unknown`; no blind retry is attempted.
5. **Verifier failure is not success.** A failed verifier blocks downstream tasks. A missing verifier returns `needs_verification`. A transient `VERIFIER_UNAVAILABLE` can retry verification once within the existing task deadline and claim, against the same immutable output digest; it never re-executes the original task. Failed verdicts, digest mismatches, cancellation and expired deadlines do not trigger this retry. A persistent outage still requires verification recovery.
6. **Results are bounded and content-addressed.** Task output is a plain JSON object capped at 64 KiB and SHA-256 bound before verification.
7. **Plan identity is immutable.** Task rows are scoped by the compiled plan digest; a changed plan is a different execution identity.

## Verified dependency result handoff

Mission dependencies now carry data as well as ordering. A dependent task may declare bounded `context.inputBindings` entries:

```json
{
  "toolArguments": { "source": "placeholder" },
  "inputBindings": [
    {
      "fromTaskId": "inspect",
      "fromPath": "/summary",
      "toPath": "/source"
    }
  ]
}
```

- `fromTaskId` must be a direct member of the task's `dependsOn` list.
- `fromPath` and `toPath` are JSON Pointer paths. The source must exist in the upstream result and the destination must already exist in the downstream tool arguments; bindings replace values, they do not create arbitrary argument structure.
- Destination paths may not overlap. Prototype-related path segments and malformed escapes are rejected by the compiler.
- The scheduler supplies only direct dependency results explicitly referenced by `inputBindings`; each referenced task must be `completed`, its independent verifier must have returned `passed`, and its stored result must still match its SHA-256 digest. The aggregate dependency payload passed to one task is capped at 64 KiB.
- The dispatcher applies bindings to a copy of the declared arguments and then validates the fully resolved arguments against the exact trusted tool input schema. Independent verification receives that same resolved argument set, so a placeholder cannot be re-checked in place of the bound dependency result. The model cannot select another tool or expand its capability through a binding.
- A missing, unverified or digest-mismatched dependency result blocks the dependent task; it is never substituted with a guess or replayed.

This turns the existing Mission DAG into a real evidence-carrying pipeline: inspect → use verified findings → implement → verify, while preserving the same Mission identity, plan digest, leases, journal and approval gates.

## Runtime composition

`createNyaNinjaRuntime` exposes `runMissionTaskGraph` when trusted adapters are supplied:

- `missionTaskStore`: normally `createDurableObjectMissionTaskStore({ storage })`.
- `authorizeMissionTask`: checks the trusted capability profile and owner approval permit.
- `executeMissionTask`: dispatches to the already-authorized runner/executor. The scheduler supplies the exact `taskId`, `planDigest`, and per-claim `claimId` alongside the idempotency key, allowing a remote Runner job to carry the same immutable task identity.
- `verifyMissionTask`: evaluates the exact result digest independently.

The project composition and Commander chat dispatch paths are connected. Runner jobs now support an optional immutable Mission-task link (planDigest, taskId, claimId) that travels with every durable Runner outbox event. This closes identity correlation when an authorized dispatcher supplies that link; it does not yet mean the Mission scheduler automatically delegates arbitrary tasks to a deployed runner. `RepairCoordinator` owns the SQLite task store and exposes its task-store operations; `createProjectNyaNinjaRuntime` installs the remote adapter into the same Operator runtime. When all trusted bindings are configured, the Worker registers `mission_commit_plan` and `mission_execute_committed`. The latter calls `createCommanderMissionBridge`, which loads only the committed plan from the project Durable Object and runs it through the same runtime, registry dispatcher, durable task store and independent verifier. This is a conditional chat/Commander execution path, not a general production Runner Bridge executor.

These adapters are intentionally explicit. The scheduler itself does not create permissions, run shell commands, decide that a result is trustworthy, promote a candidate, or deploy a project.

## Source navigation and availability

Start with `src/core/mission-task-scheduler.mjs` for claims and verification gating, `src/core/mission-task-dispatcher.mjs` for dispatch, and `src/runner/runtime-factory.mjs` for conditional remote store composition. `src/runner/chat-runtime.mjs` contains the conditional Commander tool registration and passes Runner bindings into the runtime. Registration, configured execution authority, independent verifier availability and live settlement are separate checks. Inspect the actual environment and receipts before declaring the DAG operational. See [Mission Core integration map](mission-core-integration-map.md) for ownership and [Production Worker operations](../operations/production-worker.md) for release evidence.

## Observable events

The scheduler emits structured events for readiness, authorization holds, claim contention, task start, deferred Runner handoff, completion and unknown outcomes. Its callback is awaited before the scheduler advances. Commander projects bounded task transitions into the same Mission event stream as `mission.task_activity`, keyed by the immutable plan/task/claim identity; the Worker can also forward the events into Live Engineering. The shared runtime records bounded task events in its hash-chained RunJournal. Task state and result payloads remain in the per-project Durable Object task store. Mission activity events deliberately contain no raw task result or tool arguments and are operational history, not independent proof receipts.

## Same-Mission repair verification evidence

An owner-approved repair application creates `mission.repair_candidate_applied`
and `mission.repair_verification_required` in the same Mission. The reducer now
projects a bounded verification lifecycle rather than leaving this as a single
`awaiting_verification` flag:

- `mission.repair_verification_started` binds one attempt to the applied
  action digest, Change Capsule digest, exact source revision and immutable
  workspace snapshot digest.
- `mission.repair_check_recorded` records one of the required checks:
  `project_build`, `compiled_artifact_browser_run`, or
  `independent_verifier`. Every result is bound to the same action, capsule,
  attempt and source revision. A passed Browser Run must identify its artifact;
  a passed independent verifier must identify the verifier.
- `mission.repair_verification_completed` accepts `passed` only when all
  three checks are independently recorded as passed. Failed, unknown and
  not-run outcomes remain distinct. Duplicate checks, stale revisions,
  mismatched identities and false-green completion are rejected.
- The projection is reconstructed from the existing Mission event stream and
  is returned by the owner-permit status route. No second verification journal
  is introduced.

The chat runtime now resumes this lifecycle automatically on the next owner-authored
message in the same Mission. Before the model is asked to decide what to do, the
runtime checks the projected repair-verification state and, when it is awaiting
verification (or a previous attempt is stale), invokes the existing
`project_build` tool directly. That existing path builds the durable workspace
snapshot, captures the content-addressed artifact and runs Browser Run against
that exact artifact. The orchestrator records the build and Browser Run outcomes
as separate checks, then invokes the separately configured read-only verifier
bound to the `project_build` capability. It refuses to pass when the workspace
revision changed, the artifact is not tied to the repair revision, browser
inspection is inconclusive, or the independent verifier is absent or inconclusive.

A running attempt is not duplicated while its start timestamp is fresh. A stale
attempt may be retried with a new bounded attempt number and new snapshot digest.
This is resume-triggered orchestration inside the existing chat execution path;
it is not yet a continuously running background dispatcher or a Cloudflare alarm
that wakes independently of an owner-authored chat turn.

The durable evidence contract remains fail-closed. This is automatic on Mission
resume, not a continuously running background wakeup: if the owner never sends
another message, the Worker does not independently start this chat-runtime
orchestration. The project Durable Object alarm currently reconciles Runner
settlements and outbox delivery; it does not yet wake this repair verifier.

## Current maturity boundary

Implemented and locally tested:

- Deterministic bounded DAG scheduling.
- Concurrent independent task execution within the plan limit.
- Durable Object task state and claim leases.
- Atomic cross-instance parallelism enforcement.
- Owner-approval hold behavior.
- Exact claim-owner settlement.
- Independent verification gating.
- Unknown outcome quarantine and no-blind-replay behavior.
- Plan digest tamper rejection.

Current integration boundaries:

- **Commander chat dispatch is implemented conditionally.** It is enabled when the project is durable/owned and the reviewed workspace production bindings are available, or when all three trusted configuration surfaces are present: `MISSION_CAPABILITY_PROFILES_JSON` for server-side plan compilation, `MISSION_TOOL_BINDINGS_JSON` for executor bindings, and `MISSION_TASK_VERIFIER_BINDINGS_JSON` for separate read-only verifier bindings. Partial environment configuration stays fail-closed. The reviewed defaults bind `workspace.list`, `workspace.read`, `workspace.write`, `workspace.edit` and `repository.observe` to existing tools and independent re-read verifiers. They also bind `laboratory.checkout`, `laboratory.inspect`, `laboratory.construct`, `laboratory.verify`, `laboratory.export` and `laboratory.writeback_prepare` to the existing product-source checkout, execution computer and Repair Sandbox. Those Laboratory tools pin `Neuralwiz/nyaninja` to an exact commit, apply only authorized scoped replacements, and keep Studio as a bounded projection. Independent Mission verification reconstructs the candidate on the Repair Sandbox from a trusted commit archive and patch bound to the Git tree SHA; the constructor workspace is not authoritative. Committed Laboratory execution requires Mission, task, claim and lease identity. Laboratory receipts bind the existing execution identity, Mission lease, committed task and claim, repository revision, candidate and captured artifact digests. A successful Laboratory receipt is not Mission acceptance. Focused tests are not full verification. Chat keeps `workspace_list_files` as an array; Mission execution uses `mission_workspace_list`, which returns a revision-bound `{ files, count, revision }` record so the dispatcher and independent inventory verifier can settle the task. `repository.observe` uses `mission_repository_observe`, which requires an exact 40-character commit and returns a digest-bound GitHub observation. The adapter capability is `mission.repository.observe`, so ordinary chat keeps `github_inspect_public_source` and does not receive the digest-only Mission tool. `mission_verify_repository_observe` independently re-reads that commit through `github_inspect_public_source`. A successful inspect receipt is not task acceptance. The system must not substitute model-selected tools or a self-verifier. Runner bindings remain opt-in through `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON`. When that configuration is present and the three Mission JSON surfaces are absent, the reviewed production defaults merge those capabilities into the committed Mission catalog and bind them to the existing Runner executor. The Mission-facing dispatch tool cannot execute locally.
- **Approval identity is now shared.** The same canonical action (tool/version, exact arguments, project, mission, plan digest, task and capability) is used to create and consume an owner permit. Browser authorization receives the task's actual arguments. A tool-level approval requirement is surfaced as `awaiting_approval`, even if the plan profile did not independently mark that task as approval-required.
- **Commander approval is now a durable Mission transition.** When a committed task pauses, the bridge records `mission.approval_required` with the exact permit ID, action digest, task ID and plan digest, moving the Mission to `waiting_for_approval`. A later dispatch reads that event and the owner permit from the same project Durable Object. Pending permits remain paused; approved permits append `mission.approval_granted` and resume the same immutable compiled plan and task store; denied permits append `mission.approval_denied` and remain paused. The original task is not claimed or executed before approval. This makes the task-graph approval boundary durable across chat requests, but does not yet make the entire agent/browser process a persistent background worker or preserve a live browser process.
- **Pending approval identity is part of the Mission projection.** The reducer now projects the exact permit ID, task ID, action digest, plan digest, tool name and expiry from `mission.approval_required`. The Commander bridge reads this projection first instead of relying on a bounded recent-event scan; it retains an event-log fallback for older missions. Grant/deny transitions clear the pending projection, and a grant must match the exact projected permit. This improves recovery from long mission histories without creating another approval store.
- The standalone `/missions/:id/execution` control endpoint records a lifecycle event; it is not itself a task dispatcher. Actual task execution currently enters through the configured Commander chat bridge.
- The Runner Bridge has durable leases, workspace snapshots, signed receipts and immutable Mission task links. Deferred scheduler claims are retained and renewed by Runner heartbeats; terminal verification is reconciled back into the exact task claim by the project Durable Object alarm. The production task executor binding and a continuously provisioned Linux runner are not yet established.
- The verifier is a separately bound read-only tool in the current Worker registry, not a separately deployed verifier service with independent credentials/host.
- Task state is durable in the task store. Commander now appends bounded, idempotent task lifecycle transitions to the canonical Mission event stream, including claim, deferred Runner handoff, verified completion and unknown/block outcomes. Raw task results remain in the task store; a complete projection of signed Runner receipts and all lower-level tool evidence into Mission events is still incomplete.
- The chat request now renews its durable Mission Run Lease on a timer as well as on activity events, so long quiet model/tool calls do not appear abandoned while the HTTP request is still alive. This is lease liveness only: it does not persist the JavaScript agent process, detach it from the request, or guarantee recovery after Worker termination or client/request abort.
- The project runtime now stores versioned agent checkpoints in the same project's existing RepairCoordinator SQLite storage. A checkpoint is written only after a complete agent tool step has settled; it contains the bounded conversation/tool context, mission working memory, and next step, and is guarded by compare-and-swap versioning plus the exact goal digest. On a recovered invocation, the agent restores that safe boundary and the existing durable tool-idempotency records prevent a committed side effect from being replayed. A tool that was started but has no terminal result remains `unknown`/in-progress and is never blindly re-executed. Checkpoints have a strict 192 KiB payload ceiling; if context exceeds it, the current live run continues but emits `agent.checkpoint_unavailable` and does not claim crash recovery for that run.
- Checkpoints do not serialize a live model request or a running tool process. Recovery still requires a subsequent mission continuation/request; automatic background continuation, durable event replay to disconnected clients, and complete approval/handoff resume remain separate work.
- The Runner-to-Mission crash window is covered by durable settlement reconciliation. End-to-end pause/resume/cancel coordination across active runner processes remains incomplete.
- Artifact production, candidate promotion, rollback and deployment are separate workflows; task DAG completion alone does not authorize them.

The scheduler and conditional Commander bridge must not be reported as proof that the Runner Bridge, external verifier service, or full production lifecycle is deployed.


## Deferred Runner settlement

A trusted execution adapter may return a bounded deferred receipt with a Runner job ID. The request-scoped scheduler leaves that task in `running`, preserves its exact Mission claim, and does not invoke its synchronous verifier or unlock dependent tasks.

Runner heartbeats renew that exact task lease in the same project Durable Object. When the independent Runner verifier completes, the coordinator settles the original task using the immutable `missionId/projectId/planDigest/taskId/claimId` tuple. A passed Runner verification records the candidate as completed with Mission verification `not_run` and reason `RUNNER_SETTLEMENT_AWAITING_MISSION_VERIFICATION`. Dependents stay blocked until `mission_verify_runner_settlement` re-reads the job and accepts the committed goal, claim, write scope, evaluator and artifact identity. A failed Runner verification blocks dependents; `needs_human`, expired leases, and claim mismatches remain quarantined.

This implements the durable lifecycle contract, not an assertion that all Commander tasks are already dispatched to a provisioned Runner. The trusted capability/tool binding that enqueues a Runner job with the exact `missionTask` tuple remains an explicit integration requirement.


## Runner-to-Mission settlement recovery

Runner terminal state and Mission task settlement are separate durable writes. The project Durable Object now reconciles that boundary from the Runner job's immutable task link. Its alarm scans terminal Runner jobs, confirms the exact task is still running under the same claim, and idempotently settles it from the stored independent-verifier result and signed receipt digests. If the Runner outcome is unresolved or requires a human, the task is quarantined as `unknown`; expired or replaced claims are never overwritten.

The projection is deliberately strict: only `completed + passed` and `failed + failed` Runner/verifier pairs are definitive, and both require a valid result digest, signed receipt digest, verifier identity, evaluator digest, evidence digest and terminal timestamp. A Mission-linked passed pair settles the task as completed with verification `not_run` until the committed-task verifier accepts the original requirements. Cancelled, needs-human, not-run, missing or contradictory evidence remains `unknown`; it cannot unlock dependent tasks.

The alarm is armed before Runner lifecycle mutations, so a crash after the Runner verification commit but before task settlement leaves a durable retry. This closes the previously documented crash window without adding a second queue or evidence store. After the exact task claim is settled, the same reconciliation pass appends an idempotent `mission.task_activity` event carrying the Runner job ID, result/receipt digests and independent verifier evidence summary. If the alarm crashes between task settlement and Mission projection, the next pass recognizes the exact settled claim and retries only the event projection; it never re-executes the Runner job.

## Worker API boundary

The HTTP Worker entrypoint is in `src/runner/worker.mjs`; the allowlisted environment projection is in `worker-environment.mjs`. Artifact preview URLs, Browser Run inspection code, inspection summaries, playable-artifact event validation, and build-event/SSE status projection are isolated in `artifact-browser-contract.mjs`. Chat composition is in `chat-runtime.mjs`; preview and artifact HTTP are in `project-preview-http.mjs`. `worker-api.mjs` re-exports the named public contracts for compatibility while callers and tests migrate. Keep this boundary about routing and composition: it must not authorize execution, mutate workspace state, or settle a Mission. Chat still enters through `handleXaiChat`. Durable continuation of a committed Mission runs remaining tasks without replaying chat.

## Adaptive concurrency budget

The compiled plan's maxParallelism remains the immutable hard ceiling. The scheduler may receive an optional trusted getConcurrencyBudget adapter from runtime composition. It is called before each dispatch wave with the Mission identity, plan ceiling, active task count and task count. Its result may be an integer or an object containing maxParallelism and source; the live value must be an integer from 1 through 4 and is clamped to the compiled ceiling.

The effective budget is used both to select the dispatch batch and in the atomic durable task claim. Capacity may therefore be lowered between waves without changing the compiled plan digest or task identity. If the capacity provider errors or returns invalid data, the scheduler falls back to one worker and emits mission.concurrency_budget_unavailable; it never interprets missing telemetry as unlimited capacity. A valid zero-slot budget pauses dispatch with status in_progress and reason NO_EXECUTION_CAPACITY rather than incorrectly reporting a stalled or failed Mission. Each decision emits a bounded mission.concurrency_budget event. This adapter is trusted runtime infrastructure, not model-authored task input. Deployments must supply a consistent project/runner capacity view across scheduler instances; the durable claim store remains the final enforcement boundary.

The first version deliberately treats capacity as a conservative integer supplied by the runtime. CPU, memory, runner slots and model/API quotas should be combined by the provider using live telemetry; the scheduler does not invent resource measurements or claim that a local task budget is a global distributed lock.


The shared runtime accepts a trusted getMissionConcurrencyTelemetry provider. The project chat composition now wires that provider to its project-scoped NyaNinjaExecutionAgent. The agent reads the live Linux cgroup CPU quota, cgroup memory headroom (or MemAvailable fallback), runnable/blocked process count, CPU and memory PSI pressure, and active background terminal jobs. Optional PSI fields may be `null` or omitted when `/proc/pressure/*` is unavailable; that absence is treated as unmeasured pressure, not invalid telemetry. Present PSI values must still be finite numbers in `[0, 1]`. The runtime derives a cap from CPU slots minus active CPU processes, memory headroom divided by a conservative 512 MiB per-task estimate, and available terminal runner slots. CPU or memory pressure at 90% or higher limits the wave to one worker. A zero slot result pauses the Mission without claiming work. When the capacity provider errors, `mission.concurrency_budget_unavailable` journal receipts retain the bounded `error` and `code`. The probe ensures the project container is running before reading it; this intentionally makes execution capacity observable at the cost of starting the project computer when a durable Mission first schedules work. Model/API quota slots are not yet measured by this adapter and must be added as separate trusted signals; the compiled plan remains the hard ceiling and the durable task claim remains authoritative.
