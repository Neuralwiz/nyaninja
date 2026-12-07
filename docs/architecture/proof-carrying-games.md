# Proof-carrying games

Status: implemented (2026-12-06). Owner surface: `project_build` in the one Mission Core.

## Problem

Generated games were declared "klart" from screenshots and model self-reports. The Ashen
Crown run (2026-12-06, 14 min) claimed loot, inventory, boss phases and animations that were
never exercised; sprites shipped with opaque JPEG backgrounds; a new game reused the previous
game's assets because "Nytt uppdrag" only rotated the mission inside the same project.

## Design

1. **Claims are derived, not self-reported.** `extractGameClaims(goal)`
   (`src/core/game-claim-ledger.mjs`) deterministically maps the owner's prompt to a
   catalogue of 23 testable claims (movement, melee_attack, enemy_kill, loot_pickup,
   inventory, equipment≥N, areas≥N, boss, boss_patterns≥N, pause, death, restart,
   audio, sprite_alpha, animation …). The model cannot add or remove claims (AGENTS rule 4).
2. **Every game exposes a test contract.** `NyaKit.contract({snapshot, arrange, controls})`
   publishes `window.__NYANINJA_GAMEPLAY__`: source-owned state plus `arrange(name)` hooks
   that set up a situation (near_enemy, loot_nearby, boss_arena, low_hp …) through the real
   simulation. Arranging only positions; the effect must still come from real input.
3. **Autonomous playtester.** After a green build, `runArtifactPlaytest`
   (`src/adapters/game/artifact-playtest.mjs`) runs one Browser Run call per scenario with
   real CDP keyboard/mouse events against the signed artifact, collects before/after
   snapshots and frames, and renders an asset contact sheet.
4. **Ledger.** `evaluateClaimLedger` turns the run into rows `proven | failed |
   not_implemented | not_run` with evidence, method (`input` vs `arranged_input`) and
   frames; verdict `proven | partial | unplayable | not_run`.
5. **Ledger is binding.**
   - `summarizeProjectOutcome` takes its game verdict from the ledger (stale after edits).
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
   budget). "Mina spel" lists games across all projects known to this browser.

## Boundaries

- No second loop or journal: the playtester is a step inside `project_build`; the guard
  and policy read receipts the agent loop already wrote.
- Browser Run limits: 24k code, 120 s per call, base64 redacted in structured results, so
  frames are fetched in dedicated calls. Total playtest budget 150 s.
- A ledger proves behaviour of the exact artifact digest it ran against, nothing more.
  Artistic quality is not proven; the contact sheet is shown for human judgement.

## Verification

- `node scripts/run-playtest-proof.mjs` (real Chrome): working fixture 22/22 proven,
  `--broken` fixture refutes attack/kill/XP/loot/boss/equipment with traces.
- Unit tests: `test/game-claim-ledger.test.mjs`, `test/artifact-playtest.test.mjs`,
  `test/game-runtime-kit.test.mjs`, `test/game-proof-integration.test.mjs`.


## Project-derived browser probes

A game may expose an optional `testPlan` object on the object passed to `NyaKit.contract({ ... })`. Keys are existing proof-ledger scenario IDs (for example `move`, `attack`, or `inventory`); values are ordered arrays of real-input operations. The browser runner validates the plan before use: keyboard codes must be allowlisted, controls and arrange names are bounded identifiers, waits and repeats are capped, state paths are read-only, and arbitrary JavaScript is never accepted. Plans are bound to the exact captured artifact and their SHA-256 digest is recorded in the playtest receipt. Missing or invalid plans retain the compatibility path; they never become proof by themselves. A plan describes how to exercise a mechanic, not what result should count as success: the ledger still evaluates source-owned snapshots and evidence.


## Project-defined proof claims

A compatible game can extend `NyaKit.contract({ snapshot, controls, testPlan })` with a `testPlan` object containing `scenarios` and optional `claims`. A project claim names an exact phrase from the owner's request (`intent`), a scenario that uses real keyboard, declared-control, or mouse input, and a read-only assertion over a before/after snapshot path. Supported predicates are `changed`, `increased`, `decreased`, `equals`, `truthy`, `falsy`, and `exists`. Paths are bounded and prototype-sensitive segments are rejected. The adapter runs each new scenario against the exact captured artifact, captures the snapshots itself, and the ledger evaluates the predicate independently; the project cannot submit a pass result. Project claims are supplemental and their intent phrase must occur in the owner's original request. A missing or invalid plan is never treated as proof.
