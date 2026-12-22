# Mission Core integration map

Status: migration contract with historical measurements; current source observations below  
Baseline: `main` at `f1edaad73ae15067281066b513826663c1109622`  
Date: 2026-12-19

## Decision

NyaNinja has one product runtime and must retain one authoritative execution history per Mission. Integration work must converge on the existing Mission reducer, durable Mission/Runner stores, RunJournal, capability policy and independent verification boundaries.

This document is a migration map, not a proposal to create a second orchestrator. Do not add a new journal, task queue, scheduler, capability registry, memory database or parallel progress system to solve an integration gap.

The target is fewer independently authoritative concepts, not necessarily fewer source files. Keep small modules when they isolate policy, persistence, adapters or verification. Merge only when two modules own the same lifecycle and can share one contract without hiding a security boundary.

## Composition observed at historical baseline

### Runtime composition

- `src/runner/worker.mjs` is the Cloudflare Worker entrypoint. It applies request rate limiting, builds the public environment and delegates to the API handler.
- `src/runner/worker-api.mjs` is approximately 489 KB / 7,285 lines in this baseline. It currently combines route handling with a broad set of chat, GitHub, Browser, asset, game, research and Mission integrations. This is the highest-priority structural bottleneck.
- `src/runner/runtime-factory.mjs` binds remote Durable Object stores, hydrates the journal, and composes the runtime.
- `src/core/runtime.mjs` composes the agent loop, Mission task graph, task dispatcher, Runner executor, workspace editing, specialists, pattern engine, project memory and learning projections.
- `src/core/agent-loop.mjs` owns the provider-neutral think → tool → observe → continue loop, progress/recovery signals, self-model context and checkpoint behavior.

### Authoritative state and execution

- Mission identity, committed plan and legal lifecycle transitions: `src/core/mission-state.mjs`, `src/core/mission-task-graph.mjs`.
- Scheduling and claim lifecycle: `src/core/mission-task-scheduler.mjs`, `src/core/mission-task-dispatcher.mjs`.
- Runner execution and durable settlement: `src/runner/runner-bridge.mjs`, `src/runner/mission-task-runner-executor.mjs`, `src/runner/runner-mission-settlement.mjs`.
- Durable project coordination and persistence: `src/runner/repair-coordinator.mjs` plus the existing Durable Object stores under `src/core/` and `src/runner/`.
- Run-level append-only trace: `src/core/journal.mjs`; Mission event history remains the durable lifecycle authority.

### Browser and external capabilities

- Browser adapter and page understanding: `src/adapters/browser/`.
- Web reading: `src/adapters/web/`.
- Terminal, GitHub and Runner adapters: `src/runner/`.
- These are execution adapters. They must not own Mission state or bypass capability policy, approvals, idempotency, fencing or evidence recording.

### Assurance and learning

- Requirement contracts and coverage: `src/core/requirement-contract.mjs`, `src/core/requirement-coverage.mjs`.
- Repair verification: `src/core/repair-verification-orchestrator.mjs`, `src/repair/`.
- Reality evidence and calibration: `src/reality/`.
- Mission replay and signal projections: `src/core/mission-replay-projection.mjs`, `src/core/echo-field.mjs`, `src/core/echo-tomography.mjs`.
- These are projections/evaluators over recorded facts. They must not silently promote model claims or unverified observations into authoritative state.

## Current source refresh (2026-12-22)

Inspected main `800f78f1838d3c3d5529d416da7e72b7ce6bb2e8`: `worker-api.mjs` is approximately 8,827 lines / 576,500 characters. `runNyaNinjaChat` starts at line 916, `handleXaiChat` at 5721 and `handleRepairControlRequest` at 6978. GitHub routes, credentials, chat policy, HTTP contracts, activity/memory projections and artifact/browser contracts already have extracted modules. Continue extracting bounded factories, not another runtime. `runtime-factory.mjs` hydrates the remote journal and conditionally binds checkpoint, task, workspace and project-memory stores. Chat passes Runner bindings from `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON`; the inspected Wrangler vars do not declare that setting. Do not infer production dispatch or independent task verification from module presence. The proposed `mission-production-bindings.mjs` was not present on inspected main.

