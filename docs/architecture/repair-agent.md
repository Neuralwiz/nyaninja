# Model-driven source repair agent v1

`runRepairAgent` is the provider-neutral orchestration seam between the existing Operator loop and a model that proposes real source edits.

## Contract

1. Read a bounded, explicitly selected project snapshot and hash every file.
2. Keep the model's inspection view separate from the evaluator workspace: `inspectPaths` controls what the model sees; `workspacePaths` controls the complete source/test/config tree materialized for evaluation.
3. Exclude credentials, private keys, generated directories and binary files from the snapshot. The model sees only inspection files; the trusted executor receives the full bounded workspace.
4. Ask the model for falsifiable hypotheses and structured exact-match edits, not shell commands.
5. Require each edit to bind to the exact baseline file SHA and a unique source substring. Overlapping occurrences count as ambiguous. A missing, ambiguous or otherwise invalid surgical patch rejects that candidate and leaves the other candidates available for independent evaluation.
6. Enforce the executable write-scope policy before creating a candidate workspace. Tests, policy, schemas, workflows and verifier files remain protected.
7. Create temporary candidate workspaces containing the full declared snapshot; never write into the source project during candidate generation.
8. Delegate execution to a separately trusted sandbox executor. The module has no host-execution fallback and refuses to run without that adapter.
9. Accept a candidate only when the executor reports completed, exit code zero, tests passed, and the evaluator digest matches the frozen evaluator contract. Executor exceptions are recorded as `unknown`, never as passes.
10. Emit a Change Capsule. Selection is explicitly pending review; promotion and rollback remain `not_run` here. V2 verification also validates the nested gameplay failure-evidence schema after digest recomputation; a self-consistent hash never makes malformed evidence trusted.

## Snapshot limits

- Up to 80 model-inspection files and 500 workspace files.
- 256 KiB per file and 12 MiB total workspace content.
- Explicit file lists only; no implicit recursive crawl.
- Secret-bearing paths, generated directories and binary files are rejected.
- The model receives inspection file contents and hashes, not the full workspace contents. The evaluator receives the workspace path and a digest manifest.

## Trust boundary

The `executor.evaluate` adapter is security-critical. It must enforce filesystem/process/network/resource limits outside the candidate process and independently verify the materialized file manifest and evaluator digest before running commands. A worktree or temporary directory is not a security sandbox.

The workspace is an explicitly declared file set supplied by the trusted project adapter; this module does not silently crawl a checkout or include ignored/generated files. A real repository adapter must include the complete build/test inputs, while leaving dependencies to be installed in the sandbox from the frozen lockfile.

The repair module remains an adapter-driven candidate engine. Its temporary candidate workspace and Bubblewrap evaluator are exercised by the proof workflows, but the chat's durable project workspace is a separate source-of-truth store; candidate promotion into that workspace is not yet wired. The Cloudflare production build/runtime executor and durable build-artifact handoff are not connected to chat. Unit tests use deterministic fake adapters to verify orchestration and fail-closed behavior. This is a working integration contract, not a claim that NyaNinja already runs autonomous production repairs.

## Executable sandbox proof adapter

src/repair/ollama-model.mjs adapts a local Ollama coding model to the existing model.propose contract. src/repair/bubblewrap-executor.mjs is a fail-closed Linux executor: it validates the frozen evaluator and candidate workspace digests, probes network/filesystem/host-path isolation, and runs the candidate in a separate process under bubblewrap namespaces. It never falls back to host execution.

The Self-repair proof workflow composes these adapters through the existing NyaNinja runtime and runRepairAgent. A second fresh VM independently verifies the same candidate and a final job exercises temporary Git CAS promotion/rollback. The detailed trust boundary and explicit non-goals are in ../experiments/self-repair-proof.md.

## Bounded evidence-driven repair retries

runRepairAgentLoop wraps the existing runRepairAgent callback; it does not create a second agent, queue or executor. It reuses the same project baseline, write policy, model adapter, executor and runtime Pattern Engine for up to five configured attempts (the self-repair proof uses three). Failed candidate diagnostics are bounded and passed back as untrusted evidence. Every attempt is retained with its Change Capsule hash, and the final capsule binds the retry summary. A retry never inherits a failed candidate workspace or baseline mutation.

## Evidence-gated Pattern Engine learning

