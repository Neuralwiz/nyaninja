import test from 'node:test';
import assert from 'node:assert/strict';
import { installNyaMoments, gameMomentsSource, momentFindings, MOMENT_RULES, GAME_MOMENTS_PATH } from '../src/core/game-moments.mjs';
import { extractGameClaims, PLAYTEST_SCENARIOS, SCENARIO_ORDER, scenariosForClaims, evaluateClaimLedger } from '../src/core/game-claim-ledger.mjs';
import { buildPlaytestScenarioCode } from '../src/adapters/game/artifact-playtest.mjs';
import { createGameMomentsTool } from '../src/runner/game-proof-integration.mjs';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';

const row = (over = {}) => ({ name: 'bigWin', startedAt: 0, endedAt: 9000, durationMs: 9000, skipped: false, skipLatencyMs: null, frames: 500, slowFrames: 5, hitches: 0, worstFrameMs: 40,
  titlePx: 58, amountPx: 44, viewport: { width: 390, height: 844 }, turbo: false, tiersShown: ['big', 'mega', 'epic'], expectedText: '623,50 kr', finalText: '623,50 kr', ...over });

test('the moments source is self-contained and installs NyaMoments without a document', () => {
  const root = {};
  new Function('window', 'globalThis', gameMomentsSource().replace('typeof window !== "undefined" ? window : globalThis', 'window'))(root, root);
  assert.equal(typeof root.NyaMoments.bigWin, 'function');
  assert.equal(typeof root.__NYANINJA_MOMENTS__.rehearse, 'function');
  assert.equal(root.NyaMoments.bigWin({ amount: 50, bet: 10 }), null, 'below the first tier is not a big win');
  assert.equal(root.NyaMoments.tierFor(623.5, 10), 'epic');
  assert.equal(root.NyaMoments.tierFor(300, 10), 'mega');
  assert.equal(GAME_MOMENTS_PATH, 'nyaninja-moments.js');
  assert.equal(installNyaMoments(root), root.NyaMoments, 'idempotent');
});

test('a well-paced big win passes; each broken rule is named with a fix', () => {
  assert.equal(momentFindings({ moments: [row()] }).issues.length, 0);
  const codes = r => momentFindings({ moments: [r] }).issues.map(i => i.code);
  assert.deepEqual(codes(row({ finalText: '623,00 kr' })), ['MOMENT_WRONG_FINAL_VALUE']);
  assert.deepEqual(codes(row({ durationMs: 1200, endedAt: 1200 })), ['MOMENT_TOO_SHORT']);
  assert.deepEqual(codes(row({ durationMs: 30000, endedAt: 30000 })), ['MOMENT_TOO_LONG']);
  assert.deepEqual(codes(row({ skipped: true, skipLatencyMs: 900, durationMs: 2000 })), ['MOMENT_SKIP_SLOW']);
  assert.deepEqual(codes(row({ expectSkip: true })), ['MOMENT_SKIP_IGNORED']);
  assert.deepEqual(codes(row({ titlePx: 20 })), ['MOMENT_TEXT_SMALL']);
  assert.deepEqual(codes(row({ slowFrames: 200 })), ['MOMENT_JANK']);
  assert.deepEqual(codes(row({ worstFrameMs: 400, hitches: 1 })), [], 'one long frame is noise');
  assert.deepEqual(codes(row({ endedAt: null, durationMs: null })), ['MOMENT_NOT_FINISHED']);
  assert.ok(momentFindings({ moments: [row({ titlePx: 20 })] }).fixes[0].includes('34'));
  assert.equal(MOMENT_RULES.bigWin.minTitlePxPhone, 34);
  // turbo halves the bounds
  assert.deepEqual(codes(row({ turbo: true, durationMs: 9000 })), ['MOMENT_TOO_LONG']);
});

test('slot requests and projects with NyaMoments get the big_moments claim and the moments scenario', () => {
  assert.ok(extractGameClaims('Gör ett slotspel med free spins').some(c => c.id === 'big_moments'));
  const fromProject = extractGameClaims('Gör ett plattformsspel', { usesMoments: true }).find(c => c.id === 'big_moments');
  assert.equal(fromProject.source, 'project');
  assert.ok(!extractGameClaims('Gör ett plattformsspel').some(c => c.id === 'big_moments'));
  // Leftovers from an earlier slot game in the same project do not hold a new action-RPG to slot moments.
  for (const goal of ['Skapa ett snyggt roligt diablo liknande spel', 'Bygg ett action-RPG i en mörk dungeon'])
    assert.ok(!extractGameClaims(goal, { usesMoments: true, usesNyaSlot: true }).some(c => ['big_moments', 'slot_rounds'].includes(c.id)), goal);
  assert.ok(extractGameClaims('Bygg ett diablo-liknande slotspel', { usesMoments: true }).some(c => c.id === 'big_moments'));
  assert.ok(scenariosForClaims([{ id: 'big_moments', scenario: 'moments' }]).includes('moments'));
  assert.ok(SCENARIO_ORDER.indexOf('moments') < SCENARIO_ORDER.indexOf('death'));
  const code = buildPlaytestScenarioCode('https://a.example/x/', 'moments', PLAYTEST_SCENARIOS.moments);
  assert.doesNotThrow(() => new Function('browser', 'return (' + code + ')'));
  assert.throws(() => buildPlaytestScenarioCode('https://a.example/x/', 'moments', [{ op: 'rehearse', label: 'x', names: ['explode'] }]), /PLAYTEST_REHEARSE_INVALID/);
});

