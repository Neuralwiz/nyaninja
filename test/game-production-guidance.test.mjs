import test from 'node:test';
import assert from 'node:assert/strict';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';

test('game production guidance registers complete owner-grounded requirements before implementation', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'game_register_requirements',
    'complete owner-grounded requirement contract',
    'exact sourceText excerpts',
    'include all explicit features and constraints',
    'do not invent genre defaults'
  ]) assert.ok(guidance.includes(phrase), 'missing owner requirement rule: ' + phrase);
});

test('game production guidance preserves genre-defining interactions instead of genericizing games', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'Preserve the requested genre',
    'generic arena/wave shooter',
    'steering and track progression',
    'tactical decisions and turns',
    'gathering/crafting/survival pressure',
    'real-time combat/build/loot progression'
  ]) assert.ok(guidance.includes(phrase), 'missing guidance: ' + phrase);
});

test('game agent uses one joined source and integrity-checked project map before choosing tools', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'integrity-checked projectIntelligence profile',
    'use that one result as the initial project map',
    'instead of redundantly calling workspace_analyze_project',
    'Call workspace_analyze_project separately only when the game inspector is unavailable'
  ]) assert.ok(guidance.includes(phrase), 'missing unified project-intelligence rule: ' + phrase);
});

test('game production treats runtime helpers as optional capabilities, never universal gameplay blueprints', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'NO UNIVERSAL GAMEPLAY BLUEPRINT',
    'optional capability, never as the game design',
    'derive mechanics, physics, timing, controls, camera, progression',
    'do not install a mechanic because a helper exists',
    'author its contract and implementation for that project'
  ]) assert.ok(guidance.includes(phrase), 'missing adaptive-design rule: ' + phrase);
});

test('game production guidance defines a playable slice and honest verification boundary', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'responsive player input',
    'success/failure condition',
    'reliable restart',
    'deterministic timing',
    'real browser input',
    'gameplay_probe_artifact',
    'A screenshot or clean render is not gameplay proof',
    'do not label the game gameplay-verified',
    'Do not claim production-scale content'
  ]) assert.ok(guidance.includes(phrase), 'missing guidance: ' + phrase);
});

test('game workflow explicitly uses project mapping and targeted source search before edits', () => {
 const guidance = gameProductionGuidance();
 assert.ok(guidance.includes('call game_inspect_project'));
 assert.ok(guidance.includes('Use workspace_search'));
 assert.ok(guidance.includes('player update loop'));
 assert.ok(guidance.includes('smallest coherent set of files'));
});


test('game continuation reuses persisted binary assets and builds a playable slice before more paid art', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'call game_asset_list before generating anything',
    'zero text files does not mean the project has no saved art',
    'publish a 4–6 step plain-language update_plan',
    'mark a step done only when its corresponding tool receipts exist',
    'one cohesive 2–3 item set',
    'before spending on more images'
  ]) assert.ok(guidance.includes(phrase), 'missing continuation guard: ' + phrase);
});

test('asset production guidance prefers cohesive asset sets and checks every partial result', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'prefer game_asset_generate_set',
    'ASSET SELECTION AND BUILD BINDING',
    'exact public/assets path returned by the tool as a literal source reference',
    'build hydrates only assets explicitly referenced by the current source',
    'never draw the raw keyed JPEG directly',
    'rather than making a long chain of isolated calls',
    'one shared, specific artDirection',
    'Use referenceAssetId only when',
    'per-item created/failed/not_run status',
    'never treat partial success as a complete set',
    'do not build a sequence until all intended frames exist',
    'After building, inspect the actual rendered artifact',
    'the delivery audit proves references, packaging and browser loads, not subjective artistic quality'
  ]) assert.ok(guidance.includes(phrase), 'missing asset workflow guidance: ' + phrase);
  assert.ok(!guidance.includes('one image per call'), 'stale single-image-only instruction remains');
});


test('slot production guidance protects canonical math, deterministic replay and original art', () => {
  const guidance = gameProductionGuidance({ slotRequested: true });
  for (const phrase of [
    'SLOT DOMAIN SPECIALIZATION',
    'empty workspace where no existing slot code can yet be detected',
    'canonical math engine',
    'RTP/simulation script',
    'same round-resolution function',
    'Never silently change paytables',
    'reproducible seeded simulations',
    'A source-declared RTP is not measured RTP',
    'independent verification',
    'original theme and symbol language',
    'canonical pure round resolver',
    'Create original work'
  ]) assert.ok(guidance.includes(phrase), 'missing slot-specialist guidance: ' + phrase);
});


