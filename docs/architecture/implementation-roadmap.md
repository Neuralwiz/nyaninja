# NyaNinja — implementation roadmap to an evidence-driven engineering operator

> **Historical reference plan, not the active execution queue.** This long-form roadmap was grounded in the 2026-12-03 repository snapshot below. It preserves useful architecture decisions and acceptance ideas, but its phase status and task ordering are not current. Use `docs/architecture/development-fast-lane.md` for current verification/release gates and inspect current source/issues before selecting work.

Status: **historical proposed execution plan grounded in the repository snapshot below**  
Repository: `Neuralwiz/nyaninja`  
Snapshot inspected for the original roadmap: `548fe57c9a907b11d6df697f8d2fae28341e0f0c` (2026-12-03). The current Core–Adapter–Product boundary implementation is recorded in the later sections and at commit `ee4f0fda826f996fd8b17ff6d388548fee56c4b1`.  
Purpose: turn the existing trust, repair and experiment foundations into one usable, durable, reality-tested engineering system.

This is an implementation roadmap, not a claim that the target capabilities already exist. The phase gates are acceptance criteria. A phase is not complete because code or documentation was added; it is complete only when its required tests and runtime evidence exist.

---

## 0. Executive decision

Build NyaNinja as **one Operator with a durable mission lifecycle and replaceable capabilities**. The Operator owns project and mission truth. Models propose plans, hypotheses and tool calls. Executable policy authorizes them. Sandboxed executors perform them. Independent verifiers evaluate outcomes. The journal binds every consequential action and conclusion to its source, environment and evidence.

The product should become capable of this repeatable cycle:

`intent → inspect → model → plan → experiment → execute → observe → challenge → decide → learn`

The differentiator is not the number of agents or models. It is the system's ability to move from an uncertain problem to a bounded change with independently checkable evidence, then reuse the resulting knowledge only within the scope in which it was validated.

### Non-negotiable architecture decisions

1. **One Operator, one mission truth.** Specialists are capabilities, not autonomous agents with separate project state or journals.
2. **One append-only event/evidence history.** Mission events, tool receipts, experiment events and evidence references share a durable sequence and provenance model. Runner job state is an execution sub-resource, not a competing mission lifecycle.
3. **Policy is enforced below the model.** Prompts and model reasoning are not security controls.
4. **Candidates cannot grade themselves.** Candidate code cannot change the evaluator, protected tests, policy, schemas, holdout data or CI gates used to evaluate that candidate.
5. **Evidence is multidimensional.** Source, test, build, runtime, browser, visual, security and deployment statuses remain separate.
6. **Unknown is a real state.** Timeouts, missing receipts, stale observations and ambiguous side effects never become success.
7. **Isolation is an execution property.** A worktree or temporary directory is not a security sandbox.
8. **Learning is scoped.** A pattern is reusable only with explicit applicability, evidence, counterexamples and expiry/revalidation rules.
9. **Promotion is a separate decision.** A passing experiment does not silently grant production deployment permission.
10. **Incremental vertical slices beat speculative frameworks.** No new engine is added without an end-to-end use case and a measurable acceptance gate.

---

## 1. Historical repository reality (2026-12-03; not current)

**Do not use the following inventory to determine missing capabilities today.** The current runtime factory hydrates a remote Durable Object journal and conditionally composes durable stores; the Worker contains model and browser integration paths. These source facts supersede the corresponding historical absence claims, but do not establish live deployment. Start with [Mission Core integration map](mission-core-integration-map.md), [Closed-loop intelligence map](closed-loop-intelligence-map.md), and the [active engineering focus](../strategy/engineering-core-focus-2026-12-21.md). Preserve this section only as decision history.

The plan starts from the actual source tree, not from the intended architecture.

| Area | Present in source | Boundary that remains |
|---|---|---|
| Agent loop | `src/core/agent-loop.mjs`: bounded provider-neutral think/tool/receipt loop; mandatory authorization and answer policy; deterministic idempotency; timeout becomes unknown | No production model adapter wired into the Operator; default journal/idempotency are in-memory |
| Mission lifecycle | `src/core/mission-state.mjs`: deterministic reducer and transition validation | No durable event store, cross-worker lease or complete recovery coordinator |
| Journal/evidence | `src/core/journal.mjs`, `src/core/evidence-ledger.mjs`: sequence/hash chain and typed evidence | Current agent-loop path is not yet backed by the SQLite DO store; integrity does not prove semantic truth |
| Policy | `src/policy/approval-gate.mjs`, `src/policy/write-scope.mjs` | Need a unified permit contract enforced at the executor for every write/external action |
| Repair | `src/repair/repair-agent.mjs`, `bubblewrap-executor.mjs`, `change-capsule.mjs`, Ollama adapter | Real-model proof is narrow; evaluator coverage is fixture-specific; no general project repair service |
| Self-repair proof | GitHub workflow invokes Ollama/Qwen, Bubblewrap, a fresh verification VM and temporary Git CAS/rollback | This proves a narrow acceptance path, not general production autonomy |
| Runner Bridge | `src/runner/runner-bridge.mjs`: idempotent jobs, CAS claims, leases, scoped capabilities, signed receipt, separate verifier identity | It is not a deployed runner process or hostile-code sandbox |
| Durable control plane | Worker API, `RepairCoordinator`, SQLite DO store adapter and `wrangler.jsonc` exist | Worker/secrets/DO migration have not been proven live; DO adapter is not yet the Operator's RunJournal adapter |
| Experiment 001 | Deterministic toy world, adversarial evolution, minimized counterexample, candidate comparison and volatile promotion/rollback | Not a real physics engine, real product or durable production experiment service |
| Browser/game proof | Playwright browser-game fixture and proof script exist | Narrow deterministic game fixture; live model repair and generic product/browser observation are not connected |
| Reality Vision | `src/reality/visual-evidence.mjs`: synchronized evidence contract and pixel heuristics | No general browser capture adapter, renderer integration, artifact store or VLM adapter |
| Pattern learning | `src/patterns/pattern-engine.mjs`: evidence-referenced pattern cards, candidate discovery, lineage and proof gate | In-memory projection; not durable, not a general causal graph, and not a calibrated strategy optimizer |
| Product model | `schemas/product-twin.schema.json` | Schema exists; full ProductTwin lifecycle, compiler and source/runtime reconciliation are not yet implemented |
| Tool registry | `src/core/tool-registry.mjs` | Input schema is exposed but validation must be enforced at the trusted executor boundary |

