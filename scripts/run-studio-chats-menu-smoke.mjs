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
const deletes = [], chats = [], memoryCalls = [];
let memory = [
  { id: 'mem_aaaaaaaaaaaa', kind: 'style', text: 'Mörk lyktnatt med guldaccenter', by: 'owner', pinned: true, status: 'active', updatedAt: iso(10) },
  { id: 'mem_bbbbbbbbbbbb', kind: 'lesson', text: 'Mobilknappar under 44 px missades i speltestet', by: 'agent', pinned: false, status: 'active', updatedAt: iso(5) }
];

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
    chats.push({ missionId: payload.missionId, message: payload.message, projectId: payload.projectId,
      authorized: key === (payload.projectId === projectA ? keyA : keyB), historyLength: payload.history?.length });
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
  const memoryMatch = /^\/v1\/projects\/[^/]+\/memory(?:\/(mem_[a-z0-9]{12}))?(\/pin)?$/.exec(path);
  if (memoryMatch) {
    memoryCalls.push(req.method + ' ' + path.split('/memory')[1]);
    if (req.method === 'GET') return json(200, { ok: true, records: memory });
    if (req.method === 'POST' && !memoryMatch[1]) {
      const input = JSON.parse(body || '{}');
      if (/token:/i.test(input.text)) return json(400, { ok: false, error: 'PROJECT_MEMORY_SECRET_REFUSED' });
      const record = { id: 'mem_cccccccccccc', kind: input.kind, text: input.text, by: 'owner', pinned: false, status: 'active', updatedAt: new Date().toISOString() };
      memory = [record, ...memory];
      return json(201, { ok: true, created: true, record });
    }
    if (req.method === 'DELETE') { memory = memory.filter(item => item.id !== memoryMatch[1]); return json(200, { ok: true, forgotten: true }); }
  }
  if (path.endsWith('/games')) return json(200, { ok: true, workspaceRevision: 11,
    games: project === projectB ? [{ gameId: 'current-workspace', title: 'Askkvakt', entrypoint: 'index.html',
      launchable: true, revision: 11 }] : [] });
  return json(404, { ok: false });
});
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const base = 'http://127.0.0.1:' + server.address().port + '/';

const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
const browser = await chromium.launch({ headless: true, executablePath: process.env.STUDIO_SMOKE_CHROME || undefined });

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
  await page.goto(base + (mission ? '?mission=' + encodeURIComponent(mission) : ''), { waitUntil: 'load' });
  return { context, page, errors };
}
const rows = page => page.$$eval('#missionLibraryList .rail-chat', items => items.map(item => ({ id: item.dataset.missionId, title: item.querySelector('.rail-chat-title')?.textContent, current: item.getAttribute('aria-current') === 'true' })));
const openMenu = async page => {
  if (await page.locator('#studioRail').evaluate(node => node.hidden)) await page.click('#studioMenuToggle');
  await page.waitForSelector('#missionLibraryList .rail-chat');
};

