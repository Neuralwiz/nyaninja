import test from 'node:test';
import assert from 'node:assert/strict';
import { auditWalletRounds, semanticOfCreditBefore } from '../src/verification/wallet-round-audit.mjs';
import { mergeInsufficient } from '../src/verification/wallet-floor-harness.mjs';

const status = (ledger, id) => ledger.claims.find(c => c.id === id);

function round(i, { stake = 10, paid = 0, logged = paid, before = 500 - i * 10, viewport = 'desktop' } = {}) {
  const after = Math.round((before - stake + paid) * 100) / 100;
  return { id: `R-${i}`, viewport, stake, paid, walletBefore: before, walletAfter: after, displayAfter: after,
    log: { id: `R-${i}`, win: logged, creditBefore: before - stake, creditAfter: before - stake + logged } };
}
const okUi = { viewport: '390x844', controls: [{ name: 'Spin', width: 80, height: 80 }], texts: [{ text: 'BALANCE', px: 12 }] };
const okFunds = { ran: true, balance: 3, stake: 10, charged: false, roundStarted: false, inGameMessage: 'För lite saldo', lobbySignal: { type: 'lowBalance' }, controlLooksDisabled: true };
const healthy = () => ({
  booted: true,
  rounds: [round(0), round(1, { paid: 13.37 }), round(2)],
  attempts: [0, 1, 2].map(i => ({ index: i, viewport: 'desktop', affordable: true, settled: true, settleMs: 900 })),
  errors: [{ message: 'fonts.googleapis.com net::ERR_FAILED', source: 'environment' }],
  insufficientFunds: okFunds,
  mobileUi: okUi
});

test('a sound play-money run proves every claim and keeps the ledger schema', () => {
  const ledger = auditWalletRounds({ run: healthy(), subject: { name: 'fixture' } });
  assert.equal(ledger.schema, 'nyaninja/game-claim-ledger/v1');
  assert.equal(ledger.verdict, 'proven');
  assert.equal(ledger.summary.proven, ledger.summary.total);
  assert.equal(ledger.totals.paid, 13.37);
  assert.equal(status(ledger, 'floor_no_js_errors').evidence.ignoredEnvironment, 1);
});

test('an unrounded logged win fails öre precision and reports both totals', () => {
  const run = healthy();
  run.rounds[1] = round(1, { paid: 57.75, logged: 57.7512 });
  const claim = status(auditWalletRounds({ run }), 'floor_minor_unit_precision');
  assert.equal(claim.status, 'failed');
  assert.equal(claim.findings.paidTotal, 57.75);
  assert.ok(Math.abs(claim.findings.loggedTotal - 57.7512) < 1e-9);
});

test('float noise inside a whole-öre amount is not a precision failure', () => {
  const run = healthy();
  run.rounds[1] = round(1, { paid: 0.3, logged: 0.1 + 0.2 });
  assert.equal(status(auditWalletRounds({ run }), 'floor_minor_unit_precision').status, 'proven');
});

test('a wallet that books the wrong balance fails the balance equation', () => {
  const run = healthy();
  run.rounds[2].walletAfter += 0.01;
  run.rounds[2].displayAfter = run.rounds[2].walletAfter;
  assert.equal(status(auditWalletRounds({ run }), 'floor_balance_equation').status, 'failed');
});

test('creditBefore semantics are detected, not assumed', () => {
  assert.equal(semanticOfCreditBefore(healthy().rounds), 'after_stake');
  const pre = healthy().rounds.map(r => ({ ...r, log: { ...r.log, creditBefore: r.walletBefore } }));
  assert.equal(semanticOfCreditBefore(pre), 'before_stake');
});

test('a consistent before-stake creditBefore convention is valid and reported', () => {
  const run = healthy();
  run.rounds = run.rounds.map(r => ({ ...r, log: { ...r.log, creditBefore: r.walletBefore, stake: r.stake } }));
  const claim = status(auditWalletRounds({ run }), 'floor_log_equation');
  assert.equal(claim.status, 'proven');
  assert.equal(claim.evidence.creditBeforeMeaning, 'before_stake');
});

test('a log mixing both creditBefore conventions fails', () => {
  const run = healthy();
  run.rounds[0] = { ...run.rounds[0], log: { ...run.rounds[0].log, creditBefore: run.rounds[0].walletBefore } };
  assert.equal(status(auditWalletRounds({ run }), 'floor_log_equation').reason, 'ROUND_LOG_CREDIT_CONVENTION_MIXED');
});

