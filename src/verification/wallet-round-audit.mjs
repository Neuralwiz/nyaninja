/**
 * Verification Engine: wallet/round accounting audit.
 *
 * Domain-neutral. It judges observations that a harness recorded while it
 * played a built game against a play-money wallet: what the wallet charged and
 * paid, what the game logged for each round, what the screen showed, what
 * happened when the stake exceeded the balance, and how the UI measured on a
 * phone. It never executes game code, never certifies RTP/RNG and knows no
 * studio-specific message names (protocol adapters translate those).
 *
 * Output is a ledger in the existing feature-claim shape
 * (nyaninja/game-claim-ledger/v1): proven / failed / not_implemented / not_run.
 */
const fail = code => { throw new Error(code); };
const finite = value => typeof value === 'number' && Number.isFinite(value);
/** Money is compared in integer minor units (öre/cent); 1e-6 absorbs float noise only. */
const minor = value => Math.round(value * 100);
const isMinorExact = value => finite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const money = value => Math.round(value * 100) / 100;

export const AUDIT_DEFAULTS = Object.freeze({
  minTouchPx: 44,
  minTextPx: 10,
  stuckRoundMs: 30000,
  maxFindingsPerClaim: 8
});

export const WALLET_AUDIT_CLAIMS = Object.freeze([
  { id: 'floor_boot', label: 'Spelet startar, binder plånboken och tar emot spel' },
  { id: 'floor_balance_equation', label: 'Plånbok: saldo efter = saldo före − insats + vinst, varje runda' },
  { id: 'floor_log_equation', label: 'Rundloggen: kredit efter = kredit före + vinst, varje runda' },
  { id: 'floor_minor_unit_precision', label: 'Rundloggens vinst är exakt det belopp plånboken betalade (öresprecision)' },
  { id: 'floor_display_agreement', label: 'Saldot på skärmen stämmer med plånboken efter varje runda' },
  { id: 'floor_unique_round_ids', label: 'Inga dubbla rund-id' },
  { id: 'floor_no_stuck_rounds', label: 'Ingen runda hänger sig' },
  { id: 'floor_no_js_errors', label: 'Inga JavaScript-fel från spelet' },
  { id: 'floor_insufficient_funds_no_charge', label: 'För lite saldo: ingen insats dras och ingen runda spelas' },
  { id: 'floor_insufficient_funds_feedback', label: 'För lite saldo: spelaren eller lobbyn får besked' },
  { id: 'floor_insufficient_funds_control_state', label: 'För lite saldo: snurrknappen ser inte aktiv ut' },
  { id: 'floor_touch_targets', label: 'Knappar på mobil är minst 44 px' },
  { id: 'floor_text_readability', label: 'Text på mobil är läsbar (minsta teckenstorlek)' }
]);

const proven = (evidence) => ({ status: 'proven', evidence });
const failed = (reason, findings) => ({ status: 'failed', reason, findings });
const notRun = (reason) => ({ status: 'not_run', reason });
const missing = (reason) => ({ status: 'not_implemented', reason });

function cap(list, n) { return list.slice(0, n); }

/** Wallet truth: before − stake + paid == after, in minor units. */
function balanceEquation(rounds, n) {
  const settled = rounds.filter(r => r.rejected !== true && finite(r.walletBefore) && finite(r.walletAfter) && finite(r.stake) && finite(r.paid));
  if (!settled.length) return notRun('NO_SETTLED_WALLET_ROUNDS');
  const bad = settled.filter(r => minor(r.walletBefore) - minor(r.stake) + minor(r.paid) !== minor(r.walletAfter));
  return bad.length
    ? failed('WALLET_BALANCE_EQUATION_BROKEN', cap(bad.map(r => ({ round: r.id, before: r.walletBefore, stake: r.stake, paid: r.paid, after: r.walletAfter })), n))
    : proven({ rounds: settled.length });
}

/**
 * Game log truth. Studios log creditBefore either before or after the stake is taken;
 * both are valid if used consistently: after-stake → creditAfter = creditBefore + win,
 * before-stake → creditAfter = creditBefore − stake + win. Mixed or neither fails.
 */
