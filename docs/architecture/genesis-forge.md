# Genesis Forge

Status: designed future track. Not implemented, not connected, not tested as a production graph, and not live.  
Inspected: 2026-12-24 (Europe/Stockholm)  
Source of truth: GitHub `development` `c09895a1c9908885bfc1dd3d62e79c0bf3bb248f` (tree `b43ac6800b8cfe339ae17d8c3c1605c8c1883824`) and GitHub `main` `edb1dbc1c2f575776ed03007fee29f3f33d9ad47` (tree `09d2a450debfd51a4832f522841feb7a5cd11eb8`). The trees differ after later engineering-core integrations. Cited 3D, Godot, container and Mission-binding sources were re-read on `c09895a1`.

This document is an architecture and reuse contract. It does not authorize a second runtime, and it does not claim a new deployment or playable world. Any later construction work must reuse the shared Autonomous Engineering Core in [Engineering core focus](../strategy/engineering-core-focus-2026-12-21.md) and AGENTS.md rule 13.

Missing, stale, contradictory, or unbound evidence stays `not_run`. Model prose is not a receipt.

## Decision

Genesis Forge is one production graph on the existing Operator, Mission identity, project workspace, asset inventory, journal, and evidence path.

It is a later composition of capabilities NyaNinja already owns. A world brief, asset revision, construction receipt, and playtest result remain Mission evidence. They do not become a second scheduler, registry, journal, or memory store.

The current workshop can compile a bounded morphology graph, store a GLB candidate, preview it in Studio, and bind hashes into a game workspace. That workshop is narrower than an autonomous game studio.

## State vocabulary

| State | Meaning in this document |
|---|---|
| Designed | Specified here. No new implementation is claimed. |
| Implemented | Source exists in the inspected revision. |
| Connected | The live Operator or production build path calls that source. |
| Tested | A repository test covers the module. Connection is a separate fact. |
| Live | A deployed Worker revision has been observed doing the work. This document records no live Genesis Forge evidence. |

## Current workshop

Inspected on `development` `c09895a1c9908885bfc1dd3d62e79c0bf3bb248f`.

