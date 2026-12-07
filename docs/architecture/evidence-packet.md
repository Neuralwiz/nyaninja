# Deterministic Evidence Packet

Status: **v1 builder, verifier, Evidence Ledger binding and Chromium fixture proof implemented; VLM invocation and production media retention remain not_run**.

## Packet contents

`nyaninja/evidence-packet/v1` is a bounded, model-free packet built from one verified runtime capture:

- 4–8 PNG filmstrip frames with explicit `before`, `trigger` and `after` roles;
- per-frame PNG digest, byte length, dimensions and artifact-relative path;
- same-tick Engine-Truth snapshot and overlay digests;
- compact synchronized timeline with tick, timestamp, input, position, position delta, velocity, collision events and gate finding;
- deterministic critic findings, including the original RuntimeStateGate code and observed collider penetration;
- a canonical packet digest.

The builder verifies the underlying runtime capture, exact tick/time bindings, PNG manifest metadata and Engine-Xray snapshots/overlays before producing a packet. The independent verifier recomputes the packet digest and rejects altered image references, clock mismatches or incomplete temporal coverage.

## Evidence Ledger

The packet is appended as a second observation in the existing Evidence Ledger. It references the runtime capture, packet digest, PNG frame digests, Engine-Xray snapshot digests and overlay digests. Callers pass the same `missionId` used by the capture and Browser Run; the helper preserves it on the ledger entry so mission reconstruction does not depend on run-ID conventions. Both capture and packet entries are checked against the journal chain in the browser proof.

## Model boundary

No VLM call occurs in this stage. The packet contains deterministic observations and explicitly reports zero model calls and zero model hypotheses. A future model adapter must consume this packet, return strict schema output, and tie each hypothesis to a frame, tick, entity and falsifiable lever. Model output must never overwrite deterministic observations.

## Current proof scope

The real Chromium fixture captures four same-tick frames around a known collision and AntiHit failure, writes PNG files into the CI artifact, builds the packet, appends both ledger observations, and verifies the journal. This is a fixture/CI artifact path, not yet a production object store or a Three.js/Rapier/Godot integration.
