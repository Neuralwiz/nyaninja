# Unified Mission admission and repository observation

Status: implemented candidate on the existing Operator path  
Inspected baseline: integration head `a88c46285c70e6318c76889c692b4cfbf2385d8b`  
Date: 2026-12-25

NyaNinja remains one intelligence with one Operator, one Mission lifecycle, one scheduler, one permission authority and one evidence system. GitHub stewardship is an observation source, not a second agent.

## Current boundary

`POST /api/github/webhook` verifies `X-Hub-Signature-256` against the original request body, validates installation and repository identity against `GITHUB_STEWARDSHIP_BINDINGS_JSON`, and durably admits a bounded observation on the existing project `RepairCoordinator`. The handler does not invoke a model, mutate a repository, grant permissions, or create a Mission.

Acknowledgement happens only after durable acceptance. Duplicate `X-GitHub-Delivery` values reuse the stored observation. Cloudflare Queues are not required: the Durable Object store plus the existing coordinator alarm provide durable admission and later projection.

Default stewardship stage is `observation`. Mission admission, mutation, merge, branch deletion and production deployment stay disabled unless a later owner policy raises the stage. Self-generated events from `nyaninja/` writeback branches or the NyaNinja bot identity are stored as observations and rejected before admission. Check and workflow observations keep the head branch, sender matching is case-insensitive, and a finding is treated as self-generated when any correlated observation for that revision or pull request is self-generated. Admission identity is the finding (`kind`, repository, revision, pull request or branch), so a later `check_run` or `workflow_run` for the same finding does not admit a second Mission. When engineering admission is enabled, the existing coordinator alarm accepts an ordinary Mission, registers verification requirements, commits a read-only `repository.observe` plan through `commitCommanderMissionPlan`, and executes that plan through the Commander bridge without simulating chat. Observation execution reports the actual run result and does not claim independent verification passed. Mutation, merge and deployment stay unauthorized.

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
| Observation-derived Mission admission | Implemented, default disabled |
| Committed observation Mission execution | Implemented locally; live GitHub event `not_run` |
| Continuation without chat replay | Implemented locally; live Worker resume `not_run` |
| Autonomous repair / merge / deploy | Disabled |
| Issues #59 and #134 live acceptance | Still open; live proof `not_run` |

The projection is disposable and reconstructable. GitHub and Git remain authoritative for repository facts.