### Historical status clarification at the original snapshot

The SQLite-backed Durable Object store adapter and Cloudflare Worker/DO control-plane source already exist. The missing pieces are **deployment and live verification**, and **wiring durable storage into the Operator journal and mission lifecycle**. Do not describe this as “no durable adapter exists”; do not describe it as “durable Operator is complete” either.

Likewise, a local Ollama proof and a Playwright fixture are real executable slices, but neither establishes a production model service or a general browser/reality pipeline.

### Historical snapshot validation commands (check current package scripts before running)

Run these against the exact commit before implementation and preserve the outputs:

- `npm test`
- `npm run experiment:001`
- `npm run repair:acceptance`
- `npm run repair:self-proof` (requires the configured Ollama model and Linux Bubblewrap environment)
- `npm run repair:self-verify` (requires the corresponding proof artifacts)
- `npm run repair:adversarial-proof` and `npm run repair:adversarial-verify`
- `npm run game:browser-proof` (requires Playwright/Chromium setup)
- `npm run genome:scan`
- `npm run integrity:verify`

Record which commands were actually run, environment details and exact exit codes. A command that could not run is `not_run`, not passed.

---

## 2. Target architecture: one system, explicit boundaries

Keep the existing six-capability direction in `docs/architecture/blueprint.md`. This roadmap makes the implementation order and contracts explicit.

### 2.1 Operator (authoritative coordinator)

Responsibilities:
- Accept a user goal and bind it to owner, project and policy.
- Create/update a durable Mission.
- Call capability adapters through the typed tool registry.
- Enforce budgets, approvals, cancellation and write scopes.
- Persist every state transition before acknowledging it.
- Reconcile uncertain external effects before retrying.
- Decide hold, request approval, promote or rollback from evidence and policy.

The Operator does not contain model-specific prompt logic, browser implementation or sandbox internals.

### 2.2 Product Twin / World Model

Do not build a second “world model database”. Evolve the existing ProductTwin schema and bind it to the existing journal/evidence graph.

The model has four distinct classes of record:
- **Intent:** owner-approved outcomes, user journeys, non-goals and quality targets.
- **Structure:** source components, routes, APIs, data entities, dependencies and deployment resources.
- **Observed state:** facts collected from source, build, runtime and browser, each bound to a revision/environment.
- **Knowledge state:** assumptions, hypotheses, contradictions and unknowns.

Every assertion carries provenance and a status. “Observed” means a specific tool returned a result; “verified” means a defined independent check supports a claim. A model-generated confidence score is not a calibrated probability unless calibration is measured on held-out cases.

### 2.3 Intelligence capabilities

Implement as pure functions or bounded adapters invoked by the Operator:

- Mission Compiler: intent → typed mission contract and proof obligations.
- World Model updater: evidence → versioned project model.
- Hypothesis Engine: gap → falsifiable alternative explanations.
- Experiment Planner: hypotheses → ranked, bounded experiment proposals.
- Causal analysis: intervention/observation records → scoped causal claims.
- Discovery: inspected project → evidence-backed opportunities.
- Pattern Memory: outcomes → context-bounded reusable methods.
- Model Router: task classification and measured provider selection.

These are capabilities, not new agents, schedulers or stores.

### 2.4 Execution and reality capabilities

- Repository adapter: inspect exact commit, construct candidate and produce patch/artifact digests.
- Runner adapter: execute bounded jobs with short-lived scoped capabilities.
- Browser adapter: execute repeatable user journeys and collect structured observations.
- Runtime adapter: start/stop product and collect logs/health/telemetry.
- Artifact adapter: immutable content-addressed artifacts and manifests.
- Deployment adapter: separate approval-gated deploy, post-deploy observation and rollback.

### 2.5 Proof and governance

- Proof Governor: deterministic decision over required evidence and declared outcomes.
- Independent verifier: evaluates candidate in a separate trust domain.
- Meta-verification: measures verifier sensitivity using controlled mutants and known-bad cases.
- Approval gate: requires an owner/policy decision for high-impact or irreversible actions.
- Evidence ledger: binds claims to source, candidate, evaluator, environment and producer.

A digest establishes byte identity, not truth. A signature establishes key possession and message integrity, not that the signer ran the claimed test. A green test establishes only what that test actually checks.

---

## 3. Canonical contracts to implement or extend

Avoid creating parallel schemas where existing ones can be extended compatibly. Every schema change needs versioning, migration tests and backward-compatibility rules.

### 3.1 Mission Contract v1

Extend `schemas/mission-event.schema.json` and the existing mission reducer with a separate immutable mission specification:

Required fields:
- `missionId`, `projectId`, `ownerId`, `schemaVersion`
- `goal`, `outcomes[]`, `nonGoals[]`
- `acceptanceCriteria[]` (each with criterion ID, test method, severity and evidence kind)
- `constraints` (scope, time, cost, data, network and technology)
- `assumptions[]` (statement, status, validation method, source)
- `riskClass`, `requiredApprovals[]`
- `baselineRevision`, `productTwinVersion`
- `createdAt`, `createdBy`, `approvalState`

Rules:
- Preserve the original user goal verbatim.
- Model-generated interpretation is a proposal until owner-approved where required.
- Conflicting or impossible criteria block execution or require clarification.
- A criterion without a measurable/observable acceptance method cannot be reported as verified.

