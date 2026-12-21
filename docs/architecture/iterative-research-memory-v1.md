# Iterative Research Memory v1

## Purpose

Research Memory closes the loop between a proposed experiment, its independent verification receipt and the next research iteration. It is a bounded, replayable snapshot in the existing Mission journal, not a second agent runtime or an opaque model memory.

## Inputs and trust boundary

- A research question and up to 12 prior cycle records.
- Each cycle binds a plan SHA-256 to complete independent verification receipts. The verifier recomputes each receipt digest and the memory compiler checks that the receipt refers to that exact plan.
- Explicit knowledge gaps and candidate follow-up experiments.
- A declared experiment count and cost-unit ceiling.

A digest proves integrity of the supplied receipt content, not the authenticity of the underlying paper, dataset, sensor or evaluator. Source provenance remains an external verification responsibility.

## Outcome semantics

- `criteria_satisfied`: the supplied source-linked observations satisfy the experiment's predeclared numeric criteria only.
- `falsified`: at least one predeclared criterion was contradicted. This is retained as useful counterevidence, not discarded as a failed run.
- `inconclusive`: one or more criteria could not be evaluated. Missing observations and unit mismatches become explicit knowledge gaps.

The compiler never promotes any of these outcomes into a claim of scientific truth.

## Next experiment selection

Candidate experiments must target explicit unresolved gap IDs. They are ranked by declared gap priority and coverage, then cost and stable ID. Over-budget candidates are blocked. A previously executed experiment ID is not selected again unless the new candidate supplies an explicit replication rationale. External-data and physical experiments remain approval-required. The score is a deterministic gap-coverage heuristic, not estimated information gain.

If no affordable candidate covers a gap, the memory returns a design brief naming the unresolved gap IDs and evidence types needed. The model/agent must propose a new candidate experiment rather than pretending the question has been answered.

## Mission integration

The `mission_research_memory_update` tool emits `mission.research_memory_updated` in the same append-only Mission journal. It does not execute experiments, call a paid model or authorize external actions. It complements the existing plan, lifecycle and independent-verification tools.

## Limitations

When `cycles` are omitted, `mission_research_memory_update` hydrates independently verified receipts from the current RunJournal. Compact plan and verification capsules are stored through `toReceiptOutput` so they survive journal `boundedPayload` limits. Truncated legacy plan receipts stay unrecoverable and are recorded as dropped; verification receipts that still digest-verify remain usable. Caller-supplied cycles remain accepted and are still digest-checked. Verified criteria can close explicitly metric-linked gaps; inconclusive and falsified results create new gaps. The memory suppresses accidental duplicate experiment IDs but allows deliberate replication with a rationale. The memory is deterministic and auditable, not adaptive statistical learning.
