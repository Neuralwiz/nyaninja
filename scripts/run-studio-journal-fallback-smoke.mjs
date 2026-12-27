// Studio journal fallback smoke: cut the live SSE stream and prove the real
// Chromium UI shows later server progress from the Mission journal within 15 s.
// Recovery may only GET the same mission; it must never POST chat, resume or continue.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-journal-fallback');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };

const projectHint = { projectId: null, missionId: null };
const posts = [];
const gets = [];
let chatCalls = 0;
let journalReads = 0;
let sseCutAt = 0;
const startedAt = Date.now();

function activityItem(index, kind, label, toolName, occurredAt) {
  return {
    id: 'journal-' + index,
    seq: index + 2,
    index,
    kind,
    label,
    tone: 'working',
    occurredAt,
    details: { toolName, step: index }
  };
}

const journal = {
  messages: [{ role: 'user', content: 'Spara patchen och kör testerna.' }],
  pendingRun: { status: 'resume', runId: 'run-journal', message: 'Spara patchen och kör testerna.', live: true },
  activity: [
    activityItem(1, 'agent.model_started', 'Grok analyserar nästa steg', null, new Date(startedAt).toISOString())
  ]
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  let body = '';
  for await (const chunk of req) body += chunk;
  if (req.method === 'POST') posts.push({ path, body });
  if (req.method === 'GET') gets.push(path + url.search);

  if (path === '/api/chat' && req.method === 'POST') {
    chatCalls++;
    const payload = JSON.parse(body || '{}');
    projectHint.projectId = payload.projectId;
    projectHint.missionId = payload.missionId;
    journal.messages = [{ role: 'user', content: payload.message || 'Spara patchen och kör testerna.' }];
    journal.pendingRun.message = journal.messages[0].content;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-nyaninja-live-epoch': 'journal-fallback-epoch' });
    res.write('event: session\ndata: ' + JSON.stringify({ missionId: payload.missionId, seq: 1 }) + '\n\n');
    res.write('event: status\ndata: ' + JSON.stringify({ phase: 'model_started', label: 'Tänker', seq: 2, occurredAt: new Date().toISOString() }) + '\n\n');
    sseCutAt = Date.now();
    setTimeout(() => { try { res.socket.destroy(); } catch {} }, 40);
    return;
  }

  if (path.startsWith('/v1/')) {
    if (path.endsWith('/live')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'LIVE_RUN_NOT_FOUND' }));
    }
    if (path.endsWith('/chat')) {
      journalReads++;
      if (sseCutAt && Date.now() - sseCutAt >= 400 && journal.activity.length < 3) {
        journal.activity.push(activityItem(2, 'agent.tool_started', 'Skriver src/patch.js', 'workspace_write_file', new Date().toISOString()));
        journal.activity.push(activityItem(3, 'workspace.write_completed', 'Patch sparad', 'product_source_save_patch', new Date().toISOString()));
      }
      const afterSeq = Number(url.searchParams.get('afterSeq') || 0);
      const afterIndex = Number(url.searchParams.get('afterIndex') || 0);
      const limit = Number(url.searchParams.get('limit') || 120);
      const rows = journal.activity.filter(item => item.seq > afterSeq || (item.seq === afterSeq && item.index > afterIndex));
      const page = rows.slice(0, Number.isSafeInteger(limit) && limit > 0 ? limit : 120);
      const last = page.at(-1) || null;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({
        ok: true,
        mission: { missionId: projectHint.missionId, state: 'executing', updatedAt: new Date().toISOString() },
        messages: journal.messages,
        activity: url.searchParams.has('afterSeq') ? page : journal.activity,
        activityCursor: {
          afterSeq, afterIndex,
          nextAfterSeq: last?.seq ?? afterSeq,
          nextAfterIndex: last?.index ?? afterIndex,
          nextAfterId: last?.id ?? null,
          hasMore: rows.length > page.length,
          total: journal.activity.length
        },
        pendingRun: journal.pendingRun
      }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (path.endsWith('/games')) return res.end(JSON.stringify({ ok: true, games: [] }));
    if (path.endsWith('/missions')) return res.end(JSON.stringify({ ok: true, missions: [] }));
    return res.end(JSON.stringify({ ok: false }));
  }

  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    const content = await readFile(resolve(STUDIO, file));
    res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream' });
    res.end(content);
  } catch { res.writeHead(404).end(); }
});

await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : { args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const failures = [];
const check = (name, ok, detail = '') => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== '' && detail != null ? ' · ' + detail : ''));
  if (!ok) failures.push(name);
};

await page.goto(base, { waitUntil: 'load' });
await page.fill('#commandInput', 'Spara patchen och kör testerna.');
await page.press('#commandInput', 'Enter');
const cutAt = Date.now();
try {
  await page.waitForFunction(() => {
    const text = (document.querySelector('.chat-message.assistant:last-child')?.innerText || '') +
      (document.querySelector('#headerOperatorState')?.textContent || '');
    return /workspace_write_file|Skriver src\/patch\.js|Skriver kod|Patch sparad|product_source_save_patch|Verktyg körs/.test(text);
  }, null, { timeout: 15_000 });
} catch (error) {
  const diagnostic = await page.evaluate(() => ({
    label: document.querySelector('.chat-message.assistant:last-child .turn-label')?.textContent || '',
    meta: document.querySelector('.chat-message.assistant:last-child .turn-meta')?.textContent || '',
    steps: [...document.querySelectorAll('.turn-step-label')].map(node => node.textContent),
    header: document.querySelector('#headerOperatorState')?.textContent || '',
    body: document.querySelector('.chat-message.assistant:last-child')?.innerText || ''
  }));
  console.error('JOURNAL_FALLBACK_DIAGNOSTIC', JSON.stringify({ diagnostic, chatCalls, journalReads, posts, gets }));
  throw error;
}

const seen = await page.evaluate(() => ({
  label: document.querySelector('.chat-message.assistant:last-child .turn-label')?.textContent || '',
  meta: document.querySelector('.chat-message.assistant:last-child .turn-meta')?.textContent || '',
  steps: [...document.querySelectorAll('.turn-step-label')].map(node => node.textContent),
  header: document.querySelector('#headerOperatorState')?.textContent || '',
  text: document.querySelector('.chat-message.assistant:last-child')?.innerText || ''
}));
const elapsed = Date.now() - cutAt;
await page.screenshot({ path: resolve(OUTPUT, 'journal-fallback.png') });

check('SSE was cut after the first live events', sseCutAt > 0 && chatCalls === 1, 'chatCalls=' + chatCalls);
check('Studio showed journal progress within 15 s of the SSE cut', elapsed <= 15_000, elapsed + ' ms · ' + seen.label);
check('the UI names the later server tool or patch step',
  /workspace_write_file|Skriver src\/patch\.js|Skriver kod|Patch sparad|product_source_save_patch|Verktyg körs/.test(seen.label + seen.meta + seen.steps.join(' ') + seen.text),
  JSON.stringify(seen));
check('recovery used read-only journal GETs', journalReads > 0 && gets.some(path => path.includes('/chat')), 'journalReads=' + journalReads);
check('recovery never POSTed chat, resume or continue',
  posts.filter(item => item.path === '/api/chat').length === 1 &&
  !posts.some(item => /resume|continue|continuation/.test(item.path)),
  JSON.stringify(posts.map(item => item.path)));

await browser.close();
server.close();
if (failures.length) {
  console.error('FAILED ' + failures.length + ': ' + failures.join(', '));
  process.exit(1);
}
console.log('PASS studio journal fallback smoke');
