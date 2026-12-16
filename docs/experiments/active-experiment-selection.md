# Active Experiment Selection

Status: implemented as a deterministic, read-only Mission tool.

## Purpose

Choose a proposed experiment by expected information gain rather than by deterministic challenge coverage alone. The selector consumes an explicit prior over competing hypotheses and a probability model for each experiment's possible outcomes.

For hypotheses (H), outcomes (O), prior (P(H)), and declared likelihoods (P(o mid H)):

[
P(o) = sum_H P(H)P(o mid H)
]

[
P(H mid o) = rac{P(o mid H)P(H)}{P(o)}
]

[
IG(E) = H(P(H)) - sum_o P(o)H(P(H mid o))
]

The implementation reports information gain in bits and ranks eligible candidates by:

[
utility(E) = rac{IG(E)}{1 + costUnits(E)}
]

## Mission interface

Tool: `mission_active_experiment_select`

Inputs:
- `prior`: 2–8 unique hypothesis IDs and normalized probabilities.
- `experiments`: 1–12 candidates, each with a bounded integer cost and 2–8 mutually exclusive outcomes.
- Each outcome declares `P(outcome | hypothesis)`; for every hypothesis, likelihoods across all outcomes must sum to one.
- `maxCostUnits`: explicit budget ceiling.

The selector is deterministic, uses no model calls, network, filesystem, randomness or external effects, and emits a digest-bound receipt through the existing Mission journal event path. Its verifier replays the calculation from the exact declared model.

## Trust boundaries

- Priors and likelihoods are assumptions supplied to the tool; the selector does not validate their empirical calibration or scientific plausibility.
- A high score is a prediction about expected discrimination under that model, not evidence that an experiment ran or a hypothesis is true.
- If there is no defensible outcome model, do not invent probabilities. Use the existing declared-gap coverage prioritization and state that quantitative information gain is unavailable.
- The tool only selects a proposal. Owner approval, execution permits, typed adapter policy, execution receipts and independent verification remain separate requirements.
- Sensitivity analysis should be performed when reasonable prior or likelihood ranges could change the selected experiment.

## Next integration step

Connect the selected experiment ID to the existing research-plan digest and a typed adapter proposal. Execution must remain gated by the existing Mission approval and permit chain. After execution, independently verify observations and feed the receipt into Research Memory before planning the next cycle.