function logEquation(rounds, n) {
  const logged = rounds.filter(r => r.log && finite(r.log.creditBefore) && finite(r.log.creditAfter) && finite(r.log.win));
  if (!logged.length) return rounds.some(r => r.log) ? notRun('ROUND_LOG_INCOMPLETE') : missing('GAME_SENDS_NO_ROUND_LOG');
  const near = (x, y) => Math.abs(x - y) <= 0.005;
  const stakeOf = r => finite(r.log.stake) ? r.log.stake : finite(r.stake) ? r.stake : 0;
  const after = r => near(r.log.creditBefore + r.log.win, r.log.creditAfter);
  const before = r => near(r.log.creditBefore - stakeOf(r) + r.log.win, r.log.creditAfter);
  // Rounds with no stake (free spins) fit both conventions and do not decide which one is used.
  const deciding = logged.filter(r => stakeOf(r) > 0);
  const convention = deciding.length && deciding.every(after) ? 'after_stake' : deciding.length && deciding.every(before) ? 'before_stake' : deciding.length ? null : 'after_stake';
  const fits = convention === 'before_stake' ? before : after;
  const bad = logged.filter(r => !convention || !fits(r));
  return bad.length
    ? failed(convention ? 'ROUND_LOG_EQUATION_BROKEN' : 'ROUND_LOG_CREDIT_CONVENTION_MIXED', cap(bad.map(r => ({ round: r.id, stake: stakeOf(r), ...r.log })), n))
    : proven({ rounds: logged.length, creditBeforeMeaning: convention });
}

/** Tells a reader whether the log's creditBefore is the pre-stake or post-stake balance. */
export function semanticOfCreditBefore(rounds) {
  const charged = rounds.filter(r => r.log && finite(r.walletBefore) && finite(r.stake) && r.stake > 0 && finite(r.log.creditBefore));
  if (!charged.length) return 'unknown';
  const afterStake = charged.filter(r => minor(r.log.creditBefore) === minor(r.walletBefore) - minor(r.stake)).length;
  const beforeStake = charged.filter(r => minor(r.log.creditBefore) === minor(r.walletBefore)).length;
  if (afterStake === charged.length) return 'after_stake';
  if (beforeStake === charged.length) return 'before_stake';
  return 'mixed';
}

function minorPrecision(rounds, n) {
  const logged = rounds.filter(r => r.log && finite(r.log.win) && finite(r.paid));
  if (!logged.length) return rounds.some(r => r.log) ? notRun('ROUND_LOG_INCOMPLETE') : missing('GAME_SENDS_NO_ROUND_LOG');
  const bad = logged.filter(r => !isMinorExact(r.log.win) || minor(r.log.win) !== minor(r.paid) || !isMinorExact(r.paid));
  if (!bad.length) return proven({ rounds: logged.length });
  const logSum = logged.reduce((s, r) => s + r.log.win, 0);
  const paidSum = logged.reduce((s, r) => s + r.paid, 0);
  return failed('ROUND_LOG_NOT_MINOR_UNIT_EXACT', {
    rounds: bad.length,
    of: logged.length,
    loggedTotal: logSum,
    paidTotal: money(paidSum),
    examples: cap(bad.map(r => ({ round: r.id, logged: r.log.win, paid: r.paid })), n)
  });
}

function displayAgreement(rounds, n) {
  const seen = rounds.filter(r => finite(r.displayAfter) && finite(r.walletAfter));
  if (!seen.length) return notRun('NO_READABLE_BALANCE_ON_SCREEN');
  const bad = seen.filter(r => minor(r.displayAfter) !== minor(r.walletAfter));
  return bad.length
    ? failed('SCREEN_BALANCE_DISAGREES_WITH_WALLET', cap(bad.map(r => ({ round: r.id, screen: r.displayAfter, wallet: r.walletAfter })), n))
    : proven({ rounds: seen.length });
}

