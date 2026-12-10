# Ninja game-generation adoption audit

**Reviewed:** 2026-12-10  
**Ninja:** `Neuralwiz/Ninja` `main` at `92e50ed9683bda0e33e4bbaf052504a64d385121`  
**NyaNinja:** `Neuralwiz/nyaninja` `main` at `2c8c4961ea6934a77aa76ad1863f28f75266b8d2`

This is a source audit and adoption decision, not a claim that every referenced capability is production-complete.

## Executive decision

Do **not** copy Ninja's game-generation stack wholesale. NyaNinja already contains substantial, more directly integrated versions of its most useful asset, playtest, evidence and repair concepts.

The most valuable remaining transfer is the **full-game playthrough concept**: distinguish a successful build and short input probe from a game that can actually reach its intended outcome. Bring this into NyaNinja through its existing signed-artifact Browser Run, gameplay contract, Mission journal and repair-verification path. Do not copy Ninja's Foundation-specific autoplay implementation or introduce another game runner.

## Capability comparison

| Concern | Ninja source | NyaNinja source | Decision |
|---|---|---|---|
| Prompt → game design | `src/game-spec.mjs`, `src/game-design-compiler.mjs` | `game-production-standard.md`, `game-requirement-contract.mjs`, `game-art-bible.mjs` | Adopt structured brief fields; do not transplant static archetype/template matching as the authority. |
| Cohesive asset creation | Asset Studio, asset plan, DNA, Vault, Doctor | `game_asset_generate_set`, style bible, project asset coordinator/R2, CAS and immutable hashes | Keep NyaNinja's project-owned asset inventory and style bible. |
| 2D raster + animation | Ninja raster tools and procedural sprite factory | `game-asset-pipeline`, `game-asset-set`, `game-asset-animation-sequence`, `game-asset-animation-runtime`, `game-asset-procedural-sprites` | The useful 2D factory/raster mechanisms have already been adapted. Improve their production-to-runtime hand-off rather than add another factory. |
| Asset use proof | Asset Vault bindings and runtime registry concepts | `game-asset-pipeline`, `asset-pack-integration`, `project-asset-audit`, NyaKit draw telemetry | Keep the current asset store and audit. Hash/binding matches and actual rendered use remain distinct from visual quality. |
| Playtest | Ninja self-play and `game-playthrough.mjs` | `artifact-playtest.mjs`, `artifact-gameplay-probe.mjs`, `gameplay-contract.mjs` | Adopt full-run outcome measurement as an additional, optional gate. |
| Adversarial checking | Ninja Skeptic and Reality Loop | `game-skeptic.mjs`, Skeptic ratchet, runtime capture and verifier | Already present in NyaNinja. Do not add a second skeptic or evidence loop. |
| Quality decisions | Ninja game-quality/visual quality modules | `game-quality-director.mjs` | Nya's director ranks existing actions from evidence; it does not itself execute or certify them. Improve evidence feeding, not another director. |
| Repair and verification | Ninja game repair/self-play loops | Mission repair, `repair-verification-orchestrator.mjs`, build + Browser Run receipts | Keep one Mission lifecycle and one repair/verification authority. |

## Important findings

### 1. NyaNinja already has a real 2D asset-production chain

The current NyaNinja asset-production documentation describes:

1. Generate or edit assets through existing project asset tools.
2. Store immutable bytes in the project-owned asset inventory.
3. Process raster sources non-destructively into new derivatives.
4. Slice explicitly described sprite sheets into real PNG frame objects.
5. Re-read and verify frame bytes, dimensions, hashes, object bindings and contiguous indices.
6. Compile an animation descriptor and use it in NyaKit.
7. Use Browser Run evidence to check whether the exact bound frames were actually drawn.

The document records the procedural sprite factory as a bounded adaptation of Ninja's `ninja-sprite/v1` into NyaNinja's current store. This is already the correct direction: reuse the proven mechanism, but keep one NyaNinja asset authority.

Known limitations remain explicit: unknown sheet grids and missing poses are not invented, temporal identity is not certified by raster processing alone, and a requested animation is not proof that frames were rendered. Preserve those boundaries.

