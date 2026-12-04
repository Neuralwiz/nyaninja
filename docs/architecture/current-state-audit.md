# NyaNinja current-state audit

Audit base: main at 10830695b0b43bbe6d77bdda9df67ab15095a08f (2026-12-04), before the content-addressed build-artifact follow-up in `feat/content-addressed-build-artifacts`. This audit is being refreshed with that follow-up below. This document separates code-level integration, CI evidence and production deployment; none of those states should be conflated.

## What is connected in the Worker-backed product path

| Capability | Code path | Actual boundary |
|---|---|---|
| xAI chat | POST /api/chat → XAI Responses API → core runAgent | Live model adapter at the Worker boundary; production deployment is not established by repository tests |
| Web search | Optional search_web tool → xAI web_search | Enabled per chat request; source URLs are returned to Studio |
| Screenshot input | Bounded data URL → Responses API image input | One image per request; image analysis is not an independent gameplay verifier |
| Operator journal and idempotency | createProjectNyaNinjaRuntime → project Durable Object | Durable only when signing/configuration and DO bindings are present; otherwise chat deliberately uses ephemeral runtime |
| Project workspace | workspace_* tools → project-scoped Durable Object | Hash-checked writes, immutable file versions, revisions and snapshot; no binary asset pipeline |
| Source preview | `/v1/projects/{id}/preview` and `preview-file` routes | Sandboxed HTML/JS preview from durable source files; distinct from compiled output |\n| Compiled artifact preview | Signed `/v1/projects/{id}/artifacts/{digest}/{token}/{path}` route | Serves only files in a project-scoped content-addressed build manifest; short-lived HMAC capability is verified again inside the execution Durable Object |
| Visual feedback | Canvas bridge → screenshot → bounded chat review | Bridge runs inside project iframe; useful diagnostics, not trusted evidence or full-page capture |
| Runtime error feedback | iframe error/rejection messages → bounded review | Client-observed diagnostics; project content can spoof its own postMessage signals |
| Stream integrity | SSE id, monotonic seq and occurredAt; in-chat activity projection | Selected model, tool, workspace, build and repair status events are mirrored into a bounded live engineering timeline; per-response ordering and gap detection only, with no durable event replay or resume cursor |
| Answer truth policy | Agent receipts → receipt-aware chat answer policy | Workspace receipts support file-change claims; structured build receipts support build/test/artifact claims; automatic compiled-artifact Browser Run evidence or completed manual Browser Run receipts support inspection claims. None alone proves gameplay, independent verification or deployment |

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
| Durable journal | Durable Object journal and idempotency stores | Project runtime can bind both to the same DO when configured |
| Mission lifecycle | mission-state reducer, mission-task-graph and durable mission store | Authenticated mission API and SQLite event/projection storage exist; durable chat creates/continues a mission, persists user turns and final assistant responses, and reconstructs prior text context from the event log; tool receipts, per-run lifecycle, plan/task execution and checkpoints are not yet projected |
| Runner control plane | Runner Bridge, durable store and authenticated Worker routes | Queue, leases, role separation, heartbeat, result and verifier endpoints; no independent Runner Bridge worker is connected to that queue |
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
2. **Mission-owned chat lifecycle.** Chat now creates or continues a mission in the existing project Durable Object, records initial goals and follow-up messages, persists final assistant responses, and reconstructs prior text context from the event log. Tool receipts, per-run lifecycle, plan/task execution and checkpoint/evidence linkage are not yet fully projected into Mission events. The visible chat history remains in browser memory. Complete this same lifecycle connection without creating another queue or registry.
3. **Independent Runner Bridge worker.** Runner Bridge has a control-plane API and durable queue, but no independent runner that claims its jobs and returns independently signed execution results. The chat's project-scoped Linux container is connected to the Operator and already executes the structured npm build path; do not conflate these two paths.
4. **General build and runtime contract.** A first npm-only allowlisted plan and bounded artifact store now exist. Still missing are explicit dependency installation/lockfile policy, broader build profiles, resource/network profiles and a deterministic launch contract beyond static HTML output. Do not execute arbitrary model-selected shell commands in the Worker.
5. **Authoritative gameplay verification.** The basic Browser Run is now automatic and bound to the exact captured artifact; it records screenshot, DOM, canvas/image state and page/console/resource errors. Extend it with viewport, network status, input trace, deterministic replay and independent Playwright/Skeptic verification. A clean render inspection is not gameplay proof.
6. **Same-Operator repair loop.** Feed real runner diagnostics into the existing Repair Agent, apply candidate edits to an isolated revision, rerun frozen tests in a fresh environment, and promote only with independent verification. Preserve unknown, not_run, failed and cancelled as distinct outcomes.
7. **Binary asset production.** The bounded build-output store can preserve generated runtime binaries, but the workspace still does not have a dedicated authoring/ingestion pipeline for images, spritesheets, animation frames, audio and 3D assets.
8. **Publication and rollback.** There is no verified end-to-end project publication path with Git/object CAS, post-promotion verification and exact rollback.

## Security and truth constraints

- Keep Operator, runner and verifier credentials separate. The receipt-signing key stays in the Durable Object trust boundary.
- Do not let a candidate modify its evaluator, proof policy or verifier.
- Preview CSP and sandboxing reduce browser capabilities but do not make iframe-originated messages trustworthy.
- Do not expose private project files solely by knowing a project identifier.
- A successful file-write receipt proves a file mutation, not that the generated game works.
- A successful fixture proof proves the fixture scenario, not arbitrary generated projects.
- A successful Worker dry-run or health response is not a production deployment or runner-readiness proof.

## Recommended implementation order

1. Establish authenticated project ownership and private project/preview access.
2. Make chat history and execution lifecycle durable through the existing Mission Store and RunJournal, with sequence/replay and checkpoint reconciliation.
3. Connect one real runner to the existing Runner Bridge and project snapshot contract.
4. Extend the automatic compiled-artifact Browser Run receipt with viewport, network, input trace and replay; then connect independent Playwright/Skeptic gameplay verification.
5. Feed those receipts into the existing Game Skeptic and Repair Agent; require clean independent reruns before promotion.
6. Add binary asset storage and a unified asset-to-build binding.
7. Finish Studio polish only against real mission/runner/evidence events.

Every unexercised stage remains not_run. Never promote a status from planned to running or verified merely because a model emitted text or a queue accepted a job.
