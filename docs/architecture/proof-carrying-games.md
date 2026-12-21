# Proof-carrying games

Status: implemented (2026-12-06). Owner surface: `project_build` in the one Mission Core.

## Problem

Generated games were declared "klart" from screenshots and model self-reports. The Ashen
Crown run (2026-12-06, 14 min) claimed loot, inventory, boss phases and animations that were
never exercised; sprites shipped with opaque JPEG backgrounds; a new game reused the previous
game's assets because "Nytt uppdrag" only rotated the mission inside the same project.

## Design

1. **Requirements are registered from the owner's actual request.** Before implementation, the agent calls `game_register_requirements` and decomposes the request into distinct observable objectives. Each objective carries an exact contiguous `sourceText` excerpt from the owner prompt, a concise outcome and a relative importance. The Worker validates every excerpt against the original owner goal and hashes the contract. This is a per-project model-derived requirement set, not a genre checklist; registration is not implementation or proof. The older deterministic `CLAIM_CATALOGUE` remains a compatibility signal, not the complete requirement set.
2. **Every game exposes a test contract.** `NyaKit.contract({snapshot, arrange, controls})`
   publishes `window.__NYANINJA_GAMEPLAY__`: source-owned state plus `arrange(name)` hooks
   that set up a situation (near_enemy, loot_nearby, boss_arena, low_hp …) through the real
   simulation. Arranging only positions; the effect must still come from real input.
3. **Autonomous playtester.** After a green build, `runArtifactPlaytest`
   (`src/adapters/game/artifact-playtest.mjs`) runs one Browser Run call per scenario with
   real CDP keyboard/mouse events against the signed artifact, collects before/after
   snapshots and frames, and renders an asset contact sheet.
   Movement proof uses an idle control of the same duration as the movement keys, adapted
   from Ninja `src/game-playfield-proof.mjs` at `74e0d348326542cc99519e1c717c904483ec071c`.
   Ambient motion cannot prove keyboard movement. The existing `__nyaPlaytest` probe also
   records delivered key events, frame gaps and canvas visibility, adapted from Ninja
   `src/runtime-observer.mjs` at the same commit. A hidden, tiny or stalled playfield fails
   `game_starts`. Delivery of a key is not itself movement proof. Planka world-state diffs
   are already the browser observation path and are not copied again. Genre composers,
   world templates and Ninja storage stay out.
4. **Ledger.** Every registered owner objective must map to a project-authored test claim and a real-input scenario. Unmapped objectives remain explicit `not_run` rows and are counted in `requirementCoverage`; they cannot disappear because the project omitted a test. The contract digest, plan digest and artifact digest are retained together. `evaluateClaimLedger` turns the run into rows `proven | failed |
   not_implemented | not_run` with evidence, method (`input` vs `arranged_input`) and
   frames; verdict `proven | partial | unplayable | not_run`.
5. **Ledger is binding.**
   - `summarizeProjectOutcome` checks the latest real build, the captured artifact digest and any later gameplay probe. A newer failed attempt, conflicting probe or mutation invalidates older success. Before saving the answer, the Worker rereads the workspace revision and the scoped asset inventory, which can change independently of source files.
   - Repeated build calls are bound to the workspace revision, requirement contract and scoped asset inventory. Read tools follow the current revision. Mission follow-ups retain the accepted goal beyond the rolling chat window.
   - Studio can preview a streamed artifact provisionally. A final play action requires passing gameplay evidence for that project and artifact digest. The signed URL is omitted from the durable build receipt.
   - `withGameLedgerAnswerPolicy` rejects answers that claim unproven features.
   - The deterministic Swedish protocol is appended to the final answer.
   - `createGameFinishGuard` (agent loop `finishGuard`) refuses to finish while the final
     revision is unbuilt/untested and gives one repair pass for refuted claims; the build
     budget allows one closing build when the revision changed after the limit.
6. **Style-locked assets.** `game_asset_generate_set` takes a `styleBible` (palette, camera,
   lighting, outline, scale) reused for every set, generates sprites on flat magenta and
   tiles seamless, up to 6 per set, 3 in parallel with per-asset progress.
   NyaKit removes the key background (edge flood fill, soft matte, despill), trims,
   foot-anchors, normalises height, fixes tile seams, animates single images procedurally
   and draws VFX fallbacks instead of bare shapes; its QA feeds the `sprite_alpha` and
   `animation` claims.
