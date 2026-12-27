// Studio on a phone with the on-screen keyboard: serves the real Studio, replaces window.visualViewport with
// one that behaves like iOS Safari (the keyboard covers the page without resizing it, and Safari may pan the
// page), focuses the chat and checks that the composer sits right above the keyboard, the header stays put,
// fields are 16 px (no iOS focus zoom), and Studio itself passes the NyaUI design audit on phone and desktop.
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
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
const chromiumBrowser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const browser = process.env.STUDIO_SMOKE_WEBKIT === '1' ? await webkit.launch() : chromiumBrowser;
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
    await page.waitForFunction(top => document.documentElement.style.getPropertyValue('--vvtop') === top + 'px', panned, { timeout: 2000 });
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
  await page.evaluate(() => closeProjectPreview());

  // Model the provider boundary, not the text insertion: deliver the actual
  // command to a second Chromium page, with a real focused form field.
  const remote = await chromiumBrowser.newPage();
  await remote.setContent('<form><input id="destination"><button>Submit</button></form>');
  await remote.locator('#destination').focus();
  const cdp = await remote.context().newCDPSession(remote);
  const commands = [];
  let connections = 0, disconnects = 0;
  await page.route('https://live.browser.run/**', route => route.fulfill({
    contentType: 'text/html', body: '<canvas tabindex="0"></canvas>'
  }));
  await page.routeWebSocket('wss://live.browser.run/api/devtools/browser/session-1/page/ABC123?jwt=fixture', socket => {
    connections++;
    socket.onClose(() => { disconnects++; });
    socket.onMessage(async data => {
      const { id, method, params } = JSON.parse(data);
      commands.push(method);
      if (method !== 'Input.insertText') return socket.close();
      const result = await cdp.send('Input.insertText', { text: params.text });
      if (commands.length === 2) return socket.close();
      socket.send(JSON.stringify({ id, result }));
    });
  });
  await page.evaluate(() => {
    startNewMission();
    const assistant = addChatMessage('assistant', '', { streaming: true });
    renderBrowserHandoff(assistant, {
      missionId: activeMissionId, waiting: true, handoffId: 'handoff_' + '1'.repeat(32),
      url: 'https://live.browser.run/ui/inspector?wss=live.browser.run/api/devtools/browser/session-1/page/ABC123?jwt=fixture',
      pageUrl: 'https://example.org/'
    });
  });
  await page.locator('.handoff-takeover').tap();
  await page.frameLocator('#projectPreviewFrame').locator('canvas').tap();
  const editor = page.locator('#liveText');
  await editor.tap();
  check('takeover focuses a native masked input outside the chat', await editor.evaluate(el =>
    el === document.activeElement && el.type === 'password' && !el.form && el.autocomplete === 'off'));
  await page.evaluate(() => window.__keyboard(336, 110));
  await page.waitForTimeout(150);
  await page.screenshot({ path: OUTPUT + '/phone-webagent-keyboard.png' });
  const liveLayout = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
    return { frame: rect('#projectPreviewFrame'), input: rect('#liveText'), insert: rect('#liveInsert'), bar: rect('#liveKeyboard'),
      top: visualViewport.offsetTop, bottom: visualViewport.offsetTop + visualViewport.height, width: innerWidth };
  });
  check('remote field and Insert stay visible above a panned keyboard', liveLayout.frame.bottom <= liveLayout.bar.top &&
    [liveLayout.frame, liveLayout.input, liveLayout.insert].every(rect =>
      rect.top >= liveLayout.top && rect.bottom <= liveLayout.bottom + 1 && rect.height >= 44 && rect.right <= liveLayout.width), JSON.stringify(liveLayout));
  const sample = ' blåbär ÅÄÖ ✨ ';
  await page.keyboard.insertText(sample);
  await editor.press('Enter');
  check('Enter cannot submit the remote form or the chat', !commands.length && await page.inputValue('#commandInput') === '');
  await editor.tap();
  await page.locator('#liveInsert').tap({ timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('#liveKeyboardHint').textContent.includes('Kontrollera texten'), null, { timeout: 5000 });
  check('one explicit insertion preserves whitespace and Unicode in the remote field',
    commands.join() === 'Input.insertText' && await remote.inputValue('#destination') === sample);
  check('draft cleared and absent from chat and storage', await editor.inputValue() === '' && await page.evaluate(value =>
    ![document.querySelector('#chatLog').textContent, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(text => text.includes(value)), sample));
  await page.evaluate(() => window.__keyboard(0, 0));
  await editor.fill('test');
  await page.locator('#liveInsert').tap();
  await page.waitForFunction(() => document.querySelector('#liveKeyboardHint').textContent.includes('Ingen bekräftelse'), null, { timeout: 5000 });
  check('uncertain insert is cleared without reconnecting or replaying', connections === 1 && commands.length === 2 &&
    await editor.inputValue() === '' && await remote.inputValue('#destination') === sample + 'test');
  await editor.fill('unsent');
  await page.waitForFunction(() => !document.querySelector('#liveInsert').disabled, null, { timeout: 5000 });
  await page.evaluate(() => renderBrowserHandoff(pendingHandoff.assistant, { released: true, handoffId: 'handoff_' + '2'.repeat(32) }));
  check('stale release does not affect the current takeover', await editor.inputValue() === 'unsent');
  await page.evaluate(() => renderBrowserHandoff(pendingHandoff.assistant, { released: true, handoffId: pendingHandoff.handoffId }));
  await page.waitForTimeout(150);
  check('release discards the draft, closes input and restores the project sandbox', connections === 2 && disconnects >= 1 && commands.length === 2 &&
    await editor.isHidden() && await editor.inputValue() === '' && await page.locator('#projectPreviewFrame').evaluate(frame =>
      frame.src === 'about:blank' && !frame.sandbox.contains('allow-same-origin')));
  await remote.close();
  check('no page errors', errors.length === 0, errors.join(' | '));
  await page.close();

  // Studio held to the same bar as the sites NyaNinja builds.
  const audits = [];
  for (const [profile, vp] of [['mobile', { width: 390, height: 844, isMobile: true, hasTouch: true }], ['desktop', { width: 1440, height: 900 }]]) {
    const p = await browser.newPage({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
    await p.goto(base, { waitUntil: 'load' }); await p.waitForTimeout(500);
    audits.push({ profile, design: JSON.parse(await p.evaluate(WEB_DESIGN_AUDIT_EXPRESSION)) });
    // Exercise actual Studio CSS against representative work-log and workspace
    // controls: they are normally shown only after a Mission has progressed.
    const polish = await p.evaluate(() => {
      const fixture = document.createElement('div');
      fixture.style.cssText = 'position:fixed;left:-2000px;top:0;width:180px';
      fixture.innerHTML = '<details class="turn-work"><summary>Arbete</summary></details>' +
        '<div class="turn-step"><button class="turn-step-thumb" aria-label="Visa bild"></button></div>' +
        '<div class="workspace-tabs"><button class="workspace-tab">Översikt</button><button class="workspace-tab">Filer</button><button class="workspace-tab">Terminal</button></div>' +
        '<div class="workspace-file-list"><button><span class="workspace-file-name">a-very-long-workspace-file-name-that-cannot-fit.mjs</span><span class="workspace-file-meta">23 KB</span></button></div>' +
        '<button class="jump-latest" aria-label="Till senaste">Senaste</button>' +
        '<button class="turn-live-preview">Öppna förhandsvisning</button>';
      document.body.append(fixture);
      const style = selector => getComputedStyle(fixture.querySelector(selector));
      const box = selector => fixture.querySelector(selector).getBoundingClientRect();
      const data = {
        summaryHeight: box('.turn-work > summary').height,
        thumbnailHeight: box('.turn-step-thumb').height,
        tabHeight: box('.workspace-tab').height,
        jumpHeight: box('.jump-latest').height,
        previewHeight: box('.turn-live-preview').height,
        tabSnap: style('.workspace-tabs').scrollSnapType,
        tabOverscroll: style('.workspace-tabs').overscrollBehaviorX,
        filenameMinWidth: style('.workspace-file-name').minWidth,
        metaFlex: style('.workspace-file-meta').flexShrink
      };
      fixture.remove();
      return data;
    });
    if (profile === 'mobile') {
      check('mobile work, evidence, tabs, jump and preview have 44px touch targets',
        polish.summaryHeight >= 44 && polish.thumbnailHeight >= 44 && polish.tabHeight >= 44 &&
          polish.jumpHeight >= 44 && polish.previewHeight >= 44,
        JSON.stringify(polish));
    }
    check(profile + ': workspace tabs stay scrollable without hijacking the page',
      ['x', 'x proximity'].includes(polish.tabSnap) && polish.tabOverscroll === 'contain', JSON.stringify(polish));
    check(profile + ': long workspace file names yield space to stable file metadata',
      polish.filenameMinWidth === '0px' && polish.metaFlex === '0', JSON.stringify(polish));
    await p.close();
  }
  const findings = webDesignFindings(audits);
  const blocking = findings.issues.filter(i => ['DESIGN_CONTRAST_LOW', 'DESIGN_TOUCH_TARGET_SMALL', 'DESIGN_TEXT_TOO_SMALL', 'DESIGN_HORIZONTAL_OVERFLOW'].includes(i.code));
  check('Studio passes contrast, touch size, text size and overflow on phone and desktop', blocking.length === 0, JSON.stringify(blocking));
} finally {
  if (browser !== chromiumBrowser) await browser.close();
  await chromiumBrowser.close();
  server.close();
}
console.log(failures.length ? 'FAILED: ' + failures.join(', ') : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
