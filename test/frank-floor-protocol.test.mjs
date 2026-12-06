import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrankFloorWallet, pairRounds, parseDisplayedMoney } from '../src/adapters/slots/frank-floor-protocol.mjs';

test('ready handshake binds the play-money wallet', () => {
  const w = createFrankFloorWallet({ cashSek: 500 });
  const reply = w.receive({ type: 'frank.ready', gameId: 'grift' });
  assert.deepEqual(reply, { type: 'frank.wallet', cashSek: 500, bonusSek: 0, fsLeft: 0, stakeSek: 2, fsTotal: 0 });
  assert.equal(w.ready, true);
  assert.equal(w.gameId, 'grift');
});

test('a spin books stake and payout in whole öre and answers with the new wallet', () => {
  const w = createFrankFloorWallet({ cashSek: 500 });
  w.receive({ type: 'frank.ready' });
  const reply = w.receive({ type: 'frank.spin', stakeSek: 10, paidSek: 57.75 }, { viewport: 'desktop' });
  assert.equal(reply.cashSek, 547.75);
  const [s] = w.snapshot().spins;
  assert.deepEqual([s.walletBefore, s.stake, s.paid, s.walletAfter, s.rejected], [500, 10, 57.75, 547.75, false]);
});

test('a spin the wallet cannot cover is rejected and leaves the balance untouched', () => {
  const w = createFrankFloorWallet({ cashSek: 3 });
  w.receive({ type: 'frank.spin', stakeSek: 10, paidSek: 0 });
  assert.equal(w.cash, 3);
  assert.equal(w.snapshot().spins[0].rejected, true);
});

test('lowBalance and round logs are recorded, unknown messages ignored', () => {
  const w = createFrankFloorWallet();
  assert.equal(w.receive({ type: 'frank.lowBalance', stakeSek: 10, haveSek: 3 }), null);
  assert.equal(w.receive({ type: 'frank.round', round: { id: 'G-1', win: 1.5, creditBefore: 490, creditAfter: 491.5 } }), null);
  assert.equal(w.receive({ type: 'other' }), null);
  assert.equal(w.receive('grift-space'), null);
  assert.deepEqual(w.counts(), { spins: 0, logs: 1, signals: 1, messages: 2 });
});

test('bookings and round logs pair per viewport regardless of emit order', () => {
  const w = createFrankFloorWallet();
  w.receive({ type: 'frank.round', round: { id: 'A', win: 0, creditBefore: 490, creditAfter: 490 } }, { viewport: 'desktop' });
  w.receive({ type: 'frank.spin', stakeSek: 10, paidSek: 0 }, { viewport: 'desktop' });
  w.receive({ type: 'frank.spin', stakeSek: 10, paidSek: 2 }, { viewport: 'mobile' });
  w.receive({ type: 'frank.round', round: { id: 'B', win: 2, creditBefore: 480, creditAfter: 482 } }, { viewport: 'mobile' });
  const rounds = pairRounds(w.snapshot());
  assert.deepEqual(rounds.map(r => [r.viewport, r.id, r.log.win, r.paid]), [['desktop', 'A', 0, 0], ['mobile', 'B', 2, 2]]);
});

test('games without a round log still produce wallet rounds', () => {
  const rounds = pairRounds({ spins: [{ stake: 1, paid: 0, walletBefore: 5, walletAfter: 4, viewport: 'desktop' }], logs: [] });
  assert.equal(rounds[0].log, undefined);
  assert.equal(rounds[0].id, 'desktop#1');
});

test('displayed money parses Swedish and English formats', () => {
  assert.equal(parseDisplayedMoney('500,00 kr'), 500);
  assert.equal(parseDisplayedMoney('1 234,56 kr'), 1234.56);
  assert.equal(parseDisplayedMoney('kr 1,234.56'), 1234.56);
  assert.equal(parseDisplayedMoney('BALANCE'), null);
  assert.equal(parseDisplayedMoney(null), null);
});
