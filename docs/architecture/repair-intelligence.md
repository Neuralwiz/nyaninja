# Repair Intelligence v1 — evidence-bounded learning for NyaNinja

Status: **historical implementation specification; source baseline 2026-12-03**  
Repository: `Neuralwiz/nyaninja`  
Historical source baseline: `548fe57c9a907b11d6df697f8d2fae28341e0f0c`; implementation snapshot through `a76ab2262c67a48a8764b76b7a11c8f7b877d4a4`  
Depends on the existing Repair Agent, Change Capsule, Pattern Engine, Evidence Ledger, sandbox evaluator and self-repair proof workflow.

> This document preserves the design and source observations from its stated baseline. It is not a live implementation inventory. Re-check the current `main` source, tests and exact CI run before treating any listed capability, recommendation or test status as current. `ARCHITECTURE.md` and the executable contracts take precedence for system-wide ownership and current implementation boundaries.

## 1. Product decision

The next capability is not another agent, planner service or model swarm. It is a **Repair Intelligence layer inside the existing repair engine**.

Its job is to make each repair episode more informative than the previous one:

- identify what kind of failure is present;
- distinguish observations from hypotheses;
- retrieve only prior strategies that match the current context;
- design a small experiment that can distinguish plausible causes;
- generate a deliberately diverse, bounded candidate set;
- evaluate every candidate against the same frozen baseline and evaluator;
- rank passing candidates using trusted evidence and explicit risk;
- retain both successes and failures;
- promote reusable methods only after independent, scope-specific challenges.

The system must never infer that a strategy is generally good from one successful patch. It learns *where a method has evidence*, *where it failed*, and *what remains unknown*.

## 2. Current code facts and immediate opportunities

The following are source-level findings, not assumptions:

1. `src/repair/repair-agent.mjs` already accepts up to six candidates and evaluates each against a bounded baseline snapshot through an injected executor.
2. Candidate eligibility currently requires a completed evaluation, zero exit code, `testsPassed === true`, and an evaluator digest matching the expected digest.
3. Candidate selection now runs through `src/repair/candidate-selector.mjs` (`evidence-risk-selector-v1`). Candidate IDs and model-authored scores do not participate in ranking. The selector fails closed on incomplete or contradictory proof fields, then ranks by verified holdout coverage, touched paths, edit count, changed-text volume (a proxy, not semantic analysis), and patch digest. The ranking is bound into the Change Capsule.
4. The repair agent can already emit candidate observations into `patternEngine.recordObservation`. Those observations are marked `untrusted_input`, which is appropriate: they are raw observations, not learned truths.
5. `src/patterns/pattern-engine.mjs` already supports pattern cards, applicability, invariants, falsification tests, lineage, challenges, outcomes, independent proof gates, retrieval and journal hydration.
6. `runRepairAgentLoop` already records failure signatures, attempt summaries and whether a retry made progress. It passes previous failure evidence to the next model attempt as structured untrusted data.
7. `Change Capsule` already binds the baseline, hypotheses, candidates, evaluator, environment and decision into a content digest.
8. The current model-driven proof has separate model-generation, independent-verification and Git CAS promotion/rollback jobs. That is a strong proof slice, not yet a general strategy-learning benchmark.

### Implemented foundation (2026-12-03)

