# Parallel agent and terminal execution

NyaNinja has three distinct execution lanes. They share the current run's evidence journal, but they do not share the same concurrency semantics.

## Terminal lanes

- `terminal_batch` runs two to six independent, shell-free, read-only diagnostics concurrently against one imported workspace revision (at most four processes run at once). Its command allowlist rejects shell syntax, scripts, installers, file mutations, destructive Git commands and command-execution flags. It does not export or synchronize files.
- `terminal_exec` remains the persistent interactive shell for edits, installs, builds and tests. It is serialized through the execution agent's terminal queue and synchronizes permitted workspace changes with hash/CAS checks.
- `terminal_job` manages up to six background processes in the same Linux computer. Use it for servers, watchers and long-running work; inspect logs/status and stop jobs when finished. Job IDs are immutable, and stop/status operations verify the recorded Linux process start identity before signaling a process group, preventing stale metadata from targeting a recycled PID.
- `terminal_job_inspect` is the read-only parallel companion for `status`, `logs` and `list`. It may overlap with `browser_snapshot` / `browser_devtools` because those tools use the separate browser queue. Start, stop, wait and preview retargeting stay on `terminal_job`.
- Browser downloads and `browser_extract` `saveAs` write to `/workspace/.artifacts/`, which the UTF-8 workspace export skips. Consecutive `terminal_exec` calls coalesce container snapshots and flush on idle debounce, computer observation, or container stop.

Do not turn independent diagnostic concurrency into concurrent writes against the same project workspace. Parallel write workers need isolated writable snapshots and an explicit, hash-checked integration step; the shared terminal is not that isolation boundary.

## SubNinja

The chat runtime creates three read-only specialist workers using the configured xAI model:

- **Skeptic** challenges assumptions and unsupported claims.
- **Architect** checks dependencies, invariants and composition.
- **Failure Hunter** searches for edge cases, races, recovery gaps and missing tests.

The workers receive one bounded, redacted evidence snapshot and run in parallel. Their results are recorded as Pattern Engine challenge receipts in the same run journal. Raw review context is represented in the journal by a digest, not copied into the observation record. A timeout or failed worker remains `unknown` or `failed`; it is never a pass.

The `subninja_review` tool lets the main agent request a review at important decision points. Before a committed multi-task Mission dispatches, NyaNinja also runs a SubNinja preflight over the committed plan and includes the result in the dispatch receipt.

Specialist findings are advisory. They cannot select tools, grant permissions, consume approvals or authorize execution. The Commander, trusted capability bindings, owner approval permits and independent task verifiers remain authoritative.

## Mission orchestration

The existing Mission Task Graph remains the one scheduler. It compiles the plan against operator-owned capability profiles, dispatches tasks according to dependencies and max parallelism, binds dependency outputs by digest, and advances a dependency only after independent verification. Tool bindings and verifier bindings remain explicit configuration; the model cannot create them.

A terminal batch is suitable for parallel inspection inside one Mission task. A write task still uses the serialized persistent terminal or a background job. Do not claim that multiple terminal writes are isolated or conflict-free until separate writable snapshots and a verified merge path exist.


## Live computer + WebAgent acceptance

The on-demand `live-e2e.yml` workflow exercises the deployed project-scoped computer, not a mocked shell:

1. Chat creates a temporary web project through `terminal_exec`; source changes must synchronize back to the durable project workspace.
2. `project_build` performs dependency preparation, build and test, captures the exact compiled artifact and inspects it in Browser Run.
3. The same mission starts a detached Python preview server with `terminal_job`, checks that `preview.internal` is reachable, navigates the persistent Browser Run to it, and uses a fresh snapshot ref to click a real UI control.
4. The click must be independently observed through the browser action's `expect.textIncludes` assertion and a subsequent snapshot. The test then stops the process and confirms workspace cleanup.
5. The script separately probes the repair sandbox boundary and candidate execution. Build, browser interaction and sandbox evidence remain distinct; no single successful step implies the others passed.

This workflow is manual because it makes paid model calls against production. A green local unit suite does not substitute for this live proof, and a pending or failed live run must remain visible as such.
