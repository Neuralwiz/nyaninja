# Architecture decisions

Development priority is owned by the [active engineering focus](docs/strategy/engineering-core-focus-2026-12-21.md); contributor rules are in [AGENTS.md](AGENTS.md). Historical designs do not establish current runtime behavior. Prefer one verified end-to-end path over multiple partially connected abstractions.

## One Operator, capability modules
NyaNinja has one authoritative task/project lifecycle. Research, coding, design, browser work, games, assets and evolution are coordinated capabilities—not competing agents with separate truths or journals.

## Enforcement below the model
The model proposes. Policy authorizes. An execution adapter performs only authorized operations and records what happened. Prompt instructions are not a security boundary.

## Source-bound evidence
Receipts bind source and candidate SHA-256 digests, exact argv, exit codes, execution state and evidence references. Missing evidence is `not_run`, never success. Test, build, runtime, browser and deployment evidence remain distinct.

## Frozen evolution baselines
A candidate starts from a recorded baseline. Candidate write paths are technically allowlisted. Tests, contracts, security policies and workflow gates are protected. Evaluation rules are frozen during an experiment.

## Incremental implementation
Build and test one vertical slice at a time. Avoid placeholder directories, duplicate registries, parallel job engines and broad dependencies until a demonstrated requirement justifies them.


Capability acquisition searches registered tools, verified executable packages and reference skills before synthesizing a candidate. Isolated scripts execute only through the Laboratory/Repair Sandbox boundary. See [Capability evolution v1](docs/architecture/capability-evolution-v1.md). Algorithm contracts, Pareto comparison and restart reuse are described in [Algorithm evolution v1](docs/architecture/algorithm-evolution-v1.md).

## Ecosystem ownership

The canonical product/repository ownership and selective-reuse rules live in [Ecosystem source-of-truth and selective adaptation](docs/architecture/ecosystem-source-of-truth.md). NyaNinja is the only home of NyaNinja WebAgent. Ninja remains a separate product; Agent is a frozen legacy experiment; Serpent and Serpent Omega are reference sources, not competing runtimes. Any useful ideas must be adapted into the existing NyaNinja Operator/Mission/policy/journal/evidence path, never imported as a second agent stack.

## Implemented orchestration slice

`src/core/agent-loop.mjs` provides a provider-neutral bounded loop. `ToolRegistry` is the explicit tool surface; `authorizeTool` is mandatory; external-risk actions are held for approval; and `answerPolicy` must validate final prose against the current run's receipts, with one no-tool repair attempt. Exact tool arguments receive deterministic idempotency keys. A tool timeout is recorded as `unknown`, and that action is not automatically repeated. `RunJournal` appends sequence-numbered SHA-256 chained receipts and can hydrate/verify a compatible store. The in-memory store is a reference/fallback adapter. `src/runner/runtime-factory.mjs` composes a remote Durable Object journal, hydrates it before appending, and conditionally binds checkpoint, task, workspace and project-memory stores. `src/runner/chat-runtime.mjs` selects durable or ephemeral runtime composition for chat and reports the mode. `worker-api.mjs` routes HTTP and re-exports the public chat contract. Production availability still requires the corresponding coordinator methods and configuration.

## Evidence ledger boundary

`src/core/evidence-ledger.mjs` appends typed evidence through the existing `RunJournal`; it does not own storage, sequence allocation or a second event history. Optional HMAC-SHA256 proves possession of a shared key only. Journal integrity, MAC verification, semantic validity and evidence sufficiency remain separate fields. Experiment 001 records its trace digests through this adapter. The ledger inherits the journal's selected persistence adapter and is not a release authorization mechanism.


## Runner Bridge

`src/runner/runner-bridge.mjs` defines a provider-neutral job lifecycle with idempotent enqueue, versioned atomic claims, expiring job-scoped capabilities, bounded retries, source/evaluator-bound results, bridge-signed receipts and a separate verifier identity. The in-memory store is a test/reference adapter; a SQLite-backed Durable Object storage adapter is implemented but not deployed. Neither adapter executes code, authenticates a deployed poll endpoint, provides a sandbox or independently attests runner claims. See `docs/architecture/runner-fabric.md`.

## Documentation authority and maturity

This file records the small set of system-wide architecture invariants. It is not a feature inventory or a deployment attestation.

- `README.md` is the entry point and links to the operational and verification contracts.
- `AGENTS.md` governs repository work; `SECURITY.md` governs security boundaries and reporting.
- `docs/operations/production-worker.md` is authoritative for production Worker identity, bindings and live checks.
- `docs/architecture/development-fast-lane.md` is authoritative for CI, test tiers and release gates.
- `docs/architecture/mission-task-execution.md` is the detailed Mission/task lifecycle contract.
- `docs/architecture/unified-mission-admission.md` owns observation-derived Mission admission and GitHub event ingestion.
- `docs/architecture/mission-integrity-invariants.md` owns the executable Mission integrity checks and the minimal Reliability Laboratory.
- `docs/architecture/closed-loop.md` owns the engineering loop contract; `closed-loop-intelligence-map.md` is its source-navigation companion, not another loop.
- `docs/architecture/cognitive-skill-engine-v1.md` owns skill admission and reuse; `cognitive-flywheel-v1.md` explains the feedback integration.
- `docs/architecture/product-reality-loop.md` owns product observation and repair proof boundaries; `adaptive-product-intelligence.md` describes the adaptive implementation.
- `docs/architecture/autonomous-engineering-integration-plan.md` owns integration acceptance criteria, not work ordering.
- `docs/strategy/engineering-core-focus-2026-12-21.md` owns active priorities; the collaboration charter owns long-term research and collaboration principles. Its original game-first sequence is historical.
- Superseded December 3 planning and research are retained in [Git history](https://github.com/Neuralwiz/nyaninja/tree/e5f75c3b4c2fde3712771c6b0a4f788f3eba63f6/docs/architecture), not active implementation instructions.
- Dated audits, capability maps and roadmaps are point-in-time records. Their dates and inspected SHAs define their scope; they must not be treated as current state without a fresh source, test and deployment check.

When documents disagree, prefer current executable code and its tests for implementation, the named operational contracts for their respective domains, and the newest verified evidence for status. A design document never proves that a capability is connected or deployed. Update an existing authoritative document rather than creating another index or parallel plan.