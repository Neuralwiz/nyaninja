import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nyaSlot, gameSlotEngineSource, installNyaSlot } from '../src/core/game-slot-engine.mjs';
import { tuneSlotSpec, verifySlotSpec, slotMathFindings, replaySlotRounds, estimateSlotRtp } from '../src/core/game-slot-math.mjs';
import { createSlotDesignMathTool } from '../src/runner/game-proof-integration.mjs';

const fixture = name => JSON.parse(readFileSync(new URL('../fixtures/nyaslot/' + name + '.json', import.meta.url)));
const N = nyaSlot();
const tiny = (over = {}) => ({ schema: 'nyaslot/v1', id: 'tiny', grid: { reels: 5, rows: 3 }, money: { currency: 'SEK', minorPerMajor: 100, bets: [100], defaultBet: 100 },
  pays: 'ways', symbols: [{ id: 'a', kind: 'high', weight: 1, pays: { 3: 1, 4: 2, 5: 5 } }, { id: 'b', kind: 'low', weight: 1, pays: { 3: 0.5, 4: 1, 5: 2 } }, { id: 'w', kind: 'wild', weight: 1 }], ...over });

test('rounds are pure functions of spec, seed, bet and mode, in integer minor units', () => {
  const engine = N.create(fixture('lantern-tide'));
  const a = engine.spin({ seed: 'x-1' }), b = engine.spin({ seed: 'x-1' }), c = engine.spin({ seed: 'x-2' });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.base.steps[0].grid, c.base.steps[0].grid);
  for (const r of [a, c]) { assert.ok(Number.isSafeInteger(r.totalWinMinor)); assert.equal(r.totalWinMinor, r.baseWinMinor + r.freeWinMinor); }
  // trace on/off consumes the same random numbers
  assert.equal(engine.spin({ seed: 'x-1', trace: false }).totalWinMinor, a.totalWinMinor);
  // the browser build of the engine gives the same round
  const root = {}; new Function('window', 'globalThis', gameSlotEngineSource().replace('typeof window !== "undefined" ? window : globalThis', 'window'))(root, root);
  assert.deepEqual(root.NyaSlot.create(fixture('lantern-tide')).spin({ seed: 'x-1' }), a);
});

test('each pay model evaluates hand-made grids correctly', () => {
  const lines = N.create(fixture('classic-lines'));
  // reels × rows; middle line: crown crown wild crown bell → 4 crowns via wild
  const g = [['ace', 'crown', 'king'], ['king', 'crown', 'ace'], ['ace', 'wild', 'king'], ['bell', 'crown', 'ace'], ['ace', 'bell', 'king']];
  const middle = lines.evaluateGrid(g).find(w => w.symbol === 'crown');
  assert.equal(middle.count, 4); assert.equal(middle.pay, 10);
  const ways = N.create(tiny());
  const wg = [['a', 'a', 'b'], ['a', 'w', 'b'], ['a', 'b', 'b'], ['b', 'b', 'b'], ['b', 'b', 'b']];
  const wa = ways.evaluateGrid(wg).find(w => w.symbol === 'a');
  assert.equal(wa.count, 3); assert.equal(wa.ways, 2 * 2 * 1); assert.equal(wa.pay, 1 * 4);
  const cluster = N.create(tiny({ pays: 'cluster', minCluster: 4, symbols: [{ id: 'a', kind: 'high', weight: 1, pays: { 4: 1, 6: 3 } }, { id: 'b', kind: 'low', weight: 1, pays: { 9: 1 } }, { id: 'w', kind: 'wild', weight: 1 }] }));
  const cg = [['a', 'a', 'b'], ['b', 'w', 'b'], ['b', 'a', 'b'], ['b', 'b', 'b'], ['b', 'b', 'b']];
  const ca = cluster.evaluateGrid(cg).find(w => w.symbol === 'a');
  assert.equal(ca.count, 4, 'a-a joined through the wild to the a below');
  const any = N.create(tiny({ pays: 'anywhere', symbols: [{ id: 'a', kind: 'high', weight: 1, pays: { 8: 2, 10: 5 } }, { id: 'b', kind: 'low', weight: 1, pays: { 8: 1 } }, { id: 'c', kind: 'low', weight: 1, pays: { 8: 1 } }] }));
  const ag = [['a', 'a', 'a'], ['a', 'a', 'a'], ['a', 'a', 'a'], ['b', 'c', 'b'], ['c', 'b', 'c']];
  assert.equal(any.evaluateGrid(ag).find(w => w.symbol === 'a').pay, 2, '9 anywhere pays the 8+ tier');
});

