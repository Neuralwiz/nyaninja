// Studio "nothing spends credits by itself" smoke. Serves the real Studio files with a scripted server
// and drives them in a real browser. It proves the owner's complaint cannot recur:
//   * a reload restores the confirmed open conversation without starting a paid run; an explicit mission link opens its paused card,
//   * a run that is still live on the server is only followed, with a visible "Stoppa" that really stops it,
//   * a preview runtime error is offered for inspection and starts nothing until clicked,
//   * "Fortsätt" and "Undersök felet" each start exactly one request, carrying project, mission and message id,
//   * the header shows remaining credits (from /api/credits) and a per-mission cost that counts each event once,
//   * an authorized continuation claims the composer before the paid POST, so stop, a new message or a Mission
//     switch during a delayed /continuation/run cannot retarget that wakeup, and a stale status reply is ignored.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { injectArtifactOrigin, launchResponse, startStudioArtifactOrigin } from './studio-artifact-smoke.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-no-autospend');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };
const projectId = 'a1'.repeat(16), projectKey = 'b2'.repeat(32);
const frame = (event, data) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';

const state = {
  scenario: 'paused', chatPosts: [], continuationPosts: [], continuationGets: [], livePolls: 0, stops: 0,
  creditsGets: 0, credits: 'connected', openLive: [], continuationEnabled: false, delayContinuationRun: false,
  delayContinuationGet: false, continuationRunStatus: 200, releaseContinuationRun: null, releaseContinuationGet: null
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  let body = '';
  for await (const chunk of req) body += chunk;
  if (path === '/api/chat' && req.method === 'POST') {
    const payload = JSON.parse(body || '{}');
    state.chatPosts.push(payload);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    let seq = 0;
    const write = (event, data) => res.write(frame(event, { ...data, seq: ++seq }));
    write('session', { missionId: payload.missionId });
    write('status', { phase: 'model_completed', label: 'Modellsvar mottaget', telemetry: { costUsd: 0.05, costSource: 'provider', inputTokens: 1000, outputTokens: 100 } });
    write('status', { phase: 'model_completed', label: 'Modellsvar mottaget', telemetry: { costUsd: 0.0125, costSource: 'estimate' } });
    write('done', { status: state.scenario === 'stale-refresh' ? 'paused' : 'completed', answer: state.scenario === 'stale-refresh' ? 'Pausat svar.' : 'Klart efter ditt klick.', missionId: payload.missionId });
    return res.end();
  }
  if (path.includes('/continuation')) {
    const missionId = decodeURIComponent(path.split('/missions/')[1]?.split('/')[0] || '');
    if (req.method === 'GET') {
      state.continuationGets.push({ path, missionId });
      if (state.delayContinuationGet) {
        await new Promise(resolve => {
          state.releaseContinuationGet = resolve;
          req.on('close', resolve);
        });
      }
    }
    if (req.method === 'POST' && path.endsWith('/run')) {
      state.continuationPosts.push({ path, body: body || '', missionId });
      if (state.delayContinuationRun) {
        await new Promise(resolve => {
          state.releaseContinuationRun = resolve;
          req.on('close', resolve);
        });
        if (req.aborted || res.writableEnded || res.destroyed) return;
      }
      if (state.continuationRunStatus !== 200) {
        res.writeHead(state.continuationRunStatus, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ ok: false, error: 'MISSION_CONTINUATION_CLAIM_REJECTED' }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      let seq = 0;
      const write = (event, data) => res.write(frame(event, { ...data, seq: ++seq }));
      write('session', { missionId });
      write('done', { status: 'completed', answer: 'Fortsättningen är klar.', missionId });
      return res.end();
    }
    if (req.method === 'POST') state.continuationPosts.push({ path, body: body || '', missionId });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({
      ok: true, planDigest: 'c'.repeat(64), missionState: 'executing',
      continuation: { enabled: state.continuationEnabled === true, status: state.continuationEnabled ? 'enabled' : 'disabled', expiresAt: Date.now() + 60_000, maxWakeups: 3, usedWakeups: 0, maxRunMs: 120_000, maxToolCalls: 20, maxModelCostMicroUsd: 500_000 }
    }));
  }
  if (path === '/api/credits') {
    state.creditsGets++;
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    if (req.headers['x-nyaninja-project-key'] !== projectKey || url.searchParams.get('projectId') !== projectId) return res.end(JSON.stringify({ ok: false }));
    if (state.credits === 'off') return res.end(JSON.stringify({ ok: true, connected: false, reason: 'MANAGEMENT_KEY_MISSING', setup: { secret: 'XAI_MANAGEMENT_KEY' } }));
    return res.end(JSON.stringify({ ok: true, connected: true, remainingUsd: 12.5, pendingUsd: 0, availableUsd: 12.5, availability: "estimated", spentTodayUsd: 0.4321, asOf: new Date().toISOString(), source: 'xai-management-api' }));
  }
  if (path.endsWith('/live/stop')) { state.stops++; res.writeHead(202, { 'content-type': 'application/json' }); return res.end('{"ok":true,"stopped":true}'); }
  if (path.endsWith('/live')) {
    state.livePolls++;
    if (state.scenario === 'live') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-nyaninja-live-epoch': 'epoch-1' });
      res.write(frame('live_reset', { epoch: 'epoch-1' }));
      res.write(frame('status', { phase: 'tool', label: 'Bygger spelet', toolName: 'project_build', seq: 1, epoch: 'epoch-1', telemetry: { costUsd: 0.2, costSource: 'provider' } }));
      state.openLive.push(res);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: state.scenario === 'live-ended' ? 'LIVE_RUN_ENDED' : 'LIVE_RUN_PAUSED' }));
  }
  if (path.startsWith('/v1/') && (path.endsWith('/preview') || path.endsWith('/preview-launch')) && req.method === 'POST') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(launchResponse(artifactOrigin, projectId, 'preview'));
  }
  if (path.startsWith('/v1/') && path.endsWith('/preview')) {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(launchResponse(artifactOrigin, projectId, 'preview'));
  }
  if (path.startsWith('/v1/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (path.endsWith('/games')) return res.end(JSON.stringify({ ok: true, games: [] }));
    if (path.endsWith('/missions')) {
      const missions = state.scenario === 'continuation' || state.scenario === 'stale-refresh'
        ? [
            { missionId: 'm-ashen', projectId, goal: 'Bygg The Ashen Crown', updatedAt: new Date().toISOString(), messageCount: 2 },
            { missionId: 'm-other', projectId, goal: 'En annan chatt', updatedAt: new Date(Date.now() - 60_000).toISOString(), messageCount: 2 }
          ]
        : [];
      return res.end(JSON.stringify({ ok: true, missions }));
    }
    if (path.endsWith('/chat')) {
      const paused = state.scenario === 'paused' || state.scenario === 'live' || state.scenario === 'live-ended';
      return res.end(JSON.stringify({ ok: true, messages: [{ role: 'user', content: 'Bygg The Ashen Crown' }], activity: [],
        pendingRun: paused ? { status: 'resume', runId: 'run-1', message: 'Bygg The Ashen Crown', live: state.scenario === 'live-ended' } : null }));
    }
    return res.end('{"ok":false}');
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    const content = await readFile(resolve(STUDIO, file));
    res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream' });
    res.end(file === 'index.html' ? injectArtifactOrigin(content, artifactOrigin) : content);
  } catch { res.writeHead(404).end(); }
});
const artifact = await startStudioArtifactOrigin();
const artifactOrigin = artifact.origin;
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };

