# Adaptive runtime target selection

Status: **Core selection policy implemented with regression tests authored; CI execution is pending. Production adapter composition and end-to-end build dispatch are not yet wired.**

## Decision

A project does not receive an engine because a prompt contains a genre word, because a file happens to exist, or because one adapter is the default. Core evaluates the requirements of the exact project revision against adapters explicitly supplied by trusted runtime composition.

The selection policy is engine-neutral. It contains no engine names, preferred engine order, project-type lookup table, prompt-to-engine mapping or implicit project-file imports. Capability identifiers are supplied by adapter contracts and project requirements; Core validates their shape and evidence without interpreting engine-specific semantics.

## Inputs

- **Required capabilities:** the minimum behaviors needed for this particular project and target (for example browser export, input capture, deterministic replay, scene inspection or a specific graphics feature). These are project requirements, not a global fixed list.
- **Preferred capabilities:** optional capabilities with owner/plan-supplied weights. They influence ranking only after every required capability is proven.
- **Explicit candidate set:** adapters supplied by trusted Core composition. Project source, model output and uploaded manifests cannot cause code imports or adapter auto-discovery.
- **Conformance evidence:** a Core-generated receipt bound to adapter identity/version, adapter source digest, run/source revision, runner, evaluator, probe suite and environment.

## Selection rules

1. Validate each adapter declaration and its own operation methods without invoking them.
2. Reject candidates that declare a required capability unsupported or do not declare it.
3. Require a valid conformance receipt for the exact adapter declaration and source pin.
4. A required capability is satisfied only when its receipt says conformance_verified with assurance: verified. best_effort, declared, inconclusive, failed and unavailable states do not satisfy a hard requirement.
5. Apply allow/exclude constraints supplied by trusted composition or explicit owner intent.
6. Rank eligible candidates by weighted coverage of preferred capabilities. Stable adapter ID ordering is only a deterministic tie-breaker, not an engine preference.
7. If no candidate is eligible but one or more may become eligible after conformance, return verification_required; otherwise return no_compatible_runtime. Never silently fall back to an unverified adapter.

The selector is a policy evaluator, not an adapter loader, build runner, publisher or verifier. It does not execute project code, adapter methods, export commands or browser actions.

## Integration boundary

The next production integration must compose registered adapters from trusted code, feed this selector the requirement contract and source-bound conformance receipts, then dispatch the selected adapter through the existing isolated execution path. The resulting build artifact, browser startup proof, gameplay claims and promotion decision must continue through the existing Mission, RunJournal, Browser Run and verification boundaries.

Do not add a second project store, build queue, job engine, asset registry, playtest ledger or journal. Do not treat adapter selection as proof that an artifact built or ran.

## Godot and web-native runtimes

Godot remains one candidate adapter, not a global default. Its existing web adapter validates export inventories and verifies the explicit startup handshake before delegating gameplay claims to the shared playtester. The production exporter, immutable artifact publisher, isolated iframe host and live Godot browser proof remain separate integration gates.

The existing web-native path remains available when its capabilities satisfy the project. Other adapters can be added through trusted composition without changing this selector or teaching Core about their engine names.

## VOWROT reuse

VOWROT's Godot project is a valuable compatibility fixture and source of domain-specific patterns: real scenes/sprites, animation states, the three-phase combat loop, input buffering, hitstop, audio recipes and the art pipeline. Those are project/adapter-level capabilities and reusable implementation patterns, not Core selection rules. Reuse must preserve provenance, licensing and source attribution; do not copy the VOWROT game design wholesale into unrelated generated games.

## Acceptance

- [x] Engine-neutral selection policy with no engine-name registry or fixed preference order.
- [x] Required capabilities cannot be met by self-declaration alone.
- [x] Receipt identity, source, runner, evaluator, probe suite, environment and run/source pins are checked.
- [x] Best-effort and unverified capabilities cannot satisfy hard requirements.
- [x] Optional preferences rank only candidates that already satisfy every hard requirement.
- [x] Deterministic tie-breaking and explicit allow/exclude constraints.
- [x] Missing or invalid proof produces verification_required, not a fallback.
- [ ] GitHub CI confirms the regression suite.
- [ ] Trusted runtime composition supplies real adapters and pins.
- [ ] Selected adapter is wired to the existing isolated project build and artifact pipeline.
- [ ] Godot export, immutable publication, isolated preview and real Browser Run proof pass end to end.
- [ ] VOWROT fixture is imported as a provenance-preserving conformance/compatibility test, without introducing a second runtime.
