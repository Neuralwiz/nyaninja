# Requirement-to-proof coverage

## Purpose

Every owner requirement must remain traceable from the original request to committed Mission work and independently verifiable evidence. This is a projection over the existing Mission plan, task store and RunJournal/Evidence Ledger—not a new registry, queue, journal or agent.

## Contract

- The existing game-requirement-contract/v1 preserves exact owner-request excerpts and the digest of the original request.
- Mission plan tasks may declare requirementIds. The compiler validates their shape and includes them in the immutable plan digest.
- The IDs must refer to objectives in the committed owner requirement contract. A plan commit is rejected if it references an unknown objective or leaves any registered objective unmapped; this applies to both the chat Commander bridge and the authoritative Mission reducer.
- Ordinary non-game chat `mission_commit_plan` registers an owner-grounded contract from the owner request when none exists, and fills omitted `requirementIds` from the registered contract. Artifactless Laboratory setup tasks such as `laboratory.checkout` stay unmapped when another task can bind `sha256` or `artifactDigest`. Explicit incomplete or unknown `requirementIds` still fail closed.
- Requirement contracts persist through `mission.requirement_contract_registered`, including after the chat activity log reaches its 256-item display cap. A committed plan whose tasks all omit `requirementIds`, or whose mapped IDs are only the auto-derived `owner-request` fallback after that fallback contract was replaced, may receive one append-only mapping repair; `evaluateMissionExecutionGate` remains fail-closed for unreadable state or a genuine mismatch.
- One requirement may map to multiple tasks; one task may support multiple requirements. The task DAG still controls ordering and capabilities.

## Proof rule

A requirement is verified only when every mapped task is completed, its independent task verifier returned passed, and the existing append-only journal contains passed evidence that binds all of:

- exact project and Mission;
- requirement ID and original request source digest;
- immutable compiled plan digest;
- mapped task ID and exact task result digest;
- produced artifact digest and evaluator digest. Workspace task results bind the file `sha256` when no separate `artifactDigest` is present.

The journal chain is verified before any evidence is counted. An evidence entry with a failed, unknown or not-run status never satisfies a requirement. A task completion receipt alone is not proof of the requirement. A later workspace edit that changes a verified file digest invalidates the previous pass on restore and progress.

Whole-delivery verification is a separate composition. Distinct intermediate task result digests are not required to equal one another. After every required task is independently verified, the Commander records a `nyaninja/composite-delivery-manifest/v1` that binds the requirement digest, committed plan, required task set, each task result, dependency edges, final artifact identity and the independent composite evaluator. A consistent manifest over verified subtasks is not proof of a working final product. Outcome verification may pass only when these stages are journal-bound: executed subtasks, verified subtasks, verified integration onto one physical final artifact identity, a runnable final artifact, independent verification of that exact artifact and revision, and Studio delivery of exactly that artifact. A matching workspace snapshot digest is not runnable proof, independent verification, or delivery. Commander must not synthesize those receipts from a snapshot reread. Runnable proof comes from actual runtime or build evidence, independent verification from a real verifier bound to the artifact digest and revision, and delivery from the actual Studio delivery event. A saved patch is not Studio delivery, even after independent verification. Ordinary committed execute paths journal the real task artifact, verifier verdict and Studio presentation before the Commander records the composite delivery receipt. Missing or conflicting revision identity stays `not_run` or `needs_reverification`. The composite manifest digest is not the delivered-result identity. An aggregated hash of sub-results is never treated as the physical final product. A saved but unverified patch is not the delivered result. Task verification alone remains insufficient.

While a committed plan is still active, ordinary chat cannot persist project files through direct workspace write tools, including `workspace_edit_file`, or through `terminal_exec` `/workspace` sync-back. Those writes return `COMMITTED_MISSION_REQUIRES_DAG_EXECUTION` or refuse the sync-back. Read-only `terminal_exec` inspection, including `cwd` `/opt/nyaninja-source` after a verified product-source checkout, and committed `mission_laboratory_*` execution stay available. `update_plan` remains display-only and does not allocate `taskId` or `claimId`.

## Operational artifact trace versus requirement proof

The chat-run Mission activity stream also records a compact, hash-bound build provenance item when a completed build can be bound to an exact workspace revision, compiled plan digest and content-addressed artifact digest. It carries the build-integrity, preview, Browser Run and asset-audit outcomes into the same Mission run history. This is operational traceability: it helps explain which artifact a chat build inspected, but it is not itself requirement proof and does not change a requirement's coverage status.

If any required provenance binding is absent, or the bounded activity batch cannot retain every build record, the Mission journal records an explicit inconclusive activity with a reason and count. Missing provenance is never silently upgraded to a successful artifact record. A persistence failure remains a Mission audit-persistence failure.

