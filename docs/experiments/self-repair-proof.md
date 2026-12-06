# NyaNinja self-repair proof

## Purpose

This is the first end-to-end acceptance run in which NyaNinja itself asks a real coding model for a patch, applies the patch to an isolated candidate workspace, executes the candidate under a Linux sandbox, verifies it again in a separate fresh VM, and exercises Git compare-and-swap promotion and rollback.

It is deliberately a narrow proof, not a claim that arbitrary projects are already self-repairing.

## Execution path

1. The workflow checks out one pinned source commit.
2. Ollama runs the CPU coding model qwen2.5-coder:7b in the trusted controller job. The model sees only the target source file, its SHA-256, the repair goal, and the allowed write scope. The candidate workspace also includes the frozen `scripts/repair-proof-tests/route-segment.test.mjs` project test file, which is run with Node's test runner inside the same isolated sandbox.
3. NyaNinja's existing createNyaNinjaRuntime().runRepairAgent() is composed with the bounded runRepairAgentLoop wrapper and receives the model's structured exact-match patch. The bounded repair loop allows up to three attempts; rejected candidates' syntax errors and bounded failing holdout examples are fed back as untrusted diagnostic evidence while the original baseline remains unchanged. Each attempt receives fresh randomized holdout cases, and the independent verifier generates another fresh set. No candidate patch is hard-coded in the workflow.
4. createBubblewrapRepairExecutor verifies the evaluator and candidate file digests, then runs the candidate in bubblewrap with user, mount, PID, IPC, UTS and network namespaces; a read-only workspace; a 64 MiB fresh /tmp; a cleared minimal environment; dropped capabilities; disabled nested user namespaces; CPU, memory, process and file limits; and a hard timeout.
5. The trusted evaluator generates random holdout cases only after the model has proposed its patch. The cases are sent to a child process over stdin; the candidate does not receive the expected results or evaluator source.
6. A second GitHub-hosted VM checks the source commit, baseline file, candidate patch, Change Capsule and evaluator hashes, then repeats the hidden holdout verification in a fresh sandbox.
7. A final job creates a local temporary Git commit, promotes a temporary ref with git update-ref compare-and-swap, then rolls the ref back to the exact baseline with a second compare-and-swap. It verifies the final HEAD and worktree are clean.

## Security boundary

Candidate code runs without the Ollama process, GitHub token, Cloudflare credentials or other workflow environment variables. The sandbox also drops all capabilities, disables nested user namespaces, runs as uid/gid 65534, limits /tmp to 64 MiB, and applies CPU, address-space, file-size, process-count and file-descriptor limits. Retry diagnostics are explicitly treated as untrusted data by the model adapter. It receives no network route, no host home directory, no writable project filesystem, and no access to the evaluator's host-side logic. Missing bubblewrap, a failed boundary probe, a mismatched digest, a timeout or an ambiguous executor result fails closed.

This is defense in depth inside an ephemeral GitHub-hosted VM. It is not a dedicated microVM per candidate, and it shares the host VM kernel. It is materially stronger than running generated code in the controller process, but it is not a formal guarantee against kernel or hypervisor vulnerabilities. Cloudflare Containers provide a separate microVM boundary but require the Workers Paid plan.

## Cost model

The repository is public. GitHub documents standard hosted runners as free for public repositories. This workflow uses standard Ubuntu runners, not larger runners, and no GitHub Actions secrets. Ollama downloads an open model to the ephemeral runner; there is no paid model API call. The workflow is manual or runs only when the repair proof implementation changes, not on every normal commit.

The model download uses network access in the trusted setup phase. The candidate process itself runs with network isolation.

## Portable proof trust configuration

The final clean-machine verification also requires independently configured signing, evaluator, verifier and adapter-conformance trust roots. Configure them before interpreting that stage as a release-quality proof; see [Proof trust bootstrap](../architecture/proof-trust-bootstrap.md). Missing roots produce an explicit `INCOMPLETE` result and are not treated as a successful verification.

## What this proves

- A real local coding model generated the candidate patch.
- NyaNinja rejected an invalid candidate and used isolated failure evidence to request a corrected patch within a bounded retry loop.
- The existing NyaNinja repair agent applied exact SHA-bound edits under its write policy.
- Candidate code executed outside the controller process.
- The sandbox's network, filesystem and host-path boundaries were actively probed.
- Hidden holdout tests and the frozen project-level Node test file passed in both the generation VM and a separate verification VM.
- The Change Capsule and evaluator were hash-bound.
- Git promotion and rollback compare-and-swap were exercised against a temporary local ref.

## What this does not prove yet

- General repair quality across arbitrary repositories, languages or build systems.
- A production model provider connected to a deployed NyaNinja service.
- A remote runner API or durable production job queue.
- A per-candidate microVM independent of the GitHub runner kernel.
- Promotion to the real main branch, production deployment, or automatic release.
- Persistent production journal, checkpoint or artifact storage.

A green run means this exact acceptance scenario passed. It must not be generalized into an unqualified claim that every NyaNinja repair is safe or successful.
