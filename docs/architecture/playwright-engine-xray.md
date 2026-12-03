# Playwright Engine-Truth X-Ray proof

Status: **generic host-side Engine-Xray bridge implemented; fixture proof remains the only end-to-end engine integration. Production engine adapters and persistent X-Ray storage remain not_run**.

## Adapter boundary

`createPlaywrightEngineXrayAdapter` is a transport and verification boundary, not a Three.js/Rapier/Godot implementation. It accepts injected `readState` and `renderOverlay` operations, plus an explicit adapter ID, engine/version identity and capability flags. Its capability declaration is validated by the existing `nyaninja/adapter-contract/v1`; the X-ray capability object embedded in snapshots is a mechanically-derived domain projection, not a second authority. Core-owned conformance probes remain the only path from self-declaration to verified capability. This lets a production-specific adapter read engine-owned state and render the canonical overlay without importing engine packages into NyaNinja's deterministic Reality core.

The default bridge still targets the deterministic `window.__NINJA_GAME__` fixture API. A production integration must supply its own read and render operations and must prove that:
- state comes from the authoritative physics/scene runtime, not pixels or model inference;
- tick and timestamp match the paired capture exactly;
- entity transforms, collider shapes, collision events and supported raycasts are read-only snapshots;
- the renderer acknowledges the exact overlay digest and tick;
- the adapter's declared engine identity and capabilities match the runtime under test.

## Same-tick path

The bridge normalizes engine-owned transforms, collider shapes and collision events through `engine-xray.mjs`, hashes the snapshot and creates a renderer-neutral overlay. It rejects clock mismatches, engine identity mismatches, invalid snapshots and overlay acknowledgements for another tick/digest.

The Chromium fixture deliberately moves the player collider into a wall. It proves exact penetration/collision-normal evidence and that the overlay is present in captured pixels. This remains a fixture proof, not a production physics-engine adapter.

## Evidence binding

Capture timeline rows bind the exact tick, timestamp, snapshot digest and overlay digest. The Evidence Packet and Evidence Ledger retain references to these observations and PNG frame artifacts. Hashes provide content integrity; they do not prove that an arbitrary adapter told the truth.

## Remaining production work

- Implement and test a concrete adapter for the actual game engine used by the target runtime.
- Add Core-owned conformance probes against a real engine session and bind their receipt to the build/source/environment pins.
- Persist capture/X-Ray artifacts in a durable content-addressed store with retention and access controls.
- Keep VLM interpretation downstream of verified packets; no VLM invocation is implemented by this bridge.
