# NGEN → NyaNinja architecture review

**Status:** Proposed architecture decision record  
**Reviewed:** 2026-12-19  
**NyaNinja baseline:** `5c8b42cdb341ebdada2dadda197842d81169627e`  
**NGEN baseline:** `f15611112e8dc564823d8b1e09308f99c7ac730c`  
**Scope:** Read-only source review. No NGEN code copied; no runtime behavior changed by this document.

## Decision summary

Keep **NyaNinja as the only product orchestrator and canonical Mission system**. Treat NGEN as an architecture/reference laboratory, not as a second agent runtime to connect wholesale.

The best near-term transfer is not a new planner or another scheduler. It is a carefully scoped **World Observation capability** that enriches the existing Mission/evidence pipeline with typed, provenance-bound observations of the environment. In parallel, selectively strengthen existing Mission coordination with the resource-lease/fencing invariants demonstrated in NGEN.

Do not port NGEN's Work Runtime, Agent Collective, or Research Mesh as parallel subsystems. NyaNinja already has corresponding foundations and should extend them in place.

## Additional finding from tracing the live execution path

The reviewed NyaNinja `agent-loop.mjs` exposes available registry tools to the model through `registry.listForModel(...)`, then validates the returned tool name, availability, run capabilities, argument schema, idempotency and execution outcome before trusted execution. The hard execution boundary is therefore stronger than the model-facing tool description.

However, `chooseAdaptiveStrategy()` is invoked when a tool is blocked or fails. It snapshots the environment and ranks alternatives as a recovery path. It is not a pre-execution comparison of the model's selected tool against all eligible alternatives. The model currently makes the initial choice from the available tool descriptions; adaptive ranking primarily helps after a failed/blocked choice.

This suggests a valuable later improvement, after the execution-path map and observation work: a **Tool Decision Receipt / evaluator** that records the eligible candidate set, selected tool and contract digest, capability/effect match, risk/approval constraints, available cost/latency estimates, and the evidence available at decision time. A deterministic evaluator should reject only hard policy/capability violations; soft ranking should guide or challenge the model's choice rather than become a new authority layer. After execution, compare predicted versus actual outcome/cost and record whether the selected tool was effective. Do not treat successful tool execution as proof of goal completion.

The runtime composition inspected in `runtime.mjs` wires `createMissionTaskDispatcher` to the existing ToolRegistry and scheduler when a registry is supplied; task events are appended to the shared journal before the runtime returns. This reinforces the decision to extend these paths rather than introduce a parallel dispatcher.

## What already exists in NyaNinja

The following source files were inspected on the baseline above:

| NyaNinja component | Existing responsibility | Consequence |
|---|---|---|
| `src/core/tool-registry.mjs` | Versioned tool contracts, capabilities/effects, risk, approval policy, idempotency, availability, argument schemas and contract digests | Do not create a second tool registry. |
| `src/core/adaptive-strategy.mjs` | Runtime environment snapshot, capability/effect-based alternatives, bounded receipt history and exact-scope admitted causal lessons | Extend this for better decision evidence; do not introduce a second planner. |
| `src/core/runtime-target-selection.mjs` | Selects only trusted, explicitly supplied adapters with source/run/environment-bound conformance evidence | Reuse as the runtime selection trust boundary. |
| `src/core/mission-task-graph.mjs` + `mission-task-scheduler.mjs` | Compiled DAG, dependency readiness, concurrency budget, atomic claims, leases, verification-gated dependency completion, unknown/ambiguous outcomes | Do not port NGEN's task scheduler. Compare invariants and close specific gaps only. |
| `src/core/mission-task-dispatcher.mjs` | Resolves operator-owned capability bindings to exact registered tool/version; validates risk, permissions, capabilities and task inputs | Keep this as the canonical capability-to-tool binding. |
| `src/core/mission-agent-team.mjs` | Mission-scoped agent mailbox, committed-plan assignment checks, run-fence checks and journaled messages | Do not add a second agent mailbox or identity system. |
| `src/core/mission-research-role-protocol-tool.mjs` | Compiles independent research roles and stage boundaries | Research-role protocol already exists. |
| `src/core/mission-research-role-runner-tool.mjs` | Runs two independent scouts plus adversarial reviewer and experiment designer; validates cycle receipt | Research Mesh should be compared against this, not copied. |
| `src/core/mission-research-verifier-tool.mjs` | Independently recomputes predeclared experiment criteria | Preserve independent verification boundary. |
| `src/core/evidence-ledger.mjs` | Evidence records with source/artifact/evaluator/environment digests, references and optional signatures | World observations should become evidence references/events, not a competing evidence ledger. |
| `src/core/progress-ledger.mjs` | Distinguishes progress from repeated activity using tool receipts and stable fingerprints | Feed it verified observation deltas where appropriate; do not count raw activity as progress. |