test('tumbles, free spins, buy and the max-win cap behave', () => {
  const spec = fixture('lantern-tide');
  const engine = N.create(spec);
  let tumbled = null, triggered = null;
  for (let i = 0; i < 3000 && !(tumbled && triggered); i++) {
    const r = engine.spin({ seed: 't' + i });
    if (!tumbled && r.base.steps.length > 2) tumbled = r;
    if (!triggered && r.featureTriggered) triggered = r;
  }
  assert.ok(tumbled && triggered, 'found a multi-tumble round and a feature trigger');
  assert.equal(tumbled.base.steps.at(-1).wins.length, 0, 'a tumble sequence ends on a grid without wins');
  assert.ok(triggered.base.scatters >= 4 && triggered.free.length >= 10);
  const bought = engine.spin({ seed: 'b1', mode: 'buy' });
  assert.equal(bought.wagerMinor, spec.buy.cost * spec.money.defaultBet);
  assert.equal(bought.featureTriggered, false); assert.ok(bought.freeSpinsPlayed >= 10);
  const capped = N.create({ ...spec, maxWinMultiple: 10 });
  const sim = N.simulate({ ...spec, maxWinMultiple: 10 }, { rounds: 4000, seed: 'cap' });
  assert.ok(sim.maxWinMultiple <= 10 && sim.cappedRounds > 0);
  assert.ok(capped.spin({ seed: 'cap:0' }).totalWinMinor <= 1000);
  assert.throws(() => engine.spin({ betMinor: 7 }), /NYASLOT_BET_INVALID/);
});

test('invalid specs fail with precise codes', () => {
  assert.throws(() => N.validate({ ...tiny(), pays: 'diagonal' }), /NYASLOT_PAY_MODEL_INVALID/);
  assert.throws(() => N.validate({ ...tiny(), money: { currency: 'sek', minorPerMajor: 100, bets: [1], defaultBet: 1 } }), /NYASLOT_MONEY_INVALID/);
  assert.throws(() => N.validate({ ...tiny(), freeSpins: { trigger: 3, spins: 10 } }), /NYASLOT_FREE_SPINS_NEED_SCATTER/);
  assert.throws(() => N.validate({ ...tiny(), symbols: [{ id: 'a', kind: 'high', weight: 1 }, { id: 'b', kind: 'low', weight: 1, pays: { 3: 1 } }, { id: 'w', kind: 'wild', weight: 1 }] }), /NYASLOT_SYMBOL_PAYS_REQUIRED/);
  assert.throws(() => N.validate({ ...tiny(), pays: 'lines', lines: [[0, 0, 0, 0, 3]] }), /NYASLOT_LINES_INVALID/);
});

test('tuning hits the target on a separate verification sample and prices the buy', () => {
  const { spec, report } = tuneSlotSpec(fixture('classic-lines'), { rounds: 60000, featureRounds: 8000, seed: 'unit' });
  assert.ok(Math.abs(report.rtp.estimate - 0.96) <= Math.max(0.006, (report.rtp.ci95[1] - report.rtp.ci95[0]) / 2), JSON.stringify(report.rtp));
  assert.equal(report.lab.status, 'observations_summarized');
  assert.equal(report.lab.certification, 'none');
  assert.notEqual(spec.symbols[0].pays['5'], 50, 'the paytable was scaled');
  assert.deepEqual(spec.symbols.map(s => s.weight), fixture('classic-lines').symbols.map(s => s.weight), 'weights untouched');
  const tide = tuneSlotSpec(fixture('lantern-tide'), { rounds: 40000, featureRounds: 8000, seed: 'unit' });
  assert.ok(Number.isInteger(tide.spec.buy.cost) && tide.spec.buy.cost !== 100, 'buy repriced');
});