function uniqueIds(rounds, n) {
  const ids = rounds.map(r => r.log?.id).filter(id => typeof id === 'string' && id);
  if (!ids.length) return rounds.length ? missing('GAME_SENDS_NO_ROUND_IDS') : notRun('NO_ROUNDS');
  const seen = new Set(); const dup = [];
  for (const id of ids) { if (seen.has(id)) dup.push(id); seen.add(id); }
  return dup.length ? failed('DUPLICATE_ROUND_IDS', cap(dup, n)) : proven({ ids: ids.length });
}

function noStuck(attempts, n, stuckMs) {
  if (!attempts.length) return notRun('NO_SPIN_ATTEMPTS');
  const stuck = attempts.filter(a => a.affordable !== false && (a.settled !== true || (finite(a.settleMs) && a.settleMs > stuckMs)));
  return stuck.length
    ? failed('ROUND_DID_NOT_SETTLE', cap(stuck.map(a => ({ attempt: a.index, viewport: a.viewport, waitedMs: a.settleMs ?? null })), n))
    : proven({ attempts: attempts.length, slowestMs: Math.max(...attempts.map(a => a.settleMs ?? 0)) });
}

function noErrors(errors, n) {
  const own = errors.filter(e => e && e.source !== 'environment');
  return own.length ? failed('GAME_JS_ERRORS', cap(own.map(e => String(e.message || e).slice(0, 200)), n)) : proven({ errors: 0, ignoredEnvironment: errors.length - own.length });
}

function insufficient(probe) {
  if (!probe || probe.ran !== true) {
    const why = notRun(probe?.reason || 'INSUFFICIENT_FUNDS_PROBE_NOT_RUN');
    return { charge: why, feedback: why, control: why };
  }
  const charge = probe.charged === false && probe.roundStarted === false
    ? proven({ balance: probe.balance, stake: probe.stake })
    : failed('CHARGED_OR_PLAYED_WITH_INSUFFICIENT_FUNDS', { balance: probe.balance, stake: probe.stake, charged: probe.charged, roundStarted: probe.roundStarted });
  const channels = [];
  if (probe.inGameMessage) channels.push('in_game_text');
  if (probe.lobbySignal) channels.push('lobby_signal');
  if (probe.betLowered) channels.push('bet_lowered');
  const feedback = channels.includes('in_game_text') || channels.includes('bet_lowered')
    ? proven({ channels, text: probe.inGameMessage || null })
    : channels.includes('lobby_signal')
      ? proven({ channels, note: 'Only the lobby is told; the game itself shows nothing unless the lobby reacts.' })
      : failed('NO_FEEDBACK_WHEN_BALANCE_BELOW_STAKE', { balance: probe.balance, stake: probe.stake, screenText: probe.screenText || null });
  const control = probe.controlLooksDisabled === true
    ? proven({ control: probe.control })
    : failed('SPIN_CONTROL_LOOKS_ACTIVE_WITH_INSUFFICIENT_FUNDS', { control: probe.control });
  return { charge, feedback, control };
}

function touchTargets(ui, minPx, n) {
  if (!ui || !Array.isArray(ui.controls)) return notRun('NO_MOBILE_UI_PROBE');
  if (!ui.controls.length) return notRun('NO_VISIBLE_CONTROLS_FOUND');
  const small = ui.controls.filter(c => Math.min(c.width, c.height) < minPx);
  return small.length
    ? failed('TOUCH_TARGETS_BELOW_MINIMUM', { minPx, viewport: ui.viewport, controls: cap(small.map(c => ({ name: c.name, width: Math.round(c.width), height: Math.round(c.height) })), n) })
    : proven({ minPx, controls: ui.controls.length });
}

function readability(ui, minPx, n) {
  if (!ui || !Array.isArray(ui.texts)) return notRun('NO_MOBILE_UI_PROBE');
  if (!ui.texts.length) return notRun('NO_DOM_TEXT_FOUND_CANVAS_TEXT_NOT_MEASURED');
  const tiny = ui.texts.filter(t => t.px < minPx).sort((a, b) => a.px - b.px);
  return tiny.length
    ? failed('TEXT_BELOW_MINIMUM_SIZE', { minPx, viewport: ui.viewport, texts: cap(tiny.map(t => ({ text: t.text, px: Math.round(t.px * 10) / 10 })), n) })
    : proven({ minPx, texts: ui.texts.length, smallestPx: Math.min(...ui.texts.map(t => t.px)) });
}