## What is worth learning from NGEN

### 1. World Observer — highest-value candidate

NGEN `kernel/world-observer.mjs` models observations with:
- A typed observation kind and stable source/subject identifiers.
- Explicit trust labels (`trusted`, `observed`, `untrusted`) and confidence.
- Content-addressed evidence artifacts.
- A canonical journal event binding observation metadata and evidence digest.
- State-delta detection per subject.
- Reconstruction from journal events.
- Bounded context projections for the planner.

This is a useful missing *explicit abstraction* in NyaNinja. NyaNinja has screenshots, browser/terminal results, project inspection, evidence and Mission events, but the reviewed architecture does not establish one canonical typed observation projection spanning all of them. NyaNinja's `mission-world-scenario.mjs` is a different, simulation-specific contract: it binds candidate code, a declared world/engine, scenario, lease fence and evaluator to a world-execution receipt. It is not a general observer of the live browser, filesystem, terminal and service environment, so it should not be mistaken for an existing equivalent.

**Recommendation:** design a NyaNinja-native observation contract that writes through the existing Mission journal and evidence/artifact stores. It must not create another journal, state store, authority source or planner. Start with read-only observation types: browser page/DOM/screenshot, terminal process/result, filesystem/Git state, deployment/health, verifier result and agent activity.

Important source-level caveat: NGEN's current `world-observer.mjs` is a reference implementation, not a drop-in module. Its observation payload is written to an artifact, while the journal event stores the artifact reference and digest. Its `restore(events)` path rebuilds subject metadata from journal events but does not load the artifact bytes back into `latestBySubject`; therefore a post-restart `contextSnapshot()` cannot reproduce the original payload preview. It also deduplicates against an in-memory `seen` set. NyaNinja should improve on these behaviors rather than copy them.

Important hardening before implementation:
- Rebuild projections only from verified canonical journal events; never trust a warm in-memory cache as authority.
- Verify artifact bytes/read-back against the recorded digest before admitting an observation as evidence.
- Validate restored event sequence, event hash, schema version, size bounds and trust domain.
- Treat page text, repository files, terminal output, model messages and specialist reports as untrusted data, regardless of confidence.
- Keep confidence separate from trust/authenticity. A high-confidence untrusted observation is still untrusted.
- Record observation freshness and source revision; stale observations must not silently describe current state.
- Make duplicate recording idempotent across process restarts, not only within one in-memory instance.
- Keep model context previews bounded and explicitly mark truncation.

### 2. Agent Collective — borrow invariants, not the subsystem

NGEN `kernel/agent-collective.mjs` provides useful patterns:
- Capability-based specialist assignment.
- Dependency-aware tasks.
- Resource-key locks.
- Lease expiry and monotonically increasing fencing tokens.
- Journal-first state transitions.
- Reconstructed state.
- Handoffs marked as untrusted data.
- Specialist settlement reports explicitly remain unverified.

NyaNinja already has DAG scheduling, task claims/leases, Mission run fencing, committed-plan worker assignment and journaled specialist messaging. Porting the collective wholesale would duplicate these.

