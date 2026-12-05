# Temporal Video Intelligence v1

Status: **implemented deterministic analysis core; decoder/runtime integration not_run**.

This layer extends `src/reality/visual-evidence.mjs`; it does not replace the synchronized multi-pass evidence contract or create a second evidence store.

## Data path

`video/container → trusted decoder adapter → bounded seek plan → timestamped RGBA frames → temporal analysis → frame-digest-linked findings → existing Evidence Ledger`

The core deliberately accepts decoded RGBA frames instead of spawning FFmpeg or opening arbitrary URLs. A future adapter owns media decoding, codec support, process isolation, file/network permissions, output limits and provenance. The adapter must report the actual decoder version, input digest, seek timestamp and decoded presentation timestamp; requested timestamps must never be substituted for timestamps actually returned by the decoder.

## Implemented

- Deterministic, bounded sampling plans with uniform samples, first/last anchors and event-centered context; long timelines are sampled by index without materializing every requested timestamp.
- Explicit budget failure when mandatory event anchors exceed the frame budget.
- RGBA validation, dimension consistency and strictly increasing presentation timestamps.
- Hard bounds on decoded bytes, analysis grid dimensions and total frame-grid work; tampered analysis digests are rejected before findings or ledger append.
- Per-frame SHA-256 digests and a canonical analysis digest.
- Downsampled luminance sequence and adjacent-frame change measurements.
- Coarse block-matching motion vectors with confidence indicators.
- Heuristic scene-cut candidates.
- Findings that cite exact frame digests and distinguish measured observations from model hypotheses.
- An append helper that records the analysis as a typed observation in the existing Evidence Ledger, bound to the media artifact digest and analysis digest. Raw observations use `not_run`, never `passed`.
- Canonical decoded-frame manifests binding source digest, decoder/version, monotonic decoder PTS, frame byte digests, byte lengths and explicit per-frame runtime-clock synchronization.
- Deterministic second-stage burst plans ranking measured motion peaks, low-change intervals and near-black frames; each requested window cites its trigger frame digest.

## Trust and interpretation

A pixel transition is not a semantic event. Block matching is not a learned optical-flow model. A scene-cut candidate is not proof of an edit or gameplay transition. The module does not identify entities, infer hitboxes, reconstruct depth, understand goals, or claim causality. VLM findings must cite frame digests and remain hypotheses until checked against synchronized runtime state or independent evidence.

The analyzer does not retain source video or frame buffers in its result. Raw frames and media artifacts belong in the existing content-addressed artifact/evidence path, with retention and privacy policy applied by the adapter.

## Not implemented yet

- FFmpeg/browser decoder adapter and sandboxed process boundary; the current adapter capability record is self-declaration only, not sandbox proof.
- Persistent media artifact storage and production Operator/runtime invocation.
- Runtime capture from a live game.
- Core-owned conformance probes proving the actual decoder adapter's process, filesystem and network isolation.
- VLM semantic event classifier.
- Optical flow, segmentation, depth estimation and object tracking.
- End-to-end video-to-repair experiment.

These capabilities remain `not_run` until independently exercised.
