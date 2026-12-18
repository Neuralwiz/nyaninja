# NyaNinja current-state audit — historical snapshot

> **Snapshot, not live status.** This audit reflects the repository state after the 2026-12-04 content-addressed build-artifact, live-stream and execution-reliability updates. It is retained as historical engineering context and must not be used to assert what is connected, passing or deployed on today's `main`. Re-check current source, exact-head CI and production evidence before relying on any row below.

Audit base: `main` after the 2026-12-04 updates. This document separates code-level integration, CI evidence and production deployment; none of those states should be conflated.

## What is connected in the Worker-backed product path

| Capability | Code path | Actual boundary |
|---|---|---|
| xAI chat | POST /api/chat → XAI Responses API → core runAgent | Live model adapter at the Worker boundary; production deployment is not established by repository tests |
| Web search | Optional search_web tool → xAI web_search | Enabled per chat request; source URLs are returned to Studio |
| Screenshot input | Bounded data URL → Responses API image input | One image per request; image analysis is not an independent gameplay verifier |
| Operator journal and idempotency | createProjectNyaNinjaRuntime → project Durable Object | Durable only when signing/configuration and DO bindings are present; otherwise chat deliberately uses ephemeral runtime |
| Project workspace | workspace_* tools → project-scoped Durable Object | Hash-checked writes, immutable file versions, revisions and snapshot; no binary asset pipeline |
| Source preview | `/v1/projects/{id}/preview` and `preview-file` routes | Sandboxed HTML/JS preview from durable source files; distinct from compiled output |
| Compiled artifact preview | Signed `/v1/projects/{id}/artifacts/{digest}/{token}/{path}` route | Serves only files in a project-scoped content-addressed build manifest; short-lived HMAC capability is verified again inside the execution Durable Object |
| Visual feedback | Canvas bridge → screenshot → bounded chat review | Bridge runs inside project iframe; useful diagnostics, not trusted evidence or full-page capture |
| Runtime error feedback | iframe error/rejection messages → bounded review | Client-observed diagnostics; project content can spoof its own postMessage signals |
| Stream integrity | SSE id, monotonic seq and occurredAt; in-chat activity projection | Selected model, tool, workspace, build and repair status events are mirrored into a bounded live engineering timeline; per-response ordering and gap detection only, with no durable event replay or resume cursor |
| Answer truth policy | Agent receipts → receipt-aware chat answer policy | Workspace receipts support file-change claims; structured build receipts support build/test/artifact claims; automatic compiled-artifact Browser Run evidence or completed manual Browser Run receipts support inspection claims. None alone proves gameplay, independent verification or deployment |
| **Cost ceiling (new)** | `src/core/cost-reservation.mjs` | Server-authoritative micro-USD reservation before every xAI call, reconciliation against actual usage, hard ceiling that aborts the run with a structured receipt before further spend. Journaled into RunJournal as `type: cost` events. Studio display is no longer the only boundary. |

The durable project path is conditional. The Worker must have the expected xAI key, receipt-signing configuration and project Durable Object binding. Without durable configuration, the chat can answer but does not expose project mutation tools.

## Ninja build-engine integration (new, partial)

| Capability | Code path | Actual boundary |
|---|---|---|
| Structured project build | `src/build/ninja-build-plan.mjs` → `project_build` ToolRegistry capability → existing NyaNinjaExecutionAgent container | Reads an immutable project snapshot, compiles a deterministic npm build/test/typecheck plan, executes fixed npm entry points and detects source mutation |
| Build evidence | Same run's ToolRegistry receipt plus plan digest and workspace revision | Distinguishes build/test/typecheck command results; does not capture binary artifacts or prove browser/gameplay behavior |
| Ninja engine reuse | Adapted principles from Ninja filewise/coding/build modules | No verbatim import of Ninja's Operator-bound modules; NyaNinja remains the only Operator for this product |
| NinjaBuild reuse | Local workflow ideas only | Not a cloud runner: its current device bridge has no task polling or task execution |

The adapter intentionally does not install dependencies, support pnpm/yarn/bun, publish a production release or replace the separate Runner Bridge. The artifact store is a bounded runtime-output store, not a general binary asset vault. See [Ninja build integration](ninja-build-integration.md).

## Reusable engineering foundations

