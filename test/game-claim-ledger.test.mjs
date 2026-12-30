import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  extractGameClaims, scenariosForClaims, evaluateClaimLedger, ledgerRepairBrief, compactLedger,
  unprovenClaimsInAnswer, ledgerAnswerSection, PLAYTEST_SCENARIOS, SCENARIO_ORDER
} from '../src/core/game-claim-ledger.mjs';

const digest = createHash('sha256').update('artifact').digest('hex');
const recorded = name => JSON.parse(readFileSync(new URL('../fixtures/proof-game/recorded-run-' + name + '.json', import.meta.url), 'utf8'));
const ASHEN = 'Skapa ett komplett, spelbart 2D Action RPG med mörk fantasy. WASD för rörelse. Musen för att sikta och attackera. Minst tre olika fiendetyper. Fiender ska kunna upptäcka, jaga och attackera spelaren. Hälsa, skada, erfarenhet och level progression. Loot som fiender kan släppa. Minst tre olika utrustningsföremål. En boss med flera attackmönster. Spelaren ska kunna dö och starta om. Skapa minst tre sammanhängande områden. Inventarie som går att öppna. Meny för paus. Ljud och ljudeffekter. Använd riktiga spelassets och animationer.';

test('claims come from the owner prompt, with counts, and never from the model', () => {
  const claims = extractGameClaims(ASHEN);
  const ids = claims.map(claim => claim.id);
  for (const id of ['game_starts', 'movement', 'melee_attack', 'enemy_kill', 'enemy_ai', 'enemy_variety', 'loot_drop', 'loot_pickup', 'inventory', 'equipment', 'areas', 'boss', 'boss_patterns', 'pause_menu', 'death', 'restart', 'audio', 'raster_visuals', 'sprite_alpha', 'animation']) {
    assert.ok(ids.includes(id), 'missing claim ' + id);
  }
  assert.equal(claims.find(claim => claim.id === 'enemy_variety').min, 3);
  assert.equal(claims.find(claim => claim.id === 'equipment').min, 3);
  assert.equal(claims.find(claim => claim.id === 'areas').min, 3);
  assert.equal(claims.find(claim => claim.id === 'boss_patterns').min, 2);
  assert.deepEqual(extractGameClaims('Sammanfatta den här artikeln om AI'), [], 'non-game requests have no ledger');
  const snake = extractGameClaims('Gör ett snake-spel med poäng och omstart').map(claim => claim.id);
  assert.ok(snake.includes('score') && snake.includes('restart') && snake.includes('movement'));
  assert.ok(!snake.includes('boss') && !snake.includes('inventory'));
});

test('scenario plan always boots, keeps destructive scenarios last and covers dependencies', () => {
  const plan = scenariosForClaims(extractGameClaims(ASHEN));
  assert.equal(plan[0], 'boot');
  assert.deepEqual(plan.slice(-2), ['death', 'restart']);
  assert.ok(plan.includes('kill') && plan.includes('boss'));
  const restartOnly = scenariosForClaims([{ id: 'restart', scenario: 'restart' }]);
  assert.deepEqual(restartOnly, ['boot', 'death', 'restart']);
  for (const id of SCENARIO_ORDER) assert.ok(Array.isArray(PLAYTEST_SCENARIOS[id]) && PLAYTEST_SCENARIOS[id].length > 0);
});

test('end-to-end recorded Chrome playtest of the working fixture proves every claim', () => {
  const { claims, run } = recorded('ok');
  const ledger = evaluateClaimLedger({ claims, run, artifactDigest: digest });
  assert.equal(ledger.verdict, 'proven', JSON.stringify(ledger.claims.filter(row => row.status !== 'proven')));
  assert.equal(ledger.summary.proven, claims.length);
  assert.equal(typeof ledger.sceneId === 'string' && ledger.sceneId.length > 0, true);
  const attack = ledger.claims.find(row => row.id === 'melee_attack');
  assert.equal(attack.method, 'arranged_input', 'set-up via arrange() is disclosed, the hit itself was real input');
  assert.ok(attack.frames.some(frame => frame.label.startsWith('attack-') && /^[a-f0-9]{64}$/.test(frame.sha256)));
  assert.match(ledgerRepairBrief(ledger), /All 22 claimed features are proven/);
});