| Capability | Source | State |
|---|---|---|
| Original 3D construction | `chat_asset_compile_graph` in [src/core/chat-asset-tools.mjs](../../src/core/chat-asset-tools.mjs) compiles [src/asset3d/asset-graph.ts](../../src/asset3d/asset-graph.ts) through the SDF sculptor in [src/asset3d/ninja-factory.ts](../../src/asset3d/ninja-factory.ts) | Connected when the project asset store is available. Deterministic repairs in [src/asset3d/asset-graph-repair.mjs](../../src/asset3d/asset-graph-repair.mjs) may parse JSON graphs, convert degree-range Euler keys to radians, and raise cell once to the voxel budget. Compilation and structural Doctor checks are not visual proof. |
| Graph limits | Same compiler | Implemented: 32 materials, 96 joints, 128 primitives, 16 clips, shapes `capsule`, `ellipsoid`, and `box`, cell `0.025`–`0.25`, voxel budget `400000`. Clips may carry root motion and named events. |
| Revision candidate | [src/asset3d/asset-revision.ts](../../src/asset3d/asset-revision.ts) | Connected to graph compile. The candidate records compilation `passed` and leaves visual, animation, and persistence `not_run`. |
| Live storage | `storeCandidate` writes `putProjectAsset` into the project inventory | Connected. Graph JSON is stored in the project workspace under a content hash. |
| Recipe factory | [src/assets/factory/asset-factory-core.js](../../src/assets/factory/asset-factory-core.js) | Implemented. Operator create and modify return `GENERAL_CONSTRUCTION_PREFERRED` and prefer graph construction. |
| Motion measurement | [src/asset3d/motion-inspector.mjs](../../src/asset3d/motion-inspector.mjs) | Connected to graph compile and inspection. Measurement is exported world position. The receipt returns `visualQuality: 'not_run'` and `physicalValidity: 'not_run'`. |
| Vault, format verifier, DNA, world manifest | [src/asset3d/asset-vault.mjs](../../src/asset3d/asset-vault.mjs), [src/asset3d/asset-verifier.mjs](../../src/asset3d/asset-verifier.mjs), [src/asset3d/asset-dna.mjs](../../src/asset3d/asset-dna.mjs), [src/asset3d/world-asset-manifest.mjs](../../src/asset3d/world-asset-manifest.mjs), [src/asset3d/asset-graph-tool.mjs](../../src/asset3d/asset-graph-tool.mjs) | Implemented. The vault, graph tool, DNA binding, and format verifier are exercised by `test/asset-graph.test.mjs` and `test/asset-verifier.test.mjs`. `composeWorldAssets` has no caller and no dedicated test in the inspected tree. The project asset store remains the publication authority. `asset-vault.mjs` is not imported by the Worker chat path. None of these modules is imported by the Worker chat compile path. The vault requires coordinator methods `readAssetHead`, `commitAssetHead`, and `readAssetRevision`, which the inspected `src/` tree does not implement. The format verifier returns `not_run` when no pinned Khronos `validateBytes` host is supplied. World composition returns `runtime: 'not_run'`. |
| Blender | [container/Dockerfile](../../container/Dockerfile) installs the distribution `blender` package. `engine_runtime_probe` can inventory it. Chat guidance, cinematic helpers, and GLB chunk import exist. | Container capability. Probe receipts keep `conformance: 'not_run'`. There is no typed Blender adapter. The distribution package is not evidence of Blender 5.3. |
| Godot | Planners and runtime probes under [src/adapters/game/](../../src/adapters/game/) | Implemented with unit tests. The Laboratory Dockerfile installs checksum-pinned Godot 4.7-stable and matching export templates, then fail-closed headless import/build/export verification. Production `project_build` probes the Laboratory toolchain and calls the existing Godot pipeline only after conformance and publication boundaries exist. Missing Godot or templates stay `blocked`/`not_run`. Publication, browser runtime, and gameplay stay `not_run` until those boundaries exist. See [Godot Web Runtime](godot-web-runtime.md). |
| 2D game assets | [src/core/game-asset-plan.mjs](../../src/core/game-asset-plan.mjs), [src/core/game-asset-pipeline.mjs](../../src/core/game-asset-pipeline.mjs) | Connected 2D sprite and SVG path. The pipeline states that binary 3D ingestion is unsupported. See [Game asset production](game-asset-production.md). |
| World experiment | [src/core/world-experiment-tool.mjs](../../src/core/world-experiment-tool.mjs) | Connected simulation receipt for a discrete arena fixture. It is not a world builder. |
| Studio preview | [demo/studio/asset3d/asset-viewport.js](../../demo/studio/asset3d/asset-viewport.js) | Implemented WebGL inspection of stored GLB bytes. The inspected repository has no Three.js runtime. |
| Mission bindings | [src/runner/mission-production-bindings.mjs](../../src/runner/mission-production-bindings.mjs) | Default production profiles are workspace read, list, write, edit, revision-pinned repository observe, and Laboratory checkout, inspect, construct, verify, export and writeback prepare. Asset generation, `project_build`, playtest, and Godot export remain chat-tool capabilities. |
| MuJoCo | Container venv `mujoco==3.3.5` | Physics helper reachable by probe and terminal. Not connected to game production. |
| Unreal, Rigel3D | No matching source in the inspected revision | Absent. |

Existing game contracts that a later graph must reuse, rather than replace, include [Game production standard](game-production-standard.md), [Asset production](../product/asset-studio.md), [Game Engineering Lab](game-engineering-lab-integration.md), and the claim-ledger playtest path.

## Production graph

A later implementation derives the graph from the owner brief. Dependencies come from that brief. A boss, arena, clip, or quest exists because the brief requires it.

```mermaid
flowchart TD
  brief[WorldBrief]
  graph[WorldProductionGraph]
  mission[ExistingMissionAndOperator]
  assets[AssetIdentityAndRevisions]
  construct[ConstructionAdapters]
  verify[IndependentVerification]
  brief --> graph
  graph --> mission
  mission --> assets
  mission --> construct
  construct --> verify
  verify --> graph
```

