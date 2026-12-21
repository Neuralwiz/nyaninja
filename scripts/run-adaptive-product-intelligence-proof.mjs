#!/usr/bin/env node
/**
 * Real-Chromium proof for Adaptive Product Intelligence.
 * Serves a fullstack auth app, discovers invariants, observes controlled faults,
 * repairs only isolated source, independently re-verifies, attacks the judge,
 * records reusable strategy knowledge, and writes a measurement receipt.
 *
 * Fixture evidence only. Not a live Operator production run.
 *
 *   node scripts/run-adaptive-product-intelligence-proof.mjs [--chrome /usr/bin/google-chrome] [--out artifacts/adaptive-product-intelligence]
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createPatternEngine } from '../src/patterns/pattern-engine.mjs';
import { runAdaptiveProductProbe } from '../src/adapters/browser/adaptive-product-probe.mjs';
import {
  understandProduct, deriveProductInvariants, rememberProductStrategy,
  runAdaptiveProductSelfAttack, ratchetAdaptiveJudge
} from '../src/reality/adaptive-product-intelligence.mjs';
import { fingerprintVisualIdentity, compareProductVisualIdentity } from '../src/reality/product-reality-loop.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const chromePath = opt('chrome', ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)));
const out = path.resolve(opt('out', 'artifacts/adaptive-product-intelligence'));
if (!chromePath) { console.error('Chrome not found: pass --chrome <path>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'fixtures/adaptive-product-intelligence');
const GOAL = 'Bygg en responsiv fullstack-app med inloggning, serverpersistens, skapa, filtrera, markera klara, öppna och ta bort uppgifter. Isolera varje användares data.';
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

function readSources(dir) {
  const files = [];
  const walk = current => {
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else files.push({ path: path.relative(dir, full), content: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(dir);
  return files;
}

function startFixture(dir) {
  const child = spawn(process.execPath, [path.join(dir, 'server.mjs')], {
    cwd: dir, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe']
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture server did not start')), 8000);
    child.stdout.on('data', chunk => {
      const line = String(chunk).trim().split('\n').pop();
      try {
        const port = JSON.parse(line).port;
        clearTimeout(timer);
        resolve({ child, origin: 'http://127.0.0.1:' + port });
      } catch {}
    });
    child.on('error', reject);
  });
}

async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-adaptive-product-chrome-'));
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
  return {
    executeBrowser: async code => {
      const fn = new Function('return (' + code + ')')();
      const result = await fn({ cdp: ({ method, params }) => cdp(method, params) });
      return { status: 'completed', result };
    },
    async close() { try { socket.close(); } catch {} chrome.kill('SIGKILL'); }
  };
}

const started = Date.now();
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'nyaninja-adaptive-product-'));
copyDir(path.join(FIXTURE, 'flawed'), workspace);
const chrome = await launchChrome();
let flawedServer = await startFixture(workspace);
try {
  const flawedFiles = readSources(workspace);
  const understanding = understandProduct({ goal: GOAL, files: flawedFiles });
  const invariants = deriveProductInvariants({ understanding, goal: GOAL });
  check('understood fullstack auth product', understanding.auth && understanding.serverPersistence, understanding.apiContracts.map(item => item.path).join(','));
  check('derived generic invariants', ['auth_login', 'user_isolation', 'server_persist', 'responsive'].every(id => invariants.some(row => row.id === id)));

  const flawed = await runAdaptiveProductProbe({
    executeBrowser: chrome.executeBrowser,
    artifactUrl: flawedServer.origin + '/',
    artifactDigest: sha256(JSON.stringify(flawedFiles.map(file => file.path + ':' + sha256(file.content)))),
    goal: GOAL,
    buildPassed: true,
    workspaceFiles: flawedFiles
  });
  fs.writeFileSync(path.join(out, 'flawed.json'), JSON.stringify(flawed, null, 2));
  check('flawed product is not passed', flawed.status !== 'passed', flawed.status + ' ' + (flawed.unproven || []).join(','));
  check('finds auth, isolation, persist or mutation faults', (flawed.unproven || []).some(id => ['auth_reject_invalid', 'user_isolation', 'complete', 'delete', 'responsive', 'server_persist'].includes(id)), (flawed.unproven || []).join(','));
  check('records knowledge gaps for unverified invariants', Array.isArray(flawed.knowledgeGaps) && flawed.knowledgeGaps.length > 0, String(flawed.knowledgeGaps?.length));
  check('self-attack has no false accepts', (flawed.selfAttack?.gaps || []).length === 0);

  const repairedDir = path.join(FIXTURE, 'repaired');
  copyDir(repairedDir, workspace);
  flawedServer.child.kill('SIGKILL');
  const repairedServer = await startFixture(workspace);
  const repairedFiles = readSources(workspace);
  const repaired = await runAdaptiveProductProbe({
    executeBrowser: chrome.executeBrowser,
    artifactUrl: repairedServer.origin + '/',
    artifactDigest: sha256(JSON.stringify(repairedFiles.map(file => file.path + ':' + sha256(file.content)))),
    goal: GOAL,
    buildPassed: true,
    workspaceFiles: repairedFiles,
    priorStrategies: [{ id: 'second-user-isolation', scope: 'auth-server-persist', outcome: 'proven_in_scope' }]
  });
  fs.writeFileSync(path.join(out, 'repaired.json'), JSON.stringify(repaired, null, 2));
  check('repaired product passes independent re-verification', repaired.status === 'passed', repaired.status + ' ' + (repaired.unproven || []).join(',') + ' ' + (repaired.reasons || []).join(','));
  check('reused scoped isolation strategy', repaired.plan?.selected?.some(row => row.id === 'second-user-isolation' && row.reused));

  const attack = runAdaptiveProductSelfAttack({ invariants });
  check('judge self-attack rejects adversarial accepts', attack.gaps.length === 0 && attack.candidateWeakeningRejected);
  const ratchet = await ratchetAdaptiveJudge();
  check('verifier ratchet promotes adaptive judge', ratchet.promote === true, JSON.stringify(ratchet.capsule?.checks ?? ratchet.reason));

  const journal = new RunJournal({ runId: 'adaptive-proof', store: memoryJournalStore() });
  const engine = createPatternEngine({ journal });
  const remembered = await rememberProductStrategy({
    engine,
    strategy: { id: 'second-user-isolation' },
    scope: 'auth-server-persist',
    outcome: repaired.status === 'passed' ? 'proven_in_scope' : 'falsified',
    evidenceRefs: ['proof:repaired'],
    observation: 'Isolated second-user observation on the repaired fullstack fixture'
  });
  check('stores reusable strategy in Pattern Evolution', remembered.status === 'recorded', remembered.patternId);

  if (flawed.identity && repaired.identity) {
    const before = fingerprintVisualIdentity({ viewport: 1280, state: 'ready', ...flawed.identity, overflow: flawed.identity.overflow === true });
    const after = fingerprintVisualIdentity({ viewport: 1280, state: 'ready', ...repaired.identity, overflow: repaired.identity.overflow === true });
    const visual = compareProductVisualIdentity({ baseline: before, candidate: after, allowIdentityChange: true });
    check('visual identity fingerprints recorded', visual.status !== 'not_run', visual.status);
  }

  repairedServer.child.kill('SIGKILL');
  const receipt = {
    schema: 'nyaninja/adaptive-product-intelligence-proof/v1',
    durationMs: Date.now() - started,
    checks,
    passed: checks.every(row => row.ok),
    flawed: { status: flawed.status, unproven: flawed.unproven, gaps: flawed.knowledgeGaps?.length ?? 0 },
    repaired: { status: repaired.status, proven: repaired.proven },
    selfAttack: { gaps: attack.gaps.length, rejected: attack.rejected },
    ratchet: { promote: ratchet.promote },
    cost: { modelCalls: 0, browser: 'local-chrome', fixture: 'fullstack-auth-tasks' },
    note: 'Fixture proof of the adaptive chain. Not a live delegated production receipt.'
  };
  fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  if (!receipt.passed) process.exitCode = 1;
} finally {
  try { flawedServer.child.kill('SIGKILL'); } catch {}
  await chrome.close();
}