## Historical Worker API hotspot measurements

The historical baseline scan of `main` found the file is not merely large; its internal composition is also concentrated:

- `src/runner/worker-api.mjs`: 7,022 lines, 475,489 characters and 98 imports.
- `runNyaNinjaChat`: begins at line 1,021 and the next top-level function begins at line 4,514 — approximately 3,493 lines of chat/session runtime composition.
- `handleXaiChat`: begins at line 4,518.
- Preview/build serving and authorization helpers occupy approximately lines 5,030–5,358.
- GitHub OAuth and project routes occupy approximately lines 5,381–5,698.
- `handleRepairControlRequest`: begins at line 5,699 and owns a large mixed dispatch surface through the end of the file.
- The file has 47 top-level named function declarations in the scan, but many route/tool operations are nested closures and therefore are not reflected in that count.

This changes the extraction order: **do not start by moving the entire HTTP router**. First extract stable capability factories out of the 3,493-line chat composition, with explicit dependencies and no hidden Worker globals. Then separate the route dispatcher by domain. The first candidate slices are:

1. model selection, budget adapter and provider construction;
2. Browser/WebAgent capability factory and policy;
3. repository/GitHub capability factory and OAuth boundary;
4. terminal/Runner capability factory;
5. build/artifact/preview capability factory;
6. specialist/research/repair capability factories;
7. a thin chat-session composition that wires the factories into the existing Agent Loop and Mission.

Each slice must preserve tool names, schemas, approval/risk classification, receipt IDs, event ordering, streaming behavior and Mission identity. Extract one factory per PR, compare before/after registered capability inventories, and run exact-head CI plus the relevant browser/sandbox proof. Do not duplicate the chat loop or create a second runtime factory.

## Target ownership model

| Plane | Owns | Must not own |
|---|---|---|
| Control | Operator loop, planning, capability selection, risk/approval decisions, bounded adaptation | External side effects, proof truth |
| Execution | Browser, terminal, GitHub, build, asset and specialist adapters | Mission lifecycle, approval policy, authoritative memory |
| Assurance | Receipt validation, independent verification, requirement coverage, promotion/rollback decisions | Task dispatch, mutable execution state |
| Persistence | Mission events, task leases, Runner records, RunJournal, checkpoints and workspace snapshots | Model-generated interpretation or inferred success |

The planes are boundaries, not four new services. Preserve the existing Worker and Durable Object deployment model unless a measured operational constraint justifies a change.

## Canonical cross-component contracts

### Mission execution identity

Every execution handoff must preserve the same immutable identity tuple where applicable:

- `projectId`
- `missionId`
- `runId`
- `attemptId`
- `generation` / Mission fence
- `planDigest`
- `taskId` and `claimId`
- source commit and workspace revision/snapshot digest

A downstream adapter may add execution-specific identifiers, but may not replace or infer the parent Mission identity. Stale generations, expired claims and mismatched plan/workspace revisions must fail closed.

### Capability contract

The Operator may select only capabilities that are registered, available, permitted for the task and within the current risk/budget envelope. Each adapter declares input/output schema, side-effect class, permissions, timeout/cancellation behavior, idempotency semantics and evidence it can produce.

Model-visible descriptions are not authorization. The executor re-checks policy at invocation time.

### Evidence contract

Evidence is linked, never copied into an untraceable success flag:

`requirement → committed plan/task → capability invocation → receipt/observation → artifact digest → independent verifier → requirement coverage → delivery projection`

Each edge carries stable identity and digest references. Preserve distinctions between `passed`, `failed`, `unknown`, `not_run`, `needs_human` and `waiting_owner`. Missing or contradictory evidence never becomes success.

### Adaptive signal contract

Progress Ledger, Mission Inertia, Browser stagnation, execution recovery, Echo/Tomography and cognitive attention may produce recommendations through one bounded signal shape:

- source and signal ID;
- Mission/run/task identity;
- category, severity and calibrated confidence;
- evidence references and observation time;
- recommended response and required verification.

