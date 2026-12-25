# Cognitive compute fabric v1

Status: source-grounded integration map plus Linux observation, environment genome, dependency reuse and HEPHAESTUS verified-build reuse  
Inspected revision: `development` at `5be8e353`; candidate branch includes that merge  
Date: 2026-12-24 (Europe/Stockholm)

This document records what the current source actually implements. Configuration, comments and older plans are not proof. Production `main` / live Worker tag at inspection: `edb1dbc1c2f575776ed03007fee29f3f33d9ad47`. This candidate is not deployed.

NyaNinja keeps one Operator, one Mission scheduler, one journal and the existing Cloudflare Durable Object / Container bindings. This work does not add a second loop, scheduler or memory store.

## Runtime identity

| Surface | Binding | Identity |
|---|---|---|
| Project coordinator | `REPAIR_COORDINATOR` | `projectId` |
| Linux execution + Browser Run | `NYANINJA_EXECUTION` / `NyaNinjaExecutionAgent` | `executionNamespaceId` derived from project id and project key |
| Repair evaluation | `NYANINJA_REPAIR_SANDBOX` / `NyaNinjaRepairSandbox` | `projectId` |
| Chat continuation | `CHAT_RUN_HOST` | `projectId:missionId` |
| Image | `container/Dockerfile` | Node `22.24.0-bookworm-slim`; MuJoCo `3.3.5`; Blender and FFmpeg installed at image build |
| Object storage | R2 `GAME_ASSETS` | project-prefixed keys |

NyaNinja does not use the `@cloudflare/sandbox` SDK. Execution and repair are custom Durable Object containers. Repair starts with public egress disabled and evaluates candidates under bubblewrap. Execution starts with internet enabled.

## Implemented / connected / tested / live

| Capability | Implemented | Connected | Tested | Live verified |
|---|---|---|---|---|
| Persistent execution container, session, jobs, batch reads | yes | chat tools | unit + local process harness | production `/health` only; container lifecycle smoke `not_run` this change |
| Mission lease fencing on terminal/jobs | yes | execution agent → coordinator | lease and fencing tests | `not_run` |
| Agent-loop checkpoints | yes | coordinator store | unit | `not_run` |
| Container filesystem snapshots | yes | `snapshotContainer` after terminal export | source assertions | Cloudflare restore of a live project container `not_run` |
| Snapshot restore of running processes | no | restore receipt reports `processesPreserved: false` | local harness | Cloudflare docs: snapshots omit memory and processes |
| Toolchain computational memory | yes | execution Durable Object cache reused by `computer_observe` | local harness | `not_run` |
| Environment genome and compatible dependency reuse | yes, this slice | `project_build` observes the computer, stamps installs on the execution Durable Object, and reuses them after restore when `node_modules` is present. User workspace policy still keeps lockfiles out of snapshots, so live reuse keys the workspace digest unless a lockfile is present | local cold/warm/restore harness | `not_run` |
| HEPHAESTUS verified-build reuse | yes, this slice | `project_build` records a captured artifact against environment, plan and workspace identity, then skips rebuild only when that identity, `dist`/`build` and the artifact still match. Tests still run. A plan with no test keeps the rebuild | local isolated candidate harness | `not_run` |
| Product Genome Linux receipts | yes, this slice | `computer_observe` and `terminal_exec` journal receipts enter the existing Product Genome projection | unit | `not_run` |
| Disk-aware Mission concurrency | yes, this slice | capacity telemetry → existing concurrency budget | unit + local harness | `not_run` |
| Cgroup CPU/memory telemetry for Mission concurrency | yes | scheduler budget | unit + local harness | `not_run` |
| Receipt-derived Linux computer observation | yes, this slice | `computer_observe` → journal → working set | focused unit + local harness | `not_run` |
| Disk / toolchain / job projection in Operator working set | yes, this slice | `composeComputerKnowledge` | focused unit | `not_run` |
| Repair sandbox isolation | yes | repair tools | unit/static | `not_run` |
| Mission task workspace forks from immutable snapshots | yes | dispatcher write path | dispatcher tests | `not_run` |
| Git candidate workspace groups | contract + tests | no `src/` runner consumer | unit | `not_run` |
| Chat build artifacts | yes | execution DO storage → Studio token URL | worker/artifact tests | `not_run` |
| Runner candidate artifacts | yes | R2 + verifier GET | store tests | Studio preview of runner candidates is absent |
| Project binary assets | yes | R2 CAS, 24 MiB/object, 512 MiB/project | store tests | `not_run` |
| Model-generated reusable tools | no | static `ToolRegistry` only | contract digest tests | n/a |
| GPU adapter selection | no | no binding | n/a | n/a |
| Dynamic Worker `LOADER` | configured | Browser Run sandbox only | static | `not_run` |
| Compute/work budget ledger | store present | coordinator methods have no mission-tool callers | store tests | `not_run` |
| Cost-aware container sleep | no | fixed 30 min execution / 5 min repair idle | source | n/a |

