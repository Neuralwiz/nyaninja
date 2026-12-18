# NyaNinja

The next-generation foundation for an autonomous creation and engineering system. Built around one Operator, policy-governed capabilities, durable project context, and source-bound evidence.

The repository now includes a Worker-backed xAI chat path, optional web search and screenshot input, a Durable Object-backed project workspace when configured, and a sandboxed HTML preview. The wider mission, runner, repair, browser-proof and reality modules are at different maturity levels; this README keeps those boundaries explicit rather than presenting the whole roadmap as finished.

**Production infrastructure:** [Canonical Cloudflare Worker](docs/operations/production-worker.md) records the one NyaNinja production Worker, its bindings, the separate legacy Ninja app boundary and safe deployment rules.\n\n**Engineering workflow:** [Fast, safe development and verification](docs/architecture/development-fast-lane.md) explains the direct-to-main workflow, proportional test tiers, CI queue controls and the staged `worker-api.mjs` modularization plan.


## Mission, research and collaboration direction

NyaNinja is being developed as a long-term autonomous engineering capability—not primarily as a SaaS product to sell. The initial research proving ground is game engineering: understand an unfamiliar project, observe real gameplay, diagnose and repair a reproducible problem, then independently verify the exact candidate artifact.

- [Runner Bridge operational contract](docs/architecture/runner-bridge-operations.md): exact control-plane/runner-process boundary, pairing, job lifecycle and production-readiness evidence.
- [Bot Studio and mobile agent experience](docs/architecture/bot-studio-mobile-experience.md): specialist Bot product model, current implementation boundary, app-like mobile UX and staged delivery.\n- [Mission, research and collaboration charter](docs/strategy/mission-and-collaboration-charter.md): north star, workstreams, evidence discipline, partner pathways, IP/safety and long-term stewardship.
- [Technical collaboration brief](docs/strategy/collaboration-brief.md): a permissioned, low-risk way for studios, researchers and independent engineers to challenge the system and review its evidence.
- [Autonomous Game Engineering Benchmark](docs/experiments/autonomous-game-engineering-benchmark.md): acceptance gates for controlled fixtures, unfamiliar external games and quality evolution.
- [Project Rescue capability](docs/product/project-rescue.md): the flagship real-project demonstration and its technical gates. It is not a promise that NyaNinja is launch-ready or a SaaS-first sales plan.

The current implementation and deployment boundaries below remain authoritative; strategic ambition does not upgrade a capability's maturity status.

## Chat, project workspace and preview (implemented at the Worker boundary)

- POST /api/chat streams Grok Responses API output as Server-Sent Events, accepts one bounded screenshot input, and can expose XAI web search when the request enables it.
- When durable configuration is available, the chat uses the same project-scoped Durable Object for workspace files, file revisions, RunJournal and tool idempotency. File mutations require the exact expected SHA-256 from the latest read/write.
- The Studio can load the saved index.html in a sandboxed iframe and resolve local text assets from the same project workspace. Canvas screenshots and browser runtime exceptions can trigger a bounded visual review turn.
- Chat SSE events carry monotonic per-response sequence IDs and timestamps. The client rejects gaps; this is stream-integrity detection, not durable replay or reconnect/resume.
- Answer claims are checked against successful workspace mutation receipts. A file-write receipt does not prove a build, runtime, gameplay test, repair, verification or deployment.

Important boundaries: durable chat now creates/continues a Mission, persists user turns and final assistant responses, and rebuilds prior text context from that event log. The browser still renders a transient in-memory view; tool receipts, per-run lifecycle, plan/task execution and checkpoints are not yet fully projected into Mission events. The preview bridge runs inside project content and is diagnostic rather than trusted verification evidence; preview access is not yet a complete authenticated multi-user project boundary; and arbitrary chat projects still have no connected general build runner or Playwright gameplay runner. Do not store secrets in project files or treat a preview screenshot as a proof receipt.

## Web agent: research and browser (implemented)

One Operator, two complementary paths over the same receipts and source list:

