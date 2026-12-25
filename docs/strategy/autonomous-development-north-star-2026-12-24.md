# Autonomous development north star

Status: dated strategy and gap analysis. North star only. Not a new work queue, runtime, or live capability claim.  
Inspected: 2026-12-24 (Europe/Stockholm). The branch, merge, and live-identity facts below are that original snapshot. Later reconciliations supersede them.  
Source of truth at that inspection: GitHub `development` `c09895a1c9908885bfc1dd3d62e79c0bf3bb248f` and GitHub `main` `653917ed89291c7e573424d677d6f04d63ede70a`. Cited files were re-read on that `development` revision. The same named modules were also present on `main`.  
Live `GET https://nyaninja.cryptchat.chat/health` at that inspection: `ok: true`, tag `edb1dbc1c2f575776ed03007fee29f3f33d9ad47`. That tag lagged the then-current `main`. This document does not treat `main` as live.

This note records an owner vision as a long-term direction. It does not lift the 2026-12-21 pause in [Engineering core focus](engineering-core-focus-2026-12-21.md) or AGENTS.md rule 13. It does not authorize Project Prometheus, Living Worlds, 3D, robotics, or new specialist engines. Active work remains the general autonomous engineering core: Operator, Linux execution, observation and computational reuse, and a proven Mission chain.

Missing, stale, contradictory, or unbound evidence stays `not_run`. Model prose is not a receipt. An open pull request is not `main` and is not live.

## Decision

NyaNinja should grow toward a coherent autonomous development environment: one Operator, owned computers, durable evidence, experiment, construction, and independent verification. Each successful Mission may leave two results:

1. the product the owner asked for;
2. a verified, permission-bounded, revocable work method that can make a later Mission cheaper or more capable.

That compounding is accumulated verified knowledge, reusable tools, reproducible environments, and reused computation. It is not unrestricted self-modification, and it is not a claim that a new model was trained.

The [mission and collaboration charter](mission-and-collaboration-charter.md) remains the collaboration north star for reliable engineering. This document extends the product direction without replacing that charter or the active engineering-core queue.

```mermaid
flowchart TD
  ownerGoal[OwnerGoal]
  operator[ExistingOperator]
  linux[LinuxExecution]
  memory[EvidenceAndReuse]
  verify[IndependentVerification]
  product[VerifiedProduct]
  method[ReusableVerifiedMethod]
  ownerGoal --> operator
  operator --> linux
  linux --> memory
  memory --> verify
  verify --> product
  verify --> method
```

## State vocabulary

| State | Meaning in this document |
|---|---|
| Designed | Specified as intent. No new implementation is claimed here. |
| Implemented | Source exists on the inspected revision. |
| Connected | The Operator or chat path in that source calls the module. Connection is not live proof. |
| Tested | A repository test covers the module. This inspection did not re-run those tests. |
| Live | Observed on the deployed Worker. This note records live identity only through `/health`. |
| Independently verified | An independent receipt bound to the result. This documentation change creates none. |

## Inspected revisions and what was not run

| Surface | Observed 2026-12-24 |
|---|---|
| `origin/development` | `c09895a1c9908885bfc1dd3d62e79c0bf3bb248f` |
| `origin/main` | `653917ed89291c7e573424d677d6f04d63ede70a` |
| Live `/health` | tag `edb1dbc1c2f575776ed03007fee29f3f33d9ad47` at the original inspection |

Open pull requests at the original inspection, none of them merged:

