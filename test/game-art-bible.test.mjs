import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGameAssetSetTool } from '../src/core/game-asset-set.mjs';
import { ART_BIBLE_PATH, parseArtBible, resolveArtBible, serializeArtBible, chooseAnchor, sameStyle } from '../src/core/game-art-bible.mjs';

const hash = value => createHash('sha256').update(String(value)).digest('hex');
const ember = { styleId: 'ember-dusk', palette: ['#1b1420', '#c2562b', '#f2c46d'], camera: 'isometric 3/4', lighting: 'warm rim light from the left', outline: '2px dark ink' };
const frost = { styleId: 'frost-glass', palette: ['#0b1d2a', '#8fd3ff', '#ffffff'], camera: 'isometric 3/4', lighting: 'cold top light' };
const item = (assetId, kind, overrides = {}) => ({
  assetId, kind, role: kind + ' ' + assetId, binding: { gameObjectId: assetId },
  pathBase: 'public/assets/game/' + assetId, prompt: 'A distinct ' + kind + ' called ' + assetId, ...overrides
});

/** A project as the Worker sees it: the workspace file with CAS, and the R2 asset store. */
function project() {
  const files = new Map(), assets = new Map(), calls = [];
  const tool = () => createGameAssetSetTool({
    async generateAsset(input) {
      calls.push(['generate', input.assetId, input.prompt]);
      const result = { path: input.pathBase + '.png', sha256: hash(input.assetId + ':' + calls.length), version: 1, size: 800 };
      assets.set(input.assetId, { ...result, contentType: 'image/jpeg' });
      return result;
    },
    async editAsset(input) {
      calls.push(['edit', input.outputAssetId, input.prompt, input.assetId, input.expectedSha256]);
      const result = { path: input.outputPathBase + '.png', sha256: hash(input.outputAssetId + ':' + calls.length), version: 1, size: 800 };
      assets.set(input.outputAssetId, { ...result, contentType: 'image/jpeg' });
      return result;
    },
    async getAsset({ assetId }) { return assets.get(assetId) ?? null; },
    async readArtBible() {
      const file = files.get(ART_BIBLE_PATH);
      return file ? { bible: parseArtBible(file.content), sha256: file.sha256 } : null;
    },
    async writeArtBible({ bible, expectedSha256 }) {
      const current = files.get(ART_BIBLE_PATH);
      if ((current?.sha256 ?? null) !== expectedSha256) throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      const content = serializeArtBible(bible);
      const saved = { content, sha256: hash(content) };
      files.set(ART_BIBLE_PATH, saved);
      return saved;
    }
  });
  return { files, assets, calls, tool, bible: () => parseArtBible(files.get(ART_BIBLE_PATH).content) };
}
const direction = 'Hand-painted dark fantasy with readable silhouettes and ember highlights';

test('the first set fixes the style and its hero becomes the style anchor', async () => {
  const p = project();
  const result = await p.tool().execute({ artDirection: direction, styleBible: ember,
    assets: [item('ground', 'tileset'), item('hero', 'character'), item('slime', 'enemy')] });
  assert.equal(result.status, 'completed');
  assert.equal(result.artBible.action, 'created');
  assert.equal(result.artBible.styleId, 'ember-dusk');
  assert.deepEqual(result.artBible.anchor, { assetId: 'hero', role: 'character hero' });
  const saved = p.bible();
  assert.equal(saved.anchor.assetId, 'hero');
  assert.equal(saved.anchor.sha256, p.assets.get('hero').sha256);
  assert.equal(saved.styleBible.palette[0], '#1B1420', 'stored in canonical form');
  assert.match(saved.history[0].reason, /Första grafiken/);
  // Nothing to anchor to yet: every item of the first set is drawn from text.
  assert.deepEqual(p.calls.map(call => call[0]), ['generate', 'generate', 'generate']);
});