// Desktop: all accessible conversations share a single docked history.
{
  missions = journal();
  const { context, page, errors } = await open({ width: 1440, height: 900 });
  await openMenu(page);
  await page.waitForSelector('#missionLibraryList [data-mission-id="m-platform"]');
  const list = await rows(page);
  check('the history lists every conversation across projects, newest first', list.map(item => item.id).join() === 'm-slot,m-busy,m-platform,m-cafe', list.map(item => item.id).join());
  check('the open conversation is marked', list[0].current === true);
  check('the chat header names the open conversation', (await page.textContent('#chatTitle')) === 'Bygg ett slotspel med lyktor och free spins');
  check('the project is named once, in the header; the menu lists its chats', (await page.textContent('#projectTitle')) === 'Lantern Tide' && (await page.textContent('#railCurrentTitle')) === 'Chattar');
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-menu.png') });

  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-cafe"] .rail-chat-open');
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Svar i m-cafe.'));
  check('opening a conversation shows its transcript', true);
  check('the header follows the opened conversation', (await page.textContent('#chatTitle')) === 'Landningssida för ett kafé');
  await page.fill('#commandInput', 'Behåll mitt utkast');
  page.once('dialog', dialog => dialog.dismiss());
  await page.click('#newMissionButton');
  check('canceling a new chat preserves both draft and active transcript',
    (await page.inputValue('#commandInput')) === 'Behåll mitt utkast' && (await page.textContent('#chatLog')).includes('Svar i m-cafe.'));
  await page.fill('#commandInput', 'Lägg till en meny');
  await page.press('#commandInput', 'Enter');
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Fortsätter i samma chatt.'));
  check('a new message continues the same conversation', chats.at(-1)?.missionId === 'm-cafe', JSON.stringify(chats.at(-1)));

  check('desktop history stays docked after opening a conversation', await page.isVisible('#studioRail'));
  await openMenu(page);
  // Delete a conversation that is not open.
  const beforeCancel = await rows(page);
  await page.hover('#missionLibraryList .rail-chat[data-mission-id="m-slot"]');
  await page.click('#missionLibraryList .rail-chat[data-mission-id="m-slot"] .rail-chat-delete');
  check('delete asks first and says it cannot be undone', (await page.textContent('.rail-confirm-text')) === 'Radera för alltid?');
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-confirm.png') });
  await page.click('.rail-confirm-no');
  check('Avbryt deletes nothing', deletes.length === 0 && JSON.stringify(await rows(page)) === JSON.stringify(beforeCancel));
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
  await openMenu(page);
  await page.waitForSelector('#missionLibraryList [data-mission-id="m-platform"]');
  check('after a reload the deleted conversations stay gone', (await rows(page)).map(item => item.id).join() === 'm-busy,m-platform');

  // Another project's conversation.
  await page.click('#viewProjects');
  await page.click('.rail-project-head');
  await page.waitForSelector('.rail-project .rail-chat[data-mission-id="m-platform"]');
  check('other projects list their own conversations', true);
  await page.click('#viewChats');
  await page.fill('#missionLibrarySearch', 'två banor');
  check('search finds the chat across projects exactly once', (await rows(page)).map(item => item.id).join() === 'm-platform');
  await page.press('#missionLibrarySearch', 'Enter');
  await page.waitForFunction(projectB => localStorage.getItem('nyaninja.project.v1') === projectB, projectB);
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Svar i m-platform.'));
  check('opening it switches project and continues that conversation', (await page.textContent('#projectTitle')) === 'Hoppa högt');
  // Projektminne: open the temporary drawer only when its tools are needed.
  await openMenu(page);
  await page.click('.rail-tools > summary');
  await page.click('#memoryToggle');
  await page.waitForSelector('#memoryList .memory-item');
  const groups = await page.$$eval('#memoryList .memory-group', items => items.map(group => group.querySelector('h3').textContent + ':' + group.querySelectorAll('.memory-item').length));
  check('memory is grouped by kind', groups.join() === 'Stil:1,Lärdom:1', groups.join());
  check('the owner\'s own records are marked as theirs', (await page.textContent('#memoryList .memory-item[data-by="owner"] .memory-meta')).startsWith('Du'));
  await page.fill('#memoryText', 'token: abc123456789');
  await page.click('#memoryForm .memory-save');
  await page.waitForFunction(() => /hemlighet/.test(document.querySelector('#memoryStatus').textContent));
  check('a secret is refused with a plain reason', true);
  await page.fill('#memoryText', 'Svara alltid kort och på svenska');
  await page.selectOption('#memoryKind', 'preference');
  await page.click('#memoryForm .memory-save');
  await page.waitForFunction(() => [...document.querySelectorAll('#memoryList .memory-item p')].some(p => p.textContent === 'Svara alltid kort och på svenska'));
  check('adding a memory saves it as the owner\'s preference', memoryCalls.includes('POST '), memoryCalls.join());
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-memory.png') });
  const lesson = '#memoryList .memory-item[data-by="agent"]';
  await page.hover(lesson);
  await page.click(lesson + ' .memory-forget');
  check('forgetting asks once', (await page.textContent(lesson + ' .memory-forget')) === 'Glöm för alltid?');
  await page.click(lesson + ' .memory-forget');
  await page.waitForFunction(() => !document.querySelector('#memoryList .memory-item[data-by="agent"]'));
  check('Glöm deletes the record on the server', memoryCalls.includes('DELETE /mem_bbbbbbbbbbbb'), memoryCalls.join());
  await page.keyboard.press('Escape');
  check('Escape closes the memory panel', await page.locator('#memoryPanel').evaluate(node => node.hidden));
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
  check('…and shows the conversation, not Studio', await page.locator('#chatLog').isVisible() && !(await page.locator('#studio').evaluate(node => node.classList.contains('studio-open'))));
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished' || animation.effect?.getTiming().iterations === Infinity));
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUTPUT, 'phone-open-chat.png') });
  await page.tap('#quickChat');
  check('phone creates an empty conversation without opening the drawer',
    await page.isHidden('#studioRail') && !(await page.textContent('#chatLog')).trim() && !(new URL(page.url())).searchParams.has('mission'));
  check('no page errors (phone)' , errors.length === 0, errors.join(' | '));
  await context.close();
}

