# Verified Mission Task Execution

## Purpose

The mission DAG compiler already produces a deterministic, capability-checked plan. This module supplies the missing bounded scheduler that drives ready tasks through authorization, execution, independent verification and durable settlement.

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
  -> release dependents only on verification.status = passed
```

The scheduler validates the compiled plan digest before it accesses task state. It never trusts a model-provided plan as compiled authority.

## Durable task store

`createDurableObjectMissionTaskStore` uses the existing per-project SQLite Durable Object storage API:

- State keys are scoped by project ID, mission ID and compiled plan digest.
- Claims are unique per task and carry an owner, claim ID and expiry.
- Claim creation and the global parallelism check occur in one `transactionSync`.
- Settlement requires the exact claim ID and a still-valid lease.
- A lease that expires before settlement is converted to `unknown`.
- Existing terminal or ambiguous task rows cannot be claimed again under the same plan digest.

The in-memory adapter exists only for deterministic tests and local simulations.

## Safety and correctness rules

1. **Authorization precedes claiming and execution.** A task requiring approval from its compiled capability profile, the selected tool's approval policy, or its external/destructive effects is held before a task lease is claimed. The scheduler treats the explicit `OWNER_APPROVAL_REQUIRED` result as an approval pause even when the compiled task itself did not carry `requiresApproval`. Other policy denials remain blocked, not mislabeled as approval requests.
2. **Parallelism is enforced by storage.** The compiled plan's maximum is checked atomically, not merely by one scheduler process.
3. **Dependencies require independent verification.** `completed` without `verification.status = passed` does not unlock dependent work.
4. **Ambiguous outcomes fail closed.** Executor errors, timeouts and expired leases become `unknown`; no blind retry is attempted.
5. **Verifier failure is not success.** A failed verifier blocks downstream tasks. A missing verifier returns `needs_verification`.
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
- The dispatcher applies bindings to a copy of the declared arguments and then validates the fully resolved arguments against the exact trusted tool input schema. The model cannot select another tool or expand its capability through a binding.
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

## Immutable recovery envelope

The scheduler now creates one `nyaninja/mission-recovery-envelope/v1` for every authorized task before it claims the durable lease. The envelope binds:

- project, Mission, immutable compiled-plan digest and task ID;
- exact worker ID/version (or an explicit unassigned worker);
- exact capability ID/version;
- the trusted executor binding: tool name/version, capability binding, worker assignment and a digest of the tool input/output contracts, risk, effects and capabilities;
- a deterministic idempotency key derived from the complete identity.

The per-claim `claimId` remains separate: it identifies one lease/attempt, while the envelope and idempotency key identify the logical operation across process restarts. A tool/executor version or contract change produces a new identity and cannot silently inherit the old operation key.

The same envelope is passed to the executor and independent verifier, persisted in the existing task row, and preserved when a lease expires or a settlement is rejected. Unknown outcomes therefore retain the exact plan/worker/capability/executor identity needed for later reconciliation. Existing task rows without an envelope remain readable for backwards compatibility; newly scheduled work always carries one.

This is identity and provenance plumbing, not permission to replay. Expired leases and ambiguous external side effects remain `unknown`; the envelope is evidence for reconciliation, never authorization to execute again. The current task store still requires an explicit reconciliation outcome before any future design may safely settle an unknown task.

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

- **Commander chat dispatch is implemented conditionally.** It is enabled only when the project is durable/owned and all three trusted configuration surfaces are present: `MISSION_CAPABILITY_PROFILES_JSON` for server-side plan compilation, `MISSION_TOOL_BINDINGS_JSON` for executor bindings, and `MISSION_TASK_VERIFIER_BINDINGS_JSON` for separate read-only verifier bindings. Missing bindings keep the Commander plan/execute tools unavailable; the system must not silently substitute model-selected tools or a self-verifier.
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

Runner heartbeats renew that exact task lease in the same project Durable Object. When the independent Runner verifier completes, the coordinator settles the original task using the immutable `missionId/projectId/planDigest/taskId/claimId` tuple. A passed verification unlocks dependents; a failed verification blocks them; `needs_human`, expired leases, and claim mismatches remain quarantined.

This implements the durable lifecycle contract, not an assertion that all Commander tasks are already dispatched to a provisioned Runner. The trusted capability/tool binding that enqueues a Runner job with the exact `missionTask` tuple remains an explicit integration requirement.


## Runner-to-Mission settlement recovery

Runner terminal state and Mission task settlement are separate durable writes. The project Durable Object now reconciles that boundary from the Runner job's immutable task link. Its alarm scans terminal Runner jobs, confirms the exact task is still running under the same claim, and idempotently settles it from the stored independent-verifier result and signed receipt digests. If the Runner outcome is unresolved or requires a human, the task is quarantined as `unknown`; expired or replaced claims are never overwritten.

The projection is deliberately strict: only `completed + passed` and `failed + failed` Runner/verifier pairs are definitive, and both require a valid result digest, signed receipt digest, verifier identity, evaluator digest, evidence digest and terminal timestamp. Cancelled, needs-human, not-run, missing or contradictory evidence remains `unknown`; it cannot unlock dependent tasks.

The alarm is armed before Runner lifecycle mutations, so a crash after the Runner verification commit but before task settlement leaves a durable retry. This closes the previously documented crash window without adding a second queue or evidence store. After the exact task claim is settled, the same reconciliation pass appends an idempotent `mission.task_activity` event carrying the Runner job ID, result/receipt digests and independent verifier evidence summary. If the alarm crashes between task settlement and Mission projection, the next pass recognizes the exact settled claim and retries only the event projection; it never re-executes the Runner job.


## Bot orchestration, limits and provenance handoff

The Operator now compiles worker assignment into the existing Mission plan rather than starting a second bot runtime:

- If `worker` is omitted, the trusted compiler deterministically chooses the least-privileged active Bot Profile that matches the exact capability version, task risk and permission set. An explicit `worker: { id, version }` pins a version; `worker: null` opts out.
- Each assigned task carries immutable effective limits in the plan digest: `maxParallelTasks`, `maxModelCostMicroUsd`, `maxExecutionMs`, `maxSteps` and `maxOutputBytes`. Legacy profiles receive conservative defaults; explicit limits are profile-version data.
- The scheduler selects no more than the assigned bot's parallel-task limit within the current Mission. A project-scoped durable claim index repeats that check atomically across all Missions for the same bot profile version. Execution timeout and output-size limits are enforced by the scheduler.
- The existing Mission cost ledger preserves the overall Mission ceiling and separately tracks each bot ID/version ceiling. Every task tool that calls a model must reserve and settle via `executionContext.modelCostBudget`. It is automatically bot-scoped for assigned workers and Mission-scoped for unassigned Operator tasks; unknown/expired reservations are charged conservatively. The Operator planner and SubNinja review calls remain on the Mission-wide budget.
- A downstream task receives only explicitly mapped dependency values. Its worker context includes a structured provenance envelope with source task, bot/capability versions, result digest, verification digest, source evidence digest and, when available, the source RunJournal receipt hash. The Mission event stream records the same handoff metadata without copying raw result contents.
- The independent verifier remains separate from the executor. Only a completed result with a matching digest and `verification.status === 'passed'` can be handed downstream.

This is a bounded task-worker model, not an independent persistent model loop per bot and not a free-form bot chat bus. The Operator remains the only planner, policy authority, dispatcher, journal owner and final decision-maker. A live production Mission with exact configured bindings is still required before claiming operational proof.


## Unknown-task reconciliation contract

A recovery envelope is identity, not permission to replay. The existing Durable Object task store now exposes one atomic reconciliation transition for an unknown row. It compares the exact project/Mission/plan/task identity and the persisted envelope digest inside the storage transaction; a stale plan, changed executor, changed verifier, or competing resolution cannot settle the row.

The verifier binding is pinned in the envelope as an ID, version and evaluator digest. It is deliberately excluded from the logical operation's idempotency-key derivation: upgrading a verifier must not mint a new external operation key. The full envelope digest still includes the verifier binding, so a verifier change cannot silently reconcile an older task.

A trusted read-only verifier tool may register an optional reconcile(input, context) adapter. It receives the exact recovery envelope and the original operation idempotency key, and must inspect the provider/system that owns the side effect. Its bounded evidence contract is:

- outcome completed with observedStatus committed, authoritative true, a provider evidence digest and the recovered result. The ordinary independent verifier is then run again against that result. Only a matching digest and passed verification may atomically settle the task as completed.
- outcome not_executed with observedStatus absent, authoritative true, the exact original operation key and a provider evidence digest. The Durable Object may move the task to pending; a new claim may execute it only with the same recovery envelope and idempotency key, a distinct claim ID, the same owner and the same worker identity. Reconciled retries are bounded to two.
- outcome unknown or contradictory/non-authoritative evidence. The task remains unknown; no dependency is released and no execution is authorized.

The proof digest binds the outcome, envelope digest, operation key, verifier identity, recovered result digest and verification digest, a bounded provider-evidence summary and observation time. Only the source label, exact operation key, observed status, authoritative flag and provider evidence digest are persisted; raw provider responses remain with the provider/inspector and are not copied into Mission task state or chat. The Durable Object validates that proof and the verifier identity pinned in the envelope before changing state. Reconciliation events are projected into the existing Mission journal/event stream.

This is the generic safe contract, not a claim that every external tool already has a provider-specific inspector. Tools without an independent reconcile adapter remain quarantined. Legacy envelopes without a pinned verifier also remain quarantined rather than being upgraded by assumption. A deployed crash test must still demonstrate the full executor → provider inspection → independent verification → Durable Object settlement path before production-readiness claims.
