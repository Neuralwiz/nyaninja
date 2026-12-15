# Mission Supervisor Policy Kernel

## Purpose
The Mission Supervisor is a deterministic, read-only decision kernel for long-horizon continuation. It does not create another scheduler, queue, journal, project registry, memory store or agent runtime. It evaluates the current Mission projection and the existing durable task-store state, then returns one bounded recommendation to the existing execution path.

## Decision contract
`decideMissionContinuation` returns a versioned decision:
- `continue`: bounded ready task IDs, immutable plan digest and exact live run fence;
- `verify`: task-level verification is missing, or all tasks are verified and Mission finalization is required;
- `wait`: active worker leases, owner input or owner approval are outstanding;
- `replan`: definitive failed/blocked tasks require a newly reviewed plan;
- `stop`: terminal state, stale generation, expired lease, ambiguous outcome, corrupt plan/state, exhausted budget or stalled graph.

The kernel validates the committed plan digest and project/Mission identity. It checks the current lease against the caller's expected run ID, attempt ID and generation. A stale or expired lease can never produce a dispatchable decision.

## Safety invariants
1. No side effects: this module never dispatches, writes Mission events, consumes permits or invokes tools.
2. Generation fence: a `continue` result carries the exact lease fence and plan digest. The execution adapter must re-read/assert that fence immediately before claiming and executing work.
3. No blind replay: task state `unknown` stops continuation. It is not treated as failed or pending.
4. Verification before dependency release: completed without `verification.status = passed` routes to verification, never to a dependent task.
5. Approval pause: waiting-for-approval and pending approval state cannot produce work.
6. Bounded continuation: remaining budget and continuation count must be persisted across wakeups; they must not reset per alarm.
7. Deterministic policy: model-generated reasoning may propose a replan, but this kernel and existing policy/permit stores decide what is eligible.

## Integration boundary
This policy kernel is intentionally separate from the Durable Object alarm. Source inspection confirms three distinct responsibilities:

- `RepairCoordinator.alarm()` reconciles Runner leases, settles the existing Mission task claim, projects the signed Runner result into the Mission event journal, and flushes the Runner outbox. It does not launch model work.
- `NyaNinjaChatRunHost` owns the live chat stream. Its `/start` path is owner-message initiated; `/live` only subscribes, and its alarm is a watchdog/retention mechanism. It deliberately does not relaunch a model after a host reset.
- `createNyaNinjaRuntime()` exposes `runMissionTaskGraph`, but the production runtime and its trusted tool/verifier/Runner adapters are currently assembled inside `runNyaNinjaChat()` in `worker-api.mjs`. They are not yet exposed as a durable, independently callable continuation adapter.

The `CHAT_RUN_HOST` Durable Object namespace is already bound in the Worker, but there is no internal continuation endpoint today. Do not solve this by replaying the public `/start` request, reconstructing the original chat POST, or sending the original user prompt back through the model. That would cross the owner-message boundary and could spend credits or repeat unrelated reasoning.

The next implementation slice must extract/reuse the existing production runtime construction as a trusted continuation adapter. It should accept only a bounded envelope referencing the committed Mission plan, exact live run fence, existing task-store state, and the exact settled Runner job/claim/receipt identity. It must load the committed plan and durable task states itself; callers must not supply tool arguments, chat history, credentials, capabilities, or arbitrary request bodies. The adapter then calls the existing `runMissionTaskGraph` with the same stores and policy adapters, after rechecking the fence and budget. Any `unknown` task state, missing/legacy-unverified checkpoint, missing verifier, pending approval, or stale fence fails closed.

Cloudflare alarms are at-least-once, so the continuation intent/claim must be idempotent and generation-bound. Required crash-window tests include settlement-before-projection, projection-before-intent, intent-before-claim, duplicate alarm, host restart after claim, stale generation, budget exhaustion, and a crash after a tool side effect but before its receipt is committed.

## Not claimed
- This module does not autonomously invoke a model or dispatch tasks.
- It does not independently verify task results.
- It does not grant capabilities or bypass owner approval.
- It does not promote a candidate plan or deploy production code.