/**
 * @param {object} run
 * @param {boolean} run.booted         game bound the wallet and accepted a spin
 * @param {Array}   run.rounds         [{ id, viewport, stake, paid, walletBefore, walletAfter, displayAfter?, log?: { id, win, creditBefore, creditAfter } }]
 * @param {Array}   run.attempts       [{ index, viewport, affordable, settled, settleMs }]
 * @param {Array}   run.errors         [{ message, source: 'game'|'environment' }]
 * @param {object}  run.insufficientFunds  probe result (see insufficient())
 * @param {object}  run.mobileUi       { viewport, controls: [{name,width,height}], texts: [{text,px}] }
 */
export function auditWalletRounds({ run, subject, options = {} } = {}) {
  if (!run || typeof run !== 'object') fail('WALLET_AUDIT_RUN_INVALID');
  const o = { ...AUDIT_DEFAULTS, ...options };
  const rounds = Array.isArray(run.rounds) ? run.rounds : [];
  const attempts = Array.isArray(run.attempts) ? run.attempts : [];
  const errors = Array.isArray(run.errors) ? run.errors : [];
  const nofunds = insufficient(run.insufficientFunds);
  const results = {
    floor_boot: run.booted ? proven({ rounds: rounds.length }) : failed('GAME_DID_NOT_BOOT_OR_BIND_WALLET', { reason: run.bootReason || null }),
    floor_balance_equation: balanceEquation(rounds, o.maxFindingsPerClaim),
    floor_log_equation: logEquation(rounds, o.maxFindingsPerClaim),
    floor_minor_unit_precision: minorPrecision(rounds, o.maxFindingsPerClaim),
    floor_display_agreement: displayAgreement(rounds, o.maxFindingsPerClaim),
    floor_unique_round_ids: uniqueIds(rounds, o.maxFindingsPerClaim),
    floor_no_stuck_rounds: noStuck(attempts, o.maxFindingsPerClaim, o.stuckRoundMs),
    floor_no_js_errors: noErrors(errors, o.maxFindingsPerClaim),
    floor_insufficient_funds_no_charge: nofunds.charge,
    floor_insufficient_funds_feedback: nofunds.feedback,
    floor_insufficient_funds_control_state: nofunds.control,
    floor_touch_targets: touchTargets(run.mobileUi, o.minTouchPx, o.maxFindingsPerClaim),
    floor_text_readability: readability(run.mobileUi, o.minTextPx, o.maxFindingsPerClaim)
  };
  if (!run.booted) {
    for (const id of Object.keys(results)) if (id !== 'floor_boot' && id !== 'floor_no_js_errors') results[id] = notRun('GAME_DID_NOT_BOOT');
  }
  const claims = WALLET_AUDIT_CLAIMS.map(c => ({ id: c.id, label: c.label, scenario: 'wallet-floor', ...results[c.id] }));
  const count = s => claims.filter(c => c.status === s).length;
  const summary = { total: claims.length, proven: count('proven'), failed: count('failed'), notImplemented: count('not_implemented'), notRun: count('not_run') };
  const verdict = !run.booted ? 'unplayable' : summary.proven === claims.length ? 'proven' : summary.failed ? 'failed' : 'partial';
  return {
    schema: 'nyaninja/game-claim-ledger/v1',
    kind: 'wallet-floor-audit',
    evidenceScope: 'play-money-wallet-harness-not-rtp-or-rng-certification',
    subject: subject ?? null,
    verdict,
    summary,
    totals: {
      rounds: rounds.length,
      staked: money(rounds.reduce((s, r) => s + (finite(r.stake) ? r.stake : 0), 0)),
      paid: money(rounds.reduce((s, r) => s + (finite(r.paid) ? r.paid : 0), 0)),
      viewports: [...new Set(rounds.map(r => r.viewport).filter(Boolean))]
    },
    claims
  };
}
