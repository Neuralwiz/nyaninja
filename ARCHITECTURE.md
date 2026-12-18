# Architecture decisions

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


## Ecosystem ownership

The canonical product/repository ownership and selective-reuse rules live in [Ecosystem source-of-truth and selective adaptation](docs/architecture/ecosystem-source-of-truth.md). NyaNinja is the only home of NyaNinja WebAgent. Ninja remains a separate product; Agent is a frozen legacy experiment; Serpent and Serpent Omega are reference sources, not competing runtimes. Any useful ideas must be adapted into the existing NyaNinja Operator/Mission/policy/journal/evidence path, never imported as a second agent stack.

## Implemented orchestration slice

`src/core/agent-loop.mjs` provides a provider-neutral bounded loop. `ToolRegistry` is the explicit tool surface; `authorizeTool` is mandatory; external-risk actions are held for approval; and `answerPolicy` must validate final prose against the current run's receipts, with one no-tool repair attempt. Exact tool arguments receive deterministic idempotency keys. A tool timeout is recorded as `unknown`, and that action is not automatically repeated. `RunJournal` appends sequence-numbered SHA-256 chained receipts and can hydrate/verify a compatible store. The included store is currently in-memory; durable DO persistence and the actual model/tool adapters remain future integration work.

## Evidence ledger boundary

`src/core/evidence-ledger.mjs` appends typed evidence through the existing `RunJournal`; it does not own storage, sequence allocation or a second event history. Optional HMAC-SHA256 proves possession of a shared key only. Journal integrity, MAC verification, semantic validity and evidence sufficiency remain separate fields. Experiment 001 records its trace digests through this adapter. The current store is still in-memory, and the ledger is not a release authorization mechanism.


## Runner Bridge

`src/runner/runner-bridge.mjs` defines a provider-neutral job lifecycle with idempotent enqueue, versioned atomic claims, expiring job-scoped capabilities, bounded retries, source/evaluator-bound results, bridge-signed receipts and a separate verifier identity. The in-memory store is a test/reference adapter; a SQLite-backed Durable Object storage adapter is implemented but not deployed. Neither adapter executes code, authenticates a deployed poll endpoint, provides a sandbox or independently attests runner claims. See `docs/architecture/runner-fabric.md`.
