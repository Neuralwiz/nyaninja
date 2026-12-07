/**
 * The Mathematician for NyaSlot games: tune a spec to a target RTP, price the feature
 * buy, verify on a separate sample, judge the maths against studio expectations and
 * hand the observations to the shared Slot Math Lab report format.
 *
 * Tuning only scales the paytable (and the buy price); it never changes weights, the
 * grid or the RNG, so the shape of the game the designer chose is preserved. Every
 * number here is a Monte Carlo estimate with a stated interval, not a certification.
 */
import { createHash } from 'node:crypto';
import { nyaSlot, gameSlotEngineSource, GAME_SLOT_ENGINE_VERSION } from './game-slot-engine.mjs';
import { SLOT_MATH_ADAPTER_SCHEMA, createSlotSimulationPlan, summarizeSlotSimulation } from '../verification/slot-math-lab.mjs';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const round4 = v => Math.round(v * 10000) / 10000;

/**
 * A quality profile is authored from this game's creative contract by the Operator.
 * No universal hit-rate, feature-frequency or max-win target is assumed here.
 * Only explicitly declared expectations can produce design findings.
 */
export function validateSlotQualityProfile(profile) {
  const fail = code => { const error = new Error(code); error.code = code; throw error; };
  if (profile == null) return null;
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) fail('SLOT_QUALITY_PROFILE_INVALID');
  const out = {};
  if (typeof profile.rationale === 'string' && profile.rationale.trim()) out.rationale = profile.rationale.trim().slice(0, 500);
  const range = (value, code, min = 0, max = Infinity) => {
    if (!Array.isArray(value) || value.length !== 2 ||
        !value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max) ||
        value[0] > value[1]) throw new Error(code);
    return [...value];
  };
  if (profile.hitRateRange !== undefined) out.hitRateRange = range(profile.hitRateRange, 'SLOT_QUALITY_HIT_RATE_RANGE_INVALID', 0, 1);
  if (profile.featureIntervalSpins !== undefined) out.featureIntervalSpins = range(profile.featureIntervalSpins, 'SLOT_QUALITY_FEATURE_INTERVAL_INVALID', 1);
  if (profile.maxWinMultipleRange !== undefined) out.maxWinMultipleRange = range(profile.maxWinMultipleRange, 'SLOT_QUALITY_MAX_WIN_RANGE_INVALID', 1);
  if (profile.buyRtpRange !== undefined) out.buyRtpRange = range(profile.buyRtpRange, 'SLOT_QUALITY_BUY_RTP_RANGE_INVALID', 0);
  if (!Object.keys(out).some(key => key !== 'rationale')) fail('SLOT_QUALITY_PROFILE_EXPECTATION_REQUIRED');
  if (!out.rationale) fail('SLOT_QUALITY_PROFILE_RATIONALE_REQUIRED');
  return Object.freeze(out);
}

export function slotSpecDigest(spec) { return sha256(JSON.stringify(spec)); }
export function slotEngineDigest() { return sha256(gameSlotEngineSource()); }

function scalePays(spec, factor) {
  const next = clone(spec);
  for (const symbol of next.symbols) {
    if (!symbol.pays || !['high', 'low', 'wild', 'scatter'].includes(symbol.kind)) continue;
    for (const key of Object.keys(symbol.pays)) symbol.pays[key] = round4(symbol.pays[key] * factor);
  }
  return next;
}

/**
 * Stratified RTP estimate. Free spins carry much of the return but trigger rarely, so a plain
 * base-game simulation is very noisy. Instead:
 *   RTP = E[base win per spin] + P(trigger) × E[feature payout]
 * where the feature payout is measured on bought features (every sample is a feature). The
 * feature that follows a base trigger is the same feature a buy plays, so this is unbiased;
 * its variance is far smaller. Returned in bet multiples per spin, with a 95 % interval.
 */
