# Model-driven source repair agent v1

`runRepairAgent` is the provider-neutral orchestration seam between the existing Operator loop and a model that proposes real source edits.

## Contract

1. Read a bounded, explicitly selected project snapshot and hash every file.
2. Keep the model's inspection view separate from the evaluator workspace: `inspectPaths` controls what the model sees; `workspacePaths` controls the complete source/test/config tree materialized for evaluation.
3. Exclude credentials, private keys, generated directories and binary files from the snapshot. The model sees only inspection files; the trusted executor receives the full bounded workspace.
4. Ask the model for falsifiable hypotheses and structured exact-match edits, not shell commands.
5. Require each edit to bind to the exact baseline file SHA and a unique source substring.
6. Enforce the executable write-scope policy before creating a candidate workspace. Tests, policy, schemas, workflows and verifier files remain protected.
7. Create temporary candidate workspaces containing the full declared snapshot; never write into the source project during candidate generation.
8. Delegate execution to a separately trusted sandbox executor. The module has no host-execution fallback and refuses to run without that adapter.
9. Accept a candidate only when the executor reports completed, exit code zero, tests passed, and the evaluator digest matches the frozen evaluator contract. Executor exceptions are recorded as `unknown`, never as passes.
10. Emit a Change Capsule. Selection is explicitly pending review; promotion and rollback remain `not_run` here.

## Snapshot limits

- Up to 80 model-inspection files and 500 workspace files.
- 256 KiB per file and 12 MiB total workspace content.
- Explicit file lists only; no implicit recursive crawl.
- Secret-bearing paths, generated directories and binary files are rejected.
- The model receives inspection file contents and hashes, not the full workspace contents. The evaluator receives the workspace path and a digest manifest.

## Trust boundary

The `executor.evaluate` adapter is security-critical. It must enforce filesystem/process/network/resource limits outside the candidate process and independently verify the materialized file manifest and evaluator digest before running commands. A worktree or temporary directory is not a security sandbox.

The workspace is an explicitly declared file set supplied by the trusted project adapter; this module does not silently crawl a checkout or include ignored/generated files. A real repository adapter must include the complete build/test inputs, while leaving dependencies to be installed in the sandbox from the frozen lockfile.

The model adapter is not connected to a live provider, and the Cloudflare Sandbox Worker/container executor and durable job/artifact store are not connected yet. Unit tests use deterministic fake adapters to verify orchestration and fail-closed behavior. This is a working integration contract, not a claim that NyaNinja already runs autonomous production repairs.

## Executable sandbox proof adapter

src/repair/ollama-model.mjs adapts a local Ollama coding model to the existing model.propose contract. src/repair/bubblewrap-executor.mjs is a fail-closed Linux executor: it validates the frozen evaluator and candidate workspace digests, probes network/filesystem/host-path isolation, and runs the candidate in a separate process under bubblewrap namespaces. It never falls back to host execution.

The Self-repair proof workflow composes these adapters through the existing NyaNinja runtime and runRepairAgent. A second fresh VM independently verifies the same candidate and a final job exercises temporary Git CAS promotion/rollback. The detailed trust boundary and explicit non-goals are in ../experiments/self-repair-proof.md.

## Bounded evidence-driven repair retries

runRepairAgentLoop wraps the existing runRepairAgent callback; it does not create a second agent, queue or executor. It reuses the same project baseline, write policy, model adapter, executor and runtime Pattern Engine for up to five configured attempts (the self-repair proof uses three). Failed candidate diagnostics are bounded and passed back as untrusted evidence. Every attempt is retained with its Change Capsule hash, and the final capsule binds the retry summary. A retry never inherits a failed candidate workspace or baseline mutation.

## Game Skeptic → verifier ratchet bridge

`src/reality/game-skeptic-ratchet-bridge.mjs` is the explicit hand-off from Browser Run measurements to the existing game-skeptic verifier ratchet. It accepts only source- and artifact-bound evidence packets for desktop and mobile, evaluates them with the current skeptic, and then asks the ratchet to prove all four properties: known-good behavior is retained, historical exploits remain rejected, the V1 blind spot is reproduced, and V2 blocks that new exploit.

This bridge is an evidence judge, not a browser runner. The trusted Browser Run adapter must produce the raw replay and negative-control measurements; the bridge never fabricates them. Missing evidence, including `planned_not_run`, returns `not_run` and cannot produce a ratchet capsule or an eligible-for-review result. A successful result is only `eligible_for_tcb_review`, not an automatic verifier promotion.

The bridge contract and its fail-closed cases are covered by `test/game-skeptic-ratchet-bridge.test.mjs`. The current deterministic Experiment 001 arena repair remains a separate proof path; it is not misrepresented as a browser-game proof.