test('end-to-end recorded playtest of the deliberately broken attack refutes combat claims with traces', () => {
  const { claims, run } = recorded('broken');
  const ledger = evaluateClaimLedger({ claims, run, artifactDigest: digest });
  assert.equal(ledger.verdict, 'partial');
  const status = id => ledger.claims.find(row => row.id === id).status;
  assert.equal(status('movement'), 'proven');
  for (const id of ['melee_attack', 'enemy_kill', 'xp_progression', 'loot_drop', 'boss']) assert.equal(status(id), 'failed', id);
  assert.equal(ledger.claims.find(row => row.id === 'melee_attack').reason, 'ATTACK_SWUNG_BUT_NEVER_HIT');
  assert.equal(status('pause_menu'), 'proven', 'a death in an earlier scenario is repaired by reloading, not by skipping');
  const brief = ledgerRepairBrief(ledger);
  assert.match(brief, /melee_attack \[failed\] ATTACK_SWUNG_BUT_NEVER_HIT/);
  assert.match(brief, /observed: .*combat\.hits/);
  assert.match(brief, /scenario: arrange:near_enemy → mouse:enemy/);
});

test('animation is proven only when NyaKit rendered multiple distinct frames', () => {
  const claims = [{ id:'animation', label:'Animationer syns', scenario:'global' }];
  const makeRun = animationFrames => ({
    status:'completed', contract:true, pageLoaded:true, pageErrors:[],
    scenarios:{
      boot:{snaps:[{label:'loaded',state:{scene:'playing',player:{x:1,y:1}}}]},
      move:{snaps:[
        {label:'before',state:{scene:'playing',player:{x:1,y:1},render:{animStates:{player:['idle']}}}},
        {label:'after',state:{scene:'playing',player:{x:2,y:1},render:{
          animStates:{player:['idle','walk']},animationFrames
        }}}
      ]}
    }
  });
  const oneFrame = evaluateClaimLedger({claims,run:makeRun({
    player:{walk:{frameCount:4,framesDrawn:1,frameIndices:[0],draws:8,animated:false}}
  }),artifactDigest:digest});
  assert.equal(oneFrame.claims[0].status,'failed');
  assert.equal(oneFrame.claims[0].reason,'NO_MULTI_FRAME_ANIMATION_RENDERED');

  const animated = evaluateClaimLedger({claims,run:makeRun({
    player:{walk:{frameCount:4,framesDrawn:2,frameIndices:[0,1],draws:12,animated:true}}
  }),artifactDigest:digest});
  assert.equal(animated.claims[0].status,'proven');
  assert.equal(animated.claims[0].evidence.signal,'render.animationFrames');

  const missing = evaluateClaimLedger({claims,run:makeRun(null),artifactDigest:digest});
  assert.equal(missing.claims[0].status,'not_implemented');
  assert.equal(missing.claims[0].reason,'RENDER_TELEMETRY_MISSING');
});

test('movement is not proven when the player already moved during the idle control', () => {
  const claims = [{ id: 'movement', label: 'Spelaren rör sig', scenario: 'move' }];
  const run = {
    status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: { move: { snaps: [
      { label: 'before', state: { player: { x: 1, y: 1 } } },
      { label: 'idle', state: { player: { x: 4, y: 1 } } },
      { label: 'after', state: { player: { x: 4.2, y: 1 } } }
    ] } }
  };
  const row = evaluateClaimLedger({ claims, run, artifactDigest: digest }).claims[0];
  assert.equal(row.status, 'failed');
  assert.equal(row.reason, 'PLAYER_MOVED_WITHOUT_INPUT');
});

