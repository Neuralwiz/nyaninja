/**
 * Slot Intelligence: the "frank.*" lobby/game wallet protocol.
 *
 * A pluggable protocol adapter for the Verification Engine's wallet floor
 * harness. It plays the lobby's side with play money only: the game posts
 * frank.ready → the lobby answers frank.wallet; each paid/free spin comes back
 * as frank.spin { stakeSek, paidSek } (what the wallet books) and, when the
 * game keeps a round log, frank.round { round } (what the audit trail says).
 * frank.lowBalance is the game asking the lobby for a top-up.
 *
 * No real cashier, no ETH, no RNG or math is touched. This module knows the
 * message names; the generic audit in src/verification knows none of them.
 */
const money = value => Math.round(value * 100) / 100;
const finite = value => typeof value === 'number' && Number.isFinite(value);

export const FRANK_FLOOR_PROFILE = Object.freeze({
  id: 'frank-floor',
  label: 'Frank floor (frank.* wallet protocol, shared pngo/sota chrome)',
  spinSelector: '#pngoSpin',
  balanceSelector: '#pngoCredit',
  bootText: /^(?:connect|enter|start|play|spela|tap to (?:start|play))$/i,
  continueText: /^(?:continue|let[’']?s go|collect|ok|keep\b.*|start\b.*as is|got it)$/i,
  feedbackText: /(?:insufficient|not enough|low balance|top ?up|deposit|add funds|för lite|saldo|otillräck|fyll på)/i
});

/** "1 234,56 kr" / "kr 1,234.56" / "500.00" → number (null when unreadable). */
export function parseDisplayedMoney(text) {
  if (typeof text !== 'string') return null;
  const raw = text.replace(/\u00a0|\u202f/g, ' ').replace(/[^0-9,.\s-]/g, '').trim().replace(/\s+/g, '');
  if (!raw || !/\d/.test(raw)) return null;
  let normal = raw;
  const lastComma = raw.lastIndexOf(','); const lastDot = raw.lastIndexOf('.');
  if (lastComma > lastDot) normal = raw.replace(/\./g, '').replace(',', '.');
  else normal = raw.replace(/,/g, '');
  const value = Number(normal);
  return Number.isFinite(value) ? value : null;
}

/**
 * Play-money lobby wallet. Cash only (no welcome free spins, no bonus pot),
 * so every frank.spin must satisfy before − stake + paid = after on the öre.
 */
export function createFrankFloorWallet({ cashSek = 500 } = {}) {
  // Self-contained on purpose: the web agent serializes this function into its in-page test lobby.
  const money = value => Math.round(value * 100) / 100;
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  if (!finite(cashSek) || cashSek < 0) throw new Error('FRANK_FLOOR_WALLET_INVALID');
  let cash = money(cashSek);
  const spins = [];
  const logs = [];
  const signals = [];
  const messages = [];
  let gameId = null;
  let ready = false;

  const walletMessage = () => ({ type: 'frank.wallet', cashSek: cash, bonusSek: 0, fsLeft: 0, stakeSek: 2, fsTotal: 0 });

  /** Handle one message from the game; returns the lobby's reply (or null). */
  function receive(data, meta = {}) {
    if (!data || typeof data !== 'object' || typeof data.type !== 'string' || !data.type.startsWith('frank.')) return null;
    messages.push({ type: data.type, at: meta.at ?? Date.now(), viewport: meta.viewport ?? null });
    if (data.type === 'frank.ready') {
      ready = true;
      gameId = typeof data.gameId === 'string' ? data.gameId : gameId;
      return walletMessage();
    }
    if (data.type === 'frank.spin') {
      const stake = finite(data.stakeSek) ? data.stakeSek : NaN;
      const paid = finite(data.paidSek) ? data.paidSek : NaN;
      const before = cash;
      const rejected = !(stake >= 0) || !(paid >= 0) || before + 1e-9 < stake;
      // The wallet books in whole öre, exactly like the real floor's money().
      if (!rejected) cash = money(money(before - stake) + paid);
      spins.push({ seq: spins.length, stake, paid, walletBefore: before, walletAfter: cash, rejected, viewport: meta.viewport ?? null, at: meta.at ?? Date.now(), inFeature: data.inFeature === true, buy: data.buy === true });
      return walletMessage();
    }
    if (data.type === 'frank.round') {
      const r = data.round && typeof data.round === 'object' ? data.round : {};
      logs.push({ id: typeof r.id === 'string' ? r.id : null, win: r.win, stake: r.stake, creditBefore: r.creditBefore, creditAfter: r.creditAfter, mode: r.mode ?? null, viewport: meta.viewport ?? null });
      return null;
    }
    if (data.type === 'frank.lowBalance') {
      signals.push({ type: 'lowBalance', stakeSek: data.stakeSek ?? null, haveSek: data.haveSek ?? null, soft: data.soft === true, viewport: meta.viewport ?? null });
      return null;
    }
    return null;
  }

  return {
    receive,
    walletMessage,
    annotateLastSpin(fields) { const last = spins[spins.length - 1]; if (last) Object.assign(last, fields); return Boolean(last); },
    setCash(value) { cash = money(value); return walletMessage(); },
    get cash() { return cash; },
    get ready() { return ready; },
    get gameId() { return gameId; },
    counts() { return { spins: spins.length, logs: logs.length, signals: signals.length, messages: messages.length }; },
    snapshot() { return { cash, spins: spins.map(s => ({ ...s })), logs: logs.map(l => ({ ...l })), signals: signals.map(s => ({ ...s })), messages: messages.slice() }; }
  };
}

/**
 * Pair wallet bookings with round-log entries. Both streams are emitted once
 * per settled spin (order differs per game), so they are paired by sequence
 * within the same viewport session.
 */
export function pairRounds({ spins = [], logs = [] } = {}) {
  const byViewport = new Map();
  for (const s of spins) { const k = s.viewport ?? ''; if (!byViewport.has(k)) byViewport.set(k, { spins: [], logs: [] }); byViewport.get(k).spins.push(s); }
  for (const l of logs) { const k = l.viewport ?? ''; if (!byViewport.has(k)) byViewport.set(k, { spins: [], logs: [] }); byViewport.get(k).logs.push(l); }
  const rounds = [];
  for (const [viewport, group] of byViewport) {
    group.spins.forEach((s, i) => {
      const log = group.logs[i];
      rounds.push({
        id: log?.id ?? `${viewport || 'session'}#${i + 1}`,
        viewport: viewport || null,
        stake: s.stake,
        paid: s.paid,
        walletBefore: s.walletBefore,
        walletAfter: s.walletAfter,
        rejected: s.rejected,
        displayAfter: s.displayAfter,
        ...(log ? { log: { id: log.id, win: log.win, creditBefore: log.creditBefore, creditAfter: log.creditAfter, mode: log.mode } } : {})
      });
    });
  }
  return rounds;
}
