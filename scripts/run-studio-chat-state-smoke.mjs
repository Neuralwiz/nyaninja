// Studio chat state smoke: serves the real Studio files with a scripted /api/chat and project
// journal, then checks the states a person sees: one quiet status line per turn that filters the
// server's plumbing statuses, a dropped connection recovered into the same bubble, rendered
// Markdown with safe links, an honest "waiting for approval" state with a Swedish approval card,
// and a new message closing (and declining) an open approval.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { creatureGraphFromBrief } from '../src/core/creature-graph.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-chat-state');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };
const digest = 'b'.repeat(64);
const permitId = 'permit_abcdefghijklmnop';
const log = [];
const chatRequestIdentities = [];
let scenario = 'research';
let releaseResearch = null;
let chatCalls = 0, historyCalls = 0;
let liveResearch = null;
let handoffResponse = null, handoffReleasePayload = null, handoffReleaseMissionId = null;
const ANSWER = '## Resultat\n\nWikipedia anger **8 849 meter**. Läs mer på [Wikipedia](https://sv.wikipedia.org/wiki/Mount_Everest).\n\n- Första punkten\n- Andra med `kod`\n\n| Källa | Värde |\n| --- | --- |\n| Wikipedia | 8 849 m |\n\n[farlig](javascript:alert(1)) och [Merkurius](https://sv.wikipedia.org/wiki/Merkurius_(planet))';
const CHAT_ASSET_GLB = exportGlb(buildAsset(creatureGraphFromBrief('Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.').recipe));

