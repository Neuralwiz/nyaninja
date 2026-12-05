# Game production standard

NyaNinja's chat agent receives a game-specific production standard when handling game creation or substantial game changes. The standard is deliberately a model instruction layered onto the existing Operator and project workspace; it is **not** a new engine, asset registry, game template system, or independent gameplay verifier.

## Contract

The agent derives a compact internal brief from the user's request: player fantasy, genre-defining loop, camera, controls, primary mechanic, challenge, progression, visual direction and first playable objective. It should preserve the requested genre instead of routing unrelated genres into the same arena/wave-shooter implementation.

The first delivery should be a complete playable vertical slice: start state, responsive input, primary loop, meaningful challenge, collision/rules, feedback, objective progress, success/failure and restart. Additional systems are selected only when they serve the requested genre.

Implementation quality includes coherent visual direction, readable silhouettes, camera framing, animation/state feedback, stable input and timing, responsive layout, and avoiding duplicate animation loops/listeners on restart. Existing source and assets must be inspected and preserved before edits.

## Verification boundary

The agent should build/test and inspect the exact current preview or built artifact when those capabilities are available. It should exercise the defining mechanic, restart and a success/failure transition with real browser input where supported. Render inspection is not gameplay proof; unavailable interaction testing must be reported as unverified.

This standard does not imply production-scale content, a real asset factory, multiplayer, durable game saves, full 3D or complete genre support. Those require implementation and independent evidence in their own right.
