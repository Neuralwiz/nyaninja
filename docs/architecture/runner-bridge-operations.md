# Runner Bridge: operational contract and readiness

Audit date: 2026-12-16

This document describes what is present in the repository and what must be proven before calling the independent Runner operational in production. It deliberately separates the control plane, the runner process, and production provisioning.

## 1. One execution lineage

The intended path is:

`Mission plan → Policy authorization → durable task claim → Runner Bridge queue → Linux/Bubblewrap runner → immutable candidate artifact → signed result receipt → independent verifier → Mission task settlement`

There is one Mission/task store. Runner Bridge is the queue, lease and receipt adapter; it is not a second planner or a second task engine.

## 2. Components and responsibilities

| Component | Source | Responsibility |
|---|---|---|
| Worker API | `src/runner/worker-api.mjs` | Authenticated pairing, device management, enqueue, claim, snapshot, artifact, heartbeat, result and verifier routes |
| Project coordinator | `src/runner/repair-coordinator.mjs` | One project-scoped Durable Object; composes runner queue, device store, Mission task store, Mission run fence, artifact store and reconciliation alarm |
| Runner Bridge | `src/runner/runner-bridge.mjs` | CAS-backed job state, bounded lease attempts, mission-generation fences, signed result receipts, verifier transitions and recovery projection |
| Runner device identity | `src/runner/durable-object-runner-device-store.mjs` | One-time pairing, credential digest storage, authentication, rotation and revocation |
| Runner process | `src/runner/runner-agent.mjs` and `scripts/runner-agent.mjs` | Polls for jobs, materializes the exact workspace snapshot, runs the configured evaluator through Bubblewrap, captures the candidate and submits a result |
| Candidate artifact store | `src/runner/durable-object-runner-artifact-store.mjs` | Stores immutable candidate files bound to job, Mission task, source commit and input snapshot |
| Settlement recovery | `src/runner/runner-mission-settlement.mjs` | Reconciles terminal Runner jobs into Mission task state and append-only Mission evidence |
| Verifier | Worker verifier routes + configured verifier profiles | Independently reads the exact candidate and records a separate verification result |

The project-scoped `NyaNinjaExecutionAgent` container is used by chat terminal/build/browser tools. It is not the independent Runner Bridge process and must not be reported as one.

## 3. Pairing and credentials

1. An operator creates a pairing code through `POST /v1/projects/{projectId}/runner/pairings`.
2. The Linux runner pairs through `POST /v1/projects/{projectId}/runner/pair`. The code is high entropy, short-lived, project-bound and single-use.
3. The coordinator stores only the device credential digest. The raw credential is returned once to the pairing client.
4. Runner API calls identify the runner and present its credential. Revocation and credential rotation are operator actions.
5. Operator, runner and verifier credentials are separate trust domains; configured credentials must be unique.

The pairing store currently supports Linux and the `source-repair` capability. Do not infer broader platform or task-kind support.

## 4. Job lifecycle

- The operator enqueues a task only while its Mission run fence is current.
- The Runner claims a compatible queued job. Claiming is compare-and-swap protected and issues a short-lived lease capability.
- Snapshot reads, artifact uploads, heartbeats and result submission require the runner identity and current lease token.
- The runner executes only the evaluator and write paths carried by the immutable job. The production CLI refuses non-Linux hosts and has no host-execution fallback.
- A successful or failed Mission-task execution uploads a candidate snapshot; the result receipt binds the input source commit, evaluator, snapshot and candidate digest.
- The verifier must be independent from the runner. A passing result requires the expected signed receipt and verification evidence.
- Expired, stale-generation or ambiguous execution outcomes are quarantined as `needs_reconciliation` / `unknown`; they are not blindly replayed.
- A Durable Object alarm reconciles expired leases, task settlement and the append-only Mission outbox. Cursor advancement is held when evidence projection is pending.

## 5. What the repository does and does not prove

### Present in source

- Authenticated runner pairing and device lifecycle.
- Project-scoped durable queue and lease/CAS transitions.
- Mission-generation fencing.
- Immutable workspace snapshot and candidate artifact binding.
- Signed Runner result receipts.
- Separate verifier identity and optional verifier execution attestation.
- Heartbeat, expiry recovery, durable reconciliation alarm and Mission settlement.
- A Linux/Bubblewrap runner CLI and polling loop.

### Not established by source or CI alone

- That a continuously running independent Runner process is provisioned in production.
- That production has a paired, active runner device with a recent `lastSeenAt`.
- That a production job has been claimed, executed, uploaded, independently verified and settled end to end.
- That the chat's Cloudflare execution container is the independent Runner. It is not.

The current Wrangler configuration binds the Worker to the project coordinator, chat execution agent and repair sandbox. It does not define a separate always-on Runner Agent service. The repository has a CLI for operating that process, but no repository-defined always-on runner deployment manifest/workflow was found in this audit.

## 6. Production readiness checklist

Do not mark the independent Runner as production-operational until all of these are evidenced:

- [ ] Runner credential is provisioned outside source control and separated from operator/verifier credentials.
- [ ] A Linux host with Bubblewrap runs the versioned runner CLI with the intended project and supported kinds.
- [ ] The coordinator lists the paired device as active and its `lastSeenAt` advances during polling.
- [ ] A controlled Mission task is enqueued and claimed by that device.
- [ ] The runner reads the exact snapshot and produces a candidate artifact bound to that snapshot.
- [ ] The result receipt is accepted and a different verifier identity reads the exact artifact.
- [ ] Verification and Mission settlement are visible in the same Mission evidence lineage.
- [ ] A forced interruption is recovered as unknown/reconciliation without duplicate side effects.

## 7. Operating rules

- Never equate a configured Durable Object binding with a running Runner process.
- Never equate `lastSeenAt` with a successful job execution.
- Never equate a runner result with independent verification.
- Never retry a timed-out or expired side effect unless the exact outcome is proven safe.
- Report source status, CI status, runner-process status and production end-to-end status separately.
- Keep the existing Mission, coordinator and evidence stores; do not introduce a parallel agent platform to solve provisioning.

## 8. Next engineering step

The next step is not another planner layer. It is a controlled production provisioning and health contract for the existing Runner CLI: documented host requirements, credential bootstrap, process supervision, version reporting, liveness/heartbeat visibility, graceful shutdown, and a single end-to-end canary job with independent verification. Provisioning must be explicit and separately approved; it must not be inferred from this repository audit.
