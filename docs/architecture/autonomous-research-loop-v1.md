# Autonomous Research Loop v1

The Mission research loop compiles agent-proposed research artifacts into one bounded, journaled protocol.

## Roles and contracts

- **Hypothesis agents** submit competing claims with rationale, predictions, explicit falsifiers and references to existing evidence.
- **Adversarial agents** submit counterexamples and a test that could expose each hypothesis's failure. Challenges are proposals, not discovered facts.
- **Experiment designer** submits candidate experiments with the hypotheses they discriminate, method, required evidence, falsification condition, cost units and execution class.
- **Independent verifier** is a required downstream stage: experiment outputs must be independently checked before any conclusion is promoted. This v1 compiler does not execute or verify experiment results.
- **Research memory** is the append-only Mission journal: proposals, lifecycle transitions, experiment receipts and failed/blocked outcomes remain attributable to the same plan digest.

## Protocol

1. Compile a plan from at least two hypotheses and one bounded experiment proposal.
2. Validate every evidence reference and every hypothesis/experiment identifier.
3. Rank experiments deterministically by budget admissibility, adversarial challenge coverage, declared cost and stable identifier. This is prioritization, not estimated information gain.
4. Keep evidence gaps, weak evidence and uncovered hypotheses explicit.
5. Record state transitions: `proposed → approved → running → completed`, with `rejected` and `blocked` terminal alternatives. Approval requires an approval-receipt digest, starting requires an execution-permit digest, and completion requires an independent-verification receipt digest. Skipping gates or reopening terminal states is rejected.
6. Require human approval before external data collection, physical actions, paid calls or model-scope changes.

## Safety and scientific limits

- This module compiles declared proposals; it does not call an LLM, discover facts, run experiments, infer probabilities or establish scientific truth.
- Agent-authored content is unverified input and cannot promote evidence status.
- Offline proposals are still only proposals until an execution receipt and independent verification exist.
- The lifecycle tool records a state transition in the Mission journal; it does not itself execute the experiment or authorize external effects.
- A completed state must only be recorded after a separate execution and independent-verification workflow supplies its receipts.
- This is not a safety case, engineering approval, life-support design or flight-operations system.

## Receipts

`mission.autonomous_research_proposed` stores the plan receipt and SHA-256 digest. `mission.research_lifecycle_transitioned` records the plan digest, transition and reason. Existing Mission journal integrity and retention remain authoritative.