## Snapshot and process rule

Cloudflare Container snapshots capture the writable root filesystem only. They do not capture memory or running processes. A restored container runs its entrypoint again. NyaNinja already treats a stopped computer as losing preview servers. Job metadata can survive on disk with dead PIDs and surface as `lost`. `computer_observe` reports restore, `processesPreserved: false` and lost jobs; it does not restart jobs automatically. Snapshot records now bind the snapshot id to a toolchain image identity. A failed restore falls back to the current image.

Project execution snapshots remain the durable source of truth for permitted `/workspace` text files. They are not VM snapshots.

## Duplicate or parallel artifact paths

These stores share infrastructure but not one artifact identity:

1. Chat build bundles in execution Durable Object storage.
2. Runner candidate files in R2 `projects/{projectId}/runner-artifacts/{digest}`.
3. Project binary assets in R2 `projects/{projectId}/assets/{sha256}`.
4. Mission image attachments in R2.

Large bytes stay out of model context. Build artifact serving still materializes the object in memory. Runner verifier reads return base64 JSON.

## Smallest remaining sequence

Keep Mission Reliability P0 work on its own branches. After this observation, genome, dependency-reuse and HEPHAESTUS slice:

1. Stream large build artifacts instead of buffering them in the Worker.
2. Connect the existing compute/work budget ledger to research/simulation dispatch.
3. Only then consider generated tools, compiled deterministic programs, or optional GPU adapters. Generated tools must not register themselves or widen privileges.

Environment identity is composed from the existing `computer_observe` receipt, lockfile or workspace digest, and restoration reference. Compatible reuse ignores live memory, disk and restore flags. A matching stamp plus present `node_modules` skips the install command. A matching verified-build identity plus present `dist`/`build` and a captured artifact skips the rebuild only when a later test still runs. Cached command success is not treated as independent proof. User project policy still protects lockfile paths, so chat workspaces typically reuse from the workspace digest. Toolchain reuse remains computational memory on the existing execution Durable Object, not a second memory store.

HEPHAESTUS compared two isolated candidates against the current install-reuse baseline. Reusing a verified build and retesting was selected. Skipping the test was rejected by independent verification. The admitted lesson is scoped to the declared Linux `project_build` conditions. Mission evolution cycle evaluation now consumes those executed candidate reports; it still does not promote repository changes.

Creative engines already present in the image remain environment capabilities. This slice observes them; it does not expand game, 3D or asset product surfaces.

Chat construction Missions now take a deterministic `computer_observe` before the first model call, compose a runtime capability snapshot from that receipt, and let `engine_runtime_probe` reuse the snapshot while the image identity is unchanged. A fresh container start without a snapshot clears the toolchain cache. Snapshot reuse is observation only: it is not rendering conformance, permission or a stored-asset receipt.

## Verification for this slice

Focused tests cover the observe script, toolchain reuse, restore reporting, environment genome compatibility, lockfile-pinned install reuse, verified-build reuse, HEPHAESTUS isolated candidates, poisoned-stamp rejection, disk-aware concurrency, local execution-agent receipt, working-set retention/invalidation, lost-job gap and tool ranking. Live Cloudflare container restore, paid-model tool choice, Browser Game Proof and production deploy are `not_run`.
