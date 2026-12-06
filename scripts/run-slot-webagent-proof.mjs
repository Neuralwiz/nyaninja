#!/usr/bin/env node
/**
 * Local proof for the web agent's slot_playtest: runs the exact Browser Run
 * programs against real Chromium through a CDP shim (browser.cdp → CDP
 * session), on built games served from 127.0.0.1.
 *
 *   node scripts/run-slot-webagent-proof.mjs --game <dir> [--game <dir>] [--out dir] [--desktop 8] [--mobile 4] [--expect file] [--chrome path]
 */
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { serveFloor } from '../src/verification/wallet-floor-harness.mjs';
import { runSlotPlaytest } from '../src/adapters/slots/slot-browser-tool.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const games = args.flatMap((a, i) => a === '--game' ? [args[i + 1]] : []);
const req = createRequire(path.join(process.cwd(), 'noop.js'));
let chromium;
for (const mod of ['playwright', 'playwright-core']) { try { ({ chromium } = req(mod)); break; } catch { /* next */ } }
if (!chromium || !games.length) { console.error('usage: --game <dir> (playwright required)'); process.exit(2); }
const out = path.resolve(opt('out', 'artifacts/slot-webagent'));
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: opt('chrome', undefined), args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const summary = [];
try {
  for (const game of games) {
    const abs = path.resolve(game);
    const name = path.basename(abs) === 'dist' ? path.basename(path.dirname(abs)) : path.basename(abs);
    const { server, origin } = await serveFloor(abs);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const shim = { cdp: async ({ method, params }) => cdp.send(method, params ?? {}) };
    const runBrowser = async code => {
      try { return { status: 'completed', result: await new Function('browser', `return (${code})()`)(shim) }; }
      catch (error) { return { status: 'failed', error: String(error?.message || error) }; }
    };
    const started = Date.now();
    console.log(`== ${name}`);
    const result = await runSlotPlaytest({ runBrowser, url: origin + '/game/index.html', desktopRounds: Number(opt('desktop', 8)), mobileRounds: Number(opt('mobile', 4)),
      emit: e => { if (e.type === 'execution.browser_completed') console.log(`   step ${e.step}: ${e.success ? 'ok' : 'FAILED'}`); } });
    const dir = path.join(out, name.replace(/[^A-Za-z0-9_-]+/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    for (const s of result.screenshots) fs.writeFileSync(path.join(dir, s.label + '.jpg'), Buffer.from(s.data, 'base64'));
    fs.writeFileSync(path.join(dir, 'ledger.json'), JSON.stringify({ ...result, screenshots: result.screenshots.map(s => s.label) }, null, 2));
    console.log(`   mode=${result.mode} verdict=${result.ledger.verdict} ${JSON.stringify(result.ledger.summary)} ${Math.round((Date.now() - started) / 1000)}s`);
    summary.push({ name, mode: result.mode, claims: result.ledger.claims.map(c => ({ id: c.id, status: c.status, reason: c.reason ?? null })) });
    await context.close(); server.close();
  }
} finally { await browser.close(); }
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
if (args.includes('--expect')) {
  const expect = JSON.parse(fs.readFileSync(opt('expect'), 'utf8'));
  const bad = summary.flatMap(g => (expect[g.name] || []).filter(([id, status]) => g.claims.find(c => c.id === id)?.status !== status).map(([id, status]) => `${g.name}:${id} expected ${status} got ${g.claims.find(c => c.id === id)?.status}`));
  if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
}