Every repair candidate remains a source-bound observation. An observation alone never becomes a reusable strategy. The selected candidate is crystallized into a source-repair Pattern Engine card only when it passed the pinned evaluator and a fresh isolated holdout receipt verifies the same baseline digest, candidate digest, evaluator digest, source revision and workspace revision, with new holdout seeds and the required isolation properties.

The resulting outcome is recorded as `supported`, not `proven_in_scope`: it is reusable reference material for repair planning, but it is not an independent proof of general correctness, a promotion decision, or permission to write. The card retains the originating observation and evidence references to the Change Capsule, patch, holdout plan and holdout observation. Evidence that lacks a completed fresh holdout remains an observation only and is not eligible for strategy retrieval.

Pattern Engine promotion eligibility remains separate and tenant-scoped. No strategy is globally promoted by this learning path, and the Repair Agent's selected Change Capsule remains pending owner review.

## Game Skeptic → verifier ratchet bridge

`src/reality/game-skeptic-ratchet-bridge.mjs` is the explicit hand-off from Browser Run measurements to the existing game-skeptic verifier ratchet. It accepts only source- and artifact-bound evidence packets for desktop and mobile, evaluates them with the current skeptic, and then asks the ratchet to prove all four properties: known-good behavior is retained, historical exploits remain rejected, the V1 blind spot is reproduced, and V2 blocks that new exploit.

This bridge is an evidence judge, not a browser runner. The trusted Browser Run adapter must produce the raw replay and negative-control measurements; the bridge never fabricates them. Missing evidence, including `planned_not_run`, returns `not_run` and cannot produce a ratchet capsule or an eligible-for-review result. A successful result is only `eligible_for_tcb_review`, not an automatic verifier promotion.

The bridge contract and its fail-closed cases are covered by `test/game-skeptic-ratchet-bridge.test.mjs`. The current deterministic Experiment 001 arena repair remains a separate proof path; it is not misrepresented as a browser-game proof.

## Live execution feedback and cancellation

runRepairAgent and runRepairAgentLoop accept an optional synchronous, best-effort onEvent(event) callback. It is an observation channel, not a second state store or authority. Events carry an ISO timestamp and bounded identifiers/statuses; they do not expose source contents, prompts, credentials or raw logs.

The current event vocabulary includes:

- repair.snapshot_started / repair.snapshot_ready
- repair.model_started / repair.model_completed
- repair.attempt_started / repair.attempt_completed / repair.attempt_failed
- repair.candidate_started / repair.candidate_rejected / repair.candidate_skipped / repair.candidate_finished
- repair.evaluation_started / repair.evaluation_completed
- repair.baseline_diagnostic_started / repair.baseline_diagnostic_completed
- repair.selection_completed / repair.capsule_started / repair.completed
- repair.retry_scheduled / repair.retry_stopped / repair.cancelled / repair.loop_completed

Callbacks must return quickly; they should enqueue a status update to the caller's existing stream/journal rather than perform blocking work. A callback exception is isolated and cannot change the repair decision. The loop forwards events from the underlying repair attempt and adds the attempt number.

Cancellation is terminal: an already-aborted signal or an abort observed by the repair attempt produces repair_loop_cancelled and is never treated as a failed candidate or automatically retried. Executors must honor the supplied AbortSignal; if a provider or executor cannot confirm that a side effect stopped, the outcome remains unknown and requires reconciliation.

## Chat project workspace integration

The chat now exposes `workspace_list_files`, `workspace_read_file`, `workspace_read_file_version`, `workspace_write_file`, `workspace_append_file`, `workspace_restore_file` and `workspace_delete_file` through the same per-project `RepairCoordinator` Durable Object. File contents are content-addressed immutable blobs; each path has versioned history, monotonically sequenced revision events and compare-and-swap writes. The browser keeps an opaque 128-bit project identifier so the workspace survives chat turns and page reloads. Write paths are allowlisted and the existing write-scope policy blocks sensitive and protected files. Project file writes are visible on the existing SSE status stream.

**Multi-language and browser-source repair scope:** the integrated repair selector includes bounded TypeScript/JavaScript modules, component files (TSX/JSX/Vue/Svelte/Astro), HTML, CSS preprocessors, SVG and JSON content while excluding tests, generated/hidden paths, package manifests, lockfiles, runtime/deployment config and secrets. Diagnostic paths are preferred; fallback inspection is deterministic and byte-bounded. Browser, responsive and accessibility failures can enter the existing pinned Browser Run diagnostic path when the exact artifact is still available. A selected source candidate remains pending owner review; only a subsequent build and fresh observation of the exact candidate artifact can establish that the browser issue is fixed.

