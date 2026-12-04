# Repair sandbox boundary

## Purpose

The interactive project computer and the repair evaluator have different trust requirements.

- `NyaNinjaExecutionAgent` remains the persistent, internet-enabled project computer used for ordinary development, dependency installation, terminal work, and Browser Run.
- `NyaNinjaRepairSandbox` is a separate Durable Object and Cloudflare Container instance. It starts with `enableInternet: false`, has no inherited interactive-container snapshot, and uses the same pinned container image with Bubblewrap installed.

Do not switch the interactive container to offline mode to obtain repair isolation. That would break normal project work and would mix two different trust boundaries.

## Current implementation

The repair sandbox currently exposes only `probeIsolation()`. It does not accept model-authored commands, candidate patches, shell strings, or arbitrary evaluator input.

The owner-authenticated endpoint is:

`POST /v1/projects/:projectId/repair-sandbox/probe`

The Worker first verifies the existing project owner key, then addresses the dedicated sandbox Durable Object by that project ID.

The fixed probe checks three independent properties inside Bubblewrap:

1. A sentinel created in the outer container's `/tmp` is not visible inside the candidate namespace.
2. The mounted `/workspace` is read-only.
3. A public TCP connection is blocked from the namespace.

The probe reports `verified` only when all three checks are explicitly true. Missing output, failed setup, unavailable Bubblewrap, or any false check is not a pass. The Durable Object also refuses to reuse an already-running container unless its persisted network-policy marker confirms that it was started with the deny-egress policy.

## Explicit non-goals

This probe is not yet a candidate evaluator and must not be presented as one. No model-generated candidate code runs in this container today. The standalone `RepairAgent` still uses its local filesystem/Bubblewrap adapter; the live chat loop still uses the existing build/browser diagnostic bridge.

## Current live connection

The sandbox boundary is now a hard prerequisite for live repair decisions. This is a **preflight safety gate**, not proof that candidate code ran inside the repair sandbox. The existing chat agent may still inspect and propose edits through its normal workspace tools; the current implementation does not route candidate patches into the isolated container.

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

The live integration proof invokes the owner-authenticated probe against the deployed Cloudflare Durable Object and requires `sandbox.status === "verified"`. CI's static tests and Worker bundle check are not substitutes for that production boundary proof.
