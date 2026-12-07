import test from 'node:test';
import assert from 'node:assert/strict';
import { createSlotPlaytestTool, runSlotPlaytest, controlLooksDisabled, displayRounds, buildSlotOpenProgram } from '../src/adapters/slots/slot-browser-tool.mjs';
import { slotPage } from '../src/adapters/slots/slot-page.mjs';

const kindOf = code => (/kind: '(slot_\w+)'/.exec(code) || [])[1];
const done = nyaninja => ({ status: 'completed', result: { type: 'nyaninja_browser_result', nyaninja } });
const spin = { x: 700, y: 600, width: 92, height: 92, name: 'Spin' };
const ui = { controls: [{ name: 'Spin', width: 92, height: 92 }, { name: 'Info', width: 34, height: 34 }], texts: [{ text: 'HOLD FOR TURBO', px: 6.5 }, { text: 'CREDIT', px: 12 }] };

/** A scripted Browser Run: a protocol slot whose log is unrounded and whose spin button stays lit when broke. */
function protocolBrowser() {
  const calls = [];
  const spins = [
    { stake: 10, paid: 0, walletBefore: 500, walletAfter: 490, viewport: 'desktop', displayAfter: 490 },
    { stake: 10, paid: 2.22, walletBefore: 490, walletAfter: 482.22, viewport: 'desktop', displayAfter: 482.22 },
    { stake: 10, paid: 0, walletBefore: 500, walletAfter: 490, viewport: 'mobile', displayAfter: 490 }
  ];
  const logs = [
    { id: 'G-1', win: 0, creditBefore: 490, creditAfter: 490, viewport: 'desktop' },
    { id: 'G-2', win: 2.2212, creditBefore: 480, creditAfter: 482.2212, viewport: 'desktop' },
    { id: 'G-3', win: 0, creditBefore: 490, creditAfter: 490, viewport: 'mobile' }
  ];
  const lit = { disabled: false, ariaDisabled: false, opacity: 1, filter: 'none', pointerEvents: 'auto', cursor: 'pointer', className: 'spin' };
  const runBrowser = async code => {
    const kind = kindOf(code); calls.push(kind);
    if (kind === 'slot_open') return done({ kind, mode: 'protocol', ready: true, detect: { spin, readouts: {}, canvases: 1, playMoneyMarker: null }, pressed: 'CONNECT', idleControl: lit, idleText: ['PLACE YOUR BETS!'] });
    if (kind === 'slot_rounds') {
      const vp = /setViewport', \{ name: "(\w+)"/.exec(code)[1];
      const n = vp === 'desktop' ? 2 : 1;
      return done({ kind, attempts: Array.from({ length: n }, (_, i) => ({ index: i, viewport: vp, affordable: true, settled: true, settleMs: 800, clicks: 1 })), display: [] });
    }
    if (kind === 'slot_broke') return done({ kind, probe: { ran: true, balance: 3, stake: 10, charged: false, roundStarted: false, lobbySignal: { type: 'lowBalance' }, inGameMessage: null, control: lit } });
    if (kind === 'slot_mobile') return done({ kind, ui, idleControl: lit, idleText: [] });
    if (kind === 'slot_collect') return done({ kind, state: { gameId: 'grift', spins, logs, signals: [{ type: 'lowBalance' }], errors: [{ message: 'Failed to load resource: fonts.gstatic.com' }] } });
    return { status: 'failed', error: 'unexpected program' };
  };
  return { runBrowser, calls };
}

const claim = (out, id) => out.ledger.claims.find(c => c.id === id);

test('protocol slot: ZAC sequence plays both viewports and the ledger carries the real findings', async () => {
  const { runBrowser, calls } = protocolBrowser();
  const out = await runSlotPlaytest({ runBrowser, url: 'https://games.example/grift/', desktopRounds: 2, mobileRounds: 1 });
  assert.equal(out.mode, 'protocol');
  assert.equal(out.spinsAllowed, true);
  assert.deepEqual(calls.filter(k => k !== 'slot_collect'), ['slot_open', 'slot_rounds', 'slot_broke', 'slot_mobile', 'slot_rounds', 'slot_broke']);
  assert.equal(claim(out, 'floor_balance_equation').status, 'proven');
  assert.equal(claim(out, 'floor_minor_unit_precision').status, 'failed');
  assert.equal(claim(out, 'floor_insufficient_funds_control_state').status, 'failed');
  assert.deepEqual(claim(out, 'floor_insufficient_funds_feedback').evidence.channels, ['lobby_signal']);
  assert.deepEqual(claim(out, 'floor_touch_targets').findings.controls.map(c => c.name), ['Info']);
  assert.equal(claim(out, 'floor_no_js_errors').status, 'proven', 'blocked font loads are environment noise');
  assert.deepEqual(out.ledger.notes, ['Round log creditBefore means: after_stake']);
});

