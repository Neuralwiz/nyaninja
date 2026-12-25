# Mission integrity invariants

Status: implemented as deterministic checks; live Mission enforcement `not_run`  
Date: 2026-12-25 (Europe/Stockholm)  
Inspected baseline: `main` `9a847af7b2243bb71e72d51c21915ccba9e69953`

NyaNinja keeps one Operator, one Mission identity, one RunJournal and one evidence lineage. These invariants are executable checks over those existing surfaces. They do not create a second scheduler, journal, policy engine or memory store.

Module: `src/core/mission-integrity-invariants.mjs`  
Laboratory: `src/core/reliability-laboratory.mjs`

## Status rule

Each invariant returns `passed`, `failed`, `unknown`, `not_run` or `needs_human`. Missing, stale, contradictory or unbound evidence is never `passed`. The evaluator cannot grant permission, promote a candidate or claim Mission success.

## The nine invariants

| Id | Holds when |
|---|---|
| `mission_identity` | `projectId`, `missionId`, `runId`, `attemptId`, generation and `planDigest` agree across Mission, compiled plan, journal and lease |
| `evidence_integrity` | The journal hash chain verifies, evidence entries are valid, and passed evidence binds artifact and evaluator digests |
| `execution_integrity` | Bound execution identity matches the required Mission/task/run, and a disappeared container does not proceed without durable project data |
| `permission_integrity` | Write-scope, Mission execution gate and run fence stay below the model |
| `budget_integrity` | Cost, work and continuation budgets refuse exhausted admission |
| `completion_integrity` | A Mission is complete only when `projectRequirementCoverage` marks every requirement `verified` with bound proof |
| `recovery_integrity` | Resume keeps the same Mission, rejects stale generation, and does not duplicate side effects or continuation claims |
| `evaluation_freeze` | A candidate cannot weaken tests, skip them, or rewrite protected evaluation paths |
| `one_truth` | Exactly one Operator, journal, scheduler and Mission store; Studio and API projections share Mission identity |

## Reliability Laboratory

The minimal suite injects journal corruption, simulated Worker restart via journal hydrate, duplicate continuation alarm, budget exhaustion, verifier rejection, source-digest change, container disappearance without durable data, stale generation, evaluation-rule rewrite and protected-path writes.

`npm test` runs the suite. `node scripts/run-reliability-laboratory.mjs` prints the same report.

Live Cloudflare container loss, production Worker restart and paid model Missions remain `not_run` until separately authorized and observed.

## Boundary

These checks compose `RunJournal.verify`, `verifyEvidenceJournal`, `projectRequirementCoverage`, `evaluateMissionExecutionGate`, `authorizeWrite`, budget stores, `assertExpectedMissionFence`, `inspectBoundExecutionIdentity` and `critiqueEngineeringCandidate`. They do not replace those owners.
