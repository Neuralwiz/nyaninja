// Studio chats menu smoke: serves the real Studio files with a scripted project journal and checks
// what a person does with the menu — sees every conversation of the project newest first, opens one
// and continues it in place, deletes one (the server receives a real DELETE and the row goes), deletes
// the open one (an empty new chat replaces it), is refused while a conversation is running, and opens
// a conversation of another project. Desktop docks the menu; the phone opens it as a drawer.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-chats-menu');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2' };
const projectA = 'a1'.repeat(16), projectB = 'b2'.repeat(16);
const keyA = 'c'.repeat(64), keyB = 'd'.repeat(64);
const iso = minutesAgo => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const journal = () => ({
  [projectA]: [
    { missionId: 'm-slot', goal: 'Bygg ett slotspel med lyktor och free spins', updatedAt: iso(3), state: 'executing' },
    { missionId: 'm-busy', goal: 'Speltesta mobilversionen', updatedAt: iso(30), state: 'executing' },
    { missionId: 'm-cafe', goal: 'Landningssida för ett kafé', updatedAt: iso(60 * 30), state: 'executing' }
  ],
  [projectB]: [{ missionId: 'm-platform', goal: 'Plattformare med två banor', updatedAt: iso(120), state: 'executing' }]
});
let missions = journal();
const deletes = [], chats = [];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  let body = '';
  for await (const chunk of req) body += chunk;
  if (!path.startsWith('/v1/') && !path.startsWith('/api/')) {
    const file = path === '/' ? 'index.html' : path.slice(1);
    try {
      const data = await readFile(resolve(STUDIO, file));
      res.writeHead(200, { 'content-type': types[file.split('.').pop()] || 'application/octet-stream' });
      return res.end(data);
    } catch { res.writeHead(404); return res.end(); }
  }
  const project = path.split('/')[3];
  const key = req.headers['x-nyaninja-project-key'];
  const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  if (path.startsWith('/v1/') && key !== (project === projectA ? keyA : keyB)) return json(401, { ok: false });
  if (path === '/api/chat') {
    const payload = JSON.parse(body || '{}');
    chats.push({ missionId: payload.missionId, message: payload.message });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: session\ndata: ' + JSON.stringify({ missionId: payload.missionId, seq: 1 }) + '\n\n');
    res.write('event: done\ndata: ' + JSON.stringify({ seq: 2, status: 'completed', missionId: payload.missionId, answer: 'Fortsätter i samma chatt.' }) + '\n\n');
    return res.end();
  }
  const missionMatch = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)(\/chat)?$/.exec(path);
  if (path.endsWith('/missions') && req.method === 'GET') {
    return json(200, { ok: true, missions: (missions[project] || []).map(item => ({ ...item, projectId: project, messageCount: 2 })), backfillComplete: true });
  }
  if (missionMatch && req.method === 'DELETE') {
    const id = decodeURIComponent(missionMatch[1]);
    deletes.push(project + ':' + id);
    if (id === 'm-busy') return json(409, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE' });
    missions[project] = (missions[project] || []).filter(item => item.missionId !== id);
    return json(200, { ok: true, missionId: id, erased: { events: 4 } });
  }
  if (missionMatch?.[2] && req.method === 'GET') {
    const id = decodeURIComponent(missionMatch[1]);
    const mission = (missions[project] || []).find(item => item.missionId === id);
    if (!mission) return json(404, { ok: false });
    return json(200, { ok: true, mission: { missionId: id, state: 'executing' }, activity: [], pendingRun: null, messages: [
      { role: 'user', content: mission.goal }, { role: 'assistant', content: 'Svar i ' + id + '.', status: 'completed' }] });
  }
  if (path.endsWith('/games')) return json(200, { ok: true, games: [] });
  return json(404, { ok: false });
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const base = 'http://127.0.0.1:' + server.address().port + '/';

const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
const browser = await chromium.launch({ headless: true });

async function open(viewport, { mission = 'm-slot' } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 700, isMobile: viewport.width < 700 });
  await context.addInitScript(({ projectA, projectB, keyA, keyB, mission }) => {
    if (window !== window.top) return;
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.clear();
    localStorage.setItem('nyaninja.project.v1', projectA);
    localStorage.setItem('nyaninja.project-key.v1:' + projectA, keyA);
    localStorage.setItem('nyaninja.project-key.v1:' + projectB, keyB);
    localStorage.setItem('nyaninja.projects.v1', JSON.stringify([{ id: projectA, title: 'Lantern Tide' }, { id: projectB, title: 'Hoppa högt' }]));
    if (mission) { localStorage.setItem('nyaninja.mission.v1:' + projectA, mission); localStorage.setItem('nyaninja.mission.v1:' + projectA + ':confirmed', mission); }
  }, { projectA, projectB, keyA, keyB, mission });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base, { waitUntil: 'load' });
  return { context, page, errors };
}
const rows = page => page.$$eval('#missionLibraryList .rail-chat', items => items.map(item => ({ id: item.dataset.missionId, title: item.querySelector('.rail-chat-title')?.textContent, current: item.getAttribute('aria-current') === 'true' })));

