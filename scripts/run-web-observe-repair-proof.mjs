#!/usr/bin/env node
/**
 * Real-Chromium proof for the multimodal observation → navigate → visual failure →
 * source repair → visual re-check chain. Uses the same browser tools as Operator.
 *
 * This is fixture evidence for the connected chain. It is not a live autonomous
 * Operator run and does not claim production autonomy.
 *
 *   node scripts/run-web-observe-repair-proof.mjs [--chrome /usr/bin/google-chrome] [--out artifacts/web-observe-repair]
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createBrowserTools } from '../src/adapters/browser/browser-tools.mjs';
import { locateClickTarget, revalidateClickTarget } from '../src/adapters/browser/browser-target-fusion.mjs';
import { recallVerifiedBrowserStrategy, verifiedBrowserStrategyRecord } from '../src/adapters/browser/browser-strategy-recall.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { MAX_BROWSER_PROGRAM_CHARS } from '../src/adapters/browser/page-agent.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const chromePath = opt('chrome', ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)));
const out = path.resolve(opt('out', 'artifacts/web-observe-repair'));
if (!chromePath) { console.error('Chrome not found: pass --chrome <path>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const sourceFixtures = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures/web-observe-repair');
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-observe-repair-'));
for (const name of fs.readdirSync(sourceFixtures)) fs.copyFileSync(path.join(sourceFixtures, name), path.join(workspace, name));

const server = await new Promise(resolve => {
  const instance = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(workspace, path.basename(name));
    if (!fs.existsSync(file)) { response.writeHead(404); response.end('missing'); return; }
    const type = { '.js': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8' }[path.extname(file)] ?? 'text/plain';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    response.end(fs.readFileSync(file));
  });
  instance.listen(0, '127.0.0.1', () => resolve(instance));
});
const origin = 'http://127.0.0.1:' + server.address().port;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-observe-chrome-'));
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
const fixtureUrlNormalizer = value => {
  const url = new URL(String(value));
  if (url.hostname !== '127.0.0.1' || !url.port) throw new Error('OBSERVE_REPAIR_FIXTURE_URL_INVALID');
  return url.toString();
};
const tools = Object.fromEntries(createBrowserTools({ runBrowser, navigationUrlNormalizer: fixtureUrlNormalizer }).map(tool => [tool.name, tool]));
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: Boolean(ok), detail }); console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  — ' + detail : '')); };
const shot = (label, output) => { if (output?.screenshot?.data) fs.writeFileSync(path.join(out, label + '.jpg'), Buffer.from(output.screenshot.data, 'base64')); };
const snapshot = async label => { const output = await tools.browser_snapshot.execute({ maxNodes: 80, marks: false }); shot(label, output); return output; };
console.log('Observe/repair Chromium proof · ' + origin);
try {
  check('navigate lobby', (await tools.browser_act.execute({ type: 'navigate', url: origin + '/index.html' })).status === 'ok');
  let snap = await snapshot('01-lobby');
  check('lobby observation binds screenshot, DOM and browser state',
    snap.status === 'ok' && snap.observation?.modalities?.screenshot === 'observed' &&
    snap.observation?.modalities?.dom_accessibility === 'observed' &&
    snap.observation?.modalities?.browser_state === 'observed',
    JSON.stringify(snap.observation));
  check('lobby pixel summary ran', snap.observation?.modalities?.pixels === 'observed' && snap.observation?.blackFrame === false, JSON.stringify(snap.observation));
  const enter = locateClickTarget({
    elements: (snap.snapshot.nodes ?? []).map(node => ({ ref: node.ref, role: node.role, name: node.name, box: node.box, visible: node.offscreen !== true, enabled: node.disabled !== true, covered: Boolean(node.covered) })),
    visual: null
  }, { name: 'Enter arcade', role: 'button' });
  check('fused locator finds Enter arcade from name and box', enter.status === 'ok' && enter.target?.ref, JSON.stringify(enter));
  const liveLobby = await snapshot('01b-lobby-revalidate');
  const liveEnter = revalidateClickTarget(enter.target, {
    elements: (liveLobby.snapshot.nodes ?? []).map(node => ({ ref: node.ref, role: node.role, name: node.name, box: node.box, visible: true, enabled: true, covered: Boolean(node.covered) }))
  });
  check('Enter arcade is still present before click', liveEnter.status === 'ok', JSON.stringify(liveEnter));
  const entered = await tools.browser_act.execute({ type: 'click', ref: enter.target.ref, expect: { urlIncludes: 'menu.html' } });
  check('click Enter arcade reaches the menu', entered.status === 'ok' && /menu\.html/.test(entered.url ?? ''), entered.status + ' ' + entered.url);

  snap = await snapshot('02-menu');
  const start = locateClickTarget({
    elements: (snap.snapshot.nodes ?? []).map(node => ({ ref: node.ref, role: node.role, name: node.name, box: node.box, visible: node.offscreen !== true, enabled: true, covered: Boolean(node.covered) })),
    visual: null
  }, { name: 'Start Game', role: 'button' });
  check('fused locator finds Start Game', start.status === 'ok' && start.target?.ref, JSON.stringify(start));
  const started = await tools.browser_act.execute({ type: 'click', ref: start.target.ref, expect: { urlIncludes: 'play.html' } });
  check('Start Game prediction mismatches on a black screen', started.status === 'unexpected' && started.reason === 'VISUAL_BLACK_SCREEN', started.status + ' ' + started.reason);
  check('mismatch asks Operator to inspect DevTools and source', started.prediction?.status === 'mismatch' && started.prediction.investigate.includes('browser_devtools') && started.prediction.investigate.includes('source'), JSON.stringify(started.prediction));
  snap = await snapshot('03-black-play');
  check('play observation records a black frame', snap.observation?.blackFrame === true, JSON.stringify(snap.observation));

  const devtools = await tools.browser_devtools.execute({});
  const errors = [...(devtools.pageErrors ?? []), ...(devtools.consoleErrors ?? [])]
    .map(item => [item.text ?? item, item.where ?? ''].filter(Boolean).join(' @ ')).join('\n');
  check('console/page errors name the boot failure', /BOOT_ASSET_MISSING/.test(errors) && /boot\.js/.test(errors), errors.slice(0, 240));
  const boot = fs.readFileSync(path.join(workspace, 'boot.js'), 'utf8');
  check('source inspection finds the throwing boot path', /BOOT_ASSET_MISSING/.test(boot) && /throw new Error/.test(boot));
  fs.copyFileSync(path.join(workspace, 'boot.fixed.js'), path.join(workspace, 'boot.js'));
  check('reload repaired play page', (await tools.browser_act.execute({ type: 'reload' })).status === 'ok');
  snap = await snapshot('04-repaired-play');
  check('repaired play page is no longer a black frame', snap.observation?.blackFrame === false && snap.observation?.modalities?.pixels === 'observed', JSON.stringify(snap.observation));
  check('repaired canvas is present', (snap.snapshot.nodes ?? []).some(node => node.role === 'canvas' || node.tag === 'canvas'));

  const journal = new RunJournal({ runId: 'observe-repair-proof' });
  const evidenceDigest = createHash('sha256').update(JSON.stringify({ repaired: true, blackFrame: snap.observation.blackFrame, url: snap.observation.url })).digest('hex');
  const strategy = verifiedBrowserStrategyRecord({
    signature: 'arcade-start-black-screen',
    steps: ['observe lobby', 'click Enter arcade', 'click Start Game', 'inspect console and boot.js', 'repair boot', 're-observe playfield'],
    evidenceDigest
  });
  await journal.append({ kind: 'browser_strategy', name: 'browser.strategy_verified', status: 'verified', input: { strategy }, output: { evidenceDigest } });
  const recalled = recallVerifiedBrowserStrategy(journal.entries, { signature: 'arcade-start-black-screen' });
  check('verified strategy is recalled from the Mission journal', recalled.status === 'ok' && recalled.strategy.evidenceDigest === evidenceDigest);
  check('unverified strategy notes are ignored', recallVerifiedBrowserStrategy([{ kind: 'browser_strategy', input: { strategy: { signature: 'arcade-start-black-screen', status: 'draft' } } }], { signature: 'arcade-start-black-screen' }).status === 'not_run');
} finally {
  socket.close();
  chrome.kill('SIGKILL');
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(workspace, { recursive: true, force: true }); } catch {}
}
const failed = checks.filter(item => !item.ok);
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ passed: checks.length - failed.length, total: checks.length, checks }, null, 2));
console.log((failed.length ? 'FAILED ' : 'PASSED ') + (checks.length - failed.length) + '/' + checks.length);
process.exit(failed.length ? 1 : 0);
