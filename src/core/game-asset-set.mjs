const ASSET_KINDS = new Set(['character','enemy','environment','tileset','prop','vfx','ui','portrait','icon','background']);
const ASPECT_RATIOS = new Set(['auto','1:1','16:9','9:16','4:3','3:4','3:2','2:3','2:1','1:2','19.5:9','9:19.5','20:9','9:20','21:9','5:2']);
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_CONCURRENT_ASSET_GENERATIONS = 3;
const MAX_SET_ITEMS = 6;
const HEX = /^#[0-9a-fA-F]{6}$/;
// Generated rasters arrive as JPEG without alpha. Sprites are therefore generated on a flat key
// colour that NyaKit removes at load time (edge flood fill + soft matte); tiles must wrap.
const SPRITE_KINDS = new Set(['character', 'enemy', 'prop', 'vfx', 'icon']);
export function backgroundDirective(kind) {
  if (SPRITE_KINDS.has(kind)) return 'ISOLATED GAME SPRITE: exactly one subject, whole body/object fully inside the frame with about 10% empty margin, centred, on a perfectly flat, uniform, pure magenta (#FF00FF) background. No floor, no ground plane, no cast shadow on the background, no gradient, no vignette, no frame, no text, no magenta anywhere on the subject.';
  if (kind === 'tileset') return 'SEAMLESS TILE: a top-down texture that fills the entire square frame edge to edge and wraps seamlessly on all four sides. No objects cut by the edges, no vignette, no lighting falloff, no perspective, no border.';
  return '';
}
function styleBibleText(bible) {
  if (!bible) return '';
  return ['STYLE BIBLE ' + bible.styleId + ' (every asset in this game must follow it exactly):',
    'Palette: ' + bible.palette.join(', '),
    'Camera: ' + bible.camera, 'Lighting: ' + bible.lighting,
    bible.outline ? 'Outline/rendering: ' + bible.outline : '',
    bible.scale ? 'Scale and proportions: ' + bible.scale : '',
    bible.mood ? 'Mood: ' + bible.mood : ''].filter(Boolean).join('\n');
}
function validStyleBible(bible) {
  if (bible === undefined) return true;
  return bible && typeof bible === 'object' && ID.test(bible.styleId ?? '') && Array.isArray(bible.palette) &&
    bible.palette.length >= 3 && bible.palette.length <= 8 && bible.palette.every(color => HEX.test(color)) &&
    typeof bible.camera === 'string' && bible.camera.trim().length >= 4 && bible.camera.length <= 200 &&
    typeof bible.lighting === 'string' && bible.lighting.trim().length >= 4 && bible.lighting.length <= 200 &&
    ['outline', 'scale', 'mood'].every(key => bible[key] === undefined || (typeof bible[key] === 'string' && bible[key].length <= 200));
}
const safeCode = error => {
  const value = String(error?.message ?? 'ASSET_ITEM_FAILED');
  return /^[A-Z0-9_:-]{1,100}$/.test(value) ? value : 'ASSET_ITEM_FAILED';
};
const safePathBase = value => typeof value === 'string' &&
  value.length >= 16 && value.length <= 210 &&
  /^public\/assets\/[A-Za-z0-9._/-]+$/.test(value) &&
  !value.includes('\\') && !value.endsWith('/') &&
  !/\.(?:png|jpe?g|webp|avif)$/i.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..' && !part.startsWith('.'));

export const GAME_ASSET_SET_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    artDirection: { type: 'string', minLength: 12, maxLength: 1000 },
    negativeConstraints: { type: 'string', maxLength: 500 },
    styleBible: {
      type: 'object',
      description: 'One style bible per game, decided before the first image and reused unchanged for every later set.',
      properties: {
        styleId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' },
        palette: { type: 'array', minItems: 3, maxItems: 8, items: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } },
        camera: { type: 'string', minLength: 4, maxLength: 200 },
        lighting: { type: 'string', minLength: 4, maxLength: 200 },
        outline: { type: 'string', maxLength: 200 },
        scale: { type: 'string', maxLength: 200 },
        mood: { type: 'string', maxLength: 200 }
      },
      required: ['styleId', 'palette', 'camera', 'lighting'],
      additionalProperties: false
    },
    assets: {
      type: 'array', minItems: 2, maxItems: MAX_SET_ITEMS,
      items: {
        type: 'object',
        properties: {
          assetId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' },
          kind: { type: 'string', enum: [...ASSET_KINDS] },
          role: { type: 'string', minLength: 1, maxLength: 180 },
          binding: {
            type: 'object',
            properties: {
              gameObjectId: { type: 'string', minLength: 2, maxLength: 64 },
              animationState: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,31}$' },
              sequenceId: { type: 'string', minLength: 2, maxLength: 64 },
              frameIndex: { type: 'integer', minimum: 0, maximum: 63 }
            },
            required: ['gameObjectId'],
            additionalProperties: false
          },
          pathBase: { type: 'string', minLength: 16, maxLength: 210 },
          prompt: { type: 'string', minLength: 1, maxLength: 1800 },
          referenceAssetId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' },
          aspectRatio: { type: 'string', enum: [...ASPECT_RATIOS] },
          resolution: { type: 'string', enum: ['1k','2k'] },
          quality: { type: 'string', enum: ['low','medium','auto'] }
        },
        required: ['assetId','kind','role','binding','pathBase','prompt'],
        additionalProperties: false
      }
    }
  },
  required: ['artDirection','assets'],
  additionalProperties: false
});