test('movement is proven only when input moves the player farther than the idle control', () => {
  const claims = [{ id: 'movement', label: 'Spelaren rör sig', scenario: 'move' }];
  const run = {
    status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: { move: {
      snaps: [
        { label: 'before', state: { player: { x: 1, y: 1 } } },
        { label: 'idle', state: { player: { x: 1.2, y: 1 } } },
        { label: 'right', state: { player: { x: 8, y: 1 } } },
        { label: 'after', state: { player: { x: 8, y: 2 } } }
      ],
      runtime: { input: { keyDown: 5, keyUp: 5 } }
    } }
  };
  const row = evaluateClaimLedger({ claims, run, artifactDigest: digest }).claims[0];
  assert.equal(row.status, 'proven');
  assert.ok(row.evidence.idle < 0.5);
  assert.ok(row.evidence.after > 4);
});

test('a fall during idle does not hide a later horizontal move', () => {
  const claims = [{ id: 'movement', label: 'Spelaren rör sig', scenario: 'move' }];
  const run = {
    status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: { move: { snaps: [
      { label: 'before', state: { player: { x: 0, y: 0 } } },
      { label: 'idle', state: { player: { x: 0, y: 200 } } },
      { label: 'right', state: { player: { x: 60, y: 200 } } }
    ] } }
  };
  const row = evaluateClaimLedger({ claims, run, artifactDigest: digest }).claims[0];
  assert.equal(row.status, 'proven');
  assert.equal(row.evidence.signal, 'player.x');
  assert.equal(row.evidence.after, 60);
});

test('movement fails when the movement keys never reached the page', () => {
  const claims = [{ id: 'movement', label: 'Spelaren rör sig', scenario: 'move' }];
  const run = {
    status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: { move: {
      snaps: [
        { label: 'before', state: { player: { x: 1, y: 1 } } },
        { label: 'idle', state: { player: { x: 1, y: 1 } } },
        { label: 'after', state: { player: { x: 9, y: 1 } } }
      ],
      runtime: { input: { keyDown: 0, keyUp: 0 } }
    } }
  };
  const row = evaluateClaimLedger({ claims, run, artifactDigest: digest }).claims[0];
  assert.equal(row.status, 'failed');
  assert.equal(row.reason, 'PLAYTEST_INPUT_NOT_DELIVERED');
});

test('boot fails when the playfield canvas is present but not visible', () => {
  const claims = [{ id: 'game_starts', label: 'Spelet startar', scenario: 'boot' }];
  const run = {
    status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: { boot: {
      snaps: [{ label: 'started', state: { scene: 'playing', player: { x: 1, y: 1 } } }],
      runtime: { frames: 8, maxGapMs: 16, viewport: { w: 390, h: 844 }, canvases: [{ width: 390, height: 700, visible: false, inViewport: false }] }
    } }
  };
  const row = evaluateClaimLedger({ claims, run, artifactDigest: digest }).claims[0];
  assert.equal(row.status, 'failed');
  assert.equal(row.reason, 'PLAYFIELD_CANVAS_NOT_VISIBLE');
});

test('boot fails when the only canvas is a tiny overlay or the frame loop stalls', () => {
  const claims = [{ id: 'game_starts', label: 'Spelet startar', scenario: 'boot' }];
  const base = {
    status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: { boot: { snaps: [{ label: 'started', state: { scene: 'playing', player: { x: 1, y: 1 } } }] } }
  };
  const tiny = evaluateClaimLedger({ claims, run: { ...base, scenarios: { boot: { ...base.scenarios.boot, runtime: { frames: 12, maxGapMs: 16, viewport: { w: 1280, h: 720 }, canvases: [{ width: 32, height: 32, visible: true, inViewport: true }] } } } }, artifactDigest: digest }).claims[0];
  assert.equal(tiny.reason, 'PLAYFIELD_CANVAS_TOO_SMALL');
  const stalled = evaluateClaimLedger({ claims, run: { ...base, scenarios: { boot: { ...base.scenarios.boot, runtime: { frames: 12, maxGapMs: 2400, viewport: { w: 1280, h: 720 }, canvases: [{ width: 960, height: 540, visible: true, inViewport: true }] } } } }, artifactDigest: digest }).claims[0];
  assert.equal(stalled.reason, 'PLAYFIELD_FRAME_STALLED');
  const visible = evaluateClaimLedger({ claims, run: { ...base, scenarios: { boot: { ...base.scenarios.boot, runtime: { frames: 12, maxGapMs: 16, viewport: { w: 1280, h: 720 }, canvases: [{ width: 960, height: 540, visible: true, inViewport: true }] } } } }, artifactDigest: digest }).claims[0];
  assert.equal(visible.status, 'proven');
});

