# Computational continuity v1

Status: implemented on the candidate branch; live Cloudflare restore and production deploy `not_run`  
Inspected baseline: `a84a26e143ca52b84e83d26e0a64c0a6ff583a37`  
Date: 2026-12-24 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission scheduler, one journal and the existing execution and repair computers. This slice proves that verified computational work survives container shutdown and can be reused by a later compatible Mission. It does not add a second loop, scheduler or memory store.

Filesystem restore never preserves processes or memory. World identity, action memory, dependency stamps and laboratory repository records live in the project-bound execution Durable Object.

## Chain

| Stage | Authority | Continuity role |
|---|---|---|
| Operator | existing chat / Mission runtime | Calls laboratory and `project_build` tools under the current Mission fence |
| Laboratory | named worlds + `/opt/nyaninja-lab` | Project-bound filesystem identity across container lifecycles |
| Execution | `NyaNinjaExecutionAgent` | Install/build reuse, adaptive shell admission, wake after restore |
| Repair | `NyaNinjaRepairSandbox` | Independent candidate evaluation; constructor cannot change frozen tests |
| Evidence | receipts, action digests, verification contracts | Stale, mismatched or incomplete evidence is rejected |
| Memory | action memory + Cognitive Skill Engine reference records | Reuse only after measured benefit and independent verification |

## Implemented / connected / tested / live

| Capability | Implemented | Connected | Tested | Live verified |
|---|---|---|---|---|
| Second compatible Mission reuses install | yes | `project_build` dependency stamp on the execution agent | local two-Mission harness | `not_run` |
| Tests re-run after reuse | yes | `runNinjaBuildPlan` never skips `test` | unit + local harness | `not_run` |
| Restore keeps world and repository identity | yes | `laboratory_world` action `continuity` | local harness | Cloudflare restore `not_run` |
| Adaptive parallel shells | yes | job start and `terminal_batch` use measured capacity | unit | `not_run` |
| Laboratory reuse skill reference | yes | Cognitive Skill Engine retrieval, reference only | unit + harness | `not_run` |
| Fault injection | yes | expired snapshot, corrupted cache, stale lease, concurrency, incompatible environment | local harness | `not_run` |

## Smallest subsequent integration

Isolated candidate worlds need a distinct laboratory subdirectory per `experimental_candidate` world, with the baseline `/workspace` left unchanged. Controlled tool improvement stays on HEPHAESTUS evaluation of existing tools. Neither requires a new Operator or scheduler.

GPU, creative specialists and production deploy are outside this slice.
