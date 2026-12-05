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

## Remaining live integration

The sandbox executor and remote-snapshot seam exist, but the live chat loop does not yet invoke the standalone RepairAgent. The remaining work is:

- define a trusted evaluator registry with immutable evaluator source digests and project/language-specific frozen tests or holdouts;
- add the model-proposal adapter that turns the current build/browser repair context into bounded RepairAgent hypotheses without reusing free-form shell commands;
- connect the immutable project workspace snapshot and exact allowed write set to `runRepairAgent`, preserving the current workspace revision and baseline hashes;
- append the resulting Change Capsule and Repair Episode to the existing mission journal, then expose the selected candidate as pending review only;
- keep all candidate application behind existing owner approval and CAS checks; no automatic promotion.

Dependency acquisition must be a separate trusted preparation phase. Candidate execution must not gain general network access merely to install dependencies. If dependencies cannot be prepared safely, evaluation is `not_run`, not a pass.

## Production proof

The live integration proof invokes both owner-authenticated probes against the deployed Cloudflare Durable Object and requires `sandbox.status === "verified"` plus `candidateExecution === true`. CI's static tests and Worker bundle check are not substitutes for that production execution proof.

## Live chat RepairAgent integration

The live `project_build` tool now attempts the existing `runRepairAgentLoop` when the build/browser bridge has concrete repair evidence, workspace integrity is verified, and the repair sandbox boundary is verified. It reuses the same Grok Responses model through a proposal-only adapter; the adapter returns exact-match edits and cannot call tools or emit shell commands.

The first Worker-pinned evaluator is `pinned-node-project-tests-v1`. The registry selects up to 40 baseline Node test files under `test/`, `tests/` or `__tests__/`; the model cannot choose or edit that test manifest. The sandbox runs those frozen tests offline against each candidate. This evaluator proves the pinned project test suite only and does not claim hidden-holdout coverage. Projects without supported frozen Node tests remain on the existing chat repair path; the integrated RepairAgent reports `not_run` rather than inventing a verifier. Dependency installation is not performed in the candidate sandbox, so tests requiring unavailable dependencies fail closed.

The RepairAgent receives the exact immutable workspace snapshot and revision, a narrow source-only write set, and the same project/mission identity. The runtime injects the existing hash-chained RunJournal and Pattern Engine. Each Change Capsule, Repair Episode and repair-loop summary is recorded in that journal; a compact `mission.repair_capsule_recorded` event links the capsule digest to the mission event stream. A candidate is exposed as `pending_review` only if all episode/loop journal receipts are recorded and the workspace revision is still current. No candidate is applied or promoted by this integration.

The complete Change Capsule is stored in the same RunJournal as bounded, hash-linked chunks followed by a capsule manifest. The Repair Episode and repair-loop receipt follow it. A reviewable candidate requires the capsule chunks/manifest, episode and loop receipts all to be recorded; a digest-only pointer is not treated as a durable capsule.
