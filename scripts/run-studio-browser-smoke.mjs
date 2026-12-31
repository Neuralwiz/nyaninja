import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO = resolve(ROOT, 'demo/studio');
const OUTPUT = resolve(ROOT, 'artifacts/studio-layout');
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
  ['/fonts/geist.woff2', ['fonts/geist.woff2', 'font/woff2']],
  ['/fonts/geist-mono.woff2', ['fonts/geist-mono.woff2', 'font/woff2']]
]);

const server = createServer(async (request, response) => {
  let pathname;
  try { pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname; }
  catch { response.writeHead(400).end(); return; }
  const asset = assets.get(pathname);
  if (!asset) { response.writeHead(404, { 'cache-control': 'no-store' }).end('Not found'); return; }
  try {
    const body = await readFile(resolve(STUDIO, asset[0]));
    response.writeHead(200, {
      'content-type': asset[1],
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    });
    response.end(body);
  } catch {
    response.writeHead(500).end('Asset unavailable');
  }
});

await new Promise((resolveListen, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolveListen);
});
const address = server.address();
const baseUrl = 'http://127.0.0.1:' + address.port + '/';
let browser = null;
const pageErrors = [];
const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop-wide', width: 1280, height: 800 },
  { name: 'laptop', width: 1024, height: 768 },
  { name: 'tablet-portrait', width: 768, height: 1024 },
  { name: 'tablet-landscape-short', width: 844, height: 390 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'phone-narrow', width: 360, height: 740 },
  { name: 'phone-compact', width: 320, height: 568 }
];
const report = { schema: 'nyaninja/studio-layout-smoke/v1', status: 'passed', viewports: [], interactions: {} };

