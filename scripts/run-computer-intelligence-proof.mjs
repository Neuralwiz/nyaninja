#!/usr/bin/env node
/**
 * Real-Chromium proof that computer observations, layout change, lost session,
 * failed actions and Mission working-set decisions stay on the existing path.
 *
 *   node scripts/run-computer-intelligence-proof.mjs [--chrome /usr/bin/google-chrome]
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createBrowserTools } from '../src/adapters/browser/browser-tools.mjs';
import { MAX_BROWSER_PROGRAM_CHARS } from '../src/adapters/browser/page-agent.mjs';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const chromePath = opt('chrome', ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)));
const out = path.resolve(opt('out', 'artifacts/computer-intelligence'));
if (!chromePath) { console.error('Chrome not found: pass --chrome <path>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const fixtures = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures/computer-intelligence');
const server = await new Promise(resolve => {
  const instance = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/^\/+/, '') || 'login.html';
    const file = path.join(fixtures, path.basename(name));
    if (!fs.existsSync(file)) { response.writeHead(404); response.end('missing'); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(fs.readFileSync(file));
  });
  instance.listen(0, '127.0.0.1', () => resolve(instance));
});
const origin = 'http://127.0.0.1:' + server.address().port;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-computer-chrome-'));
const chrome = spawn(chromePath, [
  '--headless=new', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--disable-gpu',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1280,900', 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve, reject) => {
  let buffer = '';
  const timer = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
  chrome.stderr.on('data', chunk => { buffer += chunk; const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
});
const socket = new WebSocket(wsUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let nextId = 0;
const pending = new Map();
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id); pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  }
};
const send = (method, params = {}, sessionId, timeoutMs = 30000) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error(method + ' timed out')); }, timeoutMs);
  pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
  socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const attached = new Map();
let active = (await send('Target.getTargets')).targetInfos.find(info => info.type === 'page')?.targetId;
const attach = async targetId => {
  if (attached.has(targetId)) return attached.get(targetId);
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  attached.set(targetId, sessionId);
  return sessionId;
};
const browser = {
  cdp: async ({ method, params = {}, sessionId, timeoutMs }) => {
    const resolved = sessionId === 'active' ? await attach(active) : sessionId;
    const result = await send(method, params, resolved, timeoutMs);
    if (method === 'Target.createTarget' && result?.targetId) active = result.targetId;
    return result;
  }
};
const runBrowser = async code => {
  if (typeof code !== 'string' || code.length > MAX_BROWSER_PROGRAM_CHARS) return { status: 'error', error: 'BROWSER_CODE_INVALID' };
  try { return { status: 'completed', result: await new Function('browser', 'return (' + code + ')()')(browser) }; }
  catch (error) { return { status: 'error', error: String(error?.message ?? error) }; }
  finally {
    for (const sessionId of attached.values()) { try { await send('Target.detachFromTarget', { sessionId }, undefined, 5000); } catch {} }
    attached.clear();
  }
};
const tools = Object.fromEntries(createBrowserTools({
  runBrowser,
  navigationUrlNormalizer: value => {
    const url = new URL(String(value));
    if (url.hostname !== '127.0.0.1' || !url.port) throw new Error('COMPUTER_FIXTURE_URL_INVALID');
    return url.toString();
  }
}).map(tool => [tool.name, tool]));

const checks = [];
const receipts = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: Boolean(ok), detail }); console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  — ' + detail : '')); };
const record = (name, output) => { receipts.push({ id: 'r' + receipts.length, kind: 'tool', name, status: 'ok', output }); return output; };

console.log('Computer intelligence Chromium proof · ' + origin);
try {
  record('browser_act', await tools.browser_act.execute({ type: 'navigate', url: origin + '/login.html' }));
  const login = record('browser_snapshot', await tools.browser_snapshot.execute({ maxNodes: 80, marks: false }));
  check('login page classified without typing secrets', login.authState?.state === 'needs_sign_in' && login.authState?.requiresTakeover === true, JSON.stringify(login.authState));
  check('login observation binds DOM and browser state', login.observation?.modalities?.dom_accessibility === 'observed' && login.observation?.modalities?.browser_state === 'observed');
  const loginIntel = composeMissionIntelligence({ receipts });
  check('Mission Core sees the auth blocker', loginIntel.observations.knowledgeGaps.includes('browser_auth_blocked') && loginIntel.execute.nextAction === 'diagnose');

  record('browser_act', await tools.browser_act.execute({ type: 'navigate', url: origin + '/app.html' }));
  const app = record('browser_snapshot', await tools.browser_snapshot.execute({ maxNodes: 80, marks: false }));
  check('app page is signed-in from observed controls', app.authState?.state === 'signed_in', JSON.stringify(app.authState));
  const open = (app.snapshot.nodes ?? []).find(node => /open details/i.test(node.name ?? ''));
  check('open details ref is present', Boolean(open?.ref));
  const changed = record('browser_act', await tools.browser_act.execute({ type: 'click', ref: open.ref }));
  check('layout change is observed after the click', changed.status === 'ok' && (changed.changes?.title === true || changed.attention?.changedCells > 0 || changed.prediction?.status !== 'not_run'), JSON.stringify({ status: changed.status, changes: changed.changes, attention: changed.attention }));
  const afterChange = composeObservationWorkingSet({ receipts });
  check('working set asks for a fresh observation after the page changed', afterChange.knowledgeGaps.includes('browser_observation_stale_after_act') || afterChange.knowledgeGaps.includes('browser_page_changed'), afterChange.knowledgeGaps.join(','));

  const stale = record('browser_act', await tools.browser_act.execute({ type: 'click', ref: open.ref }));
  check('stale or covered target fails closed', stale.status !== 'ok', stale.status + ':' + (stale.reason ?? ''));
  const failedIntel = composeMissionIntelligence({ receipts });
  check('failed action becomes a diagnose or observe decision', ['diagnose', 'observe', 'change_strategy'].includes(failedIntel.execute.nextAction), failedIntel.execute.nextAction);

  record('browser_act', await tools.browser_act.execute({ type: 'navigate', url: origin + '/lost.html' }));
  const lost = record('browser_snapshot', await tools.browser_snapshot.execute({ maxNodes: 40, marks: false }));
  check('expired session is classified', lost.authState?.state === 'session_expired' || lost.authState?.requiresTakeover === true, JSON.stringify(lost.authState));
  const lostHyp = composeCausalHypothesisSet({ receipts });
  check('lost session opens an auth hypothesis', lostHyp.hypotheses.some(item => String(item.id).startsWith('browser_auth:') && item.status === 'open'));

  const passwordObserved = (login.snapshot?.nodes ?? []).some(node =>
    node.type === 'password' || node.inputType === 'password' || /password/i.test(node.name ?? '')
  );
  const typedPassword = receipts.some(row => row.name === 'browser_act' && row.output?.action?.type === 'type');
  check('password field was observed and never typed by this proof', passwordObserved === true && typedPassword === false);
} catch (error) {
  check('proof completed without crash', false, String(error?.message ?? error));
} finally {
  try { socket.close(); } catch {}
  chrome.kill('SIGKILL');
  server.close();
}

const failed = checks.filter(item => !item.ok);
fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify({ origin, checks, failed: failed.length }, null, 2));
if (failed.length) {
  console.error(failed.length + ' computer-intelligence checks failed');
  process.exit(1);
}
console.log('computer-intelligence proof passed · ' + checks.length + ' checks');
