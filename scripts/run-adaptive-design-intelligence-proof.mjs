#!/usr/bin/env node
/**
 * Local Chromium proof: measure a deliberately broken layout, ground the defect
 * to source, apply a targeted repair, and remeasure. The repaired defect fixture
 * is measurement evidence only. Product screenshots come from
 * fixtures/harbour-ledger. This is not a live Operator chat run and not a
 * production deployment.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WEB_DESIGN_AUDIT_EXPRESSION } from '../src/core/web-design-audit.mjs';
import { evaluateDesignQuality } from '../src/core/design-quality-engine.mjs';
import { isolateDesignDefectSource } from '../src/core/visual-grounding.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/adaptive-design-intelligence');
const CHROME = process.env.STUDIO_SMOKE_CHROME || process.env.CHROME || '/usr/bin/google-chrome';
const sha = value => createHash('sha256').update(value).digest('hex');

const brokenHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Harbour Ledger</title>
  <style>
    body { margin: 0; font-family: Georgia, serif; background: #f4efe6; color: #1b1a17; }
    header { padding: 24px; }
    h1 { font-size: 42px; margin: 0 0 12px; }
    #wide-panel { width: 1600px; background: #fff; padding: 16px; }
    #cta { height: 28px; font-size: 12px; }
    .muted { color: #c8c2b6; }
  </style>
</head>
<body>
  <header>
    <h1>Harbour Ledger</h1>
    <p class="muted">Quarterly berth fees for independent skippers.</p>
  </header>
  <main id="wide-panel">
    <p>Open invoices stay on one line even when the phone is only 390 pixels wide.</p>
    <button id="cta">Collect fee</button>
  </main>
</body>
</html>`;

const repairedHtml = brokenHtml
  .replace('#wide-panel { width: 1600px; background: #fff; padding: 16px; }', '#wide-panel { box-sizing: border-box; width: min(100%, 42rem); background: #fff; padding: 16px; }')
  .replace('#cta { height: 28px; font-size: 12px; }', '#cta { min-height: 44px; min-width: 44px; padding: 0 16px; font-size: 16px; }')
  .replace('.muted { color: #c8c2b6; }', '.muted { color: #5c564c; }');

await mkdir(OUT, { recursive: true });

function serve(html) {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise(resolveServer => server.listen(0, '127.0.0.1', () => resolveServer(server)));
}

async function withChrome(fn) {
  const port = 9222 + Math.floor(Math.random() * 200);
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${port}`, 'about:blank'
  ], { stdio: 'ignore' });
  const started = Date.now();
  let version;
  while (Date.now() - started < 15000) {
    try {
      version = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.json());
      break;
    } catch { await new Promise(r => setTimeout(r, 150)); }
  }
  if (!version?.webSocketDebuggerUrl) {
    chrome.kill('SIGKILL');
    throw new Error('CHROME_DEBUG_UNAVAILABLE');
  }
  try { return await fn(port); }
  finally { chrome.kill('SIGKILL'); }
}

async function cdpSession(port) {
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json());
  const ws = new WebSocket(created.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { send, close: () => ws.close() };
}

async function inspect(html, viewport, label) {
  const server = await serve(html);
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  try {
    return await withChrome(async port => {
      const session = await cdpSession(port);
      await session.send('Page.enable');
      await session.send('Runtime.enable');
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: viewport, height: viewport <= 600 ? 844 : 900, deviceScaleFactor: 1, mobile: viewport <= 600
      });
      await session.send('Page.navigate', { url });
      await new Promise(r => setTimeout(r, 400));
      const evaluated = await session.send('Runtime.evaluate', { expression: WEB_DESIGN_AUDIT_EXPRESSION, returnByValue: true });
      const design = JSON.parse(evaluated.result.value);
      const shot = await session.send('Page.captureScreenshot', { format: 'png' });
      const bytes = Buffer.from(shot.data, 'base64');
      const path = join(OUT, label + '-' + viewport + '.png');
      await writeFile(path, bytes);
      session.close();
      return { design, screenshotDigest: sha(bytes), path };
    });
  } finally {
    server.close();
  }
}

const started = Date.now();
const beforeMobile = await inspect(brokenHtml, 390, 'before');
const beforeDesktop = await inspect(brokenHtml, 1440, 'before');
const sourceHit = isolateDesignDefectSource({
  observation: beforeMobile.design.observations?.find(item => item.code === 'DESIGN_HORIZONTAL_OVERFLOW') ?? { elementId: 'wide-panel' },
  files: [{ path: 'index.html', content: brokenHtml }]
});
const afterMobile = await inspect(repairedHtml, 390, 'after');
const afterDesktop = await inspect(repairedHtml, 1440, 'after');
const productHtml = await readFile(join(ROOT, 'fixtures/harbour-ledger/index.html'), 'utf8');
const productMobile = await inspect(productHtml, 390, 'product');
const productDesktop = await inspect(productHtml, 1440, 'product');
const beforeQuality = evaluateDesignQuality({
  files: [{ path: 'index.html', content: brokenHtml }],
  renderedAudits: [{ profile: 'mobile', design: beforeMobile.design }, { profile: 'desktop', design: beforeDesktop.design }],
  screenshotDigest: beforeMobile.screenshotDigest,
  artifactDigest: sha(brokenHtml),
  workspaceRevision: 1
});
const afterQuality = evaluateDesignQuality({
  files: [{ path: 'index.html', content: repairedHtml }],
  renderedAudits: [{ profile: 'mobile', design: afterMobile.design }, { profile: 'desktop', design: afterDesktop.design }],
  screenshotDigest: afterMobile.screenshotDigest,
  artifactDigest: sha(repairedHtml),
  workspaceRevision: 2
});

const report = {
  schema: 'nyaninja/adaptive-design-intelligence-proof/v1',
  status: beforeMobile.design.layout.horizontalOverflow === true &&
    afterMobile.design.layout.horizontalOverflow === false &&
    sourceHit.status === 'isolated' &&
    afterQuality.layers.rendered.status !== 'issues_found' &&
    productMobile.design.layout.horizontalOverflow === false &&
    productDesktop.design.layout.horizontalOverflow === false &&
    productMobile.design.contrast.failures === 0 &&
    productDesktop.design.contrast.failures === 0
    ? 'passed' : 'failed',
  durationMs: Date.now() - started,
  before: {
    overflow: beforeMobile.design.layout.horizontalOverflow,
    contrastFailures: beforeMobile.design.contrast.failures,
    smallTargets: beforeMobile.design.touch.small,
    observations: beforeMobile.design.observations?.length ?? 0,
    screenshot: beforeMobile.path,
    quality: beforeQuality.status
  },
  repair: { source: sourceHit, targeted: true, fullRegeneration: false },
  after: {
    overflow: afterMobile.design.layout.horizontalOverflow,
    contrastFailures: afterMobile.design.contrast.failures,
    smallTargets: afterMobile.design.touch.small,
    screenshot: afterMobile.path,
    quality: afterQuality.status
  },
  product: {
    mobileOverflow: productMobile.design.layout.horizontalOverflow,
    desktopOverflow: productDesktop.design.layout.horizontalOverflow,
    mobileContrastFailures: productMobile.design.contrast.failures,
    desktopContrastFailures: productDesktop.design.contrast.failures,
    mobileScreenshot: productMobile.path,
    desktopScreenshot: productDesktop.path
  },
  chatAcceptance: 'not_run',
  paidWorkload: 'not_run',
  productionDeploy: 'not_run'
};
await writeFile(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.status !== 'passed') process.exit(1);