7. **Clean projects.** Studio "Nytt spel" creates a new projectId (own workspace, R2 assets,
   budget). "Mina spel" lists games across all projects known to this browser. The 60-version limit keeps the latest proven game pinned even when newer candidates fail. A newer proven version or explicit user deletion releases the pin.
8. **Named continuation.** Studio recognizes explicit requests such as “Fortsätt utveckla och förbättra Askkvakt-spelet.”
   A switch requires exactly one matching local project title and an authenticated `/games` response
   confirming the same title at the current workspace revision. When a working copy is available it takes
   precedence over historical titles. A switch opens the existing workspace in a fresh conversation.
   Only the requested text travels in a short-lived, single-use draft, and the destination is checked again
   before submission. Ambiguous names, missing access or conflicting revisions leave the draft unsent.
   A generic “Fortsätt” stays in the current conversation. This does not discover projects from other browsers.
   While a project preview is open, continue and repair requests stay on that same project. On a leftover start screen, a repair request that names the current game also stays; an unrelated description does not. Studio keeps the existing chat available during play: beside the game on a wide screen, and as a panel over the still-loaded game on a phone. A game-related continuation or repair message can attach a fresh preview screenshot; ordinary chat does not request an image. Studio accepts only the matching capture ID for the active preview generation and URL. Failed, timed-out, superseded or closed previews never fall back to a cached frame. The sandboxed preview's self-reported screenshot is context, not independent proof. Closing Studio on a phone returns the chat without unloading the preview artifact.

## Boundaries

- No second loop or journal: the playtester is a step inside `project_build`; the guard
  and policy read receipts the agent loop already wrote.
- Browser Run limits: 24k code, 120 s per call, base64 redacted in structured results, so
  frames are fetched in dedicated calls. Total playtest budget 150 s.
- A ledger proves behaviour of the exact artifact digest it ran against, nothing more.
  Artistic quality is not proven; the contact sheet is shown for human judgement.
- `game_inspect_project` may read `dungeon-graph.json` and `nav-grid.json`. Those receipts
  prove room/gate/key topology and walkable cells only. Adapted from Neuralwiz/Ninja
  `src/game-dungeon-graph.mjs` and `proveNavGrid` at
  `74e0d348326542cc99519e1c717c904483ec071c`. Missing files stay `not_run`. Locked gates
  stay closed until their key is reachable from the start room. Nav points must be integer
  cells inside the grid. A truncated topology file stays `not_run` rather than invalid JSON.
  A graph that declares keys and locked gates still needs the playable game to enforce those
  locks; the topology receipt does not prove that the seal can be picked up or that the gate opens.
- After a signed playtest, `buildGameplayRealityFeedback` scores requested claim fidelity
  against the ledger. A moving canvas is not proof of loot, combat or a boss. Unmeasured
  requested mechanics stay `not_run`. Visual criteria for an action-RPG brief stay
  `not_run` until screenshots are actually reviewed.

## Verification

- With Playwright installed, run `node scripts/run-playtest-proof.mjs --check --out artifacts/playtest-ok`
  and `node scripts/run-playtest-proof.mjs --check --broken --out artifacts/playtest-broken`.
  Set `STUDIO_SMOKE_CHROME` to select an installed Chromium binary. Both runs must boot without page errors and capture frames.
  The normal fixture must prove 22/22 claims. The broken fixture must refute melee attacks and return a partial verdict.
  Each local identity records hashes of the exact served files, including NyaKit, and the fault mode.
  External URL runs only identify the URL and do not establish an immutable build identity.
  The browser adapter preserves animation frames and their asset hashes during snapshot compaction.
  If including them exceeds the transport budget, the snapshot omits those frames and they cannot count as proof.
- Unit tests: `test/game-claim-ledger.test.mjs`, `test/artifact-playtest.test.mjs`,
  `test/game-runtime-kit.test.mjs`, `test/game-proof-integration.test.mjs`,
  `test/observation-chain.test.mjs`.


## Project-derived browser probes

