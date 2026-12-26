# Creative Compute Fabric

Status: consolidated candidate from overlapping PRs #672, #673 and the complementary Doctor checks in #674. Live Fal/Voyager calls, production secrets, Godot smoke, Laboratory restoration and Cloudflare Container postprocess remain `not_run` until executed. #674's second creative tool catalog is not kept.  
Inspected baseline: `main` `9a847af7b2243bb71e72d51c21915ccba9e69953`.  
Date: 2026-12-25 (Europe/Stockholm).

This is a capability on the existing Operator, Mission journal and project asset inventory. It is not a new agent, Mission engine, Vault or scheduler. Organic, creature and cinematic briefs reject when neural geometry is unavailable. Explicit procedural mode may still use the factory.

Missing, stale or unbound evidence stays `not_run`. Model prose is not a receipt.

## Runtime identity

| Surface | Existing home | Role in this fabric |
|---|---|---|
| Operator / chat tools | `createChatAssetTools` + runner `createCreativeComputeTools` | Plan, preflight, produce, resume |
| Asset inventory | `putProjectAsset` / R2 `GAME_ASSETS` | Immutable GLB bytes + SHA-256 |
| Doctor | `inspectChatAssetGlb` via `inspectCreativeComputeGlb` | Structural GLB checks; neural drafts also reject fully degenerate meshes |
| Procedural fallback | `creature-graph` + `asset-factory-core` (SDF / surface nets) | Explicit procedural mode, or non-neural briefs when the neural path cannot run |
| CPU Laboratory | `NyaNinjaExecutionAgent` (`NYANINJA_EXECUTION`) | Blender/FFmpeg/Python inspection |
| Repair sandbox | `NyaNinjaRepairSandbox` | Not used: egress denied |
| Budget | `createMissionAssetCostBudget` + project asset ledger | Reserve before any neural call |
| GPU | none on Cloudflare Containers | Fal TRELLIS.2 and Voyager TRELLIS.2 Turbo only |

`src/asset3d/asset-vault.mjs` stays disconnected. Publication authority remains the project asset store.

## Mission schema

`nyaninja/creative-compute-job/v1`

- **Inputs:** `projectId`, `brief`, optional `conceptAssetId` + hash, `mode` (`auto` \| `neural` \| `procedural`), `refine`, `maxUsd`, optional `seed`, optional `providerJobId` for resume.
- **Steps:** `concept` → `geometry_draft` → `selection` → `geometry_refine` → `cpu_postprocess` → `rigging` → `animation`.
- **Budget:** reserve the provider ceiling before the HTTP call; settle with provider or conservative estimate.
- **Evidence:** asset id, path, SHA-256, Doctor report, license receipt, laboratory preflight, provider request id. `visualQuality` and `gameplay` stay `not_run`.
- **States:** `planned` → `queued` → `running` → `produced` \| `rejected`. Terminal states do not move backwards.

## Adapter contracts

Neural geometry (`nyaninja/neural-geometry-adapter/v1`):

- `available()`, `reservationUsd()`, `generate()`, `cancel()`
- Hosted only. Download URLs must be HTTPS on `fal.media`, `fal.run`, `queue.fal.run` or `voyager.so`.
- Hunyuan3D / Hunyuan3D 2.1 is rejected before any network call (EU/UK/KR territory exclusion).

Implemented adapters:

- Fal `fal-ai/trellis-2` queue API. Official price used as reservation: $0.25 / $0.30 / $0.35 for 512 / 1024 / 1536.
- Voyager `trellis-turbo` jobs API. Current published price is 1 credit per draft. Credit-to-USD depends on the plan; reservation stays a conservative $0.05 until a job credit mapping is observed.

CPU Laboratory (`nyaninja/cpu-laboratory-adapter/v1`):