function sse(res, events, { close = true, dropAfter = false } = {}) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  let seq = 0;
  for (const [event, data] of events) res.write('event: ' + event + '\ndata: ' + JSON.stringify({ ...data, seq: ++seq }) + '\n\n');
  if (dropAfter) return setTimeout(() => res.socket.destroy(), 50);
  if (close) res.end();
}
// A research run as the Worker really streams it, plumbing included, paused halfway for inspection.
async function researchRun(res, missionId) {
  log.push('research:started');
  res.on('close', () => log.push('research:response-closed'));
  liveResearch = { missionId, epoch: 'smoke-research-epoch', frames: [], subscribers: new Set(), seq: 0, closed: false };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-nyaninja-live-epoch': liveResearch.epoch });
  const write = (event, data) => {
    log.push('research:event:' + event + ':' + (data.phase || data.toolName || ''));
    const seq = ++liveResearch.seq;
    const frame = 'id: ' + seq + '\nevent: ' + event + '\ndata: ' + JSON.stringify({ ...data, seq, epoch: liveResearch.epoch, occurredAt: new Date().toISOString() }) + '\n\n';
    liveResearch.frames.push({ seq, frame });
    res.write(frame);
    for (const subscriber of [...liveResearch.subscribers]) {
      try { subscriber.write(frame); } catch { liveResearch.subscribers.delete(subscriber); }
    }
    if (event === 'done') {
      liveResearch.closed = true;
      for (const subscriber of [...liveResearch.subscribers]) {
        try { subscriber.end('event: live_end\ndata: ' + JSON.stringify({ status: 'completed', epoch: liveResearch.epoch }) + '\n\n'); } catch {}
      }
      liveResearch.subscribers.clear();
    }
  };
  const plan = done => ({ plan: [
    { title: 'Sök efter höjden', status: done > 0 ? 'done' : 'in_progress' },
    { title: 'Läs två oberoende källor', status: done > 1 ? 'done' : done === 1 ? 'in_progress' : 'pending' },
    { title: 'Jämför och svara', status: done > 2 ? 'done' : 'pending' }], nextStep: done < 3 ? 'Läs Wikipedia och Britannica' : '' });
  write('session', { missionId });
  write('status', { phase: 'agent_start', label: 'NyaNinja startar agentkörningen' });
  write('status', { phase: 'project_memory', tone: 'success', label: 'Projektminne laddat · 1 tidigare sessioner · 2 meddelanden' });
  write('status', { phase: 'mission_run_started', label: 'Agentkörningen registrerad i projektjournalen' });
  write('status', { phase: 'model_started', label: 'Grok analyserar nästa steg · steg 1' });
  write('plan', plan(0));
  write('status', { phase: 'tool', toolName: 'search_web', subject: 'mount everest höjd', label: 'Söker på webben' });
  write('status', { phase: 'tool_complete', tone: 'success', toolName: 'search_web', subject: 'mount everest höjd', label: 'Webbsökningen klar' });
  write('plan', plan(1));
  write('status', { phase: 'model_completed', label: 'Nästa steg: Läser en webbsida' });
  write('status', { phase: 'tool', toolName: 'web_read', subject: 'sv.wikipedia.org/wiki/Mount_Everest', label: 'Läser en webbsida' });
  write('delta', { text: 'Jag läser **Wikipedia** först.' });
  write('delta', { text: '\n\n[[förslag: Läck inte' });
  // Match the production live-run host: a quiet but healthy run keeps its SSE connection alive.
  // Without heartbeats this deliberately paused fixture trips the client's dead-stream watchdog.
  const heartbeat = setInterval(() => {
    const frame = 'event: heartbeat\ndata: ' + JSON.stringify({ alive: true, live: true, epoch: liveResearch.epoch }) + '\n\n';
    res.write(frame);
    for (const subscriber of [...liveResearch.subscribers]) {
      try { subscriber.write(frame); } catch { liveResearch.subscribers.delete(subscriber); }
    }
  }, 1000);
  await new Promise(resolveRelease => { releaseResearch = resolveRelease; });
  clearInterval(heartbeat);
  write('status', { phase: 'tool_complete', tone: 'success', toolName: 'web_read', subject: 'sv.wikipedia.org/wiki/Mount_Everest', label: 'Verktyget klart' });
  write('status', { phase: 'tool', toolName: 'web_read', subject: 'britannica.com/place/Mount-Everest', label: 'Läser en webbsida' });
  write('status', { phase: 'tool_complete', tone: 'success', toolName: 'web_read', subject: 'britannica.com/place/Mount-Everest', label: 'Verktyget klart' });
  write('plan', plan(3));
  write('status', { phase: 'answer', label: 'Sammanställer och kontrollerar slutresultatet' });
  write('status', { phase: 'mission_run_completed', label: 'Agentresultat journalfört' });
  write('done', { status: 'completed', missionId: 'm-research', persistence: 'durable', receipts: [{}, {}, {}],
    answer: 'Mount Everest är **8 849 meter** hög enligt både [Wikipedia](https://sv.wikipedia.org/wiki/Mount_Everest) och Britannica.',
    sourcesRead: [{ url: 'https://sv.wikipedia.org/wiki/Mount_Everest', title: 'Mount Everest – Wikipedia', via: 'web_read' },
      { url: 'https://www.britannica.com/place/Mount-Everest', title: 'Mount Everest | Britannica', via: 'web_read' }],
    sourceCheck: { status: 'verified', facts: 1, onPages: 1, pagesRead: 2 },
    suggestions: ['Jämför med K2', 'Hur mäts höjden?'] });
  res.end();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  let body = '';
  for await (const chunk of req) body += chunk;
  if (path === '/api/chat') {
    chatCalls++;
    const payload = JSON.parse(body || '{}');
    chatRequestIdentities.push({ projectId: payload.projectId ?? null, missionId: payload.missionId ?? null, clientMessageId: payload.clientMessageId ?? null, message: payload.message ?? null, ownerContinuation: payload.ownerContinuation ?? null });
    log.push('chat:' + chatCalls + ':' + payload.message);
    if (scenario === 'research') return researchRun(res, payload.missionId);
    if (scenario === 'framing') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': keepalive\r\n\r\n');
      res.write('event: session\r\ndata: {"missionId":"m-framing","seq":1}\r\n\r\n');
      // Deliberately split a single SSE event across network chunks and data fields.
      res.write('event: delta\r\ndata: {"text":"SSE stream",\r\n');
      setTimeout(() => {
        res.write('data: "seq":2}\r\n\r\n');
        // At-least-once replay of the same sequence must not append the text twice.
        res.write('event: delta\r\ndata: {"text":" DUPLICATE","seq":2}\r\n\r\n');
        setTimeout(() => {
          res.write('event: heartbeat\r\ndata: {"seq":3}\r\n\r\n');
          res.end('event: done\r\ndata: {"status":"completed","answer":"SSE stream","missionId":"m-framing","seq":4}\r\n\r\n');
        }, 120);
      }, 20);
      return;
    }
    if (scenario === 'drop') {
      if (chatCalls === 1) return sse(res, [['session', { missionId: 'm-drop' }], ['status', { phase: 'tool', toolName: 'web_search', label: 'Söker på webben' }], ['delta', { text: 'Halvvägs…' }]], { dropAfter: true });
      return sse(res, [['error', { error: 'AGENT_RUN_FAILED', message: 'busy', diagnostic: { message: 'MISSION_RUN_ALREADY_ACTIVE' } }]]);
    }
    if (scenario === 'choice') {
      if (payload.ownerContinuation?.kind === 'choice') {
        return sse(res, [['session', { missionId: payload.missionId }], ['done', { status: 'completed', answer: 'Jag fortsätter med Staging.', missionId: payload.missionId }]]);
      }
      return sse(res, [['session', { missionId: 'm-choice' }],
        ['owner_decision_required', { decisionId: 'd_' + 'a'.repeat(32), prompt: 'Vilken miljö ska jag använda?', allowOther: true, options: [
          { id: 'staging', label: 'Staging', recommended: true }, { id: 'prod', label: 'Produktion' }
        ] }],
        ['done', { status: 'awaiting_input', answer: 'Jag behöver ditt val innan jag fortsätter.', missionId: 'm-choice', ownerDecisions: [
          { decisionId: 'd_' + 'a'.repeat(32), prompt: 'Vilken miljö ska jag använda?', allowOther: true, options: [
            { id: 'staging', label: 'Staging', recommended: true }, { id: 'prod', label: 'Produktion' }
          ] }
        ] }]]);
    }
    if (scenario === 'approval-continue') {
      if (payload.ownerContinuation?.kind === 'approval') {
        return sse(res, [['session', { missionId: payload.missionId }], ['done', { status: 'completed', answer: 'Formuläret är skickat efter ditt godkännande.', missionId: payload.missionId }]]);
      }
      // Keep the original stream active until the owner actually approves. This
      // reproduces the race where the approval card appears before the done frame.
      sse(res, [['session', { missionId: 'm-appr' }],
        ['approval_required', { permitId, actionDigest: digest, summary: 'Klicka på button "Submit order" på httpbin.org', toolName: 'browser_act' }]], { close: false });
      const wait = setInterval(() => {
        if (!log.includes('approve')) return;
        clearInterval(wait);
        setTimeout(() => res.end('event: done\ndata: ' + JSON.stringify({ seq: 3, status: 'awaiting_approval', answer: 'Formuläret är ifyllt. Jag skickar det **inte** förrän du godkänner.', missionId: 'm-appr' }) + '\n\n'), 250);
      }, 20);
      res.on('close', () => clearInterval(wait));
      return;
    }
    if (scenario === 'approval') {
      return sse(res, [['session', { missionId: 'm-appr' }], ['status', { phase: 'tool', toolName: 'browser_act', label: 'Arbetar i webbläsaren' }],
        ['approval_required', { permitId, actionDigest: digest, summary: 'Klicka på button "Submit order" på httpbin.org', toolName: 'browser_act' }],
        ['done', { status: 'awaiting_approval', answer: 'Formuläret är ifyllt. Jag skickar det **inte** förrän du godkänner.', missionId: 'm-appr' }]], { close: false });
    }
    if (scenario === 'handoff') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('event: session\ndata: ' + JSON.stringify({ missionId: payload.missionId }) + '\n\n');
      res.write('event: handoff\ndata: ' + JSON.stringify({
        handoffId: 'handoff_0123456789abcdef0123456789abcdef',
        url: 'https://live.browser.run/session/smoke-token',
        pageUrl: 'https://skills.example/assessment',
        title: 'Skills Sverige',
        reason: 'Logga in för att fortsätta',
        waiting: true,
        missionId: payload.missionId
      }) + '\n\n');
      handoffResponse = res;
      return;
    }
    if (scenario === 'next-step') {
      return sse(res, [['session', { missionId: payload.missionId }], ['done', { status: 'completed', answer: 'Pull requesten är öppnad.', missionId: payload.missionId,
        deliveryStatus: 'completed_unverified', outcomeVerification: 'not_run', receiptCount: 2,
        projectOutcome: { status: 'not_applicable', reason: null, gameRequired: false, nextStep: 'review_pull_request' } }]]);
    }
    if (scenario === 'followup') {
      return sse(res, [['done', { status: 'completed', answer: 'Okej, jag lät bli.', missionId: 'm-appr' }]]);
    }
    if (scenario === 'fresh-project') {
      return sse(res, [['session', { missionId: payload.missionId }], ['delta', { text: 'Nya spelet startas i rätt projekt.' }],
        ['done', { status: 'completed', answer: 'Nya spelet startas i rätt projekt.', missionId: payload.missionId }]]);
    }
    if (scenario === 'independent-web') {
      return sse(res, [['session', { missionId: payload.missionId }], ['delta', { text: 'Apple-uppdraget startas i ett eget projekt.' }],
        ['done', { status: 'completed', answer: 'Apple-uppdraget startas i ett eget projekt.', missionId: payload.missionId }]]);
    }
    if (scenario === 'named-continue') {
      return sse(res, [['session', { missionId: payload.missionId }], ['delta', { text: 'Askvakt fortsätter i samma projekt.' }],
        ['done', { status: 'completed', answer: 'Askvakt fortsätter i samma projekt.', missionId: payload.missionId }]]);
    }
    if (scenario === 'asset-create') {
      return sse(res, [['session', { missionId: payload.missionId }],
        ['done', { status: 'completed', answer: 'Jag har tagit fram The Abyssal Sovereign.', missionId: payload.missionId,
          chatAsset: { assetId: 'mdl-boss1', path: 'public/assets/models/mdl-boss1.glb', name: 'The Abyssal Sovereign', version: 1, arms: 2 } }]]);
    }
    if (scenario === 'asset-unrelated') {
      return sse(res, [['session', { missionId: payload.missionId }],
        ['done', { status: 'completed', answer: 'Läget är oförändrat.', missionId: payload.missionId }]]);
    }
    if (scenario === 'asset-followup') {
      return sse(res, [['session', { missionId: payload.missionId }],
        ['done', { status: 'completed', answer: 'Jag gjorde en ny version. Den förra finns kvar.', missionId: payload.missionId,
          chatAsset: { assetId: 'mdl-boss2', path: 'public/assets/models/mdl-boss2.glb', name: 'The Abyssal Sovereign', version: 2, arms: 4 } }]]);
    }
    if (scenario === 'fresh-start-chat') {
      return sse(res, [['session', { missionId: payload.missionId }],
        ['done', { status: 'completed', answer: 'Den nya chatten startade ett eget uppdrag.', missionId: payload.missionId }]]);
    }
    if (scenario === 'browser-failure') {
      return sse(res, [
        ['session', { missionId: payload.missionId }],
        ['status', { phase: 'tool', toolName: 'browser_snapshot', label: 'Läser av webbsidan' }],
        ['status', { phase: 'browser_started', tone: 'working', label: 'Arbetar i Cloudflare-webbläsaren' }],
        ['status', { phase: 'browser_completed', tone: 'error', label: 'Webbsteget misslyckades' }],
        ['status', { phase: 'tool_complete', tone: 'error', toolName: 'browser_snapshot', label: 'Webbsteget misslyckades', reason: 'BROWSER_SESSION_UNAVAILABLE' }],
        ['status', { phase: 'tool_issue', tone: 'error', toolName: 'browser_snapshot', label: 'Åtgärden misslyckades · undersöker återhämtningsväg' }],
        ['done', { status: 'failed', answer: 'Webbläsarsessionen dog.', missionId: payload.missionId }]
      ]);
    }
  }
  if (path.startsWith('/v1/')) {
    if (path.endsWith('/asset') && /\.glb$/i.test(url.searchParams.get('path') || '')) {
      res.writeHead(200, { 'content-type': 'model/gltf-binary', 'cache-control': 'no-store' });
      return res.end(Buffer.from(CHAT_ASSET_GLB));
    }
    if (path.endsWith('/handoff/release') && scenario === 'handoff') {
      handoffReleasePayload = JSON.parse(body || '{}');
      const match = path.match(/\/missions\/([^/]+)\/handoff\/release$/);
      handoffReleaseMissionId = decodeURIComponent(match?.[1] || '');
      log.push('handoff:release:' + String(handoffReleasePayload.handoffId || '') + ':' + String(handoffReleasePayload.message || ''));
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, missionId: handoffReleaseMissionId, seq: 2 }));
      if (handoffResponse) {
        handoffResponse.write('event: handoff_released\ndata: ' + JSON.stringify({
          handoffId: handoffReleasePayload.handoffId,
          missionId: handoffReleaseMissionId,
          message: handoffReleasePayload.message
        }) + '\n\n');
        handoffResponse.write('event: done\ndata: ' + JSON.stringify({
          status: 'completed',
          answer: 'Fortsatte i samma webbläsarsession.',
          missionId: handoffReleaseMissionId
        }) + '\n\n');
        handoffResponse.end();
        handoffResponse = null;
      }
      return;
    }
    if (liveResearch && path.endsWith('/missions/' + encodeURIComponent(liveResearch.missionId) + '/live')) {
      const after = Number(url.searchParams.get('after') || 0);
      const epoch = url.searchParams.get('epoch') || '';
      if (!liveResearch || epoch !== liveResearch.epoch || !Number.isSafeInteger(after) || after < 0) {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'LIVE_RUN_NOT_FOUND' }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-nyaninja-live-epoch': liveResearch.epoch });
      for (const item of liveResearch.frames) if (item.seq > after) res.write(item.frame);
      if (liveResearch.closed) {
        res.end('event: live_end\ndata: ' + JSON.stringify({ status: 'completed', epoch: liveResearch.epoch }) + '\n\n');
      } else {
        liveResearch.subscribers.add(res);
        res.on('close', () => liveResearch?.subscribers.delete(res));
      }
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (path.endsWith('/games')) return res.end(JSON.stringify({ ok: true, games: [] }));
    if (path.endsWith('/missions')) return res.end(JSON.stringify({ ok: true, missions: [] }));
    if (path.endsWith('/chat') && scenario === 'restore') {
      const item = (index, activityType, label, details, tone = 'working') => ({ id: 'a' + index, kind: activityType, label, tone, details, occurredAt: '2026-12-06T20:39:0' + index + '.000Z' });
      return res.end(JSON.stringify({ ok: true, pendingRun: null, messages: [
        { role: 'user', content: 'Vad står överst på Hacker News?' },
        { role: 'assistant', content: 'Överst ligger **en artikel om Rust**.', status: 'completed' }],
        activity: [
          item(0, 'project.memory_loaded', 'Projektminne laddat · 1 tidigare projekt-sessioner', { missionCount: 1 }, 'success'),
          item(1, 'agent.model_started', 'Grok analyserar nästa steg', {}),
          item(2, 'agent.tool_started', 'Läser sidan i webbläsaren', { toolName: 'browser_read', subject: 'news.ycombinator.com' }),
          item(3, 'agent.tool_completed', 'Läser sidan i webbläsaren · klart', { toolName: 'browser_read', subject: 'news.ycombinator.com' }, 'success'),
          item(4, 'agent.answer_ready', 'Agenten har ett svar att lämna', {}, 'success'),
          item(5, 'mission.task_completed', 'Bakgrundsuppgift verifierad', { taskId: 'task-build', runnerJobId: 'runner-job-123', verificationStatus: 'passed' }, 'success')] }));
    }
    if (path.endsWith('/chat')) {
      historyCalls++;
      const q = 'Hur hög är Mount Everest enligt Wikipedia?';
      const messages = [{ role: 'user', content: 'Tidigare fråga' }, { role: 'assistant', content: 'Tidigare svar' }, { role: 'user', content: q }];
      if (historyCalls >= 4) messages.push({ role: 'assistant', content: ANSWER, status: 'completed' });
      return res.end(JSON.stringify({ ok: true, messages, activity: [], pendingRun: historyCalls < 4 ? { status: 'resume', runId: 'chat-1', message: q } : null }));
    }
    if (path.includes('/permits/')) {
      if (path.endsWith('/deny')) { log.push('deny'); return res.end(JSON.stringify({ ok: true, permit: { status: 'denied', actionDigest: digest } })); }
      if (path.endsWith('/approve')) { log.push('approve'); return res.end(JSON.stringify({ ok: true, permit: { status: 'approved', actionDigest: digest } })); }
      const approved = log.includes('approve') && scenario === 'approval-continue';
      return res.end(JSON.stringify({ ok: true, permit: { status: approved ? 'approved' : 'pending', actionDigest: digest, action: { kind: 'browser.act', page: 'https://httpbin.org/forms/post', action: { type: 'click' }, target: { role: 'button', name: 'Submit order', formAction: 'https://httpbin.org/post', formMethod: 'post' } } } }));
    }
    return res.end(JSON.stringify({ ok: false }));
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    const content = await readFile(resolve(STUDIO, file));
    res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream' });
    res.end(content);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const [viewportWidth, viewportHeight] = (process.env.STUDIO_SMOKE_VIEWPORT || '1440x960').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: viewportWidth, height: viewportHeight } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('dialog', d => { errors.push('dialog:' + d.message()); d.dismiss(); });