test('the ledger proves, refutes or reports missing moments from rehearsal telemetry', () => {
  const claims = [{ id: 'big_moments', label: 'x', scenario: 'moments' }];
  const judge = moments => evaluateClaimLedger({ claims, artifactDigest: 'a'.repeat(64), run: { status: 'completed', contract: true, pageLoaded: true, pageErrors: [], scenarios: { boot: { snaps: [{ label: 'loaded', state: { scene: 'playing' } }] }, moments } } }).claims[0];
  const good = { snaps: [{ label: 'after', state: { scene: 'playing' } }], trace: ['rehearse:desktop:1', 'tap:skip', 'rehearse:skip:1', 'rehearse:phone:1'], moments: { desktop: [row({ viewport: { width: 1280, height: 720 }, titlePx: 108 })], skip: [row({ skipped: true, skipLatencyMs: 30, durationMs: 2600 })], phone: [row()] } };
  assert.equal(judge(good).status, 'proven');
  assert.equal(judge({ ...good, moments: { ...good.moments, skip: [row()] } }).observed.issues[0].code, 'MOMENT_SKIP_IGNORED');
  assert.equal(judge({ snaps: good.snaps, trace: ['rehearse:desktop:unavailable'] }).reason, 'MOMENTS_RUNTIME_MISSING');
  assert.equal(judge({ ...good, moments: { desktop: good.moments.desktop } }).reason, 'PHONE_VIEWPORT_NOT_MEASURED');
});

test('game_install_moments writes the runtime once through the hashed write path', async () => {
  const files = new Map();
  const projectCoordinator = {
    readWorkspaceFile: async ({ path }) => files.get(path) ?? null,
    writeWorkspaceFile: async ({ path, content }) => { const { createHash } = await import('node:crypto'); const sha256 = createHash('sha256').update(content).digest('hex'); files.set(path, { sha256 }); return { sha256, version: 1 }; }
  };
  const tool = createGameMomentsTool({ projectCoordinator });
  const first = await tool.execute({});
  assert.equal(first.path, 'nyaninja-moments.js');
  assert.ok(first.usage.moments.includes('bigWin'));
  const second = await tool.execute({});
  assert.equal(second.unchanged, true);
  assert.ok(gameProductionGuidance().includes('game_install_moments'));
});

test('living symbols: liven/celebrate/still exist, pose drives canvas games deterministically and respects reduced motion', () => {
  const root = {};
  new Function('window', 'globalThis', gameMomentsSource().replace('typeof window !== "undefined" ? window : globalThis', 'window'))(root, root);
  const M = root.NyaMoments;
  for (const fn of ['liven', 'celebrate', 'still', 'pose']) assert.equal(typeof M[fn], 'function', fn);
  const a = M.pose('premium', 1400, 2), b = M.pose('premium', 1400, 2), c = M.pose('premium', 1400, 3);
  assert.deepEqual(a, b, 'same time and index → same pose');
  assert.notDeepEqual(a, c, 'neighbours are out of step');
  assert.ok(a.scale >= 1 && a.scale <= 1.04);
  assert.ok(Math.abs(M.pose('wild', 600, 0).rotate) <= 0.06);
  assert.equal(M.pose('low', 500, 0).shine, null, 'low symbols carry no light sweep');
  M.configure({ reducedMotion: true });
  assert.deepEqual(M.pose('scatter', 800, 1), { scale: 1, rotate: 0, dy: 0, glow: 0, shine: null });
  assert.equal(M.liven([], { style: 'premium' }).name, 'liven');
});


test('default reward moments use neutral game language, never casino win labels', () => {
  const root = {};
  new Function('window', 'globalThis', gameMomentsSource().replace('typeof window !== "undefined" ? window : globalThis', 'window'))(root, root);
  const tiers = root.NyaMoments.report().config.tiers;
  assert.deepEqual(tiers.map(t => t.label), ['GREAT!', 'EPIC!', 'LEGENDARY!', 'MYTHIC!']);
  assert.ok(!tiers.some(t => /BIG WIN|MEGA WIN|FREE SPINS/i.test(t.label)));
});


test('generic moment defaults do not inject slot-only labels', () => {
  const root = { document: null, performance: { now: () => 0 }, matchMedia: () => ({ matches: true }) };
  installNyaMoments(root);
  const labels = root.NyaMoments.report().config.labels;
  assert.equal(labels.freeSpins, 'BONUS ROUND');
  assert.equal(labels.tapToStart, 'TAP TO CONTINUE');
  assert.ok(!JSON.stringify(labels).match(/FREE SPINS|TAP TO START|BIG WIN|MEGA WIN/i));
});


test('generic NyaMoments tool description does not prime unrelated slot vocabulary', () => {
  const tool = createGameMomentsTool({});
  assert.doesNotMatch(tool.description, /slot|casino|reel|payout/i);
  assert.match(tool.description, /owner-defined game/);
});
