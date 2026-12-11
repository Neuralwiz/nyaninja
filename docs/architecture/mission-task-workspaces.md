# Mission task workspaces and hash-bound integration

Mission tasks that produce project edits must not write into the shared project workspace while sibling tasks are running.

The first integration primitive is implemented in `src/core/mission-task-workspace.mjs` and exposed through the existing NyaNinja runtime:

- `createMissionTaskWorkspace` captures the current content-addressed execution snapshot and binds it to mission ID, task ID, immutable plan digest, base revision, snapshot ID and manifest digest.
- A task materializes its own writable working directory from that immutable snapshot. The shared project workspace remains untouched while the task works.
- `integrateMissionTaskWorkspaceResult` accepts a bounded edit set only when every path and expected source hash matches the task's pinned snapshot.
- It computes a candidate digest over the mission/task/plan identity, workspace digest, base revision and exact edits.
- An independent reviewer must return `status: passed`, the exact candidate digest and a reviewer identity. Missing, inconclusive or mismatched review rejects integration.
- The existing project workspace store applies the complete edit set atomically with a whole-workspace revision compare-and-swap. A sibling task that integrated first makes older results stale, even when the changed paths do not overlap.
- Integration is idempotent through a deterministic batch identity. A repeated exact integration returns the original receipt; it does not apply the edits twice.

The project Durable Object remains the authority. No parallel task database, workspace registry, event stream or journal is introduced. Existing immutable blobs, execution snapshots, write-path policy and revision history are reused.

## Runtime API

The runtime exposes:

- `runtime.createMissionTaskWorkspace({ missionId, taskId, planDigest })`
- `runtime.integrateMissionTaskWorkspaceResult({ taskWorkspace, edits, reviewCandidate })`

The runtime must be constructed with the existing `projectWorkspaceStore` adapter, or the adapter may be supplied per call. The review callback is mandatory and must independently inspect the exact candidate digest and proposed edits. The helper does not silently substitute the main model or treat a missing reviewer as approval.

## Deliberate boundary

This establishes the safe snapshot and integration boundary; it does not yet make every Mission executor automatically materialize and use a separate writable directory. The caller must materialize the returned immutable snapshot using the existing runner snapshot materializer, execute inside the isolated runner directory, collect a complete bounded diff, and pass that diff through the review-and-CAS gate. Tasks that do not use this path must not be described as having isolated writable workspaces.

A stale result is returned as `status: stale`; it is not automatically rebased or replayed. The Mission must create a new task attempt against a fresh snapshot and re-run its checks and review.
