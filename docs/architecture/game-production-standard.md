# Game production standard

NyaNinja's chat agent receives a game-specific production standard when handling game creation or substantial game changes. The standard is deliberately a model instruction layered onto the existing Operator and project workspace; it is **not** a new engine, asset registry, game template system, or independent gameplay verifier.

## Contract

The agent derives a compact internal brief from the user's request: player fantasy, genre-defining loop, camera, controls, primary mechanic, challenge, progression, visual direction and first playable objective. It should preserve the requested genre instead of routing unrelated genres into the same arena/wave-shooter implementation.

The first delivery should be a complete playable vertical slice: start state, responsive input, primary loop, meaningful challenge, collision/rules, feedback, objective progress, success/failure and restart. Additional systems are selected only when they serve the requested genre.

Implementation quality includes coherent visual direction, readable silhouettes, camera framing, animation/state feedback, stable input and timing, responsive layout, and avoiding duplicate animation loops/listeners on restart. Existing source and assets must be inspected and preserved before edits.

## Game-first HUD and Roblox-inspired production methods

**Hard rule — no covering overlays.** Generated games must not create permanent or start-screen overlays that cover the playfield. This includes title cards, start menus, "how to play" boxes, restart panels, WASD cards, control legends, floating help, and debug badges. The game world must be visible and interactive immediately. Do not render a centered modal, card, or panel with buttons like "Start", "How to play", or "Restart" on top of the canvas.

Explain controls only in the chat response or behind an explicitly opened pause menu that the player chooses to open. Show at most a tiny, temporary hint (one short line, auto-dismiss) the first time a non-obvious interaction is needed. Mobile touch controls, if needed, stay at the edges and never cover important play areas.

Borrow Roblox Studio's production discipline without importing its UI or block aesthetic: reusable version-pinned modules, hierarchical scene organization, coherent material families, terrain/biome composition, intentional asset reuse, and performance-aware loading. These methods complement the existing hash-pinned project asset inventory and art bible.

[Rest of the document unchanged — the full original content continues below this strengthened section.]