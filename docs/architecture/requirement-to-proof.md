# Requirement-to-proof coverage

## Purpose

Every owner requirement must remain traceable from the original request to committed Mission work and independently verifiable evidence. This is a projection over the existing Mission plan, task store and RunJournal/Evidence Ledger—not a new registry, queue, journal or agent.

## Contract

- The existing game-requirement-contract/v1 preserves exact owner-request excerpts and the digest of the original request.
- Mission plan tasks may declare requirementIds. The compiler validates their shape and includes them in the immutable plan digest.
- The IDs must refer to objectives in the committed owner requirement contract. Unknown mappings are rejected by the coverage projector.
- One requirement may map to multiple tasks; one task may support multiple requirements. The task DAG still controls ordering and capabilities.

## Proof rule

A requirement is verified only when every mapped task is completed, its independent task verifier returned passed, and the existing append-only journal contains passed evidence that binds all of:

- exact project and Mission;
- requirement ID and original request source digest;
- immutable compiled plan digest;
- mapped task ID and exact task result digest;
- produced artifact digest and evaluator digest.

The journal chain is verified before any evidence is counted. An evidence entry with a failed, unknown or not-run status never satisfies a requirement. A task completion receipt alone is not proof of the requirement.

## Projection statuses

- not_planned: no Mission task is mapped to the requirement.
- planned: tasks are mapped but none has started.
- in_progress: mapped work is underway or has not yet reached independent verification.
- partial: at least one mapped task is independently verified, but the whole requirement is not.
- blocked: a mapped task failed, became unknown/cancelled, or is otherwise blocked.
- verified: all mapped tasks passed independent verification and each has bound proof evidence.

The projection returns task IDs, verified task IDs, missing-evidence task IDs, proof receipt IDs/hashes and machine-readable reasons. Summary counts distinguish completed requirements from remaining work. It does not infer completion from chat prose or activity volume.

## Runtime boundary

projectRequirementCoverage is a deterministic, read-only projection. It owns no persistence. The caller supplies the current committed requirement contract, compiled Mission plan, durable task states and the existing RunJournal. The next integration step is to expose this projection from the existing Mission status/Studio read path so the UI can render the same truth without a second progress store.

## Current implementation boundary

The compiler and projector are implemented with unit coverage. This does not yet claim that every chat request automatically compiles a generic requirement contract, that every Mission task is already annotated with requirement IDs, that the Studio displays the projection, or that a live multi-step project mission has passed end-to-end.
