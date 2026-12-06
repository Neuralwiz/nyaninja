// Big-moments proof: a real slot-like page using the real NyaKit and NyaMoments, driven by the real
// "moments" playtest program over Chrome DevTools (the same CDP calls Browser Run makes), including a
// real tap during the big win. It must prove the default moments, and must refute a big-win title that
// shrinks below the phone minimum, a page that swallows the skip tap, and a page without NyaMoments.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { gameRuntimeKitSource } from '../src/core/game-runtime-kit.mjs';
import { gameMomentsSource } from '../src/core/game-moments.mjs';
import { buildPlaytestScenarioCode } from '../src/adapters/game/artifact-playtest.mjs';
import { PLAYTEST_SCENARIOS, evaluateClaimLedger, extractGameClaims } from '../src/core/game-claim-ledger.mjs';

const page = ({ moments, config, swallowTaps }) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#120c1c">
<canvas id="c" width="320" height="480" style="width:100vw;height:100vh;display:block"></canvas>
${swallowTaps ? "<script>addEventListener('pointerdown', e => e.stopImmediatePropagation(), true);</script>" : ''}
<script src="kit.js"></script>${moments ? '<script src="moments.js"></script>' : ''}<script>
  const c = document.getElementById('c'), ctx = c.getContext('2d');
  const state = { scene: 'playing', player: { x: 160, y: 240 }, game: { spins: 0 } };
  NyaKit.contract({ snapshot: () => state, canvas: c });
  ${moments ? 'NyaMoments.configure(' + JSON.stringify(config || {}) + ');' : ''}
  const frame = () => { ctx.fillStyle = '#1b1430'; ctx.fillRect(0, 0, 320, 480); for (let i = 0; i < 25; i++) { ctx.fillStyle = '#3a2a5a'; ctx.fillRect(20 + (i % 5) * 58, 90 + Math.floor(i / 5) * 58, 50, 50); } requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
</script></body></html>`;

let current = null;
const server = createServer((req, res) => {
  if (req.url.startsWith('/kit.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(gameRuntimeKitSource()); }
  if (req.url.startsWith('/moments.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(gameMomentsSource()); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(page(current));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const cases = [
  { moments: true, expect: 'proven', why: 'the default NyaMoments big win, bonus intro, multiplier and cluster' },
  { moments: true, config: { tiers: [{ id: 'big', label: 'ENORMOUSLY HUGE VICTORY', x: 10 }, { id: 'mega', label: 'COLOSSAL MEGA VICTORY', x: 25 }] }, expect: 'failed', issue: 'MOMENT_TEXT_SMALL', why: 'a tier label so long that the phone title shrinks below 34 px' },
  { moments: true, swallowTaps: true, expect: 'failed', issue: 'MOMENT_SKIP_IGNORED', why: 'a page that swallows taps before NyaMoments sees them' },
  { moments: false, expect: 'not_implemented', reason: 'MOMENTS_RUNTIME_MISSING', why: 'a slot without NyaMoments' }
];
try {
  for (const item of cases) {
    current = item;
    const tab = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const session = await tab.context().newCDPSession(tab);
    const browserShim = { cdp: async ({ method, params }) => ({ result: await session.send(method, params) }) };
    const runScenario = (id, navigate) => new Function('browser', 'return (' + buildPlaytestScenarioCode(url, id, PLAYTEST_SCENARIOS[id], { navigate }) + ')()')(browserShim);
    const boot = await runScenario('boot', true);
    const moments = await runScenario('moments', false);
    const claims = extractGameClaims('Gör ett slotspel med free spins och en riktig big win').filter(claim => ['game_starts', 'big_moments'].includes(claim.id));
    assert.ok(claims.some(claim => claim.id === 'big_moments'), 'a slot request asks for studio-level big moments');
    const ledger = evaluateClaimLedger({ claims, artifactDigest: 'a'.repeat(64), run: { status: 'completed', contract: boot.contract, pageLoaded: boot.pageLoaded, pageErrors: [], scenarios: { boot, moments } } });
    const row = ledger.claims.find(claim => claim.id === 'big_moments');
    const codes = (row.observed?.issues ?? []).map(issue => issue.code + ':' + issue.moment);
    console.log((row.status === item.expect ? 'PASS ' : 'FAIL ') + item.why + ' → ' + row.status + ' ' + (codes.join(', ') || row.reason || JSON.stringify(row.evidence)));
    assert.equal(row.status, item.expect, item.why + ' ' + JSON.stringify(row));
    if (item.issue) assert.ok(codes.some(code => code.startsWith(item.issue + ':')), item.why + ': ' + codes.join(', '));
    if (item.reason) assert.equal(row.reason, item.reason);
    if (item.moments) {
      assert.deepEqual(moments.trace.filter(step => !step.startsWith('viewport')), ['rehearse:desktop:4', 'tap:skip', 'rehearse:skip:1', 'rehearse:phone:2']);
      const phoneBig = moments.moments.phone.find(r => r.name === 'bigWin');
      assert.equal(phoneBig.viewport.width, 390, 'rehearsed at real phone width');
      assert.equal(phoneBig.finalText, phoneBig.expectedText, 'the big win ends on the exact amount');
      assert.ok(moments.shots.includes('moment-phone') && moments.shots.includes('moment-desktop'), 'frames captured mid big win');
      if (!item.swallowTaps) assert.ok(moments.moments.skip[0].skipped && moments.moments.skip[0].skipLatencyMs <= 250, 'a real tap skips to the final amount quickly');
    }
    await tab.close();
  }
  console.log('ALL PASS');
} finally { await browser.close(); server.close(); }
