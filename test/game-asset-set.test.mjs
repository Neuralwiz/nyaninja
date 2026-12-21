import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGameAssetSetTool, GAME_ASSET_SET_INPUT_SCHEMA, backgroundDirective } from '../src/core/game-asset-set.mjs';

const hash = value => createHash('sha256').update(String(value)).digest('hex');
const asset = (assetId, overrides = {}) => ({
  assetId, kind: 'character', role: 'hero base sprite',
  binding: { gameObjectId: 'hero' },
  pathBase: 'public/assets/characters/' + assetId,
  prompt: 'A distinct full-body game character on a transparent background',
  ...overrides
});

test('asset set applies one shared art direction and generates independent assets concurrently', async () => {
  const calls = [];
  let active = 0, maxActive = 0;
  const tool = createGameAssetSetTool({
    async generateAsset(input) {
      calls.push(input);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 12));
      active--;
      return { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 1200, model: 'image-model' };
    },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset() { return null; }
  });
  const result = await tool.execute({
    artDirection: 'Painterly dark fantasy, muted iron and ember palette, tactile brushwork, dramatic rim light',
    negativeConstraints: 'No neon, no text, no watermarks',
    assets: [asset('hero01'), asset('enemy01', { kind: 'enemy', role: 'undead enemy', binding: { gameObjectId: 'undead' }, pathBase: 'public/assets/enemies/undead' })]
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.created, 2);
  assert.equal(calls.length, 2);
  assert.equal(maxActive, 2, 'independent assets should overlap within the bounded concurrency limit');
  assert.match(calls[0].prompt, /SHARED GAME ART DIRECTION/);
  assert.match(calls[1].prompt, /Painterly dark fantasy/);
  assert.match(calls[1].prompt, /No neon/);
  assert.equal(calls[0].expectedSha256, null);
  assert.equal(calls[1].expectedSha256, null);
});

