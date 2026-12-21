/**
 * The project's art bible: one locked visual style per game, kept in the project workspace
 * (assets/art-bible.json) so it survives sessions, models and restarts.
 *
 * It holds the style bible (palette, camera, lighting, outline, scale, mood) and a style
 * anchor: the first hero-like sprite that was actually generated in that style. Later
 * sprites are generated with the anchor as a visual reference, so a cast made on different
 * days still reads as one game. A different style is only accepted when the caller says
 * restyle on purpose; that is recorded with its reason, never applied silently.
 */
export const ART_BIBLE_PATH = 'assets/art-bible.json';
export const ART_BIBLE_SCHEMA = 'nyaninja/art-bible/v1';

const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const HASH = /^[a-f0-9]{64}$/;
const TEXT_KEYS = ['camera', 'lighting', 'outline', 'scale', 'mood'];
const MAX_HISTORY = 12;
// Which generated kinds can set the style anchor, best first.
const ANCHOR_KINDS = ['character', 'enemy', 'portrait', 'prop'];
// Which kinds are generated against the anchor. Tiles and backgrounds keep the text bible only:
// a character reference pulls seamless textures toward a subject.
export const ANCHORED_KINDS = new Set(['character', 'enemy', 'prop', 'vfx', 'icon', 'portrait']);
const fail = code => { throw new Error(code); };

export function validStyleBible(bible) {
  return Boolean(bible) && typeof bible === 'object' && !Array.isArray(bible) && ID.test(bible.styleId ?? '') &&
    Array.isArray(bible.palette) && bible.palette.length >= 3 && bible.palette.length <= 8 && bible.palette.every(color => HEX.test(color)) &&
    typeof bible.camera === 'string' && bible.camera.trim().length >= 4 && bible.camera.length <= 200 &&
    typeof bible.lighting === 'string' && bible.lighting.trim().length >= 4 && bible.lighting.length <= 200 &&
    ['outline', 'scale', 'mood'].every(key => bible[key] === undefined || (typeof bible[key] === 'string' && bible[key].length <= 200)) &&
    Object.keys(bible).every(key => key === 'styleId' || key === 'palette' || TEXT_KEYS.includes(key));
}

/** Canonical form: trimmed text, upper-case hex, fixed key order. Two bibles are the same style when these match. */
export function canonicalStyleBible(bible) {
  if (!validStyleBible(bible)) fail('ART_BIBLE_STYLE_INVALID');
  const out = { styleId: bible.styleId, palette: bible.palette.map(color => color.toUpperCase()) };
  for (const key of TEXT_KEYS) if (typeof bible[key] === 'string' && bible[key].trim()) out[key] = bible[key].trim().replace(/\s+/g, ' ');
  return out;
}
export const sameStyle = (a, b) => JSON.stringify(canonicalStyleBible(a)) === JSON.stringify(canonicalStyleBible(b));

export function styleBibleText(bible) {
  if (!bible) return '';
  return ['STYLE BIBLE ' + bible.styleId + ' (every asset in this game must follow it exactly):',
    'Palette: ' + bible.palette.join(', '),
    'Camera: ' + bible.camera, 'Lighting: ' + bible.lighting,
    bible.outline ? 'Outline/rendering: ' + bible.outline : '',
    bible.scale ? 'Scale and proportions: ' + bible.scale : '',
    bible.mood ? 'Mood: ' + bible.mood : '',
    'Material consistency: shared surface response, edge hardness and shading language across the cast.',
    'Cutouts vs scenes: isolated sprites stay on a flat chroma-key colour for cutout; backgrounds and environments are full scenes with no key matte.',
    'Lighting direction and scale from this bible must stay consistent so characters and props share one world.'].filter(Boolean).join('\n');
}

/** The instruction that turns an edit of the anchor into a new subject in the same style. */
export function anchorReferenceText(anchor) {
  return 'STYLE REFERENCE: the attached image is this game\'s style anchor (' + String(anchor?.role || anchor?.assetId || 'hero').slice(0, 80) +
    '). Create a NEW, different subject described below, in exactly the same art style: same palette, rendering, line and outline weight, ' +
    'shading, lighting direction, level of detail and proportions. Do not copy or repeat the anchor\'s subject, pose or silhouette.';
}

