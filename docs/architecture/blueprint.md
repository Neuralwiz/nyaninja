# NyaNinja — Autonomous Product Evolution Architecture

Status: **target architecture / implementation contract**  
Scope: the first general-purpose product-building system, with websites and web applications as the first vertical and games as a high-complexity validation vertical.

This document defines what the system must become. It does not claim that planned adapters, persistence, browser automation, or sandboxing already exist.

**Document ownership:** this is the product-level target architecture and evolution contract. System-wide invariants and repository-wide implementation boundaries live in [`ARCHITECTURE.md`](../../ARCHITECTURE.md); production identity and deployment truth live in [`../operations/production-worker.md`](../operations/production-worker.md); detailed Mission/task lifecycle rules live in [`mission-task-execution.md`](mission-task-execution.md). If this blueprint and an authoritative executable/operational contract differ, the latter governs implementation. Keep this file focused on product outcomes, capability composition and staged evolution—not a second system architecture or status dashboard.

## 1. Product definition

NyaNinja is an autonomous product evolution system. It should be able to:

1. Understand an owner's intent and turn it into an explicit, inspectable product contract.
2. Research, design, implement, and assemble a working product.
3. Observe the actual product in a real runtime, not merely inspect generated source.
4. Detect gaps between intended and observed behavior.
5. Form competing explanations and choose useful experiments.
6. Generate isolated candidate changes and compare them against a frozen baseline.
7. Independently verify the result and retain evidence of exactly what happened.
8. Learn reusable, evidence-backed methods without treating one successful patch as universal truth.
9. Continue product work over time while keeping the owner informed and in control of consequential actions.

The product promise is not “AI writes code”. It is: **NyaNinja creates, understands and evolves software through reality-tested intelligence. Every consequential change earns its proof.**

## 2. Architectural invariants

These are system-wide constraints, not preferences:

- **One Operator owns lifecycle truth.** There is one authoritative project/mission/revision state machine, one journal and one evidence graph. Specialists are capabilities invoked by the Operator, not autonomous systems with competing histories.
- **Intent, source and reality are distinct.** A prompt, a source tree and a successful browser session are different kinds of evidence. None substitutes for the others.
- **The model proposes; enforcement code disposes.** Model instructions are never a security boundary. Authorization, path scope, network policy, budgets and approvals are enforced by execution adapters.
- **Evidence is first-class data.** Every status has provenance, scope, revision, environment and freshness. Missing evidence is not success.
- **A candidate cannot grade itself.** Candidate code cannot modify the acceptance contract, protected tests, policy, verifier or experiment configuration used to evaluate that candidate.
- **Baseline immutability.** Experiments begin from an identified baseline. Candidate workspaces are isolated. A rejected candidate cannot contaminate the baseline.
- **No blind retries of ambiguous side effects.** If an operation times out after it may have started, record unknown; reconcile before retrying.
- **Durable coordination.** Mission state, event sequence allocation, leases, approvals and idempotency must survive worker restarts and concurrent requests.
- **Least privilege by construction.** Capabilities are narrowly scoped to project, mission, paths, commands, network destinations, time, cost and expiry.
- **Incremental work is the default.** Reuse valid artifacts and tests only when their complete dependency and environment fingerprints match.

## 3. Logical architecture — one system, six capabilities

These are boundaries in code and contracts, not six agents, services or databases.

### 3.1 Product Intelligence

Builds and maintains the Product Twin: a structured model of what the product is supposed to be and how it is actually composed.

Responsibilities:
- Normalize user intent into outcomes, user journeys, acceptance criteria and constraints.
- Maintain product surfaces, routes, roles, data entities, integrations and architecture dependencies.
- Capture design tokens, responsive rules, accessibility expectations and non-functional budgets.
- Track assumptions and uncertainty separately from confirmed facts.
- Compare the expected product with source and observed runtime state.

The Product Twin is versioned with the project. It is not a free-form summary and must not silently rewrite owner-approved requirements.

### 3.2 Operator and Orchestration

Owns missions, planning, tool selection, parallelism, progress, interruption and recovery.

