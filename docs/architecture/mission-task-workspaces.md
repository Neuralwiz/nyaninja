# Mission task workspaces and hash-bound integration

Mission tasks that produce project edits must not write into the shared project workspace while sibling tasks are running.

The first integration primitive is implemented in `src/core/mission-task-workspace.mjs` and exposed through the existing NyaNinja runtime:

- `createMissionTaskWorkspace` captures the current content-addressed execution snapshot and binds it to mission ID, task ID, immutable plan digest, base revision, snapshot ID and manifest digest.
- A task materializes its own writable working directory from that immutable snapshot. The shared project workspace remains untouched while the task works.
- `integrateMissionTaskWorkspaceResult` accepts a bounded edit set only when every path and expected source hash matches the task's pinned snapshot.
- It computes a candidate digest over the mission/task/plan identity, workspace digest, base revision and exact edits.
- An independent reviewer must return `status: passed`, the exact candidate digest and a reviewer identity. Missing, inconclusive or mismatched review rejects integration.
- The existing project workspace store applies the complete edit set atomically with a whole-workspace revision compare-and-swap. If a sibling integrated first, the integrator may rebase the reviewed edit set only when every touched path still has its exact pinned source hash; it retries a bounded number of times against the latest revision. Disjoint edits can therefore both land, while overlapping or otherwise changed paths remain stale.
- Integration is idempotent through a deterministic batch identity. A repeated exact integration returns the original receipt; it does not apply the edits twice.

The project Durable Object remains the authority. No parallel task database, workspace registry, event stream or journal is introduced. Existing immutable blobs, execution snapshots, write-path policy and revision history are reused.

## Runtime API

The runtime exposes:

- `runtime.createMissionTaskWorkspace({ missionId, taskId, planDigest })`
- `runtime.integrateMissionTaskWorkspaceResult({ taskWorkspace, edits, reviewCandidate })`

The runtime must be constructed with the existing `projectWorkspaceStore` adapter, or the adapter may be supplied per call. The review callback is mandatory and must independently inspect the exact candidate digest and proposed edits. The helper does not silently substitute the main model or treat a missing reviewer as approval.

## Deliberate boundary

This establishes the safe snapshot and integration boundary; it does not yet make every Mission executor automatically materialize and use a separate writable directory. The caller must materialize the returned immutable snapshot using the existing runner snapshot materializer, execute inside the isolated runner directory, collect a complete bounded diff, and pass that diff through the review-and-CAS gate. Tasks that do not use this path must not be described as having isolated writable workspaces.

A result whose touched paths changed is returned as `status: stale`; the Mission must create a new task attempt against a fresh snapshot and re-run its checks and review. Disjoint-path rebases retain the original candidate digest and reviewer receipt and are bounded to three CAS attempts.


## Mission dispatcher enforcement

The trusted ToolRegistry dispatcher now classifies a bound tool as a workspace writer when its registered effects include `workspace.write` or `workspace.delete`, or its capability set includes `workspace.write`.

Such a tool is never executed through the ordinary shared-workspace path. The dispatcher requires all three trusted runtime adapters:

1. Create a task snapshot using the committed mission ID, task ID and plan digest.
2. Execute through `executeWorkspaceTask`, which must use a private writable materialization and return a bounded output, the complete candidate edit set and a reviewer callback bound to that candidate.
3. Integrate through the runtime-owned review + atomic revision-CAS function. The executor cannot supply or override the integration function.

If the isolated executor is not configured, the task fails closed with `MISSION_ISOLATED_WORKSPACE_EXECUTOR_UNAVAILABLE`; it does not fall back to a shared project writer. Read-only and non-workspace tools retain their existing dispatcher path.

The project runtime factory now binds the existing RepairCoordinator's project Durable Object snapshot/read/apply methods to the task workspace store adapter. This reuses the same project revision history and blob store; it does not create another registry or task database.

The production sandbox executor remains an explicit adapter boundary: this change does not claim that every deployed Worker currently has a configured `executeWorkspaceTask` materializer. Until that adapter is supplied, workspace-writing Mission tasks are deliberately blocked rather than run unsafely. The existing runner snapshot materializer is the required building block for that adapter.


## First wired write-tool path

The runtime now supplies a built-in isolated adapter for the existing `workspace_apply_edits` Mission tool:

- It plans the normal tool input against the task's pinned snapshot using the existing path policy, exact hash checks and unified-diff parser.
- It does not invoke the original tool closure, because that closure is bound to the shared project Durable Object.
- It converts the validated plan into a candidate edit set and the normal tool-shaped output.
- The runtime invokes SubNinja on the exact candidate digest and bounded changed-file content. Integration is permitted only when every selected specialist completed and reported no counterexamples or weaknesses. Missing specialists, timeouts, partial reviews or any finding fail closed.
- The existing task workspace integrator then performs the exact digest check and revision-CAS.

This is deliberately a narrow first path. Other workspace-writing tools (single-file edit, direct write/delete, terminal and browser side effects) remain blocked unless a dedicated isolated adapter is implemented for their semantics. Do not route them through the original shared-DO tool closure.
