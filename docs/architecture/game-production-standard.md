# Game production standard

NyaNinja's chat agent receives a game-specific production standard when handling game creation or substantial game changes. The standard is deliberately a model instruction layered onto the existing Operator and project workspace; it is **not** a new engine, asset registry, game template system, or independent gameplay verifier.

## Contract

The agent derives a compact internal brief from the user's request: player fantasy, genre-defining loop, camera, controls, primary mechanic, challenge, progression, visual direction and first playable objective. It should preserve the requested genre instead of routing unrelated genres into the same arena/wave-shooter implementation.

The first delivery should be a complete playable vertical slice: start state, responsive input, primary loop, meaningful challenge, collision/rules, feedback, objective progress, success/failure and restart. Additional systems are selected only when they serve the requested genre.

Implementation quality includes coherent visual direction, readable silhouettes, camera framing, animation/state feedback, stable input and timing, responsive layout, and avoiding duplicate animation loops/listeners on restart. Existing source and assets must be inspected and preserved before edits.

## Verification boundary

The agent should build/test and inspect the exact current preview or built artifact when those capabilities are available. It should exercise the defining mechanic, restart and a success/failure transition with real browser input where supported. Render inspection is not gameplay proof; unavailable interaction testing must be reported as unverified.

This standard does not imply production-scale content, a real asset factory, multiplayer, durable game saves, full 3D or complete genre support. Those require implementation and independent evidence in their own right.

## Cursor-style project understanding

For a persistent game workspace, the agent has two bounded read-only navigation tools:

- `game_inspect_project` maps likely engine/framework signals, entry points, npm scripts, source-file counts, asset types and gameplay-related code signals.
- `workspace_search` performs literal text/symbol search across bounded text-file reads and returns file paths, line numbers, excerpts, hashes and versions.

The intended sequence is inspect → search relevant symbols/tests → read exact files and callers → make hash-guarded incremental edits → build/test → inspect the current artifact → exercise gameplay input where available → repair concrete failures. Search and source signatures are navigation evidence only; they do not prove a feature works. If execution or gameplay verification is unavailable, the agent must say so.


## Artifact gameplay observation

After a successful build, the chat runtime retains the exact signed artifact URL and digest for the current mission. `gameplay_probe_artifact` reloads that artifact in the persistent Browser Run, dispatches a bounded sequence of allowlisted keyboard inputs, and records before/after screenshots, canvas/DOM observations, runtime errors and the executed input trace. The action sequence is chosen from the controls discovered in source; it is not guessed by the tool. A new build invalidates the previous probe target, and the short-lived artifact capability must still be valid.

The observation status is only `observed`, `failed`, or `not_run`. `observed` means the browser executed the requested input sequence and returned bounded observations; it does not mean that movement, combat, collisions, progression, restart or a win condition worked. The agent must compare the evidence with the game contract, inspect source-backed state where available, repair concrete defects, and repeat build → probe. Full gameplay verification still requires a game-specific assertion contract and an independent evaluator.