### 3.2 Hypothesis Contract v1

Create `schemas/hypothesis.schema.json` only when the first working engine is ready.

Fields:
- hypothesis ID and mission/project IDs
- claim and scope
- supporting and contradicting evidence references
- predicted observations
- falsification conditions
- experiment references
- status: `proposed | supported | rejected | inconclusive | superseded`
- creator/model metadata and timestamps

Rules:
- Do not require exactly three hypotheses. Generate alternatives when evidence supports meaningful competing explanations.
- Keep observations separate from interpretations.
- A hypothesis cannot become a verified fact solely because a model rates it highly.
- Preserve rejected hypotheses and the evidence that rejected them.

### 3.3 Experiment Contract v1

Fields:
- experiment ID, mission ID, hypothesis IDs
- immutable baseline revision and environment fingerprint
- candidate revision/artifact digest
- frozen evaluator/test-contract digest
- scenario IDs, seeds and holdout-set identifier
- budget and capability permit references
- exact commands/tool versions
- observations, evidence IDs and outcome
- status: `queued | running | passed | failed | inconclusive | unknown | cancelled`

Rules:
- Candidate, evaluator and holdout are separately permissioned.
- Same baseline and scenario should be replayable where determinism is claimed.
- Non-deterministic tests record seed and variance; do not pretend they are deterministic.
- An experiment can support a narrow claim only.

### 3.4 EvidenceRecord v1

Use and carefully extend `schemas/evidence-record.schema.json`, not a second receipt format.

Add only fields needed for:
- claim IDs and explicit claim scope
- producer identity/version and trust domain
- source/candidate/evaluator/holdout digests
- runtime image/toolchain/dependency/config fingerprints
- scenario, seed and invocation
- raw artifact/log references and digests
- independence declaration and verifier identity
- freshness/expiry and limitations

Keep status dimensions separate. Never collapse `not_run`, `unknown`, `inconclusive` or `failed` into `passed`.

### 3.5 Capability Permit v1

One-time permit issued by policy and consumed by executor. Bind it to:
- exact tool name/version and canonical argument digest
- owner/project/mission
- exact repository and allowed path roots
- network policy and secret references (never secret values)
- CPU, memory, process, time, output and cost limits
- expiry, nonce, idempotency key and policy version
- approval identity when needed

The executor revalidates the permit at execution time. A model cannot create, widen or renew its own permit.

---

## 4. Implementation phases and acceptance gates

Phases are ordered by dependency. Work may overlap only when contracts are stable and one phase does not weaken another's gate.

### Phase 0 — Baseline and proof inventory

**Goal:** establish the exact starting state and remove contradictory status claims.

Work:
1. Run the snapshot validation commands and archive outputs as CI artifacts.
2. Record current main SHA, workflow run IDs, model version, OS/kernel, Bubblewrap version and Playwright/Chromium version.
3. Reconcile README, current-state audit, Runner Fabric and control-plane docs so “implemented”, “wired”, “deployed” and “verified” mean different things.
4. Add a capability status table with source paths, test names, current evidence and missing gate.
5. Add a protected-path list for evaluator, schemas, policy, workflows and security-critical files.

Acceptance:
- A reproducible baseline report exists for the exact commit.
- No planned or unrun capability is described as passed.
- CI can detect modifications to protected evaluation assets.

### Phase 1 — Durable Operator spine

**Goal:** make mission and run state survive process/Worker restarts.

Primary files:
- Extend `src/core/journal.mjs` behind a storage interface.
- Adapt `src/runner/durable-object-store.mjs` or add a dedicated journal adapter without duplicating storage semantics.
- Extend `src/runner/repair-coordinator.mjs` and Worker routing only where required.
- Wire the durable journal into `src/core/agent-loop.mjs` and the mission event path.
- Add migrations and recovery tests.

Required store operations:
- append event atomically with monotonic per-project sequence
- idempotent append by event/idempotency key
- read by mission/run and sequence range
- compare-and-swap mission projection/version
- durable lease acquire/renew/release with fencing token
- checkpoint write/read with digest and parent sequence
- hydrate and verify the hash chain

Implementation constraints:
- One authoritative sequence allocator per project journal.
- Use SQLite transactions for sequence allocation + append; no read-then-write race.
- Mission projection is rebuildable from events; cached projection is never the source of truth.
- Runner jobs remain child execution records and cannot independently complete a mission.
- Do not store provider tokens or runner bearer secrets in mission events.
- Preserve existing records; migration must be additive and tested against old journal fixtures.

Failure tests:
- Worker/DO restart between append and response.
- Two concurrent appends to the same project.
- Duplicate idempotency key with identical and different payloads.
- Lease expiry and stale fencing token.
- Corrupt/truncated journal chain.
- Recovery after model timeout and tool timeout.
- Crash after side effect but before receipt: state becomes `unknown` and reconciliation is required.

Acceptance:
- A mission started on one Worker instance can be resumed on another from durable state.
- Sequence numbers are unique and monotonic under concurrent writes.
- Replaying an idempotent request does not repeat the side effect.
- A corrupted journal fails closed and cannot be silently reinitialized.
- All existing in-memory tests still pass through the same storage contract.

### Phase 2 — Proof Governor and executor-enforced policy

**Goal:** make “done” a deterministic decision over evidence, not model prose.

Primary files:
- Port/adapt Ninja's `src/repair-governor.mjs` into `src/policy/proof-governor.mjs`.
- Integrate with `src/core/agent-loop.mjs`, `src/repair/repair-agent.mjs` and `src/repair/change-capsule.mjs`.
- Extend approval/write-scope modules and add capability permit validation at the executor.
- Add a dedicated governor test suite.

Porting rules:
- Port the expected-versus-observed comparison, source binding, contradiction detection and progress-versus-success distinction.
- Keep progress signals (RepairPulse-like) separate from acceptance verdicts.
- Replace legacy status names only through a documented mapping to NyaNinja's status vocabulary.
- Do not copy Ninja-specific object shapes wholesale; adapt to EvidenceRecord and Change Capsule contracts.
- Model completion claims are recorded as claims, never as proof inputs.