**Live preview integration:** the studio now loads the saved `index.html` in a sandboxed iframe, serves same-project text assets via relative paths, and receives a canvas screenshot from the running page. The screenshot is passed back through the normal chat/vision path for a bounded visual review; if that review writes a newer source revision, the studio reloads the preview and captures the new revision. A dropped chat stream gets one automatic reconciliation turn that first inspects persisted files and hashes before continuing. These are preview and visual-inspection signals only, not a Playwright run, compilation result, gameplay pass, or publication proof.

**Owner-approved repair handoff:** when a selected candidate has a bounded exact-edit patch, the Worker creates a single-use owner permit bound to the capsule digest, candidate ID, patch digest, baseline and workspace revision. The existing approval action consumes that permit and atomically applies the patch to the Durable Object workspace only if the entire workspace revision and every file baseline still match. Application is idempotent and produces per-file revision receipts. The response explicitly leaves rebuild and Browser Run verification as `not_run`; approval is not presented as proof of a repaired or published game.

**Current integration boundary:** the chat registers `repository_repair` only when a durable project Mission and execution sandbox are available. The tool consumes concrete `project_build` diagnostics from the active run, checks the exact workspace revision and verified sandbox boundary, and delegates to the existing model-driven Repair Agent through `runIntegratedRepair`. A selected candidate remains pending owner approval; the approval route applies its hash-bound exact-edit patch to the Durable Object workspace with revision checks and records the application in the same Mission. The next owner-authored Mission continuation resumes the verification lifecycle: project build, exact-artifact Browser Run and a separately bound read-only verifier. This is request/continuation-driven orchestration, not a continuously running background repair service.

The Runner Bridge remains a separate provider-neutral queue/control-plane contract. It has not been established as the execution provider for this chat repair path, and no provisioned Linux Runner or separately hosted verifier service is implied. The current integrated repair executor is the configured Cloudflare sandbox adapter; its evidence must still be inspected per run. A saved patch, successful build, browser render or model assertion alone is not enough to claim a repair is verified.


## Project Rescue baseline parity

The integrated Project Rescue path opts into `includeBaselineComparison`. When at least one candidate was actually evaluated, the Repair Agent also evaluates the unchanged source snapshot with the exact same frozen evaluator contract. This baseline run is not conditional on candidate selection: a good-looking candidate cannot suppress the record of what the original project did.

The baseline result is included in the Change Capsule and as a separate `baseline_evaluation` observation in the Repair Evidence Graph. It carries the same baseline source digest, evaluator digest, source commit and workspace revision as the candidate observations. A baseline result is only `passed` when execution completed, exit code was zero, tests passed and the evaluator digest matched. An incomplete baseline remains `unknown`/ `not_run`; it is never upgraded to a failure or a pass by inference.

This makes the core comparison inspectable: unchanged baseline and candidate are evaluated under the same frozen criteria. It does not by itself prove runtime correctness; the subsequent same-Mission build, exact-artifact Browser Run and separately bound verifier remain required.


### Exact artifact browser proof gate

The repair-verification orchestrator only records the build check as passed when the captured artifact manifest contains a well-formed SHA-256 digest bound to the repair workspace revision. The compiled-artifact Browser Run must then identify that exact digest, report an inspected page in the completed ready state, capture a screenshot, and report zero browser/resource/image errors. A missing screenshot, malformed artifact digest, or incomplete inspection keeps the relevant check `unknown`; the independent verifier is not called until both upstream checks pass. This is intentionally stricter than accepting a generic successful build or a browser status label.


### Verifier input and implementation binding

The independent-verifier request digest covers the complete canonical input: both the build summary and the exact compiled-artifact Browser Run evidence. A verifier cannot return a pass by echoing a digest for the build summary while its browser evidence is swapped or changed. A passing verifier receipt also records the digest of the bound verifier implementation (tool name, version and capabilities as resolved by the operator-owned verifier binding) and the exact result digest it examined. Missing or malformed verifier identity evidence remains `unknown`.
