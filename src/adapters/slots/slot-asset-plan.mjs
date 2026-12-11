import { createHash } from 'node:crypto';
import { nyaSlot } from '../../core/game-slot-engine.mjs';

const HASH = /^[a-f0-9]{64}$/;
const SAFE_SLOT_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const STYLE_BIBLE_SCHEMA = {
  type: 'object',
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
};

export const SLOT_ASSET_PLAN_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    specPath: { type: 'string', minLength: 1, maxLength: 220 },
    artDirection: { type: 'string', minLength: 12, maxLength: 1000 },
    styleBible: STYLE_BIBLE_SCHEMA,
    offset: { type: 'integer', minimum: 0, maximum: 160 },
    batchSize: { type: 'integer', minimum: 2, maximum: 6 }
  },
  required: ['artDirection', 'styleBible'],
  additionalProperties: false
});

const digest = value => createHash('sha256').update(value).digest('hex');
const symbolLabel = value => String(value).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

function validateStyleBible(style) {
  if (!style || typeof style !== 'object' || Array.isArray(style) ||
      !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(style.styleId || '') ||
      !Array.isArray(style.palette) || style.palette.length < 3 || style.palette.length > 8 ||
      style.palette.some(color => typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) ||
      typeof style.camera !== 'string' || style.camera.length < 4 || style.camera.length > 200 ||
      typeof style.lighting !== 'string' || style.lighting.length < 4 || style.lighting.length > 200 ||
      (style.outline !== undefined && (typeof style.outline !== 'string' || style.outline.length > 200)) ||
      (style.scale !== undefined && (typeof style.scale !== 'string' || style.scale.length > 200)) ||
      (style.mood !== undefined && (typeof style.mood !== 'string' || style.mood.length > 200))) {
    throw new Error('SLOT_ASSET_STYLE_BIBLE_INVALID');
  }
  return structuredClone(style);
}

function assetIdentity(slotId, role) {
  const key = digest(slotId + ':' + role);
  return { assetId: 'slot-' + key.slice(0, 24), gameObjectId: 'slot-' + digest(slotId).slice(0, 24) };
}

function requiredAssets(spec) {
  const root = 'public/assets/slots/' + spec.id;
  const items = [];
  const add = (role, kind, path, prompt, aspectRatio = '1:1') => {
    const identity = assetIdentity(spec.id, role);
    items.push({
      assetId: identity.assetId, kind, role, binding: { gameObjectId: identity.gameObjectId },
      pathBase: root + '/' + path, prompt, aspectRatio, resolution: '1k', quality: 'medium'
    });
  };
  add('slot-reel-background', 'background', 'backgrounds/reels',
    'Create the original atmospheric background behind the reels for this exact slot theme. Keep the centre calm and high-contrast enough for symbols and controls; use layered depth and edge framing, no text, no symbols, no logos.', '16:9');
  add('slot-reel-frame', 'ui', 'ui/reel-frame',
    'Create the premium reel-window frame for this slot theme. Front-facing, clean readable inner window, refined material and ornament, transparent-looking dark interior, no text, no numbers, no symbols.', '16:9');
  add('slot-title-logo', 'ui', 'ui/title-logo',
    'Create a distinctive original title-logo treatment for this slot theme. Decorative lettering may be omitted; make the central emblem and silhouette recognizable, with no readable words, no trademarks and no watermark.', '3:2');
  for (const symbol of spec.symbols) {
    const label = symbolLabel(symbol.id);
    const kindLabel = symbol.kind === 'high' ? 'premium high-pay symbol' :
      symbol.kind === 'low' ? 'supporting low-pay symbol' :
      symbol.kind === 'wild' ? 'wild substitute symbol' :
      symbol.kind === 'scatter' ? 'scatter feature-trigger symbol' : 'multiplier symbol';
    add('slot-symbol-' + symbol.id, 'icon', 'symbols/' + symbol.id,
      'Create one unique original slot-reel symbol: ' + label + ' (' + kindLabel + '). It must have a bold distinctive silhouette, polished collectible-object detail and excellent readability at small mobile reel size. Keep it visually distinct from every other symbol while matching the shared art direction. No letters, words, numbers, pay values, border text or watermark.');
  }
  if (spec.freeSpins || spec.buy || spec.multipliers) {
    add('slot-feature-panel', 'ui', 'ui/feature-panel',
      'Create a matching feature and bonus presentation panel for this slot. Design a clear focal area for free-spin, multiplier and feature information; no text, numbers or symbols.', '16:9');
  }
  return items;
}

/**
 * Compile the validated NyaSlot spec into a batch accepted by game_asset_generate_set.
 * This only plans; generation, immutable storage and runtime integration remain separate steps.
 */