- **Research path (HTTP).** `search_web` returns a summary plus a ranked list of the most relevant result URLs. `web_read` then reads a public page directly: full main text with headings, lists, tables, code and absolute links; title, site, publish date and canonical URL; pagination with `offset`/`nextOffset` and a `find` focus mode for long documents. Several pages can be read in parallel per step, and a per-run cache makes paging free.
- **Browser path (Browser Run).** `browser_snapshot` observes, `browser_act` performs one verified action, `browser_read` returns the full rendered text of the active tab (JavaScript pages, pages behind an owner-completed `browser_handoff` login), and consequential actions pause for owner approval.
- **Safety below the model.** `web_read` only fetches public http(s) URLs on default ports: credentials in URLs, private/loopback/link-local/CGNAT/metadata addresses (IPv4, IPv6, mapped and integer forms) and NyaNinja's own hosts are refused, every redirect hop is re-validated, responses are capped at 3 MiB and 15 s, and only text content types are read. The `web.read` capability is granted explicitly. Page text reaches the model only inside an untrusted-content fence; receipts keep URL, HTTP status and a SHA-256 of the extracted text, never the text itself.
- **Real parallelism.** Tools may declare `concurrency: 'parallel'`; the registry only allows it for `risk: 'read'`. Within one step the loop authorizes and marks each call started in order, lets parallel reads run concurrently, and writes their receipts one at a time as they settle, so the hash-chained journal stays intact. Any non-parallel call (writes, builds, all browser steps, approvals) first waits for every in-flight read. `search_web`, `x_search` and `web_read` are parallel; browser tools share one session and stay serial. Cancellation settles every in-flight read with a terminal receipt.
- **X search.** `x_search` uses xAI's X search for real-time posts and threads, returned as claims to verify against primary sources.
- **Truthful answers.** Read pages are streamed to Studio as cited sources. The done event carries `sourcesRead` (every page actually read via `web_read`/`browser_read`, deduplicated, max 40, never search hits), shown folded as "Lästa källor (N)"; answers over 2 500 characters offer "Ladda ner rapport (.md)" with the answer and source list. The answer-truth fallback lists the sources actually read.

### Source-checked answers (adapted from Planka's fact guard)

After a run that read or searched the web, the answer is checked by code against the run's own evidence (`src/core/source-check.mjs`): every price or amount, number with a unit, percentage, year, calendar date and quotation must occur in the text of pages actually read (`web_read`, `browser_read`, including the page's structured data) or, at a lower level, in search results; every link must be a page that was read, a search result or a URL from the owner's message. Unbacked sentences go back to the model as `UNBACKED_FACT` / `QUOTE_NOT_ON_READ_PAGE` / `LINK_NOT_READ` violations for one repair turn; whatever is still unbacked is removed and the answer says so. The done event carries `sourceCheck` (facts checked, backed on read pages, search-only, verbatim quotes, removed), shown in Studio as "Källgranskat · …". Answers that did not use web tools are not affected.

`web_read` and `browser_read` also return **structured data the page publishes about itself** (JSON-LD and `itemprop` price): product price, currency and availability, publish and modified dates, authors, ratings, software versions and event dates, copied exactly and never inferred.

### Long missions (80–100 steps)

Chat runs enable mission working memory (`src/core/mission-memory.mjs`, opt-in `missionMemory` in `runAgent`), adapted from Serpent's Mission Core:

- **`update_plan`** is loop-native and free (no tool budget): up to 30 plan steps (pending / in_progress / done / blocked / skipped, one in progress), up to 40 findings that may only cite receipt ids that exist, a next step and a goal. Every update is journaled (`kind: mission`) and streamed to Studio as a live checklist.
- **No early quit.** A final answer while steps are open is sent back (at most twice) to continue or mark them blocked/skipped. If steps are still open after that, the answer ends with a visible "Återstående plan", which the next turn's history carries, so "fortsätt" resumes from there.
- **Stall guard.** 3 steps in a row without a successful tool result → change-approach notice with the plan; 6 → tools are withdrawn and the agent must answer with what is established and what blocks it.
- **Context rebase.** When the transcript exceeds `maxContextChars` (240 000 by default) it is replaced by the owner messages, a mission brief (goal, plan, findings, progress and a digest of the last 60 receipts with ids) and the last step's bounded tool results. A `context` receipt records it; tool-call pairing is preserved.
- **Budget notes** at 10 steps left and under 15% run time; the final step withdraws tools and asks for an honest answer.
- Chat budget for ordinary requests: 100 steps, 300 tool calls, 20 minutes (quick arcade games keep 36 / 56 / 5 minutes). The Worker CPU limit (`cpu_ms` 30 000) is unchanged; model and network waits do not count against it.

