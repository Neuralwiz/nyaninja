/**
 * Verification Engine: wallet floor harness.
 *
 * Plays a *built* game inside a minimal test lobby with play money, through a
 * pluggable lobby protocol (e.g. src/adapters/slots/frank-floor-protocol.mjs),
 * on desktop and phone viewports with real mouse/touch input. Records every
 * report, then hands the observations to auditWalletRounds(). Deterministic:
 * no model calls, no network beyond 127.0.0.1 (external requests are aborted
 * and their console noise is tagged as environment), no writes to the project.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { auditWalletRounds } from './wallet-round-audit.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.webm': 'video/webm', '.mp4': 'video/mp4' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const VIEWPORTS = Object.freeze({
  desktop: { name: 'desktop', viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 },
  mobile: { name: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }
});

const LOBBY_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>wallet floor</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;width:100vw;height:100vh;display:block}</style></head>
<body><iframe id="game" src="/game/index.html" allow="autoplay"></iframe><script>
const frame = document.getElementById('game');
window.__floorSend = msg => frame.contentWindow.postMessage(msg, location.origin);
addEventListener('message', async e => {
  if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
  let reply = null;
  try { reply = await window.__floorBridge(JSON.parse(JSON.stringify(e.data))); } catch (err) { reply = null; }
  if (reply) window.__floorSend(reply);
});
</script></body></html>`;

/** Static server: /lobby.html is the harness lobby, /game/* is the built game (read-only). */
export function serveFloor(gameDir) {
  const root = path.resolve(gameDir);
  if (!fs.existsSync(path.join(root, 'index.html'))) throw new Error('WALLET_FLOOR_GAME_NOT_BUILT');
  const server = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://floor').pathname); } catch { res.statusCode = 400; return res.end(); }
    if (p === '/' || p === '/lobby.html') { res.setHeader('content-type', MIME['.html']); return res.end(LOBBY_HTML); }
    if (!p.startsWith('/game/')) { res.statusCode = 404; return res.end(); }
    const file = path.resolve(root, '.' + p.slice('/game'.length));
    if (file !== root && !file.startsWith(root + path.sep)) { res.statusCode = 403; return res.end(); }
    let target = file;
    try { if (fs.statSync(target).isDirectory()) target = path.join(target, 'index.html'); } catch { res.statusCode = 404; return res.end(); }
    if (!fs.existsSync(target)) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', MIME[path.extname(target).toLowerCase()] || 'application/octet-stream');
    fs.createReadStream(target).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

// ---- in-page probes (run inside the game frame) ----
const PROBE_CONTROL = sel => {
  const el = document.querySelector(sel);
  if (!el) return null;
  const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
  return { disabled: el.disabled === true, ariaDisabled: el.getAttribute('aria-disabled') === 'true', opacity: Number(cs.opacity), filter: cs.filter, pointerEvents: cs.pointerEvents, cursor: cs.cursor, className: String(el.className || ''), visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' };
};
const PROBE_TEXT = () => {
  const lines = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const t = n.textContent.replace(/\s+/g, ' ').trim();
    if (t.length < 2) continue;
    const el = n.parentElement;
    if (!el || !el.checkVisibility || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
    lines.add(t.slice(0, 120));
  }
  return [...lines];
};
const PROBE_UI = () => {
  const vis = el => el.checkVisibility && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const inView = r => r.width >= 1 && r.height >= 1 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const controls = [];
  for (const el of document.querySelectorAll('button, [role=button], a[href], input:not([type=hidden]), select')) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (!inView(r)) continue;
    const name = (el.getAttribute('aria-label') || el.id || el.innerText || el.className || el.tagName).toString().replace(/\s+/g, ' ').trim().slice(0, 40);
    controls.push({ name, width: r.width, height: r.height });
  }
  const texts = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const t = n.textContent.replace(/\s+/g, ' ').trim();
    if (t.length < 2 || !/[\p{L}\p{N}]/u.test(t)) continue;
    const el = n.parentElement;
    if (!el || el.closest('svg') || !vis(el)) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    const rr = range.getBoundingClientRect();
    if (!inView(rr)) continue;
    const r = el.getBoundingClientRect();
    const scale = el.offsetWidth > 0 ? r.width / el.offsetWidth : (el.offsetHeight > 0 ? r.height / el.offsetHeight : 1);
    const px = parseFloat(getComputedStyle(el).fontSize) * (Number.isFinite(scale) && scale > 0 ? scale : 1);
    const key = t.slice(0, 60);
    if (!texts.has(key) || texts.get(key).px > px) texts.set(key, { text: key, px });
  }
  return { controls, texts: [...texts.values()] };
};

