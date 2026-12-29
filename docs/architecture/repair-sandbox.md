# Repair sandbox and workspace boundary

## One Operator, two execution trust zones

NyaNinja has one Operator and one Mission lifecycle. The project computer and the repair evaluator are deliberately separate execution zones owned by that same lifecycle:

- `NyaNinjaExecutionAgent` is the persistent, internet-enabled Linux project computer used for repository work, dependency preparation, terminal commands, builds and Browser Run.
- `NyaNinjaRepairSandbox` is a separate Durable Object and Cloudflare Container. It starts with `enableInternet: false`, has no inherited interactive-container snapshot, and uses the pinned container image with Bubblewrap installed.
- The project Durable Object remains authoritative for the active Studio workspace, revisions, approvals and journal. The repair sandbox is an evaluator, not another project store or agent.
- Browser Run observes the exact built artifact in the execution environment. Its observations must be bound to the same Mission, source revision and artifact digest as the repair candidate.

Do not turn the interactive project computer offline to obtain repair isolation. Dependency preparation and candidate evaluation have different trust requirements.

## Existing execution and isolation capabilities

The interactive execution container supports terminal execution and persistent Browser Run. The runtime can synchronize bounded project source and binary assets into `/workspace`, run project commands, collect build outputs and inspect the resulting artifact.

The repair sandbox exposes a fixed `probeIsolation()` check and an internal `evaluateCandidate()` Durable Object RPC. The candidate RPC accepts a complete hash-verified baseline/candidate snapshot, a trusted evaluator contract and bounded cases. It does not accept model-authored shell commands, command strings, arbitrary executable scripts or evaluator source.

The owner-authenticated endpoint is:

`POST /v1/projects/:projectId/repair-sandbox/probe`

`POST /v1/projects/:projectId/repair-sandbox/python-probe` runs the real Python algorithm runner and harness inside the same Bubblewrap namespace and checks that the runner's filesystem confinement is enforced. Landlock is used when the kernel ABI is available. If Landlock cannot be applied, the runner falls back to a measured seccomp filter that denies further `open`/`openat` after computational modules are preloaded. The probe reports the Landlock ABI and errno, the confinement engine, whether an undeclared read and a write are blocked, the NumPy version and the evaluation result. Python evaluation fails closed when neither confinement engine is proven.

The Worker first verifies the existing project owner key, then addresses the dedicated sandbox Durable Object by that project ID.

The fixed infrastructure probe checks three independent properties inside Bubblewrap:

1. A sentinel created in the outer container's `/tmp` is not visible inside the candidate namespace.
2. The mounted `/workspace` is read-only.
3. A public TCP connection is blocked from the namespace.

The probe reports `verified` only when all three checks are explicitly true. Missing output, failed setup, unavailable Bubblewrap or any false check is not a pass. The Durable Object refuses to reuse an already-running container unless its persisted network-policy marker confirms that it was started with the deny-egress policy.

## Candidate evaluation

`evaluateCandidate()` stages each candidate in a fresh `/tmp/nyaninja-repair-*` directory, verifies the baseline digest and exact file manifest, and mounts the staged source read-only into a new Bubblewrap namespace. It repeats the host-hidden, read-only-workspace and no-network checks before running a fixed Node candidate runner. CPU, memory, process-count, file-size, descriptor, wall-clock and output limits are applied. Frozen project test files can run through Node's built-in test runner in the same isolated namespace.

The evaluator module and its cases remain in the Worker-side `createCloudflareRepairExecutor` adapter. The candidate process receives only the cases through a closed stdin pipe; it does not receive the evaluator module, Worker bindings, secrets or credentials. The Worker verifies returned results against its pinned evaluator module and requires the sandbox boundary receipt before returning `completed`.

`runRepairAgent` accepts a complete `snapshotFiles` input and supports executors that do not require a local filesystem. The Cloudflare executor validates the snapshot, evaluator digest, candidate manifest and file hashes before invoking the internal Durable Object RPC. The local Bubblewrap executor remains available for local/CI acceptance.

## Live chat repair integration: current state

The live `project_build` path now attempts the existing `runRepairAgentLoop` when all prerequisites are present:

- build/browser diagnostics contain concrete repair findings;
- the active workspace integrity and revision are verified;
- the repair sandbox boundary is verified;
- a trusted evaluator can be resolved from the frozen baseline;
- the proposal adapter and required runtime dependencies are available.