export function buildSlotAssetBatch({ spec, existingAssets = [], artDirection, styleBible, offset = 0, batchSize = 6 } = {}) {
  let normalized;
  try { normalized = nyaSlot().validate(spec); }
  catch (error) { throw new Error(error.code || 'SLOT_ASSET_SPEC_INVALID'); }
  if (!SAFE_SLOT_ID.test(normalized.id) || typeof artDirection !== 'string' || artDirection.trim().length < 12 ||
      artDirection.length > 1000 || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(batchSize) || batchSize < 2 || batchSize > 6) {
    throw new Error('SLOT_ASSET_PLAN_INPUT_INVALID');
  }
  const style = validateStyleBible(styleBible);
  const required = requiredAssets(normalized);
  if (offset > required.length) throw new Error('SLOT_ASSET_OFFSET_INVALID');

  const inventory = Array.isArray(existingAssets) ? existingAssets : [];
  const existingById = new Map(inventory.filter(asset => asset && typeof asset.assetId === 'string').map(asset => [asset.assetId, asset]));
  const existingByPath = new Map(inventory.filter(asset => asset && typeof asset.path === 'string').map(asset => [asset.path, asset]));
  const selected = required.slice(offset, offset + batchSize);
  const assets = [], reused = [];
  for (const item of selected) {
    const path = item.pathBase;
    const idMatch = existingById.get(item.assetId);
    const pathMatch = existingByPath.get(path) || existingByPath.get(path + '.png') ||
      existingByPath.get(path + '.jpg') || existingByPath.get(path + '.jpeg') ||
      existingByPath.get(path + '.webp') || existingByPath.get(path + '.avif');
    const match = idMatch || pathMatch;
    if (match) {
      if (match.assetId !== item.assetId || match.binding?.gameObjectId !== item.binding.gameObjectId ||
          typeof match.sha256 !== 'string' || !HASH.test(match.sha256) ||
          !(match.path === path || match.path?.startsWith(path + '.'))) {
        throw new Error('SLOT_ASSET_EXISTING_BINDING_CONFLICT');
      }
      reused.push({ assetId: match.assetId, path: match.path, sha256: match.sha256, role: item.role, status: 'reused' });
    } else {
      assets.push(item);
    }
  }
  const nextOffset = Math.min(required.length, offset + selected.length);
  const result = {
    schema: 'nyaninja/slot-asset-plan/v1',
    status: assets.length === 0 ? 'reused' : assets.length === 1 ? 'single_asset' : 'batch_ready',
    slot: { id: normalized.id, name: normalized.name, specVersion: normalized.version, specSchema: normalized.schema },
    styleBible: style,
    artDirection: artDirection.trim(),
    offset, nextOffset, totalRequired: required.length,
    remainingAfterBatch: required.length - nextOffset,
    reused,
    assets
  };
  if (assets.length >= 2) {
    result.assetSet = {
      artDirection: result.artDirection,
      styleBible: style,
      styleReference: 'none',
      negativeConstraints: 'No existing game or studio identity, no copyrighted characters or logos, no readable text, no watermark, no UI text or payout values.',
      assets
    };
  } else if (assets.length === 1) {
    result.singleAsset = assets[0];
    result.nextAction = 'Use game_asset_generate for this one remaining asset; do not pad the set with duplicates.';
  } else {
    result.nextAction = 'All assets in this batch already exist with matching immutable identity and hash.';
  }
  return result;
}

export function createSlotAssetPlanTool({ projectCoordinator, projectId, getRunBudget = null } = {}) {
  if (typeof projectId !== 'string' || !projectId || typeof projectCoordinator?.listWorkspaceFiles !== 'function' ||
      typeof projectCoordinator?.readWorkspaceFile !== 'function' ||
      typeof projectCoordinator?.listProjectAssets !== 'function') {
    throw new Error('SLOT_ASSET_PLAN_ADAPTERS_REQUIRED');
  }
  return {
    name: 'slot_asset_plan',
    description: 'Compile the current validated NyaSlot math spec into a cohesive, bounded visual asset batch for the existing game_asset_generate_set pipeline. Reads slot-math.json, the existing project asset inventory and (when available) the durable image budget in one planning operation; returns deterministic asset IDs, roles, paths, bindings, prompts, style bible, budget and the exact batch payload. It does not generate images, spend budget, change maths, create a second asset store or claim that assets are integrated.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: SLOT_ASSET_PLAN_INPUT_SCHEMA,
    execute: async ({ specPath, artDirection, styleBible, offset = 0, batchSize = 6 } = {}) => {
      const files = await projectCoordinator.listWorkspaceFiles();
      const candidates = (Array.isArray(files) ? files : []).filter(file =>
        file?.path === 'slot-math.json' || file?.path?.endsWith('/slot-math.json'));
      const path = specPath || (candidates.length === 1 ? candidates[0].path : null);
      if (!path || !candidates.some(file => file.path === path)) {
        throw new Error(candidates.length > 1 && !specPath ? 'SLOT_ASSET_SPEC_PATH_AMBIGUOUS' : 'SLOT_ASSET_SPEC_NOT_FOUND');
      }
      const file = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 24000 });
      if (!file || typeof file.content !== 'string' || file.nextOffset != null) throw new Error('SLOT_ASSET_SPEC_READ_INCOMPLETE');
      let parsed;
      try { parsed = JSON.parse(file.content); } catch { throw new Error('SLOT_ASSET_SPEC_JSON_INVALID'); }
      const spec = parsed?.spec ?? parsed;
      const [assets, budget, runBudget] = await Promise.all([
        projectCoordinator.listProjectAssets({ projectId }),
        typeof projectCoordinator.getGameAssetBudget === 'function'
          ? projectCoordinator.getGameAssetBudget() : Promise.resolve(null),
        typeof getRunBudget === 'function' ? getRunBudget() : Promise.resolve(null)
      ]);
      if (!Array.isArray(assets)) throw new Error('SLOT_ASSET_INVENTORY_UNAVAILABLE');
      const result = buildSlotAssetBatch({
        spec, existingAssets: assets, artDirection, styleBible, offset, batchSize
      });
      if (budget || runBudget) result.budget = { ...(budget ?? {}), ...(runBudget ?? {}) };
      return result;
    }
  };
}