Responsibilities:
- Convert goals into a dependency-aware plan with explicit completion criteria.
- Select models, tools and specialist capabilities based on task type, quality, uncertainty, latency, cost and risk.
- Run independent research and analysis in parallel when doing so reduces total time or uncertainty.
- Keep a mission running while accepting new user messages. A question is appended to the mission conversation; it does not implicitly cancel or reset the build.
- Support pause, resume, cancel, checkpoint and recovery with durable state transitions.
- Prevent conflicting writes through durable leases and revision compare-and-swap.

A mission is not a model conversation. It is a durable work object with a conversation attached.

### 3.3 Reality Engine

Observes the real product and produces structured observations.

For web products, collect as appropriate:
- Browser screenshots at defined viewport/device profiles.
- URL, navigation, DOM and accessibility tree.
- Console errors, uncaught exceptions and failed network requests.
- Interaction traces and user-journey outcomes.
- Layout overflow, clipping, responsiveness and visual differences.
- Core Web Vitals/performance measurements and resource budgets.
- Build/runtime logs and server health.

For games, add:
- Seeded playthroughs and replayable input traces.
- State-transition and rendering assertions.
- Frame-time, input latency, collision and progression observations.
- Scenario coverage and reproducible regression seeds.

Reality observations must identify the exact revision, environment, scenario, viewport/device, tool version and timestamp.

### 3.4 Evolution Engine

Turns observed gaps into controlled improvements.

Responsibilities:
- Rank gaps by user impact, severity, confidence, reversibility and cost.
- Generate multiple hypotheses only when competing explanations are plausible.
- Select the next experiment using expected information gain and expected product value.
- Create isolated candidate workspaces from the same immutable baseline.
- Restrict candidate writes to approved source paths.
- Keep evaluation contracts and verifier inputs frozen.
- Run targeted tests first, then escalate based on risk and dependency impact.
- Compare candidates using hard gates and a Pareto frontier, not a single opaque score.
- Promote only through an explicit owner/project revision transition.

A candidate score can inform a decision; it cannot override a failed hard gate.

### 3.5 Proof Engine

Determines what can truthfully be claimed about a change.

Proof dimensions remain separate:
- Source integrity.
- Patch scope and protected-file compliance.
- Unit/contract/integration tests.
- Build artifact.
- Runtime startup and health.
- Browser journey and visual evidence.
- Accessibility and performance.
- Security and policy.
- Production deployment and post-deploy observation.

Each dimension has a state: not_run, passed, failed, inconclusive or unknown. A roll-up may be computed, but it must never erase the underlying dimensions or convert missing evidence into a pass.

Proof quality has at least six independent properties:
1. **Integrity** — evidence bytes and source revision are bound to digests.
2. **Authenticity** — the producer and execution environment are identified.
3. **Relevance** — the evidence tests the claim being made.
4. **Sufficiency** — enough scenarios and checks were run for the risk.
5. **Independence** — evaluation is not controlled by the candidate that is being evaluated.
6. **Freshness** — the evidence still applies to the current source, dependencies and environment.

A SHA-256 digest proves identity/integrity of bytes, not that a test was meaningful or that a browser observation was honest.

### 3.6 Intelligence Memory

Stores reusable engineering knowledge as evidence-backed records.

A learned pattern (“gene”) includes:
- The problem signature and context in which it was observed.
- The proposed intervention and exact source changes.
- Applicable framework/runtime/dependency constraints.
- Baseline and candidate fingerprints.
- Verification results, regressions and failed hypotheses.
- Confidence, sample count, expiry and known counterexamples.

Memory retrieval is conditional. A pattern is suggested only when the current project context matches its applicability conditions. Failed experiments and negative lessons are retained. A single success does not become a universal rule.

## 4. Canonical domain model

The initial domain should stay deliberately small. Introduce a new entity only when it has a distinct lifecycle or ownership boundary.

| Entity | Purpose | Authoritative owner |
|---|---|---|
| Organization / Owner | Identity, permissions, approvals and policy defaults | Identity/Guard adapter |
| Project | Durable product identity and configuration | Operator |
| ProductTwin | Versioned intent, journeys, constraints and architecture model | Product Intelligence |
| Mission | A bounded goal, plan, conversation and lifecycle | Operator |
| Revision | Immutable source state and parent relationship | Project repository adapter |
| Artifact | Build output or generated asset, content-addressed | Artifact store |
| Observation | A structured fact observed in source/build/runtime/browser | Reality Engine |
| Hypothesis | A falsifiable explanation for a gap | Evolution Engine |
| Experiment | Frozen baseline, candidate, scenario and evaluation policy | Evolution Engine |
| EvidenceRecord | A provenance-bound result from a specific producer | Proof Engine |
| Decision | Promote, reject, hold or request human review | Operator + owner policy |
| MemoryRecord | A context-bounded reusable learning | Intelligence Memory |
| CapabilityGrant | A scoped, expiring authorization for an action | Guard |

