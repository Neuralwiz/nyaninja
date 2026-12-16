# Adaptive experiment proposal loop

## Current boundary

The chat Operator can propose a bounded experiment through `mission_propose_adaptive_experiment` when the current Mission has a verified executor/verifier catalog. The tool is proposal-only. It does not execute steps, create permits, mutate the project workspace, or claim a result.

The proposal is bound to:
- the active project, Mission, run, attempt and generation fence;
- the authoritative committed plan digest;
- a Product Genome digest built from the current owner-grounded requirement contract, project/product source profiles and verified RunJournal;
- capability IDs from the current Mission execution catalog, where each entry resolves to an available, version-matched executor and a distinct read-only verifier.

Each proposed step is checked against the exact registered executor tool input schema. The model cannot add a tool, change a binding, supply a verifier, or invent an execution permission. Secret-bearing and executable payload keys are rejected. Step count, duration and evidence-byte budgets are bounded.

## Evidence and idempotency

The Product Genome is a read-only projection, not a second store. It verifies the existing journal chain and keeps source inspection, owner requirements, runtime observations and independent conclusions separate. Missing evidence remains missing; `unknown`, `not_run`, `timed_out` and `cancelled` never count as a pass.

The Product Genome includes typed evidence and registered runtime/build receipts, but excludes model/chat/planning chatter, its own `product.genome_snapshot` reference, `adaptive_experiment.proposed` events and the `mission_propose_adaptive_experiment` tool receipt from its digest input. This avoids self-reference and prevents a proposal from being misclassified as a runtime observation.

A proposal receipt stores the complete normalized contract (bounded to 64 KiB) as well as its digest, plan and Product Genome digests, exact Mission fence, bounded budget, used capability IDs and exact executor/verifier binding versions. A digest-linked `mission.experiment_proposed` event is also appended to the existing Durable Object Mission event stream, with the RunJournal receipt hash as its cause. The immutable proposal can therefore be retrieved for later execution without asking the model to reconstruct it. The proposal key includes the Product Genome digest and binding manifest, so an identical proposal under an unchanged source/binding state replays idempotently; changed source or bindings produce a distinct proposal.

## Deliberate non-goal

A recorded proposal returns `executionStatus: not_run`. The next stage is a dedicated executor adapter that:
1. rechecks the Mission fence and Product Genome immediately before each side effect;
2. validates every typed action with the registered adapter schema and ordinary policy;
3. obtains owner approval and an action-bound permit where required;
4. enforces actual time/evidence budgets during execution;
5. records observations from the trusted adapter, not model summaries;
6. passes evidence references to a distinct independent verifier.

Only that verifier may produce a passing outcome. Proposal, execution, observation, reproduction and independent validation remain separate lifecycle states.
