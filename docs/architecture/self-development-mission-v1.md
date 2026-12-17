# Self-Development Mission v1

Status: first executable safety slice is in PR #222. This document describes how the capability is assembled inside the existing Mission Core; it is not a second agent runtime.

## Objective

NyaNinja should be able to understand its own architecture and approved connected repositories, learn from Ninja, Planka, Serpent and prior NyaNinja work, investigate external research and documentation, propose competing improvements, implement bounded changes, and establish whether those changes are genuinely better.

The operating principle is:

`observe → model → hypothesize → compare → plan → execute → challenge → verify → decide → remember`

The model may propose work. Trusted policy decides which capabilities are available. Existing Mission executors perform authorized work. Independent verification determines what can be claimed. A successful code-writing step is never itself evidence of improvement.

## One runtime, multiple knowledge sources

Self-Development is a Mission mode and must reuse the existing Mission identity, journal, task graph, scheduler, workspace, leases, checkpoints, budget controls and progress ledger.

It composes existing capabilities:

- `agent-loop.mjs`: model-neutral reasoning/tool loop, checkpoint and recovery behavior.
- `mission-task-graph.mjs` and `mission-task-scheduler.mjs`: bounded DAG compilation, trusted capability profiles, leases, task settlement and verification.
- `mission-task-workspace.mjs` and workspace edit executors: isolated candidate work.
- `mission-autonomous-research-tools.mjs`, research roles, research memory and independent research verifier: external investigation and source-backed findings.
- `mission-dna.mjs` and Mission Replay: inspect recorded work and lineage without inventing causality.
- `progress-ledger.mjs`: distinguish verified progress from activity.
- `repository-repair-tool.mjs`: reuse the existing evidence-bound repair engine.
- `github-repository-provider.mjs`: pinned, read-only repository snapshots and verified source materialization.

Do not fork these into a new agent platform or duplicate their journals.

## Knowledge and evidence model

Every imported idea or claim must preserve its provenance. A knowledge item should carry:

- source kind: repository, code file, commit, test receipt, official documentation, paper, dataset, web page or prior Mission;
- canonical locator and retrieval timestamp where applicable;
- immutable source identity: repository commit/blob SHA or content digest;
- extracted claim and bounded supporting excerpt/locator;
- evidence class: observed, independently verified, published, inferred, hypothesis or unknown;
- scope, assumptions, uncertainty, limitations and freshness;
- links to the Mission and claims that use it.

Repository facts must be pinned to commit SHA and file/blob identity. Web research must retain the actual source URL, publication date when available, retrieval time and claim-to-source mapping. Search snippets alone are leads, not proof. Conflicting sources remain visible rather than being silently averaged away.

Ninja, Planka, Serpent and NyaNinja are design references, not unquestionable authorities. NyaNinja should extract reusable principles, inspect the implementation that supports them, compare trade-offs and record why a pattern is or is not transferable.

## Self-development cycle

### 1. Understand the system

Build a versioned system map from repository manifests, source trees, tests, architecture docs, tool registry metadata, Mission DNA/Replay and prior verified outcomes. Identify component boundaries, data flows, duplicated responsibilities, capability gaps and constraints. The map must declare incomplete or unsupported areas.

### 2. Research the opportunity

For each important gap, gather internal evidence and external sources. Compare established approaches, current documentation, relevant papers and credible implementation examples. Record dates and source quality. Do not treat popularity, a model's memory or a search result ranking as proof.

### 3. Generate competing hypotheses

Produce multiple bounded alternatives. Each hypothesis states:
- the observed problem and affected users/components;
- the proposed mechanism and expected causal effect;
- supporting and contradicting evidence;
- assumptions and confidence;
- a falsification test and measurable acceptance criteria;
- cost, security, migration and regression risks.

A strategy selector may rank alternatives, but it must preserve the rejected options and rationale.

### 4. Compile a bounded Mission plan

