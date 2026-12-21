import { ANCHORED_KINDS, anchorReferenceText, chooseAnchor, resolveArtBible, styleBibleText, validStyleBible as validBible } from './game-art-bible.mjs';
import { assertCompleteGameAssetBinding } from './game-sprite-delivery.mjs';

const validStyleBible = bible => bible === undefined || validBible(bible);
const ASSET_KINDS = new Set(['character','enemy','environment','tileset','prop','vfx','ui','portrait','icon','background']);
const ASPECT_RATIOS = new Set(['auto','1:1','16:9','9:16','4:3','3:4','3:2','2:3','2:1','1:2','19.5:9','9:19.5','20:9','9:20','21:9','5:2']);
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_CONCURRENT_ASSET_GENERATIONS = 3;
const MAX_SET_ITEMS = 6;
// The image provider rejects prompts over 3000 characters (xai-image-generation.mjs). The style
// bible, background directive and the asset's own subject are kept whole; shared art direction,
// the avoid list and finally the subject text are shortened to fit, never the other way around.
export const MAX_IMAGE_PROMPT_CHARS = 3000;
const clip = (text, max) => text.length <= max ? text : (max <= 1 ? '' : text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…');
export function composeAssetPrompt({ anchorText = '', artDirection = '', styleText = '', assetPrompt = '', directive = '', avoid = '' }) {
  const build = (art, subject, avoidText) => [
    anchorText, art ? 'SHARED GAME ART DIRECTION (apply consistently across this asset set):\n\n' + art : '',
    styleText, 'THIS ASSET:\n\n' + subject, directive, avoidText ? 'AVOID: ' + avoidText : ''
  ].filter(Boolean).join('\n\n');
  let art = artDirection, subject = assetPrompt, avoidText = avoid;
  let text = build(art, subject, avoidText);
  const over = () => text.length - MAX_IMAGE_PROMPT_CHARS;
  if (over() > 0) { art = clip(art, Math.max(160, art.length - over())); text = build(art, subject, avoidText); }
  if (over() > 0) { avoidText = clip(avoidText, Math.max(0, avoidText.length - over())); text = build(art, subject, avoidText); }
  if (over() > 0) { subject = clip(subject, Math.max(200, subject.length - over())); text = build(art, subject, avoidText); }
  if (over() > 0) throw new Error('GAME_ASSET_SET_PROMPT_TOO_LONG');
  return text;
}
const HEX = /^#[0-9a-fA-F]{6}$/;
// Generated rasters arrive as JPEG without alpha. Sprites are therefore generated on a flat key
// colour that NyaKit removes at load time (edge flood fill + soft matte); tiles must wrap.
const SPRITE_KINDS = new Set(['character', 'enemy', 'prop', 'vfx', 'icon']);
export function backgroundDirective(kind) {
  if (SPRITE_KINDS.has(kind)) return 'ISOLATED GAME SPRITE: exactly one subject, whole body/object fully inside the frame with about 10% empty margin, centred, on a perfectly flat, uniform, pure magenta (#FF00FF) background. No floor, no ground plane, no cast shadow on the background, no gradient, no vignette, no frame, no text, no magenta anywhere on the subject.';
  if (kind === 'tileset') return 'SEAMLESS TILE: a top-down texture that fills the entire square frame edge to edge and wraps seamlessly on all four sides. No objects cut by the edges, no vignette, no lighting falloff, no perspective, no border.';
  if (kind === 'background' || kind === 'environment') {
    return 'FULL SCENE BACKGROUND: paint a complete game environment that fills the entire frame edge to edge. Coherent lighting direction, readable depth (foreground / midground / background), tangible materials and atmosphere. No flat magenta or pure pink key colour anywhere, no chroma-key matte, no UI chrome, no watermark, no text, no empty void. Keep silhouette hierarchy clear so characters can read against the scene.';
  }
  return '';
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
const sameBinding = (a, b) => a?.gameObjectId === b?.gameObjectId &&
  a?.animationState === b?.animationState && a?.sequenceId === b?.sequenceId &&
  a?.frameIndex === b?.frameIndex && a?.pivot?.x === b?.pivot?.x && a?.pivot?.y === b?.pivot?.y;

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
    restyle: { type: 'boolean', description: 'Replace the locked art bible with styleBible. Decide this yourself, without asking the owner, when the owner asked for a new look or your own evidence shows the locked style fails the game (for example the readability playtest fails on contrast for several figures, or the brief moved to a different world or mood). Requires restyleReason; at most once per run.' },
    restyleReason: { type: 'string', maxLength: 200 },
    styleReference: { type: 'string', enum: ['anchor', 'none'], description: 'anchor (default): new sprites are drawn with the project style anchor as visual reference. none: text style bible only.' },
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
              frameIndex: { type: 'integer', minimum: 0, maximum: 63 },
              pivot: { type: 'object', properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 } }, required: ['x','y'], additionalProperties: false }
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
export function createGameAssetSetTool({ generateAsset, editAsset, getAsset, readArtBible = null, writeArtBible = null, preflightAssets = null, emit = null } = {}) {
  if (typeof generateAsset !== 'function' || typeof editAsset !== 'function' || typeof getAsset !== 'function') {
    throw new Error('GAME_ASSET_SET_ADAPTERS_REQUIRED');
  }
  const send = event => { try { emit?.(event); } catch {} };
  // NyaNinja may change the game's look on its own judgment, but not flip-flop within one run.
  let restylesThisRun = 0;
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
    execute: async ({ artDirection, negativeConstraints = '', styleBible: requestedStyle, restyle = false, restyleReason = '', styleReference = 'anchor', assets }, context = {}) => {
      if (!['anchor', 'none'].includes(styleReference) || typeof restyle !== 'boolean') throw new Error('GAME_ASSET_SET_INPUT_INVALID');
      // The project's art bible decides the style; the request can only confirm it, or replace it on purpose.
      const artBibleEnabled = typeof readArtBible === 'function' && typeof writeArtBible === 'function';
      let artBible = null, artBibleSha256 = null, artBibleAction = 'none';
      if (artBibleEnabled) {
        if (requestedStyle !== undefined && !validStyleBible(requestedStyle)) throw new Error('GAME_ASSET_SET_INPUT_INVALID');
        const stored = await readArtBible();
        const resolved = resolveArtBible({ stored: stored?.bible ?? null, requested: requestedStyle, restyle, reason: restyleReason });
        if (resolved.action === 'none') throw new Error('GAME_ASSET_STYLE_BIBLE_REQUIRED');
        if (resolved.action === 'restyled' && restylesThisRun >= 1) throw new Error('ART_BIBLE_RESTYLE_LIMIT');
        artBible = resolved.bible; artBibleAction = resolved.action; artBibleSha256 = stored?.sha256 ?? null;
      }
      const styleBible = artBible ? artBible.styleBible : requestedStyle;
      // The anchor is used as it is now: if it was edited since, the current version is the reference.
      let anchor = null;
      if (artBible?.anchor && styleReference === 'anchor') {
        try {
          const current = await getAsset({ assetId: artBible.anchor.assetId });
          if (current && HASH.test(current.sha256 ?? '') && ['image/png','image/jpeg','image/webp'].includes(current.contentType)) anchor = { ...artBible.anchor, sha256: current.sha256 };
        } catch {}
      }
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
        assertCompleteGameAssetBinding(asset.binding);
        ids.add(asset.assetId);
        paths.add(asset.pathBase);
        indexById.set(asset.assetId, index);
        const anchored = Boolean(anchor) && !asset.referenceAssetId && ANCHORED_KINDS.has(asset.kind) && !assets.some(item => item?.assetId === anchor.assetId);
        const prompt = composeAssetPrompt({
          anchorText: anchored ? anchorReferenceText(anchor) : '',
          artDirection: artDirection.trim(), styleText: styleBibleText(styleBible),
          assetPrompt: asset.prompt.trim(), directive: backgroundDirective(asset.kind),
          avoid: negativeConstraints.trim()
        });
        return { ...asset, prompt, ...(anchored ? { referenceAssetId: anchor.assetId, anchored: true } : {}) };
      });
      for (let index = 0; index < prepared.length; index++) {
        const referenceId = prepared[index].referenceAssetId;
        if (referenceId && indexById.has(referenceId) && indexById.get(referenceId) >= index) {
          throw new Error('GAME_ASSET_SET_REFERENCE_ORDER_INVALID');
        }
        if (referenceId === prepared[index].assetId) throw new Error('GAME_ASSET_SET_SELF_REFERENCE');
      }

      // Stable IDs are idempotent identities, not permission to spend again. Reuse an
      // exact existing asset; refuse conflicting metadata before any provider call.
      const preflight = typeof preflightAssets === 'function' ? await preflightAssets(prepared) : null;
      const inventory = Array.isArray(preflight?.existingAssets) ? preflight.existingAssets : null;
      const existingRows = inventory
        ? prepared.map(item => [item.assetId, inventory.find(asset => asset?.assetId === item.assetId) ?? null])
        : await Promise.all(prepared.map(async item => [item.assetId, await getAsset({ assetId: item.assetId })]));
      const existingById = new Map(existingRows.filter(([, value]) => value).map(([id, value]) => [id, value]));
      const resultsById = new Map();
      for (const item of prepared) {
        const existing = existingById.get(item.assetId);
        if (!existing) continue;
        if (artBibleAction === 'restyled') throw new Error('GAME_ASSET_SET_RESTYLE_REQUIRES_NEW_ASSET_IDS');
        const pathMatches = typeof existing.path === 'string' &&
          existing.path.startsWith(item.pathBase + '.') && /\.(?:png|jpe?g|webp|avif)$/i.test(existing.path);
        if (existing.scope === 'product' || existing.kind !== item.kind || existing.role !== item.role ||
            !sameBinding(existing.binding, item.binding) || !pathMatches || !HASH.test(existing.sha256 ?? '')) {
          throw new Error('GAME_ASSET_SET_ASSET_ID_CONFLICT');
        }
        const reused = {
          assetId: item.assetId, status: 'reused', path: existing.path, sha256: existing.sha256,
          version: existing.version ?? null, size: existing.size ?? null, kind: item.kind, role: item.role,
          binding: item.binding, referenceAssetId: item.referenceAssetId ?? null,
          ...(item.anchored ? { styleAnchored: true } : {})
        };
        resultsById.set(item.assetId, reused);
      }
      const remaining = prepared.filter(item => !resultsById.has(item.assetId));
      if (artBibleAction === 'created' || artBibleAction === 'restyled') {
        artBibleSha256 = (await writeArtBible({ bible: artBible, expectedSha256: artBibleSha256 })).sha256;
        if (artBibleAction === 'restyled') restylesThisRun++;
      }
      if (artBibleAction !== 'none') {
        send({ type: 'workspace.art_bible_' + artBibleAction, styleId: artBible.styleBible.styleId });
      }
      send({ type: 'workspace.asset_set_started', count: prepared.length });
      for (const item of prepared) {
        const reused = resultsById.get(item.assetId);
        if (reused?.status === 'reused') send({
          type: 'workspace.asset_set_item_reused', assetId: item.assetId,
          index: indexById.get(item.assetId) + 1, count: prepared.length,
          path: reused.path, sha256: reused.sha256
        });
      }
      const executeItem = async (item, index) => {
        const itemStarted = Date.now();
        send({ type: 'workspace.asset_set_item_started', assetId: item.assetId, kind: item.kind, role: item.role.slice(0, 80), index: index + 1, count: prepared.length });
        try {
          let result;
          if (item.referenceAssetId) {
            const source = existingById.get(item.referenceAssetId) ?? await getAsset({ assetId: item.referenceAssetId });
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
              aspectRatio: item.aspectRatio ?? 'auto', resolution: item.resolution ?? '1k',
              quality: item.quality ?? 'medium', expectedSha256: null,
              prevalidated: Boolean(preflight)
            }, context);
          }
          const output = {
            assetId: item.assetId, status: 'created', path: result.path, sha256: result.sha256,
            version: result.version, size: result.size, kind: item.kind, role: item.role,
            binding: item.binding, referenceAssetId: item.referenceAssetId ?? null, ...(item.anchored ? { styleAnchored: true } : {}),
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
              !['created', 'reused'].includes(resultsById.get(referenceId).status)) {
            remaining.splice(index, 1);
            resultsById.set(item.assetId, { assetId: item.assetId, status: 'not_run', error: 'GAME_ASSET_SET_REFERENCE_FAILED' });
            send({ type: 'workspace.asset_set_item_skipped', assetId: item.assetId,
              index: indexById.get(item.assetId) + 1, count: prepared.length, reason: 'GAME_ASSET_SET_REFERENCE_FAILED' });
          }
        }
        const ready = remaining.filter(item => !item.referenceAssetId ||
          !indexById.has(item.referenceAssetId) || ['created', 'reused'].includes(resultsById.get(item.referenceAssetId)?.status));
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
      const reused = results.filter(item => item.status === 'reused').length;
      const failed = results.filter(item => item.status === 'failed').length;
      const cancelled = results.some(item => item.error === 'AGENT_ABORTED') || context?.signal?.aborted === true;
      const completedItems = created + reused;
      const status = cancelled ? 'cancelled' : completedItems === prepared.length ? 'completed' : completedItems > 0 ? 'partial' : 'failed';
      let artBibleOutput = null;
      if (artBible) {
        const newAnchor = chooseAnchor(artBible, results.map(item => ({
          ...item, status: item.status === 'reused' ? 'created' : item.status,
          kind: item.kind ?? prepared.find(p => p.assetId === item.assetId)?.kind
        })));
        if (newAnchor) {
          try {
            artBible = { ...artBible, revision: artBible.revision + 1, anchor: newAnchor, updatedAt: new Date().toISOString() };
            artBibleSha256 = (await writeArtBible({ bible: artBible, expectedSha256: artBibleSha256 })).sha256;
            send({ type: 'workspace.art_bible_anchor_set', assetId: newAnchor.assetId });
          } catch { artBible = { ...artBible, anchor: null }; }
        }
        artBibleOutput = { path: 'assets/art-bible.json', action: artBibleAction, styleId: artBible.styleBible.styleId,
          anchor: artBible.anchor ? { assetId: artBible.anchor.assetId, role: artBible.anchor.role } : null,
          anchoredItems: results.filter(item => item.styleAnchored).length };
      }
      const output = { status, count: prepared.length, created, reused, failed, assets: results, ...(styleBible ? { styleBible } : {}), ...(artBibleOutput ? { artBible: artBibleOutput } : {}),
        nextStep: 'Use each still sprite delivery.path, the transparent cutout, or load the keyed file with NyaKit.loadSprite using an explicit project-derived world height and exact assetEvidence { assetId, sha256 }. Raw drawImage of the keyed JPEG fails the build audit. Load static sprites with NyaKit.loadSprite when the project uses NyaKit; the runtime removes and verifies the matte. Load tiles with { kind: \'tile\' }. For any returned items bound to animationState/sequenceId, wait until every intended frame is created, then call game_asset_sequence with the exact gameObjectId, animationState, sequence name and each frame assetId/SHA-256 in frameIndex order. Pass that verified descriptor to NyaKit.loadAnimation as the matching state; do not load pose frames as unrelated entities or invent missing in-between frames. ' +
          (artBibleOutput ? 'The art bible is locked in assets/art-bible.json; later sets inherit it automatically, so styleBible can be omitted. Only pass restyle with a reason when the owner asks for a new look.'
            : 'Reuse this exact styleBible for every later set.') };
      send({ type: 'workspace.asset_set_completed', status, created, reused, failed });
      return output;
    }
  };
}
