# Playwright Engine-Truth X-Ray proof

Status: **fixture-owned 2D engine state, exact collider/collision snapshots, renderer overlay and capture/ledger digest binding implemented; production Three.js/Rapier/Godot adapters remain not_run**.

## Same-tick path

The browser proof fixture now exposes a read-only `getEngineXrayState()` contract. The host-side Playwright adapter:

1. Reads the engine-owned tick and timestamp.
2. Rejects a clock mismatch against the capture sample.
3. Normalizes entity transforms, collider shapes and collision events through `engine-xray.mjs`.
4. Hashes the normalized snapshot and creates a renderer-neutral overlay.
5. Sends the overlay back to the fixture renderer before the paired canvas pixels are read.

The fixture's known collision case deliberately moves the player collider into a wall. The engine reports the exact penetration and collision normal; the overlay draws both collider wireframes and the collision normal over the game image. The Chromium proof samples a pixel on the collision-normal line after capture to establish that the overlay is present in the captured RGBA bytes, not merely returned as metadata. This is a deterministic fixture proof, not a production physics-engine adapter.

## Evidence binding

Each capture timeline row can carry an `engineXray` reference containing the exact tick, timestamp, snapshot digest and overlay digest, plus a `frameArtifact` reference containing the PNG digest and byte length for that same tick. The capture verifier rejects mismatched clocks or malformed digests. The browser proof persists the actual PNG frames under `artifacts/browser-game/runtime-capture/`, re-reads them and verifies their digests before upload. The existing Evidence Ledger receives typed references for each X-Ray snapshot, overlay and PNG alongside raw frame, input, gate and timeline references.

The timeline digest binds these references into the capture evidence digest. The CI proof artifact retains the PNG bytes and the selected X-Ray snapshot/overlay payload. This is a reproducible CI artifact, not yet a durable production artifact store or retention service.

## Trust boundary

The adapter reads an explicit fixture API and does not infer engine state from pixels. Its capability declaration is not a cryptographic attestation. Production Three.js/Rapier/Godot adapters, renderer integration, runtime boundary probes and persistent X-Ray artifact storage remain `not_run`.
