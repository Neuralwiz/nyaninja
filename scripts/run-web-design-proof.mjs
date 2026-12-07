// Web design proof: every NyaUI direction is scaffolded as a real React 19 + Vite + TypeScript + Tailwind 4
// app, installed, type-checked and built, then inspected by the exact Browser Run program project_build uses
// (over Chrome DevTools) — the design audit must pass at phone and desktop. A deliberately bad page (low
// contrast, tiny targets, 11 px text, five fonts, lorem ipsum, overflow, two h1, dead links) must be refuted.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { scaffoldWebApp, DESIGN_DIRECTIONS, FONT_PAIRS } from '../src/core/web-design-system.mjs';
import { buildArtifactBrowserRunCode, summarizeBuildArtifactBrowserRun } from '../src/runner/worker-api.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'artifacts/web-design');
await mkdir(OUT, { recursive: true });
const work = join(tmpdir(), 'nyaui-proof');
await rm(work, { recursive: true, force: true });
const write = async (dir, files) => { for (const f of files) { const p = join(dir, f.path); await mkdir(dirname(p), { recursive: true }); await writeFile(p, f.content); } };
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'pipe', encoding: 'utf8', timeout: 300_000 });

// One install covering every direction's fonts, then each direction is written over it and built.
const first = scaffoldWebApp({ name: 'Nordljus', tagline: 'Design som håller hela vägen', description: 'En produkt byggd på NyaUI.', direction: { preset: 'clean-saas' } });
await write(work, first.files);
const pkg = JSON.parse(first.files.find(f => f.path === 'package.json').content);
for (const pair of Object.values(FONT_PAIRS)) for (const p of pair.packages) pkg.dependencies[p] = '^5.3.1';
await writeFile(join(work, 'package.json'), JSON.stringify(pkg, null, 2));
run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], work);

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };
let servedDir = join(work, 'dist');
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/dist\//, '/');
  try { const body = await readFile(join(servedDir, p === '/' ? 'index.html' : p.slice(1))); res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/dist/index.html';
const browser = await chromium.launch(process.env.STUDIO_SMOKE_CHROME ? { executablePath: process.env.STUDIO_SMOKE_CHROME, args: ['--no-sandbox'] } : {});
const inspect = async (label) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const session = await page.context().newCDPSession(page);
  const shim = { cdp: async ({ method, params }) => ({ result: await session.send(method, params ?? {}) }) };
  const result = await new Function('browser', 'return (' + buildArtifactBrowserRunCode(url) + ')()')(shim);
  await page.setViewportSize({ width: 1440, height: 900 }); await page.screenshot({ path: join(OUT, label + '.png') });
  await page.close();
  return summarizeBuildArtifactBrowserRun({ status: 'completed', result }, 'a'.repeat(64));
};
const failures = [];
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : '')); if (!ok) failures.push(name); };
try {
  for (const preset of Object.keys(DESIGN_DIRECTIONS)) {
    const app = scaffoldWebApp({ name: 'Nordljus', tagline: 'Design som håller hela vägen', description: 'En produkt byggd på NyaUI.', direction: { preset } });
    await write(work, app.files.filter(f => f.path !== 'package.json'));
    await rm(join(work, 'dist'), { recursive: true, force: true });
    run('npx', ['tsc', '--noEmit'], work);
    run('npx', ['vite', 'build', '--logLevel', 'error'], work);
    servedDir = join(work, 'dist');
    const evidence = await inspect(preset);
    const design = evidence.designAudit;
    check(preset + ': builds, type-checks and passes the design audit at phone and desktop', design?.status === 'passed' && design.metrics.length === 2,
      design?.summary + (design?.issues?.length ? ' ' + JSON.stringify(design.issues) : ''));
    check(preset + ': contrast was really measured', design?.metrics?.every(m => m.contrastChecked >= 8), JSON.stringify(design?.metrics?.map(m => m.contrastChecked)));
    check(preset + ': no page errors and no overflow', evidence.pageErrors.length === 0 && evidence.responsiveStatus === 'no_overflow_observed', evidence.responsiveStatus);
  }
  // A deliberately poor page must be refuted by the same program.
  const bad = join(work, 'bad'); await mkdir(bad, { recursive: true });
  await writeFile(join(bad, 'index.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bad</title></head>
<body style="margin:0;background:#fff;font-family:Georgia">
<h1 style="font-family:Impact">Welcome</h1><h1 style="font-family:Comic Sans MS">Second title</h1>
<p style="color:#bbb;font-size:11px;font-family:Courier">Lorem ipsum dolor sit amet, light grey text that nobody can read on white, at eleven pixels, in a third and fourth font.</p>
<p style="font-family:Verdana;font-size:13px;width:1500px">This paragraph is far too wide and pushes the page sideways on every phone and laptop that tries to show it. ${'More words to make it long. '.repeat(12)}</p>
<button style="height:28px;font-size:12px;font-family:Tahoma">Buy</button> <a href="#" style="display:inline-block;padding:2px;font-size:12px">More</a>
</body></html>`);
  servedDir = bad;
  const evidence = await inspect('bad-page');
  const codes = (evidence.designAudit?.issues ?? []).map(i => i.code);
  for (const code of ['DESIGN_CONTRAST_LOW', 'DESIGN_TOUCH_TARGET_SMALL', 'DESIGN_TEXT_TOO_SMALL', 'DESIGN_TOO_MANY_FONTS', 'DESIGN_H1_COUNT', 'DESIGN_HORIZONTAL_OVERFLOW', 'DESIGN_PLACEHOLDER_CONTENT', 'DESIGN_DEAD_LINKS'])
    check('bad page refuted: ' + code, codes.includes(code), codes.join(', '));
  check('bad page carries fixes for the model', (evidence.designAudit?.fixes ?? []).length >= 5);
} finally { await browser.close(); server.close(); }
console.log(failures.length ? 'FAILED: ' + failures.join(', ') : 'ALL PASS');
process.exit(failures.length ? 1 : 0);
