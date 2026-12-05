# Video adapter boundary and two-stage sampling

Status: **frame manifest and deterministic burst planner implemented; decoder adapter not_run**.

## Boundary

The Worker-facing Reality Core imports only deterministic analysis, manifest and burst-planning logic. It does not import FFmpeg, spawn processes, read arbitrary paths, or accept network URLs. Decoder implementations belong in an external execution adapter.

The video adapter capability record is a self-declaration. Its validation result is explicitly `declaration_validated / unverified_self_declaration`; a value such as `sandboxing: declared` is not proof of process isolation. A production decoder must pass Core-owned conformance probes in its actual runner before the capability can be upgraded.

## Frame manifest

`nyaninja/video-frame-manifest/v1` binds:

- zero-based frame index;
- decoder-reported presentation timestamp (PTS), strictly increasing;
- SHA-256 of extracted frame bytes and byte length;
- bounded total frame bytes and frame count;
- optional explicit runtime tick synchronization, including clock identity, epoch, method, uncertainty and clock digest.

PTS and runtime ticks are different clocks. No conversion is inferred. Unsynchronized frames have `runtimeTick: null`; partial synchronization is represented explicitly. The manifest has a canonical SHA-256 digest. This detects accidental/tampered metadata changes but is not a signature or source-authenticity proof.

## Two-stage sampling

The first pass remains a sparse overview. `createVideoBurstPlan` validates the analysis digest and ranks deterministic signals already measured by the analysis core: motion magnitude, low-change intervals and near-black frames. It emits bounded high-rate time windows for an adapter to decode in a second pass. Every trigger binds to a source frame digest.

The planner does not decode frames, assert semantic events, or call a VLM. The adapter must return actual decoded PTS values for the burst and create a new frame manifest; requested seek timestamps are never substituted for decoded PTS.

## Security and status

No FFmpeg dependency is added to the Worker bundle. No shell command string or arbitrary URL interface is introduced. A future Bubblewrap decoder adapter must use fixed executable arguments, local content-addressed input, a read-only filesystem view, no network namespace, bounded duration/output/frame count/resolution/bytes, a hard timeout and process termination. It must prove sandbox execution in integration tests before reporting isolation as a verified capability.

Live capture, RuntimeStateGate ring buffers, Engine-Truth X-Ray, VLM Evidence Packets and counterfactual promotion remain `not_run`.