Ideas adopted from Serpent's Mission Core: research method, sources-read list, report download, X search, working memory, stall and early-quit guards, context rebase.

Live verification of these tools in production is `not_run` while the xAI account has no credits; run the *Live production E2E* workflow after topping up.

## Immutable project-to-runner handoff (implemented contract)

- The project Durable Object can freeze the current workspace revision into a content-addressed execution snapshot. The manifest binds every path, file SHA-256, byte size and file version to one revision; the snapshot reads immutable blobs, so later edits cannot silently change the input to an already queued job.
- The authenticated operator job endpoint accepts `captureWorkspaceSnapshot: true`, captures the snapshot, and attaches its ID, revision and manifest digest to the Runner Bridge job.
- A claimed runner can retrieve the exact snapshot only through its authenticated runner identity plus its unexpired, job-scoped lease. The API returns the pinned file contents; it never exposes snapshots to an unauthenticated caller.
- Runner results must echo the exact workspace manifest digest. The signed runner receipt binds that digest alongside the repository commit and evaluator digest. A different project revision cannot be reported as the input that was executed.
- Snapshot transfer is bounded to 4 MiB and uses the existing immutable workspace blobs and existing per-project Durable Object; no second project store or job queue was introduced.

## Verified runner workspace materialization (implemented utility)

- `src/runner/workspace-snapshot.mjs` validates the snapshot schema, deterministic manifest digest and snapshot ID before creating any files.
- Every file is checked against its declared UTF-8 byte length and SHA-256. Paths are normalized; traversal, sensitive paths, duplicate paths and case-folding collisions are rejected.
- Files are created exclusively in a fresh private temporary directory with restrictive permissions. Symlinks and special files are rejected during the post-write inventory check; partial workspaces are removed on failure.
- The returned handle exposes the pinned snapshot identity and an explicit cleanup method. The caller must invoke cleanup in a `finally` block.

This materialization primitive is now consumed by `src/runner/runner-agent.mjs`: the runner claims a lease, fetches the exact pinned snapshot, verifies and materializes it, invokes the pinned evaluator through the Bubblewrap executor, and submits a receipt-bound execution result. The process is executable and covered by CI, but it is not yet provisioned as a persistent production runner.

The current runner executes the declared evaluator against a read-only snapshot. It records the input snapshot digest and log digest separately; it deliberately reports `artifactDigest: null` because it does not yet produce a candidate build/repair artifact. A successful evaluator run is not an independent verification, gameplay test, promotion or deployment.

## Structured Ninja build adapter (implemented first slice)

The chat registers `project_build` when the durable project coordinator and isolated execution computer are available. It compiles a deterministic npm build/test/typecheck plan from the exact project snapshot, executes only fixed npm entry points in the existing NyaNinja execution container, and checks that source files were not mutated by build commands. Its plan digest binds the workspace contents.

The adapter does not install dependencies, capture binary artifacts, or prove browser/gameplay behavior. It does not replace the Runner Bridge or create another Operator/job store. See [Ninja build integration](docs/architecture/ninja-build-integration.md).

## Agent-loop foundation (implemented)

- Provider-neutral `runAgent`: think → typed tool call → execution → receipt → continue.
- Explicit tool registry; tools are exposed to the model only when registered for the run.
- Mandatory authorization and answer-truth adapters; external-risk tools are held for owner approval, never executed by this loop.
- Per-run step/call/time/input limits, deterministic idempotency keys, and timeout outcomes recorded as `unknown` to prevent blind replay.
- Append-only, sequence-numbered SHA-256 RunJournal with hydration and chain verification. The in-memory adapter remains the local/test default; `createProjectNyaNinjaRuntime` composes the journal and tool-call idempotency over the same project Durable Object's SQLite-backed storage. Tool calls use atomic create, execution identity and bounded leases: an unexpired lease is `in_progress`, an expired `started` record becomes durable `unknown`, and neither state is blindly replayed. Completed calls remain duplicates across runtime restarts.