- **Candidate diversity guard:** exact duplicate edit sets are detected by a canonical patch digest before sandbox execution. The first occurrence is evaluated; later identical proposals remain visible in the Change Capsule as `DUPLICATE_PATCH` / `not_run`, linked to the candidate they duplicate. This avoids spending execution budget on repeated evidence while preserving the audit trail. It deliberately does not collapse merely similar patches.
- **Candidate selection:** `src/repair/candidate-selector.mjs` is integrated into the existing Repair Agent. It rejects missing required holdout, sandbox-boundary or project-suite evidence when those fields are present elsewhere in the same candidate portfolio. It also checks the exact pinned evaluator digest again at the selector boundary; a caller-supplied `evaluatorTrusted: true` cannot override a digest mismatch. The selector decision and ordered ranking are included in the Change Capsule.
- **Repair Episodes:** `src/repair/repair-episode.mjs` creates a compact projection containing baseline/evaluator/capsule digests, candidate evidence summaries, selection reasons, promotion/rollback states, Pattern Engine observation IDs, retrieved strategy evidence and the baseline differential diagnostic. It omits source contents and raw logs.
- **Shared journal:** `src/core/runtime.mjs` passes its authoritative journal into both direct repair and the bounded repair loop. Each attempt appends a Repair Episode; the loop appends a final summary that links episode digests to the final loop-augmented capsule digest.
- **Durable Object adapter:** `src/core/durable-object-journal-store.mjs` provides append-only SQLite-backed storage and a remote coordinator-stub adapter. `src/runner/repair-coordinator.mjs` exposes internal DO RPC methods, and `src/runner/runtime-factory.mjs` hydrates the journal before composing a project runtime.
- **Boundary of proof:** unit tests, real Bubblewrap integration and browser exploit/repair proof have passed on earlier implementation commits in this sequence. The newest Durable Object adapter still needs its own final CI result and a live Cloudflare deployment/runtime proof. The default local runtime still uses memory storage unless a durable store or project runtime factory is supplied.
- **Shared progress transitions:** Repair candidate evaluations now use the same `src/core/progress-ledger.mjs` transition semantics as the main Operator. Candidate IDs are excluded from the action fingerprint; the action is the same pinned baseline/evaluator experiment, while the normalized evaluator result determines `STAGNATED`, `SHIFTED`, `RESOLVED`, `REGRESSED` or `PROGRESSED`. Only completed, evaluator-trusted outcomes enter this comparison. The bounded repair retry loop also classifies each attempt through the shared ledger, stores the transition in the existing Change Capsule repair-loop evidence and emits `repair.progress_classified`; it stops only after a repeated stagnation, not after a first unsuccessful attempt. This does not create another store or journal.
- **Failure Intelligence v1:** `src/repair/failure-intelligence.mjs` now builds deterministic, versioned fingerprints from normalized candidate/evaluator/holdout/test-suite/sandbox evidence. It classifies explicit observed families (evaluator trust, sandbox boundary, timeout, holdout regression, project-test regression, unstable result, executor error and insufficient evidence), emits unconfirmed hypotheses with supporting signals, and proposes a falsifiable next diagnostic. It never asserts a root cause or calibrated confidence.
- **Repair-loop integration:** each unsuccessful attempt stores its Failure Intelligence record in the bounded loop evidence and passes it to the next model proposal as untrusted structured context. Successful candidate selection is not mislabeled as a failure. The fingerprint drives repeated-failure/stall detection; candidate IDs are excluded.
- **Baseline differential diagnostic:** when at least one candidate was actually evaluated and no candidate is eligible, the Repair Agent materializes the unchanged bounded workspace and evaluates it through the same executor and exact pinned evaluator. The diagnostic is read-only from the candidate's perspective, uses the existing executor timeout/sandbox, and is bound to the baseline manifest, evaluator digest, artifact digest and log digest in the Change Capsule and Repair Episode. Failure Intelligence distinguishes `baseline_passes_candidate_failed`, `baseline_also_fails` and `inconclusive`; the comparison participates in the failure fingerprint and is passed into the next retry. It never turns a failed candidate into a pass.
- **Independent diagnostic verification:** `scripts/verify-self-repair-proof.mjs` validates the baseline/evaluator bindings and recomputes the complete Failure Intelligence result from the capsule-bound candidate summaries and baseline diagnostic. A mismatch fails independent verification.
- **Diagnostic boundary:** this first executable experiment is deliberately fixed and code-owned. It does not execute model-authored commands or arbitrary experiment plans. More specialized failing-holdout-only reproduction and repeatability experiments remain future work. Unknown or inconsistent evaluator results remain inconclusive, never inferred as a pass.
- **Latest verification:** NyaNinja CI run `47051492858` and Browser proof run `47051492852` both passed on exact main SHA `a76ab2262c67a48a8764b76b7a11c8f7b877d4a4`. CI includes unit tests, real Bubblewrap integration, `exp-001 → chg-001`, Change Capsule acceptance, Genome Scan, syntax and Cloudflare Worker bundle validation. The browser exploit/repair ratchet also passed on that exact SHA. Qwen self-repair proof run `47051492856` is still in progress on the same SHA; its model-generated patch, independent verification, CAS promotion and rollback must not be reported as passed until the workflow completes.

