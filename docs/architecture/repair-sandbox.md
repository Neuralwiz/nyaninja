# Repair sandbox boundary

## Purpose

The interactive project computer and the repair evaluator have different trust requirements.

- `NyaNinjaExecutionAgent` remains the persistent, internet-enabled project computer used for ordinary development, dependency installation, terminal work, and Browser Run.
- `NyaNinjaRepairSandbox` is a separate Durable Object and Cloudflare Container instance. It starts with `enableInternet: false`, has no inherited interactive-container snapshot, and uses the same pinned container image with Bubblewrap installed.

Do not switch the interactive container to offline mode to obtain repair isolation. That would break normal project work and would mix two different trust boundaries.

## Current implementation

The repair sandbox exposes a fixed `probeIsolation()` check and an internal `evaluateCandidate()` Durable Object RPC. The candidate RPC accepts a complete hash-verified baseline/candidate snapshot, a trusted evaluator contract and bounded cases. It does not accept model-authored shell commands, command strings, arbitrary executable scripts, or evaluator source.

The owner-authenticated endpoint is:

`POST /v1/projects/:projectId/repair-sandbox/probe`

The Worker first verifies the existing project owner key, then addresses the dedicated sandbox Durable Object by that project ID.

The fixed infrastructure probe checks three independent properties inside Bubblewrap:

1. A sentinel created in the outer container's `/tmp` is not visible inside the candidate namespace.
2. The mounted `/workspace` is read-only.
3. A public TCP connection is blocked from the namespace.

The probe reports `verified` only when all three checks are explicitly true. Missing output, failed setup, unavailable Bubblewrap, or any false check is not a pass. The Durable Object also refuses to reuse an already-running container unless its persisted network-policy marker confirms that it was started with the deny-egress policy.

## Candidate evaluation path

`evaluateCandidate()` stages each candidate in a fresh `/tmp/nyaninja-repair-*` directory, verifies the baseline digest and exact file manifest, and mounts the staged source read-only into a new Bubblewrap namespace. It repeats the host-hidden, read-only-workspace and no-network checks before running a fixed Node candidate runner. CPU, memory, process-count, file-size, descriptor, wall-clock and output limits are applied. Optional frozen project test files run through Node's built-in test runner in the same isolated namespace.

The evaluator module and its hidden cases remain in the Worker-side `createCloudflareRepairExecutor` adapter. The candidate process receives only the cases through a closed stdin pipe; it does not receive the evaluator module, Worker bindings, secrets or credentials. The Worker verifies the returned results against its pinned evaluator module and requires the sandbox boundary receipt before returning `completed`.

`runRepairAgent` now accepts a complete `snapshotFiles` input and supports executors that do not require a local filesystem. The `createCloudflareRepairExecutor` adapter validates the full snapshot, evaluator digest, candidate manifest and file hashes before invoking the internal Durable Object RPC. The existing local Bubblewrap executor remains available for local/CI acceptance.

A fixed, owner-authenticated `/repair-sandbox/candidate-probe` endpoint exercises this actual candidate execution path with a bundled addition function and fixed cases. It accepts no caller-supplied source or commands. Production E2E now requires this probe to pass, not merely the infrastructure boundary probe.

This is a real candidate-execution capability, but it is **not yet the live chat repair engine**. No production trusted evaluator registry or model-proposal adapter currently invokes `runRepairAgent` from the live chat flow. The live chat loop still uses its existing bounded diagnostic bridge until those trusted adapters and dependency preparation are wired.

## Required next integration

Before candidate evaluation is enabled, the adapter must:

- accept only a complete, hash-verified immutable workspace snapshot and a bounded candidate patch set from the existing Repair Agent orchestration;
- stage each candidate in a fresh, disposable path or container instance, never the interactive workspace;
- expose a Worker-side executor adapter so `runRepairAgent` can use the Cloudflare sandbox without importing its local `fs`, `mkdtemp`, or `child_process` assumptions;
- invoke only a pinned evaluator whose digest is checked by the Worker;
- return bounded logs and artifact digests plus the sandbox boundary receipt;
- fail closed on missing, incomplete, stale, or mismatched workspace/evaluator evidence;
- keep candidate selection, Change Capsule creation, and mission-journal receipts on the existing repair control plane;
- leave promotion and workspace writes behind the existing owner approval and CAS gates.

Dependency acquisition must be a separate trusted preparation phase. Candidate execution must not gain general network access merely to install dependencies. If dependencies cannot be prepared safely, evaluation is `not_run`, not a pass.

## Production proof

The live integration proof invokes both owner-authenticated probes against the deployed Cloudflare Durable Object and requires `sandbox.status === "verified"` plus `candidateExecution === true`. CI's static tests and Worker bundle check are not substitutes for that production execution proof.
