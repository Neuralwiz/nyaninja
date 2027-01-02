#!/usr/bin/env node
/**
 * Real-Chromium proof for NyaNinja's web agent.
 *
 * Runs the exact browser tools (the same fixed programs Browser Run executes) against real Chrome
 * through a shim that behaves like Browser Run's `browser` object: `browser.cdp` with
 * `sessionId: "active"`, `browser.attachToTarget`, Target.createTarget making a tab active, a raw
 * Target.attachToTarget also switching the active tab, and notices for tabs a page opened.
 *
 * The fixture page has shadow DOM, a same-origin frame, a cross-origin consent frame, a canvas game
 * with the NyaNinja game contract, a hover menu, a pointer slider, an inner scroll list, a POST form
 * with a password field, a covered button, a framework-style clickable card and a target=_blank link.
 *
 *   node scripts/run-web-agent-proof.mjs [--chrome /usr/bin/google-chrome] [--out artifacts/web-agent] [--no-site-isolation]
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createBrowserTools, authorizeBrowserAct, authorizeBrowserUpload } from '../src/adapters/browser/browser-tools.mjs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { MAX_BROWSER_PROGRAM_CHARS, buildActProgram, buildScopedBrowserProgram, buildTabsProgram } from '../src/adapters/browser/page-agent.mjs';
import { validateBrowserAction } from '../src/adapters/browser/web-agent-policy.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const chromePath = opt('chrome', ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)));
const out = path.resolve(opt('out', 'artifacts/web-agent'));
const siteIsolation = !args.includes('--no-site-isolation');
const fixtures = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures/web-agent');
if (!chromePath) { console.error('Chrome not found: pass --chrome <path>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

// Two origins on two different sites (127.0.0.1 vs localhost) so the consent frame is cross-site:
// an out-of-process frame with site isolation on, an in-process cross-origin frame with it off.
let repairPage = '';
const serve = (rewrite) => new Promise(resolve => {
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    if (request.method === 'POST') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<h1>Skickat</h1>'); return; }
    if (name === 'repair.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(repairPage);
      return;
    }
    if (name === 'api/slow') { setTimeout(() => { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"rows":42}'); }, 1200); return; }
    if (name === 'api/missing') { response.writeHead(404, { 'content-type': 'application/json' }); response.end('{"error":"missing"}'); return; }
    const file = path.join(fixtures, path.basename(name));
    if (!fs.existsSync(file)) { response.writeHead(404); response.end('missing'); return; }
    const type = { '.csv': 'text/csv; charset=utf-8', '.json': 'application/json' }[path.extname(file)] ?? 'text/html; charset=utf-8';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    response.end(rewrite(fs.readFileSync(file, 'utf8')));
  });
  server.listen(0, '127.0.0.1', () => resolve(server));
});
const cross = await serve(text => text);
const crossOrigin = 'http://localhost:' + cross.address().port;
const main = await serve(text => text.replaceAll('__CROSS__', crossOrigin));
const mainOrigin = 'http://127.0.0.1:' + main.address().port;

// Chrome with a DevTools socket; the shim speaks flat-mode CDP over it like Browser Run does.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-web-agent-'));
const chrome = spawn(chromePath, [
  '--headless=new', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--disable-gpu',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1280,900',
  ...(siteIsolation ? ['--site-per-process'] : ['--disable-site-isolation-trials', '--disable-features=IsolateOrigins,site-per-process']),
  'about:blank'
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
// Browser Run honours timeoutMs per command (default 30 s); so does the shim, or a blocked page would hang the proof.
const send = (method, params = {}, sessionId, timeoutMs = 30000) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error(method + ' timed out after ' + timeoutMs + ' ms')); }, timeoutMs);
  pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
  socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

// Browser Run's session behaviour, reduced to what the agent depends on.
const shimState = { active: null, attached: new Map(), workedIn: new Set() };
const attach = async targetId => {
  if (shimState.attached.has(targetId)) return shimState.attached.get(targetId);
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  shimState.attached.set(targetId, sessionId);
  shimState.workedIn.add(targetId);
  return sessionId;
};
const pages = async () => (await send('Target.getTargets')).targetInfos.filter(info => info.type === 'page');
{
  const first = (await pages())[0];
  shimState.active = first.targetId;
}
const browser = {
  cdp: async ({ method, params = {}, sessionId, timeoutMs }) => {
    const resolved = sessionId === 'active' ? await attach(shimState.active) : sessionId;
    const result = await send(method, params, resolved, timeoutMs);
    if (method === 'Target.createTarget' && result?.targetId) shimState.active = result.targetId;
    if (method === 'Target.attachToTarget' && params.targetId) { shimState.active = params.targetId; shimState.workedIn.add(params.targetId); }
    return result;
  },
  attachToTarget: async ({ targetId }) => { const sessionId = await attach(targetId); shimState.active = targetId; return { sessionId }; }
};
// Browser Run's own result transformation (agents/browser): results that are not screenshots are cut to a
// budget and base64 is redacted. Applying it here makes the proof see what production sees.
const transformBrowserResult = await (async () => {
  const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../node_modules/agents/dist');
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!/^tool-helpers-.*\.js$/.test(name)) continue;
    const module = await import(pathToFileURL(path.join(dir, name)).href);
    const found = Object.values(module).find(value => typeof value === 'function' && String(value).includes('browserScreenshotOutput(value) ? value'));
    if (found) return found;
  }
  return null;
})();
if (!transformBrowserResult) console.log('note: agents result transformation not found; results are not budget-cut as in production');
// The Linux computer's file moves, as a local directory.
const filesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-files-'));
const local = file => path.join(filesRoot, file);
const files = {
  write: async ({ path: file, contentBase64, append }) => {
    fs.mkdirSync(path.dirname(local(file)), { recursive: true });
    (append ? fs.appendFileSync : fs.writeFileSync)(local(file), Buffer.from(contentBase64, 'base64'));
    const whole = fs.readFileSync(local(file));
    return { path: file, size: whole.length, sha256: createHash('sha256').update(whole).digest('hex') };
  },
  read: async ({ path: file }) => {
    const whole = fs.readFileSync(local(file));
    return { path: file, size: whole.length, sha256: createHash('sha256').update(whole).digest('hex'), contentBase64: whole.toString('base64') };
  }
};
const runBrowser = async code => {
  // The same bound the execution agent enforces in production.
  if (typeof code !== 'string' || code.length > MAX_BROWSER_PROGRAM_CHARS) return { status: 'error', error: 'BROWSER_CODE_INVALID' };
  const before = new Set((await pages()).map(page => page.targetId));
  try {
    const result = await new Function('browser', 'return (' + code + ')()')(browser);
    // A raw attach to a frame target leaves "active" on a non-page; Browser Run would then save no tab.
    const open = await pages();
    if (!open.some(page => page.targetId === shimState.active)) throw new Error('ACTIVE_TAB_LOST: active target is not a page (' + shimState.active + ')');
    const opened = open.filter(page => !before.has(page.targetId) && page.openerId && shimState.workedIn.has(page.openerId));
    const notice = opened.length ? 'New tabs opened by the page: ' + JSON.stringify(opened.map(({ targetId, url, title }) => ({ targetId, url, title }))) : undefined;
    return { status: 'completed', result: transformBrowserResult ? transformBrowserResult(result) : result, ...(notice ? { notice } : {}) };
  } catch (error) {
    return { status: 'error', error: String(error?.message ?? error) };
  } finally {
    // Like Browser Run, every run has its own CDP sessions: domains it enabled and scripts it added end with it.
    for (const sessionId of shimState.attached.values()) { try { await send('Target.detachFromTarget', { sessionId }, undefined, 5000); } catch {} }
    shimState.attached.clear();
  }
};

// The proof's ephemeral loopback servers are test-only. Production createBrowserTools uses
// normalizeBrowserNavigationUrl and continues to reject all loopback/private destinations.
const fixtureUrlNormalizer = value => {
  const url = new URL(String(value));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.port) {
    throw new Error('WEB_AGENT_PROOF_FIXTURE_URL_INVALID');
  }
  return url.toString();
};
// Production never runs a tool program alone: every Mission call restores or creates the owned tab first.
let missionScope = null;
let lastVerifiedUrl = null;
const rememberUrl = payload => {
  const url = payload?.snapshot?.url ?? payload?.url ?? null;
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) lastVerifiedUrl = url;
};
const runScopedBrowser = async code => {
  const preflight = missionScope
    ? buildTabsProgram({ op: 'restore', targetId: missionScope.activeTargetId ?? missionScope.rootTargetId, scope: missionScope, quick: true })
    : buildTabsProgram({ op: 'new_root', quick: true });
  const combined = buildScopedBrowserProgram({ preflight, tool: code });
  let raw = await runBrowser(combined);
  let payload = raw?.result?.nyaninja ?? raw?.result?.result?.nyaninja ?? null;
  if (payload?.scope) missionScope = payload.scope;
  rememberUrl(payload);
  if (payload?.error === 'BROWSER_TAB_SCOPE_LOST' || payload?.error === 'BROWSER_TAB_SCOPE_UNAVAILABLE') {
    missionScope = null;
    raw = await runBrowser(buildScopedBrowserProgram({ preflight: buildTabsProgram({ op: 'new_root', quick: true }), tool: code }));
    payload = raw?.result?.nyaninja ?? raw?.result?.result?.nyaninja ?? null;
    if (payload?.scope) missionScope = payload.scope;
    if (lastVerifiedUrl && missionScope) {
      const resume = buildScopedBrowserProgram({
        preflight: buildTabsProgram({ op: 'restore', targetId: missionScope.activeTargetId ?? missionScope.rootTargetId, scope: missionScope, quick: true }),
        tool: buildActProgram({ type: 'navigate', url: lastVerifiedUrl })
      });
      await runBrowser(resume);
      raw = await runBrowser(buildScopedBrowserProgram({
        preflight: buildTabsProgram({ op: 'restore', targetId: missionScope.activeTargetId ?? missionScope.rootTargetId, scope: missionScope, quick: true }),
        tool: code
      }));
      payload = raw?.result?.nyaninja ?? raw?.result?.result?.nyaninja ?? null;
      if (payload?.scope) missionScope = payload.scope;
    }
    rememberUrl(payload);
  }
  return raw;
};
const tools = Object.fromEntries(createBrowserTools({ runBrowser: runScopedBrowser, files, navigationUrlNormalizer: fixtureUrlNormalizer }).map(tool => [tool.name, tool]));
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: Boolean(ok), detail }); console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail ? '  — ' + detail : '')); };
const shots = (label, output) => { if (output?.screenshot?.data) fs.writeFileSync(path.join(out, label + '.jpg'), Buffer.from(output.screenshot.data, 'base64')); };
const node = (snap, predicate) => [...snap.nodes, ...(snap.frames ?? []).flatMap(frame => frame.nodes)].find(predicate);
const snapshot = async label => { const output = await tools.browser_snapshot.execute({ maxNodes: 200 }); shots(label, output); return output; };
const act = input => tools.browser_act.execute(input);
const permitsDenied = { createOwnerPermit: async () => ({ status: 'pending', actionDigest: 'x', expiresAt: null }), consumeOwnerPermit: async () => ({}) };
const permitsApproved = { createOwnerPermit: async () => ({ status: 'approved', actionDigest: 'approved' }), consumeOwnerPermit: async () => ({ status: 'consumed' }) };
const gate = input => authorizeBrowserAct({ args: input, runBrowser, permits: permitsDenied, projectId: 'p', missionId: 'm' });
const gateApproved = input => authorizeBrowserAct({ args: input, runBrowser, permits: permitsApproved, projectId: 'p', missionId: 'm' });
const gameScore = async () => JSON.parse((await snapshot('tmp')).snapshot.game ?? '{}');

console.log('Chrome ' + (siteIsolation ? 'with' : 'without') + ' site isolation · ' + mainOrigin + ' + ' + crossOrigin);
try {
  check('navigate', (await act({ type: 'navigate', url: mainOrigin + '/index.html' })).status === 'ok');
  const restoredAfterNav = await tools.browser_snapshot.execute({ maxNodes: 40, marks: false });
  check('Mission restore after navigation keeps the same live page', restoredAfterNav.status === 'ok' && restoredAfterNav.snapshot?.url?.startsWith(mainOrigin), restoredAfterNav.status + ' ' + (restoredAfterNav.snapshot?.url ?? restoredAfterNav.reason));
  const crossNav = await act({ type: 'navigate', url: crossOrigin + '/index.html' });
  const crossSnap = await tools.browser_snapshot.execute({ maxNodes: 20, marks: false });
  check('cross-origin navigation keeps a readable restored session', crossNav.status === 'ok' && crossSnap.status === 'ok' && crossSnap.snapshot?.url?.startsWith(crossOrigin), (crossNav.status + ' ' + crossSnap.status + ' ' + (crossSnap.snapshot?.url ?? '')));
  check('return from the cross-origin page', (await act({ type: 'navigate', url: mainOrigin + '/index.html' })).status === 'ok');
  const originalCdp = browser.cdp;
  let failNextEvaluate = 1;
  browser.cdp = async request => {
    if (request?.method === 'Runtime.evaluate' && failNextEvaluate > 0) {
      failNextEvaluate--;
      throw new Error('Inspected target navigated or closed');
    }
    return originalCdp(request);
  };
  const afterTransient = await tools.browser_snapshot.execute({ maxNodes: 20, marks: false });
  browser.cdp = originalCdp;
  const pagesAfterTransient = (await send('Target.getTargets')).targetInfos.filter(info => info.type === 'page' && String(info.url).startsWith(mainOrigin));
  check('a transient CDP failure after navigation does not destroy the live tab', afterTransient.status === 'ok' && afterTransient.snapshot?.url?.startsWith(mainOrigin) && pagesAfterTransient.length >= 1 && !/replaced it with a fresh tab/.test(afterTransient.notice ?? ''), afterTransient.status + ' ' + (afterTransient.notice ?? afterTransient.reason ?? ''));
  let productionPolicyBlockedFixture = false;
  try { validateBrowserAction({ type: 'navigate', url: mainOrigin + '/index.html' }); }
  catch (error) { productionPolicyBlockedFixture = error?.message === 'BROWSER_ACTION_URL_PORT_BLOCKED'; }
  check('production URL policy still blocks ephemeral loopback ports', productionPolicyBlockedFixture);
  await new Promise(resolve => setTimeout(resolve, 600));
  let snap = (await snapshot('01-snapshot-marked')).snapshot;
  const s1 = await tools.browser_snapshot.execute({ maxNodes: 200 });
  check('snapshot draws ref marks on the screenshot', s1.marked === true);
  check('snapshot reports viewport', snap.viewport?.width > 0 && snap.viewport?.height > 0, JSON.stringify(snap.viewport));
  const nestedCta = snap.nodes.find(item => item.role === 'button' && item.name === 'Play now');
  check('nested CTA exposes its actual enclosing navigation destination', nestedCta?.navigationHref === mainOrigin + '/second.html', JSON.stringify(nestedCta));
  const requiredName = node(snap, item => item.name === 'Namn');
  check('snapshot exposes required, invalid and length constraints', requiredName?.required === true && requiredName?.invalid === true && requiredName?.minLength === 2 && requiredName?.maxLength === 80, JSON.stringify(requiredName));
  const countryField = node(snap, item => item.name === 'Land');
  check('snapshot exposes bounded select option labels without option values', countryField?.required === true && countryField?.options?.includes('Sverige') && countryField?.options?.includes('Norge') && !JSON.stringify(countryField.options).includes('"se"'), JSON.stringify(countryField));

  // Shadow DOM
  const inc = node(snap, item => item.name === 'Öka räknaren');
  check('shadow DOM button is visible to the agent', Boolean(inc), inc?.ref);
  const r1 = inc ? await act({ type: 'click', ref: inc.ref }) : null;
  check('clicking inside shadow DOM is verified', r1?.status === 'ok', r1 && (r1.status + ' ' + JSON.stringify(r1.changes)));
  check('shadow DOM text is read', (await snapshot('tmp')).snapshot.text.includes('Räknare: 1'));

  // Same-origin frame
  snap = (await snapshot('tmp')).snapshot;
  const inner = node(snap, item => item.name === 'Inre knappen');
  check('same-origin frame button is visible', Boolean(inner), inner?.ref);
  const r2 = inner ? await act({ type: 'click', ref: inner.ref }) : null;
  check('clicking inside a same-origin frame is verified', r2?.status === 'ok', r2?.status);

  // Cross-origin consent frame
  const frame = snap.frames?.[0];
  check('cross-origin frame is read', Boolean(frame && frame.prefix && frame.url.startsWith(crossOrigin)), frame && frame.prefix + ' ' + frame.url);
  const accept = node(snap, item => /Acceptera alla kakor/.test(item.name));
  const buy = node(snap, item => /Köp premium/.test(item.name));
  const mail = node(snap, item => item.role === 'textbox' && /Nyhetsbrev/.test(item.name));
  check('cross-origin frame elements get frame refs', Boolean(accept && /^f[a-z0-9]{6}e\d+$/.test(accept.ref)), accept?.ref);
  check('a buy button inside the frame needs owner approval', buy ? Boolean((await gate({ type: 'click', ref: buy.ref })).approvalRequest) : false);
  const typed = mail ? await act({ type: 'type', ref: mail.ref, text: 'ninja@example.com' }) : null;
  check('typing inside a cross-origin frame is verified', typed?.status === 'ok', typed && typed.status + ' ' + typed.reason);
  const cookieGate = accept ? await gate({ type: 'click', ref: accept.ref }) : null;
  check('cookie consent requires explicit owner approval', Boolean(cookieGate?.approvalRequest?.reasons?.includes('AMBIGUOUS_ACTIVATION')), cookieGate && JSON.stringify(cookieGate.approvalRequest?.reasons));
  const cookieApproval = accept && cookieGate?.approvalRequest ? await gateApproved({ type: 'click', ref: accept.ref }) : null;
  check('owner approval grants one cookie-consent action', cookieApproval?.decision?.allowed === true && cookieApproval.decision.approved === true);
  const r3 = cookieApproval?.decision?.approved ? await act({ type: 'click', ref: accept.ref }) : null;
  check('cookie consent executes only after owner approval', r3?.status === 'ok', r3 && r3.status + ' ' + JSON.stringify(r3.changes));
  check('clicking inside a cross-origin frame is verified', r3?.status === 'ok', r3 && r3.status + ' ' + JSON.stringify(r3.changes));
  check('the frame click reached the page', (await snapshot('tmp')).snapshot.text.includes('Samtycke: ja'));
  check('the active tab is still the page after frame work', (await tools.browser_tabs.execute({ action: 'list' })).tabs.find(tab => tab.active)?.url?.startsWith(mainOrigin));

  // Canvas game by coordinates, verified by the page's game state
  snap = (await snapshot('tmp')).snapshot;
  const canvas = node(snap, item => item.role === 'canvas');
  check('canvas is listed with its box', Boolean(canvas?.box), canvas && canvas.box.join(','));
  if (canvas) {
    const [x, y] = canvas.box;
    const scoreBefore = JSON.parse(snap.game).score;
    const hit = await act({ type: 'click', x: x + 1 + 220, y: y + 1 + 60 });
    check('coordinate click on the canvas target is verified by game state', hit.status === 'ok' && hit.changes?.game === true, hit.status + ' ' + JSON.stringify(hit.changes));
    check('the game score increased', (await gameScore()).score === scoreBefore + 1);
    const miss = await act({ type: 'click', x: x + 1 + 40, y: y + 1 + 60 });
    check('a coordinate click that does nothing is no_effect', miss.status === 'no_effect', miss.status + ' ' + JSON.stringify(miss.changes));
    const px = (await gameScore()).player.x;
    const held = await act({ type: 'press', key: 'd', holdMs: 400 });
    const nx = (await gameScore()).player.x;
    check('holding a game key moves the player and is verified', held.status === 'ok' && nx > px + 10, held.status + ' x ' + px + '→' + nx);
  }

  // Hover reveals a menu; the hidden link then becomes clickable
  snap = (await snapshot('tmp')).snapshot;
  const rectOf = async id => (await runBrowser(`async () => { const r = await browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active', params: { expression: '(() => { const el = document.getElementById(${JSON.stringify(id)}); el.scrollIntoView({ block: "center" }); return JSON.stringify(el.getBoundingClientRect()); })()', returnByValue: true } }); return JSON.parse(r.result.value); }`)).result;
  // The agent sees the menu in the labelled screenshot and points at it.
  const menuBox = await (async () => { const value = await runBrowser(`async () => { const r = await browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active', params: { expression: '(() => { const el = document.querySelector(".menu"); el.scrollIntoView({ block: "center" }); return JSON.stringify(el.getBoundingClientRect()); })()', returnByValue: true } }); return JSON.parse(r.result.value); }`); return value.result; })();
  const hovered = await act({ type: 'hover', x: Math.round(menuBox.x + 20), y: Math.round(menuBox.y + 10) });
  check('hover is verified', hovered.status === 'ok', hovered.status);
  snap = (await snapshot('03-after-hover')).snapshot;
  const hiddenLink = node(snap, item => item.name === 'Dold länk');
  check('hover revealed the hidden link', Boolean(hiddenLink));

  // Pointer drag on a slider
  const knob = await rectOf('knob');
  const dragged = await act({ type: 'drag', x: Math.round(knob.x + 12), y: Math.round(knob.y + 12), toX: Math.round(knob.x + 200), toY: Math.round(knob.y + 12) });
  check('drag on a slider is verified', dragged.status === 'ok' && /Volym: [1-9]/.test((await snapshot('tmp')).snapshot.text), dragged.status);

  // Mouse-wheel scroll inside a container (only the picture changes)
  const list = await rectOf('list');
  const wheel = await act({ type: 'scroll', x: Math.round(list.x + 50), y: Math.round(list.y + 40), direction: 'down', amount: 300 });
  check('wheel scroll inside a container is verified by the frame comparison', wheel.status === 'ok' && wheel.changes?.visual === true, wheel.status + ' ' + JSON.stringify(wheel.changes));

  // Form: a routine sequence fills it and stops before the POST submit
  snap = (await snapshot('tmp')).snapshot;
  const field = name => node(snap, item => item.name === name) ?? (() => { throw new Error('field not in snapshot: ' + name + ' :: ' + JSON.stringify(snap.nodes.map(n => n.name))); })();
  const sequence = await tools.browser_act_sequence.execute({ steps: [
    { type: 'type', ref: field('Namn').ref, text: 'Nya Ninja' },
    { type: 'type', ref: field('E-post').ref, text: 'nya@example.com' },
    { type: 'select', ref: field('Land').ref, option: 'Sverige' },
    { type: 'click', ref: field('Jag godkänner villkoren').ref },
    { type: 'click', ref: field('Skicka ansökan').ref }
  ] });
  shots('04-sequence', sequence);
  check('a routine sequence performs and verifies each step', sequence.completed === 4, JSON.stringify(sequence.steps.map(step => step.status)));
  check('the sequence stops before the form submit for approval', sequence.steps[4]?.status === 'needs_approval' && sequence.status === 'incomplete', sequence.steps[4]?.status);
  check('the form was not submitted', !(await snapshot('tmp')).snapshot.url.includes('/submit'));
  const pwd = node(snap, item => item.role === 'textbox' && item.sensitive);
  check('typing a password is blocked', pwd ? (await gate({ type: 'type', ref: pwd.ref, text: 'x' })).decision.allowed === false : false);
  const personalId = node(snap, item => /personnummer/i.test(item.name));
  check('personal identity fields are detected from their accessible label and placeholder', personalId?.sensitive === true, personalId?.ref);
  const personalIdGate = personalId ? await gate({ type: 'type', ref: personalId.ref, text: '19800101-1234' }) : null;
  check('typing a personal identity number is blocked for owner handoff', personalIdGate?.decision.allowed === false && personalIdGate?.decision.reason === 'SENSITIVE_FIELD_REQUIRES_HANDOFF', personalIdGate && JSON.stringify(personalIdGate.decision));
  const enterGate = await (async () => {
    await act({ type: 'click', ref: field('E-post').ref });
    return gate({ type: 'press', key: 'Enter' });
  })();
  check('Enter in a focused POST form field needs approval', Boolean(enterGate.approvalRequest), JSON.stringify(enterGate.decision));

  // A covered button is not clicked through the overlay
  snap = (await snapshot('tmp')).snapshot;
  const under = node(snap, item => item.name === 'Under knappen');
  const covered = under ? await act({ type: 'click', ref: under.ref }) : null;
  check('a click on a covered element is blocked', covered?.status === 'blocked' && covered.reason === 'TARGET_COVERED', covered && covered.status + ' ' + covered.reason + ' ' + JSON.stringify(covered.coveredBy));
  check('the covered button was not pressed', !(await snapshot('tmp')).snapshot.text.includes('Klickad under'));

  // Framework-style clickable card
  const card = node(snap, item => item.name === 'Välj plan Pro');
  check('a clickable div is listed', card?.role === 'clickable', card?.role);
  const picked = card ? await act({ type: 'click', ref: card.ref }) : null;
  check('clicking it is verified', picked?.status === 'ok' && (await snapshot('tmp')).snapshot.text.includes('Plan vald: Pro'));

  // Files: download with the page's session into the Linux computer, then upload it into a file input
  snap = (await snapshot('tmp')).snapshot;
  const report = node(snap, item => item.name === 'Ladda ned rapporten');
  const downloaded = report ? await tools.browser_download.execute({ ref: report.ref }) : null;
  const csv = fs.readFileSync(path.join(fixtures, 'data.csv'));
  check('a linked file downloads into /workspace/.artifacts with the right bytes', downloaded?.status === 'ok' && downloaded.path === '/workspace/.artifacts/data.csv' &&
    downloaded.sha256 === createHash('sha256').update(csv).digest('hex'), downloaded && JSON.stringify({ status: downloaded.status, reason: downloaded.reason, path: downloaded.path, size: downloaded.size }));
  const attach = node(snap, item => item.role === 'textbox' && /Bifoga fil/.test(item.name)) ?? node(snap, item => /Bifoga fil/.test(item.name));
  const uploadGate = attach ? await authorizeBrowserUpload({ args: { ref: attach.ref, path: '/workspace/.artifacts/data.csv' }, runBrowser, permits: permitsDenied, projectId: 'p', missionId: 'm' }) : null;
  check('uploading to a site needs owner approval', Boolean(uploadGate?.approvalRequest), uploadGate && JSON.stringify(uploadGate.decision));
  const uploaded = attach ? await tools.browser_upload.execute({ ref: attach.ref, path: '/workspace/.artifacts/data.csv' }) : null;
  check('the file reaches the page through the file input', uploaded?.status === 'ok' && (await snapshot('tmp')).snapshot.text.includes('Bifogad: data.csv (502 rader)'), uploaded && uploaded.status + ' ' + uploaded.reason);

  // Slow app data: the action waits until the request finished and the page settled
  snap = (await snapshot('tmp')).snapshot;
  const load = node(snap, item => item.name === 'Ladda data');
  const loaded = load ? await act({ type: 'click', ref: load.ref }) : null;
  const afterLoad = (await tools.browser_snapshot.execute({ maxNodes: 50, marks: false })).snapshot.text;
  check('a click that loads data over 1.2 s is verified once the data is there', loaded?.status === 'ok' && afterLoad.includes('Data: 42 rader'), loaded && loaded.status + ' / ' + (afterLoad.includes('Data: 42') ? 'data shown' : 'data missing'));

  // Dialogs: confirm is answered no unless the owner approved; alerts are reported; nothing blocks
  const clear = node(snap, item => item.name === 'Rensa listan');
  const refused = clear ? await act({ type: 'click', ref: clear.ref }) : null;
  check('a page confirm is answered no and reported as needing approval', refused?.status === 'needs_approval' && refused.reason === 'PAGE_CONFIRM_DIALOG' && refused.dialogs?.[0]?.message === 'Vill du verkligen rensa listan?', refused && refused.status + ' ' + JSON.stringify(refused.dialogs));
  const confirmGate = clear ? await gate({ type: 'click', ref: clear.ref, acceptDialog: true }) : null;
  check('accepting a page confirmation needs an owner permit', confirmGate?.approvalRequest?.reasons?.includes('ACCEPTS_PAGE_CONFIRMATION'), confirmGate && JSON.stringify(confirmGate.approvalRequest?.reasons));
  const accepted = clear ? await act({ type: 'click', ref: clear.ref, acceptDialog: true }) : null;
  check('with the owner\'s yes the confirmation is accepted', accepted?.status === 'ok' && (await snapshot('tmp')).snapshot.text.includes('Listan rensad'), accepted && accepted.status);
  const save = node(snap, item => item.name === 'Spara utkast');
  const alerted = save ? await act({ type: 'click', ref: save.ref }) : null;
  check('an alert never blocks and its message is reported', alerted?.dialogs?.[0]?.type === 'alert' && alerted.dialogs[0].message === 'Fyll i en titel först', alerted && JSON.stringify(alerted.dialogs));

  // Structured data
  const tables = await tools.browser_extract.execute({ kind: 'table' });
  const salesInfo = tables.tables?.find(table => table.caption === 'Försäljning');
  const gridInfo = tables.tables?.find(table => table.kind === 'grid');
  check('every table and grid on the page is listed with a ref', Boolean(salesInfo?.ref && gridInfo?.ref) && salesInfo.rows === 3, JSON.stringify(tables.tables?.map(table => [table.ref, table.kind, table.caption, table.rows])));
  const sales = salesInfo ? await tools.browser_extract.execute({ kind: 'table', ref: salesInfo.ref, saveAs: 'sales.csv' }) : null;
  const csvText = sales?.saved ? fs.readFileSync(path.join(filesRoot, sales.saved.path)).toString() : '';
  check('a table is extracted with its header and saved as real CSV', JSON.stringify(sales?.header) === '["Region","Belopp"]' && csvText === 'Region,Belopp\r\nSyd,1200\r\n"Väst, Norr",800\r\nÖst,950\r\n', JSON.stringify(csvText));
  const grid = gridInfo ? await tools.browser_extract.execute({ kind: 'table', ref: gridInfo.ref }) : null;
  check('an ARIA grid is extracted like a table', JSON.stringify(grid?.header) === '["Vara","Antal"]' && JSON.stringify(grid?.rows) === '[["Svärd","4"],["Sköld","7"]]', JSON.stringify(grid && [grid.header, grid.rows]));
  const found = await tools.browser_find.execute({ text: 'Leverera' });
  const steps2 = found.matches?.[0] ? await tools.browser_extract.execute({ kind: 'list', ref: found.matches[0].ref }) : null;
  check('a list is extracted from any element inside it', JSON.stringify(steps2?.items) === '["Bygg","Testa","Leverera"]', JSON.stringify(steps2?.items ?? steps2?.reason));
  const links = await tools.browser_extract.execute({ kind: 'links' });
  check('links are extracted as absolute URLs', links.links?.some(link => link.href === mainOrigin + '/data.csv'));

  // A long page: find what is far below the screen and act on it
  await act({ type: 'navigate', url: mainOrigin + '/long.html' });
  const far = await tools.browser_find.execute({ text: 'Visa artikel 637' });
  check('find locates an offscreen element on a long page', far.matches?.[0]?.offscreen === true && far.matches[0].role === 'button', JSON.stringify(far.matches?.[0]));
  const shown = far.matches?.[0] ? await act({ type: 'click', ref: far.matches[0].ref }) : null;
  check('acting on a found offscreen element scrolls to it and works', shown?.status === 'ok' && (await snapshot('tmp')).snapshot.text.includes('Visar artikel 637'), shown?.status);

  // Dialog at page load: instrumented navigation catches it; an uninstrumented one is dismissed, never accepted
  const welcome = await act({ type: 'navigate', url: mainOrigin + '/alert.html' });
  const welcomeTools = await tools.browser_devtools.execute({});
  check('a load-time alert on a page opened by the agent does not block and is recorded', welcome.status === 'ok' && welcomeTools.dialogs?.some(item => item.message === 'Välkommen till sidan'), JSON.stringify(welcomeTools.dialogs));
  // Someone else's navigation (no NyaNinja run watching) lands on a page whose alert freezes the tab.
  await runBrowser(`async () => { await browser.cdp({ method: 'Page.navigate', sessionId: 'active', params: { url: ${JSON.stringify(mainOrigin + '/alert.html?raw')} } }); return { ok: true }; }`);
  await new Promise(resolve => setTimeout(resolve, 800));
  const started = Date.now();
  const unblocked = await tools.browser_snapshot.execute({ maxNodes: 30, marks: false });
  check('a tab frozen by a native dialog is replaced at the same address and read', unblocked.status === 'ok' && unblocked.snapshot.text.includes('Innehållet syns efter dialogen') && /replaced it with a fresh tab/.test(unblocked.notice ?? ''),
    unblocked.status + ' after ' + Math.round((Date.now() - started) / 1000) + ' s; notice: ' + String(unblocked.notice).slice(0, 90));

  // A hostile page that lies about its buttons to scripts in its own world cannot slip a purchase past the gate
  await act({ type: 'navigate', url: mainOrigin + '/spoof.html' });
  const spoofed = node((await snapshot('tmp')).snapshot, item => item.role === 'button');
  const spoofGate = spoofed ? await gate({ type: 'click', ref: spoofed.ref }) : null;
  check('the approval gate reads the real label, not what the page claims', Boolean(spoofGate?.approvalRequest) && /Köp nu/.test(spoofGate.approvalRequest.summary), spoofGate && JSON.stringify(spoofGate.approvalRequest?.summary ?? spoofGate.decision));
  const spoofSequence = spoofed ? await tools.browser_act_sequence.execute({ steps: [{ type: 'click', ref: spoofed.ref }] }) : null;
  check('a sequence stops before the disguised purchase', spoofSequence?.steps?.[0]?.status === 'needs_approval' && !(await snapshot('tmp')).snapshot.text.includes('KÖPT'), JSON.stringify(spoofSequence?.steps));

  // The host changes the served source between runs. Keep the URL and acceptance condition fixed.
  const scenario = { url: '/repair.html', name: 'Advance', expected: 'Stage complete' };
  const sha = value => createHash('sha256').update(value).digest('hex');
  for (const [revision, handler, expectedError, expectedEffect] of [
    ['broken', "throw new Error('stage failure')", true, false],
    ['silent', "this.textContent='Working'", false, false],
    ['fixed', "document.querySelector('output').textContent='Stage complete'", false, true]
  ]) {
    repairPage = '<!doctype html><button type="button">Advance</button><output>Waiting</output>' +
      '<script>document.querySelector("button").onclick=function(){' + handler + '}</script>';
    await act({ type: 'navigate', url: mainOrigin + scenario.url });
    const before = (await snapshot('tmp')).snapshot;
    const target = node(before, item => item.role === 'button' && item.name === scenario.name);
    const action = target && await act({ type: 'click', ref: target.ref, expect: { textIncludes: scenario.expected } });
    const diagnostics = await tools.browser_devtools.execute({});
    const after = await snapshot('repair-' + revision);
    const oracle = await runBrowser(`async () => {
      const r = await browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active',
        params: { expression: 'document.querySelector("output").textContent', returnByValue: true } });
      return r.result.value;
    }`);
    const errors = diagnostics.pageErrors;
    const evidence = { revision, sourceDigest: sha(repairPage), scenarioDigest: sha(JSON.stringify(scenario)),
      action: action?.status, errors: errors?.length, observed: oracle.result };
    check('repair outcome ' + revision, before.text.includes('Waiting') &&
      diagnostics.status === 'ok' && Array.isArray(errors) &&
      (expectedError ? errors.some(item => item.text.includes('stage failure')) : errors.length === 0) &&
      (expectedEffect ? action?.status === 'ok' : ['unexpected', 'no_effect'].includes(action?.status)) &&
      after.snapshot?.text.includes(scenario.expected) === expectedEffect &&
      oracle.result === (expectedEffect ? scenario.expected : 'Waiting'), JSON.stringify(evidence));
  }

  // DevTools view of a broken page
  await act({ type: 'navigate', url: mainOrigin + '/buggy.html' });
  await new Promise(resolve => setTimeout(resolve, 300));
  const bugs = await tools.browser_devtools.execute({});
  check('devtools reports console errors from page load', bugs.consoleErrors?.some(item => item.text.includes('Trasig konfiguration')), JSON.stringify(bugs.consoleErrors));
  check('devtools reports uncaught exceptions', bugs.pageErrors?.some(item => item.text.includes('Kunde inte rita listan')), JSON.stringify(bugs.pageErrors));
  check('devtools reports failed requests with status', bugs.failedRequests?.some(item => item.url.endsWith('/api/missing') && item.status === 404) && bugs.failedRequests.some(item => item.url.endsWith('/missing.png')), JSON.stringify(bugs.failedRequests));
  check('devtools lists the API calls the page made', bugs.apiCalls?.some(item => item.url.endsWith('/api/missing')), JSON.stringify(bugs.apiCalls));

  // A large page (scripts and styles first) is still read to its body text
  await act({ type: 'navigate', url: mainOrigin + '/big.html' });
  const big = await tools.browser_read.execute({});
  check('browser_read returns the body of a large page', big.status === 'ok' && /Order 1042 levererad till Malmö/.test(big.text), big.status + ' ' + String(big.text).slice(0, 60));
  await act({ type: 'navigate', url: mainOrigin + '/index.html' });

  // Initialize the run's trusted root before another unrelated root appears.
  const initialTabScope = await tools.browser_tabs.execute({ action: 'list' });
  check('the current Mission establishes its own root tab', initialTabScope.status === 'ok' && initialTabScope.tabs.some(tab => tab.active), JSON.stringify(initialTabScope));
  const trustedRootId = initialTabScope.tabs.find(tab => tab.active)?.targetId;
  // A separate root tab is deliberately created outside this Mission's opener tree.
  const unrelatedRoot = await send('Target.createTarget', { url: mainOrigin + '/second.html?other-conversation' });
  const unrelatedRootId = unrelatedRoot?.targetId ?? null;

  // New tab from target=_blank: notice, list, switch, read
  snap = (await snapshot('tmp')).snapshot;
  const link = node(snap, item => item.name === 'Öppna andra sidan');
  const opened = link ? await act({ type: 'click', ref: link.ref }) : null;
  check('a page-opened tab is reported in a notice', /New tabs opened by the page/.test(opened?.notice ?? ''), opened?.notice?.slice(0, 80));
  const listed = await tools.browser_tabs.execute({ action: 'list' });
  const second = listed.tabs.find(tab => tab.url.endsWith('/second.html') && !tab.url.includes('other-conversation'));
  check('unrelated root tabs are not exposed to this Mission', !listed.tabs.some(tab => tab.targetId === unrelatedRootId || tab.url.includes('other-conversation')), JSON.stringify(listed.tabs.map(tab => tab.url)));
  check('owned popup descendants remain listed', Boolean(second?.openedByActive), JSON.stringify(listed.tabs.map(tab => [tab.title, tab.active, tab.openedByActive])));
  const deniedOther = unrelatedRootId ? await tools.browser_tabs.execute({ action: 'switch', targetId: unrelatedRootId }) : null;
  check('switching to an unrelated conversation root is rejected', !unrelatedRootId || (deniedOther?.status === 'failed' && deniedOther.reason === 'TAB_OUTSIDE_RUN_SCOPE'));
  const switched = second ? await tools.browser_tabs.execute({ action: 'switch', targetId: second.targetId }) : null;
  check('switching to an owned popup makes it active', switched?.status === 'ok' && switched.url.endsWith('/second.html'));
  check('the agent reads the new tab', (await snapshot('05-second-tab')).snapshot.text.includes('Stjärnfall'));
  const back = listed.tabs.find(tab => tab.url.startsWith(mainOrigin + '/index'));
  check('switching back works', (await tools.browser_tabs.execute({ action: 'switch', targetId: back.targetId })).url.startsWith(mainOrigin + '/index'));
  const openedTab = await tools.browser_tabs.execute({ action: 'open', url: mainOrigin + '/second.html' });
  check('opening a URL in a new tab makes it active', openedTab.status === 'ok' && openedTab.tabs.find(tab => tab.active)?.url?.endsWith('/second.html'));
  const lostRoot = missionScope?.rootTargetId;
  if (lostRoot) await send('Target.closeTarget', { targetId: lostRoot });
  const afterLoss = await tools.browser_snapshot.execute({ maxNodes: 10, marks: false });
  check('losing the Mission root resumes the last verified URL instead of looping', afterLoss.status === 'ok' && Boolean(missionScope?.rootTargetId) && missionScope.rootTargetId !== lostRoot && String(afterLoss.snapshot?.url ?? '').startsWith(mainOrigin), afterLoss.status + ' ' + (afterLoss.reason ?? afterLoss.snapshot?.url ?? ''));
} finally {
  socket.close();
  chrome.kill('SIGKILL');
  main.close(); cross.close();
  try { fs.rmSync(path.join(out, 'tmp.jpg')); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(filesRoot, { recursive: true, force: true }); } catch {}
}
const failed = checks.filter(item => !item.ok);
fs.writeFileSync(path.join(out, 'summary' + (siteIsolation ? '' : '-no-site-isolation') + '.json'), JSON.stringify({ siteIsolation, passed: checks.length - failed.length, total: checks.length, checks }, null, 2));
console.log((failed.length ? 'FAILED ' : 'PASSED ') + (checks.length - failed.length) + '/' + checks.length);
process.exit(failed.length ? 1 : 0);