| Capability | Reusable implementation | Current proof/boundary |
|---|---|---|
| Agent loop | src/core/agent-loop.mjs, ToolRegistry, policy adapters | Tested think/tool/receipt/continue loop; model calls, retry backoff and tool execution are bounded by the remaining run deadline, with uncertain timed-out tool outcomes retained as unknown |
| Live run lifetime | `src/core/chat-live-run.mjs` | Explicit owner POST starts one Durable-Object-owned stream; a persisted 10-minute default wall-clock deadline is enforced by the watchdog, which cancels the upstream stream and records `timed_out`; an expired run is never silently restarted |
| **Provider spend control (upgraded)** | `src/core/durable-object-mission-cost-budget-store.mjs` + xAI Responses adapter | Project Durable Object stores per-Mission reservations atomically. Both primary chat and SubNinja model calls reserve before each provider request and reconcile provider/token cost afterward. Unknown transport/stream outcomes retain the reservation and are conservatively charged on expiry. Default ceiling is USD 5 per Mission; `MISSION_MODEL_COST_BUDGET_USD` configures it. This is code-level enforcement when the project coordinator exposes the durable budget methods; production deployment/configuration still requires live verification. |
| Durable journal | Durable Object journal and idempotency stores | Project runtime can bind both to the same DO when configured |
| Mission lifecycle | mission-state reducer, Mission Task Scheduler, Commander bridge and durable mission store | Durable chat persists turns and responses. With operator-owned capability, executor and read-only verifier bindings configured, chat commits and dispatches the immutable DAG through the same ToolRegistry and durable task store; bounded, idempotent task transitions are now appended to the canonical Mission event stream, while raw results and signed Runner receipts remain in their authoritative stores |
| Runner control plane | Runner Bridge, durable store, task-claim correlation and authenticated Worker routes | Queue, leases, workspace snapshots, signed receipts, heartbeat renewal and crash-recoverable Mission settlement exist; the Linux/Bubblewrap runner agent is available, but a continuously provisioned production worker is not confirmed |
| Chat execution computer | Project-scoped NyaNinjaExecutionAgent + Cloudflare Linux container | Connected to the chat Operator for terminal/build execution and Browser Run; it is not the independent Runner Bridge worker or an independent verifier |
| Model-driven repair | Repair Agent, candidate selector, failure intelligence, Change Capsule | Candidate generation/evaluation seam exists; ordinary chat does not dispatch it automatically |
| Sandbox executor | Bubblewrap executor | Real Linux isolation is exercised in CI; not a Worker-side arbitrary project build service |
| Browser verification | `project_build` → signed compiled-artifact preview → automatic persistent Cloudflare Browser Run; separate Playwright adapters remain | Each captured HTML build is automatically opened and returns screenshot, DOM/canvas/image summary and page/console/resource errors to the same agent turn; input trace, network status, replay digest and authoritative gameplay proof are still missing |
| Game Skeptic | Skeptic and ratchet modules | Evidence assessment and fixture proof integration; not fed authoritative runtime evidence from chat previews |
| Reality Vision | Visual evidence, runtime capture and X-Ray modules | Reusable contracts/analysis modules; no complete connected game renderer and live capture product pipeline |
| Video intelligence | Frame manifest, sampling and analysis modules | Analysis core and adapter boundary; full persistent live media pipeline remains incomplete |
| Proof Protocol | Signed proof bundle, verification and evidence schemas | Portable proof machinery exists; not yet the mandatory gate for every generated-project promotion |

## Critical missing connections

1. **Project ownership and private access.** Studio project IDs are browser-generated identifiers, not authentication. Current preview routes do not establish an authenticated multi-user ownership boundary. This must be solved before treating projects as private or handling confidential source.
2. **Mission-owned chat lifecycle.** Chat creates or continues a mission in the existing project Durable Object and persists turns and final responses. Commander plan commit and task-graph dispatch are conditionally connected in chat when server-owned capability, executor and independent-verifier bindings are configured. Bounded task transitions now join the canonical Mission event stream with immutable plan/task/claim correlation. Continue by linking signed Runner receipts and complete evidence summaries to those transitions, and by making continuation/recovery independent of the original HTTP request. The visible chat history remains a projection of durable Mission events.
3. **Independent Runner Bridge worker.** Runner Bridge has a durable queue, immutable Mission-task correlation, task-lease renewal and crash-recoverable settlement from independent verification. The Linux/Bubblewrap runner agent and authenticated claim/result APIs exist, but no continuously provisioned production runner is confirmed as connected to this queue. The chat's project-scoped Linux container executes the structured npm build path; do not conflate it with the independent Runner worker.
4. **General build and runtime contract.** A first npm-only allowlisted plan and bounded artifact store now exist. Still missing are explicit dependency installation/lockfile policy, broader build profiles, resource/network profiles and a deterministic launch contract beyond static HTML output. Do not execute arbitrary model-selected shell commands in the Worker.
5. **Authoritative gameplay verification.** The basic Browser Run is now automatic and bound to the exact captured artifact; it records screenshot, DOM, canvas/image state and page/console/resource errors. Extend it with viewport, network status, input trace, deterministic replay and independent Playwright/Skeptic verification. A clean render inspection is not gameplay proof.
6. **Same-Operator repair loop.** Feed real runner diagnostics into the existing Repair Agent, apply candidate edits to an isolated revision, rerun frozen tests in a fresh environment, and promote only with independent verification. Preserve unknown, not_run, failed and cancelled as distinct outcomes.
7. **Binary asset production.** The bounded build-output store can preserve generated runtime binaries, but the workspace still does not have a dedicated authoring/ingestion pipeline for images, spritesheets, animation frames, audio and 3D assets.
8. **Publication and rollback.** There is no verified end-to-end project publication path with Git/object CAS, post-promotion verification and exact rollback.
9. **Wire cost ceiling into live model adapter.** `cost-reservation.mjs` exists and journals. Next: call `reserveOrAbort` in the xAI model adapter before every Responses request, and `reconcile` on the usage receipt. Until then the ceiling is available but not enforced on the hot path.

