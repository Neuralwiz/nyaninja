// Obsidian Studio visual smoke: captures the redesigned shell at the review
// viewports, checks overflow/composer/identity, and writes before/after evidence.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-obsidian');
const ARTIFACTS = '/opt/cursor/artifacts';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png'
};

await mkdir(OUTPUT, { recursive: true });
await mkdir(ARTIFACTS, { recursive: true });

const server = createServer(async (req, res) => {
  const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  if (path.startsWith('/v1/') || path.startsWith('/api/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(path.endsWith('/games') ? { ok: true, games: [] } : path.endsWith('/missions') ? { ok: true, missions: [] } : { ok: true, messages: [], activity: [], pendingRun: null }));
    return;
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    const body = await readFile(resolve(STUDIO, file));
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});
await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
const baseUrl = 'http://127.0.0.1:' + server.address().port + '/';

const viewports = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '390x844', width: 390, height: 844 },
  { name: '360x740', width: 360, height: 740 }
];

const report = {
  schema: 'nyaninja/studio-obsidian-visual/v1',
  status: 'passed',
  cssBytes: (await readFile(resolve(STUDIO, 'studio.css'))).byteLength,
  jsBytes: (await readFile(resolve(STUDIO, 'studio.js'))).byteLength,
  viewports: []
};

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.STUDIO_SMOKE_CHROME || undefined
});
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', error => pageErrors.push(error.message));

async function shot(name, { animations = 'disabled' } = {}) {
  const file = resolve(OUTPUT, name + '.png');
  await page.screenshot({ path: file, fullPage: false, animations });
  await copyFile(file, resolve(ARTIFACTS, 'obsidian-' + name + '.png'));
}

