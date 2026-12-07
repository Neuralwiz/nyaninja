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

The capture buffer marks trigger provenance as `unverified_gate_declaration`: a source string and state digest do not authenticate a producer. `verifyRuntimeCapture` recomputes every frame digest and the canonical metadata-plus-pixels digest, and `appendRuntimeCaptureEvidence` binds the verified capture, gate state digest, input stream, timeline and frame digests into the existing Evidence Ledger. The caller supplies the same `missionId` as the originating Browser Run; the helper persists it alongside `runId` and `projectId`. The ledger's journal chain is verified in the browser proof; authenticity remains unsigned unless a configured ledger signing key is supplied.

## Boundaries

Frame count, frame bytes, total retained bytes, pending captures, input-event payloads and metadata are bounded. Frames with mismatched dimensions, reordered ticks or duplicate event sequences fail closed. Browser video recording alone is not treated as synchronized evidence. The 20px telemetry strip remains structured metadata at this stage, not text burned into source pixels.