test('screen balance that lags the wallet fails display agreement', () => {
  const run = healthy();
  run.rounds[0].displayAfter = 500;
  assert.equal(status(auditWalletRounds({ run }), 'floor_display_agreement').status, 'failed');
});

test('duplicate round ids, stuck rounds and game JS errors each fail their own claim', () => {
  const run = healthy();
  run.rounds[2].log.id = 'R-1';
  run.attempts.push({ index: 3, viewport: 'mobile', affordable: true, settled: false, settleMs: 30000 });
  run.errors.push({ message: 'TypeError: x is undefined', source: 'game' });
  const ledger = auditWalletRounds({ run });
  assert.deepEqual(status(ledger, 'floor_unique_round_ids').findings, ['R-1']);
  assert.equal(status(ledger, 'floor_no_stuck_rounds').status, 'failed');
  assert.equal(status(ledger, 'floor_no_js_errors').status, 'failed');
  assert.equal(ledger.verdict, 'failed');
});

test('broke player: a lobby-only signal counts as feedback but an active-looking button fails', () => {
  const run = healthy();
  run.insufficientFunds = { ...okFunds, inGameMessage: null, controlLooksDisabled: false, control: { disabled: false, opacity: 1 } };
  const ledger = auditWalletRounds({ run });
  assert.equal(status(ledger, 'floor_insufficient_funds_no_charge').status, 'proven');
  assert.deepEqual(status(ledger, 'floor_insufficient_funds_feedback').evidence.channels, ['lobby_signal']);
  assert.equal(status(ledger, 'floor_insufficient_funds_control_state').status, 'failed');
});

test('broke player with no signal at all fails feedback; charging anyway fails no-charge', () => {
  const run = healthy();
  run.insufficientFunds = { ...okFunds, inGameMessage: null, lobbySignal: null, charged: true };
  const ledger = auditWalletRounds({ run });
  assert.equal(status(ledger, 'floor_insufficient_funds_feedback').status, 'failed');
  assert.equal(status(ledger, 'floor_insufficient_funds_no_charge').status, 'failed');
});

test('mobile controls under 44 px and text under 10 px fail with the offending items', () => {
  const run = healthy();
  run.mobileUi = { viewport: '390x844', controls: [{ name: 'Info', width: 34, height: 34 }, { name: 'Spin', width: 92, height: 92 }], texts: [{ text: 'HOLD FOR TURBO', px: 6.5 }, { text: 'BALANCE', px: 12 }] };
  const ledger = auditWalletRounds({ run });
  assert.deepEqual(status(ledger, 'floor_touch_targets').findings.controls.map(c => c.name), ['Info']);
  assert.deepEqual(status(ledger, 'floor_text_readability').findings.texts, [{ text: 'HOLD FOR TURBO', px: 6.5 }]);
});

test('a game without a round log is not_implemented, not silently proven', () => {
  const run = healthy();
  run.rounds = run.rounds.map(({ log, ...rest }) => rest);
  const ledger = auditWalletRounds({ run });
  assert.equal(status(ledger, 'floor_log_equation').status, 'not_implemented');
  assert.equal(status(ledger, 'floor_minor_unit_precision').status, 'not_implemented');
  assert.equal(status(ledger, 'floor_balance_equation').status, 'proven');
});

test('a game that never boots marks everything else not_run', () => {
  const ledger = auditWalletRounds({ run: { booted: false, bootReason: 'NO_READY_HANDSHAKE' } });
  assert.equal(ledger.verdict, 'unplayable');
  assert.equal(status(ledger, 'floor_touch_targets').status, 'not_run');
});

test('missing probes are not_run, never proven', () => {
  const run = healthy();
  delete run.insufficientFunds; delete run.mobileUi;
  const ledger = auditWalletRounds({ run });
  for (const id of ['floor_insufficient_funds_no_charge', 'floor_touch_targets', 'floor_text_readability']) assert.equal(status(ledger, id).status, 'not_run');
});

test('a failure on either viewport decides the merged broke-player probe', () => {
  const merged = mergeInsufficient({ ...okFunds }, { ...okFunds, controlLooksDisabled: false, control: { opacity: 1 } });
  assert.equal(merged.controlLooksDisabled, false);
  assert.deepEqual(merged.control, { opacity: 1 });
});
