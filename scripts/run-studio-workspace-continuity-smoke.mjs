// Two real browser contexts share one workspace: a phone with its own local project opens the
// computer's active conversation, follows a live run without starting another, sees a later
// message, survives reconnect, and loses the shared workspace when that device is disconnected.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-workspace-continuity');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2' };

const desktopProject = 'd1'.repeat(16);
const phoneProject = 'e2'.repeat(16);
const desktopKey = 'a'.repeat(64);
const phoneKey = 'b'.repeat(64);
const sharedMission = 'mission-shared-1';
const projects = [
  { projectId: desktopProject, projectKey: desktopKey, title: 'Datorspel', createdAt: '2026-12-21T10:00:00.000Z' },
  { projectId: phoneProject, projectKey: phoneKey, title: 'Telefonspel', createdAt: '2026-12-21T10:01:00.000Z' }
];
let revision = 4;
let active = { projectId: desktopProject, missionId: sharedMission, updatedAt: new Date().toISOString() };
let messages = [
  { id: 'u1', role: 'user', content: 'Bygg ett lugnt tornspel' },
  { id: 'a1', role: 'assistant', content: 'Tornet står i journalen.', status: 'completed' }
];
let pendingRun = null;
let liveOpen = false;
const sessions = new Map();
const chatStarts = [];
let nextSession = 1;