The proposal adapter reuses the current Grok Responses model in proposal-only mode. It returns bounded exact-match edits and cannot call tools or emit shell commands. The first Worker-pinned evaluator, `pinned-node-project-tests-v1`, selects up to 40 baseline Node test files under `test/`, `tests/` or `__tests__/`. The model cannot select or edit that test manifest.

The sandbox runs those frozen tests offline against each candidate. This proves only the selected pinned project test suite; it does not claim hidden-holdout coverage. Projects without supported frozen Node tests, or with dependencies unavailable to the isolated evaluator, remain `not_run` for this RepairAgent evaluator rather than receiving an invented pass. They may still use the existing bounded diagnostic path, but that is not equivalent to an independently verified repair.

The RepairAgent receives the exact immutable workspace snapshot and revision, a narrow source-only write set, and the same project/Mission identity. The runtime injects the existing hash-chained RunJournal and Pattern Engine. Change Capsule chunks and manifest, Repair Episodes and the repair-loop receipt are recorded in that journal; a `mission.repair_capsule_recorded` event links the capsule digest to the Mission event stream.

A candidate is exposed as `pending_review` only if all required journal receipts are recorded and the workspace revision is still current. No candidate is silently applied or promoted. Application remains behind owner approval and compare-and-swap checks.

## External Git repositories: integration gap

The current `repository_repair` web-agent tool is intentionally limited to the active project workspace attached to the Mission. It does not yet import an arbitrary GitHub repository or create a reviewable commit in an external repository. The persistent Linux computer and repair sandbox do not, by themselves, provide GitHub account authorization or a durable external-repository lifecycle.

The missing path is a provider-backed repository workspace, not another agent or repair engine. It must connect to the existing Operator and Mission:

1. Resolve a repository through an authorized GitHub App installation and an explicit repository grant.
2. Pin the requested ref to an immutable commit SHA before reading source.
3. Fetch source through a server-side provider adapter. Keep installation tokens in the Worker credential broker; never place them in the Linux container, Browser Run, model context, candidate snapshot or journal.
4. Validate and materialize a bounded, path-safe checkout in the existing Linux execution environment. Preserve the upstream repository identity, commit SHA, tree digest and import manifest as immutable provenance.
5. Discover the project's own manifests, lockfiles, scripts, CI and runtime profile. Dependency preparation happens in the network-enabled execution zone under explicit limits; the candidate evaluator remains offline.
6. Run repair candidates through the existing RepairAgent and isolated evaluator, then run relevant build/runtime/browser checks against the exact candidate artifact.
7. Record source, candidate, artifact, Mission, tool receipts and independent verification in the existing journal/evidence chain.
8. After owner approval, create a commit/branch through the GitHub provider adapter using the reviewed candidate tree. Never push from the candidate container and never deploy production implicitly.

A repository import must not be forced into the current Studio text workspace's 300-file/4-MiB limits. External repository snapshots need their own bounded, content-addressed representation, while reusing the existing Mission, execution container, evaluator, journal and approval lifecycle. Do not create a second agent, journal, project memory or repair engine to achieve this.

Private repository support is blocked until the platform's GitHub App installation flow, verified account principal, repository grants and token broker are configured. Public repository access must still use the same immutable commit pinning and path/size validation. No user-supplied personal API token should be required.

## Dependency and evaluator boundaries

Dependency acquisition is a separate trusted preparation phase. Candidate execution must not gain general network access merely to install dependencies. Preparation must use the project's observed lockfile and package-manager profile, enforce resource and source limits, and produce a provenance receipt. If a safe dependency environment cannot be prepared or reproduced, the relevant test result is `not_run` or `blocked`, not a pass.

The first evaluator supports a narrow Node test profile. Supporting other ecosystems requires explicit, independently tested evaluator adapters and sandbox runtime profiles; it must not be inferred from a filename or advertised as universal repair capability.

## Production proof and claim discipline

Production E2E invokes the owner-authenticated isolation and candidate-execution probes and requires `sandbox.status === "verified"` plus `candidateExecution === true`. CI tests and Worker bundle checks are not substitutes for that production execution proof.

Keep these result dimensions separate:

- source/workspace integrity;
- dependency preparation;
- build and test commands;
- candidate sandbox evaluation;
- exact-artifact browser/runtime observation;
- behavior verification;
- regression verification;
- independent verification;
- owner approval and promotion.

Missing evidence stays `not_run`, `unknown` or `blocked`. A successful build, a passing unit suite or a browser screenshot alone does not prove that the intended behavior works.