await page.goto(base, { waitUntil: 'load' });
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== '' && detail != null ? ' · ' + detail : '')); if (!ok) failures.push(name); };
const installLiveViewOpenProbe = () => page.evaluate(() => {
  window.__openedLiveViews = Array.isArray(window.__openedLiveViews) ? window.__openedLiveViews : [];
  window.open = url => {
    window.__openedLiveViews.push(String(url ?? ''));
    return { closed: false };
  };
});
const liveViewTabUrl = url => /^https:\/\/live\.browser\.run\/(?:ui\/view|session\/)/.test(url) && /[?&]mode=tab(?:&|$)/.test(url);
const send = async text => { await page.fill('#commandInput', text); await page.press('#commandInput', 'Enter'); };

// 0. Empty state offers what NyaNinja can do; the composer is a real multi-line field.
if (viewportWidth > 700) {
  const starters = await page.locator('.starter').count();
  check('an empty chat offers four starters', starters === 4, String(starters));
  await page.fill('#commandInput', 'rad ett');
  await page.press('#commandInput', 'Shift+Enter');
  await page.type('#commandInput', 'rad två');
  const composer = await page.evaluate(() => ({ value: document.querySelector('#commandInput').value, messages: document.querySelectorAll('.chat-message').length, height: document.querySelector('#commandInput').offsetHeight }));
  check('Shift+Enter makes a new line and does not send', composer.value === 'rad ett\nrad två' && composer.messages === 0 && composer.height > 40, JSON.stringify(composer));
  await page.fill('#commandInput', '');
  await page.screenshot({ path: resolve(OUTPUT, 'empty.png') });
}

// Split a code identifier across frames. Completed prose and controls stay mounted.
await page.evaluate(() => {
  document.querySelector('#headerChatTitle').textContent = 'Spara utkast lokalt';
  addChatMessage('user', 'Hur sparar jag ett utkast lokalt så att det finns kvar när jag öppnar sidan igen?');
  const body = addChatMessage('assistant', '').querySelector('.message-body');
  appendDraft(body, 'Använd `localStorage` för korta utkast. Spara texten när den ändras och läs tillbaka den när sidan öppnas.\n\n## Spara och återställ\n\n```js\nconst store = window.');
});
await page.waitForSelector('.code-block pre');
await page.evaluate(() => {
  const body = document.querySelector('.assistant .message-body');
  const wrap = body.querySelector('.code-bar button');
  wrap.click();
  wrap.focus();
  window.reading = [body.querySelector('p'), body.querySelector('pre'), wrap];
  appendDraft(body, 'localStorage;\nconst key = "utkast";\n\ninput.value = store.getItem(key) ?? "";\ninput.oninput = () => {\n  store.setItem(key, input.value);\n};\n```\n\n- Ge varje projekt en **egen nyckel**.\n- Rensa utkastet med `store.removeItem(key)` när du har skickat texten.\n\nUndvik att spara lösenord eller andra känsliga uppgifter i webbläsaren.\n[[förslag: dolt');
});
await page.waitForSelector('.assistant .message-body ul');
const reading = await page.evaluate(() => {
  const body = document.querySelector('.assistant .message-body');
  const [p, pre, wrap] = window.reading;
  const mounted = p === body.firstElementChild && pre === body.querySelector('pre') &&
    wrap === document.activeElement && wrap.getAttribute('aria-pressed') === 'true';
  wrap.blur();
  return { mounted, exact: pre.textContent.startsWith('const store = window.localStorage;'),
    hidden: !body.textContent.includes('dolt'), fits: body.scrollWidth <= body.clientWidth + 1 };
});
check('draft preserves prose, code, focus and wrap across network chunks', Object.values(reading).every(Boolean), JSON.stringify(reading));
await page.screenshot({path:resolve(OUTPUT, 'reading.png'), animations:'disabled'});
const reset = await page.evaluate(() => {
  const log = document.querySelector('#chatLog');
  const body = log.querySelector('.assistant .message-body');
  body.classList.remove('is-draft');
  renderChatMarkdown(body, 'Ändrat svar.');
  const replaced = body.textContent === 'Ändrat svar.';
  const split = document.createElement('div');
  appendDraft(split, '~~~js\nwindow.');
  appendDraft(split, 'NyaKit.init();\n~~~');
  const preserved = draftText(split._raw) === '~~~js\nwindow.NyaKit.init();\n~~~';
  setPlainBody(split, '');
  log.replaceChildren();
  log.classList.remove('active');
  document.querySelector('#headerChatTitle').textContent = '';
  delete window.reading;
  return replaced && preserved;
});
check('a corrected final answer supersedes all streamed blocks', reset);