**Recommendation:** audit the existing scheduler and Mission agent team against NGEN's resource-lock and fencing invariants. Add only a missing invariant to the existing store/scheduler contract, with concurrency and restart tests. In particular, prove that stale lease holders cannot settle tasks or mutate shared workspaces after a new fence is issued.

### 3. Research Mesh — mostly overlap

NGEN `kernel/research-mesh.mjs` uses roles for primary sources, implementation evidence, counter-evidence and adjudication. This is a useful review pattern, but NyaNinja already runs independent scouts, an adversarial reviewer and an experiment designer, with a separate verifier.

**Recommendation:** do not add another research engine. Evaluate whether the existing research-role cycle guarantees:
- Source diversity and source quality, not just multiple model calls.
- A mandatory counter-evidence pass for material claims.
- Claim-to-source traceability.
- Conflict handling and explicit inconclusive outcomes.
- A verifier that does not simply repeat the proposer’s assumptions.
- Holdout evaluation for learned strategy changes.

If gaps exist, extend the current protocol and its tests.

### 4. GitHub App token broker — useful security reference

NGEN's latest main change is explicitly repository-scoped GitHub App token issuance and refresh. Its source-intake contract binds owner/repository, pinned commit SHA, explicit read/write/read-only/observed path scopes and bounded budgets.

**Recommendation:** compare NyaNinja's current GitHub OAuth/project connection path with this least-privilege model. Do not copy NGEN's token broker unless NyaNinja actually uses the same GitHub App installation model. Preserve provider-specific credential handling behind the existing GitHub repository provider. The acceptance criteria are repository binding, least privilege, short lifetime, identity verification, safe refresh and no credential exposure to model context or receipts.

### 5. Work Runtime / Containers — defer

NGEN's Work Runtime is an interesting reference for immutable work specs, pinned source, explicit approval, isolated execution/verification and durable supervision. However, its own integration PR #32 remains draft and its stated acceptance gaps include provider-backed Container execution and R2 reconstruction. It also explicitly says ordinary chat does not yet create general Work jobs automatically.

**Recommendation:** do not connect NGEN as a second runtime and do not replace NyaNinja's Runner Bridge. First map the existing Runner Bridge and workspace gaps. Revisit individual NGEN contracts only where they solve a demonstrated NyaNinja gap and can be verified independently.

## Recommended implementation sequence

### Phase 0 — finish and protect the current baseline
1. Keep PR #306 separate. Review its final checks and merge only after the current head is green and its diff is understood.
2. Finish the proof trust-root configuration from independently reviewed sources; include signing key ID and private-key availability in the audit, not just the eight public/hash variables.
3. Run clean-room proof verification.
4. Verify the deployed Worker commit/version and production smoke path separately from CI.

### Phase 1 — execution-path map (no new architecture)
Trace one real task through:
`chat → agent-loop → adaptive strategy → tool registry → policy/dispatcher → Mission scheduler → runner/workspace → journal/evidence → independent verifier → user-visible artifact`.

For each edge record: source file/function, runtime caller, state owner, authorization check, persistence boundary, error/unknown behavior, test proving the edge, and production evidence. Identify unreachable modules, duplicated state and adapters that are registered but not composed into the production path.

### Phase 2 — World Observation design and narrow vertical slice
1. Inventory existing observation sources and Mission event schemas.
2. Define a small typed observation schema with provenance, trust, freshness, source revision, artifact digest and subject state digest.
3. Reuse Mission journal + existing evidence/artifact stores.
4. Implement one vertical slice first: browser observation from a real WebAgent session, persisted and reconstructable from journal, surfaced to the planner as bounded context.
5. Add restart/reconstruction, duplicate, stale-observation, tamper, untrusted-input and oversized-payload tests.
6. Only then add terminal, Git/filesystem and deployment observations.

