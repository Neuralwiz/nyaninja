# Runtime-triggered visual capture

Status: **bounded pre/post-roll capture state machine implemented; Playwright frame acquisition and a production RuntimeStateGate producer remain not_run**.

## Contract

`createRuntimeTriggeredCaptureBuffer` is deterministic in-memory logic. A trusted runtime sampler pushes one RGBA frame and one telemetry snapshot for the same `tick` and `timestampMs`, together with ordered input events. The buffer copies frame bytes and retains a bounded rolling window.

Only a typed gate-event declaration with `source: RuntimeStateGate` and one of these codes can trigger a capture. The buffer marks its provenance `unverified_gate_declaration`; the source string and state digest do not authenticate the producer. A future RuntimeStateGate adapter must bind the producer identity and gate event to Core-owned evidence before the trigger can be treated as authoritative:

- `RUNTIME_STUCK`
- `RUNTIME_DESYNC`
- `ANTI_HIT_FAILURE`

A trigger must identify an exact buffered tick, a monotonic `eventSeq`, and a SHA-256 digest of the gate's state. The buffer does not infer a gate failure from a screenshot.

## Triggered flush

The trigger snapshots available pre-roll and retains subsequent frames until the configured post-roll duration has elapsed. The completed evidence contains:

- exact frame tick/timestamp/digest references;
- the gate trigger and state digest;
- input events in sequence order;
- a compact synchronized timeline with tick, event sequence, input, FPS, player position/velocity and collision events;
- a digest binding the canonical metadata and all raw frame bytes.

The default window is 2 seconds before and 1 second after the trigger. Frame count, per-frame size, total retained bytes and pending captures are bounded. Frames with different dimensions, reordered ticks or duplicate event sequences fail closed.

## Integration boundary

This module does not import Playwright, a game engine, FFmpeg or a model. A future host adapter must supply actual runtime frames and telemetry from the same tick, and a real RuntimeStateGate must emit the trigger event. Browser video recording alone is not considered synchronized capture. The 20px telemetry strip can be rendered by a later presentation adapter; this packet carries the same fields as metadata instead of burning text into source pixels.
