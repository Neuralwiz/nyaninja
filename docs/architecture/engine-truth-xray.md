# Engine-Truth X-Ray

Status: **engine-truth snapshot contract and deterministic overlay primitives implemented; live Three.js/Rapier/Godot adapters and rendered overlay remain not_run**.

## Authority rule

Engine-Truth is available only when an adapter declares `authoritativeStateRead`, `deterministic` and `readOnly`. Its snapshot binds the engine identity/version, world digest, exact tick and timestamp, entity transforms, collider geometry, collision events, raycasts, velocity vectors and z-depth.

This is not a claim that the adapter declaration itself is authenticated. The capability object is marked `adapter_declared_requires_runtime_probe`. A production adapter must prove that values come from the engine's authoritative state at the same tick.

## Snapshot and overlay

`createEngineXraySnapshot` normalizes and validates entity IDs, transforms, collider shapes, collision event sequences, ray directions/hits and source world digest. The canonical snapshot digest detects later mutation.

`createEngineXrayOverlay` produces renderer-neutral primitives:

- collider wireframes (AABB, box, sphere, capsule and mesh references);
- velocity vectors from exact position and velocity;
- depth markers;
- collision normals, penetration and impulse;
- ray lines and exact hit points/normals.

The overlay references the exact source snapshot digest. It does not infer geometry from pixels and does not call a model.

## Pixel-Only fallback

External apps or video-only sources must remain in the approximate pixel-analysis path. They must never be upgraded to `engine_truth` without authoritative engine state.

## Remaining integration

No production Three.js, Rapier or Godot adapter is wired yet. The current browser fixture is a 2D Canvas game and cannot prove 3D collider readback. The renderer for wireframe primitives, per-tick engine sampling, journal binding and adapter boundary probes remain `not_run`.
