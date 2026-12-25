# Runner Fabric and Bridge

## Decision

NyaNinja owns the job contract, authorization, idempotency, durable state, evidence binding and independent verification. Execution providers are replaceable adapters. GitHub Actions is optional CI, not the repair execution control plane.

The implementation is a provider-neutral Runner Bridge contract with a SQLite-backed Durable Object store. A standalone Linux runner process can claim jobs, retrieve the lease-bound immutable snapshot, materialize it, execute the pinned Node evaluator command inside Bubblewrap, and submit a receipt-bound result. The process is executable but is not yet provisioned or deployed. Committed Mission engineering for repositories that exceed Studio limits uses the existing cloud-native Laboratory bindings; that path does not claim Runner jobs and does not replace this fabric.

## Lifecycle

`queued -> running -> result_submitted -> verifying -> completed | failed | needs_reconciliation`

- Enqueue is idempotent: the same idempotency key and payload returns the same job; a changed payload under that key is rejected.
- Mission task jobs can carry an immutable planDigest/taskId/claimId link. The link is included in the idempotency digest and every outbox event, so runner activity can be reconciled to the exact committed task and scheduler lease rather than merely to a chat run.
- Claim is atomic through a versioned compare-and-swap store operation.
- A claim returns a random job-scoped bearer capability. Only its SHA-256 digest is persisted.
- The capability is bound to one job, runner identity, source commit, evaluator digest, write roots and lease expiry.
- Heartbeats extend a live lease. Expired work can be claimed again within a bounded attempt budget.
- Results bind the original source commit and pinned evaluator, exact argv, execution timestamps and artifact/log digests. A timeout or output-limit termination is recorded as `unknown`, never converted into a normal failed result solely from a possibly misleading exit code.
- A Mission-linked runner captures the complete post-execution workspace, checks changed and deleted paths against the task write allowlist, and uploads that candidate before result submission. A missing candidate cannot settle a completed Mission task.
- Candidate bytes and the canonical manifest are stored as immutable content-addressed R2 objects. The manifest digest binds project, job, Mission, task, runner identity, attempt, source commit, exact input snapshot digest, every output file hash and deleted paths. SQLite DO storage retains the authoritative manifest pointer.
- Artifact upload requires the live job lease and Mission fence. A stale runner cannot upload a candidate after losing ownership.
- The bridge signs an immutable receipt over the accepted result. This proves the bridge accepted those bytes; it does not prove that the runner told the truth or that the code is safe.
- A distinct verifier identity must start verification and retrieve the exact candidate through the verifier-only artifact route. The DO records which verifier fetched which artifact/result digest; completion must name that same artifact digest. The runner cannot verify its own work.
- A pass requires a completed zero-exit runner result, a stored candidate artifact, the pinned evaluator digest and an independent verifier evidence digest bound to the exact candidate.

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

For Mission-linked Runner jobs, the optional verifier execution-attestation gate strengthens this beyond a distinct `verifierId` and bearer credential. When `RUNNER_REQUIRE_VERIFIER_EXECUTION_ATTESTATION=true`, the Durable Object requires an operator-pinned Ed25519 profile from `VERIFIER_EXECUTION_PROFILES_JSON` for the verifier identity. `beginVerification` issues a one-time random challenge. Completion must carry a signature over the exact job, project, Mission run/attempt/generation, task plan/claim, challenge, artifact digest, Runner result digest, evaluator digest, evidence digest, verifier implementation digest, configured environment/image digest and issue time. The DO verifies the signature, profile digests, challenge freshness and existing verifier artifact-read receipt before marking the job complete.

Example profile shape (use a real Ed25519 SPKI public key and measured/pinned digests; never commit the private key):

```json
{
  "verifier-prod-1": {
    "publicKeySpkiBase64": "<base64 DER SPKI public key>",
    "implementationSha256": "<64-character verifier implementation SHA-256>",
    "environmentSha256": "<64-character immutable verifier image/config SHA-256>"
  }
}
```

The same `verifier-prod-1` identity must exist in `VERIFIER_CREDENTIALS_JSON`. Keep the signing private key inside the separately provisioned verifier runtime. This is a key-bound execution profile, not hardware-backed remote attestation or measured boot; it proves possession of the configured key and binds its signed declaration to the exact verification event. The gate remains opt-in until a separate verifier runtime and its key lifecycle are provisioned and tested. Drain or explicitly reconcile any legacy jobs already in `verifying` before enabling the flag: only jobs started with a fresh challenge can complete under the attestation contract. The same verifier can safely retry `start`; a challenge older than ten minutes is rotated, and the previous challenge is rejected.
- The runner process uses the existing Bubblewrap executor: network namespace isolation, read-only snapshot, empty allowlisted environment, resource limits and a hard timeout. Committed task instructions are written outside the captured workspace and bind-mounted read-only at `/run/nyaninja-task-instructions.txt`. The pinned evaluator argv remains the only executable command. A runner deployment still needs host provisioning and secret configuration. The current Bubblewrap workspace is read-only, so this process evaluates a snapshot; it does not itself construct a source repair.

## Cost and deployment reality

Cloudflare Queues and Workers can coordinate low-volume work on free allowances, but they do not provide free unlimited CPU, containers or isolated build machines. A real runner still consumes compute somewhere. A private runner can be added later without changing this contract; do not install it as a host-level executor for untrusted candidate code. GitHub Actions remains useful for repository CI, especially while this repository is public, but it is not required by the Runner Bridge API.

## Cloudflare control-plane slice

