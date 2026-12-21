import test from 'node:test';
import assert from 'node:assert/strict';
import { gameProductionGuidance, isExplicitSlotRequest } from '../src/core/game-production-guidance.mjs';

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

test('new-game guidance requires an original Game Bible and suppresses continuation protocol', () => {
  const fresh = gameProductionGuidance({ newGame: true });
  for (const phrase of [
    'NEW-GAME IDENTITY PROTOCOL',
    'Game Bible',
    'GENERATIVE PRODUCTION LOOP',
    'never continue, rename into, or borrow the identity'
  ]) assert.ok(fresh.includes(phrase), 'missing new-game rule: ' + phrase);
  assert.equal(fresh.includes('EXISTING-GAME CONTINUATION PROTOCOL'), false);
  assert.ok(gameProductionGuidance().includes('EXISTING-GAME CONTINUATION PROTOCOL'));
});

test('game production guidance preserves genre-defining interactions instead of genericizing games', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'PRESERVE THE OWNER-DEFINED GENRE',
    'generic arena/wave shooter',
    'Derive the mechanics that make this game recognizable directly from the owner’s words',
    'rather than selecting from a predefined catalogue'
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

test('sprite production derives world scale and requires exact alpha provenance', () => {
  const guidance = gameProductionGuidance();
  assert.ok(guidance.includes('game_asset_inventory once before general game-asset work'));
  for (const phrase of [
    'SPRITE WORLD-SCALE AND VISUAL PROOF',
    'explicit height derived from this project’s camera and world-coordinate scale',
    'exact returned assetId and SHA-256 as assetEvidence',
    'Never draw the original keyed image directly',
    'runtime now fails closed',
    'exact sprite provenance plus clean alpha/background QA'
  ]) assert.ok(guidance.includes(phrase), 'missing sprite integrity rule: ' + phrase);
});

test('dungeon receipts stay separate from playable key and gate enforcement', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'DUNGEON AND NAV RECEIPTS',
    'A valid graph or reachable grid is not gameplay proof',
    'the playable game must enforce those same locks with real pickup and door state'
  ]) assert.ok(guidance.includes(phrase), 'missing dungeon gameplay rule: ' + phrase);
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
    'game_asset_inventory once before general game-asset work',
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


test('animation workflow selects one runtime and distinguishes still poses from real atlas generation', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'ANIMATION RUNTIME ROUTING',
    'NyaKit.loadAnimation',
    'NyaKit.loadAtlasAnimation',
    'verify the installed kit actually exposes the needed method',
    'call game_install_runtime_kit',
    'do not install game_asset_animation_runtime as a second clock',
    'Only when the inspected project is genuinely incompatible with NyaKit',
    'Do not assume the current still-image provider creates animation strips',
    'same reference',
    'contiguous zero-based frameIndex',
    'do not claim generated in-between frames that were not produced'
  ]) assert.ok(guidance.includes(phrase), 'missing animation routing rule: ' + phrase);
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
    'SLOT ASSET PACK DELIVERABLE',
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
    'SLOT STUDIO-LEVEL BIG MOMENTS',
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
    'CONTEXTUAL ONBOARDING, NOT A FIXED OVERLAY TEMPLATE',
    'WASD card',
    'branded control label borrowed from another project',
    'Do not inject a generic permanent keyboard/tutorial overlay',
    'The game canvas/world is the product',
    'explicitly opened pause/help/settings surface'
  ]) assert.ok(guidance.includes(phrase), 'missing clean-game rule: ' + phrase);
  assert.equal(guidance.includes('Askvakt'), false, 'must not hardcode a prior game identity');
});

test('game production guidance adopts reusable modular world methods and Ninja procedural 2D atlases', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'MODULAR WORLD AND CONTENT WORKFLOW',
    'version-pinned modules/prefabs',
    'shared textures/materials',
    'NINJA PROCEDURAL 2D ATLAS FACTORY',
    'game_asset_generate_procedural_sprite',
    'actual RGBA PNG atlases',
    'single game loop',
    'do not create a second asset registry'
  ]) assert.ok(guidance.includes(phrase), 'missing production method: ' + phrase);
});

test('guides animation production toward reference-locked pose sets and shared-scale normalization',()=>{
 const guidance=gameProductionGuidance();
 assert.match(guidance,/first approve one canonical identity frame/);
 assert.match(guidance,/small set of distinct pose images from that same reference/);
 assert.match(guidance,/slice\.normalize/);
 assert.match(guidance,/semantic foot detection/);
 assert.match(guidance,/Do not assume the current still-image provider creates animation strips/);
});


