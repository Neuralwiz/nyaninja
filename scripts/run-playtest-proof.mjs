// Local end-to-end proof of the autonomous playtester: serves fixtures/proof-game
// (with NyaKit installed), drives it in real Chrome through the same CDP programs
// Browser Run executes in production, and writes the claim ledger plus frames.
// Usage: node scripts/run-playtest-proof.mjs [--check] [--broken] [--out dir] [--url http://...]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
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
const gameDir = args.includes('--game') ? resolve(args[args.indexOf('--game') + 1]) : resolve(ROOT, 'fixtures/proof-game');
const check = args.includes('--check');
if (check && (externalUrl || promptFile || overwrite || gameDir !== resolve(ROOT, 'fixtures/proof-game'))) throw new Error('CHECK_REQUIRES_STANDARD_LOCAL_FIXTURE');
// Freeze the served bytes before starting Chrome. The server port is ephemeral
// and is not the identity of the game or the selected fault injection.
const files = new Map([
  ['/index.html', await readFile(resolve(gameDir, 'index.html'))],
  ['/game.js', await readFile(resolve(gameDir, 'game.js'))],
  ['/nyaninja-kit.js', Buffer.from(gameRuntimeKitSource())]
]);
for (const name of ['dungeon-graph.json', 'nav-grid.json']) {
  try { files.set('/' + name, await readFile(resolve(gameDir, name))); } catch {}
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = {
  files: [...files].map(([path, bytes]) => ({ path, sha256: sha(bytes) })),
  scenario: broken ? 'broken' : overwrite ? 'overwrite' : 'normal'
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (path === '/favicon.ico') return res.writeHead(204).end();
    const body = files.get(path === '/' ? '/index.html' : path);
    if (!body) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'text/html' }); res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = externalUrl ?? 'http://127.0.0.1:' + server.address().port + '/index.html' + (broken ? '?broken=1' : overwrite ? '?overwrite=1' : '');
const executablePath = process.env.STUDIO_SMOKE_CHROME || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const browser = await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const session = await page.context().newCDPSession(page);
const shim = { cdp: async ({ method, params }) => ({ result: await session.send(method, params ?? {}) }) };
const executeBrowser = async code => {
  try { return { status: 'completed', result: await new Function('browser', 'return (' + code + ')')(shim)() }; }
  catch (error) { return { status: 'error', error: String(error?.message ?? error).slice(0, 200) }; }
};
const prompt = promptFile ? await readFile(promptFile, 'utf8') : 'Skapa ett 2D action RPG-spel i mörk fantasy med WASD-rörelse, musattacker, minst tre olika fiendetyper som jagar spelaren, hälsa, erfarenhet och nivåer, loot, inventarie, minst tre utrustningsföremål, minst tre sammanhängande områden, en boss med flera attackmönster, pausmeny, död och omstart, ljud och riktiga spelassets med animationer.';
const claims = extractGameClaims(prompt);
const digest = externalUrl ? sha(url) : sha(JSON.stringify(manifest));
const t0 = Date.now();
const { ledger, frames, run } = await runArtifactPlaytest({ executeBrowser, artifactUrl: url, artifactDigest: digest, claims, ownerGoal: prompt, emit: event => { if (event.type.endsWith('scenario_started')) process.stdout.write(event.scenario + ' '); } });
console.log('\n' + ledgerAnswerSection(ledger));
console.log('\n' + ledgerRepairBrief(ledger));
console.log('\nplaytest ' + (Date.now() - t0) + ' ms, frames ' + frames.length);
await mkdir(outDir, { recursive: true });
const identity = externalUrl ? { binding: 'url_only', verified: false } : { binding: 'local_fixture', manifest };
await writeFile(resolve(outDir, 'identity.json'), JSON.stringify({ ...identity, digest, browser: browser.version(), promptDigest: sha(prompt) }, null, 2));
await writeFile(resolve(outDir, 'ledger.json'), JSON.stringify(ledger, null, 2));
if (args.includes('--record')) await writeFile(resolve(outDir, 'run.json'), JSON.stringify({ claims, run }));
for (const frame of frames) await writeFile(resolve(outDir, frame.label + '.jpg'), Buffer.from(frame.data, 'base64'));
await browser.close(); server.close();

if (check) {
  assert.equal(ledger.artifactDigest, digest);
  assert.deepEqual(ledger.pageErrors, []);
  assert.equal(ledger.summary.total, 24);
  assert.match(ledger.scenarioDigest ?? '', /^[a-f0-9]{64}$/);
  assert.equal(ledger.projectPlanStatus, 'accepted');
  assert.equal(ledger.claims.find(row => row.id === 'project:wasd')?.status, 'proven');
  assert.equal(ledger.claims.find(row => row.id === 'project:mus')?.status, broken ? 'failed' : 'proven');
  assert.equal(ledger.contractPresent, true);
  assert.ok(frames.length > 0);
  assert.equal(ledger.claims.find(row => row.id === 'game_starts')?.status, 'proven');
  const attack = ledger.claims.find(row => row.id === 'melee_attack');
  assert.equal(attack?.status, broken ? 'failed' : 'proven');
  assert.equal(ledger.verdict, broken ? 'partial' : 'proven');
}
