// Studio chat state smoke: serves the real Studio files with a scripted /api/chat and project
// journal, then checks the states a person sees: a dropped connection recovered into the same
// bubble, rendered Markdown with safe links, an honest "waiting for approval" state with a
// Swedish approval card, and a new message closing (and declining) an open approval.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-chat-state');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };
const digest = 'b'.repeat(64);
const permitId = 'permit_abcdefghijklmnop';
const log = [];
let scenario = 'drop';
let chatCalls = 0, historyCalls = 0;
const ANSWER = '## Resultat\n\nWikipedia anger **8 849 meter**. Läs mer på [Wikipedia](https://sv.wikipedia.org/wiki/Mount_Everest).\n\n- Första punkten\n- Andra med `kod`\n\n| Källa | Värde |\n| --- | --- |\n| Wikipedia | 8 849 m |\n\n[farlig](javascript:alert(1)) och [Merkurius](https://sv.wikipedia.org/wiki/Merkurius_(planet))';

function sse(res, events, { close = true, dropAfter = false } = {}) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  let seq = 0;
  for (const [event, data] of events) res.write('event: ' + event + '\ndata: ' + JSON.stringify({ ...data, seq: ++seq }) + '\n\n');
  if (dropAfter) return setTimeout(() => res.socket.destroy(), 50);
  if (close) res.end();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  let body = '';
  for await (const chunk of req) body += chunk;
  if (path === '/api/chat') {
    chatCalls++;
    const payload = JSON.parse(body || '{}');
    log.push('chat:' + chatCalls + ':' + payload.message);
    if (scenario === 'drop') {
      if (chatCalls === 1) return sse(res, [['session', { missionId: 'm-drop' }], ['status', { phase: 'tool', toolName: 'web_search', label: 'Söker på webben' }], ['delta', { text: 'Halvvägs…' }]], { dropAfter: true });
      return sse(res, [['error', { error: 'AGENT_RUN_FAILED', message: 'busy', diagnostic: { message: 'MISSION_RUN_ALREADY_ACTIVE' } }]]);
    }
    if (scenario === 'approval') {
      return sse(res, [['session', { missionId: 'm-appr' }], ['status', { phase: 'tool', toolName: 'browser_act', label: 'Arbetar i webbläsaren' }],
        ['approval_required', { permitId, actionDigest: digest, summary: 'Klicka på button "Submit order" på httpbin.org', toolName: 'browser_act' }],
        ['done', { status: 'awaiting_approval', answer: 'Formuläret är ifyllt. Jag skickar det **inte** förrän du godkänner.', missionId: 'm-appr' }]], { close: false });
    }
    if (scenario === 'followup') {
      return sse(res, [['done', { status: 'completed', answer: 'Okej, jag lät bli.', missionId: 'm-appr' }]]);
    }
  }
  if (path.startsWith('/v1/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (path.endsWith('/games')) return res.end(JSON.stringify({ ok: true, games: [] }));
    if (path.endsWith('/missions')) return res.end(JSON.stringify({ ok: true, missions: [] }));
    if (path.endsWith('/chat')) {
      historyCalls++;
      const q = 'Hur hög är Mount Everest enligt Wikipedia?';
      const messages = [{ role: 'user', content: 'Tidigare fråga' }, { role: 'assistant', content: 'Tidigare svar' }, { role: 'user', content: q }];
      if (historyCalls >= 4) messages.push({ role: 'assistant', content: ANSWER, status: 'completed' });
      return res.end(JSON.stringify({ ok: true, messages, activity: [], pendingRun: historyCalls < 4 ? { status: 'resume', runId: 'chat-1', message: q } : null }));
    }
    if (path.includes('/permits/')) {
      if (path.endsWith('/deny')) { log.push('deny'); return res.end(JSON.stringify({ ok: true, permit: { status: 'denied', actionDigest: digest } })); }
      return res.end(JSON.stringify({ ok: true, permit: { status: 'pending', actionDigest: digest, action: { kind: 'browser.act', page: 'https://httpbin.org/forms/post', action: { type: 'click' }, target: { role: 'button', name: 'Submit order', formAction: 'https://httpbin.org/post', formMethod: 'post' } } } }));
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
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('dialog', d => { errors.push('dialog:' + d.message()); d.dismiss(); });
await page.goto(base, { waitUntil: 'load' });
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
const send = async text => { await page.fill('#commandInput', text); await page.press('#commandInput', 'Enter'); };

// 1. Dropped connection: the answer lands in the same bubble, composer stays locked meanwhile.
await send('Hur hög är Mount Everest enligt Wikipedia?');
await page.waitForTimeout(1500);
const during = await page.evaluate(() => ({ locked: document.querySelector('#commandInput').disabled, status: document.querySelector('.chat-message.assistant:last-child .message-status')?.textContent, cancel: !document.querySelector('#cancelRun').hidden }));
check('composer locked during recovery', during.locked, during.status);
check('cancel stays available during recovery', during.cancel);
await page.waitForFunction(() => document.querySelector('.chat-message.assistant:last-child .message-body.markdown'), null, { timeout: 30000 });
const after = await page.evaluate(() => {
  const bubbles = [...document.querySelectorAll('.chat-message')].map(m => m.classList.contains('user') ? 'U' : 'A').join('');
  const body = document.querySelector('.chat-message.assistant:last-child .message-body');
  return { bubbles, strong: body.querySelector('strong')?.textContent, links: [...body.querySelectorAll('a')].map(a => a.href), table: !!body.querySelector('table'), list: body.querySelectorAll('li').length, h: body.querySelector('h4')?.textContent,
    locked: document.querySelector('#commandInput').disabled, cancelHidden: document.querySelector('#cancelRun').hidden, status: document.querySelector('.chat-message.assistant:last-child .message-status').textContent, html: body.innerHTML.includes('javascript:') };
});
check('one user + one assistant bubble', after.bubbles === 'UA', after.bubbles);
check('markdown bold rendered', after.strong === '8 849 meter');
check('http link clickable, javascript link dropped', after.links.length === 2 && after.links[1].endsWith('Merkurius_(planet)') && !after.html, JSON.stringify(after.links));
check('table and list rendered', after.table && after.list === 2);
check('heading rendered', after.h === 'Resultat', after.h);
check('composer unlocked after answer', !after.locked && after.cancelHidden, after.status);
check('re-stream attempted while run active, not duplicated', chatCalls >= 2 && chatCalls <= 3, 'chat calls ' + chatCalls);
await page.screenshot({ path: resolve(OUTPUT, 'recovered.png') });

// 2. Approval: honest waiting state, Swedish card, Avvisa, done releases UI even if server keeps the stream open.
scenario = 'approval';
await page.evaluate(() => startNewMission());
await send('Fyll i beställningen på httpbin och skicka den');
await page.waitForSelector('.approval-card[data-state="pending"]', { timeout: 10000 });
const appr = await page.evaluate(() => {
  const card = document.querySelector('.approval-card');
  return { title: document.querySelector('#runProgressTitle').textContent, estimate: document.querySelector('#runEstimate').textContent,
    heading: card.querySelector('strong').textContent, summary: card.querySelector('.approval-summary').textContent,
    technicalOpen: card.querySelector('details').open, deny: [...card.querySelectorAll('button')].map(b => b.textContent + (b.disabled ? '(off)' : '')),
    locked: document.querySelector('#commandInput').disabled, cancelHidden: document.querySelector('#cancelRun').hidden, send: document.querySelector('.send').textContent.trim(),
    steps: [...document.querySelectorAll('[data-run-step]')].map(li => li.textContent + ':' + (li.dataset.state || '')).join(' | '), placeholder: document.querySelector('#commandInput').placeholder };
});
check('progress says waiting for approval', appr.title === 'Väntar på ditt godkännande', appr.title + ' / ' + appr.estimate);
check('steps never show the game wording', !/spelet/i.test(appr.steps), appr.steps);
check('card heading in Swedish', appr.heading === 'Behöver ditt godkännande');
check('plain description of the click', /Klicka på knappen ”Submit order” på httpbin\.org\/forms\/post/.test(appr.summary) && /skickar formuläret/.test(appr.summary), appr.summary);
check('JSON folded away', !appr.technicalOpen);
check('Godkänn and Avvisa enabled', appr.deny.join(',') === 'Godkänn,Avvisa', appr.deny.join(','));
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
const oldTurn = await page.evaluate(() => document.querySelector('.approval-card').closest('.chat-message').querySelector('.message-status').textContent);
check('old turn no longer claims to wait', oldTurn === 'INTE UTFÖRT', oldTurn);
await page.screenshot({ path: resolve(OUTPUT, 'superseded.png') });

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close(); server.close();
console.log(failures.length ? 'FAILED ' + failures.length : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