function cookieOf(req) {
  const header = req.headers.cookie || '';
  const match = /(?:^|;\s*)nyaninja_workspace=([^;]+)/.exec(header);
  return match ? match[1] : '';
}
function snapshot(sessionId) {
  return {
    ok: true,
    workspaceId: 'f'.repeat(32),
    revision,
    paired: true,
    sessionId,
    projects,
    settings: { railOpen: false },
    active,
    projectLimit: 256
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  let body = '';
  for await (const chunk of req) body += chunk;
  const json = (status, value, cookie = null) => {
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
    if (cookie) headers['set-cookie'] = cookie;
    res.writeHead(status, headers);
    res.end(JSON.stringify(value));
  };
  if (!path.startsWith('/v1/') && !path.startsWith('/api/')) {
    const file = path === '/' ? 'index.html' : path.slice(1);
    try {
      const data = await readFile(resolve(STUDIO, file));
      res.writeHead(200, { 'content-type': types[file.split('.').pop()] || 'application/octet-stream' });
      return res.end(data);
    } catch { res.writeHead(404); return res.end(); }
  }
  if (path === '/v1/workspace/session' && req.method === 'POST') {
    const existing = cookieOf(req);
    if (existing && sessions.get(existing)?.revoked !== true) return json(200, { created: false, ...snapshot(sessions.get(existing).id) });
    const id = String(nextSession++).padStart(16, '0');
    const cookie = 'session-' + id;
    sessions.set(cookie, { id, revoked: false, joined: sessions.size < 2 });
    if (!sessions.get(cookie).joined) {
      return json(200, { created: true, workspaceId: id.padStart(32, '0'), revision: 1, paired: false, sessionId: id, projects: [], settings: { railOpen: false }, active: { projectId: null, missionId: null }, projectLimit: 256 }, 'nyaninja_workspace=' + cookie + '; Path=/');
    }
    return json(200, { created: false, ...snapshot(id) }, 'nyaninja_workspace=' + cookie + '; Path=/');
  }
  const cookie = cookieOf(req);
  const session = sessions.get(cookie);
  if (path.startsWith('/v1/workspace')) {
    if (!session || session.revoked) return json(401, { ok: false, error: 'OWNER_WORKSPACE_SESSION_DENIED' });
    if (path === '/v1/workspace' && req.method === 'GET') return json(200, session.joined ? snapshot(session.id) : { ok: true, workspaceId: session.id.padStart(32, '0'), revision: 1, paired: false, sessionId: session.id, projects: [], settings: { railOpen: false }, active: { projectId: null, missionId: null }, projectLimit: 256 });
    if (path === '/v1/workspace/claim' && req.method === 'POST') {
      if (!session.joined) return json(200, { ok: true, claimed: [], conflicts: projects.map(item => ({ projectId: item.projectId, reason: 'PROJECT_WORKSPACE_CONFLICT' })), workspaceId: session.id.padStart(32, '0'), revision: 1, paired: false, projects: [], active: { projectId: null, missionId: null }, projectLimit: 256 });
      return json(200, { claimed: projects.map(item => item.projectId), conflicts: [], ...snapshot(session.id) });
    }
    if (path === '/v1/workspace/active' && req.method === 'PUT') {
      const input = JSON.parse(body || '{}');
      if (input.projectId !== active.projectId || (input.missionId || null) !== (active.missionId || null)) {
        active = { projectId: input.projectId, missionId: input.missionId || null, updatedAt: new Date().toISOString() };
        revision += 1;
      }
      return json(200, snapshot(session.id));
    }
    if (path === '/v1/workspace/devices' && req.method === 'GET') {
      return json(200, {
        ok: true,
        sessionId: session.id,
        devices: [...sessions.values()].filter(item => !item.revoked).map(item => ({
          sessionId: item.id, createdAt: active.updatedAt, lastSeenAt: active.updatedAt, current: item.id === session.id
        }))
      });
    }
    if (path === '/v1/workspace/devices/revoke' && req.method === 'POST') {
      const input = JSON.parse(body || '{}');
      for (const item of sessions.values()) if (item.id === input.sessionId) item.revoked = true;
      revision += 1;
      return json(200, { ok: true, revoked: true, current: input.sessionId === session.id });
    }
    if (path === '/v1/workspace/settings' && req.method === 'PUT') return json(200, snapshot(session.id));
    return json(404, { ok: false, error: 'OWNER_WORKSPACE_ROUTE_NOT_FOUND' });
  }
  const key = req.headers['x-nyaninja-project-key'];
  const project = path.split('/')[3];
  const expected = project === desktopProject ? desktopKey : project === phoneProject ? phoneKey : '';
  if (path.startsWith('/v1/projects/') && key !== expected) return json(401, { ok: false, error: 'PROJECT_ACCESS_DENIED' });
  if (path === '/api/chat' && req.method === 'POST') {
    const payload = JSON.parse(body || '{}');
    chatStarts.push(payload);
    if (liveOpen) return json(409, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE', message: 'NyaNinja arbetar redan i det här uppdraget.' });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: session\ndata: ' + JSON.stringify({ missionId: payload.missionId, seq: 1 }) + '\n\n');
    res.write('event: done\ndata: ' + JSON.stringify({ seq: 2, status: 'completed', missionId: payload.missionId, answer: 'Samma uppdrag fortsätter.' }) + '\n\n');
    return res.end();
  }
  if (path.endsWith('/missions') && req.method === 'GET') {
    const missionId = project === desktopProject ? sharedMission : 'mission-phone-1';
    const goal = project === desktopProject ? 'Bygg ett lugnt tornspel' : 'Telefonens eget utkast';
    return json(200, { ok: true, missions: [{ missionId, projectId: project, goal, updatedAt: active.updatedAt, state: 'executing', messageCount: messages.length }], backfillComplete: true });
  }
  const chatMatch = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/chat$/.exec(path);
  if (chatMatch && req.method === 'GET') {
    const missionId = decodeURIComponent(chatMatch[1]);
    if (project === phoneProject) {
      return json(200, { ok: true, mission: { missionId, state: 'executing', updatedAt: active.updatedAt }, messages: [
        { id: 'p1', role: 'user', content: 'Telefonens eget utkast' }
      ], activity: [], pendingRun: null });
    }
    return json(200, {
      ok: true,
      mission: { missionId, state: pendingRun ? 'executing' : 'completed', updatedAt: active.updatedAt },
      messages,
      activity: pendingRun ? [{ kind: 'status', tone: 'working', label: 'Bygger tornet' }] : [],
      pendingRun
    });
  }
  const liveMatch = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/live$/.exec(path);
  if (liveMatch && req.method === 'GET') {
    if (!liveOpen) return json(404, { ok: false, error: 'LIVE_RUN_NOT_FOUND' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-nyaninja-live-epoch': 'epoch-1' });
    res.write('event: status\ndata: ' + JSON.stringify({ seq: 1, phase: 'working', label: 'Bygger tornet' }) + '\n\n');
    const timer = setInterval(() => {
      if (!liveOpen) {
        clearInterval(timer);
        res.write('event: done\ndata: ' + JSON.stringify({ seq: 2, status: 'completed', missionId: sharedMission, answer: 'Tornet är klart efter återanslutning.' }) + '\n\n');
        res.end();
      }
    }, 200);
    req.on('close', () => clearInterval(timer));
    return;
  }
  if (path.endsWith('/games')) return json(200, { ok: true, workspaceRevision: 1, games: [] });
  if (path.includes('/memory')) return json(200, { ok: true, records: [] });
  return json(404, { ok: false });
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const base = 'http://127.0.0.1:' + server.address().port + '/';

const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
const browser = await chromium.launch({ headless: true, executablePath: process.env.STUDIO_SMOKE_CHROME || undefined });

async function openDevice(viewport, seed) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 700, isMobile: viewport.width < 700 });
  await context.addInitScript(seed => {
    if (window !== window.top) return;
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.clear();
    localStorage.setItem('nyaninja.project.v1', seed.projectId);
    localStorage.setItem('nyaninja.project-key.v1:' + seed.projectId, seed.projectKey);
    localStorage.setItem('nyaninja.projects.v1', JSON.stringify([{ id: seed.projectId, title: seed.title, createdAt: Date.now() }]));
    if (seed.missionId) {
      localStorage.setItem('nyaninja.mission.v1:' + seed.projectId, seed.missionId);
      localStorage.setItem('nyaninja.mission.v1:' + seed.projectId + ':confirmed', seed.missionId);
    }
  }, seed);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + (seed.missionId ? '?mission=' + encodeURIComponent(seed.missionId) : ''), { waitUntil: 'load' });
  return { context, page, errors };
}

