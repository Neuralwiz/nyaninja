// Studio build board + saved games smoke: serves the real Studio with a scripted /api/chat that streams a
// slot build the way the Worker does (style, pictures landing one by one, slot maths, code, build,
// playtest + ledger, saved), and a /games endpoint with saved games and thumbnails. Checks that the
// stage turns into the live build board only for game work, shows exactly what was streamed, and that
// saved games appear as cards on the home stage and in "Mina spel" — at desktop and phone size.
import { createServer } from 'node:https';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { summarizeProjectOutcome } from '../src/runner/project-outcome.mjs';
import { injectArtifactOrigin, startStudioArtifactOrigin } from './studio-artifact-smoke.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-build-board');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox', '--ignore-certificate-errors'] } : { args: ['--ignore-certificate-errors'] });

// Real pictures without binary fixtures: render a few symbols and a thumbnail with Chrome itself.
const painter = await browser.newPage({ viewport: { width: 256, height: 256 } });
const paint = async (html, type = 'png', clip = { x: 0, y: 0, width: 256, height: 256 }) => { await painter.setContent('<body style="margin:0">' + html + '</body>'); return painter.screenshot({ type, clip, omitBackground: type === 'png' }); };
const symbol = (a, b, glyph) => paint(`<div style="width:256px;height:256px;display:grid;place-items:center"><div style="width:200px;height:200px;border-radius:44px;background:radial-gradient(circle at 35% 30%,${a},${b});display:grid;place-items:center;font:900 110px system-ui;color:#fff;text-shadow:0 6px 14px #0008">${glyph}</div></div>`);
const pictures = { koi: await symbol('#ffd36b', '#d2541f', '🐟'), lantern: await symbol('#ff8a8a', '#8a1238', '🏮'), pearl: await symbol('#e8f6ff', '#5d7fb8', '●'), orb: await symbol('#e9a6ff', '#4b1b8c', '✦') };
await painter.setViewportSize({ width: 640, height: 400 });
const thumb = await paint('<div style="width:640px;height:400px;background:linear-gradient(160deg,#1b2a4a,#3d1b4f);display:grid;place-items:center;font:800 54px system-ui;color:#ffd36b">LANTERN TIDE</div>', 'jpeg', { x: 0, y: 0, width: 640, height: 400 });
await painter.close();
const frameB64 = thumb.toString('base64');