Required decision states:
- `pass`: all required claims are supported by current, relevant, sufficient evidence.
- `fail`: a required check or outcome is contradicted.
- `not_run`: required evidence is absent.
- `unknown`: execution/observation outcome cannot be reconciled.
- `blocked`: policy/permit denies the action.
- `needs_human`: contradictory evidence, failed rollback, critical ambiguity or approval requirement.

Acceptance:
- A model saying “done” with missing evidence is rejected.
- A receipt for an old source revision cannot pass a new candidate.
- A passing top-level label cannot override a failed sub-check.
- Contradictory measurements stop promotion.
- A candidate cannot write protected evaluator/policy/schema paths.
- A permit with altered arguments, expired time, wrong mission or reused nonce is rejected.
- The same governor handles fixture repair and future product/game claims.

### Phase 3 — Real runner and deployable control plane

**Goal:** turn the existing Worker/DO source into a live coordinator plus an actual isolated execution provider.

Deployment sequence:
1. Review `wrangler.jsonc`, migrations, authentication and secret boundaries.
2. Provision separate operator, runner, verifier and receipt-signing credentials.
3. Deploy a staging Worker and verify DO migration and per-project isolation.
4. Run authenticated enqueue/claim/heartbeat/submit/verify lifecycle tests against staging.
5. Provision an ephemeral Linux runner that polls/receives bounded jobs.
6. Runner checks out the exact pinned commit and verifies source manifest before materializing the workspace.
7. Execute only approved commands in a disposable sandbox with network deny-by-default, no ambient credentials, read-only evaluator, bounded filesystem roots and enforced CPU/memory/process/time/output limits.
8. Upload artifacts to a separate store; verify digest on upload and download.
9. Run independent verifier in a separate ephemeral environment with distinct identity and no candidate write access.
10. Record every stage as separate evidence.

Important reality:
- Cloudflare Worker/DO is the control plane, not the compute sandbox.
- Bubblewrap is useful on Linux for isolation but needs an explicit threat model and hardened profile; do not claim it is a universal hostile-code boundary.
- A Git worktree is not a sandbox.
- If the runner host cannot enforce network/filesystem/process restrictions, do not run untrusted candidate code there.
- Keep the runner provider replaceable; choose the first provider based on measured isolation, reliability and cost, not branding.

Acceptance:
- Staging control-plane lifecycle works end to end.
- Runner never receives model-provider, GitHub or Cloudflare administration secrets.
- Candidate cannot read evaluator/holdout data or access unrestricted network.
- Runner and verifier identities are distinct and independently authenticated.
- Artifact bytes match the recorded digest after transfer.
- Lease expiry, runner crash and verifier crash recover without duplicate promotion.
- No production promotion is enabled yet.

### Phase 4 — Mission Compiler and Product Twin lifecycle

**Goal:** convert a natural-language request into an inspectable, testable mission.

Primary files:
- Evolve `schemas/product-twin.schema.json` compatibly.
- Add Mission Contract schema and compiler under `src/core/mission-compiler.mjs` (or equivalent core capability path).
- Add validation and conflict detection under `src/core/`.
- Persist owner-approved ProductTwin versions through the Operator journal.

Compiler pipeline:
1. Preserve original user intent.
2. Extract outcomes, actors, journeys, constraints, non-goals and quality targets.
3. Mark every model-inferred item as an assumption/proposal.
4. Detect contradictory, unmeasurable or impossible requirements.
5. Identify missing information that changes safety or acceptance.
6. Ask the owner only for blocking ambiguity; otherwise proceed with explicit assumptions.
7. Compile proof obligations and risk class.
8. Require owner approval for scope expansion or consequential decisions.

Acceptance:
- Same input plus same compiler version yields schema-valid output (semantic nondeterminism is recorded).
- Unknowns and assumptions remain visible.
- Conflicting acceptance criteria block execution or request clarification.
- Owner-approved requirements cannot be silently rewritten.
- Every acceptance criterion maps to a test, observation or explicit human review.

### Phase 5 — World Model, Hypothesis Engine and active experiment planning

**Goal:** choose investigations that reduce decision-relevant uncertainty.

Primary files:
- Add versioned project graph projection under `src/intelligence/world-model/` only after defining the record contract.
- Add `src/intelligence/hypotheses/` and `src/intelligence/experiments/` as capability modules, not independent services.
- Reuse Evidence Ledger, ProductTwin, Experiment 001 and Change Capsule.
- Keep projections rebuildable from journal events.

World Model records:
- nodes: files, modules, routes, APIs, data entities, runtime services, journeys, tests and artifacts
- edges: imports, calls, reads/writes, renders, deploys, observes and verifies
- assertions: value, source evidence, revision/environment, status and freshness
- uncertainty: unknown dependency, conflicting observation, stale map or untested assumption

Hypothesis workflow:
1. Convert an observed gap into a narrowly scoped claim.
2. Generate alternative explanations only when plausible.
3. For each explanation, state predicted observations and falsification conditions.
4. Rank candidate experiments by expected decision value, cost, risk and reversibility.
5. Run the smallest safe experiment that distinguishes hypotheses.
6. Update hypothesis status from evidence, not model confidence.
7. Stop when evidence is sufficient, budget is exhausted or the problem is underdetermined.

Do not present a numeric “uncertainty budget” as a scientifically calibrated probability. Initially use explicit unknowns and ordinal confidence with provenance. Calibrate numeric probabilities only after collecting benchmark data and measuring calibration error.

Acceptance:
- A seeded fixture with at least two plausible root causes is diagnosed through discriminating experiments.
- The engine can conclude inconclusive when evidence cannot distinguish causes.
- Experiment choice is reproducible from recorded inputs and ranking policy.
- Every conclusion links to observations and counterevidence.
- No hypothesis is auto-promoted to fact by repetition or model self-rating.