// 1. A research run: one quiet live line, real steps only, plumbing filtered, header says one thing.
await send('Hur hög är Mount Everest? Kolla två källor.');
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length === 1) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('FIRST_CHAT_REQUEST_NOT_OBSERVED'));
    setTimeout(poll, 10);
  };
  poll();
});
const firstIdentity = chatRequestIdentities[0];
check('the very first chat request creates a real project Mission and unique owner-message identity',
  /^[a-f0-9]{32}$/.test(firstIdentity.projectId || '') && /^[0-9a-f-]{36}$/.test(firstIdentity.missionId || '') && /^[0-9a-f-]{36}$/.test(firstIdentity.clientMessageId || ''), JSON.stringify(firstIdentity));
try {
  await page.waitForFunction(() => /sv\.wikipedia\.org/.test(document.querySelector('.chat-message.assistant:last-child .turn-work:last-of-type .turn-label')?.textContent || ''), null, { timeout: 10000 });
} catch (error) {
  const diagnostic = await page.evaluate(({ pageErrors, serverLog, releaseReady, chatCalls, historyCalls }) => ({
    labels: [...document.querySelectorAll('.turn-label')].map(node => node.textContent),
    steps: [...document.querySelectorAll('.turn-step-label')].map(node => node.textContent),
    workStates: [...document.querySelectorAll('.turn-work')].map(node => ({ state: node.dataset.state, text: node.innerText })),
    operator: document.querySelector('#operator')?.innerText?.slice(-1800) || '',
    composerMode: document.querySelector('#commandForm')?.dataset.mode || '', pageErrors, serverLog, releaseReady, chatCalls, historyCalls
  }), { pageErrors: errors, serverLog: log, releaseReady: typeof releaseResearch === 'function', chatCalls, historyCalls });
  console.error('CHAT_STATE_FIRST_TOOL_STATUS_DIAGNOSTIC', JSON.stringify(diagnostic));
  throw error;
}
// The draft is rendered once per animation frame; wait for that frame instead of racing it.
await page.waitForFunction(() => document.querySelector('.chat-message.assistant .message-body strong'), null, { timeout: 10000 });
const mid = await page.evaluate(() => {
  const turn = document.querySelector('.chat-message.assistant .turn-work');
  return { label: turn.querySelector('.turn-label').textContent, meta: turn.querySelector('.turn-meta').textContent, state: turn.dataset.state,
    statusLines: document.querySelectorAll('.chat-message.assistant .turn-work').length, header: document.querySelector('#headerOperatorState').textContent,
    text: document.querySelector('#operator').innerText, steps: [...turn.querySelectorAll('.turn-step')].map(li => li.dataset.state + ':' + li.querySelector('.turn-step-label').textContent),
    draft: document.querySelector('.chat-message.assistant .message-body').classList.contains('is-draft'),
    draftHtml: document.querySelector('.chat-message.assistant .message-body').innerHTML,
    mode: document.querySelector('#commandForm').dataset.mode, send: document.querySelector('.send').textContent.trim(),
    detailsOpen: turn.open };
});
check('live line names the page being read', mid.label === 'Läser sv.wikipedia.org/wiki/Mount_Everest', mid.label);
check('one live step group while working, elapsed time beside it', mid.statusLines === 1 && /^\d+ s$/.test(mid.meta), mid.meta);
check('working tool history stays visually collapsed until explicitly opened', mid.detailsOpen === false);
check('header pill says one short thing', /^Arbetar · \d+:\d\d$/.test(mid.header.trim()), mid.header);

const heartbeatTruth = await page.evaluate(() => {
 const item=document.querySelector('.chat-message.assistant'),turn=item._turn;
 const initial={signalAt:turn.signalAt,progressAt:turn.progressAt};
 const now=Date.now();
 turn.progressAt=now-31_000;turn.signalAt=now;
 renderTurnMeta(turn);
 const quiet={signal:turn.work.dataset.signal,meta:turn.meta.textContent,header:document.querySelector('#headerOperatorState').textContent};
 noteTurnSignal(item);
 const afterHeartbeat={signal:turn.work.dataset.signal,meta:turn.meta.textContent,header:document.querySelector('#headerOperatorState').textContent};
 noteTurnProgress(item);
 const afterProgress={signal:turn.work.dataset.signal,meta:turn.meta.textContent,header:document.querySelector('#headerOperatorState').textContent};
 turn.signalAt=Date.now()-41_000;
 renderTurnMeta(turn);
 const disconnected={signal:turn.work.dataset.signal,meta:turn.meta.textContent,header:document.querySelector('#headerOperatorState').textContent};
 turn.signalAt=initial.signalAt;turn.progressAt=initial.progressAt;renderTurnMeta(turn);
 return {quiet,afterHeartbeat,afterProgress,disconnected};
});
check('live transport heartbeats do not pretend a new work step occurred',
 heartbeatTruth.quiet.signal==='quiet' && heartbeatTruth.afterHeartbeat.signal==='quiet' &&
 /Inget nytt arbetssteg på 31 s/.test(heartbeatTruth.afterHeartbeat.meta) &&
 /^Väntar på nytt steg/.test(heartbeatTruth.afterHeartbeat.header), JSON.stringify(heartbeatTruth));
check('real activity clears the waiting state, not just another heartbeat',
 heartbeatTruth.afterProgress.signal==='ok' && /^Arbetar ·/.test(heartbeatTruth.afterProgress.header), JSON.stringify(heartbeatTruth));
check('missing connection signal stays a separate transport warning',
 heartbeatTruth.disconnected.signal==='stale' && /Ingen anslutningssignal/.test(heartbeatTruth.disconnected.header) &&
 /Ingen anslutningssignal på 41 s/.test(heartbeatTruth.disconnected.meta), JSON.stringify(heartbeatTruth));

check('plumbing never reaches the chat', !/journal|Projektminne|Grok analyserar|agentkörning|Agentresultat/i.test(mid.text), mid.text.match(/journal|Projektminne|Grok analyserar|agentkörning/i)?.[0]);
check('steps are the real actions', mid.steps.join(' | ') === 'done:Söker: mount everest höjd | working:Läser sv.wikipedia.org/wiki/Mount_Everest', mid.steps.join(' | '));
check('interim text is shown as a draft', mid.draft);
check('the draft renders Markdown live and hides the suggestion line', /<strong>Wikipedia<\/strong>/.test(mid.draftHtml) && !/förslag|Läck/.test(mid.draftHtml), mid.draftHtml.slice(0, 160));
check('the send button is the stop button while working', mid.mode === 'stop' && mid.send === 'Stoppa', mid.mode + ' / ' + mid.send);
// Expanding a live group is a real user choice, not reset by heartbeat or status ticks.
await page.locator('.chat-message.assistant .turn-work summary').first().click();
check('one click reveals real live steps for inspection', await page.locator('.chat-message.assistant .turn-work').first().evaluate(node => node.open === true));
await page.screenshot({ path: resolve(OUTPUT, 'research-live.png') });
releaseResearch();
check('one owner message starts only one research run', chatCalls === 1, 'chat POSTs ' + chatCalls);
await page.waitForFunction(() => document.querySelector('.chat-message.assistant .turn-work:last-of-type')?.dataset.state === 'warning', null, { timeout: 10000 });
const done = await page.evaluate(() => {
  const item = document.querySelector('.chat-message.assistant'), groups = [...item.querySelectorAll('.turn-work')];
  return { summaries: groups.map(group => group.querySelector('.turn-label').textContent), meta: groups.at(-1).querySelector('.turn-meta').textContent, steps: item.querySelectorAll('.turn-step').length,
    open: item.querySelectorAll('.turn-step[data-state="working"]').length, closed: groups.every(group => !group.open),
    order: [...item.children].map(node => node.classList.contains('turn-work') ? 'steps' : node.classList.contains('turn-narration') ? 'text:' + node.textContent : node.classList.contains('message-body') ? 'answer' : '').filter(Boolean).join(' > '),
    progress: { visible: !document.querySelector('#progressPanel').hidden, plan: [...document.querySelectorAll('#progressSteps li')].map(li => li.dataset.status).join(','), used: [...document.querySelectorAll('#progressUsed li')].map(li => li.textContent).join(',') }, footer: item.querySelector('.turn-footer')?.innerText || '',
    receipts: [...item.querySelectorAll('.chat-receipt')].map(chip => chip.textContent), header: document.querySelector('#headerOperatorState').textContent,
    draft: item.querySelector('.message-body').classList.contains('is-draft'), strong: item.querySelector('.message-body strong')?.textContent,
    suggestions: [...item.querySelectorAll('.suggestion')].map(button => button.textContent), actions: [...item.querySelectorAll('.turn-action')].map(button => button.getAttribute('aria-label')),
    mode: document.querySelector('#commandForm').dataset.mode };
});
check('what NyaNinja wrote while working stays in the turn, between its step groups', done.order === 'steps > text:Jag läser Wikipedia först. > steps > answer', done.order);
const errorGrouping = await page.evaluate(() => {
 const turn={steps:document.createElement('ol'),open:[],count:0,startedAt:null};
 addTurnStep(turn,{text:'Läste en fil',state:'done',toolName:'workspace_read_file'});
 addTurnStep(turn,{text:'Kunde inte läsa filen',state:'failed',toolName:'workspace_read_file'});
 addTurnStep(turn,{text:'Körde kommando',state:'done',toolName:'terminal_exec'});
 addTurnStep(turn,{text:'Kommandot misslyckades',state:'failed',toolName:'terminal_exec'});
 return [...turn.steps.children].map(node=>node.dataset.state+':'+node.querySelector('.turn-step-label').textContent);
});
check('failed reads and commands remain separate, visible history entries',
 errorGrouping.join(' | ') === 'done:Läste en fil | failed:Kunde inte läsa filen | done:Körde kommando | failed:Kommandot misslyckades', errorGrouping.join(' | '));
