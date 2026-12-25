# Creative Compute Fabric

Status: implemented as a bounded Operator capability on `cursor/creative-compute-fabric-81b5`. Not live. Not independently verified in production.  
Inspected baseline: `main` `9a847af7b2243bb71e72d51c21915ccba9e69953`  
Date: 2026-12-25 (Europe/Stockholm)

This is one capability family on the existing Operator, Mission identity, project asset inventory, Doctor, receipts, budget ledgers and `NyaNinjaExecutionAgent` container. It is not a second agent, Mission engine, journal or Vault.

The engineering-core pause in [Engineering core focus](../strategy/engineering-core-focus-2026-12-21.md) still describes the default product queue. This document records an owner-requested foundation slice. Default chat construction remains `chat_asset_compile_graph` and the procedural Factory.

Missing, stale or unbound evidence stays `not_run`. Model prose is not a receipt.

## Runtime identity

| Surface | Existing home | Role in this slice |
|---|---|---|
| Operator / chat tools | `creative_compute_run`, `creative_laboratory_probe`, `creative_compute_resume` | Progressive job, laboratory probe, freeze resume |
| Publication authority | Project asset store + R2 `GAME_ASSETS` | Immutable GLB entries with SHA-256 |
| Doctor | `inspectChatAssetGlb` | Structural gate before store |
| Fallback | `produceChatAsset` → Ninja Asset Factory | Default when neural path is unavailable or rejected |
| CPU Laboratory | `NYANINJA_EXECUTION` / `NyaNinjaExecutionAgent` | Probe, Blender/Trimesh post-process, snapshot handle |
| Repair sandbox | `NyaNinjaRepairSandbox` | Not used for creative post-process |
| GPU | Hosted `fal-ai/trellis-2` | External CUDA only |
| Snapshots | Existing `snapshotContainer` on `durable_object` policy | Filesystem freeze/resume |

`wrangler.jsonc` already schedules both containers with `scheduling_policy: "durable_object"`. A policy migration is not required for this slice. Changing Durable Object namespaces remains out of scope.

NyaNinja does not use `NINJA_SANDBOX` / `NINJA_TERMINAL` or `ninja-production-workspace/v1`. Those names belong to the separate Ninja product. Publication stays on the project asset store. `src/asset3d/asset-vault.mjs` remains disconnected.

## Mission schema

`nyaninja/creative-production-job/v1`

| Field | Meaning |
|---|---|
| `jobId` | Stable id derived from project, mission, brief, image and quality |
| `projectId` / `missionId` | Existing Operator identity |
| `brief` | Owner concept, max 1200 chars |
| `imageUrl` | Optional public HTTPS concept image for TRELLIS.2 |
| `quality` | `draft` → 512, `standard` → 1024, `high` → 1536 |
| `budgetUsd` | Job ceiling, also reserved on the existing Mission/project asset ledgers |
| `allowNeural` / `allowFactoryFallback` | Explicit path switches |
| `idempotencyKey` | Hash of the normalized inputs |

Step states stay separate: `planned`, `queued`, `running`, `produced`, `rejected`, `not_run`, `fallback`.

Progressive steps:

1. `concept`
2. `geometry_candidate` — TRELLIS.2 draft, or Factory fallback
3. `selection` — Doctor must pass
4. `geometry_winner` — higher resolution only after a neural winner and remaining budget
5. `cpu_postprocess` — existing Linux computer
6. `rigging` — existing Factory rig if present; SkinTokens is `not_run`
7. `animation` — existing clips if present; Kimodo is deferred/`not_run`
8. `validation` — Doctor again
9. `runtime_evidence` — Godot headless smoke when the binary exists; gameplay stays `not_run`

## Adapter interfaces

Neural provider:

- `id`, `generate({ imageUrl, quality, budgetUsd, signal })`
- License gate before network I/O
- Budget preflight using published fal prices: $0.25 / $0.30 / $0.35
- Timeout, cancellation, GLB magic check, result-host allowlist
- Receipt: `nyaninja/neural-provider-receipt/v1` plus license receipt

There is no separate hosted TRELLIS.2 Turbo endpoint. Draft quality uses the same `fal-ai/trellis-2` model at resolution 512 and fewer sampling steps.

Hunyuan3D 2.1 is rejected with `CREATIVE_PROVIDER_LICENSE_FORBIDDEN`.

CPU Laboratory:

- Fixed commands only: probe, post-process, Godot smoke
- Dispatch through `executionAgent.executeTerminal`
- Output bytes read with existing `readContainerFile` (1 MiB cap)
- Snapshot handle read from the existing terminal snapshot record

Godot headless is the first engine adapter. The current production image does not install Godot. Missing Godot returns `GODOT_HEADLESS_NOT_INSTALLED` and `runtime: not_run`.

Pixal3D, SkinTokens and Kimodo are named future adapters. They are not configured in this slice.

## Vault, Doctor, runtime binding

A candidate is stored only after Doctor passes. Identical SHA-256 reuses the existing inventory row. Neural meshes use Doctor profile `generic` because TRELLIS.2 output is typically unrigged. Factory fallback keeps the existing rigged-character Doctor path inside `produceChatAsset`.

Stored does not mean bound, previewed, imported into Godot, or used in gameplay. Those remain later receipts.

## Fallback, freeze, resume

Fallback order:

1. Neural draft if `FAL_KEY`, public image URL, budget reservation and provider success all exist
2. Otherwise `produceChatAsset({ action: 'create' })` on the existing Factory
3. If Factory cannot satisfy the brief, the job is `rejected`; no substitute mesh is invented

Freeze writes `nyaninja/creative-mission-freeze/v1` with mission step state, laboratory receipt hash and snapshot handle. Resume restores the snapshot only when the handle verifies, the 30-day TTL has not expired, and the image identity matches. Restore does not revive memory or processes.

Baseline snapshot = image/environment identity. Mission snapshot = one job's filesystem after work. They are not interchangeable.

## Laboratory receipt

`nyaninja/creative-laboratory-receipt/v1` binds:

- observed tool names, versions and paths
- package presence
- image identity and snapshot id when known
- environment hash
- `cuda: false`, `gui: false`
- `conformance: not_run`

The current image already contains Blender, FFmpeg, Python and MuJoCo. Probe scripts are copied into the image. Trimesh, Open3D, OpenVDB, meshoptimizer, glTF Validator and Godot are inventoried when present and reported missing otherwise. This slice does not claim those packages are installed.

## Production constraints

- Paid neural calls require the existing Mission + project asset budget adapters. Missing budget fails closed and falls back to Factory.
- `FAL_KEY` is a Worker secret. It is allowlisted into the chat handler and never placed in the container.
- Private R2 objects are not public TRELLIS inputs. The neural path needs a public HTTPS `imageUrl`.
- Container file capture for declared outputs remains 256 KiB. Laboratory GLB read uses `readContainerFile` up to 1 MiB. Larger meshes stay unpublished from the laboratory path.
- Snapshot TTL is 30 days and refreshes on restore. Snapshots are not a permanent backup.
- Dynamic image/instance selection is not enabled. Both containers still boot `container/Dockerfile` image `base`.

## Verification

Unit tests cover license denial, budget preflight, fal queue success/timeout, Factory fallback, Doctor rejection, snapshot TTL/image mismatch, laboratory receipt hashing and tool registration contracts. Live fal calls, live Cloudflare snapshot restore, Godot smoke on a rebuilt production image, Browser Game Proof and production deploy are `not_run` for this slice.
