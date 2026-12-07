// Slot rounds proof: a real slot page built on the real NyaSlot engine (and NyaKit + NyaMoments), driven by
// the real "slotplay" playtest program over Chrome DevTools — real clicks on the spin button at desktop and
// phone size — and judged by replaying every recorded round in Node against the project's spec.
// It must prove an honest game and refute: a game that shows and credits more than the engine paid, a game
// that computes its own wins, a spin button that does nothing, and a game that never binds NyaSlot.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { gameRuntimeKitSource } from '../src/core/game-runtime-kit.mjs';
import { gameMomentsSource } from '../src/core/game-moments.mjs';
import { gameSlotEngineSource } from '../src/core/game-slot-engine.mjs';
import { tuneSlotSpec } from '../src/core/game-slot-math.mjs';
import { buildPlaytestScenarioCode } from '../src/adapters/game/artifact-playtest.mjs';
import { PLAYTEST_SCENARIOS, evaluateClaimLedger, extractGameClaims } from '../src/core/game-claim-ledger.mjs';

const { spec } = tuneSlotSpec(JSON.parse(readFileSync(new URL('../fixtures/nyaslot/lantern-tide.json', import.meta.url))), { rounds: 40000, featureRounds: 6000, seed: 'proof' });

const page = variant => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;background:#0d1020;color:#fff;font:600 16px system-ui;display:flex;flex-direction:column;align-items:center;gap:10px;min-height:100vh}
#grid{display:grid;grid-template-columns:repeat(6,min(13vw,64px));gap:4px;margin-top:16px}.c{aspect-ratio:1;border-radius:8px;background:#1d2340;display:grid;place-items:center;font-size:11px}
.c.win{background:#f5b400;color:#000}#hud{display:flex;gap:16px;align-items:center}button{font:800 18px system-ui;padding:14px 28px;border-radius:999px;border:0;background:#2bd67b}</style></head>
<body><div id="grid"></div><div id="hud"><span>Saldo <b id="bal"></b></span><span>Vinst <b id="win">0,00 kr</b></span></div><button id="spin">SPIN</button>
<script src="kit.js"></script><script src="moments.js"></script><script src="slot.js"></script><script>
const spec = ${JSON.stringify(spec)};
const engine = NyaSlot.create(spec), variant = ${JSON.stringify(variant)};
let balance = 100000, spinning = false; const bet = spec.money.defaultBet;
const $ = id => document.getElementById(id), fmt = m => engine.format(m, 'sv-SE');
$('bal').textContent = fmt(balance);
NyaMoments.configure({ locale: 'sv-SE', currency: 'kr', turbo: true });
NyaKit.contract({ snapshot: () => ({ scene: 'playing', balanceMinor: balance, betMinor: bet, spinning }) });
if (variant !== 'unbound') __NYANINJA_SLOT__.bind({ spin: $('spin'), win: $('win'), balance: $('bal'), idle: () => !spinning });
const wait = ms => new Promise(r => setTimeout(r, ms));
function draw(step) { $('grid').innerHTML = ''; const win = new Set(step.wins.flatMap(w => w.cells.map(c => c.join(',')))); for (let row = 0; row < spec.grid.rows; row++) for (let reel = 0; reel < spec.grid.reels; reel++) { const d = document.createElement('div'); d.className = 'c' + (win.has(reel + ',' + row) ? ' win' : ''); d.textContent = step.grid[reel][row]; $('grid').appendChild(d); } }
$('spin').addEventListener('click', async () => {
  if (spinning || variant === 'dead') return;
  spinning = true;
  const round = engine.spin({ betMinor: bet });
  const before = balance; balance -= round.wagerMinor; $('bal').textContent = fmt(balance);
  for (const step of round.base.steps) { draw(step); await wait(90); }
  for (const fs of round.free || []) for (const step of fs.steps) { draw(step); await wait(25); }
  let win = round.totalWinMinor;
  if (variant === 'ownmath') { win = round.base.steps[0].grid.flat().filter(s => s === 'koi').length * bet; round.totalWinMinor = win; }
  if (variant === 'inflate') win = Math.round(win * 1.1) + 1;
  if (win >= bet * 10) await NyaMoments.bigWin({ amount: win / 100, bet: bet / 100 });
  $('win').textContent = fmt(win); balance += win; $('bal').textContent = fmt(balance);
  __NYANINJA_SLOT__.record(round, { win: $('win').textContent, balanceBeforeMinor: before, balanceAfterMinor: balance, balance: $('bal').textContent });
  spinning = false;
});
</script></body></html>`;

let variant = 'honest';
const server = createServer((req, res) => {
  const js = { '/kit.js': gameRuntimeKitSource, '/moments.js': gameMomentsSource, '/slot.js': gameSlotEngineSource }[req.url.split('?')[0]];
  if (js) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(js()); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(page(variant));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const cases = [
  { variant: 'honest', expect: 'proven', why: 'an honest NyaSlot game' },
  { variant: 'inflate', expect: 'failed', codes: ['SLOT_SHOWN_WIN_MISMATCH', 'SLOT_BALANCE_MISMATCH'], why: 'a game that shows and credits more than the engine paid' },
  { variant: 'ownmath', expect: 'failed', codes: ['SLOT_WIN_NOT_ENGINE_RESULT'], why: 'a game that computes its own wins' },
  { variant: 'dead', expect: 'failed', reason: 'SLOT_SPIN_DID_NOTHING', why: 'a spin button that does nothing' },
  { variant: 'unbound', expect: 'not_implemented', reason: 'SLOT_RUNTIME_NOT_BOUND', why: 'a slot that never binds NyaSlot' }
];
try {
  for (const item of cases) {
    variant = item.variant;
    const tab = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const session = await tab.context().newCDPSession(tab);
    const shim = { cdp: async ({ method, params }) => ({ result: await session.send(method, params) }) };
    const runScenario = (id, navigate) => new Function('browser', 'return (' + buildPlaytestScenarioCode(url, id, PLAYTEST_SCENARIOS[id], { navigate }) + ')()')(shim);
    const boot = await runScenario('boot', true);
    const slotplay = await runScenario('slotplay', false);
    const claims = extractGameClaims('Bygg ett slotspel med free spins').filter(c => ['game_starts', 'slot_rounds'].includes(c.id));
    const ledger = evaluateClaimLedger({ claims, artifactDigest: 'b'.repeat(64), run: { status: 'completed', contract: boot.contract, pageLoaded: boot.pageLoaded, pageErrors: [], slotSpec: spec, scenarios: { boot, slotplay } } });
    const row = ledger.claims.find(c => c.id === 'slot_rounds');
    const codes = [...new Set((row.observed?.mismatches ?? []).map(m => m.code))];
    console.log((row.status === item.expect ? 'PASS ' : 'FAIL ') + item.why + ' → ' + row.status + ' ' + (row.reason || '') + ' ' + (codes.join(', ') || JSON.stringify(row.evidence ?? '')));
    assert.equal(row.status, item.expect, JSON.stringify(row));
    for (const code of item.codes ?? []) assert.ok(codes.includes(code), item.why + ': ' + codes.join(', '));
    if (item.reason) assert.equal(row.reason, item.reason);
    if (item.variant === 'honest') {
      assert.equal(ledger.claims.find(c => c.id === 'game_starts').status, 'proven', 'a slot boots without a player figure: ' + JSON.stringify(ledger.claims.find(c => c.id === 'game_starts')) + JSON.stringify(boot.snaps));
      assert.ok(row.evidence.rounds >= 9 && row.evidence.phone >= 3 && row.evidence.balanceChecked === row.evidence.rounds, JSON.stringify(row.evidence));
    }
    await tab.close();
  }
  console.log('ALL PASS');
} finally { await browser.close(); server.close(); }
