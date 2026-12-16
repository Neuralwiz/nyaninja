# Perception Lab: predictive perception, uncertainty and the boundary of experience

Status: **implemented as a deterministic, read-only Mission experiment adapter; CI verification pending**.

## Why this belongs in NyaNinja

The brain does not simply receive a complete picture of the world. Perception is an active inference problem: sensory evidence is incomplete and noisy, prior expectations influence interpretation, and the system continually updates its beliefs when prediction and observation disagree.

This gives NyaNinja a useful, bounded research domain. It can construct competing hypotheses about an ambiguous observation, design controlled experiments, predict outcomes, run deterministic simulations, and compare those predictions with held-out evidence.

The lab is deliberately about **computational models of perception**. It does not claim to simulate consciousness, reproduce qualia, explain subjective experience, or infer what another system feels. A successful perception model is not a solution to the hard problem of consciousness.

## Research question

Under what combinations of prior expectation, sensory reliability, ambiguity and feedback does a predictive system:

1. infer the correct hidden cause;
2. become confidently wrong;
3. revise its interpretation after contradictory evidence; or
4. remain appropriately uncertain?

The central test is not whether a model can tell a convincing story. It is whether its predictions survive controlled, pre-registered tests.

## Minimal computational model

Start with a transparent Bayesian observer, not a neural-network black box.

For a finite set of hypotheses (H_i) and observation (o):

[
P(H_i \mid o) = \frac{P(o \mid H_i)P(H_i)}{\sum_j P(o \mid H_j)P(H_j)}
]

- (P(H_i)): prior probability, fixed by the experiment condition.
- (P(o \mid H_i)): likelihood, determined by the published observation/noise model.
- (P(H_i \mid o)): posterior belief after observing the evidence.

A simple prediction-error measure can be recorded as the negative log likelihood of the observation under the prior predictive distribution:

[
\mathcal{E}(o) = -\log\left(\sum_i P(o \mid H_i)P(H_i)\right)
]

The first implementation uses small, enumerable hypothesis spaces and deterministic inputs. No stochastic sampling is needed for the baseline: if noise is introduced later, its seed and generator version must be pinned in the experiment receipt. The Mission adapter caps each invocation at 64 trials.

## Initial experiments

### P01 — The ambiguous signal

Generate a fixed set of ambiguous observations compatible with two or more hidden causes.

Compare:
- a neutral prior;
- a strongly biased prior;
- a calibrated prior matched to the actual base rate;
- a sensory-reliability shift while holding the prior constant.

Measure posterior accuracy, calibration, entropy and prediction error. The held-out set must be generated before model evaluation.

### P02 — When confidence becomes a trap

Create conditions where a strong prior conflicts with reliable sensory evidence.

Hypothesis: sufficiently strong priors can produce confident errors when the likelihood is weak, but reliable contradictory evidence should shift the posterior in a predictable way.

Measure:
- error rate;
- confidence on incorrect decisions;
- evidence strength required to reverse a decision;
- recovery after the conflicting evidence is removed.

A confident wrong answer is a measured failure, not a success or a sign of intelligence.

### P03 — The correction loop

Present observations sequentially. Compare an observer that updates its belief after every observation with one that keeps its initial interpretation fixed.

Measure update latency in observations, cumulative prediction error, calibration and recovery. The update rule and stopping condition must be declared before the run.

### P04 — Context changes interpretation

Hold the sensory observation constant while changing only the prior context. Then reverse the experiment: hold the prior constant and change only the sensory evidence.

This factorial design tests whether the implementation responds to the intended variable rather than accidentally coupling inputs.

## Competing hypotheses

Every Mission should preserve alternatives instead of prematurely selecting one explanation:

- **H1 — Prior dominance:** interpretation is mainly driven by prior strength under ambiguity.
- **H2 — Reliability weighting:** sensory likelihood dominates when evidence is sufficiently reliable.
- **H3 — Update asymmetry:** contradictory evidence is incorporated more slowly than confirming evidence.
- **H4 — Calibration failure:** apparent confidence reflects a poor mapping from posterior probability to reported confidence, rather than a failure to update beliefs.

The experiment plan must state what result would falsify each hypothesis. If two hypotheses make indistinguishable predictions under a proposed test, the planner should mark the test as non-discriminating and propose a better one.

## Metrics and independent verification

Minimum metrics:
- top-hypothesis accuracy;
- negative log score;
- Brier score for probabilistic predictions;
- expected calibration error, with binning policy pinned;
- posterior entropy;
- prediction error;
- confidence-conditioned error rate;
- update/recovery steps.

The verifier must recompute every metric from the frozen input set and raw model outputs. It must not trust a model-authored summary or a claimed score.

Required controls:
- a uniform-prior baseline;
- a likelihood-only baseline;
- a deliberately overconfident baseline;
- a shuffled-label negative control;
- a duplicated-observation control;
- an adversarial case where the most common prior is wrong.

A test suite must fail if the evaluator, held-out labels or scoring configuration can be changed by the candidate under evaluation.

## Mission and evidence contract

This work should eventually be registered as a bounded experiment adapter in the **existing** ToolRegistry and Mission lifecycle. It must not introduce a parallel research engine, scheduler, journal, budget or permission model.

A future executable proposal should pin:
- adapter ID and version;
- input schema and schema digest;
- model/algorithm identity and configuration digest;
- prior, likelihood and noise-model definitions;
- immutable dataset and split digests;
- random seed and generator version, if applicable;
- metric and verifier identities/digests;
- deterministic cost estimate and declared resource ceiling.

The existing Mission policy must authorize execution. The existing journal must record proposal, admission, execution and verification. The independent verifier must recompute the result receipt. Unknown, incomplete, non-discriminating and not-run outcomes remain explicit; they never become green.

No paid model or image-generation call is required for the initial deterministic experiments.

## What this lab can and cannot establish

It can establish whether a particular computational observer uses priors and evidence in a measured, calibrated and reproducible way. It can expose confirmation bias, overconfidence, poor updating and brittle inference in NyaNinja's own planning components.

It cannot establish that a model has subjective experience, that its internal states feel like human perception, or that Bayesian inference alone explains biological perception. Biological perception involves multiple interacting systems, embodied action, development and many forms of learning that this minimal model omits.

The distinction is important: **we can test a model of how beliefs change without pretending that we have measured what it is like to be that model.**

## Staged implementation

1. **Specification (this document):** freeze research questions, hypotheses, metrics and trust boundaries.
2. **Pure deterministic core:** implement a small Bayesian observer with strict input validation and no network, filesystem or model calls.
3. **Independent verifier:** recompute posterior distributions and all metrics from raw inputs; add negative controls and tamper tests.
4. **Typed adapter (implemented):** `mission_perception_experiment` is registered in the existing ToolRegistry, admitted only through the existing Mission research-read policy, and emits its digest-bound observation into the existing Mission journal. It is read-only and requires no paid model, external network or physical action.
5. **Research cycle (next):** let the Mission propose competing hypotheses and discriminating synthetic experiments, execute only admitted experiments, independently verify receipts, and update research memory from verified outcomes.
6. **Cross-check:** compare the toy model's predictions with published perceptual-psychology findings before making any claim about biological generalization.

Do not skip from a successful toy simulation to claims about brains or consciousness. Each broader claim requires its own data, protocol and independent review.
