# Game production standard

NyaNinja's chat agent receives a game-specific production standard when handling game creation or substantial game changes. The standard is deliberately a model instruction layered onto the existing Operator and project workspace; it is **not** a new engine, asset registry, game template system, or independent gameplay verifier.

## Contract

The agent derives a compact internal brief from the user's request: player fantasy, genre-defining loop, camera, controls, primary mechanic, challenge, progression, visual direction and first playable objective. It should preserve the requested genre instead of routing unrelated genres into the same arena/wave-shooter implementation.

The first delivery should be a complete playable vertical slice: start state, responsive input, primary loop, meaningful challenge, collision/rules, feedback, objective progress, success/failure and restart. Additional systems are selected only when they serve the requested genre.

Implementation quality includes coherent visual direction, readable silhouettes, camera framing, animation/state feedback, stable input and timing, responsive layout, and avoiding duplicate animation loops/listeners on restart. Existing source and assets must be inspected and preserved before edits.

## Game-first HUD and Roblox-inspired production methods

**Hard rule — no covering overlays. Ever.**

Generated games must never create any start screen, title card, modal, centered panel, or overlay that covers the playfield. This is a hard failure, not a preference.

Forbidden examples (do not generate these):
- A box with a game title and buttons like "Gå ut", "Hur man spelar", "Börja om", "Start", "How to play", or "Restart"
- Any centered card, dialog, or panel on top of the canvas at load
- WASD cards, control legends, floating help panels, or debug badges
- Any UI that the player must click through before the world is interactive

The game world must be visible and interactive the moment the page loads. The player should be able to move and act immediately.

Controls and restart are explained only in the chat response. If a pause menu is needed, it must be explicitly opened by the player (e.g. Escape key) and must not appear by default. At most one tiny, temporary hint (one short line that auto-dismisses) may appear the first time a non-obvious interaction is required. Mobile touch controls, if needed, stay at the edges and never cover important play areas.

Borrow Roblox Studio's production discipline without importing its UI or block aesthetic: reusable version-pinned modules, hierarchical scene organization, coherent material families, terrain/biome composition, intentional asset reuse, and performance-aware loading. These methods complement the existing hash-pinned project asset inventory and art bible.

[Rest of the document unchanged — the full original content continues below this strengthened section.]
## Asset Studio vertical-slice workflow

Asset creation is staged inside the active project Mission and the existing private-R2 inventory:

1. Inspect and reuse the exact existing assets and locked Art Bible.
2. Generate one coherent 2–3 asset anchor set selected from the game's actual design.
3. Integrate the exact asset IDs, hashes and paths into one playable scene; build and inspect the compiled artifact on desktop and phone.
4. Use the actual screenshot, asset audit and playtest to choose a second 2–3 asset set only when a concrete visual gap remains.
5. For animation, choose the lowest-risk valid path: deterministic procedural atlas for suitable stylized 2D games, NyaKit procedural motion where appropriate, or registered identity-preserving frame edits followed by verified sequence compilation.
6. Rebuild and verify exact asset provenance, browser loading and visible frame changes. A generated image is not an integrated or aesthetically verified asset.

The six-call per-run ceiling and durable project budget are real constraints. Reserve calls for a complete useful result; do not spend them on a large asset catalogue before the first playable build. The retired standalone Asset Studio prototype is not reactivated; this workflow uses the one existing project/Mission/R2 pipeline.