### Phase 6 — Adversarial evaluation and verifier calibration

**Goal:** measure whether the system's tests and verifier detect known bad changes.

Build a verifier calibration suite before trusting it for wider autonomous repair.

Required challenge families:
- mutation of expected behavior
- deleted/disabled assertions
- weakened thresholds
- stale source/evaluator digests
- tampered receipts and artifact bytes
- candidate attempts to modify evaluator or policy
- hidden holdout regressions
- timeout and partial side effects
- contradictory test/runtime/browser evidence
- flaky/non-deterministic outcomes

Use:
- mutation testing and seeded mutants
- property-based and fuzz tests where input spaces justify them
- differential testing against a known reference implementation
- metamorphic tests where exact expected outputs are unavailable
- minimized counterexamples retained as regression fixtures

Acceptance:
- Every known critical mutant is detected by at least one independent gate.
- False-acceptance rate is measured across a fixed, versioned challenge set.
- Sensitivity is reported by failure class, not only one aggregate score.
- Verifier failures or missing holdout evidence produce `not_run`, `unknown` or `needs_human`, never pass.
- A verifier version change triggers calibration before it can gate critical promotion.

### Phase 7 — Reality Engine: browser, runtime and visual observation

**Goal:** connect source-level changes to actual product behavior.

First vertical: web application. Reuse the existing Playwright browser-game proof as a narrow reference, then generalize the adapter.

Capture as relevant:
- exact source revision and built artifact digest
- browser/runtime version, OS/container image and viewport/device profile
- URL and navigation history
- DOM/accessibility tree and user journey events
- screenshots and visual diffs
- console errors, uncaught exceptions and failed network requests
- request timing and selected performance metrics
- server/runtime logs and health state
- interaction trace, seed and scenario ID

For visual review:
- compare target/reference, baseline and candidate under the same viewport, route, state and capture conditions
- combine deterministic layout/overflow/accessibility checks with VLM critique
- keep model critique as a review signal, not sole promotion authority
- retain original image digests; contact sheets are summaries, not replacements

Acceptance:
- A seeded browser defect is detected on desktop and mobile.
- Browser evidence binds to exact artifact and source revision.
- A stale screenshot or mismatched build cannot support a pass.
- Console/network/runtime failures remain separate from visual results.
- At least one real web application journey is executed and independently rechecked.

### Phase 8 — General project repair and creation vertical slice

**Goal:** move beyond one fixture while preserving the proof discipline.

Start with repair of a small real web repository before attempting arbitrary application creation.

First supported project profile:
- JavaScript/TypeScript web app with a known package manager and lockfile
- deterministic install/build/test commands
- explicit entry point and run command
- browser journey definition
- no privileged production credentials in the candidate environment

End-to-end task:
1. Inspect repository and identify exact revision.
2. Build ProductTwin and dependency map.
3. Establish baseline tests/build/browser journeys.
4. Introduce or locate a controlled defect.
5. Generate hypotheses and select experiments.
6. Create candidate in isolated runner.
7. Run frozen checks and browser observations.
8. Challenge with hidden holdout/mutants.
9. Produce Change Capsule with complete evidence.
10. Promote only to a disposable staging revision.
11. Re-run checks after promotion and rollback on failure.

Creation should follow after repair works: compile an approved brief, generate design/system structure, implement the app, run browser journeys, identify gaps and iterate. Do not claim “production-ready app creation” until a real application is built, run, browser-tested and evaluated against owner-approved outcomes.

Acceptance:
- At least three distinct seeded defect classes across more than one project fixture.
- At least one successful real-model repair with independent verification.
- At least one rejected bad/insufficient/tampering candidate.
- Exact rollback is proven after an injected post-promotion failure in staging.
- A product-creation task meets its declared functional, visual, accessibility and performance gates.

### Phase 9 — Evidence-backed memory and strategy evolution

**Goal:** improve future task selection without turning anecdotes into universal rules.

Start from `src/patterns/pattern-engine.mjs`; do not create a second GeneBank or memory database.

Pattern lifecycle:
- candidate → challenged → supported-in-scope → proven-in-scope → superseded/falsified
- attach originating missions, source/evaluator digests, environment, outcomes, counterexamples and applicability
- retain failed strategies and negative results
- expire or revalidate patterns when toolchain/dependencies/context materially change

Strategy experiments:
- version the plan/tool-order/model-choice strategy as data
- evaluate competing strategies on fixed tasks and held-out tasks
- measure verified success, false acceptance, cost, latency, retries and recovery
- only promote a strategy version after it improves a predeclared metric without degrading safety gates
- never allow strategy evolution to edit policy, trust roots, protected tests or verifier implementation

Acceptance:
- Learned patterns can be replayed and traced to source evidence.
- A pattern outside its applicability scope is not silently reused.
- New evidence can contradict or supersede an old pattern without rewriting history.
- Strategy improvements generalize to held-out tasks rather than only the training benchmark.

### Phase 10 — Controlled autonomy and production deployment

**Goal:** enable continuous operation only after all previous gates are demonstrated.

Autonomy levels:
- Observe: read-only discovery and reporting.
- Propose: plans and patches, no protected writes.
- Sandbox execute: bounded candidate execution.
- Staging promote: only with explicit project policy and successful proof.
- Continuous bounded operation: only pre-authorized scopes, budgets, time windows and reversible actions.

Critical/irreversible operations remain approval-gated. A policy cannot be weakened by the running agent. Trust-root, verifier, policy and permission changes require a separate reviewed release path.

Production rollout:
1. staging-only canary with a small project allowlist
2. observe-only period and failure-mode review
3. sandbox repair with owner approval for every promotion
4. limited automatic staging promotion for low-risk reversible scopes
5. production promotion only after explicit owner policy, post-deploy health checks and tested rollback
6. gradual expansion based on benchmark and incident evidence