export function estimateSlotRtp(spec, { rounds = 150000, featureRounds = 30000, seed = 'est' } = {}) {
  const N = nyaSlot();
  const S = N.validate(spec);
  const baseSim = N.simulate(spec, { rounds, seed: seed + ':base' });
  const B = baseSim.baseRtp, varB = (baseSim.baseStdDev ** 2) / rounds;
  if (!S.freeSpins) return { rtp: baseSim.rtp, ci95: baseSim.rtpCi95, base: B, triggerRate: 0, featureMultiple: 0, baseSim, featureSim: null };
  const probe = clone(spec); probe.buy = { cost: 1 };
  const featureSim = N.simulate(probe, { rounds: featureRounds, seed: seed + ':feature', mode: 'buy' });
  const p = baseSim.features / rounds, varP = p * (1 - p) / rounds;
  const F = featureSim.rtp, varF = (featureSim.stdDev ** 2) / featureRounds;
  const rtp = B + p * F;
  const half = 1.96 * Math.sqrt(varB + F * F * varP + p * p * varF);
  return { rtp, ci95: [Math.max(0, rtp - half), rtp + half], base: B, triggerRate: p, featureMultiple: F, featureStdDev: featureSim.stdDev, baseSim, featureSim };
}

/**
 * tuneSlotSpec(spec, { targetRtp, rounds, featureRounds, seed })
 * → { spec (tuned), report }. Tuning estimates and the verification estimate use different seeds.
 */
export function tuneSlotSpec(input, options = {}) {
  const N = nyaSlot();
  const base = N.validate(input);
  const targetRtp = options.targetRtp ?? base.targetRtp ?? 0.96;
  if (!(targetRtp >= 0.8 && targetRtp <= 0.995)) throw new Error('NYASLOT_TARGET_RTP_INVALID');
  const rounds = Math.max(20000, Math.min(3_000_000, options.rounds ?? 300000));
  const featureRounds = Math.max(5000, Math.min(1_000_000, options.featureRounds ?? 100000));
  const seed = String(options.seed ?? 'tune');
  let spec = clone(input);
  spec.targetRtp = targetRtp;
  // Every win is a pay times a multiplier, so the return scales linearly with the paytable:
  // one large estimate and one scaling beat several small passes that chase noise.
  const estimate = estimateSlotRtp(spec, { rounds, featureRounds, seed: seed + ':estimate' });
  if (!(estimate.rtp > 0)) throw new Error('NYASLOT_TUNE_NO_WINS');
  const factor = targetRtp / estimate.rtp;
  spec = scalePays(spec, factor);
  estimate.featureMultiple *= factor;
  const passes = [{ pass: 0, rtp: estimate.rtp, ci95: estimate.ci95, rounds, featureRounds, factor }];
  // Price the feature buy so it returns the target: cost = average feature payout / target.
  let buy = null;
  if (spec.buy && estimate.featureMultiple > 0) {
    const cost = Math.max(10, Math.round(estimate.featureMultiple / targetRtp));
    spec.buy = { cost };
    buy = { cost, averageFeatureMultiple: estimate.featureMultiple };
  }
  const report = verifySlotSpec(spec, { rounds: options.verifyRounds ?? rounds, featureRounds, seed: seed + ':verify', tuning: { passes, buy }, qualityProfile: options.qualityProfile });
  return { spec, report };
}

