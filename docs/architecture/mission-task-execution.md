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

1. **Authorization precedes claiming and execution.** A task whose trusted capability profile requires owner approval is held unless the authorization adapter explicitly returns both `allowed: true` and `approved: true`.
2. **Parallelism is enforced by storage.** The compiled plan's maximum is checked atomically, not merely by one scheduler process.
3. **Dependencies require independent verification.** `completed` without `verification.status = passed` does not unlock dependent work.
4. **Ambiguous outcomes fail closed.** Executor errors, timeouts and expired leases become `unknown`; no blind retry is attempted.
5. **Verifier failure is not success.** A failed verifier blocks downstream tasks. A missing verifier returns `needs_verification`.
6. **Results are bounded and content-addressed.** Task output is a plain JSON object capped at 64 KiB and SHA-256 bound before verification.
7. **Plan identity is immutable.** Task rows are scoped by the compiled plan digest; a changed plan is a different execution identity.

## Runtime composition

`createNyaNinjaRuntime` exposes `runMissionTaskGraph` when trusted adapters are supplied:

- `missionTaskStore`: normally `createDurableObjectMissionTaskStore({ storage })`.
- `authorizeMissionTask`: checks the trusted capability profile and owner approval permit.
- `executeMissionTask`: dispatches to the already-authorized runner/executor.
- `verifyMissionTask`: evaluates the exact result digest independently.

The project composition path is connected: `RepairCoordinator` owns the SQLite adapter and exposes its three task-store operations; `createProjectNyaNinjaRuntime` installs the remote adapter into the same Operator runtime. This is durable storage wiring, not yet a Worker route that dispatches arbitrary Commander task graphs.

These adapters are intentionally explicit. The scheduler itself does not create permissions, run shell commands, decide that a result is trustworthy, promote a candidate, or deploy a project.

## Observable events

The scheduler emits structured events for readiness, authorization holds, claim contention, task start, task completion and unknown outcomes. A caller can forward these into the existing Live Engineering stream. They are operational events, not proof receipts.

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

Not yet implemented by this slice:

- Worker/Commander dispatch wiring for arbitrary missions.
- Production task executor binding to the provisioned Linux runner.
- A deployed independent verifier service.
- Durable task event projection into the Mission event stream.
- End-to-end mission pause/resume/cancel coordination across active runner processes.
- Artifact production, promotion, rollback or deployment.

The existence of this scheduler must not be reported as proof that these later capabilities are deployed.