// Desktop: docked menu, open, continue, delete.
{
  missions = journal();
  const { context, page, errors } = await open({ width: 1440, height: 900 });
  await page.waitForSelector('#missionLibraryList .rail-chat');
  const list = await rows(page);
  check('the docked menu lists every conversation, newest first', list.map(item => item.id).join() === 'm-slot,m-busy,m-cafe', list.map(item => item.id).join());
  check('the open conversation is marked', list[0].current === true);
  check('the chat header names the open conversation', (await page.textContent('#chatTitle')) === 'Bygg ett slotspel med lyktor och free spins');
  check('the current project is the section heading', (await page.textContent('#railCurrentTitle')) === 'Lantern Tide');
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-menu.png') });

  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-cafe"] .rail-chat-open');
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Svar i m-cafe.'));
  check('opening a conversation shows its transcript', true);
  check('the header follows the opened conversation', (await page.textContent('#chatTitle')) === 'Landningssida för ett kafé');
  await page.fill('#commandInput', 'Lägg till en meny');
  await page.press('#commandInput', 'Enter');
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Fortsätter i samma chatt.'));
  check('a new message continues the same conversation', chats.at(-1)?.missionId === 'm-cafe', JSON.stringify(chats.at(-1)));

  // Delete a conversation that is not open.
  await page.hover('#missionLibraryList .rail-chat[data-mission-id="m-slot"]');
  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-slot"] .rail-chat-delete');
  check('delete asks first and says it cannot be undone', (await page.textContent('.rail-confirm-text')) === 'Radera för alltid?');
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-confirm.png') });
  await page.click('.rail-confirm-no');
  check('Avbryt deletes nothing', deletes.length === 0 && (await rows(page)).length === 3);
  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-slot"] .rail-chat-delete');
  await page.click('.rail-confirm-yes');
  await page.waitForFunction(() => !document.querySelector('#missionLibraryList .rail-chat[data-mission-id="m-slot"]'));
  check('Radera sends a real DELETE for exactly that conversation', deletes.at(-1) === projectA + ':m-slot', deletes.join());
  check('the open conversation is untouched', (await page.textContent('#chatTitle')) === 'Landningssida för ett kafé');

  // A running conversation is refused.
  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-busy"] .rail-chat-delete');
  await page.click('.rail-confirm-yes');
  await page.waitForFunction(() => /Stoppa den först/.test(document.querySelector('.rail-confirm-text')?.textContent || ''));
  check('a running conversation is not deleted and says why', (await rows(page)).some(item => item.id === 'm-busy'));
  await page.click('.rail-confirm-no');

  // Delete the open conversation: an empty new chat takes its place.
  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-cafe"] .rail-chat-delete');
  await page.click('.rail-confirm-yes');
  await page.waitForFunction(() => !document.querySelector('#missionLibraryList .rail-chat[data-mission-id="m-cafe"]'));
  check('deleting the open conversation clears the transcript', !(await page.isVisible('#chatLog')) || (await page.textContent('#chatLog')).trim() === '');
  check('…and starts an empty new chat', (await page.textContent('#chatTitle')) === 'Ny chatt');
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#missionLibraryList .rail-chat');
  check('after a reload the deleted conversations stay gone', (await rows(page)).map(item => item.id).join() === 'm-busy');

  // Another project's conversation.
  await page.click('.rail-project-head');
  await page.waitForSelector('.rail-project .rail-chat[data-mission-id="m-platform"]');
  check('other projects list their own conversations', true);
  await page.click('.rail-project .rail-chat[data-mission-id="m-platform"] .rail-chat-open');
  await page.waitForFunction(projectB => localStorage.getItem('nyaninja.project.v1') === projectB, projectB);
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Svar i m-platform.'));
  check('opening it switches project and continues that conversation', (await page.textContent('#projectTitle')) === 'Hoppa högt');
  check('no page errors (desktop)', errors.length === 0, errors.join(' | '));
  await context.close();
}

// Phone: the menu is a drawer that closes when a conversation is opened.
{
  missions = journal();
  const { context, page, errors } = await open({ width: 390, height: 844 });
  check('the phone menu starts closed', await page.locator('#studioRail').evaluate(node => node.hidden));
  await page.tap('#studioMenuToggle');
  await page.waitForSelector('#missionLibraryList .rail-chat');
  await page.waitForFunction(() => document.querySelector('#studioRail').getAnimations().every(animation => animation.playState === 'finished'));
  const box = await page.locator('#studioRail').boundingBox();
  check('the drawer fits the phone', box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  const deleteBox = await page.locator('#missionLibraryList .rail-chat-delete').first().boundingBox();
  check('delete is a 40 px touch target and visible without hover', deleteBox.width >= 40 && (await page.locator('#missionLibraryList .rail-chat-delete').first().evaluate(node => Number(getComputedStyle(node).opacity))) > .5);
  await page.screenshot({ path: resolve(OUTPUT, 'phone-drawer.png') });
  await page.tap('#missionLibraryList .rail-chat[data-mission-id="m-cafe"] .rail-chat-open');
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Svar i m-cafe.'));
  check('opening a conversation closes the drawer', await page.locator('#studioRail').evaluate(node => node.hidden));
  check('…and shows the conversation in the chat sheet', !(await page.locator('#operator').evaluate(node => node.classList.contains('mobile-collapsed'))));
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished' || animation.effect?.getTiming().iterations === Infinity));
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUTPUT, 'phone-open-chat.png') });
  check('no page errors (phone)', errors.length === 0, errors.join(' | '));
  await context.close();
}

await browser.close(); server.close();
console.log(failures.length ? 'FAILED ' + failures.length : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
