# Project Singular v1

Status: implemented on the candidate branch; live model, Cloudflare restore and production deploy `not_run`  
Inspected production: `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1`  
Frozen local baseline: `f901ecb6ef30d03765cb510be5984bcc85e982c4`  
Date: 2026-12-24 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission scheduler, one journal, the existing Linux laboratory and the separate repair computer. Adaptive capability acquisition continues in [Adaptive capability architecture v1](adaptive-capability-v1.md). This slice closes isolated candidate-world reliability, freezes a 30-task engineering benchmark, runs one HEPHAESTUS comparison, acquires one independently verified tool, and compares computational reuse on unseen holdouts. It does not add a second intelligence system.

## Integration map

| Stage | Authority | Singular role |
|---|---|---|
| Operator | existing chat / Mission runtime | Calls laboratory tools under the current Mission fence |
| Baseline world | `/workspace` + named `baseline` identity | Unchanged source of truth for Studio files |
| Candidate world | `/opt/nyaninja-worlds/<name>` | Isolated experimental files; baseline workspace stays unchanged |
| Laboratory repository | `/opt/nyaninja-lab` | Large repositories beyond Studio limits |
| Repair | `NyaNinjaRepairSandbox` | Independent frozen-test evaluation |
| Verification | `laboratory_verify` | Candidate files come from the named isolated world when provided |
| Acquired tool | `laboratory_tree_inspect` on `ToolRegistry` | Independent tree digest; constructor claims are not proof |
| Memory | action memory + Cognitive Skill Engine | Reference-only reuse and acquired-capability records |
| Research | frozen Singular benchmark | 24 visible tasks, 6 holdouts, deterministic local model |

## Implemented / connected / tested / live

| Capability | Implemented | Connected | Tested | Live verified |
|---|---|---|---|---|
| Isolated candidate worlds | yes | `laboratory_world` `materialize_candidate` | unit + local harness | `not_run` |
| Verify bound to candidate world | yes | `laboratory_verify` `candidateWorld` | source + local inspect | live repair container `not_run` |
| Restore rematerializes candidate worlds | yes | `restoreProjectWorld` | local harness | Cloudflare restore `not_run` |
| Frozen 30-task benchmark | yes | `scripts/run-singular-benchmark.mjs` | 30/30 local verified success | model-backed run `not_run` |
| HEPHAESTUS candidate-world experiment | yes | frozen evaluator, untouched holdout | local comparison | production promotion forbidden |
| Acquired `laboratory_tree_inspect` | yes | ToolRegistry + skill reference record | independent digest + revocation | `not_run` |
| Cumulative holdout comparison | yes | same frozen local model | H04 cache-hit difference | intelligence-growth claim rejected |

## Frozen baseline

- Revision: `f901ecb6ef30d03765cb510be5984bcc85e982c4`
- Model: `deterministic-local-v1`
- Budget: 0 model calls, 1 human intervention, 30s timeout, $0
- Holdouts: `H01`–`H06`, hidden from agent-visible briefs

Local measurement on this candidate:

- Verified success: 30/30
- Human interventions: 0
- Model calls: 0
- Computational cost: $0
- Recovery events: 1 (`I05` world identity after snapshot expiration)
- Measured local catalog latency on this candidate: 224 ms

## HEPHAESTUS

Bottleneck: candidate construction mutated or polluted the shared `/workspace` identity.

| Candidate | Eligible | Latency | Disk | Rejection |
|---|---|---|---|---|
| `mutate_workspace` | no | 26 ms | 293 B | baseline mutated |
| `copy_then_mutate` | no | 30 ms | 586 B | workspace identity changed |
| `isolated_candidate_world` | yes | 27 ms | 586 B | none |

The evaluator digest stayed frozen. Holdout multiply repair passed. No production promotion and no security-policy change.

## Acquired capability

Missing capability: independent candidate-tree digest. `laboratory_tree_inspect` is version `1.0.0`, read-only, limited to 2000 files and 5000 ms, registered only after independent verification, and revoked through `ToolRegistry.setAvailability`.

## Cumulative comparison

The same frozen local model solved 30/30 tasks with and without accumulated memory. That is not evidence of intelligence growth. The only causal holdout difference was `H04`: compatible action memory produced a cache hit that the baseline arm did not. Negative transfer on holdouts: none observed. Model-backed comparison: `not_run`.

## Remaining limitations

- Production Worker is still `c4ed7274` and does not include laboratory, continuity or Singular.
- Live Cloudflare restore, production Mission and paid-model benchmark remain `not_run`.
- The 30-task catalog is a frozen local engineering fixture set, not a live repository-scale evaluation.
- `laboratory_tree_inspect` is connected on the candidate Worker API and is not deployed.

Next research priority: run the frozen catalog against a live model under the same budget, then repeat the holdout comparison without changing evaluators.
