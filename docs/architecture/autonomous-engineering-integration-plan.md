# Autonomous Engineering: integration and acceptance plan

## Purpose

This document owns integration acceptance criteria, not current work ordering or release policy. Recheck dated issue references against main before implementation. The active strategy owns prioritization; [Development and verification](development-fast-lane.md) owns release rules.

This document defines the next integration milestone for NyaNinja's existing engineering runtime. It is an execution contract over the current Mission, task, workspace, Runner, policy, verification and journal systems. It does not authorize a parallel agent framework or a production rollout.

Active product strategy: keep one Autonomous Engineering Core. Creative construction, web production, repository stewardship and application intelligence are applications of that core. Robotics and new specialist expansion stay paused unless required for shared runtime health. See [Engineering core focus](../strategy/engineering-core-focus-2026-12-21.md).

The goal is to make one ordinary owner request travel through a complete, recoverable engineering loop:

`request -> requirements -> committed Mission plan -> isolated project workspace -> authorized execution -> independent verification -> repair/resume -> exact artifact delivery`

## Current repository boundaries to preserve

- Mission Core and its event journal remain authoritative for mission lifecycle and durable state.
- The committed task graph remains the source of task dependencies and dispatch readiness.
- Existing leases, run-generation fences, capability policy, owner approvals, cost reservations and idempotency remain the only execution authority.
- Runner Bridge remains the boundary for deferred/local execution and signed settlement receipts.
- The existing project Durable Object workspace remains the workspace owner; do not add another workspace database or snapshot store.
- RunJournal / Evidence Ledger remains the proof source. Chat activity, task completion, screenshots and model prose are not substitutes for independently verified requirement evidence.
- Existing project memory remains a bounded context aid, not a second source of truth.
- Unknown, interrupted, truncated, stale, not-run or inconclusive outcomes must remain explicit and must never be promoted to success.

## Completed foundation: receipt-backed repository materialization

Issue #178 is implemented in the existing GitHub provider, project Durable Object workspace store and authenticated Worker route. The explicit materialization endpoint revalidates the stored snapshot identity, fetches and verifies every pinned Git blob, applies the existing workspace limits and protected-path policy, and imports atomically with compare-and-swap against the expected empty workspace revision.

The import is idempotent by project, snapshot and manifest digest. Its durable receipt binds the upstream commit/tree, manifest digest, exact file inventory and workspace revision. The Worker independently reads the receipt and workspace back before reporting `materialization: verified`; interrupted responses are reconciled from that same receipt. Pending, partial, unsupported, binary, oversized or unknown imports remain blocked from execution.

The implementation is covered by provider, Durable Object workspace and Worker-route regression tests. Repository materialization does not execute source code or authorize dependency installation, repair, export or deployment. The end-to-end Mission acceptance run below remains separate and open.

Do not raise quotas or weaken protected-file rules to make a repository fit. Repositories outside the current workspace envelope remain research/read-only until a separately designed scalable workspace generation is implemented.

## Priority 1: make the same Mission continue safely

Issue #134 remains the live-acceptance tracker. The source path now wakes an already committed Mission through the existing chat host or `/continuation/run`, rechecks the exact plan digest and run fence, and executes the next ready task through the Commander bridge. That wake does not replay the public chat-start request or the original chat body. Live Worker resume is still `not_run` until a deployed revision is observed.

GitHub observation admission reuses the webhook and Durable Object store from the existing stewardship path. Self-events are filtered before admission. When owner policy enables engineering admission, the alarm commits a read-only observation Mission through `commitCommanderMissionPlan` and may continue it without chat. The webhook never grants mutation authority.

A continuation must be bound to the exact project, Mission, committed plan digest, run ID, attempt ID, generation fence and settled Runner receipt. Before dispatch it must reload authoritative state and re-check:

- current Mission generation and lease;
- committed plan and dependency readiness;
- durable checkpoint integrity;
- task state and settlement receipt;
- remaining time, step, tool and cumulative cost budgets;
- approval and capability requirements;
- journal integrity and missing proof.