async function open(scenario, { viewport = { width: 1280, height: 860 }, seed = {}, autoplay = false, mission = null } = {}) {
  state.scenario = scenario; state.chatPosts = []; state.continuationPosts = []; state.continuationGets = []; state.stops = 0; state.livePolls = 0; state.creditsGets = 0;
  state.releaseContinuationRun = null; state.releaseContinuationGet = null;
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ projectId, projectKey, seed, autoplay }) => {
    if (window !== window.top || localStorage.getItem('nyaninja.project.v1')) return;
    localStorage.setItem('nyaninja.project.v1', projectId);
    localStorage.setItem('nyaninja.project-key.v1:' + projectId, projectKey);
    localStorage.setItem('nyaninja.mission.v1:' + projectId, 'm-ashen');
    localStorage.setItem('nyaninja.mission.v1:' + projectId + ':confirmed', 'm-ashen');
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
    if (autoplay) {
      sessionStorage.setItem('nyaninja.autoplay', '1');
      sessionStorage.setItem('nyaninja.autoplay-project', projectId);
    }
  }, { projectId, projectKey, seed, autoplay });
  await page.goto(base + (mission ? '?mission=' + encodeURIComponent(mission) : autoplay ? '?projectId=' + projectId : ''), { waitUntil: 'load' });
  return { page, context, errors };
}