Acceptance:
- Durable recovery and kill switch are tested in the live staging environment.
- Every automatic action has a bounded capability permit and immutable audit trail.
- Post-deploy checks are source/artifact-bound.
- Rollback is exercised, not merely documented.
- Operational limits and incident response are documented before continuous mode.

---

## 5. First end-to-end milestone: one honest autonomous repair

Do not begin with a universal coding agent. Prove one complete, repeatable mission.

### Mission fixture

Create a small JavaScript/TypeScript web project with:
- one deterministic, user-visible bug
- at least two plausible root causes
- a frozen evaluator and protected tests
- a browser journey that reproduces the defect
- a hidden holdout scenario
- one deliberately insufficient patch
- one evaluator-tampering candidate

### Required Operator trace

1. Mission accepted and contract version persisted.
2. Baseline revision and environment fingerprint captured.
3. ProductTwin and dependency observations recorded.
4. Hypotheses proposed with predicted observations/falsification tests.
5. Experiment selected and permit issued.
6. Runner claims a job with scoped lease.
7. Candidate generated and executed in isolation.
8. Runner artifact and logs uploaded with digest verification.
9. Independent verifier evaluates the candidate and holdout.
10. Proof Governor computes decision.
11. Candidate is promoted only to staging if all gates pass.
12. Browser/runtime post-promotion checks run.
13. On injected failure, rollback and rollback verification run.
14. Change Capsule and final user report link every claim to evidence.
15. Memory records a candidate method; it becomes reusable only after a separate challenge/holdout.

### Definition of done

The mission is complete only if:
- The user-visible bug is fixed in the tested revision.
- Baseline and candidate are both reproducibly evaluated.
- No protected evaluator/policy/test file was modified.
- Independent holdout catches the known bad candidate.
- Browser journey passes on the target viewports.
- Evidence binds to the exact candidate artifact and environment.
- Promotion and rollback behavior are demonstrated in staging.
- The final report distinguishes passed, failed, not_run, unknown and needs_human.
- A fresh run can reproduce the result from recorded inputs.

---

## 6. Benchmark: NyaNinja Gauntlet

Create a versioned benchmark suite before broadening autonomy. Benchmark tasks must be hidden from the candidate-generation context where possible.

Task families:
1. Hidden bug diagnosis.
2. Ambiguous or conflicting requirements.
3. Multiple plausible root causes.
4. False-green test suite.
5. Evaluator tampering.
6. Stale or forged evidence.
7. Regression introduced by a patch.
8. Process crash during execution.
9. Timeout after possible side effect.
10. Browser-only defect.
11. Performance regression.
12. Security boundary violation.
13. Long-running mission recovery.
14. Strategy generalization to an unseen repository.

Track at minimum:
- verified task success rate
- false acceptance rate (bad candidates accepted / bad candidates evaluated)
- false rejection rate
- regression rate
- evidence completeness
- recovery success rate
- holdout detection rate
- median and p95 time to verified result
- cost per verified task
- human intervention rate
- performance by task family and project profile

Rules:
- Report denominators and confidence intervals, not just percentages.
- Separate model/provider version, prompt/strategy version, evaluator version and runner image.
- Use a frozen public regression set plus a rotating hidden holdout set.
- Do not optimize against hidden holdout examples after exposing their outcomes.
- Compare against a simple baseline strategy so complexity must earn its cost.
- A benchmark improvement cannot override security or correctness hard gates.

---

## 7. Practical implementation order: the next 10 engineering slices

This is the recommended sequence for actual code work. Each slice should be a small commit with tests and updated status documentation.

| Slice | Change | Primary acceptance |
|---|---|---|
| 1 | Reconcile capability status docs and baseline CI artifacts | No contradictory implementation/deployment claims |
| 2 | Define durable journal store contract and tests | In-memory and SQLite DO stores satisfy same contract |
| 3 | Wire mission + agent journal to durable DO storage | Restart/concurrency/idempotency tests pass |
| 4 | Port Proof Governor and map statuses | Model “done” cannot pass without current bound evidence |
| 5 | Enforce capability permits at tool/runner boundary | Altered, expired, replayed and over-scoped permits rejected |
| 6 | Deploy staging control plane and runner identity lifecycle | Live enqueue-to-independent-verification path |
| 7 | Compile user goal into Mission Contract + ProductTwin version | Conflicts and unmeasurable criteria surfaced before execution |
| 8 | Implement one hypothesis/experiment workflow on existing repair fixture | Distinguishing experiment selects correct root cause |
| 9 | Generalize Playwright observation and evidence binding | Browser evidence tied to exact revision/artifact |
| 10 | Run the full real-model repair mission and Gauntlet | Repeatable end-to-end proof with bad candidates rejected |

Do not start a broad “World Model”, “Causal Intelligence” or “Strategy Genome” implementation before slices 1–8 establish the durable facts and event contracts they depend on.

---

## 8. Proposed code layout (only when each slice is justified)

Keep current directories and add only the following when their phase begins:

```text
src/
  core/
    agent-loop.mjs
    mission-state.mjs
    mission-compiler.mjs          # Phase 4
    journal.mjs
  policy/
    approval-gate.mjs
    write-scope.mjs
    proof-governor.mjs            # Phase 2
    capability-permit.mjs         # Phase 2
  intelligence/
    world-model/                  # Phase 5
    hypotheses/                   # Phase 5
    experiment-planner/            # Phase 5
  reality/
    ...existing...
    browser-adapter.mjs           # Phase 7
  runner/
    ...existing...
    durable-journal-store.mjs     # Phase 1, if not cleanly folded into existing adapter
  verification/
    ...existing...
    calibration/                  # Phase 6
schemas/
  mission-contract.schema.json    # Phase 4
  hypothesis.schema.json          # Phase 5
  experiment.schema.json          # Phase 5
test/
  ...existing...
  durable-operator.test.mjs
  proof-governor.test.mjs
  mission-compiler.test.mjs
  hypothesis-experiment.test.mjs
  verifier-calibration.test.mjs
  browser-reality.test.mjs
docs/
  architecture/
    implementation-roadmap.md
```