const desktop = await openDevice({ width: 1280, height: 800 }, {
  projectId: desktopProject, projectKey: desktopKey, title: 'Datorspel', missionId: sharedMission
});
await desktop.page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Tornet står i journalen.'));
check('the computer opens the shared conversation', true);

const phone = await openDevice({ width: 390, height: 844 }, {
  projectId: phoneProject, projectKey: phoneKey, title: 'Telefonspel', missionId: 'mission-phone-1'
});
check('the phone retains its own selected project on startup', await phone.page.evaluate(id => localStorage.getItem('nyaninja.project.v1') === id, phoneProject));
await phone.page.waitForFunction(id => Boolean(localStorage.getItem('nyaninja.project-key.v1:' + id)), desktopProject, { timeout: 10000 });
// The shared link can arrive before that key is stored. The page must still open it.
await phone.page.evaluate(id => localStorage.removeItem('nyaninja.project-key.v1:' + id), desktopProject);
await phone.page.goto(base + '?projectId=' + desktopProject + '&mission=' + encodeURIComponent(sharedMission), { waitUntil: 'load' });
try {
  await phone.page.waitForFunction(projectId => localStorage.getItem('nyaninja.project.v1') === projectId && document.querySelector('#chatLog')?.textContent.includes('Tornet står i journalen.'), desktopProject, { timeout: 15000 });
} catch (error) {
  const state = await phone.page.evaluate(id => ({
    project: localStorage.getItem('nyaninja.project.v1'),
    desktopKey: Boolean(localStorage.getItem('nyaninja.project-key.v1:' + id)),
    chat: document.querySelector('#chatLog')?.textContent.slice(0, 160) || ''
  }), desktopProject);
  throw new Error('shared conversation did not open: ' + JSON.stringify(state), { cause: error });
}
check('the phone explicitly opens the shared computer conversation', true);
check('the phone keeps its earlier local project in the list', await phone.page.evaluate(id => JSON.parse(localStorage.getItem('nyaninja.projects.v1') || '[]').some(item => item.id === id), phoneProject));
await phone.page.screenshot({ path: resolve(OUTPUT, 'phone-shared-mission.png') });

