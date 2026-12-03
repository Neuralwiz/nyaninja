# Runtime-triggered visual capture

Status: **bounded pre/post-roll capture, deterministic RuntimeStateGate and Playwright 2D-canvas adapter implemented; production game-runtime wiring and WebGL readback remain not_run**.

## RuntimeStateGate

`createRuntimeStateGate` is Core-owned deterministic logic. It shares one monotonic `eventSeq` across recorded input events and gate findings. It currently evaluates:

- `ANTI_HIT_FAILURE`: attack cadence violates the configured cooldown;
- `RUNTIME_DESYNC`: state, telemetry or frame clocks disagree;
- `RUNTIME_STUCK`: sustained movement input with insufficient position and pixel change.

Findings bind the exact tick, timestamp, state digest and measured details. The gate does not promote patches or call a model.

## Playwright capture

`createPlaywrightCanvasCaptureAdapter` reads RGBA pixels from a same-origin 2D canvas backing store and submits them to the capture buffer with the same tick, timestamp, telemetry and input events. It deliberately rejects non-2D canvases; Three.js/WebGL requires an engine-owned readback adapter rather than a guessed screenshot timestamp.

The browser proof workflow now exercises a real Chromium session: it reproduces the cooldown AntiHit failure, samples the canvas before/at/after the event, flushes a pre/post-roll capture, and verifies the gate event sequence and frame digests.

## Triggered flush

The in-memory buffer retains a bounded rolling window and flushes only when it receives a typed gate event. It captures exact frame digests, input sequence, telemetry timeline and a digest over canonical metadata plus all frame bytes. Default window: 2 seconds pre-roll and 1 second post-roll.

The capture buffer marks trigger provenance as `unverified_gate_declaration`: a source string and state digest do not authenticate a producer. The browser proof demonstrates the Core gate path, but production integration must still bind the gate receipt to the authoritative run journal.

## Boundaries

Frame count, frame bytes, total retained bytes, pending captures, input-event payloads and metadata are bounded. Frames with mismatched dimensions, reordered ticks or duplicate event sequences fail closed. Browser video recording alone is not treated as synchronized evidence. The 20px telemetry strip remains structured metadata at this stage, not text burned into source pixels.