check('finished groups fold into plain summaries', done.summaries[0] === 'Sökte efter mount everest höjd, läste sv.wikipedia.org/wiki/Mount_Everest' && done.summaries.at(-1) === 'Klart men inte oberoende verifierat' && done.closed && done.open === 0, done.summaries.join(' | '));
check('…with the time it took', /^\d+ s$/.test(done.meta), done.meta);
const completed = page.locator('#chatLog .mission-plan-card [data-status="done"]:visible');
check('completed checklist remains readable after the groups fold', await completed.count() === 3 &&
  await completed.first().evaluate(row => getComputedStyle(row, '::before').backgroundImage !== 'none' &&
    getComputedStyle(row.querySelector('.turn-plan-title')).textDecorationLine === 'line-through'));
check('three real steps, nothing else', done.steps === 3, String(done.steps));
check('Förlopp on the stage shows the finished plan and what was used', done.progress.visible && done.progress.plan === 'done,done,done' && done.progress.used === 'Webbsökning,Webbsidor', JSON.stringify(done.progress));
check('footer shows sources and the source check only', /2 lästa källor/.test(done.footer) && done.receipts.length === 1 && /Källgranskat · 1 av 1 uppgifter styrkta/.test(done.receipts[0]), done.footer.replace(/\n/g, ' / '));
check('answer rendered, not a draft', !done.draft && done.strong === '8 849 meter');
check('header stays honest when independent verification is missing', done.header.trim() === 'Klart med förbehåll', done.header);
check('the model\'s next-step ideas become one-tap chips', done.suggestions.join(' | ') === 'Jämför med K2 | Hur mäts höjden?', done.suggestions.join(' | '));
check('answer has copy and retry', done.actions.join(',') === 'Kopiera svaret,Gör om', done.actions.join(','));
check('composer is back to Skicka', done.mode === 'idle');
await page.waitForTimeout(400);
await page.screenshot({ path: resolve(OUTPUT, 'research-done.png') });

// A real plan must remain reachable after switching to files and back.
await page.locator('#studioToggle').click();
await page.locator('#progressPanel').waitFor({ state: 'visible' });
check('progress is selected when opening a completed research turn', await page.locator('#workspaceTabProgress').getAttribute('aria-selected') === 'true');
await page.locator('#workspaceTabFiles').click();
check('file search replaces progress without covering it', await page.locator('#workspaceFileSearch').isVisible() && !await page.locator('#progressPanel').isVisible());
await page.keyboard.press('End');
check('End returns to the available progress tab', await page.locator('#progressPanel').isVisible() && await page.locator('#progressSteps li').count() === 3);
await page.screenshot({ path: resolve(OUTPUT, 'workspace-progress.png'), animations: 'disabled' });
await page.locator('#studioClose').click();

// 2. SSE framing: chunk boundaries, CRLF, multi-line data and duplicate replay stay lossless.
scenario = 'framing';
await send('Testa strömmande återkoppling');
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length === 2) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('FRAMING_CHAT_REQUEST_NOT_OBSERVED'));
    setTimeout(poll, 10);
  };
  poll();
});
check('the split-frame scenario reached the real Studio chat endpoint', chatRequestIdentities[1]?.message === 'Testa strömmande återkoppling', JSON.stringify(chatRequestIdentities[1]));
await page.waitForTimeout(260);
const framedState = await page.evaluate(() => ({
  body: document.querySelector('.chat-message.assistant:last-child .message-body')?.textContent || '',
  label: document.querySelector('.chat-message.assistant:last-child .turn-label')?.textContent || '',
  state: document.querySelector('.chat-message.assistant:last-child .turn-work')?.dataset.state || '',
  mode: document.querySelector('#commandForm').dataset.mode
}));
check('SSE multi-line data survives split network chunks', framedState.body.trim() === 'SSE stream', JSON.stringify(framedState));
check('duplicate replay sequence is ignored and final answer is stable', framedState.body.trim() === 'SSE stream' && framedState.state === 'warning', JSON.stringify(framedState));

// 3. Dropped connection: the answer lands in the same bubble, composer stays locked meanwhile.
scenario = 'drop';chatCalls = 0;
await page.evaluate(() => startNewMission());
await send('Hur hög är Mount Everest enligt Wikipedia?');
await page.waitForTimeout(1500);
const during = await page.evaluate(() => ({ locked: document.querySelector('#commandInput').disabled, status: document.querySelector('.chat-message.assistant:last-child .turn-label')?.textContent, cancel: document.querySelector('#commandForm').dataset.mode === 'stop' }));
check('composer locked during recovery', during.locked, during.status);
check('recovery is said on the turn line', /live via journal|anslutningen bröts|modellen arbetar|verktyg körs|väntar/i.test(during.status || ''), during.status);
check('cancel stays available during recovery', during.cancel);
await page.waitForFunction(() => document.querySelector('.chat-message.assistant:last-child .message-body.markdown'), null, { timeout: 30000 });
await page.waitForFunction(() => document.querySelector('#commandForm').dataset.mode === 'idle', null, { timeout: 10000 });
const after = await page.evaluate(() => {
  const bubbles = [...document.querySelectorAll('.chat-message')].map(m => m.classList.contains('user') ? 'U' : 'A').join('');
  const body = document.querySelector('.chat-message.assistant:last-child .message-body');
  return { bubbles, strong: body.querySelector('strong')?.textContent, links: [...body.querySelectorAll('a')].map(a => a.href), table: !!body.querySelector('table'), list: body.querySelectorAll('li').length, h: body.querySelector('h2,h3,h4')?.textContent,
    locked: document.querySelector('#commandInput').disabled, cancelHidden: document.querySelector('#commandForm').dataset.mode === 'idle', status: document.querySelector('.chat-message.assistant:last-child .turn-label').textContent, html: body.innerHTML.includes('javascript:') };
});
check('one user + one assistant bubble', after.bubbles === 'UA', after.bubbles);
check('markdown bold rendered', after.strong === '8 849 meter');
check('http link clickable, javascript link dropped', after.links.length === 2 && after.links[1].endsWith('Merkurius_(planet)') && !after.html, JSON.stringify(after.links));
check('table and list rendered', after.table && after.list === 2);
check('heading rendered', after.h === 'Resultat', after.h);
check('composer unlocked after answer', !after.locked && after.cancelHidden, after.status);
check('turn line says the answer was recovered', after.status === 'Klart men inte oberoende verifierat · hämtat efter avbrott', after.status);
check('recovery never re-sends the chat or starts a second paid run', chatCalls === 1, 'chat calls ' + chatCalls);
await page.screenshot({ path: resolve(OUTPUT, 'recovered.png') });

