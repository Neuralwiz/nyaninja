# Deep system integration — 2026-12-24

Status: P0 correctness and selected P1 connections on the laboratory stack; live Cloudflare restore, production Mission and deploy `not_run`  
Inspected revisions:

- `main` `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1`
- `development` `5be8e353ad9339430c6768ab7c254f1357a91d69` (behind `main` by promotions #605 and #609)
- PR #610 candidate `a84a26e143ca52b84e83d26e0a64c0a6ff583a37`
- PR #611 continuity candidate `633f03963ba9c0155296a93029cee52990ce1109`
- Live `/health` tag at inspection: `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1`

This note records source-backed connections. Imports, graph edges and documentation are not runtime integration. One Operator, Mission scheduler, journal and execution/repair computers remain the authority.

## Rechecked P0 findings

The reviewed #610 candidate still had these defects on `633f0396`, and this slice repairs them:

| Finding | Source evidence | Repair |
|---|---|---|
| Action memory trusted digest format | `inspectActionReuse` compared stored SHA strings and did not recompute identity or artifact bytes | Identity, provenance and artifact contents are recomputed; missing or mismatched artifacts fail closed |
| Missing correctness became passed | `evaluation.correctness ?? 'passed'` | Explicit `correctness: 'passed'`, independent evaluator and evidence digest required |
| Studio alignment used file count | `workspaceFileCount === laboratory.fileCount` | Content manifests and tree digests decide alignment |
| Incomplete environment identity could key reuse | nullable image/OS/arch still produced a compatibility digest | `environmentReuseEligible` blocks reuse when required identity is unknown |
| Unexpected process checkpoint did not fail acceptance | restore recorded `unexpected_process_checkpoint` and continued | Acceptance fails closed |

## Connection matrix

| # | Connection | Producer | Consumer | Call site | Runtime binding | Authority | Persistence | Failure | Tests | Missing live evidence |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Environment Genome → Action Memory | `composeEnvironmentGenome` | `createActionIdentity.environmentDigest` | `worker-api.mjs` `project_build` reuse/record | execution Durable Object | reuse denied unless `environmentReuseEligible` | action memory in execution DO | incomplete identity → no reuse | `environment-genome`, laboratory core | Cloudflare reuse `not_run` |
| 2 | Action Memory → Dependency Impact | workspace writes + `analyzeMissionDependencyImpact` | `invalidateActionMemory` | `workspace_write_file` / append / restore / delete | execution DO action store | write tools only; graph grants no permission | execution DO | invalidation failure is swallowed after the write; reuse still rechecks artifacts | laboratory core, dependency impact | live write→invalidate `not_run` |
| 3 | Repository Laboratory → Workspace Snapshot | `materializeLaboratoryRepository` | `inspectLaboratoryRepository` + Studio snapshot | `laboratory_repository` | `/opt/nyaninja-lab` vs `/workspace` | laboratory never overwrites Studio | execution DO laboratory record | diverged/conflict/stale/interrupted, no silent overwrite | laboratory core + 301-file harness | live large-repo restore `not_run` |
| 4 | Execution Agent → Repair Sandbox | `laboratory_verify` contract | `evaluateLaboratoryCandidate` | `worker-api.mjs` repair binding | repair sandbox DO, egress denied | constructor cannot change frozen tests | frozen acceptance on execution DO | mismatch/stale/incomplete rejected | laboratory harness + repair tests | live repair container `not_run` |
| 5 | Computer Working Set → Concurrency Budget | `computer_observe` telemetry | `deriveMissionConcurrencyBudget` / `deriveAdaptiveShellBudget` | execution agent job/shell admission | existing Mission budget | can only reduce parallelism | observation receipts | missing telemetry → conservative fallback | concurrency + continuity tests | live capacity `not_run` |
| 6 | Terminal Session → Mission Scheduler | terminal/job tools | Mission run fence | `assertCurrentMissionRunFence` before execution | coordinator lease | stale lease rejected | coordinator | fence rejection fails closed | terminal + laboratory stale-lease harness | live lease `not_run` |
| 7 | Observation Batch → Computational Reuse | `composeObservationBatch` | `project_build` `reuseAction` | `observationBatchEligibleForReuse` | mission events | incomplete/mixed batches cannot authorize reuse | journal receipts | ineligible batch → no action reuse | observation-batch tests | live GitHub batch reuse `not_run` |
| 8 | Capability Graph → Operator Planning | `createCapabilityGraph` | `analyzeCapabilityPrerequisites` | `runtime.mjs` | descriptive planning input | `authority: descriptive_only`; graph never executes tools | none | invalid graph fails closed | capability-graph tests | live planner use `not_run` |
| 9 | Mission Evolution Cycle → Isolated Project Worlds | `createMissionEvolutionCycle` | laboratory worlds | intelligence cycle evaluates candidate reports; worlds are a separate execution-agent store | not a shared isolated subdirectory yet | cycle cannot promote repository changes | cycle journal / world store separately | evaluation without matching world remains unbound | evolution-cycle tests | isolated candidate world `not_run` |
| 10 | Counterexample Minimizer → Independent Repair | `minimizeCounterexample` | repair evaluation | `product-reality-loop.mjs`; repair sandbox is a different path | repair sandbox evaluates frozen tests, not minimized counterexamples | minimizer does not grant repair permission | reality/experiment receipts | unreproduced counterexample stays open | counterexample tests | repair-loop binding `not_run` |
| 11 | Research Frontier → Prediction Calibration | `rankResearchFrontier` | `calibrateResearchFrontier` / prediction journal | `mission-intelligence-cycle.mjs`, `mission-intelligence-pulse.mjs` | journal | calibration does not authorize experiments | journal | insufficient samples stay uncalibrated | frontier/calibration tests | live calibration `not_run` |
| 12 | Causal Learning → Cognitive Skill Engine | `recordCausalExperiment` | skill retrieval/admission | `cognitive-flywheel.mjs`; skill engine records laboratory reuse only after measured benefit | journal + skill store | retrieval grants no permission | skill engine store | unverified reuse is rejected | skill + continuity core tests | live skill transfer `not_run` |

## HEPHAESTUS local measurement

Local harness on this VM, not Cloudflare:

- baseline install-reuse: 869 ms
- reuse verified build and retest: 524 ms
- reuse-all including skipped test: 168 ms, rejected by independent verification
- selected method: `reuse-build-retest`
- causal admission: admitted on the declared local conditions

This is local laboratory evidence. It is not a production improvement claim.

## Remaining risks

- `imageIdentity` on computer observations is still a toolchain digest unless a container image identity is supplied.
- Action-memory HMAC authenticity is record recomputation plus project isolation, not a separate signing key.
- Mission evolution is not yet bound to a distinct `experimental_candidate` filesystem.
- Counterexample minimization is not the repair sandbox evaluator.
- Production Mission, Cloudflare restore and deploy remain `not_run`.
