# Active Experiment Selection

Status: implemented as a deterministic, read-only Mission tool, now bound to a verified autonomous research plan.

## Purpose

Choose a proposed experiment by expected information gain rather than by deterministic challenge coverage alone. The selector consumes an explicit prior over competing hypotheses and a probability model for each experiment's possible outcomes.

For hypotheses (H), outcomes (O), prior P(H), and declared likelihoods P(o | H):

- P(o) = sum_H P(H) P(o | H)
- P(H | o) = P(o | H) P(H) / P(o)
- IG(E) = H(P(H)) - sum_o P(o) H(P(H | o))
- utility(E) = IG(E) / (1 + costUnits(E))

## Mission interface

Tool: `mission_active_experiment_select`

Required inputs:
- `plan`: complete plan returned by `mission_autonomous_research_plan`.
- `prior`: 2–8 unique hypothesis IDs and normalized probabilities. IDs must match the plan hypothesis set exactly.
- `experiments`: 1–12 probability models for candidates in `plan.experimentPlan.selected`. Each ID, cost and discriminated-hypothesis set must match the plan.
- `maxCostUnits`: explicit budget ceiling no greater than the plan budget.

The adapter verifies the plan's SHA-256 receipt, checks the candidate bindings, performs deterministic selection, replay-verifies the inner selection, and emits a plan-bound receipt through the existing Mission journal event path. The outer receipt binds the selection digest to the plan digest. A changed plan, candidate, cost, hypothesis set or budget is rejected.

The selector is deterministic, uses no model calls, network, filesystem, randomness or external effects. It does not execute the selected experiment.

## Trust boundaries

- Priors and likelihoods are assumptions supplied to the tool; the selector does not validate their empirical calibration or scientific plausibility.
- A high score is a prediction about expected discrimination under that model, not evidence that an experiment ran or a hypothesis is true.
- If there is no defensible outcome model, do not invent probabilities. Use the existing declared-gap coverage prioritization and state that quantitative information gain is unavailable.
- A plan-bound selection is still only a proposal. Owner approval, execution permits, typed adapter policy, execution receipts and independent verification remain separate requirements.
- Sensitivity analysis should be performed when reasonable prior or likelihood ranges could change the selected experiment.

## Remaining integration work

Add bounded sensitivity analysis over explicitly declared prior and likelihood alternatives, report when candidate ranking is unstable, and keep the result bound to the same plan digest. After selection, continue through the existing approval/permit chain, typed adapter execution, independent verification and Research Memory. Never let a selector receipt stand in for an execution or verification receipt.
