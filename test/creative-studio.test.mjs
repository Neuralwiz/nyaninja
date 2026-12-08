import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const source = await readFile(new URL('../demo/studio/creative-studio.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../demo/studio/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../demo/studio/studio.css', import.meta.url), 'utf8');

test('Creative Studio client script parses and is loaded by the Studio', () => {
  assert.doesNotThrow(() => new Script(source, { filename: 'creative-studio.js' }));
  assert.match(html, /creative-studio\.js/);
  assert.match(html, /studio\.js/);
});

test('Creative Studio has an editable layered vector stage and deterministic animation controls', () => {
  for (const token of ['creative-stage','creative-layers','creative-inspector','creative-scrub','creative-duration','creative-loop','float','spin','pulse','fade']) assert.ok(source.includes(token), token);
  assert.match(source, /state\.layers\.length>=40/);
  assert.match(source, /Math\.min\(10000/);
});

test('SVG export escapes user text and exposes animated and static export paths', () => {
  assert.match(source, /function esc\(value\)/);
  assert.match(source, /exportSvg\(animated=true\)/);
  assert.match(source, /animateTransform/);
  assert.match(source, /creative-prompt/);
  assert.match(source, /Skapa detta visuella innehåll/);
  assert.match(source, /data-layer/);
  assert.match(source, /image\/svg\+xml/);
  assert.match(source, /image\/png/);
  assert.match(source, /Fortsätt med den här visuella kompositionen i projektet/);
  assert.ok(source.includes('exportSvg(true)'));
  assert.match(source, /Här är den faktiska redigerbara SVG-källan/);
});

test('Creative Studio is responsive and respects reduced-motion preference', () => {
  assert.match(css, /@media\(max-width:700px\)/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(source, /prefers-reduced-motion/);
});
