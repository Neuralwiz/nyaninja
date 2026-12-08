# Game asset production pipeline

NyaNinja uses one project-owned binary asset inventory. Generated, edited and processed files remain in the existing private R2 store and are indexed through the project coordinator. This pipeline does not introduce another asset registry, job engine or art database.

## Production path

1. **Understand and direct** — inspect the project, its existing asset inventory and the game contract. Derive a compact art direction and stable game-object identities from the actual project rather than selecting a fixed genre template.
2. **Generate or edit** — use the existing `game_asset_generate`, `game_asset_edit` and `game_asset_generate_set` tools. Their budget reservations, style bible, content-addressed storage and compare-and-swap behavior remain authoritative.
3. **Process non-destructively** — `game_asset_process` reads a hash-verified source object, applies deterministic raster operations and writes a new PNG derivative. The original object is never overwritten.
4. **Extract animation frames** — the same tool can slice an explicitly described grid into real PNG frame objects. It requires exact divisibility and distinct IDs/paths, and binds each frame to the same game object, animation state and sequence with contiguous indices.
5. **Compile the sequence** — `game_asset_sequence` independently reloads every stored frame, verifies its object metadata, bytes, SHA-256, dimensions and binding, then returns the runtime descriptor. The sequence builder accepts an explicit normalized `pivot` (`x` and `y` from 0 to 1), and the sprite animator preserves it in snapshots. The same optional pivot now travels through generated-set bindings or `game_asset_process.slice.pivot`, is validated and persisted with every frame in the existing project asset store, and is read back by `game_asset_sequence`. Sequence compilation rejects frames whose authored pivots disagree. NyaKit can consume the returned sequence descriptor directly as an animation state, use its frame URLs and per-state FPS, honor its loop setting (including holding the final frame for one-shot actions; one-shot clocks start on the entity's state transition rather than page-load time, and callers should supply a stable per-entity `animationId`), and transform the authored pivot through alpha-trim and padding so the same contact point remains stable after sprite cleanup. The pivot is authored metadata, not visually inferred.
6. **Integrate and prove** — the game source must use the descriptor in its actual update/render loop. A project build and Browser Run must then verify packaging, resource loading and visible frame changes. NyaKit's proof contract records the animation states and the distinct frame indices actually drawn per entity/state (`render.animationFrames`), including frame count, draw count and loop mode. When the compiled descriptor supplies its verified `assetId` and SHA-256, each actually rendered frame carries that exact identity/hash plus sequence ID into the same snapshot. The build pipeline now runs the project asset audit after this playtest and compares each registered animation-frame binding against those observed identities, hashes, sequence IDs, states and frame indices. Exact matches are marked `animationUse: rendered`; a hash/identity conflict fails provenance; a frame not observed in the exercised scenarios stays inconclusive rather than being called verified. This closes the immutable project inventory → compiled descriptor → actual draw → Browser Run audit chain without a second registry. A state being requested is not proof that its frames changed; `animated` becomes true only after at least two distinct frames were rendered. This proves playback activity and asset provenance, not aesthetic quality or correct gameplay timing. A successful processing call alone is not proof of game integration or visual quality.

## Ninja procedural 2D atlas factory

The Operator now exposes `game_asset_generate_procedural_sprite` when the private project asset store is configured. This is a bounded, deterministic port of Ninja's `ninja-sprite/v1` factory into NyaNinja's existing project-owned asset inventory:

- Produces actual RGBA PNG atlases for hero, enemy, boss, pickup and terrain roles; it does not call an image model or spend the paid image budget.
- Includes named animation frame rectangles, per-animation FPS/loop metadata and an authored ground pivot.
- Runs frame-level QA for empty frames, frozen animation, small-scale readability and ground-contact drift before storage.
- Stores the atlas as one immutable, hash-addressed project asset with a stable `gameObjectId` binding. It does not create another registry or a separate animation database.
- Returns the exact atlas descriptor. The Operator must save that descriptor with project source, load the stored PNG and drive named animation states from the real game loop. Build + Browser Run must prove the atlas is loaded and frames are actually drawn before it is described as integrated.

This factory is intentionally a stylized/pixel-art fallback and a zero-provider-cost option. It is not a substitute for painterly/high-fidelity generated art, arbitrary 3D models, automatic rigging, or a full 2D editor. The original source and the deterministic PNG encoder remain versioned in NyaNinja; the port keeps Ninja's procedural geometry/animation/QA method while reusing NyaNinja's R2 store, hashes, build hydration and evidence path.

## Combat feel runtime contract

NyaKit now includes a deterministic, project-authored combat state machine adapted from Ninja's `CombatCore` and the measurable feel principles in VOWROT's Godot implementation. A generated game can create it with `NyaKit.combat({ id, combo, inputBufferMs, killHitstopMs, hitQuery })` and advance it from the game's fixed/update loop.

- Attack definitions explicitly own windup, active and recovery durations, hitstop, damage, knockback, movement scale, turning rules and semantic hit/miss audio events. No VOWROT combo or timing is silently imposed on another genre.
- Input buffering is bounded and configurable. Hitstop pauses combat progression without silently consuming the queued input window.
- Hit candidates are queried by the game during the active window and de-duplicated per target unless the authored attack explicitly permits repeat hits.
- The runtime reports measured phase durations, confirmed hits, whiffs, current phase, movement scale and recent combat events.
- `NyaKit.contract().snapshot()` automatically includes those runtime-owned measurements under `combat.systems`. The existing Browser Run/playtest contract can therefore inspect the exact game's combat state instead of relying on chat claims or screenshots.
- The core is dependency-free and ships inside the versioned `nyaninja-kit.js` runtime. Each game supplies its own attack definitions and hit query.

VOWROT's 200 ms input buffer, measured attack phases, distinct hit/miss audio semantics, telegraphed boss attacks and deliberate dash invulnerability are retained as reference techniques in `benchmarks/vowrot/quality-floor.json`, not universal defaults. The next VOWROT-inspired increments are a configurable dash/evade timeline with verified invulnerability windows, telegraph-to-impact evidence, and a pooled semantic audio event layer. These should be added to NyaKit's existing runtime contract rather than introduced as a second engine or a parallel proof system.

## Current raster processor contract

- Inputs: project-owned PNG and JPEG game assets only.
- Outputs: PNG derivatives in `public/assets/`.
- Operations: crop, alpha trim, border-flood-fill cutout, resize, pad, flip, rotate, colour adjustment, outline and seamless-texture preparation.
- Sprite-sheet slicing: explicit rows/columns, 2–64 frames, exact grid division, one stable ID/path per frame.
- Bounds: 4 MiB source, 8 MiB per output, 4096 pixels per edge, 16,777,216 decoded pixels and at most 12 operations per request.
- Integrity: source SHA-256 and R2 metadata are checked before processing; derivatives are new immutable asset records; frame bindings use the existing project coordinator and CAS path.

The pixel algorithms are adapted from the raster toolkit in `Neuralwiz/Ninja`. The adaptation deliberately omits chat-text-to-operation heuristics: the Operator selects explicit operations from inspected image dimensions, composition and intended use. The toolkit uses platform compression streams and adds no runtime image-processing dependency.

## Explicit limitations

The current processor does not decode WebP, AVIF or animated GIF/video; it does not infer an unknown sheet grid, invent missing animation poses, pack multiple loose sprites into a compact atlas, estimate semantic pivots/collision polygons, or certify temporal consistency. It also cannot determine whether a cutout is aesthetically clean in every image. Unsupported inputs and ambiguous layouts must fail closed rather than be guessed.

The sequence builder and deterministic animator preserve an explicitly authored normalized pivot (`{ x, y }` in the 0–1 frame coordinate space) and expose it in animator snapshots. The asset tool schema, frame metadata storage, and sequence compiler now carry that value end-to-end and reject inconsistent frame metadata. This gives the renderer a stable anchor contract without pretending the system can infer foot positions or contact points from pixels. The caller must author and verify the pivot against the actual frames; NyaKit applies it during sprite loading, but does not estimate it from pixels.

These are extension points, not claims of existing capability. The next production-quality increments are broader decoder coverage, alignment-preserving alpha trimming across frame batches, measured pivot/anchor metadata, atlas packing with edge extrusion, frame-to-frame identity/motion diagnostics and visual Browser Run evidence. They should extend the same asset records and animation contracts.