`wrangler.jsonc` now defines a standalone Worker with a SQLite-backed `RepairCoordinator` Durable Object per project. `src/runner/worker-api.mjs` exposes authenticated operator, runner and verifier routes with separate pre-provisioned credentials, bounded JSON bodies, opaque job IDs and `no-store` responses. The Durable Object uses the existing `createRunnerBridge` and `createDurableObjectRunnerStore`; it does not add another job state machine. Local runner pairing is now wired to the same per-project SQLite transaction boundary through `createDurableObjectRunnerDeviceStore`: one-time pairing codes are consumed atomically, only credential digests are persisted, authenticated runner requests refresh `lastSeenAt`, and owner rotation/revocation invalidates prior credentials. This closes the gap between the HTTP pairing/authentication routes and their durable implementation. See [Repair Control Plane](repair-control-plane.md) for the endpoint and secret contract.

The Worker control-plane code, immutable candidate artifact transport and Mission settlement reconciliation are implemented in code. Settlement pagination is retry-safe: the Durable Object advances its durable job cursor only when every item in the current page has completed task settlement and Mission evidence projection. If either step remains pending, the cursor stays at the page's original position and the next alarm retries that page. Reprocessing already settled rows is safe because task claims and Mission event idempotency keys are authoritative. This prevents a transient Mission-store failure from permanently skipping the corresponding Runner receipt/evidence projection. Deferred-task fence checks are classified separately: an explicit stale-generation rejection is terminal and quarantined, while other lookup failures keep the page pending for retry rather than being mistaken for a stale fence. Repository tests do not establish deployment, a provisioned runner process, an independently hosted verifier runtime or a real-project repair.

## Mission scheduler adapter

`src/runner/mission-task-runner-executor.mjs` now provides a trusted adapter for a Mission scheduler `executeTask` slot. It resolves the Runner job specification through an operator-owned resolver, then constructs the enqueue request using the scheduler-owned Mission ID, plan digest, task ID, claim ID, idempotency key and active run fence. It returns the scheduler's existing deferred-execution contract; it does not create another queue or task state machine. A coordinator response with a mismatched Mission/task/claim/fence is rejected. The Mission run lease now has a distinct deferred-task fence check: after the chat response settles the run as `completed`, an already-created Runner job may continue renewing and settling only while its exact Mission/run/attempt/generation remains the current generation. New task claims still require a live `running` lease. Failed/cancelled/unknown leases, erasure and any later generation reject the old Runner. This prevents a completed chat request from accidentally stranding its delegated task without weakening takeover fencing.

The dispatcher now accepts an operator-owned Runner executor and exact capability/version allowlist. `worker-api.mjs` threads that configuration into the existing durable project runtime through `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON`. The runtime binding in `src/runner/mission-runner-runtime-binding.mjs` validates the configuration, selects the newest complete GitHub repository snapshot for the configured repository within that project, recomputes its canonical manifest digest, and binds the exact commit SHA. It also creates a content-addressed project workspace execution snapshot and pins the evaluator ID, SHA-256, argv, task kind and write paths from operator configuration. The Mission goal is included only as bounded task text; it cannot choose the repository, commit, evaluator or write scope.

Configuration is deliberately opt-in. Without `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON`, Runner dispatch remains disabled and the existing ToolRegistry path is unchanged. With it configured, and when the three Mission JSON surfaces are absent, the reviewed production defaults merge the configured capability/version into the Mission catalog and bind it to `mission_runner_dispatch` plus `mission_verify_runner_settlement`. Dispatcher checks the bound tool's write risk and workspace-write scope before handing off to the existing Runner executor. Local execution of `mission_runner_dispatch` is forbidden. This wiring is still not a production autonomy claim: a provisioned Runner and separately hosted verifier must be available, and the complete chat-to-artifact-to-verifier-to-same-Mission reconciliation path must pass end-to-end acceptance before enabling a live binding.

The JSON value is an array of explicit capability bindings. Example shape (illustrative only; do not copy the evaluator digest or paths without matching deployed artifacts):

```json
[
  {
    "capabilityId": "code.repair",
    "capabilityVersion": "1",
    "repository": "owner/repository",
    "taskKind": "source-repair",
    "instructions": "Perform a bounded source repair and preserve unrelated behavior.",
    "allowedWritePaths": ["src", "test"],
    "evaluator": {
      "id": "node-test-suite-v1",
      "sha256": "<64-character SHA-256 of the pinned evaluator>",
      "argv": ["node", "--test"]
    }
  }
]
```

The resolver selects the newest complete snapshot for that exact repository within the current project. A snapshot with unsupported tree entries, a mismatched repository, a corrupt manifest digest or a non-40-character commit SHA is rejected before a Runner job can be enqueued.

## Not yet implemented

- Provisioned/deployed Cloudflare Worker secrets and live DO migration verification.
- Runner process/container lifecycle and resource limits.
- Provisioning and operating the runner process/container with resource limits and a durable deployment lifecycle.
- A separately hosted verifier runtime that consumes the verifier-only artifact route and emits independently reproducible evidence.
- Network-egress enforcement and secret isolation at the compute boundary.
- Independent verifier service/worker and real end-to-end project repair.
- Automatic delegation of arbitrary Commander task capabilities to the Runner Bridge. The opt-in runtime binding and resolver now exist, but no production capability binding is configured or enabled until the real Runner/verifier lifecycle and same-Mission reconciliation pass end-to-end acceptance.
- A live owner-chat-to-Runner-to-artifact-to-independent-verifier end-to-end repair proof on a real project.

Until those exist, this capability must not be reported as production execution or autonomous repair.