// 2. Approval: honest waiting state, Swedish card, Avvisa, done releases UI even if server keeps the stream open.
scenario = 'approval';
await page.evaluate(() => startNewMission());
await send('Fyll i beställningen på httpbin och skicka den');
await page.waitForSelector('.approval-card[data-state="pending"]', { timeout: 10000 });
const appr = await page.evaluate(() => {
  const card = document.querySelector('.approval-card');
  return { title: document.querySelector('.chat-message.assistant .turn-label').textContent, estimate: document.querySelector('#headerOperatorState').textContent,
    heading: card.querySelector('strong').textContent, summary: card.querySelector('.approval-summary').textContent,
    technicalOpen: card.querySelector('details').open, deny: [...card.querySelectorAll('button')].map(b => b.textContent + (b.disabled ? '(off)' : '')),
    locked: document.querySelector('#commandInput').disabled, cancelHidden: document.querySelector('#commandForm').dataset.mode === 'idle', send: document.querySelector('.send').textContent.trim(),
    steps: [...document.querySelectorAll('.turn-step')].map(li => li.textContent + ':' + (li.dataset.state || '')).join(' | '), placeholder: document.querySelector('#commandInput').placeholder };
});
check('progress says waiting for approval', appr.title === 'Väntar på ditt godkännande', appr.title + ' / ' + appr.estimate);
check('steps never show the game wording', !/spelet/i.test(appr.steps), appr.steps);
check('card heading in Swedish', appr.heading === 'Behöver ditt godkännande');
check('plain description of the click', /Klicka på knappen ”Submit order” på httpbin\.org\/forms\/post/.test(appr.summary) && /skickar formuläret/.test(appr.summary), appr.summary);
check('JSON folded away', !appr.technicalOpen);
check('recommended approve and Avvisa enabled', appr.deny.join(',') === 'Godkänn · rekommenderas,Avvisa', appr.deny.join(','));
check('done released UI even with open stream', !appr.locked && appr.cancelHidden && appr.send === 'Skicka', appr.send);
check('placeholder guides the decision', /Godkänn eller avvisa/.test(appr.placeholder));
await page.screenshot({ path: resolve(OUTPUT, 'approval.png') });

// 3. A new message supersedes the open card and declines its permit.
scenario = 'followup';
await send('Nej vänta, skippa det');
await page.waitForFunction(() => document.querySelector('.approval-card')?.dataset.state === 'superseded', null, { timeout: 5000 });
await page.waitForTimeout(300);
const sup = await page.evaluate(() => { const card = document.querySelector('.approval-card'); return { buttons: [...card.querySelectorAll('button')].filter(b => !b.disabled && !b.hidden && b.offsetParent).length, status: card.querySelector('.approval-status').textContent }; });
check('superseded card has no clickable button', sup.buttons === 0, sup.status);
check('superseded permit declined on server', log.includes('deny'));
const oldTurn = await page.evaluate(() => document.querySelector('.approval-card').closest('.chat-message').querySelector('.turn-label').textContent);
check('old turn no longer claims to wait', oldTurn === 'Inte utfört', oldTurn);
await page.screenshot({ path: resolve(OUTPUT, 'superseded.png') });

scenario = 'next-step';
await page.evaluate(() => startNewMission());
await send('Publicera den godkända ändringen');
await page.waitForFunction(() => [...document.querySelectorAll('.turn-label')].some(node => node.textContent.includes('Pull request väntar på granskning')), null, { timeout: 5000 }).catch(() => {});
const nextStepLabel = await page.evaluate(() => [...document.querySelectorAll('.turn-label')].at(-1)?.textContent ?? '');
check('turn shows the next step', nextStepLabel === 'Klart men inte oberoende verifierat · Pull request väntar på granskning', nextStepLabel);
await page.screenshot({ path: resolve(OUTPUT, 'next-step.png') });

// 3b. Approving continues the same owner goal with a verified continuation, not a new prompt.
scenario = 'approval-continue';
await page.evaluate(() => startNewMission());
await send('Fyll i beställningen på httpbin och skicka den');
await page.waitForSelector('.approval-card[data-state="pending"]', { timeout: 10000 });
const beforeApprove = chatCalls;
check('approval arrives while prior stream is still busy', await page.locator('#commandForm').evaluate(form => form.classList.contains('busy')), 'active stream');
await page.click('.approval-card button.button-primary');
await page.waitForFunction(() => [...document.querySelectorAll('.chat-message.assistant .message-body')].some(node => /skickat efter ditt godkännande/.test(node.textContent)), null, { timeout: 10000 });
const continued = chatRequestIdentities.at(-1);
check('approve starts exactly one continuation', chatCalls === beforeApprove + 1, 'chat calls ' + chatCalls);
check('approval continuation stays on same mission', continued?.missionId === 'm-appr', continued?.missionId);
check('approve continues the original goal', continued?.message === 'Fyll i beställningen på httpbin och skicka den', continued?.message);
check('approve sends a bound owner continuation', continued?.ownerContinuation?.kind === 'approval' && continued.ownerContinuation.permitId === permitId && continued.ownerContinuation.actionDigest === digest, JSON.stringify(continued?.ownerContinuation));
const settledApproval = await page.evaluate(() => {
  const card = document.querySelector('.approval-card');
  return { state: card?.dataset.state ?? null, heading: card?.querySelector('strong')?.textContent ?? null,
    buttons: [...(card?.querySelectorAll('button') ?? [])].filter(button => !button.hidden && button.offsetParent).map(button => button.textContent) };
});
check('continued approval card no longer offers another continue', settledApproval.state === 'done' && settledApproval.buttons.length === 0, JSON.stringify(settledApproval));
const priorApprovalTurn = await page.evaluate(() => document.querySelector('.approval-card')?.closest('.chat-message')?.querySelector('.turn-label')?.textContent ?? null);
check('approved turn no longer claims to wait', priorApprovalTurn === 'Godkänt · fortsätter', priorApprovalTurn);
await page.screenshot({ path: resolve(OUTPUT, 'approval-continued.png') });

// 3c. A blocking choice shows a recommended option and resumes only after the owner picks it.
scenario = 'choice';
await page.evaluate(() => startNewMission());
await send('Publicera utkastet');
await page.waitForSelector('.decision-card[data-state="pending"]', { timeout: 10000 });
const choice = await page.evaluate(() => {
  const card = document.querySelector('.decision-card');
  return { title: document.querySelector('.chat-message.assistant .turn-label').textContent, heading: card.querySelector('strong').textContent,
    buttons: [...card.querySelectorAll('button')].map(button => button.textContent), placeholder: document.querySelector('#commandInput').placeholder };
});
check('choice waits for the owner', choice.title === 'Väntar på ditt val', choice.title);
check('choice card is Swedish', choice.heading === 'Behöver ditt val');
check('recommended choice is marked', choice.buttons.includes('Staging · rekommenderas') && choice.buttons.includes('Produktion'), choice.buttons.join(','));
check('choice placeholder guides the decision', /Välj ett alternativ/.test(choice.placeholder), choice.placeholder);
const beforeChoice = chatCalls;
await page.waitForTimeout(400);
check('opening a choice does not start a paid continuation', chatCalls === beforeChoice, 'chat calls ' + chatCalls);
await page.screenshot({ path: resolve(OUTPUT, 'choice-pending.png') });
await page.click('.decision-card button.button-primary');
await page.waitForFunction(() => [...document.querySelectorAll('.chat-message.assistant .message-body')].some(node => /fortsätter med Staging/.test(node.textContent)), null, { timeout: 10000 });
const chosen = chatRequestIdentities.at(-1);
check('choice continues the original goal', chosen?.message === 'Publicera utkastet', chosen?.message);
check('choice sends the selected option', chosen?.ownerContinuation?.kind === 'choice' && chosen.ownerContinuation.optionId === 'staging', JSON.stringify(chosen?.ownerContinuation));
const priorChoiceTurn = await page.evaluate(() => document.querySelector('.decision-card')?.closest('.chat-message')?.querySelector('.turn-label')?.textContent ?? null);
check('answered choice turn no longer claims to wait', priorChoiceTurn === 'Valet är sparat', priorChoiceTurn);
await page.screenshot({ path: resolve(OUTPUT, 'choice.png') });

// 4. A reloaded session reads like the live one: one quiet line, the real step, no plumbing.
scenario = 'restore';
await page.evaluate(() => {
  const key = Object.keys(localStorage).find(name => name.startsWith('nyaninja.mission.v1:') && !name.endsWith(':confirmed'));
  localStorage.setItem(key, 'm-restore'); localStorage.setItem(key + ':confirmed', 'm-restore');
  const url = new URL(location.href); url.searchParams.set('mission', 'm-restore');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
});
await page.reload({ waitUntil: 'load' });
await page.waitForSelector('.chat-message.assistant .turn-work', { state: 'attached', timeout: 10000 });
const restored = await page.evaluate(() => {
  const turn = document.querySelector('.chat-message.assistant .turn-work');
  return { label: turn.querySelector('.turn-label').textContent, meta: turn.querySelector('.turn-meta').textContent, state: turn.dataset.state,
    steps: [...turn.querySelectorAll('.turn-step')].map(li => li.dataset.state + ':' + li.querySelector('.turn-step-label').textContent),
    text: document.querySelector('#chatLog').innerText, header: document.querySelector('#headerOperatorState').textContent };
});
check('restored turn stays unverified without bound verification evidence', restored.label === 'Klart men inte oberoende verifierat' && restored.state === 'warning', restored.label + ' · ' + restored.meta);
check('restored steps keep their subject and show the verified background task', restored.steps.join(' | ') === 'done:Läser news.ycombinator.com | done:Bakgrundsuppgift verifierad', restored.steps.join(' | '));
check('restored chat has no plumbing', !/Projektminne|Grok|Agenten har/.test(restored.text));
check('header is ready after reload', restored.header.trim() === 'Redo', restored.header);
await page.screenshot({ path: resolve(OUTPUT, 'restored.png') });