Relationships are explicit: Mission targets Project; Mission uses a ProductTwin version; Experiment starts from Revision; Candidate Revision is derived from the baseline; Observation refers to an exact revision/environment; EvidenceRecord supports or contradicts a claim; Decision consumes evidence; MemoryRecord references its supporting experiments and outcomes.

## 5. Mission lifecycle and concurrency

Suggested lifecycle:

accepted → understanding → planned → executing → verifying → completed

Non-happy-path states:
- waiting_for_input
- waiting_for_approval
- paused
- cancelling
- cancelled
- failed
- needs_reconciliation

Every transition is a durable event with:
- Mission ID and project ID.
- Monotonic per-mission sequence.
- Expected prior state/version.
- Actor/capability identity.
- Timestamp.
- Correlation and causation IDs.
- Payload schema version.
- Idempotency key where applicable.

Concurrent user messages do not create competing mission owners. They append to the mission stream. The Operator decides whether the new message is a clarification, a new requirement, a request for status, a pause/cancel instruction or a separate mission.

Use durable leases for mutable project work. A lease contains owner, resource scope, expiry and fencing token. Every write checks the fencing token and expected project revision. An in-memory lock is not sufficient across isolates or restarts.

## 6. Capability and execution contract

A tool definition contains:
- Stable name and version.
- Input/output JSON Schema.
- Risk class (read, write, external).
- Required capabilities.
- Allowed project/resource scope.
- Timeout, output and cost ceilings.
- Network/secret requirements.
- Idempotency semantics.
- Cancellation behavior.
- Evidence emitted on success, failure and uncertainty.

The model can request a tool call. It cannot grant itself permission.

For consequential actions, authorization should issue a one-time permit bound to:
- Exact tool and tool version.
- Canonical argument digest.
- Project and mission.
- Resource/path/network scope.
- Maximum cost/time.
- Expiry.
- Idempotency key.
- Approval identity and policy version.

The executor atomically reserves/consumes the permit, performs the action and appends an execution receipt. A policy decision without executor enforcement is not a security control.

## 7. Candidate isolation and evaluation

A Git worktree is useful version-control isolation, but it is not a security sandbox. Candidate code must execute in an environment that enforces process, filesystem, network, CPU, memory, time and secret boundaries.

Minimum experiment protocol:
1. Pin baseline revision, dependency lockfiles, runtime image and environment fingerprint.
2. Freeze ProductTwin acceptance criteria, tests, security policy and evaluation scenario.
3. Create one or more isolated candidate workspaces.
4. Apply only allowlisted source changes.
5. Run syntax and targeted checks.
6. Run the same pinned scenarios/seeds against baseline and candidate.
7. Run independent holdout checks and, where useful, mutation/metamorphic/adversarial tests.
8. Compare hard gates, user outcomes, visual quality, accessibility, performance, reliability, cost and latency.
9. Produce an evidence packet and recommendation.
10. Promote through a revision compare-and-swap only if policy permits; otherwise request approval.

Do not let the same candidate modify both the product and its evaluator during one experiment. If evaluation criteria need to change, create a separately reviewed contract revision and rerun the experiment.

## 8. Efficient build and verification graph

Use a content-addressed dependency graph rather than “run everything” or “test only changed files” as unconditional rules.

A node fingerprint should include:
- Source input digests.
- Dependency/lockfile digest.
- Toolchain and runtime image digest.
- Relevant environment configuration (never secret values).
- Command and arguments.
- Test data/seed.
- Output schema/version.

A cached result is reusable only when every declared input matches and the evidence remains within its freshness policy. If dependency impact is unknown, the graph is incomplete, a protected contract changed, or risk is high, escalate to broader verification.

## 9. Product creation vertical slice — web app

