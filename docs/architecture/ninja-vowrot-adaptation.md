# Ninja and VOWROT capability adaptation

This document records what was inspected in `Neuralwiz/Ninja` and `Neuralwiz/vowrot`, what already exists in NyaNinja, and what is deliberately adapted rather than copied. NyaNinja remains the only production source of truth.

## Source revisions inspected

- Ninja: `92e50ed9683bda0e33e4bbaf052504a64d385121`
- VOWROT: `0b19795a14debd1e4a47ce83d4ee1ee480e5807a`
- NyaNinja: `0b4a87593ef5de41144943b4085337ddbdebc511` before this adaptation

## Capability transfer map

| Source | Existing NyaNinja equivalent | Decision |
|---|---|---|
| Ninja `src/sprite-factory.mjs` | `src/core/game-asset-procedural-sprites.mjs` | Already ported. Keep the NyaNinja implementation and its project-owned R2/hash/binding path. Do not copy a second factory. |
| Ninja asset raster toolkit | `src/core/game-asset-raster-tools.mjs`, `src/core/game-asset-raster-tool.mjs` | Existing adapted raster path. Extend its explicit bounded operations rather than introducing a Python image pipeline. |
| Ninja Asset Vault | NyaNinja project asset coordinator, durable project asset store and asset manifest | Reuse the useful concepts—immutable versions, provenance, role bindings, usage and lineage—but not the Vault SQL schema or a second global asset registry. |
| Ninja Asset DNA / factory planning | NyaNinja game asset manifest, game-specific art direction and Asset Studio tools | Retain stable game-object identities and coherent style direction. Let the current project brief determine its visual language. |
| Ninja `CombatCore` | NyaKit runtime | Adapted in this change as a configurable combat state machine with measured phases, buffered input, hitstop, hit/miss events and bounded hit-target handling. |
| VOWROT player combat | NyaKit combat core and the VOWROT quality reference | Preserve principles such as deliberate windup/recovery, readable impact, measured input response and optional movement commitment. Do not hard-code VOWROT timings into unrelated games. |
| VOWROT boss/arena systems | NyaNinja game contract, playtest claims and game-specific encounter design | Reuse telegraph → response window → impact → recovery, phase transitions and spatial readability as design/evidence patterns. Do not transplant the Confessor or arena scripts as a universal template. |
| VOWROT procedural SFX | Existing NyaKit WebAudio synth and game-authored event hooks | Keep one runtime audio layer. Next useful adaptation is semantic event routing and voice pooling, with distinct authored signals for telegraphs, hits, whiffs, interrupts and boss phase changes. |
| VOWROT `tools/pipeline/build_assets.py` | Existing NyaNinja raster processor and sprite QA | Reuse techniques: alpha key/despill, silhouette cleanup, pose extraction, stable ground pivots, contrast and squint/readability checks. Add only where they fit the existing deterministic processor and project asset records. |
| VOWROT Godot project | NyaNinja Godot web runtime adapter | Treat it as a real-engine fixture/reference, not a copied game template. NyaNinja still needs its own pinned exporter, project adapter, artifact publisher and isolated runtime origin. |

## Newly adapted runtime capability

NyaKit exposes:

```js
const combat = NyaKit.combat({
  id: 'player-combat',
  inputBufferMs: 180,
  combo: [
    { id: 'light', windupMs: 120, activeMs: 80, recoveryMs: 180, hitstopMs: 35, damage: 10 }
  ],
  hitQuery: (attack, comboIndex) => queryActualTargets(attack, comboIndex)
});
```

The example values are illustrative only. Each project must author its own attack definitions and collision query. The runtime validates bounds, de-duplicates hits per target, measures actual phase durations, distinguishes whiffs from confirmed hits and exposes current combat state.

The shared `NyaKit.contract().snapshot()` automatically includes runtime-owned combat measurements under `combat.systems`. This makes combat state available to the existing artifact gameplay probe and claim ledger. It does not claim that a game is good merely because it uses the helper; the project must still exercise the mechanic in the exact built artifact.

The runtime implementation is in `src/core/game-runtime-kit.mjs`, covered by `test/game-runtime-kit.test.mjs`, and shipped through the existing versioned `nyaninja-kit.js` installer (`nyakit/1.0.7`).

## VOWROT reference is a floor for comparison, not a recipe

`benchmarks/vowrot/quality-floor.json` already captures VOWROT's concrete measured anchors: input buffering, attack phase timings, dash invulnerability window, camera framing, palette constraints, hit/miss audio semantics, and evidence policy. These values are useful when comparing a similar action game under a matched test context. They must not be copied as defaults for a platformer, tactics game, narrative game or other genre.

## Remaining high-value adaptations

1. **Dash/evade timeline:** configurable duration, cooldown, direction lock, invulnerability window and collision evidence. The test must prove both protected and unprotected frames against the exact artifact.
2. **Telegraph evidence:** connect enemy attack state, visible/audible warning, impact and recovery to the same event timeline. A boss attack is not verified by a screenshot of its windup.
3. **Semantic audio routing:** one pooled runtime audio system with authored event IDs and evidence counters; no second audio engine.
4. **Pose and pivot QA:** preserve one ground/contact anchor across animation frames, report silhouette/readability at gameplay scale, and keep source frames plus derivatives hash-linked in the existing project asset store.
5. **Godot production path:** pin the Godot editor/export template, import the project, export Compatibility/single-threaded web artifacts, publish the exact files to the isolated runtime origin, then run the Godot startup probe and the shared gameplay claim ledger.

## Non-goals

- Do not copy VOWROT's story, characters, art, palette, boss or mechanics into other games.
- Do not reintroduce Ninja's separate Asset Vault database, a parallel job runner or a second mission journal.
- Do not call a generated sprite atlas, a successful export or a visible canvas proof of complete gameplay or artistic quality.
- Do not mark missing engine execution, gameplay telemetry or visual review as a pass.
