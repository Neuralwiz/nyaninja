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