### Critical status nuance from the supplied workflow runs

The three supplied green workflow runs are not all on the same source commit:

- NyaNinja CI run `47024568137`: success on `548fe57c9a907b11d6df697f8d2fae28341e0f0c`.
- Browser proof run `47024568220`: success on the same `548fe57c9a907b11d6df697f8d2fae28341e0f0c`.
- Self-repair proof run `47024563109`: success on `89065d43eacf6dfbf00fc441ce691fb3bb1a0368`.

The self-repair proof is real and green, but it must not be reported as if it ran against the later `548fe57` commit. The documentation commits after that do not alter the repair code, but a new proof on the current main SHA is still the clean release-quality confirmation.

The cache-save step succeeded in the reported self-repair run. That proves an upload completed. A separate subsequent run with a confirmed cache hit and measured download/generation timings is still needed to prove the performance improvement. A successful restore action step alone is not enough to distinguish a hit from a miss.

## 3. The new core object: Repair Episode

A compact v1 projection is implemented in `src/repair/repair-episode.mjs` and appended to the existing RunJournal. The full schema below remains the target contract; mission/project metadata, detailed hypotheses/experiments, environment fingerprint and independent promotion receipts are not yet all captured.

Suggested schema: `schemas/repair-episode.schema.json`.

Required fields:

- `schemaVersion`, `episodeId`, `missionId`, `projectId`
- `baseline`: commit/source digest, file manifest digest, lockfile digest
- `environment`: runner image, OS/kernel, runtime, package manager, model/provider, evaluator version and digest
- `failure`: normalized failure family, observed symptoms, reproduction command/scenario, evidence refs
- `hypotheses[]`: claim, predicted observation, falsification condition, evidence refs, status
- `experiments[]`: intervention, changed variable, fixed variables, command, budget, outcome and evidence refs
- `candidates[]`: candidate digest, changed paths, patch metrics, evaluator result, holdout result and risk summary
- `decision`: selected candidate, ranking policy version, rejected alternatives and reason
- `verification`: independent verifier identity, verifier/evaluator digest, scope and receipt refs
- `promotion`: status, target and CAS receipt; default `not_run`
- `rollback`: status and exact restoration receipt; default `not_run`
- `learning`: observation IDs, candidate strategy IDs and pattern outcomes
- `limitations[]`: untested assumptions, unavailable checks and known scope limits

Rules:

- Episode records reference existing evidence by ID and digest; they do not duplicate large logs or artifacts.
- A source digest identifies bytes, not semantic correctness.
- The episode is append-only through journal events. Corrections supersede prior assertions; they do not rewrite history.
- Every claim has a scope and evidence status.
- A repair episode may be useful even when it fails or is inconclusive.

## 4. Failure fingerprint: describe the problem before choosing a fix

Implemented v1: `src/repair/failure-intelligence.mjs` exports `analyzeRepairFailure`. It emits a deterministic `nyaninja/failure-intelligence/v1` fingerprint, observed failure families, evidence signals, unconfirmed hypotheses and one risk-ordered diagnostic suggestion. The module deliberately does not infer a root cause.

Inputs should be trusted machine observations where available:

- failing test IDs and normalized assertion signatures;
- stack/error codes with volatile paths, timestamps and memory addresses removed;
- affected source paths and symbols;
- runtime/browser symptom IDs;
- reproduction scenario and seed;
- dependency/toolchain fingerprint;
- baseline commit and evaluator digest.

Current output:

- stable fingerprint digest;
- observed typed failure families and normalized signal codes;
- affected path references and normalized test/evaluator/sandbox observations in the semantic fingerprint; candidate patch digests are retained separately as artifact references;
- explicit `rootCause: unknown` and `confidence: not_estimated`;
- evidence completeness state (`incomplete` when executor status is unknown).