Translate the selected investigation into the existing `nyaninja/mission-plan/v1` DAG. Capability profiles and permissions come from trusted runtime configuration, never from model-authored plans. Use explicit dependencies, bounded task counts, time/compute budgets and per-task risk. Reads may run in parallel only where the existing scheduler permits it. Writes and external effects remain serialized and policy-gated.

### 5. Establish a baseline before changing anything

Pin repository identity, base commit, workspace generation, dependency lockfiles, runtime configuration and relevant existing test/build/browser outcomes. Reproduce the current behavior before editing. A baseline failure is recorded as such; it must not be attributed to the candidate.

### 6. Develop in isolation

Work only in a Mission-bound candidate workspace. Preserve the baseline. Record every changed path, before/after digest, tool call, authorization decision and workspace revision. Never expose provider credentials to the model, terminal, browser or candidate code. Do not execute repository-provided scripts until the trusted runtime has reviewed and authorized the commands.

### 7. Challenge and verify

At minimum, collect separate evidence for:
- tests and build correctness;
- security and permission-boundary checks;
- expected behavior and browser/user-flow checks where relevant;
- regression comparison against the pinned baseline.

The independent reviewer must not be the candidate author. The reviewer should inspect the actual diff, task requirements, source claims, test coverage and failure cases, not merely repeat the builder's summary. Failed, missing, unknown or not-run evidence cannot be treated as success.

### 8. Evaluate promotion

The Self-Development Promotion Gate requires:
- distinct pinned base and candidate commits;
- a SHA-256 digest of the candidate change set;
- passing evidence for tests, security, behavior and regression;
- an approved independent review;
- a verified rollback strategy.

The gate emits a canonical digest-bound receipt. It evaluates evidence only; it does not authenticate upstream evidence providers, merge branches or deploy. Those duties must remain in trusted adapters and release policy.

### 9. Learn without corrupting memory

Persist outcomes as one of:
- verified lesson, with the exact tested scope and evidence;
- rejected hypothesis, with counterexample and reason;
- unresolved hypothesis, with missing evidence;
- contextual pattern, with explicit transfer conditions.

Do not promote a single successful experiment into a universal principle. Reuse requires compatibility checks for runtime, architecture, threat model, scale and assumptions. Negative results are valuable and must remain searchable.

## Promotion and authority boundaries

The initial write-back target is a candidate branch and pull request, never a direct write to the default branch. The future GitHub write adapter must:
- use the existing project-bound GitHub authorization and explicit repository grants;
- operate on a pinned base SHA with compare-and-swap/ref fencing;
- write only to a newly created, Mission-owned branch;
- create a PR containing provenance, diff digest and verification receipt;
- stop if the base branch moves or authorization changes.

PR creation, merge and production deployment are separate actions with separate approvals. The current GitHub repository provider is read-oriented; this write-back path is a known implementation gap and must not be represented as already available.

## First implementation slice

PR #222 adds `src/core/self-development-gate.mjs`, its unit tests, and registration in the durable Mission execution agent. The gate is deliberately small and deterministic. It is the first promotion boundary, not the complete self-development loop.

The next vertical slices should be:

1. Build a Mission-bound system inventory and capability map from the existing repository snapshot, tool registry and architecture docs.
2. Add a provenance-preserving internal/external knowledge record and claim-to-source mapping that composes with existing research memory.
3. Compile a self-development brief into the existing Mission DAG and scheduler.
4. Bind candidate diff receipts and baseline-vs-candidate verification to the promotion gate.
5. Implement the least-privilege GitHub branch/commit/PR adapter with pinned-base CAS and no direct default-branch writes.
6. Add a measured, staged rollout and rollback controller only after PR-based development is reliable.

## Non-goals

- No claim of guaranteed zero regressions or autonomous correctness.
- No unrestricted repository or internet access.
- No model-authored permission escalation.
- No direct production writes by the self-development loop.
- No parallel Mission database, journal or agent runtime.
- No treating generated prose, search snippets, green activity indicators or unverified test claims as proof.
