# NyaNinja capability map

Audit base: `main` at `584f1ac6d4687b8e511353f04d7516c63e77b5d6` (2026-12-07).
This is a code-path audit, not a claim that every path is deployed or independently proven. A source file, adapter, test fixture and live production capability are four different evidence levels.

## Executive assessment

NyaNinja already has most of the structural ingredients of a serious coding/game-building agent. The important gap is not a missing second agent framework: it is completing and proving the connections among the existing Worker Operator, project-scoped execution computer, Mission plan/task path, durable project state, and independent verification.

The Worker chat path constructs one `ToolRegistry`, one NyaNinja runtime and one model-driven `runAgent` loop. The same registry is used by direct agent tool calls and the committed Mission task dispatcher. Project persistence composes the existing project Durable Object journal, idempotency, checkpoints and task store. This is the correct architectural center; do not introduce a second Operator, scheduler, tool registry, memory system or asset registry.

## Capability inventory

Maturity terms:
- **Connected** — concrete call path exists in the product code.
- **Partial** — code exists but a material boundary, fallback or end-to-end guarantee remains.
- **Implemented / deployment unverified** — executable worker/runner code exists; no current live deployment proof is implied.
- **Not connected** — design or modules exist without a proven product call path.

| Capability | Current implementation and call path | Maturity | Evidence / remaining boundary |
|---|---|---|---|
| Model-driven agent loop | `src/core/agent-loop.mjs` → `runAgent`; Worker creates xAI Responses model in `src/runner/worker-api.mjs` | Connected | `test/agent-loop.test.mjs`, `test/model-reliability.test.mjs`. Bounded steps/tool calls/time, retries, answer policy, finish guard and mission working memory exist. Provider is currently xAI at the Worker boundary, not a fully exercised provider-neutral production matrix. |
| Unified tool registry | `src/core/tool-registry.mjs`; Worker registers web, browser, terminal, workspace, build, game, asset and mission tools into one registry | Connected | `test/agent-loop.test.mjs`, `test/mission-task-dispatcher.test.mjs`. Registry versions tools, risk, effects, capabilities, approval, idempotency, concurrency and input/output schemas. Registry metadata is not itself authorization; trusted policy still decides execution. |
| Executor-boundary schema validation | `validateToolArguments` in `src/core/tool-registry.mjs`; Mission dispatcher validates both tool arguments and outputs | Connected | `test/mission-task-dispatcher.test.mjs`, `test/tool-subject.test.mjs`. The JSON Schema implementation is a deliberately bounded subset, not the entire JSON Schema standard. |
| Project understanding | `src/core/project-intelligence.mjs`, `src/core/project-workspace-search.mjs`, game/product inspectors and Worker tools `workspace_analyze_project`, `workspace_search`, `game_inspect_project`, `workspace_analyze_product_experience` | Connected, domain-specific depth varies | `test/project-intelligence.test.mjs`, `test/project-workspace-search.test.mjs`, `test/game-project-inspector.test.mjs`, `test/product-experience-intelligence.test.mjs`. Discovery is evidence-based and does not grant execution permission. |
| Source editing and history | Project-scoped workspace read/write/append/restore/version tools, SHA/CAS checks and isolated terminal synchronization in Worker | Connected | `test/project-access.test.mjs`, `test/project-workspace-paths.test.mjs`, `test/workspace-snapshot-materializer.test.mjs`. Text workspace writes and binary R2 assets are separate storage surfaces by design; mutations must use current hashes. |
| Terminal / execution computer | `src/runner/nyaninja-execution-agent.mjs` is attached to the Worker chat path for terminal and Browser Run execution | Connected when Cloudflare execution bindings are configured | `test/nyaninja-execution-agent.test.mjs`, `test/worker-api.test.mjs`. Linux container access is project-scoped and does not expose Worker secrets. Availability depends on configured Cloudflare bindings. |
| Structured build | Worker `project_build` → isolated execution agent → deterministic npm/standalone build plan → content-addressed artifact capture | Connected, supported build profiles limited | `src/build/ninja-build-plan.mjs`, `test/ninja-build-plan.test.mjs`, `test/ninja-build-adapter-integration.test.mjs`. This is not a universal build system for every package manager or framework. |
| Browser reality | Browser tools share the execution agent's persistent Browser Run. `project_build` opens the exact signed artifact and returns screenshot, DOM, console/resource errors and responsive observations | Connected for artifact render inspection | `src/adapters/browser/browser-tools.mjs`, `test/web-agent.test.mjs`, `test/worker-api.test.mjs`. This is not automatically full user-journey, network-contract or independent Playwright proof. |
| Web agent | `browser_snapshot`, `browser_act`, `browser_act_sequence`, `browser_tabs`, `browser_read`, `browser_handoff` run fixed programs (`src/adapters/browser/page-agent.mjs`) in the same persistent Browser Run tab | Connected | Perception reaches open shadow DOM, same-origin frames and cross-origin frames (isolated world in-process, the frame's own target out-of-process, with the active tab restored); ref-labelled screenshots; covered elements flagged. Actions by ref or viewport point: click/double click, hover, drag, wheel scroll, held keys with modifiers. Effects verified from DOM, URL, focus, the page's game contract and before/after frames (not when the page animates itself). Consequential steps (labels, POST submits, Enter in a POST field, clicks into unreadable frames) need an owner permit; sequences stop before them in-program; covered targets are not clicked through. Every program enables the Page domain and instruments new documents first (requests in flight, console/page errors, failed requests, dialogs); actions settle on DOM + network quiet (≤6 s); alert/prompt never block, a page confirm is answered no (status needs_approval) unless the owner approved `acceptDialog`; a tab frozen by a native dialog is replaced at the same URL. Targets for the approval gate are read in an isolated world, so a page cannot disguise its buttons by redefining innerText/getAttribute. `browser_find` (whole page, offscreen, frames), `browser_extract` (tables, ARIA grids, links, lists → JSON/CSV in /root/downloads), `browser_devtools` (console, exceptions, failed requests, API calls). `test/web-agent.test.mjs`; real-Chromium proof `npm run web:agent-proof` (64 checks incl. a hostile spoofing page, with and without site isolation, under Browser Run's own result transformation). `browser_download` (page session, ≤8 MiB, chunked, into /root/downloads) and `browser_upload` (≤1 MiB into a file input; owner permit except on preview.internal). Large results ride a placeholder screenshot envelope because Browser Run cuts other results to ~24k characters. Not covered: native HTML5 drag-and-drop, closed shadow roots, cross-origin frames nested inside cross-origin frames. |
| Terminal session and jobs | `terminal_exec` runs as one persistent session (cwd and exported env carry over; build commands stay fresh); output keeps head and tail and never cancels the stream. `terminal_job` runs detached jobs (start/status/logs/wait/stop/list) and maps a job's port to `http://preview.internal/` in Browser Run through `InternalHostRouter` (`src/runner/terminal-session.mjs`, `NyaNinjaExecutionAgent.fetchPreview`) | Connected | `test/terminal-session.test.mjs` (real bash/python), `test/execution-agent-terminal.test.mjs` (the agent's own methods against local processes). preview.internal is plain http without WebSockets (no hot reload) and only when deployed; `NYANINJA_PREVIEW_HOST=off` disables it. |
| Gameplay verification | `gameplay_probe_artifact` drives allowlisted inputs against the exact artifact and checks source-owned telemetry; separate Playwright adapters and Skeptic ratchet exist | Partial, improving | `src/adapters/game/artifact-gameplay-probe.mjs`, `src/adapters/game/artifact-playtest.mjs`, `src/reality/game-skeptic-ratchet.mjs`; tests include `test/artifact-gameplay-probe.test.mjs`, `test/game-skeptic-ratchet.test.mjs`. A project without trustworthy telemetry must remain `not_run`, not pass. |
| Adaptive Mission DAG selection | `src/core/agent-loop.mjs` now detects the existing commit/execute tools and receives a Worker-built catalog containing only executor/verifier pairs that are actually bound, available, version-matched and independently read-only; it injects the current project/Mission identity and schema guidance into the same model context | Connected in source; CI verification pending | `src/runner/worker-api.mjs`, `src/core/agent-loop.mjs`, `test/agent-loop.test.mjs`. The model chooses DAG execution only for substantial dependency/verification work; server compilation and authorization remain authoritative. It does not force every chat turn into a DAG. |
| Mission task execution | `mission_execute_committed` → same Worker ToolRegistry via `mission-task-dispatcher` → durable leases/task states | Connected when project Durable Object capabilities and trusted profiles are configured | `src/core/mission-task-dispatcher.mjs`, `src/core/mission-task-scheduler.mjs`; `test/mission-task-dispatcher.test.mjs`, `test/mission-task-scheduler.test.mjs`. Dependencies advance only after verification; unknown execution outcomes are not replayed as if safe. |
| Independent task verification | `createRegistryMissionVerifier` resolves a separately configured read-only verifier binding and rejects reuse of the executor tool | Partial / configuration-dependent | `src/core/mission-commander-bridge.mjs`, `test/mission-commander-bridge.test.mjs`. A configured verifier can still return `not_run`; no automatic pass is inferred from execution success. |
| Durable journal and idempotency | `src/runner/runtime-factory.mjs` hydrates a remote DO journal and composes remote idempotency/checkpoint/task stores into `createNyaNinjaRuntime` | Connected when durable project configuration is ready; ephemeral fallback otherwise | `src/core/durable-object-journal-store.mjs`, `src/core/durable-object-agent-idempotency-store.mjs`, `test/durable-object-journal-store.test.mjs`, `test/durable-object-agent-idempotency-store.test.mjs`. Do not describe ephemeral mode as durable. |
| Agent continuity | Agent checkpoints are versioned/CAS-protected and workspace-revision-bound; Mission task leases and project events are stored in the same project Durable Object | Partial but real | `src/core/durable-object-agent-checkpoint-store.mjs`, `src/core/chat-mission-recovery.mjs`; `test/durable-object-agent-checkpoint-store.test.mjs`, `test/chat-mission-recovery.test.mjs`. Durable chat projection and full per-run/tool-receipt reconciliation still need completion. |
| Project memory | `src/core/mission-memory.mjs` plus Worker-built project memory context from prior Mission events, workspace snapshot and project assets | Partial | `test/agent-long-mission.test.mjs`, `test/worker-api.test.mjs`. It is bounded, source-linked context, not a general learned skill library or proven cross-project memory. |
| Repair and candidate evaluation | Repair Agent, sandbox executors, evaluator registry, evidence graph, Change Capsule and repair coordinator | Partial product integration | `src/repair/*`, `src/reality/*`; `test/repair-agent.test.mjs`, `test/closed-repair-loop.test.mjs`, `test/repair-evidence-graph.test.mjs`. The Worker chat path has a bounded repair route, but not every arbitrary failure is automatically routed through an independently verified candidate/promotion cycle. |
| Runner Bridge / independent worker | Authenticated queue/control-plane APIs and `src/runner/runner-agent.mjs` claim/snapshot/heartbeat/submit client | Implemented / deployment unverified | `test/runner-agent.test.mjs`, `test/runner-bridge.test.mjs`, `test/worker-api.test.mjs`. The chat's execution computer is not the independent Runner Bridge worker. Do not claim a live runner is attached without a current runner receipt. |
| Asset production | Shared project R2 asset store, paid generation/editing, binary validation, budget reservation, animation sequences, build hydration and asset audit | Connected for supported formats and game/product scopes | `src/core/game-asset-pipeline.mjs`, `src/core/game-asset-set.mjs`, Worker asset tools; `test/game-asset-pipeline.test.mjs`, `test/game-asset-set.test.mjs`. Generated assets still need explicit source/gameplay wiring and artifact-level evidence; this is not a complete autonomous art director. |
| Safety and approvals | Risk/effect metadata, Worker authorization, action-bound owner permits, executor checks and write-scope policy | Connected on covered tool paths | `src/policy/approval-gate.mjs`, `src/policy/write-scope.mjs`, `src/core/mission-commander-bridge.mjs`; `test/approval-gate.test.mjs`, `test/policy.test.mjs`. Coverage must be checked whenever a new executor or tool is added. |
| Git / publication / rollback | Git is available inside the isolated terminal; proof and repair promotion/rollback scripts exist | Partial / no general end-to-end project publication proof | `scripts/*proof*.mjs`, `src/proof/*`, `src/repair/change-capsule.mjs`. A local/container Git action is not the same as an authenticated remote GitHub integration or verified production deployment. |
| Skills, subagents and specialist delegation | Pattern engine and specialist hooks exist; Mission DAG can delegate bounded capabilities as tasks | Partial | `src/patterns/pattern-engine.mjs`, `src/core/runtime.mjs`, Mission task modules. There is no evidence here of a general Claude-style skill discovery/installation lifecycle or autonomous independent subagent pool. Do not bolt on a second orchestration layer. |

## The actual architecture

```text
Studio / Chat
    |
    v
Worker Operator (worker-api.mjs)
    |-- xAI model adapter
    |-- one ToolRegistry
    |     |-- project/workspace + terminal/build
    |     |-- web + Browser Run
    |     |-- game/product/asset tools
    |     |-- mission plan + mission execute
    |
    v
NyaNinja Runtime (runtime.mjs)
    |-- one RunJournal + idempotency
    |-- agent loop + mission memory + checkpoints
    |-- committed Mission DAG (when explicitly used)
    |
    +--> project Durable Object / SQLite stores
    |      journal, mission events, checkpoints, task leases,
    |      workspace revisions, project assets, owner permits
    |
    +--> isolated Linux execution computer + Browser Run
    |
    +--> optional Runner Bridge worker (separate execution path)
    |
    v
Receipts / artifact hashes / browser observations / independent verifier
```

The graph above is the target of the current code composition, not a guarantee that every optional binding is configured in every environment.

## Highest-impact gaps, in order

1. **Close the same-Mission evidence lifecycle.** Ensure every model step, tool call, receipt, task state, checkpoint, build artifact, Browser Run observation and verifier result is correlated to the same Mission/run and recoverable from the durable event stream. Do this in the existing project Durable Object; do not add another journal or queue.
2. **Make planning and execution one adaptive loop.** For substantial work, the Operator should compile a capability-bounded plan, execute useful tasks through the same ToolRegistry, inspect results, revise the plan when evidence changes and resume safely. Keep simple conversational turns lightweight. A plan commit must never be confused with execution.
3. **Prove the independent runner path.** Connect/deploy one Runner Bridge worker, prove claim → immutable snapshot → heartbeat → isolated execution → result receipt → independent verification, and test lease expiry/duplicate delivery. Until then label the runner implemented but not operationally proven.
4. **Strengthen general project verification.** Add a project-adaptive launch/test contract, browser input traces and network/runtime observations, then independent holdout tests. Support more than the current npm/standalone build profiles without executing model-invented shell commands in the Worker.
5. **Unify repair with mission evidence.** Feed concrete build/browser/test failures into the existing Repair Agent, bind candidate changes to an immutable workspace revision, run frozen tests in a fresh sandbox, independently verify and only then allow an owner-authorized promotion. Preserve `unknown`, `not_run`, failed and cancelled as distinct states.
6. **Expand project capabilities through adapters, not special cases.** Add language/framework support and reusable skills only when discovered project evidence requires them. Capability profiles and schemas remain data/configuration; do not hardcode project names or genre-specific execution routes.

## Operating rules for future changes

- One Operator, one canonical project context, one journal/evidence stream, one ToolRegistry and one mission/task lifecycle.
- Discover actual project capabilities from manifests, source, CI and runtime observations; discovered commands are candidates, never permission to execute.
- A model plan cannot grant itself tools, permissions, risk level or approval.
- Candidate generation and evaluation stay separate. Verifiers are read-only and cannot silently become the executor.
- A successful tool call, file write, source scan, build, screenshot or fixture test proves only its own layer.
- Keep exact artifact digests, workspace revisions, event sequence and receipt correlation.
- Unknown outcomes are not retried blindly; `not_run` is never `passed`.
- Treat deployment and publication as separate owner-authorized boundaries.
- When the evidence changes, update this map from real call paths and tests; never upgrade maturity because a module or document was added.


## Bot orchestration status

The Bot Profile → Mission Task path now uses the existing Operator, task graph, task store, cost ledger and journal:

- Trusted automatic worker selection is exact-version and least-privilege; inactive profile versions are not eligible for new plans.
- Per-bot concurrency is enforced both by the scheduler and by atomic task claims. Per-task execution and output limits are enforced before a result can be accepted.
- The existing Mission cost ledger accounts for both total Mission spend and each bot version's reserved/actual model spend. Model-using worker adapters must use the scoped budget passed in execution context.
- Bot-to-bot handoff is a verified dependency edge, not chat. The recipient receives explicitly mapped values and a digest-bound provenance envelope; the journal and Mission event stream retain the source evidence digest and optional source receipt hash.
- This does not create independent persistent model sessions for every bot. The Operator still owns planning, authorization, scheduling, memory and verification boundaries.

The remaining engineering gate is an end-to-end live Mission proof that exercises automatic selection, per-bot budget exhaustion, concurrent claims, verifier rejection, handoff replay and restart recovery under the deployed Worker configuration.