| PR | Role for this note |
|---|---|
| [#603](https://github.com/Neuralwiz/nyaninja/pull/603) | Genesis Forge, a designed later world and character production graph. Head `b1c76cc2ae7cf06fda608950aa050fc79e9b6aff`. Not on `development`. |
| [#607](https://github.com/Neuralwiz/nyaninja/pull/607) | Linux computer observation, restore reporting, environment genome and dependency reuse. Head `1890c1b6fdfc325b2dcbfe29f058af1540c799dd`. Not on `development`. `computer_observe` is absent from the inspected tree. |
| [#604](https://github.com/Neuralwiz/nyaninja/pull/604) | Earlier dated assessment audit. Its pinned SHAs are already stale. |

Open acceptance issues that still bound the active queue include [#59](https://github.com/Neuralwiz/nyaninja/issues/59) and [#134](https://github.com/Neuralwiz/nyaninja/issues/134). Live non-game Mission delivery and live alarm resume remain `not_run` in this inspection.

Checks run: fetch of `main` and `development`, source reads of the cited modules, open PR and issue lists, and `/health`.  
Checks not run: unit tests, Browser Proof, live `/api/chat` Mission, container restore, Prometheus, deploy.

## Nine vision tracks against current source

The nine tracks and the phase table below are the original 2026-12-24 inspection. Later reconciliations supersede branch, merge, and deployment facts. They do not rewrite the original gap analysis.

### 1. Genesis loop

Designed intent: the owner states a goal; NyaNinja investigates, constructs, experiments, and returns a verified product plus a reusable method.

Current source: [src/core/genesis-experiment-runtime.mjs](../../src/core/genesis-experiment-runtime.mjs) implements bounded analytical beam evolution. The receipt records `verification: 'same_solver_replay'`, `physicalValidation: 'not_run'`, and `independentVerification: 'not_run'`. Chat registers `genesis_beam_evolution` in [src/runner/worker-api.mjs](../../src/runner/worker-api.mjs). Tests exist in `test/genesis-experiment-runtime.test.mjs` and `test/genesis-world-integration.test.mjs`.

Gap: this is a narrow research tool, not a general invention machine. Same-solver replay is not independent physical validation. Live tool use is `not_run`.

### 2. Capability evolution

Designed intent: when a Mission needs a missing ability, NyaNinja investigates, builds a tool, tests it independently, and registers a versioned, permission-bounded, revocable capability.

Current source: [src/core/capability-graph.mjs](../../src/core/capability-graph.mjs) describes typed capability connections. [src/core/runtime.mjs](../../src/core/runtime.mjs) exposes `getCapabilityGraph()` and marks Cognitive Skill Engine retrieval as untrusted reference data. [docs/architecture/cognitive-skill-engine-v1.md](../architecture/cognitive-skill-engine-v1.md) keeps skills from granting permission or skipping verification. [src/core/tool-registry.mjs](../../src/core/tool-registry.mjs) registers explicit, versioned tools assembled by the chat handler.

Gap: the inspected tree has no model-generated, independently tested, revocable tool registration path. Skills are investigation references, not a growing library of executable production tools. Live reuse that changes later tool choice remains weakly evidenced.

### 3. Digital Darwinism

Designed intent: competing constructions under declared metrics, rather than guessing the best design.

Current source: beam evolution; [src/core/mission-evolution-cycle.mjs](../../src/core/mission-evolution-cycle.mjs) for bounded candidate selection after independent review; [src/core/mission-twin.mjs](../../src/core/mission-twin.mjs) for paired baseline/candidate evaluation; [src/core/world-experiment-tool.mjs](../../src/core/world-experiment-tool.mjs) for a discrete arena fixture. The world-experiment tool states that it is not a general game engine, ecosystem simulator, or playtest.

Gap: these are bounded evaluators. They are not a general construction contest for robots, games, 3D geometry, or software architecture. Wrong metrics would still optimize the wrong property.

### 4. Living Worlds

Designed intent: a persistent simulated world that continues to develop under declared rules.

Current source: [src/core/genesis-world-state.mjs](../../src/core/genesis-world-state.mjs) builds a digest-bound dependency graph of hashed nodes. `game_world_experiment` exercises a small discrete arena. Game, 3D, Godot, and robotics remain paused. At the original inspection, the later world/character production contract was recorded only on then-open PR #603. See the later same-day reconciliation below.

Gap: there is no persistent ecology, climate, or civilization runtime. A world-state graph is not a living world.

### 5. Universal Product Genome

Designed intent: every product keeps a persistent genome of structure, construction history, dependencies, and verified properties so later Missions can continue rather than restart.

Current source: [src/core/product-genome.mjs](../../src/core/product-genome.mjs) composes `nyaninja/product-genome/v1` as a read-only projection of requirement contracts, project/experience profiles, and verified journal receipts. The module states that it is not a second source of truth. [src/core/mission-commander-bridge.mjs](../../src/core/mission-commander-bridge.mjs) snapshots that projection when binding an adaptive experiment. Asset DNA remains a 3D identity helper, not a universal genome.

Gap: the current genome does not yet describe robot mechanics, 3D anatomy, websites, or general software architecture as first-class product models. Outcome verification stays `not_asserted` inside the projection.

### 6. Mission Time Machine

Designed intent: branch, compare, and resume an entire product history, including environment and verified results.

Current source: agent-loop checkpoints in [src/core/agent-loop.mjs](../../src/core/agent-loop.mjs); hash-bound Mission task workspaces in [src/core/mission-task-workspace.mjs](../../src/core/mission-task-workspace.mjs); container filesystem snapshots in [src/runner/nyaninja-execution-agent.mjs](../../src/runner/nyaninja-execution-agent.mjs) via `snapshotContainer`. [docs/architecture/autonomous-development-workbench-v1.md](../architecture/autonomous-development-workbench-v1.md) records that competing Git worktrees are not yet a first-class Mission object. GitHub writeback creates a Mission branch and pull request; it is not a product time machine.

Gap: snapshots persist workspace files, not running processes. PR #607 would report `processesPreserved: false` after restore; that reporting is not on the inspected tree. Checkpoint plus Git history is not versioning of a whole product’s development environment and verified outcomes.

### 7. Autonomous scientific discovery

Designed intent: bound a research question, form hypotheses, run experiments, collect measurements, try to falsify conclusions, and propose the next investigation.

Current source: [docs/architecture/autonomous-research-loop-v1.md](../architecture/autonomous-research-loop-v1.md), [docs/architecture/autonomous-science-mission-engineering-v1.md](../architecture/autonomous-science-mission-engineering-v1.md), research role/verifier/memory tools, and [src/core/research-experiment-adapter-registry.mjs](../../src/core/research-experiment-adapter-registry.mjs). The Linux image in [container/Dockerfile](../../container/Dockerfile) installs Python, Blender, FFmpeg, and a MuJoCo 3.3.5 venv. [container/mujoco-experiment.py](../../container/mujoco-experiment.py) is a bounded MJCF runner.

Gap: research contracts and a Linux environment are not a general scientific laboratory. MuJoCo and Blender in the image are environment capabilities, not proof of a connected robot or science product. Habitat and similar specialist labs stay paused.

### 8. Collective intelligence

Designed intent: several computers, one Mission identity, shared budget, and one verifier, instead of competing agents with separate goals.

Current source: [src/core/subninja-review.mjs](../../src/core/subninja-review.mjs) runs three read-only specialist reviewers. Findings are advisory. Mission task workspaces isolate writes. The chat runtime keeps one Operator and one Mission identity.

Gap: SubNinja is challenge, not a distributed coworker fabric. Parallel isolated computers under one Mission remain a later composition of existing scheduler, lease, and artifact paths. Open PR #607 is a compute-observation candidate, not a finished distributed system.

### 9. Intelligent curiosity

Designed intent: choose experiments by expected knowledge gain, cost, uncertainty, reuse, and regression risk.

Current source: [src/core/engineering-curiosity.mjs](../../src/core/engineering-curiosity.mjs) ranks declared proposals by information value, uncertainty, novelty, and cost. The plan records `assessment:'operator_declared_estimates'` and `executionAuthorized:false`. Chat registers `engineering_curiosity_plan`. Related pieces include predictive capability preflight, causal hypotheses, research work estimates, and revision-pinned observation batches on the existing Operator.

Gap: curiosity currently plans from supplied estimates. It does not independently decide which live experiments are worth the budget. Observation reuse on `development` is an engineering-core path, not proof that curiosity already steers expensive labs.

## Owner phases against the active queue

The owner’s later program is a sequence of capabilities, not eight new systems. The mapping below is the original 2026-12-24 inspection.

| Phase | Capability | Inspection mapping |
|---|---|---|
| 1 | Reliable autonomous Operator | Active engineering-core queue. Issues #59 and #134 remain open. Live acceptance `not_run`. |
| 2 | Persistent, efficient Linux environment | Execution container, terminal, jobs, and filesystem snapshots exist. Live container lifecycle smoke is `not_run` here. PR #607 is an undeployed observation/reuse candidate. |
| 3 | Computational memory and incremental execution | Observation batches, computer working set, and journal reuse exist as projections. They are not a second memory store. Toolchain reuse on PR #607 is not on this tree. |
| 4 | Own verified tools and capabilities | Capability Graph and skills exist. Generated, revocable executable tools do not. |
| 5 | Isolated experiments and independent verification | Bounded experiment and twin evaluators exist. Independent product verification for ordinary chat remains incomplete while #59 is open. |
| 6 | Persistent, branchable product genomes | Product Genome is a read-only Mission projection. A universal, branchable product genome is designed, not implemented. |
| 7 | Continuous construction and experiment evolution | Bounded beam and candidate cycles exist. Continuous specialist construction stays paused. |
| 8 | General autonomous digital laboratories | Research and science contracts exist. A general lab is later work after the pause is lifted. |

Phases 1–3 stay on the current engineering-core queue. Phases 4–5 may proceed only as permission-bounded, revocable, independently tested extensions of the existing Operator, registry, policy, and verifier. Phases 6–8 wait until the owner lifts the pause and the engineering-core acceptance path is no longer the active queue.

## Project Prometheus

The owner’s later acceptance experiment is: independently construct an original quadruped that moves stably over uneven simulated terrain, then continue from that construction when asked to make it lighter without losing stability.

That chain would need research, construction, tool engineering, simulation, candidate comparison, computation reuse, independent verification, and inspectable delivery. It is a later proof, not the next implementation. Robotics, 3D, and MuJoCo product expansion remain paused. A concept image or bounded MJCF helper is not a Prometheus result.

## Non-goals

- A second Operator, Mission engine, journal, project registry, or memory store.
- Treating owner scores in the vision as measured product performance.
- Claiming live Genesis, generated tools, living worlds, Prometheus, or distributed Compute Fabric from this document.
- Mixing specialist expansion into current engineering-core pull requests.
- Using this note as permission to merge, deploy, or start paused surfaces.

## Entry gate for later specialist work

Later implementation of Living Worlds, Genesis Forge, Prometheus, or general laboratories starts only when all of the following are true:

- The owner lifts the 2026-12-21 pause.
- The engineering-core acceptance path is no longer the active queue.
- Each step reuses the current Operator, Mission identity, project workspace, journal, policy, and evidence path.
- New tools remain permission-bounded, independently tested, and revocable.
- Missing evidence stays `not_run`.

## Later same-day reconciliation

The inspection above remains the historical snapshot.

Later on 2026-12-24 evening (Europe/Stockholm), `origin/main` and `origin/development` were both `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1`. Live `/health` reported the same tag. #603 was merged, so Genesis Forge documentation was on `main` as a designed future track. #607 closed without merge. At that time, open PR [#610](https://github.com/Neuralwiz/nyaninja/pull/610) started from that compute-fabric candidate and contained `computer_observe`. That tool was still absent from `main`. #610 was not `main` and was not live. Issues #59 and #134 remained open. Live Mission delivery and live resume remained `not_run`.

## Later reconciliation on 2026-12-25

The inspection and the 2026-12-24 evening note remain historical snapshots.

On 2026-12-25 (Europe/Stockholm), before the documentation recovery that closed #608, `origin/main` was `45cbe214dea3ce724b64191e026293ea41a1838a` and live `/health` reported the same tag. `origin/development` was `b3e6d6ce8d83a4cfd385a6a68a3542ffc0cd9286` with the same tree as `main`. The laboratory, continuity, evidence and adaptive-capability chain was on `main`, including `computer_observe`. This north star still did not lift the 2026-12-21 pause, start Prometheus, or replace the engineering-core queue. Issues #59 and #134 remained open. Live Mission delivery and live resume remained `not_run`.

## Later reconciliation on 2026-12-25 afternoon

The earlier notes remain historical snapshots.

On 2026-12-25 afternoon (Europe/Stockholm), `origin/main` is `d220ab820b821abaf84a912fe2aae2c39332528d` and live `/health` reports the same tag. `origin/development` is `5a403c327e945da470cc9cd6e8ea377c6988f715`. Those branches have diverged; this note does not treat either SHA as the other. `computer_observe` is registered on current `main` in [src/runner/worker-api.mjs](../../src/runner/worker-api.mjs). #608 closed without merge after the north-star note was recovered onto `development`. #610 is merged. At this inspection, before the closeout documentation pull request, no pull requests were open. This north star still does not lift the 2026-12-21 pause, start Prometheus, or replace the engineering-core queue. Issues #59 and #134 remain open. Live Mission delivery and live resume remain `not_run`. Source presence of `computer_observe` is not live Mission proof.