let scenario = 'slot';
let release = null;
function slotRun(res, projectId) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  let seq = 0;
  const write = (event, data) => res.write('event: ' + event + '\ndata: ' + JSON.stringify({ ...data, seq: ++seq }) + '\n\n');
  write('session', { missionId: 'm-slot' });
  write('status', { phase: 'agent_start', label: 'NyaNinja startar agentkörningen' });
  write('status', { phase: 'art_bible_created', tone: 'success', label: 'Stilen låst för spelet · lantern-tide' });
  write('status', { phase: 'tool', toolName: 'game_generate_asset_set', label: 'Skapar spelgrafik' });
  for (const [id, done] of [['koi', true], ['lantern', true], ['pearl', true], ['orb', false]]) {
    write('status', { phase: 'asset_item_started', tone: 'working', label: 'Ritar ' + id, subject: id });
    if (done) write('status', { phase: 'asset_item_completed', tone: 'success', label: 'Bild klar · ' + id, subject: id, path: 'public/assets/' + id + '.png' });
  }
  return new Promise(r => { release = () => {
    write('status', { phase: 'asset_item_completed', tone: 'success', label: 'Bild klar · orb', subject: 'orb', path: 'public/assets/orb.png' });
    write('status', { phase: 'tool_complete', tone: 'success', toolName: 'game_generate_asset_set', label: 'Grafiken klar' });
    write('status', { phase: 'tool', toolName: 'slot_design_math', label: 'Räknar slotmatematiken' });
    write('status', { phase: 'slot_math', tone: 'success', label: 'Matematiken klar · RTP 96.5 %', rtpBp: 9652, hitRateBp: 4116, featureEvery: 338, volatility: 'high', maxWinX: 5120, buyCost: 47 });
    write('status', { phase: 'tool_complete', tone: 'success', toolName: 'slot_design_math', label: 'Verktyget klart' });
    for (const path of ['index.html', 'game.js', 'slot-math.json']) write('status', { phase: 'workspace_saved', tone: 'success', label: 'Källkod sparad · ' + path, path });
    write('status', { phase: 'tool', toolName: 'project_build', label: 'Bygger projektet' });
    write('status', { phase: 'tool_complete', tone: 'success', toolName: 'project_build', label: 'Bygget klart' });
    const artifactUrl = artifactOrigin + '/v1/projects/' + encodeURIComponent(projectId) + '/artifacts/' + 'd'.repeat(64) + '/dist/index.html';
    write('artifact', { artifactUrl, artifactDigest: 'd'.repeat(64), revision: 7 });
    write('status', { phase: 'playtest', tone: 'working', label: 'Speltestaren snurrar och räknar om varje runda' });
    write('ledger', { ledger: { verdict: 'proven', summary: { total: 3, proven: 3 }, claims: [
      { id: 'game_starts', label: 'Spelet startar', status: 'proven' }, { id: 'slot_rounds', label: 'Varje runda är motorns resultat', status: 'proven' }, { id: 'big_moments', label: 'De stora stunderna', status: 'proven' }] },
      frames: [{ label: 'start', mediaType: 'image/jpeg', data: frameB64 }, { label: 'moment-phone', mediaType: 'image/jpeg', data: frameB64 }] });
    write('status', { phase: 'playtest', tone: 'success', label: 'Speltestet klart · 3 av 3 bevisade' });
    write('status', { phase: 'exploration', tone: 'working', label: 'Provar om spelet reagerar på riktiga tryck' });
    write('status', { phase: 'exploration', tone: 'warning', label: 'Sidan reagerade på 1 av 3 tryck · detta är inte ett godkänt speltest' });
    write('status', { phase: 'game_saved', tone: 'success', label: 'Slotspelet sparat i Mina spel', title: 'Lantern Tide', kind: 'slot' });
    saved = true;
    write('delta', { text: 'Lantern Tide är klart och sparat.' });
    write('done', { status: 'completed', answer: 'Lantern Tide är klart och sparat.', missionId: 'm-slot', persistence: 'durable',
      workspaceRevision: 7, hasPreview: true, projectOutcome: { status: 'passed', gameRequired: true, gameplayStatus: 'passed',
        artifactDigest: 'd'.repeat(64), artifactPreviewUrl: null } });
    res.end(); r();
  }; });
}
let saved = false;
const artifact = await startStudioArtifactOrigin();
const artifactOrigin = artifact.origin;
const server = createServer(artifact.tls, async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  if (path === '/api/chat') {
    let body = ''; for await (const chunk of req) body += chunk;
    if (scenario === 'stale') {
      const digest = 'f'.repeat(64);
      const artifactUrl = artifactOrigin + '/v1/projects/' + JSON.parse(body).projectId + '/artifacts/' + digest + '/dist/index.html';
      const ledger = { schema: 'nyaninja/game-claim-ledger/v1', artifactDigest: digest, verdict: 'proven', contractPresent: true,
        summary: { total: 1, proven: 1, failed: 0, notImplemented: 0, notRun: 0 },
        claims: [{ id: 'game_starts', label: 'Spelet startar', status: 'proven' }] };
      const build = { schema: 'nyaninja/project-build-result/v1', status: 'commands_passed', workspaceIntegrityStatus: 'verified',
        artifactStatus: 'captured', artifactManifest: { artifactDigest: digest, workspaceRevision: 7 }, browserStatus: 'inspected',
        browserEvidence: { status: 'inspected', artifactDigest: digest },
        assetAudit: { status: 'verified' }, artifactPreview: { status: 'available', url: artifactUrl }, claimLedger: ledger };
      const projectOutcome = summarizeProjectOutcome([
        { kind: 'tool', name: 'project_build', status: 'ok', output: build },
        { kind: 'tool', name: 'project_asset_delete', status: 'ok', output: { status: 'deleted' } }
      ], 'Fortsätt', { workspaceRevision: 7 });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let seq = 0;
      const send = (event, data) => res.write('event: ' + event + '\ndata: ' + JSON.stringify({ ...data, seq: ++seq }) + '\n\n');
      send('status', { phase: 'playtest', label: 'Speltestar' });
      send('artifact', { artifactUrl, artifactDigest: digest });
      send('ledger', { ledger });
      send('done', { status: 'completed', answer: 'Resursen togs bort.', workspaceRevision: 7, hasPreview: true, projectOutcome });
      return res.end();
    }
    if (scenario === 'pack') {
      const pid = JSON.parse(body || '{}').projectId;
      const base = '/v1/projects/' + pid + '/asset-packs/tide-pack-0123456789/';
      const items = ['koi', 'lantern', 'pearl', 'orb'].map((id, i) => ({ assetId: id, role: i < 2 ? 'slot-symbol-high' : i === 2 ? 'slot-symbol-low' : 'slot-symbol-scatter', url: base + 'symbols/' + id + '.png', width: 512, height: 512, transparent: true }));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let seq = 0; const w = (e, d) => res.write('event: ' + e + '\ndata: ' + JSON.stringify({ ...d, seq: ++seq }) + '\n\n');
      w('status', { phase: 'tool', toolName: 'asset_pack_publish', label: 'Färdigställer och levererar asset-paketet' });
      w('status', { phase: 'asset_pack', tone: 'success', label: 'Asset-paketet är klart · 4 bilder' });
      w('asset_pack', { packId: 'tide-pack-0123456789', title: 'Tide — symboler', count: 4, size: 512, zipBytes: 2600000, downloadUrl: base + 'pack.zip', contactSheetUrl: base + 'contact-sheet.png', items });
      const answer = 'Klart: fyra nya symboler. [Ladda ner Tide — symboler (.zip)](' + base + 'pack.zip)';
      w('delta', { text: answer }); w('done', { status: 'completed', answer, missionId: 'm-pack' });
      return res.end();
    }
    if (scenario === 'research') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let seq = 0; const w = (e, d) => res.write('event: ' + e + '\ndata: ' + JSON.stringify({ ...d, seq: ++seq }) + '\n\n');
      w('status', { phase: 'tool', toolName: 'search_web', label: 'Söker på webben' }); w('delta', { text: 'Svar.' }); w('done', { status: 'completed', answer: 'Svar.', missionId: 'm-r' }); return res.end();
    }
    const payload = JSON.parse(body || '{}');
    return slotRun(res, payload.projectId);
  }
  if (path.startsWith('/v1/projects/') && path.endsWith('/launch') && req.method === 'POST') {
    return artifact.handleStudioLaunch(req, res, studioOrigin);
  }
  if (path.startsWith('/v1/')) {
    const pid = path.split('/')[3];
    if (path.includes('/asset-packs/')) {
      const name = path.split('/').pop().replace(/\.png$/, '');
      const bytes = name === 'contact-sheet' ? thumb : pictures[name];
      if (!bytes && !path.endsWith('.zip')) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': path.endsWith('.zip') ? 'application/zip' : name === 'contact-sheet' ? 'image/jpeg' : 'image/png' }); return res.end(bytes ?? Buffer.from('PK'));
    }
    if (path.endsWith('/asset')) {
      const name = (url.searchParams.get('path') || '').replace(/^assets\//, '').replace(/\.png$/, '');
      if (!pictures[name]) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/png' }); return res.end(pictures[name]);
    }
    if (path.endsWith('/thumbnail')) { res.writeHead(200, { 'content-type': 'image/jpeg' }); return res.end(thumb); }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (path.endsWith('/games')) {
      const base = '/v1/projects/' + pid;
      const games = [
        ...(saved ? [{ gameId: 'a'.repeat(64), title: 'Lantern Tide', kind: 'slot', verdict: 'proven', proven: 3, total: 3, rtp: 0.9652, revision: 7, savedAt: Date.now(), launchable: true, saved: true, artifactUrl: artifactOrigin + base + '/artifacts/' + 'a'.repeat(64) + '/dist/index.html', thumbnailUrl: base + '/games/' + 'a'.repeat(64) + '/thumbnail' }] : []),
        { gameId: 'b'.repeat(64), title: 'Mossestigen', kind: 'game', verdict: 'partial', proven: 4, total: 6, revision: 5, savedAt: Date.now() - 86400000, launchable: true, saved: true, artifactUrl: artifactOrigin + base + '/artifacts/' + 'b'.repeat(64) + '/dist/index.html', thumbnailUrl: base + '/games/' + 'b'.repeat(64) + '/thumbnail' },
        { gameId: 'c'.repeat(64), title: 'Copper Crown', kind: 'slot', verdict: 'proven', proven: 2, total: 2, rtp: 0.96, revision: 3, savedAt: Date.now() - 2 * 86400000, launchable: true, saved: true, artifactUrl: artifactOrigin + base + '/artifacts/' + 'c'.repeat(64) + '/dist/index.html', thumbnailUrl: null }];
      return res.end(JSON.stringify({ ok: true, games }));
    }
    if (path.endsWith('/missions')) return res.end(JSON.stringify({ ok: true, missions: [] }));
    if (path.endsWith('/chat')) return res.end(JSON.stringify({ ok: true, messages: [], activity: [], pendingRun: null }));
    return res.end(JSON.stringify({ ok: false }));
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  try { const content = await readFile(resolve(STUDIO, file)); res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream' }); res.end(file === 'index.html' ? injectArtifactOrigin(content, artifactOrigin) : content); }
  catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const studioOrigin = 'https://127.0.0.1:' + server.address().port;
artifact.bindStudioOrigin(studioOrigin);
const base = studioOrigin + '/';
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
try {
  for (const [label, viewport] of [['desktop', { width: 1440, height: 960 }], ['phone', { width: 390, height: 844 }]]) {
    scenario = 'research'; saved = false;
    const page = await browser.newPage({ viewport, ignoreHTTPSErrors: true, ...(label === 'phone' ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForSelector('#recentGames:not([hidden]) .game-card', { timeout: 5000 }).catch(() => {});
    check(label + ': saved games show on the home stage', await page.locator('#recentGames .game-card').count() >= 2);
    check(label + ': a slot card carries its RTP', /96 %/.test(await page.locator('#recentGames .game-badge.slot').first().textContent().catch(() => '')));
    await page.screenshot({ path: OUTPUT + '/' + label + '-home.png' });
    const send = async text => { await page.fill('#commandInput', text); await page.press('#commandInput', 'Enter'); };
    await send('Vad är huvudstaden i Peru?');
    await page.waitForTimeout(700);
    check(label + ': a research answer does not open the build board', !(await page.locator('#gameRoom.building').count()));
    scenario = 'slot';
    await send('Bygg ett slotspel i premiumklass');
    await page.waitForSelector('#gameRoom.building .bb-asset.loaded', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
    const live = await page.evaluate(() => ({ loaded: document.querySelectorAll('.bb-asset.loaded').length, working: document.querySelectorAll('.bb-asset[data-state="working"]').length,
      active: [...document.querySelectorAll('.bb-stage[data-state="active"]')].map(n => n.textContent), done: [...document.querySelectorAll('.bb-stage[data-state="done"]')].map(n => n.textContent), stages: [...document.querySelectorAll('.bb-stage')].map(n => n.textContent) }));
    check(label + ': pictures appear on the board as they land', live.loaded === 3 && live.working === 1, JSON.stringify(live));
    check(label + ': the style step is done and art is the active step', live.done.includes('Stil') && live.active.join() === 'Grafik', JSON.stringify(live));
    check(label + ': no maths step before any maths happened', !live.stages.includes('Matematik'));
    await page.screenshot({ path: OUTPUT + '/' + label + '-building.png' });
    await page.evaluate(() => 0); release?.(); release = null;
    await page.waitForSelector('.build-board.finished', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(600);
    const done = await page.evaluate(() => ({ title: document.querySelector('.bb-title')?.textContent, rtp: [...document.querySelectorAll('.bb-math-grid dd')].map(n => n.textContent), verdict: document.querySelector('.bb-verdict')?.textContent, verdictKind: document.querySelector('.bb-verdict')?.dataset.verdict,
      frames: document.querySelectorAll('.bb-frames img').length, files: [...document.querySelectorAll('.bb-files li')].map(n => n.textContent), stages: Object.fromEntries([...document.querySelectorAll('.bb-stage')].map(n => [n.textContent, n.dataset.state])) }));
    check(label + ': the maths card shows the streamed numbers', done.rtp[0] === '96,5 %' && done.rtp.includes('1 på 338') && done.rtp.includes('Hög'), JSON.stringify(done.rtp));
    check(label + ': playtest frames and verdict are shown', done.frames === 2 && done.verdictKind === 'proven' && /Allt bevisat · 3 av 3/.test(done.verdict || ''), done.verdict);
    check(label + ': every stage that ran is done, and the game is named', ['Stil', 'Grafik', 'Matematik', 'Bygge', 'Speltest', 'Sparat'].every(s => done.stages[s] === 'done') && done.title === 'Lantern Tide', JSON.stringify(done.stages));
    check(label + ': saved code files are listed', done.files.includes('slot-math.json'));
    await page.waitForFunction(() => document.querySelector('#projectPreviewFrame')?.dataset.launch === '1');
    await page.waitForTimeout(500);
    check(label + ': the exact built game opens beside the chat', await page.locator('#projectPreview').evaluate(node => node.classList.contains('active')));
    await page.locator('#closeProjectPreview').click();
    const playAction = page.locator('.chat-message.assistant .turn-play').last();
    check(label + ': the chat answer offers a playable game action', await playAction.count() === 1);
    await playAction.click();
    await page.waitForFunction(() => document.querySelector('#projectPreview')?.classList.contains('active'));
    await page.waitForTimeout(800);
    const opened = page.frames().find(frame => frame !== page.mainFrame() && frame.url().includes('/artifacts/'));
    check(label + ': the chat play action reopens the same built artifact', Boolean(opened?.url().includes('/artifacts/' + 'd'.repeat(64) + '/')));
    if (label === 'phone') {
      const playingUrl = opened?.url() ?? '';
      await page.locator('#studioToggle').click();
      const still = page.frames().find(frame => frame !== page.mainFrame());
      check('phone: chat can be reopened without losing the running game artifact', !(await page.locator('#studio').evaluate(node => node.classList.contains('studio-open'))) &&
        (still?.url() ?? '') === playingUrl);
    }
    await page.screenshot({ path: OUTPUT + '/' + label + '-built.png' });
    if (label === 'desktop') {
      const head = await page.evaluate(() => { const close = document.querySelector('#studioClose'); const r = close.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); const board = document.querySelector('.build-board').getBoundingClientRect(); const panel = document.querySelector('#gameRoom').getBoundingClientRect();
        return { closeOnTop: top === close || close.contains(top), boardFills: Math.abs(board.top - panel.top) < 2 && Math.abs(board.width - panel.width) < 2 }; });
      check('desktop: the finished board fills Studio and never covers its close button', head.closeOnTop && head.boardFills, JSON.stringify(head));
    }
    if (label === 'desktop') {
      if (await page.locator('#studioRail').evaluate(node => node.hidden)) await page.locator('#studioMenuToggle').click(); if (!await page.locator('#gameLibraryToggle').isVisible()) await page.locator('.rail-tools summary').click(); await page.locator('#gameLibraryToggle').click();
      await page.waitForSelector('#gameLibraryList .game-card', { timeout: 4000 }).catch(() => {});
      check('desktop: "Mina spel" lists the new game first as a card', (await page.locator('#gameLibraryList .game-card .game-card-title').first().textContent().catch(() => '')) === 'Lantern Tide');
      await page.screenshot({ path: OUTPUT + '/desktop-library.png' });
      await page.locator('#gameLibraryList .game-card').first().click();
      await page.waitForFunction(() => document.querySelector('#projectPreview')?.classList.contains('active'), null, { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(800);
      const savedFrame = page.frames().find(frame => frame !== page.mainFrame() && frame.url().includes('/artifacts/'));
      check('desktop: starting a saved game opens its exact artifact', (savedFrame?.url() || '').includes('/artifacts/' + 'a'.repeat(64) + '/'));
    }
    if (label === 'desktop') {
      if (await page.locator('#studioRail').evaluate(node => node.hidden)) await page.locator('#studioMenuToggle').click();
      await page.locator('#newMissionButton').click();
      await page.waitForTimeout(300);
      check('desktop: a new chat takes the old build off Studio', !(await page.locator('#buildBoard').count()) && !(await page.locator('#gameRoom.building').count()));
    }
    scenario = 'pack';
    await send('Skapa ett nytt asset pack till ett slotspel');
    await page.waitForSelector('.asset-pack .asset-pack-frame img', { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(800);
    const pack = await page.evaluate(() => { const card = document.querySelector('.asset-pack'); if (!card) return null;
      return { title: card.querySelector('header strong')?.textContent, meta: card.querySelector('.asset-pack-meta')?.textContent, loaded: [...card.querySelectorAll('.asset-pack-frame img')].filter(i => i.complete && i.naturalWidth > 0).length,
        zip: card.querySelector('.asset-pack-download')?.getAttribute('href'), perFile: card.querySelectorAll('.asset-pack-dl[download]').length, sheet: Boolean(card.querySelector('.asset-pack-secondary')),
        answerLink: [...document.querySelectorAll('.message-body a')].map(a => a.getAttribute('href')).find(h => h && h.includes('/asset-packs/')) }; });
    check(label + ': the asset pack arrives in the chat as a gallery', pack && pack.loaded === 4 && /4 bilder · transparent PNG · 512 px · 2,5 MB/.test(pack.meta || ''), JSON.stringify(pack));
    check(label + ': whole-pack and per-file downloads plus contact sheet', pack && /\/asset-packs\/tide-pack-0123456789\/pack\.zip$/.test(pack.zip || '') && pack.perFile === 4 && pack.sheet);
    check(label + ': the download link in the answer is clickable', Boolean(pack?.answerLink && pack.answerLink.endsWith('/pack.zip')), pack?.answerLink);
    await page.locator('.asset-pack').scrollIntoViewIfNeeded().catch(() => {});
    await page.screenshot({ path: OUTPUT + '/' + label + '-asset-pack.png' });
    scenario = 'stale';
    await send('Fortsätt med spelet');
    const stale = page.locator('.chat-message.assistant').last();
    await stale.getByText('Resursen togs bort.', { exact: true }).waitFor({ state: 'attached', timeout: 8000 });
    check(label + ': an asset change retracts the earlier play action and green ledger',
      await stale.locator('.turn-play,.claim-ledger[data-verdict="proven"]').count() === 0 &&
      await page.locator('.bb-verdict[data-verdict="proven"]').count() === 0);
    await page.waitForTimeout(400);
    check(label + ': obsolete streamed build is closed, no implicit source preview',
      !(page.frames().find(frame => frame !== page.mainFrame() && frame.url().includes('/artifacts/'))?.url() || '').includes('/v1/projects/'));
    check(label + ': the turn identifies the need for a rebuild', /byggas om/i.test(await stale.textContent()));
    check(label + ': no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }
} finally { await browser.close(); server.close(); artifact.close(); }
console.log(failures.length ? 'FAILED: ' + failures.join(', ') : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