### Phase 3 — coordination hardening
Compare existing Mission scheduler/agent-team with NGEN's leases, resource locks and fencing. Implement only proven missing invariants in the existing system. Add adversarial tests for expired lease, stale fence, concurrent claims, restart reconstruction, conflicting workspace writes and specialist report attempting to claim verified success.

### Phase 4 — pre-execution tool-choice evaluation
Add a Tool Decision Receipt to the existing agent loop, not a second planner. Capture the eligible candidate snapshot and the model's selected tool before execution. Evaluate hard constraints deterministically (registered, available, capability-enabled, risk-compatible, approval requirements, schema valid); report soft alternatives using the existing adaptive ranking and trusted cost/latency telemetry where available. Record the model's choice, the evaluator's assessment and any override/owner approval. Keep the evaluator advisory for soft preferences until benchmark evidence supports stronger behavior.

After execution, compare predicted versus actual result, latency and cost. Distinguish tool-operation success from goal success. Measure tool-choice correctness, task completion, cost, latency, retries, information gain, evidence sufficiency and false-success rate. Keep a holdout task set and never admit a lesson without exact environment/evaluator/toolchain scope and independent verification.

### Phase 5 — research refinement
Extend the existing research-role protocol only after establishing baseline benchmarks. Require source diversity, counter-evidence, claim-to-source traceability and explicit inconclusive outcomes where missing. Preserve the independent verifier and holdout evaluation.

## Non-goals / explicit guardrails

- No second Mission Core, agent loop, task scheduler, journal, evidence ledger or capability registry.
- No wholesale copy of NGEN modules.
- No automatic repository execution or external side effects from read-only intake.
- No model-authored authority, tool permissions, adapter discovery or trust-root values.
- No promotion based solely on unit tests; production deployment remains a separate verified gate.
- No widening of global task budgets just because one bounded workflow has a local limit.
- No large `worker-api.mjs` rewrite as part of this integration.

## Acceptance criteria for the first implementation

The first World Observation slice is ready only when:
1. A real browser observation is linked to the exact Mission/run and source session.
2. Its payload is stored as a content-addressed artifact and read-back digest is verified.
3. The canonical Mission journal event binds the observation and artifact digest.
4. Restarting the runtime reconstructs the same projection from verified journal events.
5. Untrusted page content cannot change capabilities, policy, task plan or authorization.
6. Stale or conflicting observations are exposed as stale/conflicting, not silently treated as current truth.
7. The planner receives only a bounded, provenance-bearing projection.
8. Tests prove duplicate/replay behavior and tamper rejection.
9. The final user-facing claim is based on independent verification, not the observation itself.

## Source references

**NyaNinja**
- `src/core/tool-registry.mjs`
- `src/core/adaptive-strategy.mjs`
- `src/core/runtime-target-selection.mjs`
- `src/core/mission-task-graph.mjs`
- `src/core/mission-task-scheduler.mjs`
- `src/core/mission-task-dispatcher.mjs`
- `src/core/mission-world-scenario.mjs` (simulation-specific; not a general environment observer)
- `src/core/agent-loop.mjs` (model-facing tool exposure, validation, adaptive recovery and receipt flow)
- `src/core/runtime.mjs` (Mission dispatcher/scheduler composition and shared journal wiring)
- `src/core/mission-agent-team.mjs`
- `src/core/mission-research-role-protocol-tool.mjs`
- `src/core/mission-research-role-runner-tool.mjs`
- `src/core/mission-research-verifier-tool.mjs`
- `src/core/evidence-ledger.mjs`
- `src/core/progress-ledger.mjs`

**NGEN**
- `kernel/world-observer.mjs`
- `kernel/agent-collective.mjs`
- `kernel/research-mesh.mjs`
- `runtime/github-work-intake.mjs`
- `PROJECT_STATUS.md`
- Draft integration PR #32 and its stated verification limitations.

---
This ADR records a source-level architecture review, not a claim that the proposed integration is implemented or production-verified.