try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.STUDIO_SMOKE_CHROME || undefined });
  const page = await browser.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await mkdir(OUTPUT, { recursive: true });
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => {
      const operator = document.querySelector('#operator');
      const stylesheetLoaded = ['/studio.css', '/chat/chat.css', '/assets.css'].every(path =>
        [...document.styleSheets].some(sheet => sheet.href?.endsWith(path)));
      return Boolean(operator) && stylesheetLoaded;
    }, null, { timeout: 5000 });
    await page.evaluate(() => document.fonts.ready);
    const metrics = await page.evaluate(() => {
      const rect = selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      const studioToggle = document.querySelector('#studioToggle');
      return {
        width: innerWidth,
        height: innerHeight,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        operator: rect('#operator'),
        scene: rect('#gameRoom'),
        header: rect('#studioHeader'),
        identity: rect('.identity'),
        composer: rect('#commandForm'),
        starters: rect('.starters'),
        attachment: rect('#attachScreenshot'),
        send: rect('.send'),
        sendWhiteSpace: getComputedStyle(document.querySelector('.send')).whiteSpace,
        stylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith('/studio.css')),
        scriptLoaded: [...document.scripts].some(script => script.src.endsWith('/studio.js')),
        studioToggleVisible: Boolean(studioToggle && getComputedStyle(studioToggle).display !== 'none'),
        studioOpen: document.querySelector('#studio').classList.contains('studio-open'),
        brandDisplay: getComputedStyle(document.querySelector('.studio-brand')).display,
        brand: rect('.studio-brand')
      };
    });
    assert.equal(metrics.stylesheetLoaded, true, viewport.name + ': stylesheet missing');
    assert.equal(metrics.scriptLoaded, true, viewport.name + ': application script missing');
    assert.ok(metrics.documentWidth <= viewport.width, viewport.name + ': document horizontal overflow');
    assert.ok(metrics.bodyWidth <= viewport.width, viewport.name + ': body horizontal overflow');
    assert.ok(metrics.operator && metrics.operator.width <= viewport.width, viewport.name + ': Operator exceeds viewport');
    assert.ok(metrics.header && metrics.header.height <= viewport.height, viewport.name + ': header exceeds viewport');
    assert.ok(metrics.identity && metrics.identity.y >= metrics.header.bottom + 4, viewport.name + ': identity overlaps the header');
    assert.ok(metrics.composer.x >= 12 && metrics.composer.right <= viewport.width - 12, viewport.name + ': composer lost its gutters');
    assert.ok(Math.abs(metrics.composer.x - metrics.starters.x) < 1 && Math.abs(metrics.composer.right - metrics.starters.right) < 1,
      viewport.name + ': shortcuts and composer have different reading widths');
    assert.ok(metrics.starters.y >= metrics.composer.bottom && metrics.attachment.bottom <= metrics.composer.bottom,
      viewport.name + ': starter or attachment overlaps the composer edge');
    assert.ok(metrics.send && metrics.send.height <= 48, viewport.name + ': send button is too tall');
    if (viewport.width <= 700) assert.ok(metrics.send.height >= 44 && metrics.send.width >= 44, viewport.name + ': send button is below the 44px touch target');
    assert.equal(metrics.sendWhiteSpace, 'nowrap', viewport.name + ': send label may wrap');
    // The send control is intentionally icon-only on compact screens; the 44px touch target above is the contract.
    if (viewport.width <= 420) assert.ok(metrics.send.width >= 44, viewport.name + ': send button is too narrow');
    // The chat is the main surface: it starts with Studio closed and gets the room.
    assert.equal(metrics.studioOpen, false, viewport.name + ': Studio should start closed');
    assert.equal(metrics.studioToggleVisible, true, viewport.name + ': Studio toggle is hidden');
    if (viewport.width <= 700) {
      assert.equal(metrics.brandDisplay, 'flex', viewport.name + ': phone identity is hidden');
      assert.ok(metrics.brand && metrics.brand.width >= 72 && metrics.brand.right <= viewport.width - 12, viewport.name + ': phone identity collides with chrome');
    }
    assert.ok(metrics.operator.width >= Math.min(360, viewport.width - 1), viewport.name + ': chat column is too narrow');
    assert.ok(metrics.operator.height >= viewport.height - metrics.header.height - 20, viewport.name + ': chat does not fill the height');
    if (viewport.name === 'tablet-landscape-short') {
      assert.ok(metrics.header.height <= 53, 'short landscape: header should compact');
    }
    const screenshot = viewport.name + '.png';
    await page.screenshot({ path: resolve(OUTPUT, screenshot), fullPage: false, animations: "disabled" });
    await page.locator('.starter').first().click();
    assert.ok(await page.locator('#commandInput').evaluate(input => input.value && document.activeElement === input),
      viewport.name + ': shortcut should leave an editable draft');
    assert.equal(await page.locator('.chat-message').count(), 0, viewport.name + ': shortcut sent a message');
    assert.equal(await page.locator('#missionBudgetSelect').inputValue(), '2', viewport.name + ': new mission budget defaults to $2');
    await page.locator('#missionBudgetSelect').selectOption('5');
    assert.equal(await page.locator('#missionBudgetSelect').inputValue(), '5', viewport.name + ': owner can select the $5 mission budget');
    await page.locator('#missionBudgetSelect').selectOption('2');
    report.viewports.push({ ...viewport, ...metrics, screenshot });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.locator('#studioMenuToggle').click();
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), false, 'chats menu did not open');
  await page.waitForFunction(() => document.querySelector('#studioRail').getAnimations().every(animation => animation.playState === 'finished'));
  await page.screenshot({ path: resolve(OUTPUT, 'phone-chats-menu.png') });
  const drawer = await page.locator('#studioRail').evaluate(node => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right, height: box.height }; });
  assert.ok(drawer.left >= 0 && drawer.right <= 390 && drawer.height > 600, 'phone drawer does not fit the screen: ' + JSON.stringify(drawer));
  assert.equal(await page.locator('#studioMenuBackdrop').evaluate(node => node.hidden), false, 'phone drawer has no backdrop');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'Escape did not close the chats menu');
  await page.locator('#studioMenuToggle').click();
  await page.locator('#newProjectButton').click();
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'the drawer did not close after Nytt projekt');
  assert.equal(await page.locator('#commandInput').evaluate(node => document.activeElement === node), true, 'Nytt projekt did not focus the composer');
  report.interactions.chatsMenuDrawer = 'passed';

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.locator('#studioMenuToggle').click();
  await page.waitForFunction(() => !document.querySelector('#studioRail').hidden);
  await page.waitForFunction(() => document.querySelector('#studioRail').getAnimations().every(animation => animation.playState === 'finished'));
  await page.waitForFunction(() => Math.abs(document.querySelector('#operator').getBoundingClientRect().left - document.querySelector('#studioRail').getBoundingClientRect().right) <= 1);
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-chats-menu.png') });
  const drawerState = await page.evaluate(() => ({ visible: !document.querySelector('#studioRail').hidden, cls: document.querySelector('#studio').classList.contains('rail-docked'), chatLeft: document.querySelector('#operator').getBoundingClientRect().left, railLeft: document.querySelector('#studioRail').getBoundingClientRect().left, railRight: document.querySelector('#studioRail').getBoundingClientRect().right, backdrop: !document.querySelector('#studioMenuBackdrop').hidden }));
  assert.ok(drawerState.visible && drawerState.cls && !drawerState.backdrop, 'wide screens use non-modal docked navigation: ' + JSON.stringify(drawerState));
  assert.ok(Math.abs(drawerState.chatLeft - drawerState.railRight) <= 1 && Math.abs(drawerState.railLeft) <= 1, 'the docked rail reserves its full width without overlapping chat');
  await page.locator('#studioMenuToggle').click();
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'the overlay menu closes on its toggle');
  await page.reload({ waitUntil: 'load' });
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'a closed menu stays closed after reload');
  await page.locator('#studioMenuToggle').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'Escape closes the desktop navigation too');
  // Studio opens beside the chat after navigation closes.
  await page.locator('#studioToggle').click();
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished' || animation.effect?.getTiming().iterations === Infinity));
  const split = await page.evaluate(() => ({ chat: document.querySelector('#operator').getBoundingClientRect(), studio: document.querySelector('#gameRoom').getBoundingClientRect(), railHidden: document.querySelector('#studioRail').hidden }));
  assert.ok(split.railHidden && Math.abs(split.chat.right - split.studio.left) <= 1, 'chat and Studio form one stable split view: ' + JSON.stringify(split));
  assert.ok(split.chat.width >= 480, 'chat keeps a readable column beside Studio');
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-studio-open.png') });
  await page.evaluate(() => document.querySelector('#projectPreview').classList.add('active'));
  assert.equal(await page.locator('#playChatToggle').isVisible(), false, 'the docked preview already has chat alongside it');
  await page.locator('#expandProjectPreview').click();
  await page.waitForFunction(() => document.querySelector('#studio').classList.contains('play-chat-open'));
  const desktopPlay = await page.evaluate(() => {
    const chat = document.querySelector('#operator').getBoundingClientRect();
    const scene = document.querySelector('#gameRoom').getBoundingClientRect();
    return { chatWidth: chat.width, chatLeft: chat.left, chatRight: chat.right, sceneLeft: scene.left, sceneRight: scene.right, previewActive: document.querySelector('#projectPreview').classList.contains('active') };
  });
  assert.ok(desktopPlay.previewActive && desktopPlay.chatWidth >= 280 && desktopPlay.chatLeft <= 1 && desktopPlay.sceneLeft >= desktopPlay.chatRight - 2, 'desktop play hid the chat or overlapped it: ' + JSON.stringify(desktopPlay));
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-play-chat.png') });
  await page.locator('#playChatToggle').click();
  const desktopHidden = await page.evaluate(() => document.querySelector('#gameRoom').getBoundingClientRect());
  assert.ok(desktopHidden.left <= 1 && desktopHidden.width >= 1200, 'hiding chat did not give the desktop game the viewport: ' + JSON.stringify(desktopHidden));
  await page.locator('#closeProjectPreview').click();
  await page.locator('#studioClose').click();
  await page.setViewportSize({ width: 390, height: 844 });
  report.interactions.overlayChatsMenu = 'passed';

  await page.reload({ waitUntil: 'load' });
  await page.locator('#studioToggle').click();
  assert.equal(await page.locator('#studioToggle').getAttribute('aria-expanded'), 'true', 'Studio did not open on the phone');
  const phoneStudio = await page.locator('#gameRoom').boundingBox();
  assert.ok(phoneStudio && phoneStudio.width >= 389 && phoneStudio.y <= 60, 'phone Studio is not a full screen: ' + JSON.stringify(phoneStudio));
  // Expand from the open Studio, as a player does; do not close the scene before measuring it.
  // The earlier smoke path toggled Studio closed and then forced the immersive class, measuring a hidden panel.
  await page.evaluate(() => document.querySelector('#projectPreview').classList.add('active'));
  await page.locator('#expandProjectPreview').click();
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished' || animation.effect?.getTiming().iterations === Infinity));
  // Expanded play is a true immersive surface: game reaches all viewport edges and Studio chrome leaves.
  const immersive = await page.evaluate(() => {
    const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, right: r.right, bottom: r.bottom, left: r.left }; };
    return {
      scene: rect('#gameRoom'),
      preview: rect('#projectPreview'),
      headerOpacity: getComputedStyle(document.querySelector('#studioHeader')).opacity,
      headerPointerEvents: getComputedStyle(document.querySelector('#studioHeader')).pointerEvents,
      panelHeadDisplay: getComputedStyle(document.querySelector('.studio-panel-head')).display,
      previewStateDisplay: getComputedStyle(document.querySelector('#previewState')).display
    };
  });
  assert.ok(immersive.scene.top <= 1 && immersive.scene.left <= 1 && immersive.scene.right >= 389 && immersive.scene.bottom >= 843, 'expanded play does not use the full phone viewport: ' + JSON.stringify(immersive));
  const immersivePreview = await page.locator('#projectPreview').boundingBox();
  assert.ok(immersivePreview && immersivePreview.y <= 1 && immersivePreview.x <= 1 && immersivePreview.width >= 389 && immersivePreview.height >= 843, 'expanded phone preview leaves a workspace gap above the game: ' + JSON.stringify(immersivePreview));
  // Phone chrome is a transparent zero-height stacking context so floating controls stay
  // tappable; the bar itself must not swallow gameplay taps, and panel chrome stays gone.
  assert.equal(immersive.headerOpacity, '1', 'phone immersive header stacking context collapsed');
  assert.equal(immersive.headerPointerEvents, 'none', 'hidden Studio header still intercepts gameplay input');
  assert.equal(immersive.panelHeadDisplay, 'none', 'Studio panel chrome remains visible in immersive play');
  assert.equal(immersive.previewStateDisplay, 'none', 'preview status overlay competes with the game in immersive play');
  const toggleReachable = await page.evaluate(() => {
    const toggle = document.querySelector('#studioToggle');
    const rect = toggle.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return {
      opacity: getComputedStyle(toggle).opacity,
      pointerEvents: getComputedStyle(toggle).pointerEvents,
      onTop: hit === toggle || toggle.contains(hit)
    };
  });
  assert.equal(toggleReachable.opacity, '1', 'phone workspace toggle faded during immersive play: ' + JSON.stringify(toggleReachable));
  assert.equal(toggleReachable.pointerEvents, 'auto', 'phone workspace toggle not interactive during immersive play: ' + JSON.stringify(toggleReachable));
  assert.equal(toggleReachable.onTop, true, 'phone workspace toggle covered during immersive play: ' + JSON.stringify(toggleReachable));
  await page.screenshot({ path: resolve(OUTPUT, 'phone-immersive-play.png') });
  await page.evaluate(() => {
    const studio = document.querySelector('#studio');
    studio.classList.add('preview-active');
    document.querySelector('#playChatToggle').hidden = false;
  });
  await page.locator('#playChatToggle').click();
  await page.waitForFunction(() => document.querySelector('#operator').getBoundingClientRect().width >= 380);
  const phoneChat = await page.evaluate(() => ({
    studioOpen: document.querySelector('#studio').classList.contains('studio-open'),
    previewActive: document.querySelector('#projectPreview').classList.contains('active'),
    chatOpen: document.querySelector('#studio').classList.contains('play-chat-open'),
    operatorVisibility: getComputedStyle(document.querySelector('#operator')).visibility,
    operatorWidth: document.querySelector('#operator').getBoundingClientRect().width,
    sceneLeft: document.querySelector('#gameRoom').getBoundingClientRect().left,
    iframe: Boolean(document.querySelector('#projectPreviewFrame'))
  }));
  assert.equal(phoneChat.studioOpen, true, 'opening chat closed the phone game');
  assert.equal(phoneChat.previewActive, true, 'opening chat unloaded the phone preview');
  assert.equal(phoneChat.chatOpen, true, 'phone chat panel did not open over the game');
  assert.equal(phoneChat.operatorVisibility, 'visible', 'phone chat stayed hidden over the game');
  assert.ok(phoneChat.operatorWidth >= 380 && phoneChat.sceneLeft <= 1, 'phone chat did not open as a full-width panel over the game: ' + JSON.stringify(phoneChat));
  assert.equal(phoneChat.iframe, true, 'phone preview iframe disappeared when chat opened');
  const phoneChatChrome = await page.evaluate(() => {
    const box = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height }; };
    const toggle = box('#playChatToggle');
    const close = box('#closeProjectPreview');
    const expand = box('#expandProjectPreview');
    const operator = box('#operator');
    const overlaps = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    return { toggle, close, expand, operatorTop: operator.top, toggleAboveSheet: toggle.bottom <= operator.top + 1, overlapsClose: overlaps(toggle, close), overlapsExpand: overlaps(toggle, expand) };
  });
  assert.equal(phoneChatChrome.toggleAboveSheet, true, 'phone hide-chat control is covered by the chat sheet: ' + JSON.stringify(phoneChatChrome));
  assert.equal(phoneChatChrome.overlapsClose || phoneChatChrome.overlapsExpand, false, 'phone hide-chat control overlaps another preview control: ' + JSON.stringify(phoneChatChrome));
  await page.screenshot({ path: resolve(OUTPUT, 'phone-play-chat.png') });
  await page.locator('#playChatToggle').click();
  assert.equal(await page.locator('#studio').evaluate(node => node.classList.contains('play-chat-open')), false, 'phone chat could not be hidden');
  await page.evaluate(() => document.querySelector('#studio').classList.remove('preview-expanded'));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#studioToggle').getAttribute('aria-expanded'), 'false', 'Escape did not give the chat back');
  report.interactions.phoneStudio = 'passed';

  // Only the project data is synthetic. Exercise the real file list, wrapping,
  // selection and search handlers at both sides of the workspace breakpoint.
  const file = 'src/' + 'nested-folder/'.repeat(6) + 'editor.js';
  await page.route('**/v1/projects/*/workspace', route => route.fulfill({
    json: { ok: true, revision: 1, files: [{ path: file, version: 1 }, { path: 'README.md', version: 1 }] }
  }));
  await page.route('**/v1/projects/*/workspace/file?*', route => route.fulfill({
    json: { ok: true, file: { content: 'export const label = "NyaNinja";\n' + 'x'.repeat(140), version: 1 } }
  }));
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.keyboard.press('Control+b');
    await page.locator('#workspaceFileSearch').waitFor();
    await page.keyboard.press('Control+p');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'workspaceFileSearch');
    await page.keyboard.type('editor');
    await page.locator('#workspaceFileList button').click();
    await page.locator('#workspaceFileView .workspace-line').first().waitFor();
    const geometry = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const list = box('#workspaceFileList'), view = box('#workspaceFileView');
      return {
        fills: Math.abs(box('#workspacePanel').width - box('#gameRoom').width) <= 1,
        fits: ['#workspaceFilesPane', '#workspaceFileList', '#workspaceFileView'].every(selector => {
          const el = document.querySelector(selector);
          return el.scrollWidth <= el.clientWidth + 1;
        }),
        beside: list.right <= view.left, above: list.bottom <= view.top
      };
    });
    assert.ok(geometry.fills && geometry.fits && (width > 700 ? geometry.beside : geometry.above), JSON.stringify({ width, geometry }));
    await page.screenshot({ path: resolve(OUTPUT, `files-${width}.png`), animations: 'disabled' });
    await page.locator('#workspaceTabFiles').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#workspaceFilesPane').isVisible(), false, 'hidden file tree must not overlap the diff');
    assert.equal(await page.locator('#workspaceDiffPane').isVisible(), true);
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'workspaceTabPreview', 'skip unavailable progress');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'studioToggle');
  }
  report.interactions.workspaceFiles = 'passed';

  // A tool sits above the phone workspace. Escape dismisses just that tool,
  // while asking a question must reveal the composer behind the workspace.
  await page.locator('#studioToggle').click();
  async function openTool(id) {
    await page.locator('#studioMenuToggle').click();
    if (!await page.locator('#' + id).isVisible()) await page.locator('.rail-tools summary').click();
    await page.locator('#' + id).click();
  }
  for (const tool of ['workspaceSync', 'assetLibrary', 'finance']) {
    await openTool(tool + 'Toggle');
    const focused = () => page.evaluate(() => document.activeElement.id);
    assert.equal(await focused(), tool + 'Close');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await page.evaluate(() => document.activeElement.closest('[role="dialog"]') !== null));
    await page.keyboard.press('Tab');
    assert.equal(await focused(), tool + 'Close');
    await page.keyboard.press('Escape');
    assert.equal(await focused(), 'studioMenuToggle');
    assert.equal(await page.locator('#studioToggle').getAttribute('aria-expanded'), 'true');
  }
  await openTool('financeToggle');
  await page.locator('#financeAsk').click();
  assert.ok(await page.locator('#commandInput').isVisible());
  assert.ok(await page.locator('#commandInput').evaluate(input => input.value && input === document.activeElement));
  assert.equal(await page.locator('.chat-message').count(), 0);
  report.interactions.dialogFocus = 'passed';

  assert.deepEqual(pageErrors, [], 'Studio raised uncaught browser errors');
  report.pageErrors = pageErrors;
  await writeFile(resolve(OUTPUT, 'studio-layout-proof.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} finally {
  if (browser) await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