A game may expose an optional `testPlan` object on the object passed to `NyaKit.contract({ ... })`. Keys are existing proof-ledger scenario IDs (for example `move`, `attack`, or `inventory`); values are ordered arrays of real-input operations. The browser runner validates the plan before use: keyboard codes must be allowlisted, controls and arrange names are bounded identifiers, waits and repeats are capped, state paths are read-only, and arbitrary JavaScript is never accepted. Plans are bound to the exact captured artifact and their SHA-256 digest is recorded in the playtest receipt. Missing or invalid plans retain the compatibility path; they never become proof by themselves. A plan describes how to exercise a mechanic, not what result should count as success: the ledger still evaluates source-owned snapshots and evidence.


## Project-defined proof claims

A compatible game can extend `NyaKit.contract({ snapshot, controls, testPlan })` with a `testPlan` object containing `scenarios` and optional `claims`. A project claim names an exact phrase from the owner's request (`intent`), a scenario that uses real keyboard, declared-control, or mouse input, and a read-only assertion over a before/after snapshot path. Supported predicates are `changed`, `increased`, `decreased`, `equals`, `truthy`, `falsy`, and `exists`. Paths are bounded and prototype-sensitive segments are rejected. The adapter runs each new scenario against the exact captured artifact, captures the snapshots itself, and the ledger evaluates the predicate independently; the project cannot submit a pass result. Project claims are supplemental and their intent phrase must occur in the owner's original request. A missing or invalid plan is never treated as proof.


## Owner-derived requirement coverage

`game_register_requirements` is available to the chat agent for substantial game creation in a persistent project. It accepts up to 24 objective records, but every `sourceText` must be an exact substring of the original owner request; duplicate IDs and duplicate excerpts are rejected. The contract is content-addressed against that request. The project test plan must then use a matching exact excerpt in each claim's `intent`, point to a bounded real-input scenario, and provide a read-only state assertion. The server independently revalidates the contract and plan. Requirements without a matching plan are retained as `not_run / PROJECT_REQUIREMENT_NOT_COVERED`; the coverage summary exposes total, covered and missing counts. A requirement contract is not a quality score and does not prove that the agent's decomposition is semantically complete—the agent is instructed to include all explicit requested mechanics, content, interactions and constraints, while avoiding invented defaults.

### Mission feedback from a signed playtest

The Worker calls the existing Quality Director after an inspected, revision-bound build with an available preview, matching asset inventory, owner contract and completed scenario program. The project coordinator checks the current lease and revision, signs a bounded observation using Evidence Ledger and returns it to the same RunJournal. The MAC covers project, Mission, run, revision, artifact, build plan, assets, contract, scenario and claim outcomes. The signing key stays in the coordinator. Model calls to `game_quality_director` provide planning suggestions only.

After the playtest, the same build receipt carries an observation chain. Page errors and failed images are bound to the current workspace file and line when the location is present, including the `message @ file @ line` form from the playtest probe. The next model call sees that packet through the existing project feedback. The packet can recommend parallel `workspace_read_file` reads, `browser_devtools` and a fresh `browser_snapshot`. It is an observation only: it does not authorize a write, certify a visual review, or replace a new playtest. A source change drops the packet until the revision is built again. VLM invocation stays `not_run`.

The Worker restores up to seven observations from each of two recent completed runs in the project after checking their journal chains, signatures and contract. The first model request sees prior unresolved claims as history. Experiment Comparison needs distinct artifacts and a matching scenario digest including controls, operations, viewport, plan assertions and reported seed. A failed claim becoming proven is an improvement. Missing evidence is inconclusive. A regression prompts a targeted correction within existing limits. The recommendation never promotes, rolls back, spends or authorizes a tool. An unavailable signer or more than 40 claims leaves this comparison unavailable. Ordinary playtest results retain their own status.

Run `npm run game:mission-proof` with repository dependencies, Playwright and Chromium installed. Set `STUDIO_SMOKE_CHROME` for a system binary. This local test uses a deterministic Responses adapter, in-memory Durable Object storage, the Worker routes and Chromium CDP. It restarts the coordinator, checks a regression with an unchanged total score, verifies the repair and rejects tampering. Browser observations authenticate what the adapter saw. Project telemetry and authored assertions still require independent review.
