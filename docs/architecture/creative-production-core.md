# Creative production core

Inspected baseline: `9a847af7b2243bb71e72d51c21915ccba9e69953` on `main`.

This is the current contract for the first operational creative slice. It extends the existing Operator, Mission, ToolRegistry, budget, evidence and project asset inventory. It does not add a second scheduler, journal, vault or agent loop.

## Working path

User intent stays on ordinary Studio chat. The Operator discovers capabilities, then may call:

1. `creative_capability_discover`
2. `neural_geometry_generate` or `neural_geometry_reconcile`
3. `laboratory_mesh_inspect`
4. `creative_asset_doctor`
5. `creative_asset_promote`
6. `creative_checkpoint_bind`

Publication authority remains `putProjectAsset`. Studio delivery reuses `chatAsset` and `chat.asset_ready`. The Operator tool bindings live in `src/runner/creative-production-tools.mjs` so Core stays independent of product adapters.

## Provider

The first hosted adapter is `fal-ai/trellis-2`, Microsoft TRELLIS.2 image-to-3D. It is not TRELLIS.2 Turbo and not original TRELLIS. Text-only requests need an image input from a chat attachment, a stored project image, or a public HTTPS URL. Missing `FAL_KEY` blocks paid generation. The procedural factory remains an explicit separate tool and is never a silent substitute.

Unknown provider fields stay `unknown`. Commercial eligibility fails closed before paid execution. Unknown external job outcomes are reconciled by persisted provider job id and are not blindly resubmitted.

## Laboratory and verification

CPU inspection uses the existing execution container when available, plus Worker-side Asset Doctor checks on the actual GLB bytes. Neural-static verification does not require a humanoid rig, Idle clip or closed solid unless the intended use asks for those properties.

Godot headless is not in the current container image. Gate E remains `not_run` until a version-pinned engine is added in a later slice.

## Recovery

Checkpoint records distinguish pending from recoverable. A recoverable checkpoint needs Mission identity, journal sequence and a snapshot handle or verified reconstruction binding plus a workspace manifest digest. Atomicity across Durable Object storage and Cloudflare snapshots is not claimed. Current Cloudflare container snapshot retention is 30 days from creation or last restore; snapshots remain an optimization, not the only copy of user work.

## Live gates

A mocked provider does not satisfy Gates A–F. Live neural generation, paid settlement, container execution, Studio preview, interruption/restore and Godot import stay `not_run` until owner-authorized secrets, budget and deployment exist.