test('a later session inherits the style and draws new sprites against the anchor', async () => {
  const p = project();
  await p.tool().execute({ artDirection: direction, styleBible: ember, assets: [item('hero', 'character'), item('torch', 'prop')] });
  p.calls.length = 0;
  // New session, no style given: the bible is read from the project, not remembered by the model.
  const result = await p.tool().execute({ artDirection: direction, assets: [item('wolf', 'enemy'), item('cave', 'background'), item('potion', 'icon')] });
  assert.equal(result.status, 'completed');
  assert.equal(result.artBible.action, 'reused');
  assert.equal(result.artBible.anchoredItems, 2);
  const byId = Object.fromEntries(p.calls.map(call => [call[1], call]));
  assert.equal(byId.wolf[0], 'edit', 'sprites are drawn with the anchor as reference');
  assert.equal(byId.wolf[3], 'hero');
  assert.equal(byId.wolf[4], p.assets.get('hero').sha256, 'the exact current anchor version');
  assert.match(byId.wolf[2], /^STYLE REFERENCE: the attached image is this game's style anchor/);
  assert.match(byId.wolf[2], /Do not copy or repeat the anchor/);
  assert.match(byId.wolf[2], /STYLE BIBLE ember-dusk/);
  assert.equal(byId.cave[0], 'generate', 'backgrounds keep the text bible only');
  assert.match(byId.cave[2], /STYLE BIBLE ember-dusk/);
  assert.equal(result.assets.find(asset => asset.assetId === 'wolf').styleAnchored, true);
});

test('a different style is refused unless the owner asked for a new look, which clears the anchor and is recorded', async () => {
  const p = project();
  await p.tool().execute({ artDirection: direction, styleBible: ember, assets: [item('hero', 'character'), item('torch', 'prop')] });
  await assert.rejects(() => p.tool().execute({ artDirection: direction, styleBible: frost, assets: [item('wolf', 'enemy'), item('bat', 'enemy')] }), /ART_BIBLE_STYLE_LOCKED/);
  await assert.rejects(() => p.tool().execute({ artDirection: direction, styleBible: frost, restyle: true, assets: [item('wolf', 'enemy'), item('bat', 'enemy')] }), /ART_BIBLE_RESTYLE_REASON_REQUIRED/);
  p.calls.length = 0;
  const result = await p.tool().execute({ artDirection: direction, styleBible: frost, restyle: true, restyleReason: 'Ägaren vill ha ett isigt vintertema',
    assets: [item('hero2', 'character'), item('wolf', 'enemy')] });
  assert.equal(result.artBible.action, 'restyled');
  assert.equal(result.artBible.styleId, 'frost-glass');
  assert.deepEqual(p.calls.map(call => call[0]), ['generate', 'generate'], 'the old anchor is not used for the new style');
  const saved = p.bible();
  assert.equal(saved.anchor.assetId, 'hero2', 'the new style gets its own anchor');
  assert.deepEqual(saved.history.map(entry => entry.styleId), ['ember-dusk', 'frost-glass']);
  assert.equal(saved.history[1].reason, 'Ägaren vill ha ett isigt vintertema');
});

test('when the art bible is wired, the first set must decide a style', async () => {
  const p = project();
  await assert.rejects(() => p.tool().execute({ artDirection: direction, assets: [item('hero', 'character'), item('wolf', 'enemy')] }), /GAME_ASSET_STYLE_BIBLE_REQUIRED/);
  assert.equal(p.calls.length, 0, 'nothing is paid for before a style exists');
});

test('art bible rules are pure and strict', () => {
  assert.equal(sameStyle(ember, { ...ember, palette: ember.palette.map(color => color.toUpperCase()), camera: ' isometric  3/4 ' }), true);
  assert.equal(resolveArtBible({ requested: undefined }).action, 'none');
  assert.throws(() => resolveArtBible({ requested: { ...ember, palette: ['red'] } }), /ART_BIBLE_STYLE_INVALID/);
  assert.throws(() => parseArtBible('{"schema":"other"}'), /ART_BIBLE_INVALID/);
  const created = resolveArtBible({ requested: ember, now: new Date('2026-12-06T22:00:00Z') }).bible;
  assert.equal(parseArtBible(serializeArtBible(created)).styleBible.styleId, 'ember-dusk');
  assert.equal(chooseAnchor(created, [{ status: 'created', assetId: 'tiles', kind: 'tileset', sha256: 'a'.repeat(64) }]), null, 'a tile never becomes the anchor');
  assert.equal(chooseAnchor(created, [{ status: 'failed', assetId: 'hero', kind: 'character' }, { status: 'created', assetId: 'orc', kind: 'enemy', sha256: 'b'.repeat(64), role: 'orc' }]).assetId, 'orc');
});

test('NyaNinja may change the look on its own judgment, with a reason, but only once per run', async () => {
  const p = project();
  await p.tool().execute({ artDirection: direction, styleBible: ember, assets: [item('hero', 'character'), item('torch', 'prop')] });
  const run = p.tool();
  const first = await run.execute({ artDirection: direction, styleBible: frost, restyle: true, restyleReason: 'Kontrasten håller inte mot det mörka golvet i speltestet',
    assets: [item('hero2', 'character'), item('wolf', 'enemy')] });
  assert.equal(first.artBible.action, 'restyled', 'no owner request is needed');
  await assert.rejects(() => run.execute({ artDirection: direction, styleBible: ember, restyle: true, restyleReason: 'Tillbaka till den varma stilen igen',
    assets: [item('hero3', 'character'), item('bat', 'enemy')] }), /ART_BIBLE_RESTYLE_LIMIT/, 'no flip-flopping inside one run');
  assert.equal(p.bible().styleBible.styleId, 'frost-glass');
});