/** Compose a bounded asset-set tool from the existing single-asset generators. */
export function createGameAssetSetTool({ generateAsset, editAsset, getAsset, emit = null } = {}) {
  if (typeof generateAsset !== 'function' || typeof editAsset !== 'function' || typeof getAsset !== 'function') {
    throw new Error('GAME_ASSET_SET_ADAPTERS_REQUIRED');
  }
  const send = event => { try { emit?.(event); } catch {} };
  return {
    name: 'game_asset_generate_set',
    version: '1.0.0',
    description: 'Create a cohesive set of 2–6 original raster game assets in one bounded operation, locked to one style bible. Sprites (character/enemy/prop/vfx/icon) are generated on flat magenta for NyaKit background removal; tilesets are generated seamless. Independent items run three at a time with per-asset progress; identity-preserving references wait for their source asset. One shared art direction is applied to every item; each has its own role, prompt, project binding and path. Optionally reference an earlier asset to preserve character/creature identity or visual construction while creating a new immutable variant. Reuses the existing private R2 inventory, per-project spend budget, CAS and binary hydration. Produces still images, not animation or automatic gameplay wiring.',
    risk: 'write',
    capabilities: ['workspace.write'],
    effects: ['workspace.write'],
    approvalPolicy: 'policy',
    idempotency: 'required',
    timeoutMs: 300000,
    inputSchema: GAME_ASSET_SET_INPUT_SCHEMA,
    execute: async ({ artDirection, negativeConstraints = '', styleBible, assets }, context = {}) => {
      if (typeof artDirection !== 'string' || artDirection.trim().length < 12 ||
          typeof negativeConstraints !== 'string' || negativeConstraints.length > 500 || !validStyleBible(styleBible) ||
          !Array.isArray(assets) || assets.length < 2 || assets.length > MAX_SET_ITEMS) {
        throw new Error('GAME_ASSET_SET_INPUT_INVALID');
      }
      const ids = new Set();
      const paths = new Set();
      const indexById = new Map();
      const prepared = assets.map((asset, index) => {
        if (!asset || !ID.test(asset.assetId ?? '') || ids.has(asset.assetId) ||
            !ASSET_KINDS.has(asset.kind) || typeof asset.role !== 'string' ||
            !asset.role.trim() || asset.role.length > 180 ||
            !asset.binding || typeof asset.binding.gameObjectId !== 'string' ||
            asset.binding.gameObjectId.length < 2 || asset.binding.gameObjectId.length > 64 ||
            !safePathBase(asset.pathBase) || paths.has(asset.pathBase) ||
            typeof asset.prompt !== 'string' || !asset.prompt.trim() || asset.prompt.length > 1800 ||
            (asset.referenceAssetId !== undefined && !ID.test(asset.referenceAssetId)) ||
            (asset.aspectRatio !== undefined && !ASPECT_RATIOS.has(asset.aspectRatio)) ||
            (asset.resolution !== undefined && !['1k','2k'].includes(asset.resolution)) ||
            (asset.quality !== undefined && !['low','medium','auto'].includes(asset.quality))) {
          throw new Error('GAME_ASSET_SET_ITEM_INVALID');
        }
        ids.add(asset.assetId);
        paths.add(asset.pathBase);
        indexById.set(asset.assetId, index);
        const prompt = [
          'SHARED GAME ART DIRECTION (apply consistently across this asset set):',
          artDirection.trim(),
          styleBibleText(styleBible),
          'THIS ASSET:',
          asset.prompt.trim(),
          backgroundDirective(asset.kind),
          negativeConstraints.trim() ? 'AVOID: ' + negativeConstraints.trim() : ''
        ].filter(Boolean).join('\n\n');
        if (prompt.length > 4000) throw new Error('GAME_ASSET_SET_PROMPT_TOO_LONG');
        return { ...asset, prompt };
      });
      for (let index = 0; index < prepared.length; index++) {
        const referenceId = prepared[index].referenceAssetId;
        if (referenceId && indexById.has(referenceId) && indexById.get(referenceId) >= index) {
          throw new Error('GAME_ASSET_SET_REFERENCE_ORDER_INVALID');
        }
        if (referenceId === prepared[index].assetId) throw new Error('GAME_ASSET_SET_SELF_REFERENCE');
      }

      send({ type: 'workspace.asset_set_started', count: prepared.length });
      const resultsById = new Map();
      const remaining = [...prepared];
      const executeItem = async (item, index) => {
        const itemStarted = Date.now();
        send({ type: 'workspace.asset_set_item_started', assetId: item.assetId, kind: item.kind, role: item.role.slice(0, 80), index: index + 1, count: prepared.length });
        try {
          let result;
          if (item.referenceAssetId) {
            const source = await getAsset({ assetId: item.referenceAssetId });
            if (!source || !HASH.test(source.sha256 ?? '') ||
                !['image/png','image/jpeg','image/webp'].includes(source.contentType)) {
              throw new Error('GAME_ASSET_SET_REFERENCE_UNAVAILABLE');
            }
            result = await editAsset({
              assetId: item.referenceAssetId,
              expectedSha256: source.sha256,
              outputAssetId: item.assetId,
              outputPathBase: item.pathBase,
              outputKind: item.kind,
              outputRole: item.role,
              binding: item.binding,
              prompt: item.prompt,
              aspectRatio: item.aspectRatio ?? 'auto',
              resolution: item.resolution ?? '1k',
              quality: item.quality ?? 'medium'
            }, context);
          } else {
            result = await generateAsset({
              assetId: item.assetId, kind: item.kind, role: item.role,
              binding: item.binding, pathBase: item.pathBase, prompt: item.prompt,
              aspectRatio: item.aspectRatio ?? '1:1', resolution: item.resolution ?? '1k',
              quality: item.quality ?? 'medium', expectedSha256: null
            }, context);
          }
          const output = {
            assetId: item.assetId, status: 'created', path: result.path, sha256: result.sha256,
            version: result.version, size: result.size, kind: item.kind, role: item.role,
            binding: item.binding, referenceAssetId: item.referenceAssetId ?? null,
            model: result.model ?? null, usage: result.usage ?? null
          };
          send({ type: 'workspace.asset_set_item_completed', assetId: item.assetId, index: index + 1, count: prepared.length, sha256: result.sha256, path: result.path, elapsedMs: Date.now() - itemStarted });
          return output;
        } catch (error) {
          const code = safeCode(error);
          const status = context?.signal?.aborted || code === 'AGENT_ABORTED' ? 'not_run' : 'failed';
          send({ type: status === 'not_run' ? 'workspace.asset_set_item_skipped' : 'workspace.asset_set_item_failed',
            assetId: item.assetId, index: index + 1, count: prepared.length, reason: code });
          return { assetId: item.assetId, status, error: code };
        }
      };
      while (remaining.length) {
        if (context?.signal?.aborted) {
          for (const item of remaining.splice(0)) {
            resultsById.set(item.assetId, { assetId: item.assetId, status: 'not_run', error: 'AGENT_ABORTED' });
          }
          break;
        }
        for (let index = remaining.length - 1; index >= 0; index--) {
          const item = remaining[index];
          const referenceId = item.referenceAssetId;
          if (referenceId && indexById.has(referenceId) && resultsById.has(referenceId) &&
              resultsById.get(referenceId).status !== 'created') {
            remaining.splice(index, 1);
            resultsById.set(item.assetId, { assetId: item.assetId, status: 'not_run', error: 'GAME_ASSET_SET_REFERENCE_FAILED' });
            send({ type: 'workspace.asset_set_item_skipped', assetId: item.assetId,
              index: indexById.get(item.assetId) + 1, count: prepared.length, reason: 'GAME_ASSET_SET_REFERENCE_FAILED' });
          }
        }
        const ready = remaining.filter(item => !item.referenceAssetId ||
          !indexById.has(item.referenceAssetId) || resultsById.get(item.referenceAssetId)?.status === 'created');
        if (!ready.length) {
          for (const item of remaining.splice(0)) {
            resultsById.set(item.assetId, { assetId: item.assetId, status: 'not_run', error: 'GAME_ASSET_SET_REFERENCE_UNAVAILABLE' });
          }
          break;
        }
        const batch = ready.slice(0, MAX_CONCURRENT_ASSET_GENERATIONS);
        const batchResults = await Promise.all(batch.map(item => executeItem(item, indexById.get(item.assetId))));
        for (let index = 0; index < batch.length; index++) {
          resultsById.set(batch[index].assetId, batchResults[index]);
          const pendingIndex = remaining.findIndex(item => item.assetId === batch[index].assetId);
          if (pendingIndex >= 0) remaining.splice(pendingIndex, 1);
        }
      }
      const results = prepared.map(item => resultsById.get(item.assetId) ??
        { assetId: item.assetId, status: 'not_run', error: 'GAME_ASSET_SET_NOT_EXECUTED' });
      const created = results.filter(item => item.status === 'created').length;
      const failed = results.filter(item => item.status === 'failed').length;
      const cancelled = results.some(item => item.error === 'AGENT_ABORTED') || context?.signal?.aborted === true;
      const status = cancelled ? 'cancelled' : created === prepared.length ? 'completed' : created > 0 ? 'partial' : 'failed';
      const output = { status, count: prepared.length, created, failed, assets: results, ...(styleBible ? { styleBible } : {}),
        nextStep: 'Load sprites with NyaKit.loadSprite (it removes the magenta background, trims and anchors) and tiles with { kind: \'tile\' }; reuse this exact styleBible for every later set.' };
      send({ type: 'workspace.asset_set_completed', status, created, failed });
      return output;
    }
  };
}