// 5. A natural-language new-project request survives the reload and is submitted exactly once.
scenario = 'fresh-project';
const priorProject = await page.evaluate(() => {
  const id = localStorage.getItem('nyaninja.project.v1');
  return { id, mission: localStorage.getItem('nyaninja.mission.v1:' + id) };
});
const prompt = 'Skapa ett nytt spel med en helt ny värld och egen spelmekanik.';
const beforeRequests = chatRequestIdentities.length;
await send(prompt);
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length > beforeRequests) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('FRESH_PROJECT_CHAT_NOT_SUBMITTED'));
    setTimeout(poll, 10);
  };
  poll();
});
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Nya spelet startas i rätt projekt.'), null, { timeout: 10000 });
const freshIdentity = chatRequestIdentities.at(-1);
const freshState = await page.evaluate(() => {
  const id = localStorage.getItem('nyaninja.project.v1');
  return { id, mission: localStorage.getItem('nyaninja.mission.v1:' + id),
    projectCount: JSON.parse(localStorage.getItem('nyaninja.projects.v1') || '[]').length };
});
check('natural-language new game request creates a different project', Boolean(freshState.id && freshState.id !== priorProject.id), JSON.stringify({ prior: priorProject.id, next: freshState.id }));
check('the first message is submitted to the new project with a fresh Mission', freshIdentity.projectId === freshState.id && freshIdentity.missionId && freshIdentity.missionId !== priorProject.mission && freshIdentity.message === prompt, JSON.stringify(freshIdentity));
await page.waitForTimeout(500);
const stableProject = await page.evaluate(() => localStorage.getItem('nyaninja.project.v1'));
check('the restored prompt does not create repeated projects or duplicate chat runs', stableProject === freshState.id && chatRequestIdentities.length === beforeRequests + 1, JSON.stringify({ stableProject, requests: chatRequestIdentities.length - beforeRequests }));
await page.screenshot({ path: resolve(OUTPUT, 'fresh-project.png') });

// 5b. A leftover titled project on the start screen must not swallow a new standalone prompt.
scenario = 'independent-web';
await page.evaluate(() => {
  const id = localStorage.getItem('nyaninja.project.v1');
  const list = JSON.parse(localStorage.getItem('nyaninja.projects.v1') || '[]');
  const current = list.find(item => item.id === id);
  if (current) current.title = 'Askvakt';
  localStorage.setItem('nyaninja.projects.v1', JSON.stringify(list));
  localStorage.removeItem('nyaninja.mission.v1:' + id);
  localStorage.removeItem('nyaninja.mission.v1:' + id + ':confirmed');
});
await page.reload({ waitUntil: 'load' });
const askvaktProject = await page.evaluate(() => {
  const id = localStorage.getItem('nyaninja.project.v1');
  return { id, mission: localStorage.getItem('nyaninja.mission.v1:' + id) };
});
const applePrompt = 'Öppna apple.com';
const beforeAppleRequests = chatRequestIdentities.length;
await send(applePrompt);
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length > beforeAppleRequests) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('INDEPENDENT_WEB_CHAT_NOT_SUBMITTED'));
    setTimeout(poll, 10);
  };
  poll();
});
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Apple-uppdraget startas i ett eget projekt.'), null, { timeout: 10000 });
const appleIdentity = chatRequestIdentities.at(-1);
const appleState = await page.evaluate(() => {
  const id = localStorage.getItem('nyaninja.project.v1');
  const projects = JSON.parse(localStorage.getItem('nyaninja.projects.v1') || '[]');
  return { id, titles: projects.map(item => item.title), askvaktKept: projects.some(item => item.id !== id && item.title === 'Askvakt') };
});
check('a leftover Askvakt start screen does not keep a standalone Apple prompt', Boolean(appleState.id && appleState.id !== askvaktProject.id), JSON.stringify({ prior: askvaktProject.id, next: appleState.id }));
check('Askvakt remains available after the Apple mission starts', appleState.askvaktKept, JSON.stringify(appleState.titles));
check('the Apple prompt is submitted to the new project', appleIdentity.projectId === appleState.id && appleIdentity.message === applePrompt, JSON.stringify(appleIdentity));
await page.screenshot({ path: resolve(OUTPUT, 'independent-web.png') });

scenario = 'named-continue';
await page.evaluate(() => {
  const list = JSON.parse(localStorage.getItem('nyaninja.projects.v1') || '[]');
  const askvakt = list.find(item => item.title === 'Askvakt');
  if (!askvakt) return;
  localStorage.setItem('nyaninja.project.v1', askvakt.id);
  localStorage.removeItem('nyaninja.mission.v1:' + askvakt.id);
  localStorage.removeItem('nyaninja.mission.v1:' + askvakt.id + ':confirmed');
});
await page.reload({ waitUntil: 'load' });
const beforeContinue = await page.evaluate(() => localStorage.getItem('nyaninja.project.v1'));
const continuePrompt = 'Fortsätt med Askvakt';
const beforeContinueRequests = chatRequestIdentities.length;
await send(continuePrompt);
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length > beforeContinueRequests) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('NAMED_CONTINUE_CHAT_NOT_SUBMITTED'));
    setTimeout(poll, 10);
  };
  poll();
});
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Askvakt fortsätter i samma projekt.'), null, { timeout: 10000 });
const continueState = await page.evaluate(() => localStorage.getItem('nyaninja.project.v1'));
check('naming the current leftover project keeps that project', continueState === beforeContinue, JSON.stringify({ beforeContinue, continueState }));

scenario = 'independent-web';
const beforeOpenApple = await page.evaluate(() => localStorage.getItem('nyaninja.project.v1'));
const beforeOpenAppleRequests = chatRequestIdentities.length;
await send(applePrompt);
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length > beforeOpenAppleRequests) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('OPEN_CONVERSATION_APPLE_CHAT_NOT_SUBMITTED'));
    setTimeout(poll, 10);
  };
  poll();
});
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Apple-uppdraget startas i ett eget projekt.'), null, { timeout: 10000 });
const openAppleState = await page.evaluate(() => localStorage.getItem('nyaninja.project.v1'));
check('an open Askvakt conversation still forks a standalone Apple prompt', Boolean(openAppleState && openAppleState !== beforeOpenApple), JSON.stringify({ beforeOpenApple, openAppleState }));

scenario = 'browser-failure';
await page.evaluate(() => startNewMission());
await send('Öppna apple.com');
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Webbläsarsessionen dog.'), null, { timeout: 10000 });
const failedBrowser = await page.evaluate(() => {
  const item = [...document.querySelectorAll('.chat-message.assistant')].at(-1);
  return {
    steps: [...item.querySelectorAll('.turn-step')].map(li => li.dataset.state + ':' + li.querySelector('.turn-step-label')?.textContent),
    failed: [...item.querySelectorAll('.turn-step[data-state="failed"]')].length
  };
});
check('a failed browser step stays one failed row', failedBrowser.failed === 1 && failedBrowser.steps.filter(step => /Tittar på webbsidan/.test(step)).length === 1, JSON.stringify(failedBrowser));
await page.screenshot({ path: resolve(OUTPUT, 'browser-failure.png') });

// 5c. A focused asset revision still lands after an unrelated Mission in the same project.
scenario = 'asset-create';
await page.evaluate(() => startNewMission());
const assetProject = await page.evaluate(() => localStorage.getItem('nyaninja.project.v1'));
await send('Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.');
await page.waitForSelector('.chat-asset', { timeout: 10000 });
await page.waitForFunction(() => /version 1/.test(document.querySelector('.chat-asset-head span')?.textContent || ''), null, { timeout: 10000 });
const createdAsset = await page.evaluate(() => ({
  name: document.querySelector('.chat-asset strong')?.textContent,
  version: document.querySelector('.chat-asset-head span')?.textContent,
  project: localStorage.getItem('nyaninja.project.v1')
}));
check('the chat shows the stored model card', createdAsset.name === 'The Abyssal Sovereign' && /version 1/.test(createdAsset.version || ''), JSON.stringify(createdAsset));

scenario = 'asset-unrelated';
await page.evaluate(() => startNewMission());
await send('Sammanfatta läget kort.');
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Läget är oförändrat.'), null, { timeout: 10000 });
const afterUnrelated = await page.evaluate(() => ({
  project: localStorage.getItem('nyaninja.project.v1'),
  cards: document.querySelectorAll('.chat-asset').length
}));
check('an unrelated Mission stays in the same project and does not invent a new model card', afterUnrelated.project === assetProject && afterUnrelated.cards === 0, JSON.stringify(afterUnrelated));