test('non-slot game requests do not receive slot or casino production guidance', () => {
  const guidance = gameProductionGuidance();
  assert.ok(!guidance.includes('SLOT DOMAIN SPECIALIZATION'));
  assert.ok(!guidance.includes('SLOT ASSET STUDIO BRIDGE'));
  assert.ok(!guidance.includes('NyaSlot'));
  assert.ok(!guidance.includes('casino motifs'));
  assert.doesNotMatch(guidance, /\b(?:slots?|casino|reels?|free spins|scatter(?: symbols)?|payout|jackpots?)\b/i, 'generic game guidance must not contain slot-domain vocabulary');
  assert.doesNotMatch(guidance, /\b(?:platformer|racing game|tactics game|survival game|tower defense game|action RPG|2D arcade game)\b/i, 'generic game guidance must not present a fixed genre catalogue');
  for (const phrase of ['SLOT DOMAIN SPECIALIZATION', 'STUDIO-LEVEL BIG MOMENTS', 'FREE SPINS', 'MEGA WIN', 'scatterTease', 'NyaSlot']) {
    assert.ok(!guidance.includes(phrase), 'slot-specific language leaked into generic guidance: ' + phrase);
  }
});

test('slot production guidance is selected only by explicit positive slot intent', () => {
  assert.equal(isExplicitSlotRequest('Create a Diablo-like action RPG, no casino images'), false);
  assert.equal(isExplicitSlotRequest('Remove the slot symbols from this RPG'), false);
  assert.equal(isExplicitSlotRequest('Create a video slot game with original symbols'), true);
  assert.equal(isExplicitSlotRequest('Improve this casino game'), true);
  assert.equal(isExplicitSlotRequest("Don't create a slot game"), false);
  assert.equal(isExplicitSlotRequest('Create a slot game with no real-money mode'), true);
  assert.equal(isExplicitSlotRequest('Skapa ett slotspel med egna symboler'), true);
  assert.equal(isExplicitSlotRequest('Create a slot asset pack'), true);
  assert.equal(isExplicitSlotRequest("Don't add slot symbols to this RPG"), false);
  assert.equal(isExplicitSlotRequest('Ta bort slotspelsymbolerna från mitt RPG'), false);
});


test('game production guidance requires an open-vocabulary owner design contract', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of ['OPEN-VOCABULARY GAME DESIGN CONTRACT', 'Genre is free text', 'forbidden patterns', 'semantic conformance unverified']) {
    assert.ok(guidance.includes(phrase), 'missing owner design rule: ' + phrase);
  }
});


test('game guidance connects deterministic Reality experiments without overclaiming their scope', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'REALITY WORLD EXPERIMENTS',
    'game_world_experiment',
    'disjoint discovery/holdout seeds',
    'reproducible simulation evidence only',
    'do not mark real gameplay, balance, fun, visual quality, ecosystem stability or causal effects verified',
    'Any asset/source change still requires a fresh build, asset audit and Browser Run evidence'
  ]) assert.ok(guidance.includes(phrase), 'missing Reality integration rule: ' + phrase);
});


test('game guidance uses bounded ecosystem experiments without treating simulation as world truth', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'BOUNDED ECOSYSTEM EXPERIMENTS',
    'game_ecosystem_experiment',
    'disjoint discovery and holdout seeds',
    'bounded simulation evidence',
    'not biological truth',
    'actual runtime'
  ]) assert.ok(guidance.includes(phrase), 'missing ecosystem evidence boundary: ' + phrase);
});


test('ecosystem holdout evidence is routed into project-specific quality review', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'game_ecosystem_experiment',
    'experimentSha256',
    'baseline/selected-candidate holdout armSha256 values as simulation evidence',
    'discovery arms as selection evidence only',
    'actual runtime'
  ]) assert.ok(guidance.includes(phrase), 'missing ecosystem-to-quality evidence bridge: ' + phrase);
});

test('general game art is planned from the brief before leftover assets are reused', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'GAME ASSET DEMAND PLAN',
    'call game_asset_plan',
    'unique silhouette',
    'never reuse leftover art from another game',
    'Planned, reused, generated, bound, loaded and used stay separate states'
  ]) assert.ok(guidance.includes(phrase), 'missing game asset plan rule: ' + phrase);
});

test('game continuation is project-bound, evidence-led and does not recreate or guess the existing game', () => {
  const guidance = gameProductionGuidance();
  for (const phrase of [
    'EXISTING-GAME CONTINUATION PROTOCOL',
    'do not scaffold a new game, create a duplicate project or reset the design',
    'confirm the project identity from the current project binding',
    'current source, current asset records and current receipts outrank remembered descriptions',
    'small falsifiable hypothesis',
    'CONTINUATION ASSET AND PHYSICS DISCIPLINE',
    'derive units, scale, timestep, delta handling, coordinate space',
    'CONTINUATION VERIFICATION AND RECOVERY',
    'exact new artifact digest',
    'never repeat an unchanged failing operation',
    'resume the same objective rather than restarting the game',
    'what regressed or remains unverified'
  ]) assert.ok(guidance.includes(phrase), 'missing continuation invariant: ' + phrase);
});