function validAnchor(anchor) {
  return anchor === null || (anchor && typeof anchor === 'object' && ID.test(anchor.assetId ?? '') && HASH.test(anchor.sha256 ?? '') &&
    typeof anchor.kind === 'string' && ANCHOR_KINDS.includes(anchor.kind) &&
    typeof anchor.role === 'string' && anchor.role.length <= 180);
}

export function parseArtBible(text) {
  if (typeof text !== 'string' || text.length > 24_000) fail('ART_BIBLE_INVALID');
  let value;
  try { value = JSON.parse(text); } catch { fail('ART_BIBLE_INVALID'); }
  if (value?.schema !== ART_BIBLE_SCHEMA || !validStyleBible(value.styleBible) || !validAnchor(value.anchor ?? null) ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 || !Array.isArray(value.history ?? [])) fail('ART_BIBLE_INVALID');
  return {
    schema: ART_BIBLE_SCHEMA, revision: value.revision, styleBible: canonicalStyleBible(value.styleBible),
    anchor: value.anchor ?? null, updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt.slice(0, 40) : null,
    history: value.history.filter(item => item && ID.test(item.styleId ?? '')).slice(-MAX_HISTORY)
      .map(item => ({ styleId: item.styleId, at: String(item.at ?? '').slice(0, 40), reason: String(item.reason ?? '').slice(0, 200) }))
  };
}

export function serializeArtBible(bible) {
  return JSON.stringify({ schema: ART_BIBLE_SCHEMA, revision: bible.revision, styleBible: bible.styleBible, anchor: bible.anchor ?? null,
    updatedAt: bible.updatedAt, history: (bible.history ?? []).slice(-MAX_HISTORY) }, null, 2) + '\n';
}

/**
 * Decide the style for a new asset set.
 *  - nothing stored, style given        → create (the first set fixes the game's look)
 *  - stored, nothing or the same given   → reuse the stored style unchanged
 *  - stored, a different style given     → refused unless restyle is set with a reason
 *  - stored, restyle with a new style    → new style; the anchor is cleared so the cast is redrawn against it
 */
export function resolveArtBible({ stored = null, requested, restyle = false, reason = '', now = new Date() } = {}) {
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  if (requested !== undefined && !validStyleBible(requested)) fail('ART_BIBLE_STYLE_INVALID');
  if (!stored) {
    if (!requested) return { action: 'none', bible: null };
    return { action: 'created', bible: { schema: ART_BIBLE_SCHEMA, revision: 1, styleBible: canonicalStyleBible(requested), anchor: null, updatedAt: at,
      history: [{ styleId: requested.styleId, at, reason: 'Första grafiken satte spelets stil' }] } };
  }
  if (!requested || sameStyle(stored.styleBible, requested)) return { action: 'reused', bible: stored };
  if (restyle !== true) fail('ART_BIBLE_STYLE_LOCKED');
  const why = String(reason ?? '').trim();
  if (why.length < 8) fail('ART_BIBLE_RESTYLE_REASON_REQUIRED');
  return { action: 'restyled', bible: { ...stored, revision: stored.revision + 1, styleBible: canonicalStyleBible(requested), anchor: null, updatedAt: at,
    history: [...(Array.isArray(stored.history) ? stored.history : []), { styleId: requested.styleId, at, reason: why.slice(0, 200) }].slice(-MAX_HISTORY) } };
}

/** After a set: the first created hero-like sprite becomes the anchor when there is none. */
export function chooseAnchor(bible, createdAssets) {
  if (!bible || bible.anchor) return null;
  const created = (Array.isArray(createdAssets) ? createdAssets : []).filter(item => item?.status === 'created' && HASH.test(item.sha256 ?? '') && ID.test(item.assetId ?? ''));
  for (const kind of ANCHOR_KINDS) {
    const hit = created.find(item => item.kind === kind);
    if (hit) return { assetId: hit.assetId, sha256: hit.sha256, kind, role: String(hit.role ?? '').slice(0, 180) };
  }
  return null;
}
