# Runner Fabric and Bridge

## Decision

NyaNinja owns the job contract, authorization, idempotency, durable state, evidence binding and independent verification. Execution providers are replaceable adapters. GitHub Actions is optional CI, not the repair execution control plane.

The implementation is a provider-neutral Runner Bridge contract with a SQLite-backed Durable Object store. A standalone Linux runner process can claim jobs, retrieve the lease-bound immutable snapshot, materialize it, execute the pinned Node evaluator command inside Bubblewrap, and submit a receipt-bound result. The process is executable but is not yet provisioned or deployed.

## Lifecycle

`queued -> running -> result_submitted -> verifying -> completed | failed | needs_reconciliation`

- Enqueue is idempotent: the same idempotency key and payload returns the same job; a changed payload under that key is rejected.
- Mission task jobs can carry an immutable planDigest/taskId/claimId link. The link is included in the idempotency digest and every outbox event, so runner activity can be reconciled to the exact committed task and scheduler lease rather than merely to a chat run.
- Claim is atomic through a versioned compare-and-swap store operation.
- A claim returns a random job-scoped bearer capability. Only its SHA-256 digest is persisted.
- The capability is bound to one job, runner identity, source commit, evaluator digest, write roots and lease expiry.
- Heartbeats extend a live lease. Expired work can be claimed again within a bounded attempt budget.
- Results must bind the original source commit and pinned evaluator, exact argv, execution timestamps and artifact/log digests. A timeout or output-limit termination is recorded as `unknown`, never converted into a normal failed result solely from a possibly misleading exit code.
- The bridge signs an immutable receipt over the accepted result. This proves the bridge accepted those bytes; it does not prove that the runner told the truth or that the code is safe.
- A distinct verifier identity must evaluate the returned artifact. The runner cannot verify its own work.
- A pass requires a completed zero-exit runner result, a candidate artifact digest, the pinned evaluator digest and an independent verifier evidence digest.

## Store contract

A production store adapter must provide:

- `get(key)`
- `list(prefix)`
- `putIfAbsent(key, value)` with atomic create-if-absent semantics
- `compareAndSwap(key, expectedVersion, value)` with atomic version checking

The in-memory adapter exists only for tests/local development. `src/runner/durable-object-store.mjs` now adapts SQLite-backed Durable Object synchronous KV storage to this contract, using `transactionSync` for atomic create-if-absent and compare-and-swap. It is an adapter, not a deployed Durable Object class or endpoint. A Cloudflare Durable Object should be the authoritative per-project/job coordinator; Queue messages should be wake-up hints, not the source of truth. Persist job state and artifact references outside ephemeral runners.

## Security boundary

- No GitHub token, model-provider secret, Cloudflare API token or other ambient credential is included in a job.
- The runner receives only the short-lived job capability and bounded job specification.
- The capability is a bearer secret: protect it in transit, never log it, and revoke it by expiring/replacing the lease.
- The write allowlist is validated against the repository's protected-path policy before enqueue.
- Candidate code, runner output and artifact metadata are untrusted.
- The runner receipt is a provenance/integrity record, not an independent execution attestation.
- The independent verifier must run outside the candidate's control and should use a separate ephemeral environment and frozen evaluator.
- The runner process uses the existing Bubblewrap executor: network namespace isolation, read-only snapshot, empty allowlisted environment, resource limits and a hard timeout. A runner deployment still needs host provisioning and secret configuration.

## Cost and deployment reality

Cloudflare Queues and Workers can coordinate low-volume work on free allowances, but they do not provide free unlimited CPU, containers or isolated build machines. A real runner still consumes compute somewhere. A private runner can be added later without changing this contract; do not install it as a host-level executor for untrusted candidate code. GitHub Actions remains useful for repository CI, especially while this repository is public, but it is not required by the Runner Bridge API.

## Cloudflare control-plane slice

`wrangler.jsonc` now defines a standalone Worker with a SQLite-backed `RepairCoordinator` Durable Object per project. `src/runner/worker-api.mjs` exposes authenticated operator, runner and verifier routes with separate pre-provisioned credentials, bounded JSON bodies, opaque job IDs and `no-store` responses. The Durable Object uses the existing `createRunnerBridge` and `createDurableObjectRunnerStore`; it does not add another job state machine. Local runner pairing is now wired to the same per-project SQLite transaction boundary through `createDurableObjectRunnerDeviceStore`: one-time pairing codes are consumed atomically, only credential digests are persisted, authenticated runner requests refresh `lastSeenAt`, and owner rotation/revocation invalidates prior credentials. This closes the gap between the HTTP pairing/authentication routes and their durable implementation. See [Repair Control Plane](repair-control-plane.md) for the endpoint and secret contract.

The Worker control-plane code and Mission settlement reconciliation are implemented, but deployment is not established by repository tests. No provisioned runner process, artifact transport, independently hosted verifier runtime or real-project repair is implied by the HTTP API.

## Not yet implemented

- Provisioned/deployed Cloudflare Worker secrets and live DO migration verification.
- Runner process/container lifecycle and resource limits.
- Artifact upload/download service with digest verification.
- Network-egress enforcement and secret isolation at the compute boundary.
- Independent verifier service/worker and real end-to-end project repair.
- Automatic delegation of arbitrary Commander task capabilities to the Runner Bridge. The Mission scheduler can preserve a deferred Runner claim and reconcile its exact task link, but this requires an explicitly configured executor binding that enqueues a Runner job with the immutable planDigest/taskId/claimId tuple.

Until those exist, this capability must not be reported as production execution or autonomous repair.