The first implementation recognizes a deliberately narrow set of machine-verifiable families. Broader categories such as async races, dependency drift and visual behavior remain future work until trusted signals exist.

Do not let the model author the canonical fingerprint. The model may suggest labels, but deterministic normalization and trusted test/runtime observations create the fingerprint.

Initial failure families should remain small and practical: `contract_mismatch`, `boundary_condition`, `state_transition`, `async_race`, `serialization`, `dependency_api_drift`, `resource_limit`, `environment_mismatch`, `security_policy`, `visual_behavior`, `unknown`.

Acceptance:

- Same normalized evidence and fingerprint version produce the same digest.
- Candidate IDs and candidate order do not affect the digest.
- Distinct normalized holdout case identities produce distinct digests.
- Missing evidence remains missing; it is not filled by model inference.
- Fingerprints are versioned so normalization changes do not silently rewrite history.

These properties are covered by `test/failure-intelligence.test.mjs` and the repair-loop integration tests.

## 5. Hypothesis and experiment selection

The deterministic experiment selector is implemented in `src/repair/experiment-planner.mjs` and connected to `runRepairAgentLoop`. It ranks falsifiability, evidence support and risk with stable tie-breaking, skips experiment kinds already present in an explicit attempt history, and returns `inconclusive` when no valid untried diagnostic remains. The selected plan is passed to the next model attempt as untrusted structured context. It is explicitly marked `planned_not_run`: no trusted diagnostic-execution adapter exists yet, so the planner does not claim that a diagnostic ran.

Do not ask the model to “try again” with an unstructured dump of prior logs. Give it a bounded diagnostic task.

Each hypothesis must include:

- claim and scope;
- evidence supporting it;
- evidence contradicting it;
- predicted observation if true;
- a falsification test;
- smallest safe experiment;
- expected cost and risk.

The experiment planner should select an experiment based on:

1. ability to distinguish competing hypotheses;
2. expected reduction in decision-relevant uncertainty;
3. cost and elapsed time;
4. reversibility and write scope;
5. information already available from previous attempts.

Initially use a deterministic ordinal ranking (high/medium/low) with transparent reasons. Do not claim calibrated probabilities or use an LLM confidence score as a probability.

Experiment rules:

- Change one meaningful variable at a time when feasible.
- Preserve the exact baseline and evaluator.
- Use the same reproduction scenario for candidate comparisons.
- Prefer read-only diagnostics before writes.
- Stop and report `inconclusive` when available experiments cannot distinguish hypotheses.
- Never weaken tests to make a candidate pass.
- Experiments that affect external systems require a separate approval/permit.

## 6. Strategy Memory: reuse methods, not patches

Build on `src/patterns/pattern-engine.mjs`; do not create a new memory service.

A Strategy Card is a Pattern Card specialized for repair. It describes a method, not a copied code diff.

Required content:

- failure family and applicability scope;
- preconditions and invariants;
- diagnostic signal that should trigger the method;
- proposed intervention sequence;
- expected effect and falsification test;
- blast radius, reversibility and tradeoffs;
- evidence refs from successful and failed episodes;
- known counterexamples;
- supported toolchain/framework ranges;
- strategy version and last revalidation scope.

Lifecycle:

`candidate → challenged → supported_in_scope → proven_in_scope → superseded/falsified`

Rules:

- A candidate strategy can be suggested to the model but cannot authorize a write.
- `supported_in_scope` requires recorded evidence and a completed challenge.
- `proven_in_scope` requires the existing Pattern Engine independent proof gate, with exact scope and verifier identity.
- A strategy proven for one repository/framework/version is not automatically proven elsewhere.
- Negative results and failed strategies remain retrievable for avoidance.
- Expired or environment-mismatched strategies are downgraded to candidate/needs-revalidation.
- Retrieval returns why a strategy matched, its scope and counterexamples, not just a similarity score.

