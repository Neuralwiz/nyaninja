# Reality Vision evidence contract v1

NyaNinja uses one engine-neutral evidence format for 2D and 3D game runtimes. The deterministic Reality core owns synchronization, bounded evidence validation, pixel measurements, canonical digests and packet verification. Host-side adapters supply engine-owned state and render buffers without importing engine packages into the Worker-facing core.

## Implemented evidence path

The current main branch contains:
- RuntimeStateGate-triggered bounded pre/post-roll capture and a same-origin Playwright 2D canvas adapter.
- Engine-Xray snapshot and overlay contracts for transforms, colliders, collision events, velocity vectors, depth and optional raycasts.
- A Playwright Engine-Xray bridge with injectable engine-state reader and overlay renderer callbacks. The default end-to-end proof still uses the NyaNinja 2D fixture; production Three.js/Rapier/Godot adapters are not yet implemented.
- PNG frame artifacts, deterministic Evidence Packets and Evidence Ledger/journal binding.
- A deterministic temporal video analysis core, sparse overview/burst planner and host-side FFmpeg Bubblewrap adapter.

## Capture and synchronization

A multi-pass frame may contain same-tick RGBA buffers for `rgb`, `physics`, `lighting` and `ai`. Tick, timestamp and dimensions must match. Engine adapters own the rendering and extraction of colliders, hitboxes, raycasts, depth/light buffers and AI labels; the core never assumes a specific renderer or physics engine.

Runtime ticks and video presentation timestamps are different clocks. No conversion is inferred. Unsynchronized video frames retain `runtimeTick: null`; partial synchronization must state its clock identity, epoch, method, uncertainty and clock digest.

## Deterministic diagnostics and Evidence Packets

The core can measure luminance, frame changes, coarse motion and temporal anomalies without a model. Evidence Packets bind selected PNG filmstrip frames, same-tick Engine-Xray snapshots/overlays, synchronized timeline rows and deterministic critic findings. Packet verification recomputes digests and rejects clock mismatches or altered references.

These signals are evidence, not universal aesthetic truth. Low-contrast and stuck thresholds require calibration for the game, art direction, display transform and accessibility target. A deterministic flag is not automatically a promotion decision.

## Trust boundaries and remaining work

A capability declaration is not attestation. Hashes establish content integrity, not the truth of an adapter's source observations. Production adapters must pass Core-owned conformance probes bound to source/build, runner, evaluator, probe-suite and environment pins.

The fixture-backed browser proof is implemented. Production Three.js/Rapier/Godot integration, a durable production media store/retention service, VLM invocation, model-hypothesis verification and counterfactual baseline/candidate promotion remain `not_run` until connected and independently tested.