function looksDisabled(now, idle, disabledPattern = /disabled|inactive|locked|broke|no-?funds|is-off/i) {
  if (!now) return false;
  if (now.disabled || now.ariaDisabled || now.pointerEvents === 'none' || now.opacity <= 0.6 || now.cursor === 'not-allowed') return true;
  if (/grayscale\((?:0\.[5-9]|1)|saturate\(0(?:\.[0-4])?\)|brightness\(0\.[0-6]/.test(now.filter || '')) return true;
  if (idle && now.className !== idle.className && disabledPattern.test(now.className.replace(idle.className, ''))) return true;
  return false;
}

async function readBalance(frame, selector, parse) {
  let last = null;
  for (let i = 0; i < 12; i++) {
    const text = await frame.locator(selector).first().innerText({ timeout: 500 }).catch(() => null);
    const value = parse(text);
    if (value !== null && value === last) return value;
    last = value;
    await sleep(250);
  }
  return last;
}

async function clickContinue(frame, re) {
  const buttons = frame.locator('button:visible, [role=button]:visible');
  const count = Math.min(await buttons.count().catch(() => 0), 40);
  for (let i = 0; i < count; i++) {
    const b = buttons.nth(i);
    const text = ((await b.innerText({ timeout: 200 }).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    if (text && re.test(text)) { await b.click({ timeout: 1000 }).catch(() => {}); return text; }
  }
  return null;
}

function classifyError(message) {
  return /fonts\.(?:googleapis|gstatic)|favicon|net::ERR_|Failed to load resource|ERR_BLOCKED|ERR_FAILED|blocked by|AudioContext|autoplay/i.test(message) ? 'environment' : 'game';
}

/**
 * Run one viewport session. Returns the wallet snapshot plus attempts/probes.
 */
async function runSession({ browser, origin, protocol, device, rounds, cashSek, stuckMs, quietMs, insufficientProbe, uiProbe, errors, log }) {
  const { profile } = protocol;
  const wallet = protocol.createWallet({ cashSek });
  const context = await browser.newContext({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch, deviceScaleFactor: device.deviceScaleFactor });
  await context.route(url => !url.href.startsWith(origin), route => route.abort());
  await context.exposeBinding('__floorBridge', (_src, data) => wallet.receive(data, { viewport: device.name, at: Date.now() }));
  const page = await context.newPage();
  page.on('pageerror', err => errors.push({ message: `[${device.name}] ${err.message}`, source: classifyError(err.message) }));
  page.on('console', msg => { if (msg.type() === 'error') { const t = msg.text(); errors.push({ message: `[${device.name}] ${t}`, source: classifyError(t) }); } });
  page.on('requestfailed', req => { if (req.url().startsWith(origin)) errors.push({ message: `[${device.name}] request failed ${new URL(req.url()).pathname}`, source: 'game' }); });
  page.on('response', res => { if (res.url().startsWith(origin + '/game/') && res.status() >= 400 && !/favicon/i.test(res.url())) errors.push({ message: `[${device.name}] ${res.status()} ${new URL(res.url()).pathname}`, source: 'game' }); });

  await page.goto(origin + '/lobby.html', { waitUntil: 'load' });
  const frame = page.frameLocator('#game');
  const gameFrame = () => page.frames().find(f => f.url().includes('/game/'));
  const attempts = [];
  let booted = false; let bootReason = null;

  // Boot: wait for the game's ready handshake, press a connect/enter button if the game shows one.
  const t0 = Date.now();
  let bootClicked = null;
  while (Date.now() - t0 < 20000) {
    const btn = frame.locator('button:visible').filter({ hasText: profile.bootText });
    const bootVisible = await btn.count().catch(() => 0);
    if (bootVisible) {
      const b = btn.first();
      bootClicked = ((await b.innerText().catch(() => '')) || '').trim();
      await (device.hasTouch ? b.tap({ timeout: 2000 }) : b.click({ timeout: 2000 })).catch(() => {});
      await sleep(600);
      continue;
    }
    // Some games paint a connect screen a moment after the ready handshake; give it 2 s.
    if (wallet.ready && Date.now() - t0 > 2000 && await frame.locator(profile.spinSelector).first().isVisible().catch(() => false)) break;
    await sleep(250);
  }
  if (!wallet.ready) bootReason = 'NO_READY_HANDSHAKE';
  else if (!await frame.locator(profile.spinSelector).first().isVisible().catch(() => false)) bootReason = 'SPIN_CONTROL_NOT_VISIBLE';
  await sleep(1200);
  await clickContinue(frame, profile.continueText);
  const idleControl = await gameFrame()?.evaluate(PROBE_CONTROL, profile.spinSelector).catch(() => null);

  let mobileUi = null;
  if (uiProbe && !bootReason) {
    const ui = await gameFrame()?.evaluate(PROBE_UI).catch(() => null);
    mobileUi = ui ? { viewport: `${device.viewport.width}x${device.viewport.height}`, ...ui } : null;
    await page.screenshot({ path: uiProbe.screenshotPath, fullPage: false }).catch(() => {});
  }

  let lastStake = null;
  for (let i = 0; i < rounds && !bootReason; i++) {
    const before = wallet.counts().spins;
    const stakeGuess = lastStake ?? 0;
    const affordable = wallet.cash + 1e-9 >= stakeGuess;
    if (!affordable) break;
    const start = Date.now();
    let clicks = 0; let firstAt = null;
    const spin = frame.locator(profile.spinSelector).first();
    while (Date.now() - start < stuckMs) {
      if (clicks === 0 || (Date.now() - start) > clicks * 10000) { // slow reels must not get a second spin
        clicks++;
        await (device.hasTouch ? spin.tap({ timeout: 2000 }) : spin.click({ timeout: 2000 })).catch(() => {});
      }
      if (wallet.counts().spins > before) { firstAt = Date.now(); break; }
      await sleep(100);
    }
    if (firstAt === null) {
      attempts.push({ index: i, viewport: device.name, affordable: true, settled: false, settleMs: Date.now() - start, clicks });
      log?.(`  ${device.name} #${i + 1}: STUCK after ${clicks} clicks`);
      continue;
    }
    // Quiet period: features/tumbles may book more spins; press continue CTAs while waiting.
    let lastCount = wallet.counts().spins; let lastChange = Date.now(); const capAt = Date.now() + 240000;
    while (Date.now() < capAt) {
      await sleep(300);
      const c = wallet.counts().spins;
      if (c !== lastCount) { lastCount = c; lastChange = Date.now(); }
      if (Date.now() - lastChange > 900) { const cta = await clickContinue(frame, profile.continueText); if (cta) lastChange = Date.now(); }
      if (Date.now() - lastChange > quietMs) break;
    }
    const display = await readBalance(frame, profile.balanceSelector, protocol.parseDisplayedMoney);
    wallet.annotateLastSpin({ displayAfter: display });
    const snap = wallet.snapshot();
    const paidStake = snap.spins.slice(before).map(s => s.stake).find(s => s > 0);
    if (paidStake) lastStake = paidStake;
    attempts.push({ index: i, viewport: device.name, affordable: true, settled: true, settleMs: firstAt - start, clicks, booked: snap.spins.length - before });
    log?.(`  ${device.name} #${i + 1}: +${snap.spins.length - before} booking(s), wallet ${wallet.cash}, screen ${display}`);
  }
  booted = !bootReason && attempts.some(a => a.settled);
  if (!bootReason && !booted) bootReason = 'NO_SPIN_SETTLED';

  let insufficientFunds = null;
  if (insufficientProbe && booted) {
    const stake = lastStake ?? 10;
    const balance = Math.max(0.01, Math.round(stake * 30) / 100);
    const f = gameFrame();
    // Baseline text while the balance still covers the stake; anything new after is feedback.
    const textBefore = await f.evaluate(PROBE_TEXT).catch(() => []);
    await page.evaluate(msg => window.__floorSend(msg), wallet.setCash(balance));
    await sleep(1500);
    const control = await f.evaluate(PROBE_CONTROL, profile.spinSelector).catch(() => null);
    const c0 = wallet.counts();
    const spin = frame.locator(profile.spinSelector).first();
    // force: a disabled control must still receive the press (that is the behaviour under test).
    await (device.hasTouch ? spin.tap({ timeout: 2000, force: true }) : spin.click({ timeout: 2000, force: true })).catch(() => {});
    await sleep(3000);
    const c1 = wallet.counts();
    const snap = wallet.snapshot();
    const textAfter = await f.evaluate(PROBE_TEXT).catch(() => []);
    const fresh = textAfter.filter(t => !textBefore.includes(t));
    const message = fresh.find(t => profile.feedbackText.test(t)) || null;
    insufficientFunds = {
      ran: true,
      balance,
      stake,
      charged: snap.spins.slice(c0.spins).some(s => s.stake > 0 && !s.rejected),
      roundStarted: c1.spins > c0.spins || c1.logs > c0.logs,
      lobbySignal: c1.signals > c0.signals ? snap.signals[snap.signals.length - 1] : null,
      inGameMessage: message,
      betLowered: false,
      controlLooksDisabled: looksDisabled(control, idleControl),
      control,
      screenText: textAfter.slice(0, 12)
    };
    await page.screenshot({ path: insufficientProbe.screenshotPath }).catch(() => {});
  }
  if (uiProbe && uiProbe.afterScreenshotPath) await page.screenshot({ path: uiProbe.afterScreenshotPath }).catch(() => {});
  const snapshot = wallet.snapshot();
  await context.close();
  return { booted, bootReason, bootClicked, attempts, snapshot, insufficientFunds, mobileUi, gameId: wallet.gameId };
}

/**
 * Play a built game on desktop + phone and return { ledger, observations }.
 * `protocol` = { profile, createWallet, parseDisplayedMoney, pairRounds }.
 */
export async function runWalletFloor({ chromium, executablePath, gameDir, protocol, subject, outDir, desktopRounds = 30, mobileRounds = 15, cashSek = 500, stuckMs = 30000, quietMs = 2500, log } = {}) {
  if (!chromium || !protocol?.createWallet) throw new Error('WALLET_FLOOR_INPUT_INVALID');
  fs.mkdirSync(outDir, { recursive: true });
  const { server, origin } = await serveFloor(gameDir);
  const browser = await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  const errors = [];
  try {
    const desktop = await runSession({ browser, origin, protocol, device: VIEWPORTS.desktop, rounds: desktopRounds, cashSek, stuckMs, quietMs, errors, log,
      insufficientProbe: { screenshotPath: path.join(outDir, 'desktop-insufficient-funds.png') } });
    const mobile = await runSession({ browser, origin, protocol, device: VIEWPORTS.mobile, rounds: mobileRounds, cashSek, stuckMs, quietMs, errors, log,
      uiProbe: { screenshotPath: path.join(outDir, 'mobile-idle.png'), afterScreenshotPath: path.join(outDir, 'mobile-after.png') },
      insufficientProbe: { screenshotPath: path.join(outDir, 'mobile-insufficient-funds.png') } });
    const spins = [...desktop.snapshot.spins, ...mobile.snapshot.spins];
    const logs = [...desktop.snapshot.logs, ...mobile.snapshot.logs];
    const rounds = protocol.pairRounds({ spins, logs });
    const run = {
      booted: desktop.booted || mobile.booted,
      bootReason: desktop.bootReason || mobile.bootReason,
      rounds,
      attempts: [...desktop.attempts, ...mobile.attempts],
      errors,
      insufficientFunds: mergeInsufficient(desktop.insufficientFunds, mobile.insufficientFunds),
      mobileUi: mobile.mobileUi
    };
    const ledger = auditWalletRounds({ run, subject: { ...subject, gameId: desktop.gameId || mobile.gameId, protocol: protocol.profile.id } });
    const observations = { desktop: strip(desktop), mobile: strip(mobile), errors, rounds };
    fs.writeFileSync(path.join(outDir, 'ledger.json'), JSON.stringify(ledger, null, 2));
    fs.writeFileSync(path.join(outDir, 'observations.json'), JSON.stringify(observations, null, 2));
    return { ledger, observations };
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
}

function strip(session) {
  return { booted: session.booted, bootReason: session.bootReason, bootClicked: session.bootClicked, attempts: session.attempts, signals: session.snapshot.signals, insufficientFunds: session.insufficientFunds, mobileUi: session.mobileUi };
}

/** A failure on either viewport is the verdict; otherwise the desktop probe stands. */
export function mergeInsufficient(a, b) {
  const runs = [a, b].filter(x => x && x.ran);
  if (!runs.length) return a || b || null;
  return {
    ran: true,
    balance: runs[0].balance,
    stake: runs[0].stake,
    charged: runs.some(r => r.charged),
    roundStarted: runs.some(r => r.roundStarted),
    lobbySignal: runs.every(r => r.lobbySignal) ? runs[0].lobbySignal : null,
    inGameMessage: runs.every(r => r.inGameMessage) ? runs[0].inGameMessage : null,
    betLowered: runs.every(r => r.betLowered),
    controlLooksDisabled: runs.every(r => r.controlLooksDisabled),
    control: runs.find(r => !r.controlLooksDisabled)?.control ?? runs[0].control,
    screenText: runs.find(r => !r.inGameMessage)?.screenText ?? runs[0].screenText
  };
}