test('missing contract fields are not_implemented, never passed, and no run is not_run', () => {
  const claims = extractGameClaims(ASHEN);
  const bare = { status: 'completed', contract: true, pageLoaded: true, pageErrors: [],
    scenarios: Object.fromEntries(SCENARIO_ORDER.map(id => [id, { snaps: [{ label: 'a', state: { scene: 'playing', player: { x: 1, y: 1 } } }, { label: 'b', state: { scene: 'playing', player: { x: 5, y: 1 } } }], shots: [] }])) };
  const ledger = evaluateClaimLedger({ claims, run: bare, artifactDigest: digest });
  const row = id => ledger.claims.find(item => item.id === id);
  assert.equal(row('movement').status, 'proven');
  assert.equal(row('boss').status, 'not_implemented');
  assert.deepEqual(row('boss').fields, ['boss.present', 'boss.hp']);
  assert.equal(row('raster_visuals').reason, 'RENDER_TELEMETRY_MISSING');
  const none = evaluateClaimLedger({ claims, run: { status: 'failed', reason: 'BROWSER_DOWN' }, artifactDigest: digest });
  assert.equal(none.verdict, 'not_run');
  const noContract = evaluateClaimLedger({ claims, run: { status: 'completed', contract: false, pageLoaded: true, scenarios: {} }, artifactDigest: digest });
  assert.equal(noContract.claims[0].status, 'failed');
  assert.equal(noContract.claims[1].status, 'not_implemented');
  assert.throws(() => evaluateClaimLedger({ claims, run: bare, artifactDigest: 'nope' }), /DIGEST_INVALID/);
});

test('project-defined generic assertions prove real state transitions without adding mechanic-specific evaluator code', () => {
  const projectClaims = [
    { id: 'door-opens', label: 'The ancient door opens', intent: 'open the ancient door', scenario: 'door-check', assertion: { op: 'equals', path: 'world.door.state', value: 'open' } },
    { id: 'relic-count', label: 'Relics increase', intent: 'collect a relic', scenario: 'relic-check', assertion: { op: 'increased', path: 'inventory.relicCount' } }
  ];
  const run = {
    status: 'completed', contract: true, pageErrors: [],
    scenarios: {
      'door-check': {
        snaps: [
          { state: { world: { door: { state: 'closed' } } } },
          { state: { world: { door: { state: 'open' } } } }
        ]
      },
      'relic-check': {
        snaps: [
          { state: { inventory: { relicCount: 2 } } },
          { state: { inventory: { relicCount: 3 } } }
        ]
      }
    }
  };
  const ledger = evaluateClaimLedger({ claims: [], projectClaims, run, artifactDigest: digest });
  assert.equal(ledger.verdict, 'proven');
  assert.equal(ledger.summary.proven, 2);
  assert.equal(ledger.claims[0].method, 'project_state_transition');
  assert.equal(ledger.claims[1].evidence.after, 3);
});

test('project-intent claims also guard unproven feature statements', () => {
  const projectClaims = [{ id: 'door-opens', label: 'The ancient door opens', intent: 'open the ancient door', scenario: 'door-check', assertion: { op: 'equals', path: 'world.door.state', value: 'open' } }];
  const run = { status: 'completed', contract: true, pageErrors: [], scenarios: { 'door-check': { snaps: [
    { state: { world: { door: { state: 'closed' } } } }, { state: { world: { door: { state: 'closed' } } } }
  ] } } };
  const ledger = evaluateClaimLedger({ claims: [], projectClaims, run, artifactDigest: digest });
  assert.deepEqual(unprovenClaimsInAnswer('You can open the ancient door now.', ledger), ['UNPROVEN_GAME_CLAIM:project:door-opens']);
  assert.deepEqual(unprovenClaimsInAnswer('The ancient door does not open yet.', ledger), []);
});

