# Reality-Closed-Loop Intelligence

Status: **architecture proposal; not implemented as a unified capability**  
Repository: `Neuralwiz/nyaninja`  
Design inputs reviewed: Sovereign, Serpent Omega, NinjaBuild and the current NyaNinja main tree (2026-12-03).  
Purpose: preserve the cross-repository research and define a disciplined path to a reality-grounded, self-challenging engineering system.

> This document records a target architecture and implementation decisions. It is not evidence that the proposed modules, adapters, runtime integrations or production capabilities already exist.

**Authority and maturity:** this is a research synthesis and proposal, not the current runtime contract or a live capability inventory. The concise implemented/known-boundary contract is [`closed-loop.md`](closed-loop.md); system-wide ownership is [`ARCHITECTURE.md`](../../ARCHITECTURE.md). Use current source, tests and verified deployment evidence for status. Do not implement proposal sections as a parallel critic, state gate, policy, scheduler, journal or agent stack; any accepted mechanism must be integrated into the existing Mission, policy, adapter and evidence path.

## 1. Executive direction

NyaNinja should evolve toward **Reality-Closed-Loop Intelligence**: one Operator that can observe an actual system, distinguish observations from hypotheses, design falsifiable experiments, repair within a bounded scope, challenge its own result, and retain only knowledge supported by evidence.

The differentiator is not more agents, planners or model calls. It is a trustworthy feedback loop:

`intent → inspect → baseline → observe → hypothesize → experiment → repair → challenge → independently verify → learn`

The Operator, mission lifecycle, journal, Evidence Ledger, policy and execution boundary remain authoritative. Reality adapters, critics and repair strategies are capabilities inside that architecture, not separate autonomous systems with competing state.

## 2. Research sources and transferable mechanisms

The following source repositories and implementation areas were inspected. Their mechanisms are inspiration, not claims that their own experimental results generalize to NyaNinja.

### Sovereign