Signals influence planning only. They do not authorize actions or rewrite Mission state. Calibration must be measured against later verified outcomes.

## Consolidation decisions

These are ownership consolidations, not blanket file merges:

1. **Progress and recovery:** keep one progress/recovery decision path. Reuse Progress Ledger, Mission Inertia, Browser stagnation and Execution Recovery as signal producers; remove duplicate retry/stop policies only after call-site and behavior equivalence is proven.
2. **Resonance and attention:** Echo Field/Tomography and Cognitive Attention become read-only signal analysis over the same Mission evidence. Do not introduce a competing self-model or health state store.
3. **Learning:** Causal Learning, Prediction Calibration and Experience Consolidation consume verified outcomes and emit versioned lessons. Candidate hypotheses remain untrusted until evaluated.
4. **Engineering repair:** Failure Intelligence, diagnostics, experiment planning and repair execution share one repair episode and Change Capsule lineage. The repair executor remains separate from the independent verifier.
5. **Evidence:** Evidence Ledger, Evidence Graph, Requirement Coverage and Mission Replay are complementary projections over canonical receipts/events. Do not create a second proof registry.
6. **Capability profiles:** Bot Profiles, capability contracts and adapter registrations must resolve to one runtime capability inventory. A bot profile is a bounded configuration, not another executor.
7. **Mission delivery:** Runner settlement, build artifact and Browser evidence are joined into one digest-bound delivery projection. A chat message or successful tool return is not delivery proof.

## Worker API decomposition

Do not rewrite the 7,022-line API handler in one pass. Extract by route family behind the existing public handler and environment contract, keeping behavior stable:

1. chat/session and streaming;
2. Mission lifecycle, status, replay and continuation;
3. Browser/WebAgent;
4. repository/GitHub/workspace;
5. terminal/Runner;
6. build, preview and artifact delivery;
7. game and asset production;
8. research, learning and diagnostics;
9. approvals, auth and project access;
10. health, rate limits and shared HTTP contracts.

Each extracted route module receives explicit dependencies. It must not import the Worker singleton or create its own runtime, Mission, journal or store. The entrypoint remains a thin router/composition root.

## Historical PR overlap observed on 2026-12-18

The repository had 16 open PRs at the time of this inventory. The following overlaps are based on the actual changed-file lists, not title similarity:

| PRs | Shared files / concern | Required treatment |
|---|---|---|
| #249 and #248 | `repair-verification-orchestrator.mjs`, `superior-engineering-loop.integration.test.mjs` | Rebase/sequence the delivery verifier contract with Browser-world-state changes; do not merge both heads independently without resolving the shared contract. |
| #249 and #248 and #241 | `superior-engineering-loop.integration.test.mjs` | Keep one canonical full-chain fixture and integrate each capability's assertions into it. |
| #248 and #241 | `worker-api.mjs`, `studio.js`, `studio-inline-script.test.mjs` | Explicitly sequence API and chat activity changes; avoid last-writer-wins merges. |
| #248 and #241 and #162 | `agent-loop.mjs` / `worker-api.mjs` | One owner for runtime composition and one coordinated API extraction path. |
| #219 and #220 | `autonomous-research-loop.mjs`, its test | Competing changes to the exact same research lifecycle. Compare behavior and keep one implementation, not two sequentially layered variants. |
| #241 and #133 | `mission-supervisor.mjs`, `mission-state.mjs`, `mission-task-scheduler.mjs`, `runtime.mjs`, `worker-api.mjs`, related tests | Resolve supervisor ownership and state transitions together. Avoid two supervisors or two Mission authorities. |
| #167 and #248 | `agent-loop.mjs`, `system-self-model.mjs`, `runtime.mjs`, `worker-api.mjs`, Studio assets/tests | Bot Studio must consume the canonical runtime/capability model rather than introducing a second agent roster or self-model. |
| #167 and #241 | `studio.js`, `worker-api.mjs`, `repair-coordinator.mjs`, `runtime.mjs` | Merge chat/continuation changes through the same Mission activity projection and runtime composition. |
| #162 and #234 | `worker-api.mjs` | The unused-import cleanup is subordinate to the larger Worker policy refactor; apply cleanup after rebasing the refactor, not as a competing stale edit. |
| #162 and #223 and #167 and #146 and #140 and #136 and #133 | `worker-api.mjs` | This file is a shared integration hotspot. Route extraction must be coordinated; no PR should independently rewrite large sections from an old base. |
| #146 and #167 and #133 | `runtime.mjs`, `agent-loop.mjs`, `system-self-model.mjs`, `game-production-guidance.mjs` | Treat Resonance/WorldForge and Bot Studio as extensions of the existing runtime, behind evidence-gated capability contracts. |