test('math findings do not impose generic hit-rate, feature-frequency or max-win targets', () => {
  const report = { targetRtp: 0.96, rtp: { estimate: 0.91, ci95: [0.905, 0.915] }, base: { rtp: 0.91, rtpCi95: [0.9, 0.92], rounds: 1e5, hitRate: 0.05, featureEvery: 2000, featureRate: 0.0005, maxWinMultiple: 120 }, buy: { rtp: 0.8, rtpCi95: [0.79, 0.81] } };
  const result = slotMathFindings(report);
  assert.deepEqual(result.issues.map(i => i.code), ['SLOT_RTP_TARGET_OUTSIDE_INTERVAL']);
  assert.equal(result.profileApplied, false);
  assert.equal(slotMathFindings(null).issues[0].code, 'SLOT_MATH_NOT_SIMULATED');
});

test('math findings apply only the ranges declared by this game creative contract', () => {
  const report = { targetRtp: 0.96, rtp: { estimate: 0.91, ci95: [0.905, 0.915] }, base: { rtp: 0.91, rtpCi95: [0.9, 0.92], rounds: 1e5, hitRate: 0.05, featureEvery: 2000, featureRate: 0.0005, maxWinMultiple: 120 }, buy: { rtp: 0.8, rtpCi95: [0.79, 0.81] } };
  const profile = { rationale: 'This design promises frequent small wins and a rare high-value feature.', hitRateRange: [0.15, 0.35], featureIntervalSpins: [80, 500], maxWinMultipleRange: [250, 5000], buyRtpRange: [0.9, 1.02] };
  const result = slotMathFindings(report, profile);
  assert.deepEqual(result.issues.map(i => i.code), [
    'SLOT_RTP_TARGET_OUTSIDE_INTERVAL',
    'SLOT_HIT_RATE_OUTSIDE_GAME_PROFILE',
    'SLOT_FEATURE_INTERVAL_OUTSIDE_GAME_PROFILE',
    'SLOT_MAX_WIN_OUTSIDE_GAME_PROFILE',
    'SLOT_BUY_RTP_OUTSIDE_GAME_PROFILE'
  ]);
  assert.equal(result.profileApplied, true);
  assert.throws(() => slotMathFindings(report, { hitRateRange: [0.8, 0.2], rationale: 'bad' }), /SLOT_QUALITY_HIT_RATE_RANGE_INVALID/);
});

test('replay catches a client that shows or books something other than the engine result', () => {
  const spec = fixture('lantern-tide'), engine = N.create(spec);
  const r = engine.spin({ seed: 'rp-1' });
  const ok = { seed: 'rp-1', mode: 'base', betMinor: 100, wagerMinor: 100, totalWinMinor: r.totalWinMinor, shownWin: engine.format(r.totalWinMinor), balanceBeforeMinor: 10000, balanceAfterMinor: 10000 - 100 + r.totalWinMinor };
  assert.deepEqual(replaySlotRounds(spec, [ok]).mismatches, []);
  const bad = replaySlotRounds(spec, [{ ...ok, totalWinMinor: r.totalWinMinor + 5, shownWin: '999,99 kr', balanceAfterMinor: ok.balanceAfterMinor + 1 }]).mismatches.map(m => m.code);
  assert.deepEqual(bad, ['SLOT_WIN_NOT_ENGINE_RESULT', 'SLOT_SHOWN_WIN_MISMATCH', 'SLOT_BALANCE_MISMATCH']);
});

