// Asset readability proof: a real canvas game using the real NyaKit, driven by the real
// readability playtest program over Chrome DevTools (the same CDP calls Browser Run makes).
// It must prove a well-sized, contrasting hero, and must refute a hero that shrinks below
// 28 px on a 390 × 844 phone and a dark hero on a dark floor.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';
import { gameRuntimeKitSource } from '../src/core/game-runtime-kit.mjs';
import { buildPlaytestScenarioCode } from '../src/adapters/game/artifact-playtest.mjs';
import { PLAYTEST_SCENARIOS, evaluateClaimLedger, extractGameClaims } from '../src/core/game-claim-ledger.mjs';

// heroUnits: player height in game units on a fixed 320x180 world scaled to the window width.
const game = (heroUnits, heroColor) => `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c" width="320" height="180" style="width:100vw;display:block"></canvas>
<script src="kit.js"></script><script>
(async () => {
  const c = document.getElementById('c'), ctx = c.getContext('2d');
  // A magenta-keyed hero drawn into an image, like a generated sprite.
  const src = document.createElement('canvas'); src.width = 64; src.height = 96; const s = src.getContext('2d');
  s.fillStyle = '#ff00ff'; s.fillRect(0, 0, 64, 96); s.fillStyle = '${heroColor}'; s.fillRect(18, 8, 28, 80);
  await NyaKit.loadSprite('hero', src.toDataURL(), { height: ${heroUnits} });
  const state = { scene: 'playing', player: { x: 160, y: 140 } };
  NyaKit.contract({ snapshot: () => state, canvas: c });
  const frame = t => { ctx.fillStyle = '#1b1622'; ctx.fillRect(0, 0, 320, 180); NyaKit.draw(ctx, 'hero', 160, 150, { type: 'player', t, shadow: false }); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
})();
</script></body></html>`;
const atlasPixels = new Uint8ClampedArray(16 * 8 * 4);
const put = (x, y, rgba) => atlasPixels.set(rgba, (y * 16 + x) * 4);
for (let y = 1; y < 7; y++) for (let x = 2; x < 6; x++) put(x, y, [238, 196, 132, 255]);
for (let y = 1; y < 7; y++) for (let x = 10; x < 14; x++) put(x, y, [238, 196, 132, 255]);
for (let x = 1; x < 4; x++) put(x, 6, [92, 130, 210, 255]);
for (let x = 12; x < 15; x++) put(x, 6, [92, 130, 210, 255]);
const atlasPng = await encodePng({ width: 16, height: 8, data: atlasPixels });
const atlasSha256 = createHash('sha256').update(atlasPng).digest('hex');
const atlasDescriptor = {
  schema: 'ninja-sprite/v1', width: 16, height: 8, pivot: { x: 0.5, y: 0.875 },
  frames: [
    { name: 'walk_0', x: 0, y: 0, width: 8, height: 8, durationMs: 100 },
    { name: 'walk_1', x: 8, y: 0, width: 8, height: 8, durationMs: 100 }
  ],
  animations: { walk: { frames: ['walk_0', 'walk_1'], fps: 10, loop: true } }
};
const atlasGame = `<!doctype html><html><body style="margin:0;background:#111"><canvas id="atlas" width="64" height="48"></canvas>
<script src="kit.js"></script><script>
(async () => {
  const descriptor = ${JSON.stringify(atlasDescriptor)};
  await NyaKit.loadAtlasAnimation('hero-atlas', 'data:image/png;base64,${Buffer.from(atlasPng).toString('base64')}', descriptor, {
    height: 24, assetEvidence: { assetId: 'atlas-proof', sha256: '${atlasSha256}' }
  });
  const canvas = document.getElementById('atlas'), ctx = canvas.getContext('2d');
  let t = 0, draws = 0;
  const frame = () => {
    ctx.clearRect(0, 0, 64, 48);
    NyaKit.draw(ctx, 'hero-atlas', 32, 38, { type: 'atlas-hero', animationId: 'atlas-proof-walk', state: 'walk', t, shadow: false });
    t += 100; draws++;
    if (draws < 4) requestAnimationFrame(frame);
    else window.__ATLAS_PROOF__ = NyaKit.contract({ snapshot: () => ({ scene: 'playing' }), canvas }).snapshot().render.animationFrames['atlas-hero'].walk;
  };
  requestAnimationFrame(frame);
})().catch(error => { window.__ATLAS_ERROR__ = String(error); });
</script></body></html>`;
let heroUnits = 40, heroColor = '#f1d9a6';
const server = createServer((req, res) => {
  if (req.url.startsWith('/kit.js')) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(gameRuntimeKitSource()); }
  if (req.url.startsWith('/atlas.html')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(atlasGame); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(game(heroUnits, heroColor));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const cases = [
  { units: 40, color: '#f1d9a6', expect: 'proven', why: 'a clear hero' },
  { units: 14, color: '#f1d9a6', expect: 'failed', issue: /^phone:player:TOO_SMALL:/, why: 'a hero that is tiny on a phone' },
  { units: 40, color: '#221b29', expect: 'failed', issue: /:player:LOW_CONTRAST:/, why: 'a dark hero on a dark floor' }
];
try {
  for (const item of cases) {
    heroUnits = item.units; heroColor = item.color;
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const session = await page.context().newCDPSession(page);
    const browserShim = { cdp: async ({ method, params }) => ({ result: await session.send(method, params) }) };
    const runScenario = (id, navigate) => new Function('browser', 'return (' + buildPlaytestScenarioCode(url, id, PLAYTEST_SCENARIOS[id], { navigate }) + ')()')(browserShim);
    const boot = await runScenario('boot', true);
    const read = await runScenario('readability', false);
    const claims = extractGameClaims('Bygg ett spel med snygg grafik som funkar på mobilen').filter(claim => ['game_starts', 'asset_readability'].includes(claim.id));
    const ledger = evaluateClaimLedger({ claims, artifactDigest: 'a'.repeat(64), run: { status: 'completed', contract: boot.contract, pageLoaded: boot.pageLoaded, pageErrors: [], scenarios: { boot, readability: read } } });
    const row = ledger.claims.find(claim => claim.id === 'asset_readability');
    console.log((row.status === item.expect ? 'PASS ' : 'FAIL ') + item.why + ' → ' + row.status + ' ' + JSON.stringify(row.evidence || row.observed));
    assert.equal(row.status, item.expect, item.why);
    if (item.issue) assert.ok(row.observed.issues.some(issue => item.issue.test(issue)), item.why + ': ' + row.observed.issues.join(', '));
    const phone = read.snaps.find(snap => snap.label === 'phone')?.state?.render?.readability;
    assert.equal(phone.viewport.w, 390, 'measured at real phone width, zoom included');
    assert.deepEqual(read.trace, ['measure:on', 'viewport:390x844', 'viewport:reset', 'measure:off']);
    await page.close();
  }
  const atlasPage = await browser.newPage({ viewport: { width: 640, height: 480 } });
  const atlasErrors = [];
  atlasPage.on('pageerror', error => atlasErrors.push(String(error)));
  await atlasPage.goto(url.replace('/index.html', '/atlas.html'));
  await atlasPage.waitForFunction(() => Boolean(window.__ATLAS_PROOF__ || window.__ATLAS_ERROR__), null, { timeout: 10000 });
  const atlasProof = await atlasPage.evaluate(() => ({ proof: window.__ATLAS_PROOF__ ?? null, error: window.__ATLAS_ERROR__ ?? null }));
  assert.equal(atlasProof.error, null, 'procedural atlas loads without runtime errors: ' + atlasProof.error);
  assert.equal(atlasProof.proof?.animated, true, 'atlas playback draws more than one distinct frame');
  assert.deepEqual(atlasProof.proof?.frameIndices, [0, 1]);
  assert.deepEqual(atlasProof.proof?.assets, [
    { frameIndex: 0, assetId: 'atlas-proof', sha256: atlasSha256, sequenceId: 'walk' },
    { frameIndex: 1, assetId: 'atlas-proof', sha256: atlasSha256, sequenceId: 'walk' }
  ], 'rendered atlas frames retain the exact stored asset identity and digest');
  assert.deepEqual(atlasErrors, []);
  console.log('PASS procedural atlas → NyaKit → distinct hash-bound frames ' + JSON.stringify(atlasProof.proof.frameIndices));
  await atlasPage.close();
  console.log('ALL PASS');
} finally { await browser.close(); server.close(); }