Requirement proof continues to use the RunJournal/Evidence Ledger rule above: every mapped task must be completed and independently verified, and its passed evidence must bind the owner source digest, exact plan, task result, artifact and evaluator. A build activity, Browser Run screenshot, task completion event or chat response cannot substitute for that journal-verified proof path. Evidence authenticity remains separately reported as unsigned, unverified or cryptographically verified according to the configured key.

## Projection statuses

- not_planned: no Mission task is mapped to the requirement.
- planned: tasks are mapped but none has started.
- in_progress: mapped work is underway or has not yet reached independent verification.
- partial: at least one mapped task is independently verified, but the whole requirement is not.
- blocked: a mapped task failed, became unknown/cancelled, or is otherwise blocked.
- verified: all mapped tasks passed independent verification and each has bound proof evidence.

The projection returns task IDs, verified task IDs, missing-evidence task IDs, proof receipt IDs/hashes and machine-readable reasons. Summary counts distinguish completed requirements from remaining work. It does not infer completion from chat prose or activity volume.

## Runtime boundary

projectRequirementCoverage is a deterministic, read-only proof projection. It owns no persistence. The existing Mission reducer retains validated game and project-agnostic requirement contracts from the ordinary Operator activity stream. It validates source and contract digests, bounds every objective, and rejects Mission plan commits that map tasks to unknown or unregistered requirement IDs.

The authenticated GET /v1/projects/:projectId/missions/:missionId/tasks response exposes the committed contract, each task's requirementIds, and a per-requirement execution projection. The execution projection deliberately reports awaiting_evidence and proofStatus=not_evaluated when all mapped tasks have passed their task verifier; it does not mislabel task completion as requirement proof. Unmapped requirements, partial work and blocked tasks include explicit reasons.

The independent proof projector still consumes the existing RunJournal/Evidence Ledger. It does not own storage. This keeps Mission state and event history authoritative while making proof evaluation an explicit, separate read operation.

## Operator decision input

The read-only `mission_requirement_status` capability exposes the same persisted requirement contract, immutable Mission plan, durable task states and RunJournal evidence projection to the Operator at the start of substantial follow-up work and on resume. It returns each objective's mapped tasks, independent verification state, proof receipts and explicit blockers, together with a bounded recommendation for the next action.

The projection also includes the canonical Mission dependency-readiness result and a bounded `nextTaskIds` dispatch suggestion. It uses `deriveTaskReadiness` and `selectReadyTasks`, respects the plan's parallelism limit, excludes already-running tasks, and returns no dispatch candidates while a Mission is paused, waiting, verifying or terminal. The Operator must still pass every task through the existing lease, capability and verifier gates.

The recommendation distinguishes work that should be executed through the existing committed Mission, owner approval/input pauses, blocked tasks that need inspection, interrupted verification that needs reconciliation, terminal Missions with a proof gap, and Missions whose requirements are already verified. A terminal Mission with missing proof is not blindly dispatched again. The capability reads the existing stores; it does not create another plan, task queue, journal or progress registry. The `mission_execute_committed` dispatch boundary independently re-reads this projection immediately before execution. Only an evaluated Mission whose recommendation is `execute_committed_mission` may proceed. Missing/unavailable requirement state, unregistered requirements, unmapped plans, blocked work, reconciliation states, proof gaps and already-verified requirements fail closed. The only lifecycle exception is `waiting_for_approval`, which is passed to Commander solely so its existing durable action-bound permit recovery can validate the exact owner approval. This closes the gap between a model-facing recommendation and the actual tool invocation.

An accepted or planned Mission with no started agent run reports journal integrity as `not_started`, not `verified`. A missing journal is not a successful integrity check and cannot be presented as proof.

This projection is a decision input, not a substitute for policy. The committed plan, authorization gates, task leases, independent verifier and journal proof checks remain authoritative. If the projection cannot read complete event history or verify the journal chain, the Operator receives an explicit unavailable/error outcome and must not infer that requirements are complete.

## Current implementation boundary

The project_register_requirements capability registers owner-grounded requirements for games, websites, web apps, APIs, libraries and other code projects. Registration is durable even when the chat activity stream is already at its display cap. The game workflow remains compatible through its existing game_register_requirements adapter. Both contract forms are retained by the same Mission reducer; the plan compiler and task-status API expose their task mappings. The Commander now persists exact-artifact evidence after independent verification, and the task-status API evaluates that evidence across the mission's run journals. For a substantial engineering repair, the ordinary chat finish guard re-reads `mission_requirement_status` and refuses to treat the turn as verified until every requirement is independently proven. Delivery status remains `completed_unverified` when execution finished without that proof. The remaining proof gap is a live multi-step non-game project run from a real owner chat request through registration, complete mapping, execution, repair and verified API projection. Studio now renders the owner-visible requirement proof receipt from the authenticated Mission progress projection; this UI is a read-only summary and never upgrades unverified work.