messages = [...messages, { id: 'a2', role: 'assistant', content: 'Andra enheten ser samma svar.', status: 'completed' }];
active = { ...active, updatedAt: new Date().toISOString() };
revision += 1;
await phone.page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Andra enheten ser samma svar.'), null, { timeout: 10000 });
check('an idle phone picks up the later shared message', true);

liveOpen = true;
pendingRun = { status: 'resume', runId: 'run-live-1', message: 'Bygg ett lugnt tornspel' };
revision += 1;
const startsBefore = chatStarts.length;
await phone.page.waitForFunction(() => document.querySelector('#commandForm')?.classList.contains('busy'), null, { timeout: 10000 });
check('the phone follows the live run already in progress', chatStarts.length === startsBefore);
check('the phone composer stays locked while the shared run is live', await phone.page.locator('#commandInput').isDisabled());
const concurrent = await phone.page.evaluate(async ({ projectId, missionId, key }) => {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': key },
    body: JSON.stringify({ message: 'Byt färg på tornet', history: [], stream: true, projectId, missionId, clientMessageId: 'concurrent-phone-message-1' })
  });
  return { status: response.status, body: await response.json() };
}, { projectId: desktopProject, missionId: sharedMission, key: desktopKey });
check('a second message does not start another run', concurrent.status === 409 && concurrent.body?.error === 'MISSION_RUN_ALREADY_ACTIVE' && chatStarts.length === startsBefore + 1, JSON.stringify(concurrent));

await phone.context.setOffline(true);
await phone.context.setOffline(false);
await phone.page.evaluate(() => window.dispatchEvent(new Event('online')));
liveOpen = false;
pendingRun = null;
messages = [...messages, { id: 'a3', role: 'assistant', content: 'Tornet är klart efter återanslutning.', status: 'completed' }];
revision += 1;
await phone.page.reload({ waitUntil: 'load' });
await phone.page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Tornet är klart efter återanslutning.'), null, { timeout: 15000 });
check('after reconnect the phone still shows the same conversation', true);

if (await desktop.page.locator('#studioRail').evaluate(node => node.hidden)) await desktop.page.click('#studioMenuToggle');
await desktop.page.click('#workspaceSyncToggle');
await desktop.page.waitForSelector('#workspaceDeviceList .workspace-sync-device');
const phoneSession = [...sessions.entries()].find(([, item]) => !item.revoked && item.id !== '0000000000000001');
await desktop.page.locator('#workspaceDeviceList .workspace-sync-device').filter({ hasText: 'Annan session' }).locator('button').click();
await desktop.page.waitForFunction(() => document.querySelector('#workspaceSyncStatus')?.textContent.includes('frånkopplad'));
check('the computer can disconnect the other device', Boolean(phoneSession) && [...sessions.values()].some(item => item.revoked));
await phone.page.reload({ waitUntil: 'load' });
await phone.page.waitForTimeout(500);
const phoneWorkspace = await phone.page.evaluate(async () => {
  const response = await fetch('/v1/workspace', { credentials: 'same-origin', cache: 'no-store' });
  return response.json();
});
check('the disconnected phone can no longer read the shared workspace', !(phoneWorkspace.projects || []).some(item => item.projectId === desktopProject), JSON.stringify(phoneWorkspace.projects || []));
check('disconnecting does not erase the phone project list', await phone.page.evaluate(id => JSON.parse(localStorage.getItem('nyaninja.projects.v1') || '[]').some(item => item.id === id), phoneProject));
await desktop.page.screenshot({ path: resolve(OUTPUT, 'desktop-devices.png') });

check('desktop page errors stay empty', desktop.errors.length === 0, desktop.errors.join(' | '));
check('phone page errors stay empty', phone.errors.filter(message => !/localStorage/i.test(message)).length === 0, phone.errors.join(' | '));

await browser.close();
server.close();
if (failures.length) {
  console.error('FAILED ' + failures.join(', '));
  process.exit(1);
}
console.log('studio workspace continuity smoke passed');