Additional scope observations:

- #249 is narrowly scoped to the Mission delivery verifier/reducer and its integration tests; its first head failed because a literal escaped newline corrupted `mission-state.mjs`. That syntax defect was fixed. The next exact-head run exposed three contract/fixture failures, which are being corrected on the same branch.
- #248 has a successful CI run on the observed head `2997a271...`, including the WebAgent Chromium and Studio/game proof workflows. This does not certify later rebases or shared files.
- #241 adds durable Mission continuation/supervisor behavior and touches the same Worker API, Runner bridge and full-chain fixture as adjacent work.
- #162 currently reports non-mergeable against main and is stale relative to newer Worker API changes. Rebase and re-run all tests before considering it.
- #234 is a one-file cleanup and should not be treated as an independent architectural milestone.
- #167 is broad and includes Bot Studio plus runtime/Worker API changes; its latest observed branch has a successful CI run on a prior head, but it must be revalidated after integration.
- #219 and #220 have identical two-file scope but implement two competing research graph builders. #219's provenance-aware graph includes a question root, explicit hypothesis/evidence references, challenge-to-evidence links and typed knowledge-gap edges. #220's alternative graph adds explicit relation semantics but uses a second graph schema and a different edge direction/vocabulary. Keep one canonical graph projection; combine the useful semantic descriptions with the richer provenance lineage, and never expose both graph formats as parallel authorities.
- #251 adds safer model routing and Mission cost reservations. Its budget store must distinguish a request whose calculated reservation exceeds the Mission ceiling from malformed reservation input; both must fail before provider I/O, but the former should surface as a normal ceiling refusal. The production Worker must also fail closed when its durable Mission cost-budget adapter is unavailable.
- #146 is a large experimental surface (69 changed files) and must be decomposed into capability slices with independent holdout evidence before integration.

The PR count and statuses are a snapshot. Re-query GitHub before making merge or deployment decisions.

## PR convergence policy

The repository has multiple open branches changing overlapping Mission, Runner, Browser, agent-loop and Worker API surfaces. Before merge:

- compare each PR against current `main`, not only its original base;
- classify each changed file by canonical owner above;
- identify duplicate implementations and contract drift;
- run focused tests, the complete unit suite and relevant real-browser/sandbox proofs on the exact head SHA;
- keep a PR draft if any required proof is pending, failed or belongs to an older SHA;
- do not merge or deploy based on a green check from a different commit.

PR #249 is the current delivery-evidence candidate. Its initial syntax defect and two subsequent fixture/contract failures were corrected on the feature branch. The Runner activity fixture now uses the active Mission plan digest, and the snapshot-failure envelope explicitly preserves `unknown` Runner evidence. Exact-head NyaNinja CI passed on `1650b7ac...` (run `50332716715`). This is a useful unit/integration milestone, not proof of production deployment or of all separate Browser/Build evidence paths; those still require the full delivery gauntlet.

## Updated verification snapshot (2026-12-18)