The first end-to-end proof should create a responsive, modern web application from a natural-language brief.

1. Capture intent, users, journeys, acceptance criteria, constraints and unknowns in ProductTwin.
2. Research relevant technologies, patterns and visual references in parallel where useful.
3. Produce a concise design direction, design tokens, page map and interaction model.
4. Generate the application and supporting assets in an isolated workspace.
5. Build an artifact with a content-addressed manifest.
6. Start the product in a constrained runtime.
7. Run desktop and mobile journeys; capture screenshots, accessibility tree, console/network and performance.
8. Compare observed behavior with ProductTwin and rank gaps.
9. Seed a known defect in a controlled test fixture; verify the system detects it, forms a diagnosis, repairs it and independently proves the repair.
10. Produce a user-readable proof packet with preview, screenshots, changed files, test outcomes and remaining limitations.

This single scenario validates intent → plan → code → build → runtime → browser → diagnosis → repair → proof. Do not expand into dozens of integrations before this vertical works reliably.

## 10. Guardrails and autonomy levels

Autonomy is action-specific, not a single “agent mode” toggle.

- **Level 0 — Observe:** inspect, explain, research and propose.
- **Level 1 — Reversible project work:** edit isolated candidate files and run bounded tests.
- **Level 2 — Candidate promotion:** update project revision after proof and policy checks.
- **Level 3 — External side effects:** deploy, publish, message, spend, modify accounts or access sensitive resources only with explicit scoped approval unless the owner has separately configured a narrowly bounded standing grant.

Production deployment is never inferred from permission to edit source. Rollback must identify the prior artifact/revision, execute the rollback and verify the resulting runtime state.

## 11. Implementation sequence

### P0 — Contract and truth foundation
- Capability map with evidence and maturity labels.
- Canonical event, ProductTwin and evidence schemas.
- Explicit state vocabulary and transition rules.
- Threat model and non-goals.
- One golden end-to-end scenario.

### P1 — Durable Operator
- Durable mission/project store and event sequence.
- Idempotency and fencing-token leases.
- Resume, pause, cancellation and user-message append.
- Provider adapters and typed model response validation.

### P2 — Reality and proof
- Runtime adapter and browser observation adapter.
- Screenshot/evidence artifact store.
- Source/build/browser evidence separation.
- Independent verifier and proof packet.

### P3 — Safe evolution
- Enforced sandbox and capability permits.
- Candidate workspace lifecycle.
- Frozen evaluation contracts.
- Baseline/candidate experiment runner.

### P4 — Product intelligence and memory
- ProductTwin extraction/update workflow.
- Gap and hypothesis model.
- Evidence-backed memory with applicability conditions.
- Project Memory v1: owner-scoped retrieval from the existing Mission journal, with source Mission IDs and current workspace manifest context; see [project-memory.md](project-memory.md).
- Mission Library v1: owner-authenticated history index and read-only conversation restoration on the existing Mission journal; see [mission-library.md](mission-library.md).
- Active experiment selection.

### P5 — Product verticals
- Web apps first.
- Games as a complex vertical using the same mission/revision/evidence contracts.
- Asset production as a capability with content-addressed outputs, not a parallel product registry.

### P6 — Controlled production autonomy
- Approval workflows and deployment adapter.
- Post-deploy reality checks.
- Verified rollback and incident recovery.
- Measured autonomy expansion based on evidence.

## 12. Explicit non-goals

Do not build:
- A swarm of agents each owning their own memory and journal.
- A second job engine beside the Operator.
- A parallel artifact registry beside the content-addressed artifact model.
- A dashboard/control-room as the primary user experience.
- An unrestricted shell exposed to the model.
- A “self-improving” loop that can edit its own evaluator and declare success.
- A single opaque quality score that hides failed hard gates.
- An automatic deploy path that treats code generation or unit tests as sufficient proof.

## 13. Exit criteria for the architecture phase

Architecture is ready for implementation only when:
- Every capability has an owner, input/output contract and maturity status.
- Every state transition and side effect has an enforcement point.
- ProductTwin and evidence schemas are versioned and validated.
- The vertical slice has deterministic acceptance criteria.
- The candidate isolation threat model is explicit.
- A mission can be interrupted, resumed and reconciled without duplicate side effects.
- A failed or missing check cannot be represented as passed.