try {
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForSelector('#operator');
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => {
      window.__lcp = null;
      window.__cls = 0;
      new PerformanceObserver(list => {
        const last = list.getEntries().at(-1);
        if (last) window.__lcp = last.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.waitForTimeout(200);

    const metrics = await page.evaluate(() => {
      const box = sel => {
        const node = document.querySelector(sel);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height, right: rect.right, bottom: rect.bottom };
      };
      return {
        overflowX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
        composer: box('#commandForm'),
        send: box('.send'),
        brand: box('.studio-brand'),
        brandDisplay: getComputedStyle(document.querySelector('.studio-brand')).display,
        brandContext: (() => {
          const node = document.querySelector('.studio-brand-context');
          return node ? { text: node.textContent, truncated: node.scrollWidth > node.clientWidth + 1 } : null;
        })(),
        identity: box('.identity'),
        lcp: window.__lcp,
        cls: window.__cls,
        ink0: getComputedStyle(document.documentElement).getPropertyValue('--ink-0').trim(),
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
      };
    });

    assert.equal(metrics.overflowX, 0, viewport.name + ': horizontal overflow');
    assert.ok(metrics.composer && metrics.composer.x >= 12 && metrics.composer.right <= viewport.width - 12, viewport.name + ': composer gutters');
    assert.equal(metrics.ink0, '#000000', viewport.name + ': black chat canvas token');
    assert.equal(metrics.accent, '#2ee56a', viewport.name + ': NyaNinja identity accent token');
    if (viewport.width <= 700) {
      assert.equal(metrics.brandDisplay, 'flex', viewport.name + ': phone identity missing');
      assert.equal(metrics.brandContext?.truncated, false, viewport.name + ': phone identity truncated');
      assert.ok(metrics.send.h >= 44 && metrics.send.w >= 44, viewport.name + ': send target');
    } else {
      assert.equal(metrics.brandDisplay, 'flex', viewport.name + ': desktop identity missing');
    }
    if (metrics.cls != null) assert.ok(metrics.cls < 0.1, viewport.name + ': CLS ' + metrics.cls);
    if (metrics.lcp != null) assert.ok(metrics.lcp < 2500, viewport.name + ': LCP ' + metrics.lcp);

    await shot('home-' + viewport.name);

    await page.locator('#studioMenuToggle').click();
    await page.waitForFunction(() => !document.querySelector('#studioRail').hidden);
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished' || animation.effect?.getTiming().iterations === Infinity));
    await shot('menu-' + viewport.name);
    await page.keyboard.press('Escape');

    await page.locator('#studioToggle').click();
    await page.waitForFunction(() => document.querySelector('#studio').classList.contains('studio-open'));
    await page.locator('#gameRoom').evaluate(scene => Promise.race([
      Promise.all(scene.getAnimations().map(animation => animation.finished.catch(() => {}))),
      new Promise(resolve => setTimeout(resolve, 500))
    ]));
    await page.waitForTimeout(80);
    if (viewport.width <= 700) {
      const chrome = await page.evaluate(() => {
        const box = sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        const overlaps = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        const close = box('#studioClose');
        const toggle = box('#studioToggle');
        const menu = box('#studioMenuToggle');
        const hit = document.elementFromPoint((close.left + close.right) / 2, (close.top + close.bottom) / 2);
        return { close, toggle, menu, overlapsToggle: overlaps(close, toggle), overlapsMenu: overlaps(close, menu), closeOnTop: hit === document.querySelector('#studioClose') || document.querySelector('#studioClose').contains(hit) };
      });
      assert.equal(chrome.overlapsToggle, false, viewport.name + ': Studio close overlaps the workspace toggle ' + JSON.stringify(chrome));
      assert.equal(chrome.closeOnTop, true, viewport.name + ': Studio close is covered ' + JSON.stringify(chrome));
    }
    const shell = await page.evaluate(() => {
      const studio = document.querySelector('#studio');
      const scene = document.querySelector('#gameRoom').getBoundingClientRect();
      const files = document.querySelector('#workspaceTabFiles')?.getBoundingClientRect();
      return { scrollLeft: studio.scrollLeft, scrollWidth: studio.scrollWidth, clientWidth: studio.clientWidth, sceneX: scene.x, filesLeft: files ? files.left : null };
    });
    assert.equal(shell.scrollLeft, 0, viewport.name + ': Studio shell scrolled sideways ' + JSON.stringify(shell));
    if (viewport.width <= 700) {
      assert.ok(Math.abs(shell.sceneX) < 1, viewport.name + ': phone Studio is shifted ' + JSON.stringify(shell));
      assert.ok(shell.filesLeft >= 0, viewport.name + ': workspace tabs are clipped ' + JSON.stringify(shell));
    }
    await shot('studio-' + viewport.name, { animations: 'allow' });

    report.viewports.push({ ...viewport, ...metrics });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.locator('#commandInput').focus();
  await page.evaluate(() => {
    document.documentElement.classList.add('keyboard-open');
    document.documentElement.style.setProperty('--kb', '280px');
    document.documentElement.style.setProperty('--vvh', '564px');
    document.documentElement.style.setProperty('--vvbottom', '564px');
  });
  const keyboardComposer = await page.locator('#commandForm').boundingBox();
  assert.ok(keyboardComposer && keyboardComposer.y + keyboardComposer.height <= 844, 'keyboard composer remains on screen');
  await shot('keyboard-390x844');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.evaluate(() => {
    const log = document.getElementById('chatLog');
    log.classList.add('active');
    for (let i = 0; i < 12; i++) {
      const user = document.createElement('article');
      user.className = 'chat-message user';
      user.innerHTML = '<div class="message-body">Lång prompt ' + (i + 1) + ' för layoutgranskning.</div>';
      const assistant = document.createElement('article');
      assistant.className = 'chat-message assistant';
      assistant.innerHTML = '<div class="message-body markdown"><p>Svar ' + (i + 1) + '.</p><div class="code-block"><div class="code-bar"><span>js</span></div><pre><code>export const n = ' + i + ';</code></pre></div></div>';
      log.append(user, assistant);
    }
    log.scrollTop = log.scrollHeight;
  });
  await shot('conversation-1440x900');
  const conversationOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.equal(conversationOverflow, 0, 'conversation overflow');

  assert.equal(pageErrors.length, 0, 'page errors: ' + pageErrors.join('; '));
} catch (error) {
  report.status = 'failed';
  report.error = String(error && error.stack || error);
  await writeFile(resolve(OUTPUT, 'studio-obsidian-proof.json'), JSON.stringify(report, null, 2));
  throw error;
} finally {
  await browser.close();
  server.close();
}

await writeFile(resolve(OUTPUT, 'studio-obsidian-proof.json'), JSON.stringify(report, null, 2));
await writeFile(resolve(ARTIFACTS, 'studio-obsidian-proof.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: report.status, cssBytes: report.cssBytes, viewports: report.viewports.map(v => ({ name: v.name, overflowX: v.overflowX, lcp: v.lcp, cls: v.cls })) }, null, 2));