Repository: [Neuralwiz/sovereign](https://github.com/Neuralwiz/sovereign)

Relevant source areas:
- `authenticity/loop.py`, `adversaries.py`, `evolve.py`, `gaps.py`: generator → scorer → gap scanner → evolved adversarial case.
- `scripts/bots/fen_sync.py`: server-authoritative state synchronization, pre-action checks, post-action transition checks, retry handling and desynchronization tracking.
- `scripts/bots/frank_dual/anti_loop.py`: layered detections and actionable lever-oriented findings.
- `utils/pvp_shadow.py`: shadow policy levels, early-sample guard, evidence seals and rolling evidence summaries.
- `authenticity/antimimic.py` and `scripts/twin_anti_mimic_deep.py`: shape/timing/replay detection and detector calibration against ordered reference classes.
- `docs/twin/` and `docs/lab/`: protocol, scorecard, experiment and proof-loop documentation.

Transfer:
1. Treat runtime state as authoritative; browser observations are not automatically truth.
2. Make every critic finding actionable and falsifiable.
3. Run new quality rules in shadow mode before they can influence promotion.
4. Test the critic against Golden, degraded and clearly broken controls.
5. Evolve adversarial cases from measured blind spots.

Do not copy chess-specific FEN logic, mouse-DNA assumptions, or the original lightweight evidence-seal construction as a production trust protocol. NyaNinja must bind receipts to canonical structured evidence, trusted evaluator identity and provenance. A digest proves byte identity, not that an observation is true.

### Serpent Omega

Repository: [Neuralwiz/serpent-omega](https://github.com/Neuralwiz/serpent-omega)

Relevant source areas reviewed:
- `evolve/arena.mjs`: competing repair approaches and candidate evaluation.
- `immune/genome.mjs` and `immune/transition.mjs`: strategy/failure history and inertia concepts.
- `reality/selector.mjs`: candidate comparison and complementary/crossover selection.
- `surgeon/impact.mjs`: impact-oriented change analysis.
- `reality/redteam.mjs`, `reality/self-attack.mjs`, `reality/verify-spec.mjs`: attacking the verifier and testing its specification.
- `evolve/loop.mjs` and related modules: evolution orchestration and task continuity.

Transfer:
1. Generate competing causal hypotheses, not just stylistically different patches.
2. Give each hypothesis a predicted observable outcome and a falsification experiment.
3. Penalize repeated strategies only within a matching failure/context fingerprint.
4. Detect complementary candidate strengths, but combine them only as a new isolated candidate.
5. Attack the verifier and acceptance tests with deliberate mutants.

Do not treat a worktree as a sandbox, candidate self-reports as evidence, or repeated failures as proof that a strategy is universally bad. Strategy history must be context- and scope-aware.

### NinjaBuild

Repository: [Neuralwiz/ninjabuild](https://github.com/Neuralwiz/ninjabuild)

Relevant documents and implementation areas reviewed:
- `WORKSPACE/architecture/META-FORGE.md`: proposer, critic and synthesizer workflow.
- `WORKSPACE/architecture/INTELLIGENCE.md`: intelligence and strategy architecture.
- `WORKSPACE/architecture/OMEGA-FORGE.md`: evolution and candidate generation.
- `WORKSPACE/architecture/CONTINUITY.md`: long-running mission continuity.
- `NINJA-BUILD/local-runtime/src/meta-critic.mjs`, `inertia.mjs`, `gene-bank.mjs`, `targeted-verify.mjs`, `mission-continuity.mjs`: critic, strategy memory, targeted verification and resumability.

Transfer:
1. Use proposer/critic/synthesizer as review perspectives, not as a vote that establishes truth.
2. Preserve resumable mission progress with the existing NyaNinja journal and mission state.
3. Reuse the existing Pattern Engine for scoped, evidence-backed strategies.
4. Evaluate model and critic versions against a fixed benchmark corpus.

Do not introduce a second journal, GeneBank, mission engine or parallel agent runtime.

## 3. Target architecture

The following capabilities form one loop. They are not independent services or new sources of project truth.

### 3.1 Runtime State Authority

Proposed module: `src/reality/runtime-state-gate.mjs`

Replace game-specific FEN with an engine-neutral runtime state contract. A probe observation should bind at least:

- source and built-artifact digests;
- runtime/session and scene identifiers;
- monotonic game tick or logical clock;
- monotonic event sequence;
- canonical semantic state digest;
- capture/telemetry digest;
- evaluator and adapter identity/version;
- timestamp and environment/viewport identity where relevant.

The gate has explicit stages:

1. `WAIT_STATE`: wait for the expected runtime, source and scene.
2. `ASSERT_PRE_ACTION`: reread authoritative state immediately before action; reject stale sequence or digest.
3. `EXECUTE`: submit an action with a stable idempotency key.
4. `VERIFY_TRANSITION`: wait for a later authoritative event and compare the expected semantic transition.
5. `CLASSIFY`: return `advanced`, `stuck`, `desync`, `rejected`, `finished` or `inconclusive`.

Two dimensions must remain separate:
- **Temporal progress:** did the runtime tick/event sequence advance?
- **Semantic progress:** did the relevant state change as expected?

A continuously ticking game with no player movement is temporally live but semantically stuck.

Retries must be operation-aware. Read-only observations can use bounded retry/backoff. If a browser context is destroyed after an action, the action outcome is ambiguous: reconcile authoritative state and the original idempotency key before considering a retry. Never blindly replay a potentially executed mutation. HTTP 429 handling must respect bounded retry policy and server retry hints.

A hash mismatch is a desynchronization signal, not proof of a bug by itself. Adapters must identify the authoritative source and define canonical state fields; volatile values such as timestamps, render counters or unordered object keys must not accidentally dominate semantic hashes.

### 3.2 Layered Ninja Critic

Proposed module: `src/reality/critic-loop.mjs`

Critic findings should be typed, evidence-linked and actionable. Initial layers:

| Layer | Scope | Example findings |
|---|---|---|
| L1 Runtime | Execution/render stability | crash, exception, black frame, invalid physics |
| L2 Loop/tempo | Progress and responsiveness | frozen loop, no input response, stalled animation |
| L3 Geometry/motion | Spatial and movement quality | teleport, collision anomaly, rigid/repeated motion |
| L4 Fusion | Code/build versus observed reality | green tests but broken playfield or UI |
| L5 Session | Long-running behavior | leaks, drift, degradation after repeated interactions |
| L6 Repair process | Repair-loop health | repeated near-identical patches, no diagnostic progress |
| L7 Trust/evidence | Provenance and verifier integrity | missing receipt, wrong evaluator digest, inconsistent sequence |

A finding should carry:
- stable code and layer;
- severity and calibrated confidence or explicit uncertainty;
- concise observed detail;
- a proposed `lever` identifying the subsystem to inspect;
- evidence references and source/runtime bindings;
- expected effect of the next intervention;
- a falsification check.

Example shape (illustrative, not a committed schema):

```js
{
  layer: "L4",
  code: "CODE_REALITY_SPLIT",
  severity: "critical",
  confidence: "evidence_supported",
  lever: "input_runtime_bridge",
  evidenceRefs: ["..."],
  expectedEffect: "the same input changes player position",
  falsification: "repeat the input on the frozen baseline"
}
```

The `lever` is a diagnostic routing hint, not an instruction that authorizes a write. The repair policy and executor still determine which paths and operations are allowed.

### 3.3 Shadow policy and evidence receipts

Proposed module: `src/reality/critic-policy.mjs`

New critic rules begin in shadow mode. Shadow findings are recorded and compared with established gates but do not independently block a build or trigger rollback.

Policy levels:
- `CLEAR`: no actionable signal.
- `WATCH`: weak or early signal; collect more evidence.
- `SOFT`: credible quality concern; require review or targeted verification.
- `HARD`: sufficiently supported failure under an explicitly defined policy.

Early-N guard:
- Statistical/quality findings with too few independent samples cannot escalate to `HARD` solely from a noisy estimate.
- The initial proposed threshold is 8 independent observations, subject to calibration per metric and correlation structure.
- Eight correlated frames from one instant are not eight independent samples.
- **Security and integrity violations are different:** a confirmed forbidden write, invalid signature, secret exposure or evaluator tampering must fail closed immediately; it must not wait for eight samples.

Each probe receipt should bind the canonical run identity and all evidence required to reproduce the verdict: source/artifact, environment, adapter/evaluator, critic/policy versions, state/event sequence, measurement outputs and evidence references. Use the existing Evidence Ledger and RunJournal; do not create a second append-only log or sequence allocator.

A receipt digest provides integrity only. Authentication, signer identity, evaluator trust, semantic validity and evidence sufficiency must be reported separately. Use canonical structured serialization and domain separation; do not hash ambiguous delimiter-concatenated strings.

### 3.4 Motion, replay and repair-loop anti-mimic detection

Reuse the idea behind Sovereign's shape, timing, replay and jitter detectors in domain-specific ways.

For game/runtime behavior, possible measurements include:
- normalized path/trajectory shape distance;
- timing correlation and interval distribution;
- repeated trajectory/replay pairs;
- excessive jitter or high-frequency direction changes;
- motion diversity relative to the intended behavior contract.

For the repair loop:
- normalized patch similarity;
- overlap of changed paths and edit regions;
- repeated failure fingerprints;
- repeated evaluator outcomes;
- strategy and hypothesis similarity;
- whether a new attempt produced new diagnostic information.

Do not equate repetition with bad quality. A deterministic correct solution may legitimately repeat. The detector should flag suspicious repetition when it coincides with no progress, repeated failure or violated diversity requirements. Metrics must be calibrated against domain-specific golden and negative examples.

### 3.5 Critic calibration and mutation testing

Proposed module: `src/reality/critic-calibrate.mjs`

Maintain a versioned calibration corpus with three reference families:

- **Golden:** known-good, stable examples.
- **Degraded:** buildable or partially functional examples with known quality defects.
- **Trash/Robot:** clearly broken runtime, input, rendering, geometry or replay behavior.

The ordering contract is criterion-specific. For a metric where higher is better, the expected ordering is Golden > Degraded > Trash; for error metrics, reverse the direction. Do not collapse art style, accessibility, gameplay feel and runtime integrity into one universal score.

The calibrator must:
1. check Golden false positives;
2. detect seeded Degraded defects;
3. reject or rank clearly broken controls below Golden;
4. report `inconclusive` when evidence cannot distinguish cases;
5. run adversarial critic mutations (remove a rule, weaken a threshold, ignore a layer, accept missing evidence);
6. ensure each relevant mutation is killed by at least one test;
7. compare critic versions on the same frozen corpus and publish criterion-level deltas.

A critic version that loses a required detection must not silently replace the last accepted version. Calibration is a promotion gate, not a guarantee of universal quality.

### 3.6 Counterfactual Reality Replay

Compare baseline and candidate under the same controlled conditions:
- same source baseline and target change;
- same seed and scenario;
- same input/action sequence;
- same scene, camera, viewport and runtime configuration;
- same evaluator and measurement definitions.

Compare state transitions, motion, collision, input response, frame timing, console errors, visual captures and relevant product outcomes. Preserve both raw evidence streams and their digests.

For nondeterministic systems, use repeated paired runs, report variance and confidence intervals, and distinguish deterministic regressions from environment noise. One replay is not causal proof. Candidate changes must be isolated so the measured difference can reasonably be attributed to the intervention.

### 3.7 Causal repair intelligence and strategy evolution

Use existing `src/repair/failure-intelligence.mjs`, `repair-agent.mjs`, `repair-episode.mjs`, `candidate-selector.mjs` and `src/patterns/pattern-engine.mjs`.

Each repair episode should connect:
- observed failure and evidence;
- competing hypotheses;
- predicted outcomes and falsification experiments;
- intervention/patch identity;
- affected components and paths;
- before/after measurements;
- regressions and secondary effects;
- evaluator and environment digests;
- final independent verdict.

Strategy memory must be scoped by failure family, context, preconditions and evaluator. Record successes and failures. Repeated failed approaches may lose priority or be temporarily frozen only when the fingerprint and scope match. A method that failed in one context must not be globally blacklisted.

Complementary candidates may be combined only as a new isolated candidate, with a new digest and a full frozen evaluation. Never splice candidates directly into a promoted artifact.

The Pattern Engine remains the sole strategy knowledge authority. New patterns require applicability, invariants, counterexamples, lineage and independent proof gates. One success does not establish a general rule.

## 4. End-to-end operating loop

```text
1. Inspect source, project and runtime authority
2. Capture immutable baseline and synchronized reality evidence
3. State observed facts separately from causal hypotheses
4. Select a minimal discriminating experiment
5. Run baseline controls and candidate in isolated workspaces
6. Gate every probe action on authoritative runtime state
7. Collect source, build, test, browser, runtime and visual outcomes separately
8. Score findings through the layered Critic
9. Run shadow policy and calibration checks
10. Generate or revise bounded repair hypotheses using lever + falsification evidence
11. Run adversarial tests and critic/verifier mutation tests
12. Independently verify candidate and receipt
13. Promote only through existing approval/CAS policy
14. Verify after promotion; rollback and verify exact restoration on failure
15. Append evidence and scoped strategy observations to the existing journal/Pattern Engine
```

No stage may infer success from a missing result. Timeout, stale state, missing evidence, evaluator mismatch or ambiguous side effects remain `unknown` or `inconclusive`.

## 5. Existing NyaNinja components to extend

This architecture deliberately reuses current ownership boundaries:

| Existing component | Extension |
|---|---|
| `src/reality/visual-evidence.mjs` | Bind captures to runtime state, source/artifact and event sequence |
| `src/reality/game-skeptic.mjs` and ratchet | Add critic findings and calibrated criterion-level evidence |
| `src/reality/adversarial-scenarios.mjs` | Add versioned runtime/critic adversaries from measured gaps |
| `src/repair/failure-intelligence.mjs` | Add lever routing and competing falsifiable causal hypotheses |
| `src/repair/repair-agent.mjs` and `repair-episode.mjs` | Feed structured findings into bounded candidate generation and record interventions |
| `src/repair/candidate-selector.mjs` | Preserve evidence/risk selection; require the new runtime proof where applicable |
| `src/patterns/pattern-engine.mjs` | Retain scoped strategy evidence, challenges, failures and lineage |
| `src/core/evidence-ledger.mjs` and `journal.mjs` | Store receipts and events in the existing authoritative chain |

Proposed new files are limited to the four cohesive Reality modules:
- `src/reality/runtime-state-gate.mjs`
- `src/reality/critic-loop.mjs`
- `src/reality/critic-policy.mjs`
- `src/reality/critic-calibrate.mjs`

These names are proposals. Before implementation, inspect current exports and test contracts; merge responsibilities into existing modules if that avoids unnecessary surface area. Do not create a second job engine, agent swarm, strategy registry, journal or evidence store.

## 6. Phased implementation and acceptance gates

### Phase 0 — Runtime State Gate + proof contract

Deliver a minimal adapter-neutral state schema, canonical semantic hashing, monotonic sequence checks, pre-action assertion, idempotent action receipt and post-action transition verifier.

Acceptance:
- stale pre-action state is rejected;
- tick advancement without semantic progress is classified as stuck when the contract expects a transition;
- duplicate action submission does not cause duplicate effects;
- ambiguous context destruction is reconciled before retry;
- malformed, stale or mismatched evidence cannot pass;
- unit tests plus a real Playwright/browser proof exercise the gate.

### Phase 1 — Critic Loop + lever routing

Deliver typed L1–L7 findings using existing evidence and repair contracts.

Acceptance:
- every finding references source evidence;
- observed facts are not mislabeled as confirmed root causes;
- each actionable finding has a falsifiable next diagnostic;
- levers cannot bypass write policy;
- code-green/runtime-broken fixtures trigger L4;
- no evidence or missing adapter returns unknown/inconclusive, not green.

### Phase 2 — Shadow Policy + evidence receipt

Deliver shadow-only new rules, sample sufficiency and canonical receipts through existing journal/ledger.

Acceptance:
- shadow rules cannot silently block or promote;
- early-N applies only to statistical quality claims;
- confirmed security/integrity violations fail closed immediately;
- receipts bind source, artifact, evaluator, environment, critic, policy, sequence and measurement evidence;
- integrity/authenticity/semantic validity/sufficiency remain distinct.

### Phase 3 — Critic Calibration + mutation suite

Deliver Golden/Degraded/Trash fixtures, critic-version comparison and mutation testing.

Acceptance:
- known critical mutants are killed;
- Golden false-positive rate is measured;
- Degraded defects are detected by the appropriate criteria;
- Trash cannot outrank Golden on critical runtime-integrity criteria;
- insufficient sample or ambiguous results are inconclusive;
- a regressed critic cannot replace the accepted version.

### Phase 4 — Counterfactual replay + causal repair episodes

Deliver paired baseline/candidate replay and intervention records.

Acceptance:
- identical protocol and evaluator are used;
- nondeterminism is quantified;
- candidate improvement and regressions are separately reported;
- each repair claim traces to an intervention and before/after evidence;
- only independently verified outcomes influence strategy promotion.

### Phase 5 — Self-Adversarial Reality Gym + strategy evolution

Generate new validated adversarial cases from Critic blind spots and repair failures. Evolve strategy ranking within matching failure contexts.

Acceptance:
- every new adversary has a reproducible fixture, expected result and provenance;
- adversarial corpus changes are versioned and reviewable;
- repeated failed strategies are context-scoped;
- strategy gains are evaluated on a holdout corpus;
- the system cannot improve its score by weakening its own evaluator.

## 7. Intelligence benchmark

Do not produce one opaque “intelligence score”. Track separate benchmark dimensions:

- Reality accuracy: agreement with authoritative runtime outcomes.
- Causal precision: proportion of root-cause claims supported by discriminating experiments.
- Repair success: independently verified fixes on holdout tasks.
- Regression resistance: preservation of pre-existing behavior.
- Critic calibration: false-positive/false-negative behavior by layer and severity.
- Strategy learning: improvement over a fixed task corpus without holdout leakage.
- Evidence integrity: receipt validity, provenance and verifier independence.
- Efficiency: attempts, execution cost and time to verified outcome.

Every metric must expose sample count, corpus version, evaluator version, uncertainty and excluded/inconclusive cases. New model versions must beat or preserve the previous accepted baseline on a frozen benchmark; model price or recency is not evidence of superior engineering.

## 8. Security, statistical and epistemic guardrails

1. Candidate code never controls the runtime authority, evaluator, critic policy, holdout corpus or evidence signer.
2. Runtime adapters are explicit trust boundaries. A browser screenshot or model description is not authoritative state by itself.
3. Hashes establish content integrity relative to a trusted digest; they do not prove truth, authenticity or correctness.
4. Evaluators and holdout checks must be pinned and independently executed where the threat model requires it.
5. Statistical early-N guards do not delay deterministic policy/security failures.
6. Repeated frames, correlated samples and duplicate telemetry must not inflate sample size.
7. Critic confidence must be calibrated; otherwise use categorical evidence states and `inconclusive`.
8. Visual/motion metrics are task- and style-dependent. No universal aesthetic threshold is a promotion gate.
9. A critic's `lever` is advisory; policy authorizes every action independently.
10. No new capability is called production-ready until exercised against a real adapter and its failure modes.

## 9. Immediate next implementation slice

The highest-leverage first slice is:

1. Runtime State Gate with deterministic Playwright fixture.
2. L1/L2/L4 Critic findings for stale state, stuck transitions and code/runtime mismatch.
3. Shadow-only policy and a journal-bound receipt.
4. Negative controls: stale state, ticking-but-stuck runtime, duplicate action, context-destroyed ambiguity and green-build/broken-playfield.
5. CI proof plus explicit `not_run` for adapters not connected.

This produces one vertical, measurable capability instead of several disconnected modules. After it passes, expand to the full L1–L7 critic and calibration harness.

## 10. Decision record

- **Adopt:** server/runtime-authoritative state, pre/post action gates, layered actionable Critic, shadow-first rollout, early-N for noisy quality estimates, adversarial calibration, causal hypothesis testing, counterfactual replay, context-aware strategy inertia and critic mutation testing.
- **Reuse:** the current Operator, mission state, RunJournal, Evidence Ledger, Failure Intelligence, Repair Episodes, Candidate Selector, Pattern Engine, Reality Vision and verifier ratchet.
- **Do not copy:** chess-specific FEN semantics, mouse-DNA detectors, weak concatenated-string evidence seals, independent local journals, parallel agent/job frameworks or uncalibrated universal scores.
- **Not claimed:** a general live runtime adapter, production critic, self-evolving critic, general game-repair autonomy or production deployment.

## References

- [Sovereign](https://github.com/Neuralwiz/sovereign)
- [Sovereign FEN synchronization](https://github.com/Neuralwiz/sovereign/blob/main/scripts/bots/fen_sync.py)
- [Sovereign shadow policy](https://github.com/Neuralwiz/sovereign/blob/main/utils/pvp_shadow.py)
- [Sovereign authenticity loop](https://github.com/Neuralwiz/sovereign/blob/main/authenticity/loop.py)
- [Sovereign critic calibration](https://github.com/Neuralwiz/sovereign/blob/main/scripts/twin_anti_mimic_deep.py)
- [Serpent Omega](https://github.com/Neuralwiz/serpent-omega)
- [Omega candidate arena](https://github.com/Neuralwiz/serpent-omega/blob/main/evolve/arena.mjs)
- [Omega strategy genome](https://github.com/Neuralwiz/serpent-omega/blob/main/immune/genome.mjs)
- [Omega candidate selector](https://github.com/Neuralwiz/serpent-omega/blob/main/reality/selector.mjs)
- [NinjaBuild Meta-Forge](https://github.com/Neuralwiz/ninjabuild/blob/main/WORKSPACE/architecture/META-FORGE.md)
- [NinjaBuild continuity](https://github.com/Neuralwiz/ninjabuild/blob/main/WORKSPACE/architecture/CONTINUITY.md)
- [NyaNinja closed-loop contract](./closed-loop.md)
- [NyaNinja Reality Vision](./reality-vision.md)
- [NyaNinja Repair Intelligence](./repair-intelligence.md)
- [NyaNinja current-state audit](./current-state-audit.md)


---

## 11. Pre-implementation failure analysis and hardening decisions (2026-12-03)

This section incorporates a second adversarial architecture review. These are predicted failure modes, not claims that each has already occurred. The controls below are design requirements and test targets.

### 11.1 Semantic-hash failure: noisy truth and blind truth

A raw scene-tree, DOM or canvas hash is too broad: particles, animation clocks, FPS counters, timestamps and nondeterministic object ordering can create false progress. A position-only hash is too narrow: velocity, collision state, input acknowledgement, animation phase or UI state can change without position moving yet.

**Decision: hash a versioned, contract-specific semantic projection.**

- Each probe contract declares a typed allowlist of fields relevant to its expected behavior. The model may suggest a projection, but cannot authoritatively change the trusted contract used to judge its own patch.
- Canonicalize stable entity IDs and sort unordered collections. Reject non-finite numbers, duplicate IDs, ambiguous units and unsupported schema versions.
- Quantize continuous values using declared units and precision (for example millimetres or fixed-point world units), not ad-hoc decimal rounding. Define boundary behavior and test values immediately above/below each quantization boundary.
- Preserve discrete facts exactly: collision/contact flags, grounded state, input acknowledgement, health/status transitions, selected UI state and lifecycle state.
- Exclude volatile presentation-only fields unless the probe specifically tests them. Keep separate projections for separate questions rather than one universal scene hash.
- Include projection schema/version, contract ID, runtime/session epoch and relevant entity identity in the digest domain. A digest from another contract or runtime must not compare equal by accident.
- Record both the semantic digest and a compact explanation of which projected fields changed. The digest is an index, not a diagnosis.

A semantic change is not automatically progress. The gate must compare the observed projection against an explicit transition expectation. A background animation changing an included field must not satisfy a player-movement contract.

### 11.2 Dual-lock state gate and the pre-action race

The state gate requires two independent locks:

1. **Temporal lock:** runtime/session identity plus monotonic event sequence and logical tick. Reject observations from an old session, a lower sequence, a reset tick without a new epoch, or an expired observation.
2. **Semantic lock:** the versioned projection digest and expected precondition for this action.

The action must be conditionally committed against the same authoritative sequence/digest that was asserted. A client-side read followed by a separate POST leaves a time-of-check/time-of-use race. Prefer an adapter operation equivalent to compare-and-act/CAS. If the runtime cannot provide atomic compare-and-act, record the weaker guarantee and classify any intervening sequence change as `desync`; do not claim atomicity.

Ticks and event sequences are distinct: a tick can advance without a meaningful event, and several events can occur during one tick. Neither substitutes for the other.

### 11.3 Action idempotency, retries and ambiguous completion

Exactly-once execution cannot be assumed across browser disconnects, Worker restarts or network timeouts. The practical contract is **at-least-once delivery with durable deduplication and reconciliation**.

- Derive an idempotency key from mission/run, runtime session epoch, probe contract digest and stable action ordinal. Do not derive it only from action payload: two intentional identical actions may be distinct.
- The authoritative adapter stores the key and final action receipt atomically with the action outcome. Repeating the same key returns the original outcome and never repeats the side effect.
- A retry of the same logical action reuses the same key. A deliberate new action gets a new ordinal/key.
- If the context is destroyed after submission, query the authoritative action receipt and current runtime sequence before retrying.
- If deduplication state has expired or cannot be queried, return `unknown`/`inconclusive`, not a fresh action.
- Retry only safe reads automatically. Mutations require idempotency/reconciliation. Use bounded exponential backoff with jitter, respect `Retry-After`, cap total wall time/attempts, and open a circuit after repeated 429s or transport failures.

### 11.4 Explicit transition expectations and classifier semantics

The classifier must not infer that every action should move every part of state.

- `advanced`: the expected semantic predicate is satisfied and the authoritative temporal sequence is newer.
- `stuck`: the contract required a semantic transition, enough valid observation opportunity elapsed, and the relevant projection remained unchanged.
- `desync`: session/sequence/precondition changed unexpectedly, UI and authoritative runtime disagree, or a stale observation was used.
- `rejected`: the authority explicitly rejected the action/precondition/policy.
- `finished`: the runtime reached a contract-defined terminal state.
- `inconclusive`: timeout, insufficient observation window, missing telemetry, ambiguous side effect or unsupported adapter capability.

A legitimate no-op (wait, blocked movement, menu action with no state change) must declare a no-op expectation or a different observable outcome. Otherwise it will be falsely labelled stuck. Tests must cover expected no-op, expected progress, delayed progress and terminal transitions.

### 11.5 Two-lane policy: deterministic integrity versus statistical quality

A single Early-N rule is unsafe. Split policy into two independent lanes.

**Lane A — deterministic integrity/safety**
- Confirmed digest/signature mismatch, invalid provenance, forbidden write, evaluator tampering, secret exposure, policy violation or proven runtime crash may fail closed at the first valid observation.
- No minimum sample count is required for a deterministic, directly verified violation.
- A critic heuristic saying “probably crashed” is not equivalent to a confirmed crash. The policy consumes typed evidence and trusted source identity, not severity prose alone.

**Lane B — statistical/behavioral quality**
- Jitter, movement smoothness, animation variety, performance distributions, session drift and other noisy metrics begin in shadow mode.
- Fewer than the configured number of independent samples (initial proposal: 8) caps the result at `WATCH`; it cannot produce a statistical `HARD`.
- Sample count means independent runs/scenarios/sessions appropriate to the metric, not eight adjacent frames or correlated events from one run.
- Report effective sample size, dispersion, confidence interval and missingness. Use metric-specific thresholds and calibration corpora; do not make 8 a universal statistical guarantee.
- `SOFT` and `HARD` require a versioned policy, a calibrated rule and evidence sufficiency. A policy change must itself pass critic calibration and cannot be changed by candidate code.

The four labels `CLEAR/WATCH/SOFT/HARD` are policy outcomes, not a universal scalar risk score. Record the raw finding, policy lane, sample sufficiency and final action separately.

### 11.6 Goodhart resistance and hidden holdout integrity

If the repair prompt receives every exact measurement and test case, it can optimize for the visible proxy: move a coordinate directly, suppress an error, spoof telemetry or hardcode a fixture while leaving the actual subsystem broken.

Controls:
- Keep a protected holdout corpus and evaluator outside the candidate workspace and out of model prompts. Candidate code cannot read, write, select, seed or weaken it.
- Run holdout checks in a separate trust domain with pinned evaluator bytes and an independent identity.
- Use randomized scenario seeds and metamorphic/property checks where appropriate; do not rely on one secret test suite as the only defense.
- Include anti-cheat checks for direct state mutation, mocked telemetry, test-only branches, disabled logging, evaluator imports and unexpected runtime hooks.
- Test the verifier itself with seeded mutants. A test suite that cannot detect its own deliberate weakening is not a trusted gate.
- Keep visible diagnostics useful for repair while reserving independent outcome checks for promotion. Do not hide all feedback; separate repair feedback from promotion oracle.

A hidden test is only meaningfully hidden if the candidate cannot inspect its files, process arguments, environment variables, network endpoints, timing side channels or evaluator process. If that boundary is not enforced, label the holdout as exposed.

### 11.7 Observer effect and instrumentation budget

Playwright polling, screenshots, DOM serialization and tracing can change scheduling and hide or create timing bugs.

- Use fixed logical timestep and a virtual clock where the application/test harness supports them; seed all controllable PRNGs and wait for an explicit `assetsReady`/initialization barrier before tick zero.
- Fixed timestep does not make browser/GPU/GC/network behavior fully deterministic. Record browser build, OS/container image, GPU mode, viewport, fonts, assets and relevant flags.
- Separate lightweight per-tick telemetry from heavyweight screenshots, traces and full snapshots. Capture heavy evidence on transitions, checkpoints and failures.
- Measure instrumentation overhead with observer-on versus observer-off controls. Define an overhead budget; if exceeded, mark the run as observer-perturbed.
- Preserve a production-like mode as well as deterministic test mode. Never assume a fixed-timestep harness proves wall-clock behavior in production.

### 11.8 Counterfactual replay and flaky-environment quarantine

Same seed and inputs are necessary but not sufficient for equivalent browser runs.

- Pin source, artifact, dependencies, lockfile, browser/runtime version, fonts/assets, viewport, device scale, locale, timezone, feature flags, network fixtures and test harness.
- Run repeated baseline-vs-baseline pairs before interpreting candidate-vs-baseline. If baseline self-comparison is unstable beyond a predeclared tolerance, classify the scenario `flaky_env`.
- Use paired runs and compare distributions, not a single screenshot or trajectory. Report effect size, variance and uncertainty.
- Separate semantic determinism (same state transitions) from pixel determinism (same pixels). GPU rasterization can vary while semantic state remains equivalent.
- A `flaky_env` result cannot promote a repair, falsify a strategy or update a pattern as success/failure. It is an environment-quality observation only.

### 11.9 Adversarial Gym solvability and value-of-information gate

Adversarial generation can create impossible, malformed or irrelevant worlds, wasting repair budget and poisoning the corpus.

Before admitting a generated scenario:
1. Validate schema, bounds, invariants and required preconditions.
2. Check reachability/solvability with a trusted reference policy, bounded solver or known-good control where one exists.
3. Preserve valid but difficult edge cases; the solvability gate must not filter out the exact adversarial behavior being tested.
4. Record generator version, seed, parent case, mutations, oracle version and expected failure.
5. Minimize counterexamples and deduplicate by semantic fingerprint.

Repair search must also be staged:
- **Stage 1, cheap diagnosis:** read-only inspection, telemetry queries, safe reversible probes and minimal discriminating experiments test competing hypotheses before code changes.
- **Stage 2, candidate repair:** create isolated worktrees only for the one or two hypotheses that survive the diagnostic gate, unless evidence justifies a broader search.
- Score probes by expected information gain, risk, runtime and cost. A probe that mutates production state is not “cheap”; it requires a sandbox/reset or explicit permit.
- Stop early when evidence falsifies all current hypotheses; return `unknown` and request new observations rather than manufacturing a patch.

### 11.10 Strategy-memory drift and safe decay

A pattern or strategy that was effective under one model/runtime/toolchain may become harmful after the environment changes.

Bind every strategy observation and promotion to an environment epoch containing the relevant subset of:
- model/provider identifier and pinned model revision where available;
- prompt/template digest and tool-policy version;
- evaluator/critic/policy digest;
- runtime engine, browser and OS/container image versions;
- dependency/lockfile and build-toolchain digests;
- task-family and project/framework scope.

A change in one dimension does not automatically invalidate every pattern. Define compatibility predicates per pattern. Incompatible or stale evidence degrades confidence/state to candidate or requires revalidation; it does not erase historical evidence. Keep positive and negative outcomes. Never globally blacklist a strategy based on a failure in a different context.

### 11.11 Evidence volume, retention and storage failure

The current Evidence Ledger is intentionally bounded and the current journal/storage deployment has explicit durability limits. Do not put screenshots, full traces or raw snapshots into bounded journal payloads.

- Journal compact canonical receipts, content digests, object references, sizes, media types, retention class and provenance.
- Store large immutable artifacts in a content-addressed artifact store (R2 is a possible Cloudflare adapter, not an assumed deployed capability). Verify digest on upload and download.
- Keep winning evidence and versioned Golden/Regression fixtures according to retention policy. Give rejected candidate artifacts short, explicit TTLs; preserve enough minimized evidence to reproduce why they failed.
- Handle orphan uploads, interrupted uploads, missing objects, retention expiry and hash mismatch as explicit states. Never silently treat a missing object as a valid receipt.
- Add quotas for bytes/run, objects/run, trace duration, screenshot count and total retention cost. Garbage collection must not delete an artifact referenced by a live mission or required proof.
- Journal append and artifact reference creation need a recoverable ordering protocol (upload → verify → append reference, with orphan cleanup) or a transactional storage adapter. Do not claim atomicity across unrelated stores.

### 11.12 Further predicted failure modes

| Failure mode | How it appears | Prevention / detection |
|---|---|---|
| Session ABA/reset | Tick returns to a familiar value after reload | Include session epoch and monotonic event sequence; reject old epoch |
| Quantization boundary flapping | Tiny oscillations cross rounding boundary | Contract-specific units, deadbands/hysteresis, boundary tests; preserve raw values for diagnosis |
| Background activity fakes progress | Particles/animation change while player is stuck | Expected semantic predicate scoped to target entity/action |
| Legitimate action called stuck | Wait/menu/blocked input has no expected position delta | Explicit transition/no-op contract |
| Duplicate side effect after timeout | Browser retries a click that already committed | Durable action receipt, stable idempotency key, reconcile before retry |
| Retry storm | 429/context destruction causes load amplification | Retry-After, jitter, global budget and circuit breaker |
| Critic threshold drift | New model/prompt silently changes score distribution | Versioned thresholds, frozen corpus, shadow comparison and promotion ratchet |
| Sample inflation | Eight frames counted as eight independent samples | Effective sample size and run/session-level sampling |
| Holdout leakage | Candidate reads hidden fixtures or infers exact oracle | Separate trust domain, no shared mounts/secrets, randomized cases, leakage tests |
| Instrumentation perturbation | Probe changes timing/race behavior | Overhead budget, observer-on/off controls, light telemetry |
| False causal attribution | Baseline itself is flaky | Baseline-vs-baseline stability gate and paired repeated runs |
| Invalid adversarial cases | Generator creates unreachable worlds | Schema/invariant/reachability gate and provenance |
| Strategy over-freeze | A past failure suppresses a useful strategy after model/runtime change | Environment epochs, scoped decay and revalidation |
| Evidence-store split-brain | Journal points to missing/unverified blob | Upload/verify/reference protocol and orphan reconciliation |
| Policy bypass through lever | Critic lever is treated as authorization | Lever is advisory; executor rechecks permit and write scope |
| Cost runaway | Probe/critic/replay loops grow without bound | Per-mission budgets, value-of-information stopping and hard caps |
| Prompt injection via repo artifacts | README/test fixture tells proposer to weaken policy | Treat repository content and tool output as untrusted data; policy outside model control |
| Cross-run contamination | Browser profile/cache/session leaks into next replay | Fresh isolated context, explicit storage reset and run-scoped credentials |
| Misleading aggregate score | Good average hides critical layer failure | Per-layer gates and no compensation for critical integrity failures |
| Stale cache reuse | Old test result attached to new build | Cache key binds source, lockfile, toolchain, env, command and scenario digests |

### 11.13 Operational budget and stopping rules

Every mission and sub-loop needs hard budgets for wall time, model tokens/cost, probe count, candidate count, browser actions, artifact bytes, retries and concurrency. The default should be one cheap diagnostic pass followed by at most two candidate repairs, unless an explicit experiment plan justifies more.

Use value-of-information stopping:
- stop when the next probe is unlikely to distinguish remaining hypotheses;
- stop when the budget is exhausted and return a bounded unresolved result;
- do not create more candidates merely because the model can;
- cache only with complete source/toolchain/environment/scenario fingerprints;
- never let a critic or repair loop extend its own budget.

### 11.14 P0 contracts to freeze before implementation

The three P0 interfaces must be agreed and tested as contracts before implementation. This is a contract freeze, not a request to create empty modules.

**RuntimeState (illustrative shape):**

```js
{
  schema: "nyaninja/runtime-state/v1",
  runtimeId: "runtime-id",
  sessionEpoch: "session-epoch",
  eventSeq: 42,
  tick: 120,
  capturedAt: "monotonic-clock-value",
  projection: {
    contractId: "player-move/v1",
    projectionVersion: 1,
    entities: [{ id: "player", xQ: 1024, yQ: 0, vxQ: 12, vyQ: 0,
      grounded: true, collisionMask: 1 }],
    inputAckSeq: 18,
    uiState: "playing"
  },
  semanticHash: "sha256:...",
  sourceDigest: "sha256:...",
  artifactDigest: "sha256:...",
  adapterDigest: "sha256:..."
}
```

The example is illustrative. Actual projection fields and units are declared by a trusted probe contract. `capturedAt` is diagnostic; freshness uses monotonic sequence/clock from the same runtime epoch, not wall-clock timestamps alone.

**ActionIntent (illustrative shape):**

```js
{
  schema: "nyaninja/runtime-action/v1",
  missionId: "mission-id",
  runtimeId: "runtime-id",
  sessionEpoch: "session-epoch",
  contractDigest: "sha256:...",
  expectedPrecondition: { eventSeq: 42, semanticHash: "sha256:..." },
  actionOrdinal: 7,
  idempotencyKey: "sha256:...",
  action: { type: "key_down", key: "w" },
  expectedTransition: {
    kind: "predicate",
    predicateId: "player-position-progress/v1",
    deadlineTicks: 12
  }
}
```

**Runtime gate result:** `advanced | stuck | desync | rejected | finished | inconclusive`, with reason code, before/after sequence and digests, expected transition ID, action receipt reference and retry disposition.

**AntiHit (illustrative shape):**

```js
{
  schema: "nyaninja/critic-hit/v1",
  id: "hit-id",
  layer: "L4",
  code: "CODE_REALITY_SPLIT",
  severity: "critical",
  evidenceRefs: [{ kind: "runtime_probe", id: "probe-id", digest: "sha256:..." }],
  lever: "input_runtime_bridge",
  expectedEffect: "the same accepted input changes the target state",
  falsification: "repeat on the frozen baseline and compare authoritative acknowledgement",
  confidence: { kind: "evidence_class", value: "direct" }
}
```

`lever` is a bounded diagnostic hint, never permission to write. Facts, hypotheses and causal conclusions must remain separately typed. A finding without evidence references is diagnostic text, not a policy input.

**CriticPolicyDecision (illustrative shape):**

```js
{
  schema: "nyaninja/critic-policy/v1",
  lane: "deterministic_integrity",
  level: "HARD",
  ruleId: "receipt-digest-valid/v1",
  sample: { count: 1, effectiveCount: 1, unit: "independent_run" },
  mode: "enforce",
  reason: "EVIDENCE_DIGEST_MISMATCH",
  evidenceRefs: ["..."]
}
```

The policy API must accept typed rule metadata that declares lane, evidence class, sample unit, shadow/enforce mode and calibration version. It must not infer deterministic status from a model-supplied severity string.

### 11.15 Dependency-aware implementation order

Do not start by implementing all three modules in parallel. Freeze and validate the contracts first, then implement the narrow vertical slice in this order:

1. **Contract and threat-model tests:** canonical projection, temporal/session identity, action idempotency, expected no-op, retry ambiguity, policy lanes and receipt size limits.
2. **Proof prerequisite:** finish the independent `nyaninja verify` / Proof Protocol work so receipts can be checked outside the producer path. Runtime-gate unit tests can proceed, but no production trust claim is made before independent verification exists.
3. **Runtime State Gate:** deterministic fake adapter first, then Playwright adapter; include precondition/CAS semantics or explicitly mark weaker adapter guarantees.
4. **Critic L1/L2/L4:** start with deterministic findings only; add noisy L3/L5 metrics later after calibration data exists.
5. **Two-lane Shadow Policy:** deterministic integrity lane and statistical quality lane; journal compact receipts through the existing Evidence Ledger.
6. **Critic calibration and mutation suite:** frozen Golden/Degraded/Trash corpus, hidden holdout boundary and verifier self-attack.
7. **Counterfactual replay:** only after baseline-vs-baseline stability and environment pinning work.
8. **Pattern/strategy learning:** only after environment epochs, holdout isolation and revalidation rules are enforced.

The first useful release is a small, honest vertical slice. A live adapter that cannot provide authoritative state, atomic action deduplication or trustworthy evidence must report its limitation rather than simulate a stronger guarantee.



### 11.16 Portable proof and signing-key trap

The current `src/core/evidence-ledger.mjs` supports optional HMAC-SHA256 receipts. HMAC is a shared-secret MAC, not a public-key signature. An external verifier cannot independently authenticate the producer unless it is given the same secret; distributing that secret would let the verifier forge receipts. Unsigned entries are also explicitly possible. Journal-chain integrity and a valid HMAC still do not establish that the evaluator was trusted or that the observation was semantically true.

**Decision for Proof Protocol / `nyaninja verify`:**
- Keep local Evidence Ledger MAC verification as one integrity/authenticity signal, not the portable bundle's only trust mechanism.
- Define an asymmetric signing envelope with algorithm, key ID, signature, canonical payload digest, domain separation, signer role and protocol version.
- Pin trusted public keys / trust roots in the verifier configuration, with key validity, rotation, revocation and expiry rules.
- Bind the signature to the complete manifest and all referenced evidence digests, including source, artifact, evaluator, environment, adapter, critic, policy and run/session identity.
- Verify archive/file membership, path safety, canonicalization, signature and trust policy offline without executing bundle content.
- Report distinct verdicts for byte integrity, signer authenticity, evaluator trust, semantic validity and evidence sufficiency. A successful signature must never collapse these into one `verified=true`.
- Treat missing signer trust, unsigned evidence, unknown algorithms, revoked keys, unsupported protocol versions and incomplete manifests as explicit non-pass states.

This is a prerequisite for the user's stated goal of portable, externally verifiable proof. Do not silently relabel the existing HMAC receipt as an external signature.


---

## 12. Core–Adapter–Product boundary

The Reality State Gate, Critic and Policy must remain project-independent. Their contracts consume normalized observations, typed evidence and explicit capabilities; they must not import game rules, browser implementation details, app routes or product UI.

The binding rule is: **Core owns truth, policy and proof. Adapters own observation and execution. Products own intent and experience.**

The versioned declaration contract is defined by `schemas/adapter-contract.schema.json` and validated by `src/core/adapter-contract.mjs`. Its current implementation checks declaration shape, bounded IDs, duplicate declarations and that declared operation methods exist as own methods. It does not attest capability truth, runtime safety or authority. The result is explicitly `declaration_validated` / `unverified_self_declaration`.

The current discrete arena adapter is the first declaration- and smoke-tested example only. It explicitly declares continuous physics and external I/O recording unsupported. It is not a browser adapter or a production runtime. A trusted conformance harness must independently exercise adapters and bind source, evaluator, environment and result digests before capability claims can influence policy.

NyaNinja Studio and the future external Reality Verification Engine must use the same Core contracts. Product-specific probes and domain semantics remain in adapters; user intent, Product Twin, assets and UX remain in the product layer. Customer data and Pattern Engine scopes remain isolated by tenant/project; cross-project learning is opt-in and provenance-filtered.

No general adapter registry, dynamic plugin loader, process isolation framework or commercial SDK is introduced by this slice.