test('project assertions cannot traverse prototype-sensitive paths and never pass without two snapshots', () => {
  const projectClaims = [{ id: 'bad-path', label: 'Bad path', intent: 'open door', scenario: 'door-check', assertion: { op: 'exists', path: 'constructor.prototype' } }];
  const run = { status: 'completed', contract: true, pageErrors: [], scenarios: { 'door-check': { snaps: [{ state: {} }, { state: {} }] } } };
  const ledger = evaluateClaimLedger({ claims: [], projectClaims, run, artifactDigest: digest });
  assert.equal(ledger.claims[0].status, 'failed');
  const notRun = evaluateClaimLedger({ claims: [], projectClaims, run: { status: 'completed', contract: true, scenarios: { 'door-check': { snaps: [{ state: {} }] } } }, artifactDigest: digest });
  assert.equal(notRun.claims[0].status, 'not_run');
});

test('shapes instead of sprites and unkeyed backgrounds are refuted from render telemetry', () => {
  const claims = [{ id: 'raster_visuals', scenario: 'global', label: 'x' }, { id: 'sprite_alpha', scenario: 'global', label: 'y' }];
  const state = { render: { entityModes: { player: { mode: 'sprite' }, 'enemy:hound': { mode: 'shape' } }, assets: [{ id: 'hero', kind: 'sprite', keyed: false, hadAlpha: false, issues: ['BACKGROUND_NOT_REMOVED'] }] } };
  const ledger = evaluateClaimLedger({ claims, run: { status: 'completed', contract: true, scenarios: { move: { snaps: [{ state }], shots: [] } } }, artifactDigest: digest });
  assert.equal(ledger.claims[0].status, 'failed');
  assert.deepEqual(ledger.claims[0].observed.shapes, ['enemy:hound']);
  assert.equal(ledger.claims[1].reason, 'SPRITE_BACKGROUND_NOT_REMOVED');
});

test('answer guard flags unproven features presented as working and accepts honest wording', () => {
  const { claims, run } = recorded('broken');
  const ledger = evaluateClaimLedger({ claims, run, artifactDigest: digest });
  assert.deepEqual(unprovenClaimsInAnswer('Spelet har en boss med tre attackmönster och närstrid med svärd.', ledger).sort(), ['UNPROVEN_GAME_CLAIM:boss', 'UNPROVEN_GAME_CLAIM:melee_attack'].sort());
  assert.deepEqual(unprovenClaimsInAnswer('Närstriden fungerar inte ännu: attacken träffar inte. Rörelse med WASD är bevisad.', ledger), []);
  const section = ledgerAnswerSection(ledger);
  assert.match(section, /Speltestarens protokoll/);
  assert.match(section, /❌ Attack träffar och skadar en fiende — misslyckades i speltest \(attacken svingades men träffade aldrig fienden\)/);
  const compact = compactLedger(ledger);
  assert.equal(compact.claims.length, ledger.claims.length);
  assert.ok(JSON.stringify(compact).length < 12000);
});