// 1. Reload restores the confirmed conversation and still starts no paid run.
{
  const { page, context, errors } = await open('paused');
  check('bare URL stays on landing despite cached mission', await page.locator('#chatLog').evaluate(el => !el.classList.contains('active')));
  await page.goto(base + '?mission=m-ashen', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.paused-run', { timeout: 10000 });
  const restored = await page.evaluate(() => ({
    active: document.querySelector('#chatLog').classList.contains('active'),
    messages: document.querySelectorAll('.chat-message').length,
    pausedCard: Boolean(document.querySelector('.paused-run')),
    composer: document.querySelector('#commandForm').dataset.mode,
    mission: new URLSearchParams(location.search).get('mission')
  }));
  check('reload restores the confirmed open conversation', restored.active && restored.messages > 0 && restored.pausedCard && restored.mission === 'm-ashen', JSON.stringify(restored));
  check('restoring the conversation performs no recovery or paid chat request', state.chatPosts.length === 0, JSON.stringify({ posts: state.chatPosts.length, livePolls: state.livePolls }));
  check('reload starts no automatic continuation spend', state.continuationPosts.length === 0, JSON.stringify(state.continuationPosts));
  check('no page errors (restored visit)', errors.length === 0, errors.join(' | '));
  await context.close();
}

// 2. An explicit mission link opens the paused run, without starting it.
{
  const { page, context, errors } = await open('paused', { mission: 'm-ashen' });
  await page.waitForSelector('.paused-run button', { timeout: 10000 });
  await page.waitForTimeout(2500);
  check('load with an interrupted run sends no chat request', state.chatPosts.length === 0, String(state.chatPosts.length));
  check('an explicit mission link starts no automatic continuation spend', state.continuationPosts.length === 0, JSON.stringify(state.continuationPosts));
  const view = await page.evaluate(() => ({
    label: document.querySelector('.chat-message.assistant .turn-label')?.textContent,
    body: document.querySelector('.chat-message.assistant .message-body')?.textContent,
    go: document.querySelector('.paused-run button')?.textContent,
    mode: document.querySelector('#commandForm').dataset.mode, header: document.querySelector('#headerOperatorState').textContent.trim(),
    stopVisible: !document.querySelector('#creditsStop').hidden }));
  check('it says the run is paused and nothing runs', view.label === 'Pausad · väntar på ditt val' && /Ingenting startas automatiskt/.test(view.body), view.label);
  check('the button resumes the same mission (the text beside it says it uses credits)', view.go === 'Fortsätt uppdraget', view.go);
  check('composer is idle and there is no Stoppa (nothing is running)', view.mode === 'idle' && !view.stopVisible, view.mode);
  await page.screenshot({ path: resolve(OUTPUT, 'paused-run.png') });
  await page.click('.paused-run button');
  await page.waitForFunction(() => document.querySelector('.chat-message.assistant .message-body')?.textContent.includes('Klart efter ditt klick'), null, { timeout: 10000 });
  check('clicking Fortsätt sends exactly one request', state.chatPosts.length === 1, String(state.chatPosts.length));
  const post = state.chatPosts[0] ?? {};
  check('that request carries project, mission and its own message id', post.projectId === projectId && post.missionId === 'm-ashen' && /^[A-Za-z0-9_-]{16,80}$/.test(post.clientMessageId || ''), JSON.stringify({ p: post.projectId?.slice(0, 4), m: post.missionId, c: post.clientMessageId?.slice(0, 6) }));
  await page.click('#studioMenuToggle');
  await page.waitForFunction(() => {
    const rail = document.querySelector('#studioRail');
    const credits = document.querySelector('#credits').getBoundingClientRect();
    return rail && !rail.hidden && credits.width > 0 && credits.height > 0;
  });
  await page.click('#creditsChip');
  const money = await page.evaluate(() => ({ chip: document.querySelector('#creditsValue').textContent, mission: document.querySelector('#creditsMission').textContent, remaining: document.querySelector('#creditsRemaining').textContent, today: document.querySelector('#creditsToday').textContent }));
  check('the project drawer shows the real remaining credits', /\$12,50/.test(money.chip), money.chip);
  check('panel shows remaining and today', /\$12,50/.test(money.remaining) && /\$0,43/.test(money.today), JSON.stringify(money));
  check('mission cost is the sum of each call, "~" because one was estimated', /^~\$0,063 · modell \$0,063$/.test(money.mission), money.mission);
  await page.screenshot({ path: resolve(OUTPUT, 'credits-panel.png') });
  // Reloading replays nothing into the total twice: costs are kept by event, not recomputed from a stream.
  await page.reload({ waitUntil: 'load' });
  if (await page.locator('#studioRail').evaluate(node => node.hidden)) await page.click('#studioMenuToggle');
  await page.waitForFunction(() => document.querySelector('#credits').getBoundingClientRect().width > 0);
  await page.click('#creditsChip');
  const after = await page.evaluate(() => document.querySelector('#creditsMission').textContent);
  check('a reload does not change the mission total', /^~\$0,063/.test(after), after);
  check('no page errors (paused)', errors.length === 0, errors.join(' | '));
  await context.close();
}

// 2b. History said the run was live, but the live endpoint has already ended: settle out of Arbetar and keep Continue.
{
  const { page, context, errors } = await open('live-ended', { mission: 'm-ashen' });
  await page.waitForSelector('.paused-run button', { timeout: 10000 });
  const view = await page.evaluate(() => ({
    label: document.querySelector('.chat-message.assistant .turn-label')?.textContent,
    header: document.querySelector('#headerOperatorState')?.textContent.trim(),
    go: document.querySelector('.paused-run button')?.textContent,
    mode: document.querySelector('#commandForm').dataset.mode
  }));
  check('a live restore that 404s still offers Fortsätt uppdraget', view.go === 'Fortsätt uppdraget', view.go);
  check('a live restore that 404s does not stay on Arbetar', !/^Arbetar/.test(view.header || '') && !/^Arbetar/.test(view.label || ''), JSON.stringify(view));
  check('the ended live restore starts no paid chat request', state.chatPosts.length === 0, String(state.chatPosts.length));
  check('no page errors (live-ended)', errors.length === 0, errors.join(' | '));
  await context.close();
}

// 3. An explicitly opened mission that is still live on the server is followed, visibly, and Stoppa really stops it.
{
  const { page, context, errors } = await open('live', { mission: 'm-ashen' });
  await page.waitForSelector('#creditsStop:not([hidden])', { timeout: 10000 });
  check('following a live run sends no chat request', state.chatPosts.length === 0, String(state.chatPosts.length));
  // Stoppa can appear as soon as the live follow starts. The cost arrives with the live status event, so wait for it.
  await page.waitForFunction(() => /\$0,20/.test(document.querySelector('#creditsRun')?.textContent || ''), null, { timeout: 10000 });
  const view = await page.evaluate(() => ({ stop: document.querySelector('#creditsStop').textContent.trim(), mode: document.querySelector('#commandForm').dataset.mode, run: document.querySelector('#creditsRun').textContent }));
  check('a visible Stoppa is in the header while it runs', view.stop === 'Stoppa' && view.mode === 'stop', JSON.stringify(view));
  check('what the run has cost so far sits next to the balance', /\$0,20/.test(view.run), view.run);
  await page.screenshot({ path: resolve(OUTPUT, 'live-run.png') });
  await page.click('#creditsStop');
  await page.waitForFunction(() => document.querySelector('#creditsStop').hidden, null, { timeout: 10000 });
  check('Stoppa asks the server to stop the run', state.stops === 1, String(state.stops));
  for (const open of state.openLive) open.end();
  check('no page errors (live)', errors.length === 0, errors.join(' | '));
  await context.close();
}

// 4. A preview runtime error is offered for inspection and starts nothing until clicked.
{
  const { page, context, errors } = await open('idle', { autoplay: true });
  await page.waitForSelector('#previewInspect:not([hidden])', { timeout: 10000 });
  await page.waitForTimeout(2500);
  check('a preview error starts no chat request by itself', state.chatPosts.length === 0, String(state.chatPosts.length));
  const state1 = await page.evaluate(() => ({ preview: document.querySelector('#previewState').textContent, button: document.querySelector('#previewInspect').textContent }));
  check('the error is shown with a labelled button', /körfel/i.test(state1.preview) && /använder krediter/.test(state1.button), JSON.stringify(state1));
  await page.screenshot({ path: resolve(OUTPUT, 'preview-error.png') });
  await page.click('#previewInspect');
  await page.waitForFunction(() => document.querySelector('.chat-message.assistant .message-body')?.textContent.includes('Klart efter ditt klick'), null, { timeout: 10000 });
  check('clicking it sends exactly one request, with a message id', state.chatPosts.length === 1 && Boolean(state.chatPosts[0].clientMessageId), String(state.chatPosts.length));
  check('no page errors (preview)', errors.length === 0, errors.join(' | '));
  await context.close();
}

// 5. Not connected: credits live in the project/tools rail; only Stoppa occupies the header.
{
  state.credits = 'off';
  const { page, context, errors } = await open('idle', { viewport: { width: 390, height: 780 } });
  await page.waitForFunction(() => document.querySelector('#creditsValue').textContent === 'Ej kopplat', null, { timeout: 10000 });
  await page.click('#studioMenuToggle');
  await page.waitForFunction(() => {
    const rail = document.querySelector('#studioRail');
    const credits = document.querySelector('#credits').getBoundingClientRect();
    return rail && !rail.hidden && credits.width > 0 && credits.height > 0;
  }, null, { timeout: 10000 });
  await page.click('#creditsChip');
  const note = await page.evaluate(() => document.querySelector('#creditsNote').textContent);
  check('not connected says where to create the key', /console\.x\.ai/.test(note) && /XAI_MANAGEMENT_KEY/.test(note), note.slice(0, 80));
  const box = await page.evaluate(() => {
    const r = document.querySelector('#credits').getBoundingClientRect();
    const rail = document.querySelector('#studioRail').getBoundingClientRect();
    const p = document.querySelector('#creditsPanel').getBoundingClientRect();
    return {
      inProjectTools: r.left >= rail.left && r.right <= rail.right && r.top >= rail.top && r.bottom <= rail.bottom,
      panelFits: p.left >= 0 && p.right <= innerWidth,
      overflowX: document.documentElement.scrollWidth > innerWidth
    };
  });
  check('on a phone the credits widget and panel stay inside project tools and the screen', box.inProjectTools && box.panelFits && !box.overflowX, JSON.stringify(box));
  await page.screenshot({ path: resolve(OUTPUT, 'mobile-not-connected.png') });
  check('no page errors (mobile)', errors.length === 0, errors.join(' | '));
  await context.close();
  state.credits = 'connected';
}

async function waitFor(predicate, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  return false;
}

async function sendOwnerMessage(page, text) {
  await page.waitForSelector('#commandInput', { timeout: 10000 });
  await page.fill('#commandInput', text);
  await page.click('#commandForm .send');
}

// 6. An authorized continuation claims the composer before the paid POST.
{
  state.continuationEnabled = true;
  state.delayContinuationRun = true;
  state.continuationRunStatus = 200;
  const { page, context, errors } = await open('continuation', { mission: 'm-ashen' });
  await sendOwnerMessage(page, 'Fortsätt bygget');
  await page.waitForFunction(() => document.querySelector('.chat-message.assistant .message-body')?.textContent.includes('Klart efter ditt klick'), null, { timeout: 10000 });
  check('the delayed continuation POST starts', await waitFor(() => state.continuationPosts.some(item => item.path.endsWith('/run'))), JSON.stringify(state.continuationPosts));
  await page.waitForFunction(() => document.querySelector('#commandForm').classList.contains('busy'), null, { timeout: 10000 });
  const during = await page.evaluate(() => ({
    mode: document.querySelector('#commandForm').dataset.mode,
    inputDisabled: document.querySelector('#commandInput').disabled,
    mission: localStorage.getItem('nyaninja.mission.v1:' + 'a1'.repeat(16)),
    stopVisible: !document.querySelector('#creditsStop').hidden
  }));
  check('the composer is claimed while the continuation POST is still in flight', during.mode === 'stop' && during.inputDisabled && during.stopVisible, JSON.stringify(during));
  check('the delayed POST stays bound to the authorized Mission', state.continuationPosts.some(item => item.path.endsWith('/missions/m-ashen/continuation/run')), JSON.stringify(state.continuationPosts));
  await page.fill('#commandInput', 'Nytt meddelande under fortsättningen').catch(() => {});
  check('a new message cannot be typed while the continuation POST is in flight', state.chatPosts.length === 1, String(state.chatPosts.length));
  await page.click('#studioMenuToggle');
  await page.waitForSelector('#missionLibraryList .rail-chat-open', { timeout: 10000 });
  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-other"] .rail-chat-open');
  const afterSwitch = await page.evaluate(() => localStorage.getItem('nyaninja.mission.v1:' + 'a1'.repeat(16)));
  check('switching Mission during the delayed POST leaves the authorized Mission in place', afterSwitch === 'm-ashen', afterSwitch);
  await page.click('#newMissionButton');
  const afterNew = await page.evaluate(() => localStorage.getItem('nyaninja.mission.v1:' + 'a1'.repeat(16)));
  check('starting a new chat during the delayed POST leaves the authorized Mission in place', afterNew === 'm-ashen', afterNew);
  if (!(await page.locator('#studioRail').evaluate(node => node.hidden))) await page.click('#studioMenuToggle');
  await page.click('#creditsStop');
  await page.waitForFunction(() => !document.querySelector('#commandForm').classList.contains('busy'), null, { timeout: 10000 });
  const stopped = await page.evaluate(() => ({
    mode: document.querySelector('#commandForm').dataset.mode,
    mission: localStorage.getItem('nyaninja.mission.v1:' + 'a1'.repeat(16)),
    continuationAnswer: [...document.querySelectorAll('.chat-message.assistant .message-body')].some(node => node.textContent.includes('Fortsättningen är klar.'))
  }));
  check('Stoppa during the delayed POST restores the composer on the same Mission', stopped.mode === 'idle' && stopped.mission === 'm-ashen' && !stopped.continuationAnswer, JSON.stringify(stopped));
  check('stopping the delayed continuation starts no extra chat spend', state.chatPosts.length === 1, String(state.chatPosts.length));
  check('no page errors (continuation stop)', errors.length === 0, errors.join(' | '));
  await context.close();
  state.delayContinuationRun = false;
}

// 7. A failed continuation POST still restores the composer.
{
  state.continuationEnabled = true;
  state.delayContinuationRun = true;
  state.continuationRunStatus = 500;
  const { page, context, errors } = await open('continuation', { mission: 'm-ashen' });
  await sendOwnerMessage(page, 'Fortsätt bygget');
  await page.waitForFunction(() => document.querySelector('.chat-message.assistant .message-body')?.textContent.includes('Klart efter ditt klick'), null, { timeout: 10000 });
  check('the failing continuation POST starts', await waitFor(() => state.continuationPosts.some(item => item.path.endsWith('/run'))), JSON.stringify(state.continuationPosts));
  await page.waitForFunction(() => document.querySelector('#commandForm').classList.contains('busy'), null, { timeout: 10000 });
  state.releaseContinuationRun?.();
  await page.waitForFunction(() => !document.querySelector('#commandForm').classList.contains('busy'), null, { timeout: 10000 });
  const restored = await page.evaluate(() => document.querySelector('#commandForm').dataset.mode);
  check('a failed continuation fetch restores the composer', restored === 'idle', restored);
  check('no page errors (continuation fetch failure)', errors.length === 0, errors.join(' | '));
  await context.close();
  state.delayContinuationRun = false;
  state.continuationRunStatus = 200;
}

// 8. A stale continuation status reply cannot rewrite the newly opened chat.
{
  state.continuationEnabled = true;
  state.delayContinuationGet = true;
  const { page, context, errors } = await open('stale-refresh', { mission: 'm-ashen' });
  await sendOwnerMessage(page, 'Pausa här');
  await page.waitForFunction(() => document.querySelector('.chat-message.assistant .message-body')?.textContent.includes('Pausat svar'), null, { timeout: 10000 });
  check('the delayed continuation status request starts', await waitFor(() => state.continuationGets.length > 0), String(state.continuationGets.length));
  await page.click('#studioMenuToggle');
  await page.click('#newMissionButton');
  const nextMission = await page.evaluate(() => localStorage.getItem('nyaninja.mission.v1:' + 'a1'.repeat(16)));
  check('a new chat can open while the previous status request is in flight', Boolean(nextMission) && nextMission !== 'm-ashen', nextMission);
  state.releaseContinuationGet?.();
  await page.waitForTimeout(400);
  const stale = await page.evaluate(() => ({
    hidden: document.querySelector('#continuationToggle').hidden,
    pressed: document.querySelector('#continuationToggle').getAttribute('aria-pressed'),
    mission: localStorage.getItem('nyaninja.mission.v1:' + 'a1'.repeat(16))
  }));
  check('the stale status reply does not attach the previous Mission continuation to the new chat', stale.hidden && stale.mission === nextMission, JSON.stringify(stale));
  check('no page errors (stale continuation status)', errors.length === 0, errors.join(' | '));
  await context.close();
  state.delayContinuationGet = false;
  state.continuationEnabled = false;
}

await browser.close(); server.close(); artifact.close();
console.log(failures.length ? 'FAILED ' + failures.length : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
