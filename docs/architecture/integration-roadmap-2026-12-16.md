# Integration roadmap — 2026-12-16 snapshot

> **Historical planning snapshot.** PR states and workflow results below describe only what was observed on 2026-12-16. Do not use this note to decide what is currently open, merge-ready, deployed or still missing. Re-check GitHub against the current `main` head before acting.

This note records the integration tranche identified against the `main` architecture on 2026-12-16. An open PR, a green historical check, or a merged commit is not by itself proof that a feature is deployed or operational.

## Current verified integration direction

Keep one product spine:

`Project identity → Mission Core → existing ToolRegistry → policy/approval → typed executor → immutable artifact/observation → independent verifier → RunJournal → reusable memory`

Do not add a second scheduler, Mission store, tool registry, browser session owner, project workspace, or evidence journal to implement the work below.

## Landed workspace safety

- PR #179 added workspace-safe preflight to GitHub snapshot materialization. It rejects manifests that cannot fit the workspace and invalid text blobs before invoking the writer.
- PR #180 added an atomic, idempotent repository import into the existing project workspace, with a read-back-verifiable receipt.
- These are code/CI claims only. Production behavior still depends on the deployed Worker and configured Durable Object bindings.

## Next integration tranche

### 1. Adaptive experiments must become executable through existing adapters

The open PR #140 contains a substantial proposal-only Adaptive Experiment Contract and Product Genome integration. Its own design correctly states that a proposal is not permission and that `not_run` must remain `not_run`.

Before integrating it into current `main`:

1. Rebase or selectively port its changes onto current `main`; do not merge its stale base wholesale.
2. Keep the existing Mission run fence, RunJournal, ToolRegistry and policy/permit checks authoritative.
3. Add an adapter bridge that resolves only capabilities already registered and currently available for the active Mission.
4. Revalidate schema, budget, Mission generation, plan digest and Product Genome digest immediately before every side effect.
5. Record each execution result as evidence from the adapter, not as a model-authored summary.
6. Verify observations independently; absent, ambiguous, stale or incomplete evidence remains `unknown` or `not_run`.

The current PR #140 proposal-only operation is not yet a complete research-to-execution loop. Do not describe it as autonomous experiment execution.

### 2. Product Genome must hydrate from authoritative project evidence

Use the current project workspace, owner-grounded requirement contract and verified RunJournal receipts. Each profile must carry its source digest and explicit completeness status. Do not treat a receipt count, screenshot, profile digest or model interpretation as proof of requirement conformance.

### 3. Adaptive Strategy and Bot Studio must reuse the same Operator

PRs #162 and #167 are stale/diverged relative to current `main`. Rebase and review them in smaller slices:

- Environment/capability discovery is read-only and evidence-backed.
- Strategy selection may choose among registered tools/adapters; it cannot invent permissions.
- Specialist agents are bounded roles under the same Mission identity, policy, budget and journal—not independent privileged Operators.
- Parallel work requires task leases, isolation, explicit artifact ownership and deterministic merge/verification.
- Do not merge a second Supervisor, scheduler or Mission bus if the existing Mission Core already owns those responsibilities.

### 4. Browser Reality evidence needs exact provenance

Use the existing Browser Run owner and exact active tab/session/step identity. Keep browser observation telemetry advisory; it must never authorize actions. Persist only bounded artifacts and provenance references. A screenshot or DOM capture is an observation, not a gameplay pass or independent verification.

### 5. Keep provider cost boundaries explicit

Do not enable paid model fallback implicitly. Local model runs and deterministic tests should be usable without xAI credits. Any paid provider call must remain behind an explicit configuration/owner-controlled budget gate and be accounted before dispatch.

## Merge policy for the remaining PRs

- Require exact current head SHA and fresh checks on the rebased head.
- Require CI, real Chromium/Browser Run, asset readability and relevant exploit/repair proofs to pass where applicable.
- A cancelled, queued, stale or missing check is not a pass.
- Inspect the final diff for duplicate architecture, stale call sites and secrets/data exposure.
- Merge only the verified rebased head; otherwise keep the PR open and port the safe subset into a fresh branch.

## Status snapshot

As of this note, PRs #140, #162, #167 and #133 remain open and are not merge-ready against current `main`. PR #138 has a failed Browser game exploit/repair proof. PR #145 introduces a direct xAI streaming path and should not be prioritized for cost-sensitive local testing. Recent merged PRs #179 and #180 have successful push CI; post-merge browser checks for #144/#163 were still running or cancelled at the time of this snapshot.

This status is a point-in-time engineering note, not a live deployment attestation. Update it only after checking current PR heads and workflow runs.