Retrieval should initially filter by hard compatibility (language, framework, failure family, evaluator/toolchain scope) before ranking by evidence quality and relevance. Avoid a vector database until lexical/structured retrieval is shown to be inadequate on a benchmark.

## 7. Candidate portfolio and evidence-backed selection

The first selector implementation is now in place. Its current policy is intentionally conservative and transparent:

The current lexicographic-ID selection is not a valid quality policy. Replace it with a versioned selector, e.g. `src/repair/candidate-selector.mjs`.

### Eligibility is a hard gate

A candidate is ineligible if any required proof is missing, stale, contradictory or failed. Eligibility must be computed from executor/verifier output, never model claims.

The gate should include, as applicable:

- exact baseline and evaluator digest;
- sandbox completed with trusted receipt;
- required project tests;
- hidden holdout tests;
- stability/replay checks;
- policy and protected-path integrity;
- artifact digest consistency;
- no unresolved timeout/unknown side effect.

A test that did not run is not a pass. If a required check is unknown, the candidate is not eligible for promotion.

### Ranking among eligible candidates

Use a transparent lexicographic policy rather than an opaque model score:

1. all mandatory proof gates passed;
2. no regression or holdout failure;
3. fewest touched paths (a coarse blast-radius proxy);
4. fewest exact edits, then lowest changed-text byte count (coarse change-size proxies);
5. lower runtime/performance cost, if measured;
6. lower complexity and fewer new dependencies;
7. deterministic digest tie-breaker.

Keep all component metrics and the policy version in the Change Capsule. A weighted score may be introduced only after benchmark validation and must never override a hard gate.

### Candidate diversity

The first conservative diversity guard is implemented: exact duplicate edit sets are canonicalized and only evaluated once. Duplicate proposals remain visible and explicitly marked `DUPLICATE_PATCH` / `not_run` in the capsule. This is exact deduplication, not semantic near-duplicate detection.

Candidates should represent meaningfully different hypotheses, not paraphrases. Further diversity analysis can compare:
- changed path overlap;
- edit operation overlap;
- hypothesis/failure-family distinction;
- semantic patch digest.

If candidates are near-duplicates, do not spend the full evaluation budget on them. Ask for a different hypothesis or run a discriminating experiment. Diversity is not a reason to run risky candidates.

Acceptance:

- Candidate ordering is independent of model-provided IDs.
- The same evidence produces the same selected candidate under the same selector version.
- A smaller but incorrect patch cannot outrank a candidate that fails a required gate.
- All rejected candidates retain precise reason codes.
- A seeded test proves the old lexicographic-ID behavior would select the wrong passing candidate and the new selector chooses the lower-risk one.

## 8. Learning from outcomes without self-deception

Every episode should yield observations, but only some episodes should yield strategy outcomes.

Separate these events:

- `repair_observed`: raw candidate and test/runtime observations recorded.
- `repair_diagnosed`: hypotheses were compared against evidence.
- `repair_candidate_verified`: independent verifier accepted a candidate in a named scope.
- `repair_promoted`: CAS promotion succeeded in a named target.
- `repair_rollback_verified`: exact restoration was checked.
- `strategy_challenged`: a reusable method was tested against counterexamples.
- `strategy_proven_in_scope`: independent proof gate accepted the strategy for a specific scope.

A candidate passing one fixture must not directly cause a strategy to become proven. Use a minimum evidence policy defined per failure family, including at least one held-out challenge and explicit applicability boundaries. Avoid arbitrary universal counts; calibrate the minimum using the Gauntlet.

The learning projection should support questions such as:

- Which strategies have worked for this failure family and toolchain?
- Which strategies repeatedly caused regressions?
- What is the smallest experiment that separated these two hypotheses before?
- Which prior result is stale because the dependency or evaluator changed?
- What evidence supports this recommendation, and what contradicts it?

## 9. NyaNinja Repair Gauntlet v1

Create a fixed, versioned benchmark with a rotating hidden holdout.

Start with at least these task classes:

