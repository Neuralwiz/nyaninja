# Unified Mission admission and repository observation

Status: implemented candidate on the existing Operator path  
Inspected baseline: integration head `a88c46285c70e6318c76889c692b4cfbf2385d8b`  
Date: 2026-12-25

NyaNinja remains one intelligence with one Operator, one Mission lifecycle, one scheduler, one permission authority and one evidence system. GitHub stewardship is an observation source, not a second agent.

## Current boundary

`POST /api/github/webhook` verifies `X-Hub-Signature-256` against the original request body, validates installation and repository identity against `GITHUB_STEWARDSHIP_BINDINGS_JSON`, and durably admits a bounded observation on the existing project `RepairCoordinator`. The handler does not invoke a model, mutate a repository, grant permissions, or create a Mission.

Acknowledgement happens only after durable acceptance. Duplicate `X-GitHub-Delivery` values reuse the stored observation. Cloudflare Queues are not required: the Durable Object store plus the existing coordinator alarm provide durable admission and later projection.

Default stewardship stage is `observation`. Mission admission, mutation, merge, branch deletion and production deployment stay disabled unless a later owner policy raises the stage. Causal identity extracts branch and revision from push, pull request, check run, check suite and workflow run payloads, and normalizes actor names case-insensitively. Verified self-generation requires a trusted actor identity or a committed writeback receipt. Branch prefixes and commit trailers are untrusted hints: without a receipt they leave provenance unknown and cannot admit a Mission. Actor IDs and application IDs stay in separate namespaces. Installation `app_id` is not treated as the event actor. Derived CI events inherit provenance from the originating revision. Unresolved or contradictory provenance stays unknown and cannot admit a Mission. Self-generated events remain observable and are rejected before admission. Delivery identity stays separate from finding identity: repeated check and workflow observations of the same finding converge on one Durable Object admission claim. Repository projection stores every check identity for a revision, so one successful check cannot hide another failed check. Same-identity check updates follow source timestamps and run attempts; a delayed older delivery cannot overwrite a newer completed conclusion. Branch create and delete events use the same fail-closed order rules as pushes. A first SHA-less GitHub `delete` webhook marks the current branch deleted. After a branch has already been deleted once, a later SHA-less delete is order-ambiguous and cannot erase a recreated branch until GitHub state is available. A proven stale delete cannot erase a recreated branch. Rebuild replay or late redelivery of an earlier create-push or `create` event cannot revive a deleted branch unless that recreation is causally after the deletion. Recreating a deleted branch at a previously observed commit stays deleted until GitHub state confirms the branch is live. Projection digests cover semantic repository and deployment state only; webhook `receivedAt` and delivery IDs stay telemetry. Ambiguous order fails closed until GitHub state is available. A branch 404 during reconciliation is treated as deletion only after repository access is verified. A persisted admission claim is recoverable evidence, not continuing execution authority: recovery, plan commitment, task claims and continuation revalidate current stewardship stage, repository scope and budget. When engineering admission is enabled, the existing coordinator alarm accepts an ordinary Mission, registers verification requirements, commits a read-only `repository.observe` plan through `commitCommanderMissionPlan`, and executes that plan through the Commander bridge without simulating chat. Continuation uses the committed Mission identity, plan digest and run fence. Completed or passed is recorded only with execution and verification evidence. Mutation, merge and deployment stay unauthorized.

## Reused modules

- Mission admission and recovery: `recordChatMission`, `resolveChatMissionRecovery`, `RepairCoordinator.appendMissionEvent`
- Durable continuation: `decideMissionContinuation`, grant-bound host wake that executes the committed plan without replaying chat
- Steward permission gate: `src/policy/steward-capability.mjs`
- Observation invalidation: Cognitive Delta, observation batch, investigation working set
- GitHub reads/writeback: existing repository provider and owner-permit writeback
- Write protection: `src/policy/write-scope.mjs` plus `src/policy/stewardship-policy.mjs`

## Maturity

| Surface | State |
|---|---|
| Read-only webhook admission | Implemented; live GitHub App delivery `not_run` |
| Repository projection and deterministic findings | Implemented locally |
| Observation-derived Mission admission | Implemented, default disabled; finding identity is semantic |
| Causal provenance and self-event correlation | Implemented locally |
| Committed observation Mission execution | Implemented locally; live GitHub event `not_run` |
| Continuation without chat replay | Implemented locally; live Worker resume `not_run` |
| Autonomous repair / merge / deploy | Disabled |
| Issues #59 and #134 live acceptance | Still open; live proof `not_run` |

The projection is disposable and reconstructable. GitHub and Git remain authoritative for repository facts.