## Security and truth constraints

- Keep Operator, runner and verifier credentials separate. The receipt-signing key stays in the Durable Object trust boundary.
- Do not let a candidate modify its evaluator, proof policy or verifier.
- Preview CSP and sandboxing reduce browser capabilities but do not make iframe-originated messages trustworthy.
- Do not expose private project files solely by knowing a project identifier.
- A successful file-write receipt proves a file mutation, not that the generated game works.
- A successful fixture proof proves the fixture scenario, not arbitrary generated projects.
- A successful Worker dry-run or health response is not a production deployment or runner-readiness proof.
- Cost ceiling is now a first-class policy. A run that hits the ceiling must abort with a receipt; it must never continue silently.

## Recommended implementation order

1. Establish authenticated project ownership and private project/preview access.
2. Make chat history and execution lifecycle durable through the existing Mission Store and RunJournal, with sequence/replay and checkpoint reconciliation.
3. Connect one real runner to the existing Runner Bridge and project snapshot contract.
4. Extend the automatic compiled-artifact Browser Run receipt with viewport, network, input trace and replay; then connect independent Playwright/Skeptic gameplay verification.
5. Feed those receipts into the existing Game Skeptic and Repair Agent; require clean independent reruns before promotion.
6. Add binary asset storage and a unified asset-to-build binding.
7. Finish Studio polish only against real mission/runner/evidence events.
8. Validate the durable Mission cost ceiling in the deployed Worker, including concurrent runs, reservation expiry and provider-reported usage; do not treat code-level CI as production proof.

Every unexercised stage remains not_run. Never promote a status from planned to running or verified merely because a model emitted text or a queue accepted a job.

## xAI capability inventory (2026-12-04)

### Connected today

- **Grok 4.7 Responses API** through `src/repair/xai-responses-model.mjs`, including streamed text, function calls, screenshot/image input and bounded model retries.
- **Web Search** through the local `search_web` capability. The tool makes a separate xAI Responses request with `web_search`; it is not currently enabled as a native server-side tool on every main model request.
- **Image understanding** for screenshots supplied to the chat. This is input analysis, not image generation or a connected game-asset production pipeline.

### Available in the xAI platform but not wired into NyaNinja

- **X Search** (`x_search`) for public posts, profiles and threads.
- **Code Execution** (`code_execution` / `code_interpreter`). This should remain supplementary: the persistent Cloudflare Linux execution agent is the authoritative computer for project edits, builds and tests.
- **Image Generation** (`image_generation`) and the separate Grok Imagine image API, including `grok-imagine-image-2.0`.
- **Video generation/editing** through Grok Imagine video models.
- **Attachment and collection search** (`attachment_search`, `collections_search` / `file_search`).
- **Search-result image/video understanding** (`view_image`, `view_x_video`) and optional image search in Web Search.
- **Remote MCP tools**, which could extend the typed capability registry without hardcoding every integration.
- **Responses context compaction** and **WebSocket Responses mode**.

The official xAI pricing page lists the broader server-side tool family as usable in Responses API, while the current Responses REST reference describes the supported tool list more narrowly as functions and web search. Treat this as a documentation/availability mismatch: probe each capability against the actual API account and model before enabling it in production. Do not infer availability from a pricing table alone.

### Priority integration order

