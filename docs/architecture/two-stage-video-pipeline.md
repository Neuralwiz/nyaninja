# Two-stage video analysis pipeline

Status: **sparse overview → deterministic anomaly windows → high-rate burst decoding implemented**. Live game capture and engine-truth telemetry synchronization remain `not_run`.

## Execution

`runTwoStageVideoAnalysis` is a host-side orchestrator. It receives a decoder adapter; it does not import or instantiate FFmpeg. The flow is:

1. Decode a bounded sparse overview (default 2 FPS).
2. Validate its canonical frame manifest and capability declaration.
3. Run the deterministic Reality video analysis.
4. Ask `createVideoBurstPlan` for bounded motion/frozen/near-black windows.
5. Decode each selected window at a higher rate (default 10 FPS), sequentially to bound peak memory.
6. Validate each burst manifest and analyze each burst independently.
7. Optionally append each analysis to the existing Evidence Ledger, linking the exact frame-manifest digest.

A burst with fewer than two decoded frames is retained as a manifest but marked `insufficient_temporal_frames`; it is not misrepresented as a temporal analysis.

## Trust and clock semantics

The adapter opens the source once with `O_NOFOLLOW`, validates metadata and reads bytes through that same file descriptor, then digest-checks a private copy before mounting it read-only. This avoids a final-component symlink swap between path validation and reading. The adapter's declared capability is checked, but remains an unverified self-declaration until Core-owned boundary probes establish host isolation, read-only input visibility and network denial. Decoder PTS is kept separate from runtime ticks. No runtime tick is synthesized by this pipeline.

The orchestrator performs zero model calls. VLM Evidence Packets are deliberately downstream of deterministic capture and are not implemented here.

## Limits

Overview and burst frame counts, dimensions, FPS, duration, output bytes and adapter timeouts are bounded by the adapter. Bursts execute sequentially rather than concurrently. The ledger records observations as `not_run` in accordance with the existing Reality evidence contract; a decoded clip is not automatically a game-quality pass.