### 2. Ninja's game compiler is a design reference, not a hard-coded router

Ninja's `compileGameDesign` produces a structured design with archetype, camera, movement feel, worlds, mechanics, bosses and verification requirements. This is useful because it makes implicit design decisions inspectable.

However, its source also uses a fixed set of archetypes, keyword recognition, camera profiles and deterministic world composition. Copying that as NyaNinja's decision authority would reintroduce a template-first system and could route unrelated prompts into the wrong game shape.

Transfer the **contract fields**, not the fixed genre router. The Operator should infer the design from the owner's actual prompt and existing project, then validate that the plan covers player fantasy and genre loop; camera and controls; primary mechanic and challenge; progression and first playable objective; visual direction and required assets; explicit, testable success/failure conditions.

The existing game requirement contract remains a completeness aid, not gameplay proof.

### 3. Full playthrough is the clearest missing transfer

Ninja's `src/game-playthrough.mjs` runs a game's own autoplay to an outcome and judges completion, time, health, progress, stuck time, boss difficulty and runtime errors. Its receipt is bound to the exact source and artifact hashes.

NyaNinja already has generic foundations for real browser interaction: the exact signed artifact, persistent Browser Run, CDP input, scenario plans, claims, gameplay telemetry and Skeptic evidence. Its current playtest is primarily a bounded scenario/claim exercise. The production standard explicitly says full gameplay verification still requires a game-specific assertion contract and an independent evaluator.

Adopt the **full-run acceptance layer** with these constraints:

- Optional, never assumed to exist for every game.
- Defined by the owner-grounded gameplay contract, not by a generic victory heuristic.
- Runs only against the exact current signed artifact.
- Bounded by time, action count and resource limits.
- Captures raw observations first; fixed NyaNinja code evaluates them.
- A missing autoplay/finish condition is `not_run`, not a pass.
- A defeat, crash, no-progress run or failed objective is recorded distinctly.
- Repair targets the same project and then repeats the same scenario against the new artifact digest.
- The result is a Mission receipt, not a second playtest database or scheduler.

Do not copy `window.__ninjaAutoplay` as a required runtime API: it belongs to Ninja's Foundation games and is not a universal contract for arbitrary imported games.

### 4. Reality Loop and Skeptic are already in NyaNinja

NyaNinja has game-specific Skeptic evidence, a verifier ratchet, runtime capture verification, a game quality director and an independent repair-verification orchestrator. These are implementations with focused tests, not merely names in a roadmap.

The missing value is better end-to-end composition: ensure the same owner requirement, source digest, artifact digest and scenario identity flow through build, playtest, skeptic, repair and final answer. Do not add another agent or loop to achieve that.

### 5. Asset Studio should stay internal

Ninja's production-workspace documentation treats Asset Studio as an internal Operator capability rather than an owner-facing editor. That aligns with NyaNinja's chat-first model.

Keep asset selection, generation, editing, processing and binding automatic and intent-driven. Do not introduce a separate editor page, a second asset registry, or a requirement that the owner manually choose a factory or animation pipeline.

## Recommended implementation order

1. Finish live-run visibility and stop safety using the existing Mission list and per-Mission Durable Object host. Status inspection must be read-only and never start model work.
2. Close the full-playthrough seam by extending the existing artifact playtest/gameplay contract with an optional bounded completion scenario and source/artifact-bound receipt.
3. Feed that receipt into the existing quality director and repair verifier so the next action is selected from actual failure evidence and the same scenario is rerun after repair.
4. Improve visual evidence with repeatable screenshots/camera conditions and readability checks, keeping visual observations separate from gameplay success.
5. Deepen genre-specific production profiles based on observed failures and actual project requirements rather than hard-coded genre assumptions.

## Architecture guardrails

- One Operator, one Mission journal, one project asset inventory, one repair lifecycle.
- No second job engine, queue, asset registry, project journal or quality director.
- No automatic model work from page loads, status checks, history reads or watchdogs.
- No positive claim without evidence bound to the current source/artifact.
- Keep `not_run`, `inconclusive`, `failed` and `verified` distinct.
- Existing project files and immutable asset versions remain the source of truth.