test('slot art production is routed through the existing Asset Studio set pipeline', () => {
  const guidance = gameProductionGuidance({ slotRequested: true });
  for (const phrase of [
    'SLOT ASSET STUDIO BRIDGE',
    'call slot_asset_plan',
    'game_asset_generate_set',
    'exact existing asset IDs and hashes',
    'matching NyaSlot symbol ID',
    'generated paths loaded',
    'A planned or generated image is not an integrated asset'
  ]) assert.ok(guidance.includes(phrase), 'missing slot asset integration guidance: ' + phrase);
});

test('slot guidance coordinates premium-studio disciplines without a fixed slot template', () => {
  const guidance = gameProductionGuidance({ slotRequested: true });
  for (const phrase of [
    'SLOT STUDIO TEAM STANDARD',
    'creative direction, game design, mathematics, art direction, animation/motion, sound, UX, engineering and QA',
    'cluster pays',
    'hold-and-win',
    'original hybrid mechanics',
    'sound/result synchronization',
    'premium-studio craftsmanship',
    'existing RepairAgent remains the one repair loop'
  ]) assert.ok(guidance.includes(phrase), 'missing studio standard: ' + phrase);
});


test('slot quality expectations are derived per game instead of fixed studio thresholds', () => {
  const guidance = gameProductionGuidance({ slotRequested: true });
  for (const phrase of [
    'game-specific math quality profile',
    'actual creative contract',
    'pass it as qualityProfile',
    'Never apply universal hit-rate',
    'absent expectations remain descriptive measurements, not failures',
    'RTP must be compared with its own confidence interval'
  ]) assert.ok(guidance.includes(phrase), 'missing adaptive quality guidance: ' + phrase);
});


test('game production loop delegates project-specific next-step decisions to the shared quality director', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'ADAPTIVE QUALITY DIRECTOR',
    'objectives must describe outcomes that matter to this game',
    'call game_quality_director',
    'Mark evidence verified only when',
    'failed, not_run or inconclusive honestly',
    'existing mission journal',
    'does not execute tools or certify quality',
    'real task/resource budget'
  ]) assert.ok(guidance.includes(phrase), 'missing adaptive director workflow: ' + phrase);
});


test('gameplay contracts are derived from the inspected project instead of fixed genre schemas', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'Design verification from the actual game contract',
    'source-owned state',
    'derive the probe sequence from the project’s actual controls',
    'project-owned testPlan',
    'exact phrase from the owner request',
    'read-only before/after assertion',
    'answer guard also protects these dynamic claims',
    'records its digest against the exact artifact',
    'Use the project’s existing engine, simulation and test harness',
    'do not force a new runtime',
    'Derive the probe contract from the requested mechanics',
    'Derive acceptable dimensions from the game camera'
  ]) assert.ok(guidance.includes(phrase), 'missing adaptive contract rule: ' + phrase);
  for (const phrase of [
    'place the first collectible one cell',
    'progression.foodEaten',
    'game.restartCount',
    'For every canvas game call game_install_runtime_kit',
    'the player must be at least 28 px tall',
    'stable player.x/player.y, combat.attacks/hits/damageDealt/kills',
    'progression.xp/level/wave/checkpoints fields'
  ]) assert.ok(!guidance.includes(phrase), 'fixed project-independent rule remains: ' + phrase);
});

test('game HUD is adaptive, compact and verified against the actual game composition', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'ADAPTIVE GAME HUD',
    'inspected game’s actual genre',
    'tiny persistent layer',
    'contextual controls/information',
    'focused modal/sheet surfaces',
    'protect the player, enemies, aiming lanes, track, board',
    'progressive disclosure',
    'safe areas and reachable thumb zones',
    'measure the HUD’s occupied screen area',
    'actual screen-space footprint',
    'active gameplay',
    'not a hardcoded template'
  ]) assert.ok(guidance.includes(phrase), 'missing adaptive HUD standard: ' + phrase);
  assert.ok(!/universal HUD occupies exactly \d+%/.test(guidance), 'HUD must not use a fixed universal screen-coverage threshold');
});

test('game production guidance prevents visual sprawl and requires a real composition review', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'one coherent playable scene',
    'single camera and world scale',
    'clear player focal point',
    'compact HUD',
    'Every visible element must serve navigation, gameplay, feedback or atmosphere',
    'Keep each set to two or three tightly related assets',
    'VISUAL COHESION IS A SEPARATE REVIEW',
    'actual desktop and phone screenshots as complete compositions',
    'consistent ground/foot anchors',
    'record visual cohesion as not_run',
    'do not describe the game as polished or finished'
  ]) assert.ok(guidance.includes(phrase), 'missing visual-cohesion rule: ' + phrase);
  assert.ok(!guidance.includes('Batch up to six assets per set'), 'conflicting oversized asset batch instruction remains');
});