test('readability is judged from measurements in the running game, desktop and phone', async () => {
  const { readabilityFindings, READABILITY_RULES } = await import('../src/core/game-claim-ledger.mjs');
  const view = entities => ({ viewport: { w: 390, h: 844 }, measuring: true, entities });
  const good = readabilityFindings({
    desktop: view({ player: { cssHeight: 64, viewportShare: 0.07, contrast: 4.2, colorDistance: 0.5 }, 'enemy:wolf': { cssHeight: 40, viewportShare: 0.05, contrast: 1.2, colorDistance: 0.3 } }),
    phone: view({ player: { cssHeight: 34, viewportShare: 0.04, contrast: 4.2, colorDistance: 0.5 } })
  });
  assert.deepEqual(good.issues, [], 'a dim wolf that differs in colour is still readable');
  assert.deepEqual(good.measuredViews, ['desktop', 'phone']);
  assert.equal(good.summary.phone, 'player 34 px, kontrast 4.2');
  const bad = readabilityFindings({
    desktop: view({ player: { cssHeight: 64, viewportShare: 0.07 } }),
    phone: view({ player: { cssHeight: 14, viewportShare: 0.02, contrast: 1.1, colorDistance: 0.05 }, boss: { cssHeight: 520, viewportShare: 0.62 } })
  });
  assert.deepEqual(bad.issues, ['phone:player:TOO_SMALL:14px<28px', 'phone:player:LOW_CONTRAST:1.1', 'phone:boss:TOO_LARGE:62%']);
  const oversized = readabilityFindings({
    desktop: view({ player: { cssHeight: 280, viewportShare: 0.48, contrast: 4, colorDistance: 0.4 } }),
    phone: view({ player: { cssHeight: 34, viewportShare: 0.04, contrast: 4.2, colorDistance: 0.5 } })
  });
  assert.deepEqual(oversized.issues, ['desktop:player:TOO_LARGE:48%']);
  assert.equal(READABILITY_RULES.phone.hero, 28);
  assert.equal(READABILITY_RULES.maxShare, 0.42);
});

test('a rendered magenta frame or a sprite sheet fails the alpha claim', () => {
  const claims = [{ id: 'sprite_alpha', scenario: 'global', label: 'y' }];
  const clean = { render: { assets: [{ id: 'hero', kind: 'sprite', keyed: true, hadAlpha: true, issues: [] }] } };
  const magenta = evaluateClaimLedger({
    claims,
    run: { status: 'completed', contract: true, renderedVisuals: { status: 'failed', magentaFrames: ['start'], findings: [{ label: 'start', issue: 'MAGENTA_KEY_VISIBLE', ratio: 0.22 }] }, scenarios: { move: { snaps: [{ state: clean }], shots: [] } } },
    artifactDigest: digest
  });
  assert.equal(magenta.claims[0].reason, 'RENDERED_MAGENTA_BACKGROUND');
  assert.equal(magenta.verdict, 'partial');
  const sheet = evaluateClaimLedger({
    claims,
    run: { status: 'completed', contract: true, scenarios: { move: { snaps: [{ state: { render: { assets: [{ id: 'hero', kind: 'sprite', keyed: true, hadAlpha: true, issues: ['SPRITE_SHEET_LIKELY'] }] } } }], shots: [] } } },
    artifactDigest: digest
  });
  assert.equal(sheet.claims[0].reason, 'SPRITE_SHEET_RENDERED');
  const bare = evaluateClaimLedger({
    claims: [{ id: 'game_starts', scenario: 'boot', label: 'start' }],
    run: { status: 'completed', contract: true, pageLoaded: true, renderedVisuals: { status: 'failed', magentaFrames: ['phone'], findings: [{ label: 'phone', issue: 'MAGENTA_KEY_VISIBLE', ratio: 0.2 }] }, scenarios: { boot: { snaps: [{ state: { scene: 'play', player: { x: 1 } } }], shots: [] } } },
    artifactDigest: digest
  });
  assert.equal(bare.claims.some(row => row.id === 'rendered_visuals' && row.status === 'failed'), true);
  assert.equal(bare.verdict, 'partial');
  assert.match(ledgerRepairBrief(bare), /magenta key background/);
  assert.doesNotMatch(ledgerRepairBrief(bare), /All 1 claimed features are proven/);
});

