#!/usr/bin/env node
/**
 * Frank floor playtest: plays built slot games in a play-money test lobby and
 * writes a feature-claim ledger per game. Deterministic (no model, no network).
 *
 *   node scripts/run-slot-floor.mjs --game <dist dir> [--game <dist dir> ...]
 *        [--out <dir>] [--desktop 30] [--mobile 15] [--cash 500] [--chrome /usr/bin/google-chrome]
 *
 * Requires playwright (or playwright-core) resolvable from cwd or NODE_PATH.
 */
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runWalletFloor } from '../src/verification/wallet-floor-harness.mjs';
import { FRANK_FLOOR_PROFILE, createFrankFloorWallet, parseDisplayedMoney, pairRounds } from '../src/adapters/slots/frank-floor-protocol.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const games = args.flatMap((a, i) => a === '--game' ? [args[i + 1]] : []);
if (!games.length) { console.error('usage: run-slot-floor.mjs --game <dist dir> [...]'); process.exit(2); }
const req = createRequire(path.join(process.cwd(), 'noop.js'));
let chromium;
for (const mod of ['playwright', 'playwright-core']) { try { ({ chromium } = req(mod)); break; } catch { /* next */ } }
if (!chromium) { console.error('playwright not installed'); process.exit(2); }
const out = path.resolve(opt('out', 'slot-floor-out'));
const protocol = { profile: FRANK_FLOOR_PROFILE, createWallet: createFrankFloorWallet, parseDisplayedMoney, pairRounds };
const summary = [];
for (const game of games) {
  const abs = path.resolve(game);
  const name = path.basename(abs) === 'dist' ? path.basename(path.dirname(abs)) : path.basename(abs);
  const dir = path.join(out, name.replace(/[^A-Za-z0-9_-]+/g, '-'));
  console.log(`== ${name}`);
  try {
    const { ledger } = await runWalletFloor({
      chromium, executablePath: opt('chrome', undefined), gameDir: game, protocol, outDir: dir,
      subject: { name, dist: path.resolve(game) },
      desktopRounds: Number(opt('desktop', 30)), mobileRounds: Number(opt('mobile', 15)), cashSek: Number(opt('cash', 500)),
      quietMs: Number(opt('quiet', 2500)), stuckMs: Number(opt('stuck', 30000)),
      log: line => console.log(line)
    });
    summary.push({ name, verdict: ledger.verdict, summary: ledger.summary, totals: ledger.totals, claims: ledger.claims.map(c => ({ id: c.id, status: c.status, reason: c.reason ?? null })) });
    console.log(`   verdict=${ledger.verdict} ${JSON.stringify(ledger.summary)}`);
  } catch (err) {
    summary.push({ name, verdict: 'harness_error', error: String(err?.message || err) });
    console.log(`   harness_error ${err?.message || err}`);
  }
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
const strict = args.includes('--expect');
if (strict) {
  const expect = JSON.parse(fs.readFileSync(opt('expect'), 'utf8'));
  const bad = summary.flatMap(g => (expect[g.name] || []).filter(([id, status]) => g.claims?.find(c => c.id === id)?.status !== status).map(([id, status]) => `${g.name}:${id} expected ${status} got ${g.claims?.find(c => c.id === id)?.status}`));
  if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
}