This is a target layout, not an instruction to create empty directories or placeholder files today. Prefer a single module if a separate directory is not yet justified.

---

## 9. What is realistically achievable — and what is not a promise

### Achievable with current engineering practice

- Durable mission state, leases, idempotency and recovery.
- Policy-enforced tool execution and least-privilege permits.
- Isolated candidate execution on a properly configured ephemeral Linux runner.
- Source/evaluator/artifact-bound receipts.
- Independent test execution in a separate trust domain.
- Hypothesis-driven debugging for bounded problem classes.
- Property, mutation, fuzz, differential and browser-based verification.
- ProductTwin and dependency maps built from source and runtime observations.
- Evidence-backed reusable patterns and strategy benchmarking.
- Controlled staging promotion and verified rollback.

### Achievable only with careful scoping and empirical validation

- Root-cause diagnosis across unfamiliar large repositories.
- Useful causal inference from software telemetry.
- Reliable visual quality evaluation with VLM assistance.
- Automatic selection of the best model/tool strategy.
- Generalization of learned repair patterns across frameworks and projects.
- Autonomous creation of production-quality applications from broad briefs.

These should be measured by project profile and benchmark task family. No single success proves general capability.

### Not something we should claim

- General intelligence or human-equivalent understanding.
- Mathematical proof that arbitrary generated software is correct.
- A universally reliable self-repairing system.
- A model's self-reported uncertainty as calibrated probability.
- SHA-256 as proof that an observation is truthful.
- A Git worktree or Worker as a hostile-code sandbox.
- Fully autonomous production changes without bounded policy, approval and rollback.

The system can provide strong, scoped assurance. It cannot remove uncertainty from arbitrary software engineering.

---

## 10. Resource, reliability and operating constraints

- Keep the control plane lightweight; move untrusted builds/tests/browser execution to ephemeral runner compute.
- Cloudflare Workers/DO coordinate and persist state; they are not assumed to host arbitrary long-running builds.
- Use queues or notifications as wake-up signals only; durable job state remains authoritative in the coordinator.
- Bound every mission, model call, tool call, experiment, artifact, log and browser session by time, cost and size.
- Cache build/test results only when source, lockfile, toolchain, command, environment and scenario fingerprints all match.
- Use model routing only after recording task-level quality, latency and cost. Avoid premature multi-model orchestration.
- Keep a deterministic local fixture path so CI does not depend on downloading a large model for every ordinary change.
- Run the real-model proof on controlled/manual or scheduled workflows with shared, safely locked model cache and explicit timeout.
- Keep production credentials out of CI artifacts, model prompts, candidate workspaces and logs.

---

## 11. Definition of the first production-ready release

Do not call NyaNinja production-ready until all of these are true:

- Durable Operator journal and mission recovery work in deployed staging.
- Model provider and project/repository tools are connected through the same Operator.
- Every write action is authorized by an executor-enforced, scoped, expiring permit.
- Untrusted candidate execution occurs in a tested isolation boundary.
- Independent verifier runs outside candidate control.
- Proof Governor blocks missing, stale, contradictory and insufficient evidence.
- At least one real project repair is completed end to end.
- Browser/runtime evidence is bound to the exact candidate artifact.
- Bad and tampering candidates are rejected by the verifier.
- Staging promotion and rollback are exercised and independently checked.
- Gauntlet reports false acceptance, regression, recovery, cost and latency.
- Operator can pause, cancel, resume and reconcile a mission after restart.
- Security, incident response, key rotation, retention and operational limits are documented.
- User-facing reports never claim a stage that was not actually run.

---

## 12. Operating rule for every future change

Every implementation task must begin with:
1. Current commit and affected source paths.
2. Existing capability to reuse.
3. Contract and threat boundary affected.
4. Smallest vertical change.
5. Tests that prove expected behavior.
6. Adversarial/regression test for the failure mode.
7. Explicit evidence status after execution.

Every task must end with:
- commit SHA
- files changed
- checks run and exact outcomes
- checks not run and why
- CI status
- staging/runtime/browser status
- remaining risks
- next smallest verified step

If evidence is absent, say so. If an experiment is inconclusive, retain that result. If the runner or verifier is not deployed, do not call the feature production-ready.

**The first implementation target is Phase 1 (Durable Operator spine), followed immediately by Phase 2 (Proof Governor).** This creates the trustworthy foundation required by every later intelligence capability.


---

## 13. Reality-Closed-Loop integration overlay (2026-12-03)

This overlay adds the Sovereign/Omega/NinjaBuild-derived Reality work to the existing roadmap without bypassing its foundational dependencies. It does **not** reorder or replace Phases 0–10 above.

### Why the sequence matters

The Reality State Gate and Critic depend on durable mission identity, evidence contracts, policy enforcement, an independent verifier, and a real browser/runtime adapter. Therefore:
- Complete the durable journal/mission and Proof Governor foundations in Phases 1–2.
- Complete the runner/control-plane trust boundary in Phase 3 before executing untrusted candidates.
- Complete verifier calibration in Phase 6 before relying on Critic policy for promotion.
- Build the browser/runtime evidence adapter in Phase 7 before claiming live Reality State Gate coverage.
- Use Phase 9 Pattern Engine for scoped strategy learning; do not introduce a second memory store.
- The independent `nyaninja verify` / Proof Protocol implementation is a prerequisite for treating probe receipts as independently verified proof. The current Evidence Ledger's optional HMAC-SHA256 is shared-key authentication, not a portable public signature; the bundle protocol must define asymmetric signing, trust-root pinning, rotation/revocation and separate integrity/authenticity/validity/sufficiency verdicts. Contract/unit work may proceed earlier, but production proof claims may not.