// The owner starts on an unrelated project. Only a verified target can receive the prompt.
{
  const { context, page, errors } = await open({ width: 1440, height: 900 }, { mission: null });
  const prompt = 'Fortsätt utveckla och förbättra Askkvakt-spelet.';
  const before = chats.length;
  const names = async (first, second) => page.evaluate(([first, second, a, b]) => {
    localStorage.setItem('nyaninja.projects.v1', JSON.stringify([{ id: a, title: first }, { id: b, title: second }]));
  }, [first, second, projectA, projectB]);
  const send = async () => { await page.fill('#commandInput', prompt); await page.press('#commandInput', 'Enter'); };
  await names('Askkvakt', 'Askkvakt');
  await send();
  await page.waitForFunction(() => /Flera projekt/.test(document.querySelector('#toast').textContent));
  check('an ambiguous game name never starts a chat', chats.length === before && await page.inputValue('#commandInput') === prompt);
  await names('Askkvakt', 'Annat spel');
  await send();
  await page.waitForFunction(() => /bekräfta spelets/.test(document.querySelector('#toast').textContent));
  check('a matching local title with no current game never starts a chat', chats.length === before);
  await names('Lantern Tide', 'Askkvakt');
  await page.evaluate(id => localStorage.removeItem('nyaninja.project-key.v1:' + id), projectB);
  await send();
  await page.waitForFunction(() => /åtkomstnyckel saknas/.test(document.querySelector('#toast').textContent));
  check('missing access cannot send to the active or target project', chats.length === before);
  await page.evaluate(([id, key]) => localStorage.setItem('nyaninja.project-key.v1:' + id, key), [projectB, keyB]);
  await send();
  await page.waitForFunction(() => document.querySelector('#chatLog')?.textContent.includes('Fortsätter i samma chatt.'));
  const sent = chats.at(-1);
  check('a named continuation reaches only the existing authenticated target project',
    chats.length === before + 1 && sent.projectId === projectB && sent.message === prompt &&
    sent.authorized && sent.historyLength === 0 && await page.textContent('#projectTitle') === 'Askkvakt', JSON.stringify(sent));
  await page.reload({ waitUntil: 'load' });
  check('the one-shot continuation is consumed', await page.evaluate(() => !sessionStorage.getItem('nyaninja.new-project-draft.v1')) && chats.length === before + 1);
  check('named game continuation has no page errors', errors.length === 0, errors.join(' | '));
  await context.close();
}

await browser.close(); server.close();
console.log(failures.length ? 'FAILED ' + failures.length : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