1. **Imagine → Asset Studio → binary asset store.** This is the highest-value missing xAI capability for NyaNinja's game-creation direction. Generated images must become project-owned binary artifacts with format/dimension checks, content hashes, prompt/model receipts, durable versions and build bindings. Never rely on expiring external image URLs as the project's asset source. Put per-run image count, resolution and spend ceilings in policy.
2. **Context compaction for long agent runs.** The current loop accumulates messages and bounded tool outputs; it does not yet compact long conversations through xAI's compaction endpoint. Add compaction before the context becomes unsafe, preserving mission state, decisions, file hashes, receipts, pending approvals and unknown tool outcomes. The provider's compacted conversation must never replace NyaNinja's own journal.
3. **X Search as an opt-in research capability.** Useful for current public sentiment and developer/community research, but it should be source-attributed and budgeted per returned post/profile.
4. **Remote MCP through the existing ToolRegistry.** Require typed schemas, explicit capability/effect declarations, per-tool timeouts, redacted receipts and the same approval policy as built-in tools.
5. **WebSocket Responses mode after the current SSE protocol is stable.** Evaluate for lower latency on tool-heavy runs; preserve the same event sequence, cancellation, timeout, receipt and reconnect semantics.

Do not replace the persistent Linux terminal with ephemeral provider code execution. Do not treat generated concept video as deterministic sprite animation or gameplay evidence.

## Browser Run capture hardening (2026-12-05)

The compiled-artifact Browser Run now handles the supported nested CDP screenshot result envelopes, retains a bounded screenshot-capture diagnostic when no image is returned, and separates the Cloudflare-injected `static.cloudflareinsights.com/beacon.min.js` telemetry request from project-owned resource failures. A missing screenshot remains `inconclusive`; project page, console, resource and failed-image errors remain blocking.

Regression coverage was added for platform telemetry classification and missing screenshot diagnostics. Commit `19341d4213f2b7c2dca7d9f09ff01fbc04971a25` passed the full GitHub CI job, including unit tests, real Bubblewrap integration, repair acceptance, source syntax and Wrangler bundle validation. The production health smoke also confirmed the deployed Worker version tag exactly matched that commit (HTTP 200). The production chat-to-artifact Browser Run E2E is separately gated and must be run before claiming that this particular screenshot repair is live-verified.

## Mission model spend control (connected in code)

The project Durable Object owns a separate per-Mission model-cost ledger. The primary xAI chat model and SubNinja review model share the same ledger and reserve a bounded USD 0.15 estimate before every Responses API request, including a provider-parameter fallback retry. Provider-reported cost is preferred; token-derived estimates are used when available; missing usage is conservatively charged at the reservation amount. Transport or incomplete-stream outcomes leave the reservation open, and expiry charges the reservation as unknown rather than refunding a possibly billed call. The default ceiling is USD 5 per Mission and can be configured with `MISSION_MODEL_COST_BUDGET_USD`.

A ceiling rejection happens before the provider request. A successful provider response is not returned to the agent until its reservation has been settled. This ledger is separate from the game-asset budget. It is implemented and CI-testable; live production configuration and deployed behavior still require verification.

## Commander dispatch boundary (conditionally connected)

The mission DAG compiler, SQLite task leases, bounded scheduler, project-runtime task-store adapter and authenticated task-state read model are implemented. When a project is durable/owned and the trusted capability-profile, executor-binding and separate read-only verifier-binding configuration is present, the chat Commander can compile and commit a plan, then execute that immutable plan through the same Operator runtime, registry dispatcher, durable task store and verifier. Task lifecycle transitions are projected into the canonical Mission event stream, approval identity is durable, and Runner settlement reconciliation is alarm-driven.

This is a conditional request-scoped execution path, not a general continuously running background dispatcher. It does not prove that a production Runner worker is provisioned, that every task is delegated to Runner, or that the live browser/model process survives Worker termination. The standalone mission execution control route records lifecycle state; it is not itself a dispatcher. Bounded Runner result/receipt digests and independent-verifier identity/evidence summaries are now projected into idempotent Mission task-activity events after exact claim settlement; the full signed receipt bytes and lower-level tool evidence remain in their authoritative Runner/journal stores. Detached continuation and end-to-end cancellation/resume across active runner processes remain open. Never report a queue acceptance, task status read, or conditional Commander invocation as proof of production execution.

## Commander task-state read model (2026-12-05)

The authenticated Operator API now exposes `GET /v1/projects/{projectId}/missions/{missionId}/tasks`. It reads the committed, digest-bound plan and task lease states from the same project Durable Object, derives readiness from verified dependency states, and returns bounded task metadata plus verification summaries. Raw task result payloads are deliberately excluded from this status response.

This closes the task-status read path for Studio/Commander consumers; this GET endpoint itself does not dispatch work. The separate `mission.execution_started` control route still records a lifecycle event only; actual task dispatch enters through the conditionally configured Commander chat tool. The independent Runner Bridge worker, detached background continuation, fully projected task evidence, and end-to-end cancellation/resume across active runner processes remain open. Never interpret a task status read endpoint as proof that tasks were executed.
