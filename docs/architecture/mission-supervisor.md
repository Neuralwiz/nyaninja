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
This policy kernel is intentionally separate from the Durable Object alarm. `RepairCoordinator.alarm()` currently reconciles Runner leases, task settlement and the Runner outbox. The next integration step must persist a continuation intent in the same project Durable Object and use a durable wakeup/dispatch adapter. It must not pretend that alarm-driven reconciliation alone executes the next Mission task.

Cloudflare alarms are at-least-once, so future continuation intent must be idempotent and generation-bound. Required crash-window tests include settlement-before-projection, projection-before-intent, duplicate alarm, stale generation and budget exhaustion.

## Not claimed
- This module does not autonomously invoke a model or dispatch tasks.
- It does not independently verify task results.
- It does not grant capabilities or bypass owner approval.
- It does not promote a candidate plan or deploy production code.
