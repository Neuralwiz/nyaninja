import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const source = await readFile(new URL('../demo/studio/creative-studio.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../demo/studio/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../demo/studio/studio.css', import.meta.url), 'utf8');
const studio = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');

test('Creative Studio client script parses and is loaded by the Studio', () => {
  assert.doesNotThrow(() => new Script(source, { filename: 'creative-studio.js' }));
  assert.ok(source.includes("creative-studio/composition"));
  assert.match(html, /studio\.js/);
});

test('Creative Studio has an editable layered vector stage and deterministic animation controls', () => {
  for (const token of ['creative-stage','creative-layers','creative-inspector','creative-scrub','creative-duration','creative-loop','float','spin','pulse','fade']) assert.ok(source.includes(token), token);
  assert.match(source, /state\.layers\.length>=40/);
  assert.match(source, /Math\.min\(10000/);
});

test('SVG export escapes user text and exposes animated and static export paths', () => {
  assert.match(source, /const esc=value=>/);
  assert.match(source, /exportSvg\(animated=true\)/);
  assert.match(source, /animateTransform/);
  assert.match(source, /creative-prompt/);
  assert.match(source, /Skapa detta visuella innehåll/);
  assert.match(source, /data-layer/);
  assert.match(source, /image\/svg\+xml/);
  assert.match(source, /image\/png/);
  assert.match(source, /game_asset_budget[\s\S]*game_asset_generate_set[\s\S]*game_asset_sequence/);
  assert.ok(source.includes('exportSvg(true)'));
  assert.match(source, /Här är den redigerbara SVG-källan/);
});

test('Creative Studio is responsive and respects reduced-motion preference', () => {
  assert.match(css, /@media\(max-width:700px\)/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(source, /prefers-reduced-motion/);
});

test("Generated chat assets can be imported into Creative Studio as project-scoped image layers", () => {
  assert.match(studio, /nyaninja:asset-pack-ready/);
  assert.match(source, /nyaninja:asset-pack-ready/);
  assert.match(source, /creative-library/);
  assert.match(source, /function addImageLayer/);
  assert.match(source, /safeAssetUrl/);
  assert.match(source, /layer.type==="image"/);
  assert.match(source, /preserveAspectRatio/);
});

test("Creative Studio pauses its animation loop while hidden and restores the project asset library", () => {
  assert.match(source, /function startFrame/);
  assert.match(source, /function stopFrame/);
  assert.match(source, /document\.hidden/);
  assert.match(source, /visibilitychange/);
  assert.match(source, /saved\.libraryAssets/);
  assert.match(source, /save\(\);renderLibrary\(\)/);
});


test('Creative Studio loads and saves its composition through the authenticated project workspace', () => {
  assert.ok(source.includes("creative-studio/composition"));
  assert.match(source, /credentials:"same-origin"/);
  assert.match(source, /expectedSha256:persistenceSha/);
  assert.match(source, /CREATIVE_STUDIO_VERSION_CONFLICT|response.status===409/);
  assert.match(source, /Sparat i projektet/);
  assert.match(source, /Offline · lokal återställning, ej synkad/);
});

test('Creative Studio offline recovery validates canonical asset paths, unique IDs and matching image references', () => {
  assert.match(source, /segments\.length>=2/);
  assert.match(source, /value\.includes\("%"\)/);
  assert.match(source, /libraryIds\.has\(item\.assetId\)/);
  assert.match(source, /layerIds\.has\(layer\.id\)/);
  assert.match(source, /libraryById\.get\(layer\.assetId\)!==layer\.url/);
  assert.match(source, /Number\.isFinite\(layer\.x\)/);
});


test('Creative Studio restores a valid offline draft when the project has no server composition', () => {
  assert.match(source, /else if\(cached&&applyComposition\(cached\)\)/);
  assert.match(source, /restoreNeedsSync=true/);
  assert.match(source, /if\(restoreNeedsSync\)\{restoreNeedsSync=false;persist\(\);\}/);
});

test('Creative Studio never silently replaces an unreadable server composition with local defaults', () => {
  assert.match(source, /if\(!applyComposition\(result\.composition\)\)throw new Error\("CREATIVE_STUDIO_REMOTE_DOCUMENT_INVALID"\)/);
  assert.match(source, /catch\{\s*compositionLoaded=applyComposition\(cached\);\s*persistenceAvailable=false;/);
});


test('Creative Studio preserves an intentionally empty saved composition instead of inserting starter layers', () => {
  assert.match(source, /compositionLoaded=false/);
  assert.match(source, /compositionLoaded=true/);
  assert.match(source, /if\(!compositionLoaded&&!state\.layers\.length\)/);
  assert.match(source, /compositionLoaded=applyComposition\(cached\)/);
});
