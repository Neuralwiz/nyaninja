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
  ['/experience.css', ['experience.css', 'text/css; charset=utf-8']],
  ['/chat/chat.css', ['chat/chat.css', 'text/css; charset=utf-8']],
  ['/assets.css', ['assets.css', 'text/css; charset=utf-8']],
  ['/bot-conversation.css', ['bot-conversation.css', 'text/css; charset=utf-8']],
  ['/studio.js', ['studio.js', 'text/javascript; charset=utf-8']],
  ['/bot-conversation.js', ['bot-conversation.js', 'text/javascript; charset=utf-8']],
  ['/credits.js', ['credits.js', 'text/javascript; charset=utf-8']],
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
        botStylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href?.endsWith('/bot-conversation.css')),
        scriptLoaded: [...document.scripts].some(script => script.src.endsWith('/studio.js')),
        botConversationScriptLoaded: [...document.scripts].some(script => script.src.endsWith('/bot-conversation.js')),
        studioToggleVisible: Boolean(studioToggle && getComputedStyle(studioToggle).display !== 'none'),
        studioOpen: document.querySelector('#studio').classList.contains('studio-open')
      };
    });
    assert.equal(metrics.stylesheetLoaded, true, viewport.name + ': stylesheet missing');
    assert.equal(metrics.botStylesheetLoaded, true, viewport.name + ': Bot Studio stylesheet missing');
    assert.equal(metrics.scriptLoaded, true, viewport.name + ': application script missing');
    assert.equal(metrics.botConversationScriptLoaded, true, viewport.name + ': Bot Studio conversation script missing');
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
  const botRegistry = [{
    id: 'researcher', version: '1.2.0', role: 'Research specialist',
    description: 'Collects source-bound facts for the Operator.',
    mode: 'mission_worker', maxRisk: 'read', workspaceScope: 'none',
    capabilities: [{ id: 'web.research', version: '2.0.0' }],
    permissions: ['web.read'], independentReviewRequired: true,
    digest: 'a'.repeat(64), status: 'active'
  }];
  await page.route('**/v1/projects/*/bots**', async route => {
    const request = route.request();
    const headers = request.headers();
    assert.match(headers['x-nyaninja-project-key'] || '', /^[a-f0-9]{64}$/, 'Bot Registry request must carry the project access key');
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      assert.equal(body.expectedCurrentVersion, null);
      assert.equal(body.profile.mode, 'mission_worker');
      assert.equal(body.profile.independentReviewRequired, true);
      assert.equal(body.profile.workspaceScope, body.profile.maxRisk === 'read' ? 'none' : 'task_snapshot');
      assert.deepEqual(body.profile.capabilities, [{ id: 'web.research', version: '2.0.0' }]);
      assert.deepEqual(body.profile.permissions, ['web.read']);
      const profile = { ...body.profile, digest: 'b'.repeat(64), status: 'active', createdAt: new Date().toISOString() };
      botRegistry.push(profile);
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ok: true, profile }) });
      return;
    }
    if (request.method() === 'DELETE') {
      const body = request.postDataJSON();
      const id = decodeURIComponent(new URL(request.url()).pathname.split('/').at(-1));
      const index = botRegistry.findIndex(profile => profile.id === id && profile.version === body.expectedCurrentVersion);
      assert.notEqual(index, -1, 'retirement must pin the exact current profile version');
      botRegistry[index] = { ...botRegistry[index], status: 'retired' };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, profile: botRegistry[index] }) });
      return;
    }
    if (new URL(request.url()).pathname.endsWith('/readiness')) {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, readiness: {
          schema: 'nyaninja/bot-runtime-readiness/v1', freshness: 'fresh',
          missionExecution: { enabled: true, reason: null, verifiedBindings: [{
            capability: { id: 'web.research', version: '2.0.0' },
            executor: { name: 'read_web', version: '1.0.0', risk: 'read' },
            verifier: { name: 'verify_web', version: '1.0.0' }, permissions: ['web.read']
          }] },
          profiles: botRegistry.filter(profile => profile.status !== 'retired').map(profile => ({
            id: profile.id, version: profile.version, executionStatus: 'ready', blockers: []
          }))
        } })
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, profiles: botRegistry.filter(profile => profile.status !== 'retired') })
    });
  });
  await page.route('**/v1/projects/*/connections/github', async route => {
    assert.match(route.request().headers()['x-nyaninja-project-key'] || '', /^[a-f0-9]{64}$/, 'GitHub connection request must carry the project access key');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, connections: [{ accountId: '12345', subject: 'neuralwiz', status: 'verified', repositoryAccess: true }, { accountId: '67890', subject: 'neuralwiz-work', status: 'verified', repositoryAccess: true }]
    }) });
  });
  await page.route('**/v1/projects/*/connections/github/repositories**', async route => {
    assert.match(route.request().headers()['x-nyaninja-project-key'] || '', /^[a-f0-9]{64}$/, 'GitHub repository request must carry the project access key');
    const accountId = new URL(route.request().url()).searchParams.get('accountId');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, accountId, repositories: [{ id: 987, fullName: 'Neuralwiz/nyaninja', private: true, defaultBranch: 'main' }]
    }) });
  });
  await page.route('**/v1/projects/*/connections/github/snapshot', async route => {
    const body = route.request().postDataJSON();
    assert.equal(body.accountId, '67890');
    assert.equal(body.repository, 'Neuralwiz/nyaninja');
    assert.equal(body.ref, 'main');
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({
      ok: true,
      snapshot: {
        snapshotId: '11111111-2222-4333-8444-555555555555',
        repository: 'Neuralwiz/nyaninja',
        resolvedCommitSha: 'a'.repeat(40),
        manifestSha256: 'b'.repeat(64),
        fileCount: 120
      },
      materialization: 'not_run',
      materializationPreflight: { ready: true, blockers: [] }
    }) });
  });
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
  await page.waitForFunction(() => window.nyaBotConversationIntakeReady === true, null, { timeout: 5000 }).catch(() => {
    throw new Error('Bot Studio intake did not initialize. Browser errors: ' + JSON.stringify(pageErrors));
  });
  await page.locator('#newMissionButton').click();
  await page.locator('.bot-intake').waitFor({ state: 'visible' }).catch(() => {
    throw new Error('Bot Studio intake did not open. Browser errors: ' + JSON.stringify(pageErrors));
  });
  assert.equal(await page.locator('.bot-intake-intro h2').textContent(), 'Vad vill du få gjort?');
  await page.locator('.bot-intake-goal').fill('Granska repot och identifiera de viktigaste förbättringarna.');
  await page.waitForFunction(() => document.querySelector('.bot-intake-select[name="bot"] option[value="researcher@1.2.0"]'));
  await page.locator('.bot-intake-select[name="bot"]').selectOption('researcher@1.2.0');
  await page.waitForFunction(() => document.querySelector('.bot-intake-select[name="account"] option[value="67890"]'));
  const accountRefresh = page.waitForResponse(response => response.url().includes('/connections/github/repositories?accountId=67890'));
  await page.locator('.bot-intake-select[name="account"]').selectOption('67890');
  await accountRefresh;
  await page.waitForFunction(() => document.querySelector('.bot-intake-select[name="repository"] option[value="Neuralwiz/nyaninja"]'));
  await page.locator('.bot-intake-select[name="repository"]').selectOption('Neuralwiz/nyaninja');
  await page.locator('.bot-intake-input[name="ref"]').fill('main');
  await page.screenshot({ path: resolve(OUTPUT, 'phone-new-bot-conversation.png') });
  await page.locator('.bot-intake-start').click();
  await page.locator('.bot-intake').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#commandInput')?.value.includes('Valt GitHub-repository: Neuralwiz/nyaninja'));
  assert.equal(await page.locator('#studioRail').evaluate(node => node.hidden), true, 'the drawer did not close after creating a bot conversation');
  assert.equal(await page.locator('#commandInput').evaluate(node => document.activeElement === node), true, 'new bot conversation did not focus the composer');
  const boundContext = await page.evaluate(() => {
    const projectId = window.nyaNinjaProjectContext.projectId;
    const missionId = localStorage.getItem('nyaninja.mission.v1:' + projectId);
    return JSON.parse(localStorage.getItem('nyaninja.bot-conversation-context.v1:' + projectId + ':' + missionId));
  });
  assert.deepEqual(boundContext.profile, { id: 'researcher', version: '1.2.0' }, 'the exact bot profile version was not pinned');
  assert.deepEqual(boundContext.repository, {
    repository: 'Neuralwiz/nyaninja',
    snapshotId: '11111111-2222-4333-8444-555555555555',
    resolvedCommitSha: 'a'.repeat(40),
    manifestSha256: 'b'.repeat(64)
  }, 'the exact repository snapshot was not pinned');
  assert.match(await page.locator('#commandInput').inputValue(), /materialization är fortfarande not_run/);
  await page.locator('#studioMenuToggle').click();
  await page.locator('#newMissionButton').click();
  await page.locator('.bot-intake').waitFor({ state: 'visible' });
  await page.locator('.bot-intake-goal').fill('Dela upp en större uppgift i verifierbara specialistuppgifter.');
  await page.locator('.bot-intake-select[name="mode"]').selectOption('team');
  await page.locator('.bot-intake-start').click();
  await page.locator('.bot-intake').waitFor({ state: 'hidden' });
  const teamContext = await page.evaluate(() => {
    const projectId = window.nyaNinjaProjectContext.projectId;
    const missionId = localStorage.getItem('nyaninja.mission.v1:' + projectId);
    return JSON.parse(localStorage.getItem('nyaninja.bot-conversation-context.v1:' + projectId + ':' + missionId));
  });
  assert.equal(teamContext.executionMode, 'team', 'specialist team mode was not pinned to its Mission');
  assert.equal(teamContext.profile, null, 'automatic specialist selection should remain explicit');
  assert.equal(teamContext.repository, null, 'the current project workspace remains the default');
  report.interactions.chatsMenuDrawer = 'passed';
  report.interactions.botConversationIntake = 'passed';
  report.interactions.specialistTeamIntake = 'passed';

  // Bot Studio exercises the durable owner registry lifecycle; the UI must
  // preserve the distinction between profile registration and runtime readiness.
  await page.locator('#studioMenuToggle').click();
  await page.locator('#botStudioToggle').click();
  await page.waitForFunction(() => document.querySelector('#botStudioList')?.textContent.includes('Research specialist'));
  assert.equal(await page.locator('#botStudio').evaluate(node => node.hidden), false, 'Bot Studio did not open');
  assert.equal(await page.locator('#botStudioToggle').getAttribute('aria-expanded'), 'true', 'Bot Studio toggle state is not synchronized');
  assert.equal(await page.locator('#botStudioList .bot-profile-state').textContent(), 'Körklar · kontrollerad', 'runtime readiness projection is not shown');
  assert.match(await page.locator('#botStudioList').textContent(), /Senast kontrollerad mot aktuell executor/, 'ready status must be tied to the latest runtime observation');
  assert.equal(await page.locator('#botStudioCount').textContent(), '1', 'profile count is incorrect');
  await page.screenshot({ path: resolve(OUTPUT, 'phone-bot-studio-roster.png') });
  await page.locator('#botCreateOpen').click();
  await page.locator('#botCreateForm [name="id"]').fill('qa-reviewer');
  await page.locator('#botCreateForm [name="role"]').fill('QA reviewer');
  await page.locator('#botCreateForm [name="description"]').fill('Challenges implementation claims and reports reproducible failures.');
  assert.equal(await page.locator('#botCreateSubmit').isDisabled(), true, 'profile creation must stay gated until an explicit capability is selected');
  await page.locator('#botCreateForm [name="capability"]').selectOption('web.research@2.0.0');
  assert.equal(await page.locator('#botCreateSubmit').isDisabled(), false, 'a fresh verified capability should enable profile registration');
  await page.locator('#botCreateSubmit').click();
  await page.waitForFunction(() => document.querySelector('#botStudioList')?.textContent.includes('QA reviewer'));
  assert.equal(await page.locator('#botStudioCount').textContent(), '2', 'new profile was not loaded from the registry');
  assert.match(await page.locator('#botStudioStatus').textContent(), /registrerades/);
  await page.locator('.bot-profile-card:has-text("QA reviewer") .bot-profile-retire').click();
  await page.waitForFunction(() => document.querySelector('#botStudioList')?.textContent.includes('Research specialist') && !document.querySelector('#botStudioList')?.textContent.includes('QA reviewer'));
  assert.equal(await page.locator('#botStudioCount').textContent(), '1', 'retired profile remains in active roster');
  report.interactions.botStudioRegistryLifecycle = 'passed';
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

  assert.deepEqual(pageErrors, [], 'Studio raised uncaught browser errors');
  report.pageErrors = pageErrors;
  await writeFile(resolve(OUTPUT, 'studio-layout-proof.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} finally {
  if (browser) await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
