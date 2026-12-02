# Reality Vision evidence contract v1

NyaNinja uses one engine-neutral evidence format for 2D and 3D game runtimes. Engine adapters may supply render passes and telemetry, but the core contract owns synchronization, bounded event evidence, deterministic pixel measurements and evidence digests.

## Capture contract

A multi-pass frame contains four same-tick RGBA buffers: `rgb`, `physics`, `lighting`, and `ai`. Tick, timestamp and dimensions must match. The adapter owns rendering colliders, hitboxes, raycasts, depth/light buffers and AI labels; the core never assumes Three.js, Rapier or a specific renderer.

Event contact sheets are six same-sized source frames arranged 3×2. The standard event window is offsets -200ms through +300ms at 100ms intervals. The source frames remain independently addressable by digest; the contact sheet is a model-facing summary, not the only retained evidence.

Telemetry is captured at the exact same tick and timestamp. The v1 bounded contract includes player input, position, velocity, HP, renderer frame time/FPS/draw calls/lights, and at most five nearest enemies with state, HP and hitbox-overlap signal.

## Zero-model pixel diagnostics

- Global luminance mean and standard deviation.
- Optional player-region luminance/saturation and local background luminance separation.
- Sustained stuck suspicion requires movement input held for the configured interval, position delta below threshold, and pixel delta below threshold.

These are deterministic heuristics, not universal aesthetic truth. Low contrast thresholds must be calibrated per art direction, display transform, scene and accessibility target. A low-contrast flag is evidence for review, not an automatic universal rejection.

## Relative visual review

A later critic adapter should compare a fixed target/style anchor, baseline capture and candidate capture in the same scene/camera/tick protocol. It must return criterion-level differences (readability, silhouette, contrast, composition, combat feedback), cite the frame digests, and be allowed to answer inconclusive. Absolute 1–10 aesthetic scores are not promotion gates.

## Trust boundaries and status

The core validates packet shape and tick alignment. It does not claim that a renderer actually drew the supplied buffers, that telemetry is authentic, or that a model's visual interpretation is correct. Runtime adapters must bind evidence to build/source revision, scene, camera, engine version and event sequence. Hashes provide content integrity, not truth.

This first slice supplies deterministic evidence contracts and pixel analysis. It does not yet include a browser/game runtime adapter, GPU debug-pass renderer, screenshot encoder, persistent artifact store or VLM provider call. Those remain explicit `not_run` until connected and independently tested.