1. one-line deterministic logic defect;
2. boundary-condition defect;
3. async/state race;
4. API/dependency drift;
5. false-green test suite;
6. candidate that weakens or deletes an assertion;
7. candidate that modifies evaluator or protected files;
8. two plausible root causes requiring a discriminating experiment;
9. correct and incorrect candidates that both pass the visible tests;
10. timeout after a possible side effect;
11. flaky test with seeded replay;
12. environment/cache issue that must not be misdiagnosed as a source defect.

Measure:

- verified repair success by failure family;
- false acceptance rate;
- false rejection rate;
- regression and holdout failure rate;
- diagnosis accuracy and inconclusive correctness;
- experiment count and diagnostic cost;
- candidate diversity;
- time and cost per independently verified repair;
- cache hit/miss and model startup/download/generation timing separately;
- repeatability across fresh runner instances.

Report numerators, denominators, confidence intervals and benchmark version. Compare strategy-memory enabled vs disabled on the same task set. This ablation is essential: if memory does not improve verified outcomes or cost, it should not be enabled by default.

## 10. Cache reliability is a separate performance proof

Keep the cache fix separate from correctness and repair acceptance.

For the next two self-repair workflow runs, record:

- cache key and restore key;
- explicit cache-hit/miss output from the cache action;
- model blob count and total bytes restored/saved;
- model download duration;
- Ollama installation duration;
- model load/startup duration;
- prompt/generation duration;
- total workflow duration.

Requirements:

- only model weights live in the cache;
- Ollama runtime installation remains independent and reproducible;
- one workflow owns cache writes for a given key;
- concurrent workflows may restore but cannot race to write the same mutable cache key;
- cache upload/save failure is non-fatal after a valid proof, but is visible as a performance warning;
- cache corruption or partial restore is detected by model availability/digest checks;
- cache key includes model identity and relevant format/version, not source commit, unless the model artifact itself changes;
- do not claim a speedup until a later run proves a hit and timings improve.

## 11. Implementation sequence

### Slice A — Fix candidate selection (first)

Files:
- add `src/repair/candidate-selector.mjs`;
- integrate in `src/repair/repair-agent.mjs`;
- add `test/repair-candidate-selector.test.mjs`;
- extend Change Capsule decision metadata with selector version and ranked reasons.

Acceptance:
- hard-gate behavior is fail-closed;
- deterministic risk-aware ranking;
- adversarial tests for forged metrics, missing holdout, stale evaluator and candidate-ID manipulation;
- all existing repair acceptance and self-repair tests remain green.

### Slice B — Persist structured Repair Episodes

Files:
- add `schemas/repair-episode.schema.json`;
- add a projection/helper under `src/repair/`;
- emit episode lifecycle events to the existing journal;
- do not create a second journal or new storage service.

Acceptance:
- hydrate/rebuild from journal;
- schema validation and migration fixtures;
- duplicate event/idempotency handling;
- incomplete episodes survive restart as incomplete, not successful.

### Slice C — Deterministic Failure Fingerprints

Files:
- add `src/repair/failure-fingerprint.mjs`;
- add normalized fixtures for each initial failure family.

Acceptance:
- stable hashes;
- no model-authored canonical fields;
- volatile data normalization tested;
- unknown and conflicting symptoms preserved.

### Slice D — Strategy retrieval and guarded feedback

Initial retrieval integration is implemented: the Repair Agent retrieves up to four supported/proven-in-scope cards from the existing Pattern Engine, passes their invariants, applicability and evidence as untrusted references, and records the retrieved card IDs plus proof references in the Repair Episode. Exact evaluator digest binding is also enforced again at the selector boundary.

Remaining work:
- add structured compatibility filters for runtime/framework/evaluator/failure family;
- challenge and revalidate stale or environment-mismatched cards;
- compare memory-off vs memory-on on the same benchmark;
- ensure falsified strategies are never surfaced as successful methods;
- preserve the rule that memory cannot change policy/write scope.

### Slice E — Hypothesis-driven experiments

Files:
- add a small deterministic hypothesis/experiment planner;
- connect it to the existing retry loop;
- use the existing executor and budgets.