test('asset set derives identity-preserving variants from an earlier asset using exact current hash', async () => {
  const calls = [];
  const assets = new Map();
  const tool = createGameAssetSetTool({
    async generateAsset(input) {
      const result = { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 900, model: 'image-model' };
      assets.set(input.assetId, { ...result, contentType: 'image/png' });
      calls.push(['generate', input]);
      return result;
    },
    async editAsset(input) {
      calls.push(['edit', input]);
      return { path: input.outputPathBase + '.png', sha256: hash(input.outputAssetId), version: 1, size: 950 };
    },
    async getAsset({ assetId }) { return assets.get(assetId) ?? null; }
  });
  const result = await tool.execute({
    artDirection: 'Hand-painted stylized fantasy with carved leather and warm torchlight',
    assets: [
      asset('hero01'),
      asset('hero-walk', {
        role: 'same hero walking animation keyframe',
        pathBase: 'public/assets/characters/hero-walk',
        binding: { gameObjectId: 'hero', animationState: 'walk', sequenceId: 'walk', frameIndex: 0 },
        referenceAssetId: 'hero01',
        prompt: 'Keep exactly the same hero identity, armor, proportions and palette; change only to a readable walking pose'
      })
    ]
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls[0][0], 'generate');
  assert.equal(calls[1][0], 'edit');
  assert.equal(calls[1][1].expectedSha256, hash('hero01'));
  assert.equal(calls[1][1].outputAssetId, 'hero-walk');
  assert.equal(calls[1][1].outputKind, 'character');
  assert.equal(calls[1][1].binding.frameIndex, 0);
  assert.match(result.nextStep, /game_asset_sequence/);
  assert.match(result.nextStep, /NyaKit\.loadAnimation/);
  assert.match(result.nextStep, /do not load pose frames as unrelated entities/);
});

test('asset set reports partial success without discarding successful generated assets', async () => {
  let calls = 0;
  const tool = createGameAssetSetTool({
    async generateAsset(input) {
      calls++;
      if (input.assetId === 'enemy01') throw new Error('GAME_ASSET_BUDGET_EXHAUSTED');
      return { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 100 };
    },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset() { return null; }
  });
  const result = await tool.execute({
    artDirection: 'Clean graphic sci-fi with restrained colors and strong silhouettes',
    assets: [asset('hero01'), asset('enemy01', { kind: 'enemy', role: 'enemy', binding: { gameObjectId: 'enemy' }, pathBase: 'public/assets/enemies/enemy01' })]
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.created, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.assets[1].error, 'GAME_ASSET_BUDGET_EXHAUSTED');
  assert.equal(calls, 2);
});

test('asset set reuses exact stable identities without another paid image call', async () => {
  const calls = [], events = [];
  const existing = {
    assetId: 'hero01', path: 'public/assets/characters/hero01.png', sha256: hash('hero01'),
    version: 2, size: 900, scope: 'game', kind: 'character', role: 'hero base sprite',
    binding: { gameObjectId: 'hero' }, contentType: 'image/png'
  };
  const tool = createGameAssetSetTool({
    async generateAsset(input) {
      calls.push(input.assetId);
      return { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 800 };
    },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset({ assetId }) { return assetId === 'hero01' ? existing : null; },
    emit: event => events.push(event)
  });
  const result = await tool.execute({
    artDirection: 'Painterly dark fantasy with a restrained iron and ember palette',
    assets: [
      asset('hero01'),
      asset('enemy01', { kind: 'enemy', role: 'undead enemy', binding: { gameObjectId: 'undead' }, pathBase: 'public/assets/enemies/undead' })
    ]
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.created, 1);
  assert.equal(result.reused, 1);
  assert.equal(result.assets[0].status, 'reused');
  assert.deepEqual(calls, ['enemy01']);
  assert.equal(events[0].type, 'workspace.asset_set_started');
  assert.equal(events[1].type, 'workspace.asset_set_item_reused');
  assert.equal(events.at(-1).type, 'workspace.asset_set_completed');
});

test('asset set uses one inventory preflight and avoids repeated per-image existence reads', async () => {
  let preflightCalls = 0, assetReads = 0;
  const tool = createGameAssetSetTool({
    async preflightAssets(items) {
      preflightCalls++;
      assert.equal(items.length, 2);
      return { existingAssets: [] };
    },
    async generateAsset(input) {
      assert.equal(input.prevalidated, true);
      return { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 700 };
    },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset() { assetReads++; return null; }
  });
  const result = await tool.execute({
    artDirection: 'Painterly dark fantasy with a restrained iron and ember palette',
    assets: [asset('hero01'), asset('enemy01', { kind: 'enemy', binding: { gameObjectId: 'enemy' }, pathBase: 'public/assets/enemies/enemy01' })]
  });
  assert.equal(result.status, 'completed');
  assert.equal(preflightCalls, 1);
  assert.equal(assetReads, 0);
});

test('an explicit art restyle never silently reuses assets from the previous style identity', async () => {
  let writes = 0, generated = 0;
  const oldStyle = { styleId: 'ashen-v1', palette: ['#1b1d22', '#8a3b1f', '#d9a441'], camera: '3/4 top-down, subject facing right', lighting: 'warm ember key light from upper left' };
  const newStyle = { ...oldStyle, styleId: 'frost-v2', palette: ['#101b2c', '#547da8', '#d5e8f4'], lighting: 'cold moonlight from upper right' };
  const existing = {
    assetId: 'hero01', path: 'public/assets/characters/hero01.png', sha256: hash('hero01'),
    version: 1, size: 900, scope: 'game', kind: 'character', role: 'hero base sprite',
    binding: { gameObjectId: 'hero' }
  };
  const tool = createGameAssetSetTool({
    async readArtBible() { return { bible: { styleBible: oldStyle, anchor: null }, sha256: hash('old-art-bible') }; },
    async writeArtBible() { writes++; return { sha256: hash('new-art-bible') }; },
    async preflightAssets() { return { existingAssets: [existing] }; },
    async generateAsset() { generated++; return {}; },
    async editAsset() {},
    async getAsset() { return null; }
  });
  await assert.rejects(() => tool.execute({
    artDirection: 'Cold moonlit fantasy, blue steel and pale ice',
    styleBible: newStyle, restyle: true, restyleReason: 'Move from ember palette to moonlit ice',
    assets: [asset('hero01'), asset('hero02')]
  }), /GAME_ASSET_SET_RESTYLE_REQUIRES_NEW_ASSET_IDS/);
  assert.equal(writes, 0);
  assert.equal(generated, 0);
});

test('asset inventory conflict does not write the art bible or call the image provider', async () => {
  let writes = 0, generated = 0;
  const tool = createGameAssetSetTool({
    async readArtBible() { return null; },
    async writeArtBible() { writes++; return { sha256: hash('art-bible') }; },
    async preflightAssets() { throw new Error('PROJECT_ASSET_PATH_ALREADY_CLAIMED'); },
    async generateAsset() { generated++; return {}; },
    async editAsset() {},
    async getAsset() { return null; }
  });
  const styleBible = { styleId: 'ashen-v1', palette: ['#1b1d22', '#8a3b1f', '#d9a441'], camera: '3/4 top-down, subject facing right', lighting: 'warm ember key light from upper left' };
  await assert.rejects(() => tool.execute({
    artDirection: 'Painterly dark fantasy, muted iron and ember palette',
    styleBible, assets: [asset('hero01'), asset('hero02')]
  }), /PROJECT_ASSET_PATH_ALREADY_CLAIMED/);
  assert.equal(writes, 0);
  assert.equal(generated, 0);
});

test('asset set rejects an existing stable ID with conflicting metadata before spending', async () => {
  let generated = 0;
  const tool = createGameAssetSetTool({
    async generateAsset() { generated++; return {}; },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset({ assetId }) {
      return assetId === 'hero01' ? {
        assetId: 'hero01', path: 'public/assets/characters/hero01.png', sha256: hash('hero01'),
        scope: 'game', kind: 'enemy', role: 'different role', binding: { gameObjectId: 'other' }
      } : null;
    }
  });
  await assert.rejects(() => tool.execute({
    artDirection: 'Painterly dark fantasy with a restrained iron and ember palette',
    assets: [asset('hero01'), asset('enemy01', { kind: 'enemy', binding: { gameObjectId: 'enemy' }, pathBase: 'public/assets/enemies/enemy01' })]
  }), /GAME_ASSET_SET_ASSET_ID_CONFLICT/);
  assert.equal(generated, 0);
});

test('asset variants never run when their reference generation failed', async () => {
  const calls = [];
  const tool = createGameAssetSetTool({
    async generateAsset(input) {
      calls.push(['generate', input.assetId]);
      throw new Error('IMAGE_PROVIDER_UNAVAILABLE');
    },
    async editAsset(input) { calls.push(['edit', input.outputAssetId]); throw new Error('EDIT_MUST_NOT_RUN'); },
    async getAsset() { return null; }
  });
  const result = await tool.execute({
    artDirection: 'A consistent ash-and-ember dark fantasy visual language',
    assets: [
      asset('hero01'),
      asset('hero-walk', {
        role: 'hero walking frame', pathBase: 'public/assets/characters/hero-walk',
        referenceAssetId: 'hero01',
        binding: { gameObjectId: 'hero', animationState: 'walk', sequenceId: 'walk', frameIndex: 0 }
      })
    ]
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.assets[0].status, 'failed');
  assert.equal(result.assets[1].status, 'not_run');
  assert.equal(result.assets[1].error, 'GAME_ASSET_SET_REFERENCE_FAILED');
  assert.deepEqual(calls, [['generate', 'hero01']]);
});

test('asset set rejects duplicate identities, invalid paths and forward references before side effects', async () => {
  let calls = 0;
  const tool = createGameAssetSetTool({
    async generateAsset() { calls++; return {}; },
    async editAsset() { calls++; return {}; },
    async getAsset() { return null; }
  });
  const base = { artDirection: 'A cohesive painterly fantasy art direction', assets: [asset('hero01'), asset('hero02')] };
  await assert.rejects(() => tool.execute({ ...base, assets: [asset('hero01'), asset('hero01')] }), /GAME_ASSET_SET_ITEM_INVALID/);
  await assert.rejects(() => tool.execute({ ...base, assets: [asset('hero01'), asset('hero02', { pathBase: 'public/assets/../escape' })] }), /GAME_ASSET_SET_ITEM_INVALID/);
  await assert.rejects(() => tool.execute({ ...base, assets: [asset('hero01', { referenceAssetId: 'hero02' }), asset('hero02')] }), /GAME_ASSET_SET_REFERENCE_ORDER_INVALID/);
  assert.equal(calls, 0);
});

test('invalid asset sets do not write or restyle the project art bible', async () => {
  let writes = 0, generated = 0;
  const tool = createGameAssetSetTool({
    async readArtBible() { return null; },
    async writeArtBible() { writes++; return { sha256: hash('art-bible') }; },
    async generateAsset() { generated++; return {}; },
    async editAsset() {},
    async getAsset() { return null; }
  });
  const styleBible = { styleId: 'ashen-v1', palette: ['#1b1d22', '#8a3b1f', '#d9a441'], camera: '3/4 top-down, subject facing right', lighting: 'warm ember key light from upper left' };
  await assert.rejects(() => tool.execute({
    artDirection: 'Painterly dark fantasy, muted iron and ember palette',
    styleBible,
    assets: [asset('hero01'), asset('hero02', { pathBase: 'public/assets/../escape' })]
  }), /GAME_ASSET_SET_ITEM_INVALID/);
  assert.equal(writes, 0);
  assert.equal(generated, 0);
});

test('asset set input schema bounds the batch and forbids untrusted extra fields', () => {
  assert.equal(GAME_ASSET_SET_INPUT_SCHEMA.properties.assets.maxItems, 6);
  assert.equal(GAME_ASSET_SET_INPUT_SCHEMA.properties.assets.minItems, 2);
  assert.equal(GAME_ASSET_SET_INPUT_SCHEMA.additionalProperties, false);
});

test('asset set locks a style bible, keys sprites on magenta, makes tiles seamless and runs three at a time', async () => {
  const calls = [], events = [];
  let active = 0, maxActive = 0;
  const tool = createGameAssetSetTool({
    async generateAsset(input) {
      calls.push(input); active++; maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 10)); active--;
      return { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 900, model: 'image-model' };
    },
    async editAsset() { throw new Error('UNEXPECTED_EDIT'); },
    async getAsset() { return null; },
    emit: event => events.push(event)
  });
  const styleBible = { styleId: 'ashen-v1', palette: ['#1b1d22', '#8a3b1f', '#d9a441'], camera: '3/4 top-down, subject facing right', lighting: 'warm ember key light from upper left' };
  const result = await tool.execute({
    artDirection: 'Painterly dark fantasy, muted iron and ember palette, dramatic rim light',
    styleBible,
    assets: [asset('hero01'), asset('ghoul01', { kind: 'enemy', binding: { gameObjectId: 'ghoul' }, pathBase: 'public/assets/enemies/ghoul' }),
      asset('ashfloor', { kind: 'tileset', role: 'floor tile', binding: { gameObjectId: 'floor' }, pathBase: 'public/assets/tiles/ashfloor', prompt: 'Cracked ash stone floor texture' }),
      asset('sword01', { kind: 'prop', role: 'loot sword', binding: { gameObjectId: 'sword' }, pathBase: 'public/assets/items/sword' })]
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.created, 4);
  assert.equal(maxActive, 3);
  assert.deepEqual(result.styleBible, styleBible);
  for (const call of calls) assert.match(call.prompt, /STYLE BIBLE ashen-v1[\s\S]*#8a3b1f[\s\S]*3\/4 top-down/);
  assert.match(calls.find(call => call.assetId === 'hero01').prompt, /pure magenta \(#FF00FF\)/);
  const tile = calls.find(call => call.assetId === 'ashfloor').prompt;
  assert.match(tile, /SEAMLESS TILE/);
  assert.doesNotMatch(tile, /magenta/);
  assert.match(backgroundDirective('background'), /FULL SCENE BACKGROUND/);
  assert.match(backgroundDirective('environment'), /FULL SCENE BACKGROUND/);
  assert.doesNotMatch(backgroundDirective('background'), /ISOLATED GAME SPRITE|#FF00FF/);
  const done = events.filter(event => event.type === 'workspace.asset_set_item_completed');
  assert.equal(done.length, 4);
  assert.ok(done.every(event => Number.isFinite(event.elapsedMs) && event.path));
});

test('asset set rejects a malformed style bible before spending budget', async () => {
  let generated = 0;
  const tool = createGameAssetSetTool({ async generateAsset() { generated++; }, async editAsset() {}, async getAsset() { return null; } });
  await assert.rejects(tool.execute({
    artDirection: 'Painterly dark fantasy, muted iron and ember palette',
    styleBible: { styleId: 'x1', palette: ['red', 'blue', 'green'], camera: 'side view', lighting: 'flat light' },
    assets: [asset('hero01'), asset('hero02')]
  }));
  assert.equal(generated, 0);
});

test('asset prompts are fitted under the image provider limit instead of failing the set', async () => {
  const { composeAssetPrompt, MAX_IMAGE_PROMPT_CHARS } = await import('../src/core/game-asset-set.mjs');
  const text = composeAssetPrompt({ artDirection: 'Dark painterly fantasy. '.repeat(45), styleText: 'STYLE BIBLE ashen-v1\nPalette: #111111, #222222, #333333', assetPrompt: 'A hooded ash knight with a cracked greatsword, full body. '.repeat(30), directive: 'ISOLATED GAME SPRITE on pure magenta (#FF00FF).', avoid: 'No text. '.repeat(55) });
  assert.ok(text.length <= MAX_IMAGE_PROMPT_CHARS, String(text.length));
  assert.match(text, /STYLE BIBLE ashen-v1/);
  assert.match(text, /pure magenta/);
  assert.match(text, /hooded ash knight/);
  const calls = [];
  const tool = createGameAssetSetTool({ async generateAsset(input) { calls.push(input); return { path: input.pathBase + '.png', sha256: hash(input.assetId), version: 1, size: 9, model: 'm' }; }, async editAsset() {}, async getAsset() { return null; } });
  const result = await tool.execute({ artDirection: 'Dark painterly fantasy, ember light. '.repeat(27), negativeConstraints: 'No neon, no text. '.repeat(27),
    assets: [asset('hero01', { prompt: 'A hooded ash knight. '.repeat(85) }), asset('hero02', { pathBase: 'public/assets/characters/hero02b' })] });
  assert.equal(result.status, 'completed');
  assert.ok(calls.every(call => call.prompt.length <= MAX_IMAGE_PROMPT_CHARS));
});