test('the readability claim is asked for by art words, runs its own scenario and fails honestly', () => {
  const claims = extractGameClaims('Bygg ett rollspel med snygg grafik som funkar på mobilen');
  const claim = claims.find(row => row.id === 'asset_readability');
  assert.ok(claim, 'art and mobile words ask for readability');
  assert.ok(scenariosForClaims(claims).includes('readability'));
  assert.ok(SCENARIO_ORDER.indexOf('readability') < SCENARIO_ORDER.indexOf('death'), 'measured before destructive scenarios');
  assert.ok(PLAYTEST_SCENARIOS.readability.some(op => op.op === 'viewport' && op.width === 390 && op.height === 844));
  assert.ok(PLAYTEST_SCENARIOS.readability.at(-1).op === 'measure' && PLAYTEST_SCENARIOS.readability.at(-1).on === false, 'sampling is switched off again');
  const snap = (label, entities) => ({ label, state: { scene: 'playing', player: { x: 1, y: 1 }, render: { readability: { measuring: true, entities } } } });
  const run = readability => ({ status: 'completed', contract: true, pageLoaded: true, pageErrors: [], scenarios: { boot: { snaps: [snap('loaded', {})] }, readability: { snaps: readability } } });
  const only = [{ id: 'asset_readability', label: claim.label, scenario: 'readability' }];
  const tiny = evaluateClaimLedger({ claims: only, artifactDigest: digest, run: run([snap('desktop', { player: { cssHeight: 40 } }), snap('phone', { player: { cssHeight: 12 } })]) });
  assert.equal(tiny.claims[0].status, 'failed');
  assert.equal(tiny.claims[0].reason, 'ASSETS_HARD_TO_READ');
  assert.deepEqual(tiny.claims[0].observed.issues, ['phone:player:TOO_SMALL:12px<28px']);
  const fine = evaluateClaimLedger({ claims: only, artifactDigest: digest, run: run([snap('desktop', { player: { cssHeight: 60 } }), snap('phone', { player: { cssHeight: 36 } })]) });
  assert.equal(fine.claims[0].status, 'proven');
  const noPhone = evaluateClaimLedger({ claims: only, artifactDigest: digest, run: run([snap('desktop', { player: { cssHeight: 60 } }), snap('phone', {})]) });
  assert.equal(noPhone.claims[0].status, 'not_run', 'desktop alone never proves "även på mobil"');
  const noKit = evaluateClaimLedger({ claims: only, artifactDigest: digest, run: run([snap('desktop', {}), snap('phone', {})]) });
  assert.equal(noKit.claims[0].status, 'not_implemented');
});

test('a game with real art is held to the art standard without the owner having to ask', () => {
  const plain = extractGameClaims('Gör ett snake-spel med poäng').map(row => row.id);
  assert.ok(!plain.includes('asset_readability'), 'no art in the project, no art claims');
  const withArt = extractGameClaims('Gör ett snake-spel med poäng', { hasGeneratedArt: true });
  for (const id of ['raster_visuals', 'sprite_alpha', 'asset_readability']) {
    const row = withArt.find(item => item.id === id);
    assert.ok(row, id + ' follows from the project having art');
    assert.equal(row.source, 'project');
  }
  assert.equal(withArt.filter(row => row.id === 'asset_readability').length, 1, 'never duplicated when the owner also asked');
  assert.deepEqual(extractGameClaims('Sammanfatta en artikel', { hasGeneratedArt: true }), [], 'only games');
});

test('a readability failure tells the agent exactly what to change', async () => {
  const { readabilityFindings } = await import('../src/core/game-claim-ledger.mjs');
  const findings = readabilityFindings({ phone: { entities: { player: { cssHeight: 17, viewportShare: 0.02, contrast: 1.06, colorDistance: 0.04 } } } });
  assert.match(findings.fixes[0], /Make player at least ×1\.65 larger on a 390 px wide phone \(17 → 28 px\)/);
  assert.match(findings.fixes[1], /Separate player from what is behind it \(contrast 1\.06\)/);
  const snap = (label, entities) => ({ label, state: { scene: 'playing', player: { x: 1, y: 1 }, render: { readability: { measuring: true, entities } } } });
  const ledger = evaluateClaimLedger({ claims: [{ id: 'asset_readability', label: 'Grafiken syns tydligt', scenario: 'readability' }], artifactDigest: digest,
    run: { status: 'completed', contract: true, pageLoaded: true, pageErrors: [], scenarios: { boot: { snaps: [snap('loaded', {})] }, readability: { snaps: [snap('desktop', { player: { cssHeight: 60 } }), snap('phone', { player: { cssHeight: 17 } })] } } } });
  assert.match(ledgerRepairBrief(ledger), /asset_readability \[failed\] fix: Make player at least ×1\.65 larger/);
});