scenario = 'asset-followup';
await send('Gör honom dubbelt så stor och ge honom fyra armar.');
await page.waitForSelector('.chat-asset', { timeout: 10000 });
await page.waitForFunction(() => /version 2/.test(document.querySelector('.chat-asset-head span')?.textContent || ''), null, { timeout: 10000 });
const revisedAsset = await page.evaluate(() => ({
  name: document.querySelector('.chat-asset strong')?.textContent,
  version: document.querySelector('.chat-asset-head span')?.textContent,
  project: localStorage.getItem('nyaninja.project.v1'),
  followup: [...document.querySelectorAll('.chat-message.user')].at(-1)?.textContent
}));
check('the focused follow-up revises the same model after the unrelated Mission', revisedAsset.project === assetProject && revisedAsset.name === 'The Abyssal Sovereign' && /version 2/.test(revisedAsset.version || '') && /fyra armar/.test(revisedAsset.followup || ''), JSON.stringify(revisedAsset));
await page.screenshot({ path: resolve(OUTPUT, 'asset-followup.png') });

// 5d. A start-screen send with no ?mission= must mint a new Mission, not append to the previous one.
scenario = 'fresh-start-chat';
const priorConfirmed = await page.evaluate(() => {
  const id = localStorage.getItem('nyaninja.project.v1');
  return {
    projectId: id,
    missionId: localStorage.getItem('nyaninja.mission.v1:' + id + ':confirmed') || localStorage.getItem('nyaninja.mission.v1:' + id)
  };
});
await page.goto(page.url().split('?')[0], { waitUntil: 'load' });
await page.waitForFunction(() => !document.querySelector('#chatLog')?.classList.contains('active'));
const startScreenMission = await page.evaluate(() => new URLSearchParams(location.search).get('mission'));
check('the start screen opens without a mission query', startScreenMission == null, String(startScreenMission));
const beforeFreshStart = chatRequestIdentities.length;
await send('Starta en helt ny uppgift från startskärmen.');
await new Promise((resolveRequest, rejectRequest) => {
  const deadline = Date.now() + 10000;
  const poll = () => {
    if (chatRequestIdentities.length > beforeFreshStart) return resolveRequest();
    if (Date.now() >= deadline) return rejectRequest(new Error('FRESH_START_CHAT_NOT_SUBMITTED'));
    setTimeout(poll, 10);
  };
  poll();
});
await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Den nya chatten startade ett eget uppdrag.'), null, { timeout: 10000 });
const freshStart = chatRequestIdentities.at(-1);
check('a start-screen send does not reuse the previously confirmed Mission', Boolean(freshStart?.missionId && priorConfirmed.missionId && freshStart.missionId !== priorConfirmed.missionId), JSON.stringify({ prior: priorConfirmed, next: freshStart }));
await page.screenshot({ path: resolve(OUTPUT, 'fresh-start-chat.png') });

// 6. Browser handoff: the real Studio opens Live View from a user click and releases the same Mission.
scenario = 'handoff'; handoffResponse = null; handoffReleasePayload = null; handoffReleaseMissionId = null;
await page.evaluate(() => { window.__openedLiveViews = []; startNewMission(); });
await installLiveViewOpenProbe();
const beforeHandoffRequests = chatRequestIdentities.length;
await send('Logga in på Skills Sverige och fortsätt självskattningen.');
await page.waitForSelector('.browser-handoff[data-state="waiting"]', { timeout: 10000 });
const handoffCard = await page.evaluate(() => {
  const card = document.querySelector('.browser-handoff');
  return {
    title: card?._title?.textContent,
    message: card?._message?.textContent,
    host: card?._meta?.textContent,
    status: card?._status?.textContent,
    buttons: [...card.querySelectorAll('button')].map(button => button.textContent.trim())
  };
});
check('handoff card clearly asks the owner to take over', handoffCard.title === 'Din tur i webbläsaren' && /Logga in/.test(handoffCard.message), JSON.stringify(handoffCard));
check('handoff card identifies the requested website', handoffCard.host === 'skills.example', handoffCard.host);
check('handoff offers takeover, a tab, done and cancel', handoffCard.buttons.includes('Ta över') && handoffCard.buttons.includes('Öppna i egen flik') && handoffCard.buttons.includes('Jag är klar') && handoffCard.buttons.includes('Avbryt uppdraget'), handoffCard.buttons.join(' | '));
await page.locator('.browser-handoff .handoff-takeover').click();
const takeover = await page.evaluate(() => ({
  opened: window.__openedLiveViews.length,
  frame: document.querySelector('#projectPreviewFrame')?.src || '',
  live: document.querySelector('#projectPreview')?.classList.contains('browser-live') === true,
  mode: document.querySelector('#commandForm')?.dataset.mode || '',
  state: document.querySelector('.browser-handoff')?.dataset.state || ''
}));
check('takeover mounts Live View beside the chat and does not stop the run', takeover.opened === 0 && takeover.live && /^https:\/\/live\.browser\.run\/(?:ui\/view|session\/)/.test(takeover.frame) && /[?&]mode=tab(?:&|$)/.test(takeover.frame) && takeover.mode === 'handoff' && takeover.state === 'waiting', JSON.stringify(takeover));
// Takeover opens Studio and animates the chat column. Click only after the owner control is settled and fully hittable.
await page.waitForFunction(() => {
  const button = document.querySelector('.browser-handoff .handoff-open');
  const log = document.querySelector('#chatLog');
  if (!button || !log) return false;
  const rect = button.getBoundingClientRect();
  const column = log.getBoundingClientRect();
  const visible = rect.width >= 8 && rect.height >= 8 && rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight;
  const insideChat = rect.left >= column.left - 1 && rect.right <= column.right + 1;
  const previous = window.__handoffOpenRect;
  const stable = previous && Math.abs(previous.x - rect.x) < 0.5 && Math.abs(previous.y - rect.y) < 0.5;
  window.__handoffOpenRect = { x: rect.x, y: rect.y };
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return Boolean(visible && insideChat && stable && hit && (hit === button || button.contains(hit)));
}, null, { timeout: 5000 });
await installLiveViewOpenProbe();
await page.locator('.browser-handoff .handoff-open').click();
await page.waitForFunction(() => (window.__openedLiveViews || []).length === 1, null, { timeout: 3000 }).catch(() => {});
const openedProbe = await page.evaluate(() => ({
  opened: window.__openedLiveViews?.[0] || '',
  count: window.__openedLiveViews?.length || 0,
  stubbed: String(window.open).includes('__openedLiveViews')
}));
const openedLiveView = openedProbe.opened;
check('Live View opens in a tab only after the owner clicks that button', openedProbe.count === 1 && liveViewTabUrl(openedLiveView), JSON.stringify(openedProbe));
await page.locator('.browser-handoff .handoff-return').evaluate(button => { button.click(); button.click(); });
await new Promise((resolveRelease, rejectRelease) => {
  const deadline = Date.now() + 5000;
  const poll = () => {
    if (handoffReleasePayload) return resolveRelease();
    if (Date.now() >= deadline) return rejectRelease(new Error('HANDOFF_RELEASE_NOT_RECEIVED'));
    setTimeout(poll, 10);
  };
  poll();
});
const expectedHandoffId = 'handoff_0123456789abcdef0123456789abcdef';
check('owner release sends the exact handoff id and confirmation', handoffReleasePayload?.handoffId === expectedHandoffId && handoffReleasePayload?.message === 'Klar', JSON.stringify(handoffReleasePayload));
check('owner release targets the same Mission that started the run', handoffReleaseMissionId === chatRequestIdentities.at(-1)?.missionId && chatRequestIdentities.length === beforeHandoffRequests + 1, JSON.stringify({ releaseMission: handoffReleaseMissionId, request: chatRequestIdentities.at(-1) }));
await page.waitForFunction(() => document.querySelector('.browser-handoff')?.dataset.state === 'released', null, { timeout: 5000 });
await page.waitForFunction(() => document.querySelector('#commandForm').dataset.mode === 'idle', null, { timeout: 5000 });
const releasedCard = await page.locator('.browser-handoff').evaluate(card => ({ title: card._title.textContent, status: card._status.textContent }));
check('Studio confirms control returned to NyaNinja in the same session', releasedCard.title === 'Du är klar · NyaNinja fortsätter' && /samma webbläsarsession/.test(releasedCard.status), JSON.stringify(releasedCard));
check('double confirmation only releases once and removes the live frame', log.filter(entry => entry.startsWith('handoff:release:')).length === 1 &&
  await page.locator('#projectPreviewFrame').evaluate(frame => frame.src === 'about:blank' && !frame.sandbox.contains('allow-same-origin')));
await page.screenshot({ path: resolve(OUTPUT, 'handoff-released.png') });

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
console.log(failures.length ? 'FAILED ' + failures.length : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