/** Simulate on a verification seed and build the report (with Slot Math Lab summary and findings). */
export function verifySlotSpec(spec, options = {}) {
  const N = nyaSlot();
  const S = N.validate(spec);
  const rounds = Math.max(1000, Math.min(5_000_000, options.rounds ?? 300000));
  const seed = String(options.seed ?? 'verify');
  const sim = N.simulate(spec, { rounds, seed, observations: true });
  const estimate = estimateSlotRtp(spec, { rounds, featureRounds: options.featureRounds ?? 100000, seed: seed + ':est' });
  const buySim = S.buy ? N.simulate(spec, { rounds: Math.max(2000, Math.min(200000, Math.round((options.featureRounds ?? 100000) / 2))), seed: seed + ':buy', mode: 'buy' }) : null;
  const specDigest = slotSpecDigest(spec);
  const engineDigest = slotEngineDigest();
  const adapter = {
    schema: SLOT_MATH_ADAPTER_SCHEMA, id: 'nyaslot:' + S.id, version: S.version, architecture: 'nyaslot',
    // NyaSlot projects have no foreign source to pin: the engine source and the spec are the identity.
    source: { commit: engineDigest, digest: specDigest },
    round: { entrypoint: 'NyaSlot.spin', rng: 'nyaslot/sfc32-cyrb128', seedable: true },
    money: { currency: S.money.currency, minorUnitsPerMajor: S.money.minorPerMajor, stakeUnit: 'minor', payoutUnit: 'minor' },
    game: { modes: S.buy ? ['base', 'buy'] : ['base'], maxPayoutMultiple: S.maxWinMultiple }
  };
  const plan = createSlotSimulationPlan({ adapter, mode: 'base', seeds: [seed], roundsPerSeed: rounds, sourceDigest: specDigest });
  const lab = summarizeSlotSimulation({ adapter, plan, rounds: sim.observations });
  const { observations, ...summary } = sim;
  const report = {
    schema: 'nyaninja/slot-math-report/v1', engine: GAME_SLOT_ENGINE_VERSION, engineDigest, specDigest,
    game: S.id, specVersion: S.version, targetRtp: S.targetRtp, pays: S.pays, grid: { reels: S.reels, rows: S.rows },
    // rtp: the stratified estimate (primary); base.rtp: the plain simulation the Slot Math Lab summarised.
    rtp: { estimate: estimate.rtp, ci95: estimate.ci95, method: estimate.featureSim ? 'stratified_base_plus_feature' : 'plain', baseComponent: estimate.base, triggerRate: estimate.triggerRate, featureMultiple: estimate.featureMultiple },
    base: summary, buy: buySim ? { cost: S.buy.cost, rtp: buySim.rtp, rtpCi95: buySim.rtpCi95, rounds: buySim.rounds, maxWinMultiple: buySim.maxWinMultiple } : null,
    lab: { schema: lab.schema, status: lab.status, certification: lab.certification, sampleCount: lab.sampleCount, observedRtp: lab.observedRtp, hitFrequency: lab.hitFrequency, featureTriggerFrequency: lab.featureTriggerFrequency, confidence95: lab.confidence95 ?? null },
    ...(options.tuning ? { tuning: options.tuning } : {}),
    ...(options.qualityProfile ? { qualityProfile: validateSlotQualityProfile(options.qualityProfile) } : {}),
    certification: 'none — Monte Carlo estimate on play money; real-money release needs a certified RNG and an accredited lab'
  };
  report.findings = slotMathFindings(report, report.qualityProfile ?? null);
  return report;
}

/**
 * Evaluate only expectations declared for this game's creative contract.
 * RTP is compared with its own confidence interval; subjective distribution targets
 * are never inferred from genre labels or a studio-wide constant.
 */
export function slotMathFindings(report, qualityProfile = report?.qualityProfile ?? null) {
  const issues = [], fixes = [];
  const add = (code, detail, fix, severity = 'warning') => {
    issues.push({ code, detail, severity });
    if (fix && !fixes.includes(fix)) fixes.push(fix);
  };
  const b = report?.base;
  if (!b) return { issues: [{ code: 'SLOT_MATH_NOT_SIMULATED', detail: 'no simulation', severity: 'blocked' }], fixes: ['Run slot_design_math before claiming anything about the maths.'], ok: false };
  const profile = qualityProfile == null ? null : validateSlotQualityProfile(qualityProfile);
  const rtp = report.rtp?.estimate ?? b.rtp;
  const ci = report.rtp?.ci95 ?? b.rtpCi95;
  if (report.targetRtp != null && Array.isArray(ci) && ci.length === 2 &&
      (report.targetRtp < ci[0] || report.targetRtp > ci[1])) {
    add('SLOT_RTP_TARGET_OUTSIDE_INTERVAL',
      'target ' + (report.targetRtp * 100).toFixed(2) + ' % is outside the observed 95 % interval ' +
      (ci[0] * 100).toFixed(2) + '–' + (ci[1] * 100).toFixed(2) + ' %',
      'Revisit the paytable and run a fresh seeded verification sample.');
  }
  if (!Array.isArray(ci) || ci.length !== 2 || !ci.every(Number.isFinite)) {
    add('SLOT_RTP_UNCERTAINTY_UNAVAILABLE', 'the current sample does not support a confidence interval',
      'Use a fixed-stake reproducible sample with enough independent observations to estimate uncertainty.', 'needs_more_evidence');
  }
  if (profile?.hitRateRange && (b.hitRate < profile.hitRateRange[0] || b.hitRate > profile.hitRateRange[1])) {
    add('SLOT_HIT_RATE_OUTSIDE_GAME_PROFILE',
      (b.hitRate * 100).toFixed(2) + ' %; expected ' +
      (profile.hitRateRange[0] * 100).toFixed(1) + '–' + (profile.hitRateRange[1] * 100).toFixed(1) + ' %',
      'Revisit symbol weights and pay thresholds against the intended reward rhythm.');
  }
  if (profile?.featureIntervalSpins && b.featureEvery != null &&
      (b.featureEvery < profile.featureIntervalSpins[0] || b.featureEvery > profile.featureIntervalSpins[1])) {
    add('SLOT_FEATURE_INTERVAL_OUTSIDE_GAME_PROFILE',
      'observed interval 1 in ' + b.featureEvery + '; expected 1 in ' +
      profile.featureIntervalSpins[0] + '–' + profile.featureIntervalSpins[1],
      'Revisit the feature trigger and scatter distribution against the intended pacing.');
  }
  if (profile?.maxWinMultipleRange &&
      (b.maxWinMultiple < profile.maxWinMultipleRange[0] || b.maxWinMultiple > profile.maxWinMultipleRange[1])) {
    add('SLOT_MAX_WIN_OUTSIDE_GAME_PROFILE',
      'observed maximum ' + b.maxWinMultiple + '×; expected ' +
      profile.maxWinMultipleRange[0] + '–' + profile.maxWinMultipleRange[1] + '×',
      'Revisit the premium-pay and multiplier distribution against the intended top-end experience.');
  }
  if (profile?.buyRtpRange && report.buy &&
      (report.buy.rtp < profile.buyRtpRange[0] || report.buy.rtp > profile.buyRtpRange[1])) {
    add('SLOT_BUY_RTP_OUTSIDE_GAME_PROFILE',
      'observed buy RTP ' + (report.buy.rtp * 100).toFixed(2) + ' %; expected ' +
      (profile.buyRtpRange[0] * 100).toFixed(1) + '–' + (profile.buyRtpRange[1] * 100).toFixed(1) + ' %',
      'Revisit the feature-buy price and feature payout distribution.');
  }
  return { issues, fixes, ok: issues.length === 0, profileApplied: Boolean(profile) };
}

