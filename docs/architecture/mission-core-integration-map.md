# Mission Core integration map

Status: migration contract with historical measurements; current source observations below  
Baseline: `main` at `f1edaad73ae15067281066b513826663c1109622`  
Date: 2026-12-19

## Decision

NyaNinja has one product runtime and must retain one authoritative execution history per Mission. Integration work must converge on the existing Mission reducer, durable Mission/Runner stores, RunJournal, capability policy and independent verification boundaries.

This document is a migration map, not a proposal to create a second orchestrator. Do not add a new journal, task queue, scheduler, capability registry, memory database or parallel progress system to solve an integration gap.

The target is fewer independently authoritative concepts, not necessarily fewer source files. Keep small modules when they isolate policy, persistence, adapters or verification. Merge only when two modules own the same lifecycle and can share one contract without hiding a security boundary.

## Current composition (2026-12-25)

- `src/runner/worker.mjs` remains the Cloudflare Worker entrypoint.
- `src/runner/worker-api.mjs` routes HTTP, admits live-run host chats, and re-exports the public contracts.
- `src/runner/chat-runtime.mjs` owns chat composition, Operator tool registration, and `handleXaiChat`. Durable continuation of a committed Mission uses the Commander bridge and does not re-enter chat.
- `src/runner/owner-project-http.mjs` owns owner finance, bot-registry, workspace-read and project-memory HTTP.
- `src/core/agent-loop.mjs` remains the single Operator.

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

## Current source refresh (2026-12-25, cognitive-state unification)

Negative knowledge and capability experience now project in one journal pass and bind applicability to identity stored on the receipt. A missing historical workspace revision is not filled from the live run and cannot block or downrank the current revision. An unrelated successful call of the same tool does not erase a different failed argument or strategy. Cognitive-delta clean recomputation keeps original evidence hashes; changed content loses `passed` rather than inheriting it. Runner snapshot selection requires the committed task revision when more than one repository snapshot exists. A pinned GitHub manifest may describe a repository larger than the 1,000-file materialization envelope; Studio workspace import remains limited to 300 files / 4 MiB and oversized repositories stay on laboratory checkout.

## Current source refresh (2026-12-25)

Inspected `main` `487709cad8814b4c398942e744b976a804812cf1` as the implementation baseline. `src/runner/mission-production-bindings.mjs` is present. When all three Mission JSON variables are absent, chat uses the reviewed workspace defaults. Independent workspace verifiers bind acceptance to the committed task path, range, requested write content and complete requested edit coverage. A partial environment override does not fall back to those defaults; missing binding arrays stay unavailable. When `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON` is present and the three Mission JSON surfaces are absent, the reviewed defaults also expose those operator-configured Runner capabilities through `mission_runner_dispatch` and `mission_verify_runner_settlement`. Local execution of that dispatch tool is forbidden. Runner configuration remains opt-in and does not grant unrestricted terminal access. Do not infer a production deploy or live DAG verification from module presence.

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

Plan extension keeps one Mission identity. Delivery binds to the current `planDigest` and required task ids. Task receipts from an earlier digest count only when the durable `mission.plan_extended` events link that digest to the current plan. Chat delivery, coworker evaluation and engineering metrics share one outcome snapshot. When an owner resumes an interrupted `mission_execute_committed`, the Operator reconciles that dispatch from the durable task store and then dispatches the remaining work through its normal policy and budget path. An unknown write stays unknown. An unknown read may be re-observed at most twice when its bound executor is a plain read.

Laboratory verifiers inspect the checkout leased to the same Mission. Self-engineering writeback of `Neuralwiz/nyaninja` is authorized only after that Mission holds a passed independent verification of the exact patch and base commit, and the publish receipt carries that verification identity.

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

## PR convergence policy

The repository has multiple open branches changing overlapping Mission, Runner, Browser, agent-loop and Worker API surfaces. Before merge:

- compare each PR against current `main`, not only its original base;
- classify each changed file by canonical owner above;
- identify duplicate implementations and contract drift;
- run focused tests, the complete unit suite and relevant real-browser/sandbox proofs on the exact head SHA;
- keep a PR draft if any required proof is pending, failed or belongs to an older SHA;
- do not merge or deploy based on a green check from a different commit.

Historical PR inventories and verification snapshots are retained in [Git history](https://github.com/Neuralwiz/nyaninja/blob/4c8e03f27f20f4fb14cc5eeabf3ffa9f7f4e9530/docs/architecture/mission-core-integration-map.md). Query current PR heads, changed files and exact-head checks instead.