test('slot_design_math tunes, writes spec and engine, and rejects invalid specs without writing', async () => {
  const files = new Map();
  const pc = { readWorkspaceFile: async ({ path }) => files.get(path) ?? null, writeWorkspaceFile: async ({ path, content }) => { const { createHash } = await import('node:crypto'); const sha256 = createHash('sha256').update(content).digest('hex'); files.set(path, { sha256, content }); return { sha256, version: 1 }; } };
  const tool = createSlotDesignMathTool({ projectCoordinator: pc });
  const bad = await tool.execute({ spec: { ...fixture('classic-lines'), pays: 'diagonal' } });
  assert.equal(bad.ok, false); assert.equal(bad.error, 'NYASLOT_PAY_MODEL_INVALID'); assert.equal(files.size, 0);
  const badProfile = await tool.execute({ spec: fixture('classic-lines'), qualityProfile: { rationale: 'broken range', hitRateRange: [0.9, 0.1] } });
  assert.equal(badProfile.ok, false); assert.equal(badProfile.error, 'SLOT_QUALITY_HIT_RATE_RANGE_INVALID'); assert.equal(files.size, 0);
  const qualityProfile = { rationale: 'The creative brief wants a broad, forgiving reward rhythm.', hitRateRange: [0, 1] };
  const good = await tool.execute({ spec: fixture('classic-lines'), qualityProfile });
  assert.deepEqual(good.files, ['slot-math.json', 'nyaninja-slot.js']);
  const saved = JSON.parse(files.get('slot-math.json').content);
  assert.equal(saved.report.specDigest.length, 64);
  assert.deepEqual(saved.report.qualityProfile, qualityProfile);
  assert.ok(good.summary.rtp.includes('target 96.00 %'));
  assert.ok(good.usage.spin.includes('Never compute a win in the client'));
});

test('slot_rounds is judged by replaying recorded rounds, without the snapshot contract', async () => {
  const { evaluateClaimLedger, extractGameClaims, PLAYTEST_SCENARIOS } = await import('../src/core/game-claim-ledger.mjs');
  const { buildPlaytestScenarioCode } = await import('../src/adapters/game/artifact-playtest.mjs');
  const spec = fixture('classic-lines'), engine = N.create(spec);
  assert.ok(extractGameClaims('Gör en slot med 10 linjer').some(c => c.id === 'slot_rounds'));
  assert.equal(extractGameClaims('ett plattformsspel', { usesNyaSlot: true }).find(c => c.id === 'slot_rounds').source, 'project');
  const recorded = seed => { const r = engine.spin({ seed }); return { seed, mode: 'base', betMinor: 20, wagerMinor: 20, totalWinMinor: r.totalWinMinor, shownWin: engine.format(r.totalWinMinor), balanceBeforeMinor: 1000, balanceAfterMinor: 980 + r.totalWinMinor }; };
  const claims = [{ id: 'slot_rounds', label: 'x', scenario: 'slotplay' }];
  const judge = (slotplay, slotSpec = spec) => evaluateClaimLedger({ claims, artifactDigest: 'c'.repeat(64), run: { status: 'completed', contract: false, pageLoaded: true, pageErrors: [], slotSpec, scenarios: { boot: { snaps: [] }, slotplay } } }).claims[0];
  const good = { snaps: [], trace: ['slot:desktop:2', 'slot:phone:1'], slotRounds: { desktop: [recorded('s1'), recorded('s2')], phone: [recorded('s3')] } };
  assert.equal(judge(good).status, 'proven');
  assert.equal(judge(good, null).reason, 'SLOT_SPEC_MISSING');
  assert.equal(judge({ ...good, slotRounds: { desktop: good.slotRounds.desktop } }).reason, 'PHONE_VIEWPORT_NOT_MEASURED');
  assert.equal(judge({ snaps: [], trace: ['slot:desktop:unbound'] }).reason, 'SLOT_RUNTIME_NOT_BOUND');
  assert.equal(judge({ snaps: [], trace: ['slot:desktop:no-round-0'], slotRounds: { desktop: [] } }).reason, 'SLOT_SPIN_DID_NOTHING');
  const cheat = judge({ ...good, slotRounds: { ...good.slotRounds, phone: [{ ...recorded('s3'), totalWinMinor: 99999 }] } });
  assert.equal(cheat.status, 'failed'); assert.equal(cheat.observed.mismatches[0].code, 'SLOT_WIN_NOT_ENGINE_RESULT');
  assert.doesNotThrow(() => new Function('browser', 'return (' + buildPlaytestScenarioCode('https://a.example/x/', 'slotplay', PLAYTEST_SCENARIOS.slotplay) + ')'));
  assert.throws(() => buildPlaytestScenarioCode('https://a.example/x/', 'slotplay', [{ op: 'slotSpins', label: 'x', count: 99 }]), /PLAYTEST_SLOT_SPINS_INVALID/);
});