This is a Worker-backed chat agent at the code level, not proof of a deployed production service. When XAI_API_KEY, RECEIPT_SIGNING_KEY_CONFIGURED, the project Durable Object binding and the required signing configuration are present, /api/chat uses Grok through the Responses API and composes the Operator journal, idempotency and project-file tools over the same project Durable Object. Without that durable configuration, the route deliberately falls back to an ephemeral runtime without project-file tools. The model-driven repair and Bubblewrap pipeline remains a separate proof/adapter path; it is not automatically invoked by ordinary chat requests.

## Durable chat-run audit linkage (implemented)

Each durable chat turn now appends agent-run start and completion events to the same project Mission stream used for user messages and assistant responses. Completion binds the run ID, terminal agent status, receipt count and SHA-256 digest of a bounded receipt identity/status summary. The Mission projection exposes the latest run summary without changing the mission's execution state. This is durable traceability of the chat agent run; it does not mark a project built, gameplay-tested or independently verified.

## Mission lifecycle foundation (implemented)

- Pure, deterministic mission projection reducer with strict state transitions.
- Optimistic version and monotonic sequence checks reject stale/concurrent events.
- User chat messages can be appended without changing or cancelling an active mission.
- Explicit input-satisfied and approval events; pausing while waiting cannot bypass those gates.
- Cancellation and ambiguous execution use separate states; ambiguous outcomes require reconciliation.
- `createDurableObjectMissionStore` atomically persists the event, sequence/version, idempotency record and mission projection in the existing per-project SQLite Durable Object. Authenticated Worker routes support mission creation, messages, understanding, plan commit and execution start.
- The Durable Object recompiles submitted plans against trusted `MISSION_CAPABILITY_PROFILES_JSON`; the normalized plan and its digest are persisted, and execution start must present the exact committed digest.
- `createProjectNyaNinjaRuntime` now binds RunJournal and agent tool idempotency to the same project Durable Object. Expired `started` tool records reconcile to `unknown`; unexpired leases remain `in_progress`; neither is replayed automatically.

These are code-level integrations with CI-backed storage/restart tests, not proof that the Worker/DO is deployed or that a live Commander uses them. Trusted capability profiles must be configured before plan commit can succeed. Durable task leases, task dispatch, specialist starts, approval-permit enforcement and full mission crash recovery remain unimplemented.

## Reality experiment foundation (implemented prototype)

- Seeded discrete arena with snapshot/restore, event traces and deterministic replay.
- Experiment 001 reproduces an oil-ignition exploit, minimizes it, evolves adversarial attacks from candidate failures, compares four candidates against frozen checks, then executes digest-verified promotion and rollback in a volatile reference store.
- The concrete arena adapter exposes world creation, actions, observations, scenarios and metrics through a versioned domain-neutral Adapter Contract v1. Core validates declaration shape and own-method presence only; it does not attest capability truth.

Run with `npm run experiment:001`. This is a toy discrete model—not a real physics engine or production game runtime. Promotion and rollback execute against a volatile reference store; durable storage, independent holdout execution, OS sandboxing and real project patching are not yet connected. See [Experiment 001](docs/experiments/experiment-001.md) for scope and limitations.

## Closed repair acceptance (v1 harness)

- A repository-owned vulnerable route-segment fixture reproduces a real path-segment validation bug.
- Three candidate patches are evaluated against a frozen verifier outside candidate workspaces: a correct fix, an insufficient fix, and a verifier-tampering attempt.
- Candidate execution uses a separate Node process with read-only permissions for the evaluator and candidate files; this is defense in depth for the controlled fixture, not a production sandbox.
- The winning fixture patch is promoted into a temporary target, independently rechecked, then a fault is injected and exact baseline bytes are restored and verified.
- CI creates and uploads a SHA-256-bound Change Capsule containing the baseline, patch/evaluator digests, candidate outcomes, promotion and rollback evidence.

Run with `npm run repair:acceptance`. This proves the acceptance plumbing only: candidate patches are deterministic fixtures, and promotion/rollback are confined to a temporary directory. It does not yet execute model-generated code, modify a real project checkout, promote a Git commit or deploy. See [Closed Repair Loop v1](docs/experiments/closed-repair-loop-v1.md).

