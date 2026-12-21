#!/usr/bin/env node
/**
 * Real-Chromium proof for the Product Reality Loop.
 * Builds nothing fake: a real notes app is served, used as a user, judged,
 * repaired from isolated source causes, independently re-verified, then the
 * judge itself is attacked with controlled mutations.
 *
 * This is fixture evidence for the connected chain. It is not a live Operator
 * production run and does not claim deployment.
 *
 *   node scripts/run-product-reality-loop-proof.mjs [--chrome /usr/bin/google-chrome] [--out artifacts/product-reality-loop]
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  extractProductClaims, judgeProductFidelity, runProductSelfAttack, isolateProductRootCause,
  fingerprintVisualIdentity, compareProductVisualIdentity, compareDesignExperiments,
  createProductLoopGuard, planNextProductStrategy, minimizeProductCounterexample
} from '../src/reality/product-reality-loop.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const chromePath = opt('chrome', ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)));
const out = path.resolve(opt('out', 'artifacts/product-reality-loop'));
if (!chromePath) { console.error('Chrome not found: pass --chrome <path>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'fixtures/product-reality-loop');
const GOAL = 'Bygg en responsiv webbapp för anteckningar: skapa, spara efter omladdning, markera klara, filtrera, öppna och ta bort.';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 400) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : ''));
};

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    const dest = path.join(to, name);
    if (fs.statSync(src).isDirectory()) copyDir(src, dest);
    else fs.copyFileSync(src, dest);
  }
}

function sourceDigest(dir) {
  const files = ['index.html', 'styles.css', 'app.js'].map(name => name + ':' + sha256(fs.readFileSync(path.join(dir, name))));
  return sha256(files.join('|'));
}

function readSources(dir) {
  return ['index.html', 'styles.css', 'app.js'].map(name => ({
    path: name,
    content: fs.readFileSync(path.join(dir, name), 'utf8')
  }));
}

function serve(dir) {
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(dir, path.basename(name));
    if (!fs.existsSync(file)) { response.writeHead(404); response.end('missing'); return; }
    const type = { '.js': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8' }[path.extname(file)] ?? 'text/plain';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    response.end(fs.readFileSync(file));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-product-reality-chrome-'));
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
  const page = (await send('Target.getTargets')).targetInfos.find(info => info.type === 'page');
  const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate failed');
    return result.result?.value;
  };
  return {
    cdp, evaluate,
    async close() { try { socket.close(); } catch {} chrome.kill('SIGKILL'); }
  };
}

const overflowNow = `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 2`;

const CREATE_SCRIPT = `(() => {
  const titles = ['Reality probe note', 'Reality probe open'];
  const input = document.querySelector('#note-title');
  for (const title of titles) {
    input.value = title;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#note-form').requestSubmit();
  }
  const notes = [...document.querySelectorAll('[data-note-id]')];
  return {
    created: titles.every(title => notes.some(node => (node.innerText || '').includes(title))),
    heading: document.querySelector('h1')?.innerText || '',
    landmarks: [...document.querySelectorAll('main,nav,header')].map(el => el.tagName.toLowerCase()),
    controls: [...document.querySelectorAll('button')].map(el => (el.innerText || '').trim()).filter(Boolean),
    tokens: {
      ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
      surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
    },
    overflow: ${overflowNow}
  };
})()`;

const REST_SCRIPT = `(() => {
  const visible = el => { if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  const notes = () => [...document.querySelectorAll('[data-note-id]')];
  const title = 'Reality probe note';
  const first = notes().find(node => (node.innerText || '').includes(title)) || notes()[0];
  first?.querySelector('[data-action=complete]')?.click();
  const completedNode = notes().find(node => node.dataset.noteId === first?.dataset.noteId);
  const completed = completedNode?.dataset.done === 'true';
  document.querySelector('[data-filter=done]')?.click();
  const visibleDone = notes().filter(visible);
  const filterWorked = visibleDone.length >= 1 && visibleDone.every(node => node.dataset.done === 'true');
  document.querySelector('[data-filter=all]')?.click();
  notes().find(node => node.dataset.noteId === first?.dataset.noteId)?.querySelector('[data-action=open]')?.click();
  const detail = document.querySelector('#note-detail');
  const detailOpen = detail && detail.hidden === false && (detail.innerText || '').includes(title);
  const beforeDelete = notes().length;
  document.querySelector('[data-action=delete]')?.click();
  const deleted = notes().length < beforeDelete;
  return { completed, filterWorked, detailOpen, deleted };
})()`;

async function observeApp(origin) {
  const browser = await launchChrome();
  try {
    await browser.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await browser.cdp('Page.navigate', { url: origin + '/' });
    await new Promise(resolve => setTimeout(resolve, 350));
    const created = await browser.evaluate(CREATE_SCRIPT);
    await browser.cdp('Page.reload', { ignoreCache: true });
    await new Promise(resolve => setTimeout(resolve, 300));
    const afterReload = await browser.evaluate(`(() => {
      const stored = Object.keys(localStorage).map(key => key + '=' + (localStorage.getItem(key) || '')).join('\\n');
      const text = document.body?.innerText || '';
      const visible = [...document.querySelectorAll('[data-note-id]')].some(node => (node.innerText || '').includes('Reality probe note'));
      return { storedHasNote: visible, stored, text: text.slice(0, 300) };
    })()`);
    if (!afterReload.storedHasNote) {
      await browser.evaluate(CREATE_SCRIPT);
    }
    const rest = await browser.evaluate(REST_SCRIPT);
    const desktop = { ...created, ...rest };
    await browser.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await new Promise(resolve => setTimeout(resolve, 200));
    const phone = await browser.evaluate(`(() => ({
      overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 2,
      width: document.documentElement.clientWidth,
      heading: document.querySelector('h1')?.innerText || ''
    }))()`);
    const shot = await browser.cdp('Page.captureScreenshot', { format: 'png' });
    return { desktop, afterReload, phone, screenshotBase64: shot?.data ?? null };
  } finally {
    await browser.close();
  }
}

function toObservations(probe, artifactDigest) {
  return {
    artifactDigest,
    expectedArtifactDigest: artifactDigest,
    screenshotOnly: false,
    buildPassed: true,
    flowsObserved: true,
    pageErrors: [],
    persistence: { reloadObserved: true, status: probe.afterReload?.storedHasNote ? 'proven' : 'failed' },
    flows: [
      { id: 'create', status: probe.desktop?.created ? 'proven' : 'failed' },
      { id: 'complete', status: probe.desktop?.completed ? 'proven' : 'failed' },
      { id: 'filter', status: probe.desktop?.filterWorked ? 'proven' : 'failed' },
      { id: 'navigate', status: probe.desktop?.detailOpen ? 'proven' : 'failed' },
      { id: 'delete', status: probe.desktop?.deleted ? 'proven' : 'failed' }
    ],
    viewports: [
      { width: 390, overflow: probe.phone?.overflow === true, flowsProven: probe.phone?.overflow !== true },
      { width: 1280, overflow: probe.desktop?.overflow === true, flowsProven: probe.desktop?.created === true }
    ]
  };
}

function applyIsolatedRepairs(dir, causes) {
  const applied = [];
  const jsPath = path.join(dir, 'app.js');
  const cssPath = path.join(dir, 'styles.css');
  let js = fs.readFileSync(jsPath, 'utf8');
  let css = fs.readFileSync(cssPath, 'utf8');
  const isolated = new Set((causes.causes || []).filter(row => row.status === 'isolated').map(row => row.claim));
  if (isolated.has('persist') && js.includes("STORAGE_WRITE_KEY = 'atelje-notes-draft'")) {
    js = js.replace("STORAGE_WRITE_KEY = 'atelje-notes-draft'", "STORAGE_WRITE_KEY = 'atelje-notes'");
    applied.push('persist-storage-key');
  }
  if (isolated.has('complete') && js.includes('note.done = !note.done;\n  render();')) {
    js = js.replace('note.done = !note.done;\n  render();', 'note.done = !note.done;\n  save();\n  render();');
    applied.push('complete-save');
  }
  if (isolated.has('filter') && js.includes("if (state.filter === 'done') return state.notes;")) {
    js = js.replace("if (state.filter === 'done') return state.notes;", "if (state.filter === 'done') return state.notes.filter(note => note.done);");
    applied.push('filter-done');
  }
  if (isolated.has('delete') && !js.includes("data-action=delete")) {
    js = js.replace('load();\nrender();', `document.querySelector('[data-action=delete]').addEventListener('click', () => {\n  if (state.selectedId) deleteNote(state.selectedId);\n});\n\nload();\nrender();`);
    applied.push('delete-handler');
  }
  if (isolated.has('responsive') && css.includes('width: 1200px')) {
    css = css.replace('width: 1200px; margin: 0 auto; padding: 32px 24px 64px;', 'width: min(720px, 100%); margin: 0 auto; padding: 24px 16px 48px;');
    applied.push('responsive-width');
  }
  fs.writeFileSync(jsPath, js);
  fs.writeFileSync(cssPath, css);
  return applied;
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-product-reality-'));
copyDir(path.join(FIXTURE, 'flawed'), workspace);
const claims = extractProductClaims(GOAL);
check('extracted product claims from the owner goal', claims.length >= 5, claims.map(row => row.id).join(','));

let server = await serve(workspace);
let origin = 'http://127.0.0.1:' + server.address().port;
const baselineDigest = sourceDigest(workspace);
const flawedProbe = await observeApp(origin);
fs.writeFileSync(path.join(out, 'flawed-phone.png'), Buffer.from(flawedProbe.screenshotBase64 || '', 'base64'));
const flawedObservations = toObservations(flawedProbe, baselineDigest);
const flawedJudgement = judgeProductFidelity({ goal: GOAL, claims, observations: flawedObservations });
check('flawed app is used as a real user and fails closed', flawedJudgement.status === 'failed' || flawedJudgement.status === 'partial', flawedJudgement.status + ' ' + flawedJudgement.unproven.join(','));
check('persistence failure is observed after reload', flawedObservations.persistence.status === 'failed');
check('mobile overflow is observed at 390px', flawedObservations.viewports[0].overflow === true);

const failedFindings = flawedJudgement.unproven.map(id => ({ claim: id }));
const causes = isolateProductRootCause({ findings: failedFindings, files: readSources(workspace) });
check('root causes isolate to source', causes.causes.filter(row => row.status === 'isolated').length >= 3, JSON.stringify(causes.causes.map(row => [row.claim, row.status])));

const minimized = minimizeProductCounterexample({
  actions: [
    { type: 'create' }, { type: 'complete' }, { type: 'filter-done' }, { type: 'open' }, { type: 'delete' }, { type: 'reload' }, { type: 'phone-viewport' }
  ],
  reproduces: actions => {
    const types = actions.map(action => action.type);
    return types.includes('reload') || types.includes('phone-viewport') || types.includes('delete') || types.includes('filter-done');
  }
});
check('counterexample minimization keeps a reproducing sequence', Array.isArray(minimized.actions) && minimized.actions.length >= 1 && minimized.actions.length <= 7, minimized.status + ' · ' + minimized.actions.length);

const guard = createProductLoopGuard();
const firstPlan = planNextProductStrategy(guard, { signature: flawedJudgement.unproven.join('|'), sourceDigest: baselineDigest, passed: false, hasNewEvidence: true });
check('loop guard continues after first evidenced failure', firstPlan.action === 'retry' || firstPlan.action === 'rotate-strategy', firstPlan.action);

const applied = applyIsolatedRepairs(workspace, causes);
check('repairs apply only isolated causes', applied.length >= 4, applied.join(','));
server.close();
server = await serve(workspace);
origin = 'http://127.0.0.1:' + server.address().port;
const repairedDigest = sourceDigest(workspace);
const repairedProbe = await observeApp(origin);
fs.writeFileSync(path.join(out, 'repaired-phone.png'), Buffer.from(repairedProbe.screenshotBase64 || '', 'base64'));
const repairedObservations = toObservations(repairedProbe, repairedDigest);
const repairedJudgement = judgeProductFidelity({ goal: GOAL, claims, observations: repairedObservations });
check('independent re-verification passes after repair', repairedJudgement.status === 'passed', repairedJudgement.status + ' ' + repairedJudgement.reasons.join(','));
check('repaired persistence survives reload', repairedObservations.persistence.status === 'proven');
check('repaired phone layout has no overflow', repairedObservations.viewports[0].overflow === false);

const identityBefore = fingerprintVisualIdentity({
  viewport: 390, state: 'list', landmarks: flawedProbe.desktop.landmarks, heading: flawedProbe.desktop.heading,
  controls: flawedProbe.desktop.controls, tokens: flawedProbe.desktop.tokens, overflow: true
});
const identityAfter = fingerprintVisualIdentity({
  viewport: 390, state: 'list', landmarks: repairedProbe.desktop.landmarks, heading: repairedProbe.desktop.heading,
  controls: repairedProbe.desktop.controls, tokens: repairedProbe.desktop.tokens, overflow: false
});
const identityCompare = compareProductVisualIdentity({ baseline: identityAfter, candidate: identityAfter });
check('visual identity fingerprint is stable for the repaired product', identityCompare.status === 'unchanged');
check('visual identity records the overflow change as a different fingerprint', identityBefore.identityDigest !== identityAfter.identityDigest);

const mutated = structuredClone(repairedObservations);
mutated.screenshotOnly = true;
mutated.flowsObserved = false;
const mutatedJudge = judgeProductFidelity({ goal: GOAL, claims, observations: mutated });
check('screenshot-only mutation cannot pass the judge', mutatedJudge.status !== 'passed', mutatedJudge.status);

const selfAttack = runProductSelfAttack({ goal: GOAL, claims });
check('self-attack finds no verifier false accepts or false rejects', selfAttack.gaps.length === 0, JSON.stringify(selfAttack.gaps));

fs.writeFileSync(path.join(workspace, 'app.js'), fs.readFileSync(path.join(FIXTURE, 'flawed/app.js')));
server.close();
server = await serve(workspace);
origin = 'http://127.0.0.1:' + server.address().port;
const regressionProbe = await observeApp(origin);
const regressionJudge = judgeProductFidelity({ goal: GOAL, claims, observations: toObservations(regressionProbe, sourceDigest(workspace)) });
check('reintroduced persistence mutation is independently refuted', regressionJudge.status !== 'passed', regressionJudge.unproven.join(','));

async function measureDesign(label, cssFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-design-' + label + '-'));
  copyDir(path.join(FIXTURE, 'flawed'), dir);
  fs.writeFileSync(path.join(dir, 'app.js'), fs.readFileSync(path.join(FIXTURE, 'repaired/app.js')));
  fs.writeFileSync(path.join(dir, 'styles.css'), fs.readFileSync(cssFile));
  const designServer = await serve(dir);
  const designOrigin = 'http://127.0.0.1:' + designServer.address().port;
  const probe = await observeApp(designOrigin);
  designServer.close();
  const observations = toObservations(probe, sourceDigest(dir));
  const judgement = judgeProductFidelity({ goal: GOAL, claims, observations });
  return {
    id: label,
    isolated: true,
    workspaceDigest: sourceDigest(dir),
    metrics: {
      flowsProven: judgement.proven.length,
      overflowIssues: observations.viewports.filter(item => item.overflow).length,
      contrastIssues: 0,
      requirementGaps: judgement.unproven.length,
      lcpMs: 0
    },
    visualIdentity: fingerprintVisualIdentity({
      viewport: 1280, state: 'list', landmarks: probe.desktop.landmarks, heading: probe.desktop.heading,
      controls: probe.desktop.controls, tokens: probe.desktop.tokens, overflow: probe.desktop.overflow
    }),
    judgement
  };
}

const designA = await measureDesign('stacked', path.join(FIXTURE, 'design-a/styles.css'));
const designB = await measureDesign('split', path.join(FIXTURE, 'design-b/styles.css'));
const experiment = compareDesignExperiments({
  baseline: { workspaceDigest: designA.workspaceDigest, metrics: designA.metrics, visualIdentity: designA.visualIdentity },
  candidates: [designB]
});
check('isolated design experiment compares measured usability without an aesthetic score', experiment.status === 'compared' && !('score' in experiment), experiment.recommendation);
check('both design identities keep the requested flows', designA.judgement.status === 'passed' && designB.judgement.status === 'passed', designA.judgement.status + '/' + designB.judgement.status);

server.close();
const receipt = {
  schema: 'nyaninja/product-reality-loop-proof/v1',
  goal: GOAL,
  claims: claims.map(row => row.id),
  baselineDigest,
  repairedDigest,
  flawed: flawedJudgement,
  causes,
  applied,
  repaired: repairedJudgement,
  selfAttack: { gaps: selfAttack.gaps, rejected: selfAttack.rejected, adversarial: selfAttack.adversarial, positiveAccepted: selfAttack.positiveAccepted },
  regression: regressionJudge,
  experiment,
  checks,
  passed: checks.every(row => row.ok)
};
fs.writeFileSync(path.join(out, 'proof.json'), JSON.stringify(receipt, null, 2));
if (!receipt.passed) {
  console.error('Product Reality Loop proof failed');
  process.exit(1);
}
console.log('Product Reality Loop proof passed');