/** Replay rounds the browser recorded and compare them with the engine. Pure apart from the engine. */
export function replaySlotRounds(spec, rounds, { locale } = {}) {
  const N = nyaSlot();
  const engine = N.create(spec);
  const mismatches = [];
  let checked = 0, balanceChecked = 0, shownChecked = 0;
  for (const row of (Array.isArray(rounds) ? rounds : []).slice(0, 200)) {
    if (!row || typeof row.seed !== 'string' || !Number.isSafeInteger(row.betMinor)) { mismatches.push({ code: 'SLOT_ROUND_RECORD_INVALID', seed: row?.seed ?? null }); continue; }
    let replay;
    try { replay = engine.spin({ seed: row.seed, betMinor: row.betMinor, mode: row.mode || 'base', trace: false }); }
    catch (error) { mismatches.push({ code: 'SLOT_ROUND_NOT_REPLAYABLE', seed: row.seed, detail: String(error.message).slice(0, 80) }); continue; }
    checked++;
    if (row.totalWinMinor !== replay.totalWinMinor) mismatches.push({ code: 'SLOT_WIN_NOT_ENGINE_RESULT', seed: row.seed, recorded: row.totalWinMinor, engine: replay.totalWinMinor });
    if (row.wagerMinor != null && row.wagerMinor !== replay.wagerMinor) mismatches.push({ code: 'SLOT_WAGER_MISMATCH', seed: row.seed, recorded: row.wagerMinor, engine: replay.wagerMinor });
    if (row.shownWin != null) {
      shownChecked++;
      const digits = s => String(s).replace(/[^\d]/g, '');
      if (digits(row.shownWin) !== digits(engine.format(replay.totalWinMinor, locale)) && digits(row.shownWin).replace(/^0+/, '') !== String(replay.totalWinMinor))
        mismatches.push({ code: 'SLOT_SHOWN_WIN_MISMATCH', seed: row.seed, shown: row.shownWin, engine: engine.format(replay.totalWinMinor, locale) });
    }
    if (Number.isSafeInteger(row.balanceBeforeMinor) && Number.isSafeInteger(row.balanceAfterMinor)) {
      balanceChecked++;
      const expected = row.balanceBeforeMinor - replay.wagerMinor + replay.totalWinMinor;
      if (row.balanceAfterMinor !== expected) mismatches.push({ code: 'SLOT_BALANCE_MISMATCH', seed: row.seed, recorded: row.balanceAfterMinor, expected });
    }
  }
  return { checked, shownChecked, balanceChecked, mismatches };
}