test('social world guidance creates a game-first, safety-aware vertical slice without faking multiplayer or legal exemption', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'SOCIAL WORLD SPECIALIZATION',
    'game-first world',
    'shared activities, exploration, cooperative goals',
    'one memorable, compact hub',
    '2–3 meaningful activity destinations',
    'Distinguish real networked multiplayer from local simulation',
    'Never fake other players, presence, chat, shared building',
    'clearly labelled single-player/local prototype',
    'authoritative ownership of shared state',
    'reconnect and duplicate-action behavior',
    'safety, privacy and moderation as core game systems',
    'minimum data',
    'block/report controls',
    'curated emotes or bounded messages',
    'Do not add public follower/like counts',
    'not a legal classification or guarantee of exemption',
    'jurisdiction-specific review',
    'exact artifact',
    'not_run/blocked'
  ]) assert.ok(guidance.includes(phrase), 'missing social-world production rule: ' + phrase);
});


test('game production guidance forbids permanent control overlays and uses game-first progressive disclosure', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'NO DEFAULT CONTROL OVERLAYS',
    'WASD card',
    'Askvakt',
    'Do not generate, inject or leave any permanent keyboard/tutorial overlay',
    'The game canvas/world is the product',
    'explicitly opened pause/help/settings surface'
  ]) assert.ok(guidance.includes(phrase), 'missing clean-game rule: ' + phrase);
});

test('game production guidance adopts reusable Roblox-style world methods and Ninja procedural 2D atlases', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'ROBLOX-INSPIRED WORLD AND CONTENT WORKFLOW',
    'version-pinned modules/prefabs',
    'shared textures/materials',
    'NINJA PROCEDURAL 2D ATLAS FACTORY',
    'game_asset_generate_procedural_sprite',
    'actual RGBA PNG atlases',
    'single game loop',
    'do not create a second asset registry'
  ]) assert.ok(guidance.includes(phrase), 'missing production method: ' + phrase);
});

test('guides animation production toward coherent strip generation and shared-scale normalization',()=>{
 const guidance=gameProductionGuidance();
 assert.match(guidance,/one approved in-game seed frame/);
 assert.match(guidance,/complete action as one coherent strip/);
 assert.match(guidance,/slice\.normalize/);
 assert.match(guidance,/semantic foot detection/);
});

test('ordinary game guidance excludes slot, casino, payout and MEGA WIN art direction', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of ['slot symbol', 'wild/scatter', 'NyaSlot', 'premium slot symbol', 'MEGA → EPIC']) {
    assert.ok(!guidance.toLowerCase().includes(phrase.toLowerCase()), 'generic game guidance leaked: ' + phrase);
  }
  assert.ok(guidance.includes('Never assume a slot, casino, reel, payout, reward or symbol vocabulary for a non-slot game.'));
});

test('slot specialization is opt-in and remains available when the game is actually a slot', () => {
  const guidance = gameProductionGuidance({ slotRequested: true });
  for (const phrase of ['SLOT DOMAIN SPECIALIZATION', 'SLOT ASSET STUDIO BRIDGE', 'NyaSlot', 'premium slot symbol']) {
    assert.ok(guidance.includes(phrase), 'missing slot-only guidance: ' + phrase);
  }
});

test('game generation avoids duplicate gameplay probes and stale art-bible identity across games', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'artifact-bound ledger as the primary gameplay proof',
    'Do not call gameplay_probe_artifact again for mechanics the ledger already covers',
    'another game in the same project',
    'restyle: true',
    'clears the old anchor before any single-image generation'
  ]) assert.ok(guidance.includes(phrase), 'missing generation-chain isolation rule: ' + phrase);
});

test('slot routing ignores negative mentions of unwanted casino or slot imagery', async () => {
  const { isExplicitSlotRequest } = await import('../src/core/game-production-guidance.mjs');
  assert.equal(isExplicitSlotRequest('Create a slot game with original reels and bonus rounds'), true);
  assert.equal(isExplicitSlotRequest('Fix the existing casino game math and visuals'), true);
  assert.equal(isExplicitSlotRequest('Remove casino images and MEGA WIN overlays from this platformer'), false);
  assert.equal(isExplicitSlotRequest('This game keeps showing slot pictures; stop using them'), false);
  assert.equal(isExplicitSlotRequest('Do not turn this into a slot game'), false);
  assert.equal(isExplicitSlotRequest('Build a Diablo-like game with no casino elements'), false);
});

test('game generation uses an open-vocabulary owner-grounded design contract and excludes implicit genre templates', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of ['OPEN-VOCABULARY GAME DESIGN CONTRACT','genre is free text','exact request excerpts','emergent design grounded in the requested mechanics','semantic conformance unverified']) {
    assert.ok(guidance.toLowerCase().includes(phrase.toLowerCase()), 'missing adaptive genre contract rule: ' + phrase);
  }
});