The continuation must be idempotent across duplicate alarms and crashes at every persistence boundary. It must never replay the public chat-start request, raw chat body, paid tool call or an operation whose outcome is unknown. Continuation of a committed DAG does not require a paid model call. A pending owner approval remains paused. Production deployment, publishing, destructive operations and external writes remain separately authorized.

## Priority 2: prove one complete non-game engineering task

Use issue #59 as the acceptance target. Run one real owner-authored request for a small web application, API or library through the ordinary production chat and Mission path.

The run must demonstrate:

1. Exact owner requirements are registered and their source digest is retained.
2. Every requirement is mapped to committed tasks; unknown and omitted mappings are rejected.
3. The project is materialized from an exact pinned repository snapshot, or created in the existing project workspace with an explicit revision.
4. Tasks execute through the normal capability, lease, approval, budget and Runner boundaries.
5. At least one realistic repair or interrupted-resume path is exercised without repeating verified work.
6. Tests and browser checks run against the exact resulting artifact.
7. An independent verifier evaluates each mapped task.
8. The existing journal contains evidence bound to the source, plan, task result, artifact and evaluator digests.
9. The authenticated API and Studio show the same proof projection.
10. CI artifacts preserve reproducible logs, receipts and screenshots.

A successful chat answer or green unit-test suite alone does not satisfy this acceptance target.

## Priority 3: close production composition gaps

Resolve issue #137 after the workspace and Mission boundaries above are stable:

- Runtime selection must use pinned adapter identity/version, capability manifest, environment digest and verified conformance receipt.
- Build and Runner dispatch must use the same selected adapter identity and digest.
- Missing, stale, ambiguous or incompatible adapters must fail closed; no silent fallback.
- Decide whether AgentModelGateway is the single production model-provider boundary or remains explicitly dormant. If integrated, it must reuse existing Mission budget reservation/settlement, idempotency, policy, cancellation and receipt paths.
- Do not claim Godot or any other runtime is production-ready until real export, packaging, launch and independent verification pass.

## Priority 4: benchmark only verified outcomes

After the end-to-end non-game acceptance run passes, establish a small, reproducible benchmark suite over representative repository tasks. Keep benchmark fixtures separate from production state.

Each task should have a pinned repository revision, owner-grounded acceptance criteria, bounded environment, deterministic setup and independent evaluator. Compare model and agent configurations on:

- task success under independent evaluation;
- regression rate and test preservation;
- requirement coverage and artifact correctness;
- recovery after interruption;
- unnecessary retries and duplicate side effects;
- owner interventions and approval pauses;
- wall-clock time and actual model/tool cost.

Report sample size and uncertainty. Never compare systems using model self-reported success, raw token count or unverified chat output. Preserve failed and inconclusive runs so improvements cannot be obtained by dropping hard cases.

## Release gates

- No merge based only on documentation or unit tests when a runtime integration test is required.
- Run focused tests for each changed boundary, then the full repository CI on the exact candidate commit (PR head or authorized `development`/`main` commit).
- Verify that all required checks belong to the exact head SHA.
- No production deploy until the exact merged commit has passed the repository's required CI and the deployment target is confirmed.
- No autonomous production mutation. The owner remains the approval authority for externally visible or destructive actions.

## First implementation sequence

1. Keep issue #134 live resume `not_run` until a deployed revision wakes a committed Mission without replaying chat; reconcile the exact-identity security work before treating automatic wakeups as live.
2. Run the issue #59 non-game end-to-end acceptance scenario using the already implemented receipt-backed repository materializer.
3. Resolve the production runtime composition in issue #137, including the actual production consumer or explicit dormant status of AgentModelGateway.
4. Add the reproducible benchmark suite and use independently verified outcomes to choose the next engineering investment.

This sequence deliberately favors a small number of complete, proven capabilities over a larger number of disconnected agent features.