## Model-driven repair orchestration (adapter seam)

- `runRepairAgent` separates model-visible `inspectPaths` from the complete bounded evaluator `workspacePaths`, binds exact edits to baseline file hashes, excludes secret/generated/binary inputs, and records executor failures as `unknown`.
- Candidates are selected only when the executor reports a completed passing run and the evaluator digest matches the frozen contract.
- The Change Capsule retains the exact proposed edits and file digests. Selection remains `candidate_selected_pending_review`; this module does not promote or deploy.
- There is deliberately no host-execution fallback. The model provider and production sandbox executor are adapter contracts, not connected services yet.

See [Model-driven repair agent](docs/architecture/repair-agent.md).

## Reality Vision evidence (v1 core)

- Four same-tick render passes: player RGB, physics/hitbox overlay, lighting, and AI/state overlay. Engine-specific rendering stays in adapters.
- Event-driven 2×3 contact sheets with two pre-event frames, the event frame and three post-event frames; original frame digests and timestamps are retained.
- Tick-bound telemetry for input, player motion/HP, renderer metrics and the nearest five enemies.
- Deterministic luminance/contrast, player/background separation and stuck-suspicion checks run before any VLM call.
- A reference-comparison contract requires a target anchor plus baseline/candidate captures from the same scene, camera, seed and viewport.

This is an evidence contract and pixel-analysis core, not yet a connected Three.js/Rapier renderer, browser capture pipeline, artifact store or VLM provider. Pixel thresholds are diagnostics, not universal aesthetic truth. See [Reality Vision](docs/architecture/reality-vision.md).

## Temporal Video Intelligence (implemented analysis core)

- Bounded deterministic sampling plans, decoded-RGBA frame hashing, temporal change measurements, coarse block-matching motion and heuristic scene-cut candidates.
- Findings bind to exact frame digests and distinguish observation from model hypothesis; raw video observations enter the existing Evidence Ledger as `not_run`, not as passed tests.
- Canonical frame manifests bind decoder-reported PTS, frame-byte hashes, byte lengths and explicit runtime-clock synchronization. A deterministic second-stage burst planner selects motion, freeze and near-black windows from verified analysis digests.

This is not yet a media decoder or live capture system: FFmpeg/Bubblewrap video decoding, persistent video artifacts, VLM semantic analysis and RuntimeStateGate/X-Ray fusion remain `not_run`. See [Temporal Video Intelligence](docs/architecture/temporal-video-intelligence.md) and [Video Adapter Boundary](docs/architecture/video-adapter-boundary.md).

## Evidence ledger foundation (implemented adapter)

- Typed evidence records append through the existing SHA-256 chained RunJournal; no second journal or sequence allocator is introduced.
- Optional HMAC-SHA256 binds evidence fields and digests to a caller-managed shared key. Unsigned or unverifiable evidence is never described as authenticated.
- Experiment 001 records its baseline, minimized counterexample, evolved adversarial traces, candidate artifact and promotion/rollback receipts through the same ledger.
- Experiment 001 now delta-debug minimizes the reproduced exploit sequence and reports whether a one-minimal counterexample was established.
- Integrity, shared-key MAC verification, semantic validity and evidence sufficiency are reported separately.

This is currently an in-memory integration. Durable Cloudflare storage, managed key custody/rotation, independent signer identity and release authorization are not implemented. See [Evidence Ledger](docs/security/evidence-ledger.md).

The current loop contract and Sovereign-derived engineering patterns are documented in [Closed-loop engineering](docs/architecture/closed-loop.md). The broader cross-repository research and proposed Reality-Closed-Loop Intelligence architecture are preserved in [Reality-Closed-Loop Intelligence](docs/architecture/reality-closed-loop-intelligence.md).

The implementation sequence, acceptance gates, current-state inventory and production-readiness criteria are documented in [Implementation roadmap](docs/architecture/implementation-roadmap.md).

The next repair-engine milestone—candidate ranking, Repair Episodes, failure fingerprints, scoped strategy memory and the Repair Gauntlet—is specified in [Repair Intelligence v1](docs/architecture/repair-intelligence.md).


## Model-generated self-repair proof