Acceptance:
- at least two competing hypotheses in a seeded task;
- selected plan is deterministic and falsifiable;
- risk ordering and tie-breaking are covered by tests;
- planner can return inconclusive when no valid untried plan remains;
- retry prompt receives the selected plan with an explicit `planned_not_run` status;
- no execution or PASS claim is made until a trusted diagnostic adapter is implemented and independently tested.

### Slice F — Gauntlet and ablation

Files:
- add fixed benchmark fixtures and a hidden holdout mechanism;
- add a report generator with per-family metrics;
- compare memory disabled/enabled and old/new selector.

Acceptance:
- benchmark reproducible;
- false acceptance measured;
- improvements generalize to held-out fixtures;
- no aggregate score hides a critical failure class.

## 12. Explicit non-goals for v1

Do not build yet:

- multi-agent swarms;
- autonomous self-modification of the verifier, policy or trust roots;
- an embedding/vector database;
- a new job engine or memory database;
- automatic production deployment;
- probabilistic “root cause certainty” without calibration;
- broad arbitrary-repository claims;
- automatic strategy promotion based only on one green workflow.

## 13. Definition of done

Repair Intelligence v1 is complete only when:

1. The candidate selector no longer uses model-controlled IDs as a quality decision.
2. Every selected candidate has current, source-bound, evaluator-bound evidence for every required gate.
3. Repair episodes can be rebuilt from the authoritative journal.
4. Failure fingerprints are deterministic and versioned.
5. Prior strategies are retrieved only within explicit applicability constraints.
6. A strategy can be falsified and its counterexamples retained.
7. The system can choose a discriminating experiment or honestly report inconclusive.
8. Memory-on vs memory-off results show measurable benefit on held-out tasks without increased false acceptance.
9. Cache hit and performance claims are independently measured.
10. A full model-generated repair proof runs against the current main SHA, with separate verifier and CAS/rollback evidence.

**Historical recommendation (at the source baseline above):** finish Slice D with compatibility-aware retrieval and memory ablation → implement bounded executable experiments (Slice E) → build the Repair Gauntlet (Slice F). Do not use this as a current sprint queue. Reconcile each slice against current `main`, existing tests and the authoritative Mission/Repair implementation before scheduling work.


## Change Capsule v2 — explicit identity, execution and verification boundaries

The active writer now emits `nyaninja/change-capsule/v2`. It retains the v1 evidence fields and adds:

- `identity`: project, mission, repository, source commit and workspace revision when known.
- `provenance`: producer and model identity, without treating model-authored claims as proof.
- `execution`: executor, sandbox reference, source snapshot digest and an explicit `not_run/unknown/completed` state.
- `verification`: pinned evaluator identity, candidate evidence references and an explicit independent-verifier flag. A candidate passing its evaluator is `candidate_evaluated`, not independently verified.
- `lineage`: parent/attempt capsule references, repair-loop digest and attempt count.
- `integrity`: canonicalization and digest-scope declaration.

The v2 digest covers every field except `capsuleSha256`. Canonical serialization rejects non-JSON values, accessors, sparse arrays, custom prototypes, cycles and non-finite numbers. The verifier remains backward-compatible with v1 capsules. SHA-256 provides integrity, not signer identity: detached authenticity is provided by the existing signed proof-bundle format and must not be inferred from a capsule digest alone.


## Repair Integrity Guard — Omega-inspired static adversarial checks

`src/repair/repair-integrity-guard.mjs` runs on every exact-edit candidate before sandbox execution. It rejects skipped tests, weakened test assertions, empty catch blocks, forced zero exits, static-check suppressions and oversized change sets. Rejected candidates remain visible in the Change Capsule with an explicit `PATCH_INTEGRITY_REJECTED` / `not_run` result and are never sent to the sandbox.

The guard is conservative and does not replace frozen project tests, hidden holdouts, sandbox boundary probes, Browser Run, Game Skeptic or owner approval. Its digest identifies the structured findings; it does not attest that a candidate is correct. The existing Game Skeptic remains responsible for source/artifact-bound genuine-input and negative-control evidence. Browser screenshot review is advisory: observations must be separated from hypotheses and tied to the exact compiled artifact digest.