Contract:

1. The world brief derives requirements, stable asset identities, dependencies, and acceptance checks.
2. Each construction step is a Mission task with revision, parent hash, budget, permit, and verifier. Writes stay serial. Independent revision-pinned reads may later use the observation engine, after that engineering-core work is verified.
3. A changed rig, size, attack range, or collision volume invalidates dependent clips, arena checks, and playtests. Stale dependents stay `not_run` until they are checked against the new revision.
4. The deterministic asset graph remains the editable source of truth. An external constructor, including a later Blender adapter, returns bytes and a receipt. Graph identity stays bound to the project, asset, parent version, graph hash, and GLB hash.
5. Rig-aware generation is the design principle: geometry, skeleton, skin, clips, collision, and gameplay events are produced and checked together. A static mesh with a skeleton attached afterward is incomplete for this contract.
6. Verification stays split. Format, structure, motion measurement, rendered appearance, physics, runtime load, gameplay, and human review are separate results. A compiled GLB is an asset candidate. It is not a playable world.

## Engine roles after the pause is lifted

These roles apply only after the entry gate below. They are not current work.

| Role | Intended use | Boundary |
|---|---|---|
| Current graph and project inventory | Editable construction source and stored candidates | Remains the identity and storage authority. |
| Blender | Later typed headless adapter for construction the graph cannot yet express | Probe the actual container first. Keep editable source. Export is inspection interchange, not proof that native capabilities survived. |
| Godot | Fast browser runtime already designed in this repository | Finish the existing fail-closed export, publish, isolated origin, and playtest path before adding another game engine. |
| Studio WebGL viewport | Inspection of GLB, clips, and revisions | Inspection is not gameplay proof. |
| MuJoCo | Physical checks of mechanisms and contacts | Used for those checks. Gameplay proof stays on the playtest path. |
| Unreal | Possible later premium runtime | Absent today. Any future adapter needs project import, asset handling, editor automation, build, runtime, and playtest receipts. |

## Research context

The following external releases are research context only. None of them was verified against this runtime, and none is a NyaNinja capability.

- Unreal Engine 5.9, announced 2026-12-10, including experimental browser export and experimental AI animation. Those features stay untrusted until compatibility and performance tests exist.
- Blender 5.3, released 2026-11-10, including native Gaussian splat import. The inspected container installs the distribution Blender package.
- Rigel3D, NeurIPS 2026, as a research reference for joint geometry and skeleton generation. It is not a dependency to import.

Gaussian splats, if used later, are a visual reference. Playable collision needs a separate geometry representation.

## Later program

This order is recorded for a later program. None of these steps is authorized by this document.

1. Connect the existing revision, vault, format verifier, and motion receipt path.
2. Deepen motion checks beyond world position, keeping visual and physical claims separate until they are measured.
3. Add a bounded headless Blender adapter with source retention, GLB export, and independent inspection.
4. Wire the existing Godot export, publish, isolated origin, and playtest path.
5. Bind world, asset, motion, gameplay, and engine tasks onto the existing Mission DAG.
6. Only then attempt a bounded vertical slice, such as THE SHATTERED REALM.

## Entry gate

Later implementation starts only when all of the following are true:

- The owner lifts the 2026-12-21 pause.
- The engineering-core acceptance path is no longer the active queue.
- Each step reuses the current Operator, Mission identity, project inventory, journal, and evidence path.

Until that gate, game generation, asset production, 3D, Godot product expansion, and robotics stay paused. Existing code and project data stay preserved.

## Non-goals

- A second Operator, Mission engine, journal, project registry, or memory store.
- Treating a concept image, compiled GLB, structural Doctor pass, or motion sample as a finished game.
- Claiming Unreal, Blender 5.3, Rigel3D, Godot production export, or a playable vertical slice from this document.
- Mixing this track into current engineering-core pull requests.
