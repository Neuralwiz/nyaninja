// Studio on a phone with the on-screen keyboard: serves the real Studio, replaces window.visualViewport with
// one that behaves like iOS Safari (the keyboard covers the page without resizing it, and Safari may pan the
// page), focuses the chat and checks that the composer sits right above the keyboard, the header stays put,
// fields are 16 px (no iOS focus zoom), and Studio itself passes the NyaUI design audit on phone and desktop.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { WEB_DESIGN_AUDIT_EXPRESSION, webDesignFindings } from '../src/core/web-design-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-mobile-keyboard');
await mkdir(OUTPUT, { recursive: true });
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path.startsWith('/v1/') || path.startsWith('/api/')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(path.endsWith('/games') ? { ok: true, games: [] } : path.endsWith('/missions') ? { ok: true, missions: [] } : { ok: true, messages: [], activity: [], pendingRun: null }));
  }
  const file = path === '/' ? 'index.html' : path.slice(1);
  try { const body = await readFile(resolve(STUDIO, file)); res.writeHead(200, { 'content-type': types[file.split('.').pop()] ?? 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
// An iOS-like visual viewport the test can drive: height shrinks when the keyboard opens, offsetTop when Safari pans.
const FAKE_VV = `(() => {
  const target = new EventTarget();
  const state = { width: 390, height: 844, offsetTop: 0, offsetLeft: 0, scale: 1, pageTop: 0, pageLeft: 0, layoutHeight: 844 };
  const vv = new Proxy(target, { get(t, k) { if (k in state) return state[k]; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
  // Reproduce both iOS behaviours: the visual viewport shrinks, and innerHeight may shrink with it.
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => state.layoutHeight });
  window.__keyboard = (height, panned = 0) => { state.layoutHeight = 844 - height; state.height = 844 - height - panned; state.offsetTop = panned; target.dispatchEvent(new Event('resize')); target.dispatchEvent(new Event('scroll')); };
})();`;
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(FAKE_VV);
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const fields = await page.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]), textarea')].map(el => ({ id: el.id || el.name || el.tagName, size: parseFloat(getComputedStyle(el).fontSize) })));
  check('every text field is at least 16 px on a phone (no iOS focus zoom)', fields.length > 0 && fields.every(f => f.size >= 16), JSON.stringify(fields));
  check('the viewport lets Android resize for the keyboard', (await page.getAttribute('meta[name=viewport]', 'content')).includes('interactive-widget=resizes-content'));
  await page.locator('#commandInput').tap();
  for (const [label, keyboard, panned] of [['keyboard open', 336, 0], ['keyboard open and page panned by Safari', 336, 110]]) {
    await page.evaluate(([k, p]) => window.__keyboard(k, p), [keyboard, panned]);
    await page.waitForTimeout(120);
    const m = await page.evaluate(() => { const op = document.querySelector('#operator').getBoundingClientRect(), input = document.querySelector('#commandInput').getBoundingClientRect(), head = document.querySelector('.studio-header').getBoundingClientRect(), vv = window.visualViewport;
      return { opBottom: Math.round(op.bottom), opTop: Math.round(op.top), inputBottom: Math.round(input.bottom), visibleTop: vv.offsetTop, visibleBottom: vv.offsetTop + vv.height, headerTop: Math.round(head.top), open: document.documentElement.classList.contains('keyboard-open') }; });
    check(label + ': the composer sits just above the keyboard', m.open && m.inputBottom <= m.visibleBottom && m.opBottom <= m.visibleBottom && m.opBottom >= m.visibleBottom - 24, JSON.stringify(m));
    check(label + ': the chat panel fits in what is visible', m.opTop >= m.visibleTop, JSON.stringify(m));
    await page.screenshot({ path: OUTPUT + '/phone-' + (panned ? 'panned' : 'keyboard') + '.png' });
  }
  await page.evaluate(() => window.__keyboard(0, 0));
  await page.waitForTimeout(120);
  check('closing the keyboard puts the composer back at the bottom', await page.evaluate(() => !document.documentElement.classList.contains('keyboard-open') && document.querySelector('#operator').getBoundingClientRect().bottom > 800));
  // The chat is the phone's main screen: with the keyboard up it fills exactly the space above it.
  await page.evaluate(() => window.__keyboard(336, 0));
  await page.waitForTimeout(120);
  const open = await page.evaluate(() => { const op = document.querySelector('#operator').getBoundingClientRect(), input = document.querySelector('#commandInput').getBoundingClientRect(), send = document.querySelector('.send').getBoundingClientRect(); return { top: Math.round(op.top), bottom: Math.round(op.bottom), header: Math.round(document.querySelector('.studio-header').getBoundingClientRect().bottom), inputTop: Math.round(input.top), inputBottom: Math.round(input.bottom), sendBottom: Math.round(send.bottom) }; });
  check('the expanded chat shrinks to the space between header and keyboard', open.top >= open.header && open.bottom <= 844 - 336, JSON.stringify(open));
  check('the composer is fully visible inside the expanded chat', open.inputTop >= open.top && open.inputBottom <= open.bottom && open.sendBottom <= open.bottom, JSON.stringify(open));
  await page.screenshot({ path: OUTPUT + '/phone-chat-keyboard.png' });
  await page.evaluate(() => window.__keyboard(0, 0));
  await page.waitForTimeout(120);
  // Safari can leave the layout viewport panned after the keyboard closes. Restore the page origin before testing the immersive layer.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(80);
  // The actual project preview must take over the whole phone viewport, including the header.
  await page.evaluate(() => {
    document.querySelector('#studio').classList.add('studio-open', 'preview-expanded');
    document.querySelector('#projectPreview').classList.add('active');
  });
  await page.waitForTimeout(80);
  const preview = await page.evaluate(() => {
    const rect = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    return {
      scene: rect('.scene'),
      scenePosition: getComputedStyle(document.querySelector('.scene')).position,
      scrollX: window.scrollX,
      viewportOffsetLeft: window.visualViewport?.offsetLeft ?? null,
      studio: rect('#studio'),
      preview: rect('#projectPreview'),
      frame: rect('#projectPreviewFrame'),
      exit: rect('#closeProjectPreview'),
      expand: rect('#expandProjectPreview')
    };
  });
  check('expanded mobile preview covers the full viewport', preview.scene.x === 0 && preview.scene.y === 0 && preview.scene.width === 390 && preview.scene.height === 844, JSON.stringify(preview));
  check('the live iframe fills the expanded preview', preview.preview.x === 0 && preview.preview.y === 0 && preview.preview.width === 390 && preview.preview.height === 844 && preview.frame.width === 390 && preview.frame.height > 700, JSON.stringify(preview));
  check('expanded preview controls are at least 44 px tall', preview.exit.height >= 44 && preview.expand.height >= 44 && preview.expand.width >= 44, JSON.stringify(preview));
  await page.screenshot({ path: OUTPUT + '/phone-preview-expanded.png' });
  await page.evaluate(() => {
    const studio = document.querySelector('#studio');
    studio.classList.add('preview-active', 'play-chat-open');
    document.querySelector('#playChatToggle').hidden = false;
  });
  await page.locator('#commandInput').tap();
  await page.evaluate(() => window.__keyboard(336, 0));
  await page.waitForTimeout(120);
  const playChatKeyboard = await page.evaluate(() => {
    const op = document.querySelector('#operator').getBoundingClientRect();
    const input = document.querySelector('#commandInput').getBoundingClientRect();
    const vv = window.visualViewport;
    return { open: document.documentElement.classList.contains('keyboard-open'), opBottom: Math.round(op.bottom), inputBottom: Math.round(input.bottom), visibleBottom: Math.round(vv.offsetTop + vv.height), inputVisible: input.bottom <= vv.offsetTop + vv.height && input.top >= vv.offsetTop };
  });
  check('play-chat composer stays above the phone keyboard', playChatKeyboard.open && playChatKeyboard.inputVisible && playChatKeyboard.opBottom <= playChatKeyboard.visibleBottom + 1, JSON.stringify(playChatKeyboard));
  await page.screenshot({ path: OUTPUT + '/phone-play-chat-keyboard.png' });
  await page.evaluate(() => window.__keyboard(0, 0));
  check('no page errors', errors.length === 0, errors.join(' | '));
  await page.close();

  // Studio held to the same bar as the sites NyaNinja builds.
  const audits = [];
  for (const [profile, vp] of [['mobile', { width: 390, height: 844, isMobile: true, hasTouch: true }], ['desktop', { width: 1440, height: 900 }]]) {
    const p = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
    await p.goto(base, { waitUntil: 'load' }); await p.waitForTimeout(500);
    audits.push({ profile, design: JSON.parse(await p.evaluate(WEB_DESIGN_AUDIT_EXPRESSION)) });
    await p.close();
  }
  const findings = webDesignFindings(audits);
  const blocking = findings.issues.filter(i => ['DESIGN_CONTRAST_LOW', 'DESIGN_TOUCH_TARGET_SMALL', 'DESIGN_TEXT_TOO_SMALL', 'DESIGN_HORIZONTAL_OVERFLOW'].includes(i.code));
  check('Studio passes contrast, touch size, text size and overflow on phone and desktop', blocking.length === 0, JSON.stringify(blocking));
} finally { await browser.close(); server.close(); }
console.log(failures.length ? 'FAILED: ' + failures.join(', ') : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
