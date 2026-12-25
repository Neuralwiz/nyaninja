# Adaptive capability architecture v1

Status: implemented on the candidate branch; live Cloudflare Mission, production deploy and paid-model run `not_run`  
Inspected production: `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1`  
Parent candidate: `2ae98f86559f4df4b3ff592d22eb181ec6aea573`  
Date: 2026-12-24 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission DAG, one scheduler, one journal, the existing laboratory and the separate repair computer. This slice repairs skill-use attribution, acquires one bounded analysis capability during a real repository Mission, and connects evolution, observation selection and Mission compilation to those existing paths.

## Runtime inspection

| Path | Actual role | Authority |
|---|---|---|
| `src/core/capability-graph.mjs` + `runtime.getCapabilityGraph()` | Descriptive catalog and prerequisite analysis | `descriptive_only` |
| `src/reality/cognitive-skill-engine.mjs` | Skill retrieval and acquired-capability records | reference only |
| `src/reality/cognitive-flywheel.mjs` | Attribution after Operator investigation | observation only |
| `src/core/mission-evolution-cycle.mjs` | Candidate evaluation | review only; no production promotion |
| `src/reality/active-experiment-selection.mjs` | Scores supplied probabilistic models | does not execute |
| `src/core/causal-hypothesis.mjs` | Receipt-derived hypothesis set | not a store |
| `src/reality/prediction-calibration.mjs` | Resolves recorded forecasts against observations | not model confidence |
| `src/core/action-memory.mjs` | Verified install/build/typecheck/test reuse | project-isolated |
| `src/core/environment-genome.mjs` | Compatibility identity | reuse gate |
| `src/core/laboratory-mission.mjs` | Local laboratory acceptance Mission | harness |
| `src/core/mission-dependency-impact.mjs` | Import-graph invalidation | analysis |
| `src/core/mission-task-graph.mjs` `compileMissionPlan` | Mission DAG compiler | trusted profiles |
| `src/core/mission-task-scheduler.mjs` | Existing Mission scheduler | execution |
| `src/core/agent-loop.mjs` / runtime `runAgent` | One Operator loop | tool authority |
| `src/runner/nyaninja-execution-agent.mjs` | Linux laboratory and candidate worlds | Mission fence |
| `src/runner/repair-sandbox-agent.mjs` | Independent frozen-test evaluation | separate computer |
| `src/runner/chat-runtime.mjs` | Registers Operator tools | request-scoped registry |
| `src/core/product-genome.mjs` | Revision-aware product snapshot | read-only projection |

Descriptive contracts are not executable integration. The capability graph still does not execute tools.

## Attribution repair

`attributeCognitiveSkillUse` now separates:

- successful skill application
- measured improvement
- causal evidence

Missing baseline evidence cannot set `verifiedEffect`. Older journals that only stored `verifiedEffect` remain readable; the field now means measured improvement.

## Implemented / connected / tested / live

| Capability | Implemented | Connected | Tested | Live verified |
|---|---|---|---|---|
| Attribution repair | yes | flywheel close | unit | `not_run` |
| `capability_acquire` | yes | Worker ToolRegistry | unit + Operator harness | `not_run` |
| `capability_connection_audit` | yes | acquired after independent verification | real repository source | `not_run` |
| Laboratory evolution | yes | intelligence cycle + Mission scheduler | isolated worlds | `not_run` |
| Laboratory observation selection | yes | intelligence cycle bind | cheap-first + replan | `not_run` |
| Mission capability compile | yes | `mission_commit_plan` annotation and ordinary-chat capability view | DAG digest unchanged; missing evidence stays `not_run` | `not_run` |

## Repository Mission

The Operator Mission audits claimed runtime capability-graph connections against the actual source files cited by the catalog. The useful result is the count of connections whose evidence strings are present in source versus those that remain descriptive only.

Local measurement on this candidate: 14 claimed connections, 0 source-present, 14 descriptive-only. The catalog evidence strings are not present in the cited source files.

Reuse: a second compatible acquisition returns `reused` and the same audit digest.

Injected failures: stale revision, corrupted artifact, incompatible environment, denied permissions, exhausted budget, failed independent verification.

## Readiness

Local measurements are recorded by `test/adaptive-capability.test.mjs` and `scripts/run-adaptive-capability-mission.mjs`. Production Mission, Cloudflare restore, paid-model cost and deploy remain `not_run`. Do not merge or deploy without explicit authorization.