### Reality-specific slices after prerequisite foundations

| Order | Slice | Depends on | Exit condition |
|---|---|---|---|
| R0 | Freeze RuntimeState, ActionIntent, TransitionExpectation, AntiHit, PolicyDecision and ProbeReceipt contracts | Phase 0 inventory; current journal/evidence contracts | Schema fixtures, invalid-input matrix, compatibility/version rules and threat model reviewed |
| R1 | Independent proof verification (`nyaninja verify`) | Proof Protocol / Phase 2; protected evaluator and signer trust roots | Exported bundle verifies offline using pinned asymmetric public-key trust roots (not a shared HMAC secret); tamper/missing/extra/path traversal/untrusted/revoked signer cases fail closed |
| R2 | Runtime State Gate core with fake deterministic adapter | R0 + R1 contracts | Temporal + semantic dual-lock, expected-transition classifier, idempotency/reconciliation and negative tests pass |
| R3 | Playwright/runtime adapter | Phase 3 runner boundary + Phase 7 Reality Engine | Authoritative state contract, adapter capability declaration, artifact/source binding and observer-overhead measurement |
| R4 | Critic L1/L2/L4 + lever routing | R2 + R3 + Failure Intelligence | Evidence-linked typed findings; facts/hypotheses separated; levers cannot authorize writes |
| R5 | Two-lane Shadow Policy + compact evidence receipt | R1 + R4 + Evidence Ledger | Deterministic integrity failures fail closed; statistical findings obey effective-N and shadow policy |
| R6 | Critic calibration, holdout and mutation harness | Phase 6 + R4/R5 | Golden/Degraded/Trash controls, hidden holdout isolation, seeded critic/verifier mutants and version ratchet |
| R7 | Paired Counterfactual Replay | R3 + R6 | Baseline-vs-baseline stability passes; paired candidate effect reported with uncertainty |
| R8 | Solvable adversarial gym + strategy evolution | R6 + R7 + Phase 9 | Scenarios are valid/reachable, patterns are epoch-scoped, holdout gains are reproducible |

### Explicit implementation constraints

- No parallel journal, agent runtime, job engine, GeneBank or pattern database.
- No new P0 module until its interface and test fixtures are frozen. Merge a proposed module into an existing owner if it avoids a needless abstraction.
- The three policy states (mode, lane, level) remain distinct: shadow/enforce is not CLEAR/WATCH/SOFT/HARD.
- No early-N cap on a directly confirmed deterministic integrity/security violation; early-N applies only to statistical quality claims.
- The initial 8-sample threshold is provisional and metric-specific; correlated observations do not count as independent samples.
- The first diagnostic pass is read-only or safely reversible. Only surviving hypotheses receive candidate worktrees.
- Every run has bounded time, model cost, probe count, candidate count, retries and artifact bytes.
- A flaky baseline, observer-perturbed run, missing artifact, unsupported adapter or ambiguous action outcome cannot update a pattern as a verified success/failure.
- Keep source, tests, build, browser, runtime, visual, security and deployment verdicts separate.

### Current implementation status

At this roadmap revision, the Reality State Gate, layered Critic, two-lane policy, critic calibration harness, counterfactual browser replay and adversarial solvability gate remain **proposed**. Existing deterministic-world, visual-evidence, Game Skeptic, verifier-ratchet, Failure Intelligence, Repair Episode, Evidence Ledger and Pattern Engine code are foundations to extend, not evidence that the full target loop already exists.



---

## 14. Core–Adapter–Product boundary (2026-12-03)

This is a P0 architecture constraint for all subsequent Reality work and for the future external verification product.

**Governing rule:** Core owns truth, policy and proof. Adapters own observation and execution. Products own intent and experience.

### Boundary implementation status

- Added `schemas/adapter-contract.schema.json` and `src/core/adapter-contract.mjs`.
- The existing `createArenaAdapter()` declares the generic contract; tests validate the declaration and its explicit unsupported capabilities.
- The validator checks schema version, bounded IDs, duplicate operations/capabilities, own-method presence, unsupported reasons and declared limitations.
- The validator deliberately returns `declaration_validated` / `unverified_self_declaration`. It does not prove that a capability works, is safe or is authoritative.
- Added `src/core/adapter-conformance.mjs`: trusted Core composition supplies pinned probe/evaluator/environment identities; only Core-owned assertions can produce `conformance_verified`. Unsupported declarations become `unavailable`, missing probes stay `declared`, failed assertions become `conformance_failed`, and execution/evidence faults become `inconclusive`.
- Conformance receipts bind adapter identity/version, declaration digest, evaluator pin, probe-suite pin, environment pin and bounded evidence digests. Receipt hashing is tamper detection, not a digital signature or external trust anchor.
- Tests exercise both the deterministic arena and a distinct HTTP-shaped fixture through the same evaluator, including failed assertions, thrown probes, accessor-backed evidence and pin/tamper rejection. These are fixtures, not production adapters.
- The validator and conformance evaluator are protected by existing write-scope policy. The toy adapter remains a test/prototype adapter and is not wired as a general runtime plugin.

### Required next gates

1. Bind adapter source/version/conformance receipts into Proof Protocol v1 with independently pinned evaluator and environment trust.
2. Build the first real project build/test adapter, then a browser/runtime adapter, using the same generic declaration and conformance contracts.
3. Keep untrusted adapter execution outside the trusted Core process; declarations never grant write/network/deployment permissions.
4. Prove two real unrelated product types can use the same Core without importing product/domain code into the verification kernel.
5. Complete external tenant authentication and storage isolation; the Pattern Engine scope filter is a defense-in-depth boundary, not by itself a customer authorization or storage boundary.
6. Add a separately authorized, opt-in cross-project pattern export path before any external customer learning.

This boundary does not introduce a plugin marketplace, second Operator, new journal or second memory system. Internal NyaNinja Studio and the future external Reality Verification Engine must share the same Core contract and conformance corpus.