- PR #249: exact-head NyaNinja CI passed on `1650b7ac426ebaaba9e77db5c0f4899b0b25ce74` (run [50332716715](https://github.com/Neuralwiz/nyaninja/actions/runs/50332716715)). Keep it draft until the separate evidence/Browser acceptance gates and review are satisfied.
- PR #250: documentation CI passed on the prior head `23d3010d...`; after the latest internal Worker API extraction measurements and PR-convergence update, the current head is `7be5dac41214ee4ef4c5d07c66f9732a8d0bf73a` and needs its own fresh CI run.
- PR #251: the follow-up hardening now requires the durable Mission budget adapter for production-paid xAI calls, classifies oversized reservations as ceiling refusals, aligns tests with the persisted-ceiling contract, and avoids premium routing on project names alone. Latest head is `60cd7357550311d26fd8e913f54f84d8d06e06b8`; NyaNinja CI and real-browser checks are running on that exact head (runs `50333556683`, `50333556695`, `50333556627`). The Game asset readability check passed (`50333556622`).
- PR #248: prior CI passed on `2997a271...`; any later integration or rebase requires new checks.
- No merge or production deployment is implied by these results.

## Safe migration sequence

1. **Stabilize current work:** repair malformed diffs, classify overlapping PRs, and require exact-head CI. Do not merge unrelated changes together.
2. **Map dependencies:** generate import/export and dynamic-registration maps for every route, tool, adapter, Durable Object binding and test. Static unreferenced status is not proof of dead code.
3. **Freeze contracts:** add tests for Mission identity, task claim/fence, capability invocation, journal continuity, receipt digest and evidence lineage before moving code.
4. **Extract Worker routes:** one route family per change; retain endpoint, auth, response and streaming compatibility.
5. **Unify runtime signals:** one signal envelope and one recovery decision path, with shadow-only comparison before changing behavior.
6. **Unify execution adapters:** route Browser, terminal, GitHub, build and specialists through shared capability and evidence contracts.
7. **Close delivery proof:** bind exact Runner settlement, source/workspace revision, build artifact, Browser run/screenshot and independent verifier into the Mission delivery projection.
8. **Run the full-chain gauntlet:** success, failure, timeout, cancellation, stale lease, duplicate delivery, restart/resume, missing evidence, artifact substitution and verifier disagreement.
9. **Remove duplication only after proof:** delete legacy modules only when dynamic registration, production bindings, persisted schema compatibility and all callers are accounted for.

## Acceptance gates

A change is accepted only when all relevant gates pass:

- API and persisted schema compatibility is tested.
- No new authoritative Mission/journal/task/registry is introduced.
- Security, approval, lease and fencing checks remain at the execution boundary.
- Journal hydration and hash-chain continuity survive restart.
- Failure and uncertainty remain explicit; no false green state is possible.
- Independent verification consumes exact artifacts and evidence digests.
- The exact commit has green required CI and relevant browser/sandbox evidence.
- Production deployment is separately confirmed; CI success is not a deploy claim.

## Immediate next work

1. Wait for the corrected PR #249 head's exact CI result; review its remaining semantic failures, not just syntax.
2. Compare #248 and #241 with #249 for shared-file overlap and split their responsibilities before accepting any of them.
3. Resolve the stale Worker refactor PR #162 against current main before further route extraction.
4. Build the import/dynamic-registration map, then choose the first low-risk Worker API route family to extract.


## Current-main integration updates (2026-12-19)

- Browser handoff readiness is derived from the exact project-backed execution context. A run must not offer a Live View handoff unless its browser executor, durable Mission coordinator, Mission ID and event methods are present. Unavailable handoff is an explicit blocker, not a user-facing promise.
- Tool execution now has a stable contract fingerprint. The fingerprint is bound to the model-facing descriptor, idempotency record and RunJournal receipt. Legacy or changed-contract terminal output is quarantined rather than replayed.
- Self-development promotion has a pure fail-closed evidence evaluator. It is not a model-callable promotion tool and does not authenticate evidence producers. Trusted CI, review and rollback collectors are still required before promotion can be automated.
- Autonomous research now treats only exact, source-linked measurements or publications as satisfying required evidence. Unresolved provenance and hypothesis-coverage gaps remain explicit, with one deterministic `knowledgeState.realityGraph`; its edges describe references, challenges and experiment intent, never proof or support.

These additions extend the existing Mission Core; they do not create a second runtime, scheduler, journal or authority source.
