// Local end-to-end proof of the autonomous playtester: serves fixtures/proof-game
// (with NyaKit installed), drives it in real Chrome through the same CDP programs
// Browser Run executes in production, and writes the claim ledger plus frames.
// Usage: node scripts/run-playtest-proof.mjs [--broken] [--out dir] [--url http://...]
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gameRuntimeKitSource } from '../src/core/game-runtime-kit.mjs';
import { extractGameClaims, ledgerAnswerSection, ledgerRepairBrief } from '../src/core/game-claim-ledger.mjs';
import { runArtifactPlaytest } from '../src/adapters/game/artifact-playtest.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const broken = args.includes('--broken');
const overwrite = args.includes('--overwrite');
const outDir = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : resolve(ROOT, 'artifacts/playtest-proof'));
const externalUrl = args.includes('--url') ? args[args.indexOf('--url') + 1] : null;
const promptFile = args.includes('--prompt') ? args[args.indexOf('--prompt') + 1] : null;
let chromium;
for (const candidate of ['playwright', '/workspace/serpent/node_modules/playwright/index.mjs']) {
  try { ({ chromium } = await import(candidate)); break; } catch {}
}
if (!chromium) { console.error('playwright not available'); process.exit(2); }
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    const body = path === '/nyaninja-kit.js' ? gameRuntimeKitSource() : await readFile(resolve(ROOT, 'fixtures/proof-game', '.' + (path === '/' ? '/index.html' : path)));
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'text/html' }); res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = externalUrl ?? 'http://127.0.0.1:' + server.address().port + '/index.html' + (broken ? '?broken=1' : overwrite ? '?overwrite=1' : '');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const session = await page.context().newCDPSession(page);
const shim = { cdp: async ({ method, params }) => ({ result: await session.send(method, params ?? {}) }) };
const executeBrowser = async code => {
  try { return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(shim)() }; }
  catch (error) { return { status: 'error', error: String(error?.message ?? error).slice(0, 200) }; }
};
const prompt = promptFile ? await readFile(promptFile, 'utf8') : 'Skapa ett 2D action RPG-spel i mörk fantasy med WASD-rörelse, musattacker, minst tre olika fiendetyper som jagar spelaren, hälsa, erfarenhet och nivåer, loot, inventarie, minst tre utrustningsföremål, minst tre sammanhängande områden, en boss med flera attackmönster, pausmeny, död och omstart, ljud och riktiga spelassets med animationer.';
const claims = extractGameClaims(prompt);
const digest = createHash('sha256').update(url).digest('hex');
const t0 = Date.now();
const { ledger, frames, run } = await runArtifactPlaytest({ executeBrowser, artifactUrl: url, artifactDigest: digest, claims, emit: event => { if (event.type.endsWith('scenario_started')) process.stdout.write(event.scenario + ' '); } });
console.log('\n' + ledgerAnswerSection(ledger));
console.log('\n' + ledgerRepairBrief(ledger));
console.log('\nplaytest ' + (Date.now() - t0) + ' ms, frames ' + frames.length);
await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'ledger.json'), JSON.stringify(ledger, null, 2));
if (args.includes('--record')) await writeFile(resolve(outDir, 'run.json'), JSON.stringify({ claims, run }));
for (const frame of frames) await writeFile(resolve(outDir, frame.label + '.jpg'), Buffer.from(frame.data, 'base64'));
await browser.close(); server.close();
