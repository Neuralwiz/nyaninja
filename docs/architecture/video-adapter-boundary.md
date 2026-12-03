# Video adapter boundary and two-stage sampling

Status: **manifest contract and deterministic burst planner implemented; FFmpeg/Bubblewrap decoder not_run**.

## Boundary

The Worker-facing Reality Core imports only deterministic analysis and manifest logic. It does not import FFmpeg, spawn processes, read arbitrary paths, or accept network URLs. Decoder implementations belong in an external execution adapter and must declare a capability record. The current capability contract requires `sandboxed: true`; this is a declaration to validate, not proof that a process was actually sandboxed.

## Frame manifest

`nyaninja/video-frame-manifest/v1` binds:

- zero-based `frameIndex`
- decoder-reported presentation timestamp `ptsMs` (strictly increasing)
- SHA-256 of the extracted frame bytes
- byte length and bounded total bytes
- optional explicit `runtimeTick` synchronization, including method, uncertainty and clock digest

PTS and runtime ticks are different clocks. No conversion is inferred. Unsynchronized frames have `runtimeTick: null`; partial synchronization is represented explicitly. The manifest itself has a canonical SHA-256 digest and records decoder identity/version.

## Two-stage sampling

The first pass remains a sparse overview. `createVideoBurstPlan` ranks deterministic signals already measured by the analysis core: motion magnitude, low-change intervals and near-black frames. It emits bounded high-rate time windows for an adapter to decode in a second pass. It does not decode frames, assert semantic events, or call a VLM. The adapter must return actual decoded PTS values for the burst and create a new manifest; requested seek timestamps are never substituted for decoded PTS.

## Security and status

No FFmpeg dependency is added to the Worker bundle. No shell command string or arbitrary URL interface is introduced. A future Bubblewrap adapter must use fixed executable arguments, local content-addressed input, a read-only filesystem view, no network namespace, bounded duration/output/frame count/resolution/bytes, a hard timeout and process termination. It must prove sandbox execution in integration tests before reporting `sandboxed: true` as observed capability.

Live capture, RuntimeStateGate ring buffers, Engine-Truth X-Ray, VLM Evidence Packets and counterfactual promotion remain `not_run`.
