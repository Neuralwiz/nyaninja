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
  ['/studio.css', ['studio.css', 'text/css; charset=utf-8']],
  ['/chat/chat.css', ['chat/chat.css', 'text/css; charset=utf-8']],
  ['/studio.js', ['studio.js', 'text/javascript; charset=utf-8']],
  ['/credits.js', ['credits.js', 'text/javascript; charset=utf-8']],
  ['/fonts/geist.woff2', ['fonts/geist.woff2', 'font/woff2']],
  ['/fonts/geist-mono.woff2', ['fonts/geist-mono.woff2', 'font/woff2']]
]);

const chatRequests = [];
let reviewMode = false;
let reviewCapsule = null;
let releaseReviewCompletion = null;

const server = createServer(async (request, response) => {
  let pathname;
  try { pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname; }
  catch { response.writeHead(400).end(); return; }
  if (pathname === '/api/chat' && request.method === 'POST') {
    if (!reviewMode) { response.writeHead(404, { 'cache-control': 'no-store' }).end('Not found'); return; }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    try { chatRequests.push(JSON.parse(raw)); }
    catch { response.writeHead(400).end('Invalid JSON'); return; }
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    if (chatRequests.length === 1) {
      response.write('event: review_capsule\ndata: ' + JSON.stringify({ capsule: reviewCapsule }) + '\n\n');
      releaseReviewCompletion = () => {
        response.write('event: done\ndata: ' + JSON.stringify({ missionId: 'review-smoke-mission', status: 'completed', answer: 'Review ready', receipts: [], suggestions: [] }) + '\n\n');
        response.end();
        releaseReviewCompletion = null;
      };
    } else if (chatRequests.length === 2) {
      response.end('event: done\ndata: ' + JSON.stringify({ missionId: 'review-smoke-mission', status: 'completed', answer: 'Review approved', receipts: [], suggestions: [] }) + '\n\n');
    } else {
      const failedCapsule = { ...reviewCapsule, digest: 'f'.repeat(64), batch_id: 'e'.repeat(32) };
      response.end(
        'event: review_capsule\ndata: ' + JSON.stringify({ capsule: failedCapsule }) + '\n\n' +
        'event: done\ndata: ' + JSON.stringify({ missionId: 'review-smoke-mission', status: 'failed', answer: 'Proposal failed', receipts: [], suggestions: [] }) + '\n\n'
      );
    }
    return;
  }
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
  { name: 'laptop', width: 1024, height: 768 },
  { name: 'tablet-portrait', width: 768, height: 1024 },
  { name: 'tablet-landscape-short', width: 844, height: 390 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'phone-compact', width: 320, height: 568 }
];
const report = { schema: 'nyaninja/studio-layout-smoke/v1', status: 'passed', viewports: [], interactions: {} };

try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await mkdir(OUTPUT, { recursive: true });
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => {
      const operator = document.querySelector('#operator');
      const stylesheetLoaded = [...document.styleSheets].some(sheet => sheet.href?.endsWith('/studio.css'));
      return Boolean(operator) && stylesheetLoaded;
    }, null, { timeout: 5000 });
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
        send: rect('.send'),
        sendWhiteSpace: getComputedStyle(document.querySelector('.send')).whiteSpace,
        stylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith('/studio.css')),
        scriptLoaded: [...document.scripts].some(script => script.src.endsWith('/studio.js')),
        studioToggleVisible: Boolean(studioToggle && getComputedStyle(studioToggle).display !== 'none'),
        studioOpen: document.querySelector('#studio').classList.contains('studio-open')
      };
    });
    assert.equal(metrics.stylesheetLoaded, true, viewport.name + ': stylesheet missing');
    assert.equal(metrics.scriptLoaded, true, viewport.name + ': application script missing');
    assert.ok(metrics.documentWidth <= viewport.width, viewport.name + ': document horizontal overflow');
    assert.ok(metrics.bodyWidth <= viewport.width, viewport.name + ': body horizontal overflow');
    assert.ok(metrics.operator && metrics.operator.width <= viewport.width, viewport.name + ': Operator exceeds viewport');
    assert.ok(metrics.header && metrics.header.height <= viewport.height, viewport.name + ': header exceeds viewport');
    assert.ok(metrics.identity && metrics.identity.y >= metrics.header.bottom + 4, viewport.name + ': identity overlaps the header');
    assert.ok(metrics.send && metrics.send.height <= 48, viewport.name + ': send button is too tall');
    if (viewport.width <= 700) assert.ok(metrics.send.height >= 44 && metrics.send.width >= 44, viewport.name + ': send button is below the 44px touch target');
    assert.equal(metrics.sendWhiteSpace, 'nowrap', viewport.name + ': send label may wrap');
    // The send control is intentionally icon-only on compact screens; the 44px touch target above is the contract.
    if (viewport.width <= 420) assert.ok(metrics.send.width >= 44, viewport.name + ': send button is too narrow');
    // The chat is the main surface: it starts with Studio closed and gets the room.
    assert.equal(metrics.studioOpen, false, viewport.name + ': Studio should start closed');
    assert.equal(metrics.studioToggleVisible, true, viewport.name + ': Studio toggle is hidden');
    assert.ok(metrics.operator.width >= Math.min(360, viewport.width - 1), viewport.name + ': chat column is too narrow');
    assert.ok(metrics.operator.height >= viewport.height - metrics.header.height - 20, viewport.name + ': chat does not fill the height');
    if (viewport.name === 'tablet-landscape-short') {
      assert.ok(metrics.header.height <= 53, 'short landscape: header should compact');
    }
    const screenshot = viewport.name + '.png';
    await page.screenshot({ path: resolve(OUTPUT, screenshot), fullPage: false });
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
  await page.locator('#newMissionButton').click();
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'the drawer did not close after Ny chatt');
  assert.equal(await page.locator('#commandInput').evaluate(node => document.activeElement === node), true, 'Ny chatt did not focus the composer');
  report.interactions.chatsMenuDrawer = 'passed';

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl, { waitUntil: 'load' });
  await page.locator('#studioMenuToggle').click();
  await page.waitForFunction(() => !document.querySelector('#studioRail').hidden);
  await page.waitForFunction(() => document.querySelector('#studioRail').getAnimations().every(animation => animation.playState === 'finished'));
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-chats-menu.png') });
  const drawerState = await page.evaluate(() => ({ visible: !document.querySelector('#studioRail').hidden, cls: document.querySelector('#studio').classList.contains('rail-docked'), chatLeft: document.querySelector('#operator').getBoundingClientRect().left, railLeft: document.querySelector('#studioRail').getBoundingClientRect().left, railRight: document.querySelector('#studioRail').getBoundingClientRect().right, backdrop: !document.querySelector('#studioMenuBackdrop').hidden }));
  assert.ok(drawerState.visible && !drawerState.cls && drawerState.backdrop, 'wide screens use the same dismissible overlay drawer: ' + JSON.stringify(drawerState));
  assert.ok(drawerState.chatLeft < drawerState.railRight && drawerState.railLeft > drawerState.chatLeft, 'the drawer floats over the chat without reserving or shifting its width');
  await page.locator('#studioMenuToggle').click();
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'the overlay menu closes on its toggle');
  await page.reload({ waitUntil: 'load' });
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'a closed menu stays closed after reload');
  await page.locator('#studioMenuToggle').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'Escape closes the desktop overlay too');
  // Studio opens beside the chat; the navigation drawer never changes the chat column.
  await page.locator('#studioToggle').click();
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState === 'finished' || animation.effect?.getTiming().iterations === Infinity));
  const split = await page.evaluate(() => ({ chat: document.querySelector('#operator').getBoundingClientRect(), studio: document.querySelector('#gameRoom').getBoundingClientRect(), railHidden: document.querySelector('#studioRail').hidden }));
  assert.ok(split.railHidden && Math.abs(split.chat.right - split.studio.left) <= 1, 'chat and Studio form one stable split view: ' + JSON.stringify(split));
  assert.ok(split.chat.width >= 480, 'chat keeps a readable column beside Studio');
  await page.screenshot({ path: resolve(OUTPUT, 'desktop-studio-open.png') });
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
  assert.equal(immersive.headerOpacity, '0', 'Studio header remains visible over expanded gameplay');
  assert.equal(immersive.headerPointerEvents, 'none', 'hidden Studio header still intercepts gameplay input');
  assert.equal(immersive.panelHeadDisplay, 'none', 'Studio panel chrome remains visible in immersive play');
  assert.equal(immersive.previewStateDisplay, 'none', 'preview status overlay competes with the game in immersive play');
  await page.screenshot({ path: resolve(OUTPUT, 'phone-immersive-play.png') });
  await page.evaluate(() => document.querySelector('#studio').classList.remove('preview-expanded'));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#studioToggle').getAttribute('aria-expanded'), 'false', 'Escape did not give the chat back');
  report.interactions.phoneStudio = 'passed';

  // A review capsule arrives through the real chat SSE path. The owner can unselect a file,
  // then explicitly ask NyaNinja to apply only the remaining selection.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl, { waitUntil: 'load' });
  const reviewDigest = 'a'.repeat(64);
  reviewCapsule = {
    schema: 'nyaninja/workspace-review-capsule/v1',
    digest: reviewDigest,
    base_revision: 7,
    batch_id: 'b'.repeat(32),
    files: [
      { path: 'src/engine.mjs', operation: 'replace', old_sha256: 'b'.repeat(64), new_sha256: 'c'.repeat(64),
        lines_added: 1, lines_removed: 1, preview: { before: 'const speed = 1;', after: 'const speed = 2;', truncated: false } },
      { path: 'src/unused.mjs', operation: 'replace', old_sha256: 'd'.repeat(64), new_sha256: 'e'.repeat(64),
        lines_added: 0, lines_removed: 0, preview: { before: 'const unused = 1;', after: 'const unused = 2;', truncated: false } }
    ]
  };
  reviewMode = true;
  await page.locator('#commandInput').fill('Visa ett granskningsförslag');
  await page.locator('#commandForm').evaluate(form => form.requestSubmit());
  const reviewCard = page.locator('.workspace-review-card');
  await reviewCard.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await reviewCard.locator('.workspace-review-file').count(), 2, 'review capsule did not render each file');
  assert.equal(await page.evaluate(() => [...document.styleSheets].some(sheet => sheet.href?.endsWith('/chat/chat.css'))), true, 'chat review styles were not loaded');
  const applyReview = reviewCard.locator('.workspace-review-apply');
  assert.equal(await applyReview.isDisabled(), true, 'review can be approved while the proposal run is still active');
  assert.equal(typeof releaseReviewCompletion, 'function', 'the simulated proposal stream is still open');
  releaseReviewCompletion();
  await page.waitForFunction(() => !document.querySelector('#commandForm').classList.contains('busy'));
  assert.equal(await applyReview.isDisabled(), false, 'review approval did not unlock after the run completed');
  await reviewCard.locator('.workspace-review-file').nth(1).locator('input[type=checkbox]').uncheck();
  const approvedTurn = page.waitForResponse(response =>
    response.url().endsWith('/api/chat') && response.request().method() === 'POST' &&
    String(response.request().postDataJSON()?.message ?? '').includes(reviewDigest), { timeout: 5000 });
  await applyReview.click();
  await approvedTurn;
  assert.equal(chatRequests.length, 2, 'approval did not start a new owner-authorized chat turn');
  assert.match(chatRequests[1].message, new RegExp(reviewDigest));
  assert.match(chatRequests[1].message, /src\/engine\.mjs/);
  assert.doesNotMatch(chatRequests[1].message, /src\/unused\.mjs/, 'an unselected file was included in the approval');
  assert.ok(await reviewCard.locator('.workspace-review-copy-all').isVisible(), 'review copy action is missing');

  await page.locator('#commandInput').fill('Visa ett andra granskningsförslag som misslyckas');
  await page.locator('#commandForm').evaluate(form => form.requestSubmit());
  await page.waitForFunction(() => document.querySelectorAll('.workspace-review-card').length === 2);
  await page.waitForFunction(() => !document.querySelector('#commandForm').classList.contains('busy'));
  const failedReview = page.locator('.workspace-review-card').nth(1);
  assert.equal(await failedReview.locator('.workspace-review-apply').isDisabled(), true,
    'a failed proposal run must never unlock owner approval');
  assert.equal(chatRequests.length, 3, 'failed proposal fixture did not run');
  report.interactions.ownerReviewedPatchCapsule = 'passed';
  report.interactions.failedProposalApprovalRemainsLocked = 'passed';

  assert.deepEqual(pageErrors, [], 'Studio raised uncaught browser errors');
  report.pageErrors = pageErrors;
  await writeFile(resolve(OUTPUT, 'studio-layout-proof.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} finally {
  if (releaseReviewCompletion) releaseReviewCompletion();
  if (browser) await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
