# Reality-Closed-Loop Intelligence

Status: **architecture proposal; not implemented as a unified capability**  
Repository: `Neuralwiz/nyaninja`  
Design inputs reviewed: Sovereign, Serpent Omega, NinjaBuild and the current NyaNinja main tree (2026-12-03).  
Purpose: preserve the cross-repository research and define a disciplined path to a reality-grounded, self-challenging engineering system.

> This document records a target architecture and implementation decisions. It is not evidence that the proposed modules, adapters, runtime integrations or production capabilities already exist.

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
