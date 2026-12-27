import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-redesign');
const ARTIFACTS = '/opt/cursor/artifacts';
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/chat/chat.css', ['chat/chat.css', 'text/css; charset=utf-8']],
  ['/assets.css', ['assets.css', 'text/css; charset=utf-8']],
  ['/studio.css', ['studio.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/studio.js', ['studio.js', 'text/javascript; charset=utf-8']],
  ['/studio-journal-progress.js', ['studio-journal-progress.js', 'text/javascript; charset=utf-8']],
  ['/workspace-sync.js', ['workspace-sync.js', 'text/javascript; charset=utf-8']],
  ['/assets.js', ['assets.js', 'text/javascript; charset=utf-8']],
  ['/credits.js', ['credits.js', 'text/javascript; charset=utf-8']],
  ['/finance.js', ['finance.js', 'text/javascript; charset=utf-8']],
  ['/finance.css', ['finance.css', 'text/css; charset=utf-8']],
  ['/sonic.js', ['sonic.js', 'text/javascript; charset=utf-8']],
  ['/fonts/geist.woff2', ['fonts/geist.woff2', 'font/woff2']],
  ['/fonts/geist-mono.woff2', ['fonts/geist-mono.woff2', 'font/woff2']]
]);

const server = createServer(async (request, response) => {
  let pathname;
  try { pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname; }
  catch { response.writeHead(400).end(); return; }
  const asset = assets.get(pathname);
  if (!asset) { response.writeHead(404).end('Not found'); return; }
  try {
    const body = await readFile(resolve(STUDIO, asset[0]));
    response.writeHead(200, { 'content-type': asset[1], 'cache-control': 'no-store' });
    response.end(body);
  } catch { response.writeHead(500).end('Asset unavailable'); }
});
await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
const baseUrl = 'http://127.0.0.1:' + server.address().port + '/';
const widths = [390, 430, 768, 1440];
const report = { schema: 'nyaninja/studio-redesign-visual/v1', status: 'passed', shots: [] };
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await mkdir(OUTPUT, { recursive: true });
  await mkdir(ARTIFACTS, { recursive: true });
  for (const width of widths) {
    const height = width <= 430 ? 844 : width === 768 ? 1024 : 900;
    await page.setViewportSize({ width, height });
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForSelector('#operator');
    await page.evaluate(() => document.fonts.ready);
    const home = `home-${width}.png`;
    await page.screenshot({ path: resolve(OUTPUT, home), fullPage: false });
    await copyFile(resolve(OUTPUT, home), resolve(ARTIFACTS, `studio-redesign-${home}`));

    await page.evaluate(() => {
      const preview = document.getElementById('projectPreview');
      const frame = document.getElementById('projectPreviewFrame');
      preview.classList.add('active');
      document.getElementById('studio').classList.add('studio-open', 'preview-active', 'preview-expanded', 'play-chat-open');
      frame.srcdoc = `<!doctype html><html><body style="margin:0;background:linear-gradient(160deg,#1a1c20,#0d0e11);color:#d1d3d7;font:16px/1.4 system-ui;display:grid;place-items:center;height:100vh"><div style="text-align:center"><div style="font-size:28px;font-weight:600;color:#f0b07a">Askvakt</div><p style="opacity:.7">Preview surface</p></div></body></html>`;
      document.getElementById('previewState').hidden = true;
      document.getElementById('playChatToggle').hidden = false;
    });
    await page.waitForTimeout(120);
    const chrome = await page.evaluate(() => {
      const bar = document.getElementById('previewChrome');
      const box = bar.getBoundingClientRect();
      const buttons = [...bar.querySelectorAll('button')].map(btn => ({
        label: btn.getAttribute('aria-label'),
        w: Math.round(btn.getBoundingClientRect().width),
        h: Math.round(btn.getBoundingClientRect().height),
        textVisible: [...btn.querySelectorAll('span')].some(span => getComputedStyle(span).display !== 'none')
      }));
      return { top: Math.round(box.top), right: Math.round(innerWidth - box.right), width: Math.round(box.width), height: Math.round(box.height), buttons };
    });
    assert.ok(chrome.width < 200, 'chrome strip stays compact at ' + width);
    assert.ok(chrome.buttons.every(btn => !btn.textVisible), 'icon-only labels stay visually hidden at ' + width);
    assert.ok(chrome.buttons.every(btn => btn.w >= 32 && btn.h >= 32), 'controls stay tappable at ' + width);
    const play = `preview-${width}.png`;
    await page.screenshot({ path: resolve(OUTPUT, play), fullPage: false });
    await copyFile(resolve(OUTPUT, play), resolve(ARTIFACTS, `studio-redesign-${play}`));
    report.shots.push({ width, home, play, chrome });
  }
  await writeFile(resolve(OUTPUT, 'studio-redesign-proof.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