test('slot rounds are proven only with complete desktop and phone samples, shown wins and balance equations', async () => {
  const { nyaSlot } = await import('../src/core/game-slot-engine.mjs');
  const spec = JSON.parse(readFileSync(new URL('../fixtures/nyaslot/lantern-tide.json', import.meta.url), 'utf8'));
  const engine = nyaSlot().create(spec);
  let balance = 100000;
  const makeRound = (seed, includeShown = true, includeBalance = true) => {
    const betMinor = spec.money.defaultBet;
    const before = balance;
    const round = engine.spin({ seed, betMinor, trace: false });
    balance = before - round.wagerMinor + round.totalWinMinor;
    return {
      seed, mode: round.mode, betMinor, wagerMinor: round.wagerMinor, totalWinMinor: round.totalWinMinor,
      ...(includeShown ? { shownWin: engine.format(round.totalWinMinor, 'sv-SE') } : {}),
      ...(includeBalance ? { balanceBeforeMinor: before, balanceAfterMinor: balance } : {})
    };
  };
  const makeRun = (desktop, phone) => ({
    status: 'completed', contract: false, pageErrors: [],
    scenarios: { slotplay: { slotRounds: { desktop, phone }, trace: ['slot:desktop:3', 'slot:phone:3'] } },
    slotSpec: spec
  });
  const claims = [{ id: 'slot_rounds', label: 'slot', scenario: 'slotplay' }];
  const evaluate = run => evaluateClaimLedger({ claims, run, artifactDigest: digest }).claims[0];
  const goodDesktop = [makeRound('desk-1'), makeRound('desk-2'), makeRound('desk-3')];
  const goodPhone = [makeRound('phone-1'), makeRound('phone-2'), makeRound('phone-3')];
  const good = evaluate(makeRun(goodDesktop, goodPhone));
  assert.equal(good.status, 'proven');
  assert.equal(good.evidence.desktop, 3);
  assert.equal(good.evidence.phone, 3);
  assert.equal(good.evidence.balanceChecked, 6);
  assert.equal(evaluate(makeRun(goodDesktop, [])).reason, 'PHONE_VIEWPORT_NOT_MEASURED');
  assert.equal(evaluate(makeRun([], goodPhone)).reason, 'DESKTOP_VIEWPORT_NOT_MEASURED');
  const noBalance = evaluate(makeRun([makeRound('no-balance', true, false)], [makeRound('phone-no-balance', true, false)]));
  assert.equal(noBalance.status, 'not_implemented');
  assert.equal(noBalance.reason, 'SLOT_BALANCE_NOT_RECORDED');
  const noShown = evaluate(makeRun([makeRound('no-shown', false, true)], [makeRound('phone-no-shown', false, true)]));
  assert.equal(noShown.status, 'not_implemented');
  assert.equal(noShown.reason, 'SLOT_SHOWN_WIN_NOT_RECORDED');
});

test('uniform rendered evidence prevents an all-proven gameplay verdict', () => {
 const ledger = evaluateClaimLedger({claims:[{id:'game_starts',scenario:'boot',label:'start'}],artifactDigest:digest,
 run:{status:'completed',contract:true,pageLoaded:true,renderedVisuals:{status:'not_run',findings:[{label:'boot',issue:'FRAME_UNIFORM'}]},scenarios:{boot:{snaps:[{state:{scene:'play',player:{x:1}}}],shots:[]}}}});
 assert.equal(ledger.claims.find(row=>row.id==='rendered_visuals').status,'not_run');
 assert.notEqual(ledger.verdict,'proven');
 assert.match(ledgerRepairBrief(ledger),/Uniform rendered frame/);
});