The Self-repair proof workflow runs NyaNinja's existing runRepairAgent with a real local Ollama coding model, executes the generated candidate in a network-isolated bubblewrap sandbox, re-verifies it in a separate fresh VM, then proves temporary Git compare-and-swap promotion and rollback. It is a narrow acceptance scenario—not a claim of general production autonomy. See docs/experiments/self-repair-proof.md.


## Cloudflare repair control plane

The existing Runner Bridge is now exposed through a standalone authenticated Cloudflare Worker and one SQLite-backed Durable Object per project. Operator, runner and verifier credentials are separate; runner identities are pre-provisioned; job leases remain one-job capabilities. This is the durable control plane, not a deployed execution runner. See [Repair Control Plane](docs/architecture/repair-control-plane.md) and [Runner Fabric](docs/architecture/runner-fabric.md).


## Architecture boundaries

- [Core–Adapter–Product Boundary](docs/architecture/core-adapter-product-boundary.md): one verification core for internal NyaNinja products and future external integrations.
- [Reality-Closed-Loop Intelligence](docs/architecture/reality-closed-loop-intelligence.md): state, critic, policy, evidence and adversarial-loop design.
- [Game Asset Production](docs/architecture/game-asset-production.md): the shared generation, raster processing, frame extraction, animation and browser-proof path.


## Verified mission task execution (implemented core + Durable Object adapter)

- `src/core/mission-task-scheduler.mjs` now executes a previously compiled, digest-verified mission DAG through explicit authorization, execution, verification and atomic task-store adapters.
- Independent tasks run concurrently only up to the plan's configured parallelism. The Durable Object adapter enforces that limit atomically across competing scheduler instances.
- A dependent task is unlocked only after its dependency has a completed result and an independent verifier returns `passed`.
- Missing, failed or unavailable verification never unlocks downstream work. The scheduler returns `needs_verification`, `awaiting_approval`, `in_progress`, `blocked`, `unknown` or `completed` as distinct outcomes.
- Each task claim is bound to project, mission, compiled plan digest and task ID. Claims use expiring leases and claim-owner compare-and-swap settlement.
- An expired lease or ambiguous execution is persisted as `unknown`; the scheduler will not blindly replay a possibly completed side effect.
- Task outputs are bounded to 64 KiB and bound to a SHA-256 digest. The same per-project SQLite Durable Object can host task state through `createDurableObjectMissionTaskStore`; no second project store or job queue is introduced.
- `createNyaNinjaRuntime` exposes the scheduler as an optional Operator capability through explicit task-store, authorization, executor and verifier adapters.
- `RepairCoordinator` now owns the Durable Object task store and exposes scoped get/claim/settle RPCs; `createProjectNyaNinjaRuntime` connects the Operator to that same project store through a remote adapter.

This is an executable orchestration core with a Durable Object storage adapter and a **conditional live Commander chat dispatch path**. When the project is durable/owned and `MISSION_CAPABILITY_PROFILES_JSON`, `MISSION_TOOL_BINDINGS_JSON` and `MISSION_TASK_VERIFIER_BINDINGS_JSON` are configured, the Worker exposes `mission_commit_plan` and `mission_execute_committed`; the latter dispatches the committed plan through the existing Operator runtime, trusted ToolRegistry bindings, durable task store and separately bound read-only verifier. Missing bindings keep these tools unavailable rather than falling back to model-selected execution. Tool-level approval requirements now pause as `awaiting_approval` and use the exact same canonical action when minting and consuming the owner permit. The standalone `/missions/:id/execution` control endpoint records lifecycle state; it is not itself a task dispatcher. A provisioned production Runner Bridge executor, separately deployed verifier service, complete task-event projection into the Mission event stream, cross-process pause/resume/cancel, promotion, rollback and deployment remain separate integration gaps. The scheduler does not grant capabilities, execute arbitrary shell commands itself, promote code or deploy projects. See [Verified Mission Task Execution](docs/architecture/mission-task-execution.md).

## Releasing

NyaNinja is a single Cloudflare Worker, `nyaninja-repair-control` (https://nyaninja.cryptchat.chat). A push to `main` makes Cloudflare Workers Builds test and deploy it. `node scripts/deploy.mjs` verifies the result (live `/health` tag == `main`). Details and rollback: [AGENTS.md](AGENTS.md#deploying-cloudflare).