test('display-only slot is never spun unless the owner asked AND the page shows play money', async () => {
  for (const [allow, marker, reason] of [[false, 'demo', 'DISPLAY_MODE_SPINS_NEED_OWNER_REQUEST'], [true, null, 'NO_PLAY_MONEY_MARKER_ON_PAGE']]) {
    const calls = [];
    const runBrowser = async code => {
      const kind = kindOf(code); calls.push(kind);
      if (kind === 'slot_open') return done({ kind, mode: 'display', ready: false, detect: { spin, readouts: {}, canvases: 1, playMoneyMarker: marker } });
      if (kind === 'slot_mobile') return done({ kind, ui });
      if (kind === 'slot_collect') return done({ kind, state: { lobby: false, errors: [] } });
      throw new Error('a spin program ran: ' + kind);
    };
    const out = await runSlotPlaytest({ runBrowser, url: 'https://casino.example/slot', allowDisplaySpins: allow });
    assert.equal(out.spinsAllowed, false);
    assert.equal(out.blockReason, reason);
    assert.ok(!calls.includes('slot_rounds') && !calls.includes('slot_broke'));
    assert.equal(claim(out, 'floor_balance_equation').status, 'not_run');
    assert.equal(claim(out, 'floor_balance_equation').reason, reason);
    assert.equal(claim(out, 'floor_touch_targets').status, 'failed', 'UI checks still run on a phone');
  }
});

test('display-mode rounds only count when bet and win are both readable', () => {
  const [a, b] = displayRounds([
    { before: { balance: { value: 100 }, bet: { value: 1 } }, after: { balance: { value: 101.5 }, win: { value: 2.5 } } },
    { before: { balance: { value: 101.5 } }, after: { balance: { value: 100.5 } } }
  ]);
  assert.deepEqual([a.walletBefore, a.stake, a.paid, a.walletAfter], [100, 1, 2.5, 101.5]);
  assert.ok(Number.isNaN(b.paid) && Number.isNaN(b.stake));
});

test('tool refuses non-public URLs before touching the browser', async () => {
  let touched = false;
  const tool = createSlotPlaytestTool({ runBrowser: async () => { touched = true; return done({}); } });
  for (const url of ['http://127.0.0.1:8080/game', 'file:///etc/passwd', 'javascript:alert(1)']) {
    const out = await tool.execute({ url });
    assert.equal(out.status, 'failed');
  }
  assert.equal(touched, false);
});

test('a model-chosen URL is data inside the fixed program, never code', () => {
  const evil = 'https://x.example/?q=");browser.cdp({method:"Network.getAllCookies"});("';
  const code = buildSlotOpenProgram({ url: evil, cashSek: 500 });
  assert.ok(code.includes(JSON.stringify(evil)));
  assert.ok(!code.includes('getAllCookies"});("\n'));
  assert.doesNotThrow(() => new Function('browser', `return (${code})`));
});

test('interactive slot playtest is classified as a state-changing browser action', () => {
  const tool = createSlotPlaytestTool({ runBrowser: async () => done({}) });
  assert.equal(tool.risk, 'write');
  assert.ok(tool.capabilities.includes('browser.interact'));
});

test('receipt keeps the ledger and screenshot metadata, never image bytes', () => {
  const tool = createSlotPlaytestTool({ runBrowser: async () => done({}) });
  const receipt = tool.toReceiptOutput({ output: { status: 'ok', mode: 'protocol', ledger: { verdict: 'failed' }, screenshots: [{ label: 'final', mediaType: 'image/jpeg', data: 'QUJD' }] } });
  assert.deepEqual(receipt.screenshots, [{ label: 'final', mediaType: 'image/jpeg', bytes: 3, delivered: true }]);
  assert.ok(!JSON.stringify(receipt).includes('QUJD'));
});

test('a spin control dimmed, disabled or switched off counts as looking disabled', () => {
  const idle = { className: 'spin', opacity: 1, filter: 'none', pointerEvents: 'auto', cursor: 'pointer' };
  assert.equal(controlLooksDisabled({ ...idle }, idle), false);
  assert.equal(controlLooksDisabled({ ...idle, disabled: true }, idle), true);
  assert.equal(controlLooksDisabled({ ...idle, opacity: 0.4 }, idle), true);
  assert.equal(controlLooksDisabled({ ...idle, className: 'spin is-disabled' }, idle), true);
  assert.equal(controlLooksDisabled({ ...idle, filter: 'grayscale(1)' }, idle), true);
});

test('the in-page probe is self-contained (it is serialized into the page)', () => {
  const src = slotPage.toString();
  assert.doesNotThrow(() => new Function('return (' + src + ')'));
  for (const name of ['createFrankFloorWallet', 'auditWalletRounds', 'import ']) assert.ok(!src.includes(name));
});