- Dispatches through the existing execution Durable Object `observeComputer` + `executeTerminal`.
- Preflight receipt `nyaninja/creative-laboratory-preflight/v1` is reused when `toolchainIdentity` is unchanged.
- Current image has Blender, FFmpeg and Python. Trimesh, Open3D, meshoptimizer and Khronos glTF Validator are absent; those checks stay `not_run`.
- `scheduling_policy` remains `durable_object`. Changing it is a migration and is not required for this slice.
- Snapshots capture filesystem only (`processesPreserved: false`).
- Terminal capture is capped at 256 KiB, so Blender writes a small inspect JSON. Derivative GLB publication stays `not_run`.

SkinTokens rigging and Kimodo animation are adapter slots only. This slice leaves them `not_run`. Pixal3D multi-view is not wired.

## Vault, Doctor, runtime binding

1. Bytes are hashed with SHA-256.
2. Doctor inspects the exact bytes. Neural drafts use the generic profile; factory fallback uses the rigged-character profile.
3. A passing candidate is stored with `putProjectAsset` as `kind: model`, `scope: product`, content type `model/gltf-binary`.
4. Role records `creative-compute:<jobId>:<provider|factory>:candidate`.
5. Re-running the same job identity reuses the stored hash (`IDEMPOTENT_REUSE`) and does not spend again.
6. `chat_asset_bind` and Studio preview can consume the stored GLB. Binding is not gameplay proof.

The disconnected `asset-vault.mjs` head protocol is not used.

## Fallback rules

| Condition | `auto` | `neural` | `procedural` |
|---|---|---|---|
| Owner asked for procedural | factory | factory | factory |
| No Fal/Voyager key | rejected when the brief requires neural production; otherwise factory | rejected | factory |
| No stored concept image | rejected when the brief requires neural production; otherwise factory | rejected | factory |
| Remaining budget below draft cost | rejected when the brief requires neural production; otherwise factory | rejected | factory |
| Provider timeout still queued/running | return `queued`/`running` + request id | same | n/a |
| Doctor fail or provider error | factory | rejected | n/a |
| Hunyuan requested | rejected | rejected | n/a |

TRELLIS is image-to-3D. A concept image must already exist in the project inventory. This slice does not spend the xAI image budget to invent one.

## Operator tools

- `creative_compute_plan` — compile the job, no spend, no write.
- `creative_compute_preflight` — Laboratory receipt on the existing Linux computer.
- `creative_compute_produce` — run the pipeline from chat intent.

Default construction remains `chat_asset_compile_graph`. The fabric is an additional capability, not a replacement planner.

## Production notes

- Optional secrets, not currently in the production secret inventory: `FAL_KEY`, `VOYAGER_API_KEY`. Without them the neural path stays dark. Organic or cinematic briefs reject instead of substituting the factory. Explicit `procedural` mode may still use the factory.
- Logs are Mission `emit` events: `creative.compute_planned`, `_queued`, `_produced`, `_fallback`, `_rejected`.
- Cancellation aborts the provider job when a request id exists and settles the reservation as failed.
- Worker `cpu_ms` is 120000. Fal/Voyager polling is bounded to 75 s and may return `queued` for Mission resume.
- Project asset budget defaults to USD 5. One Fal 512 draft plus one 1024 refine already costs about USD 0.55.

## Next steps and known risks

1. Add `FAL_KEY` / `VOYAGER_API_KEY` only after an owner decision; then run one bounded live draft and keep the receipt.
2. Do not change container `scheduling_policy` unless a measured scheduling failure appears.
3. Image update for meshoptimizer, glTF Validator, Trimesh/Open3D needs a container rebuild and a new preflight identity.
4. Large GLB and texture bytes stay in the existing project asset store and binary hydration path. Terminal text capture is not an artifact transport.
5. TRELLIS default meshes are dense; this adapter caps `decimation_target` at 80k, Doctor hard-fails above 180k triangles.
6. Voyager credit accounting needs a verified USD mapping before treating $0.05 as provider cost.
7. Self-hosting TRELLIS is out of scope: Containers have no CUDA, and nvdiffrast remains a commercial-license question.
8. Hunyuan3D stays forbidden in the EU.
9. SkinTokens / Kimodo / Pixal3D need the same budget, license and Vault path before they can run.
10. Live Cloudflare laboratory restore and production `/health` for this candidate are `not_run`.
