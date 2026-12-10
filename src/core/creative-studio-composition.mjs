const fail = code => { throw new Error(code); };
const ANIMATIONS = new Set(['float', 'spin', 'pulse', 'fade', 'none']);
const TYPES = new Set(['circle', 'rect', 'star', 'text', 'image']);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX = /^#[0-9a-f]{6}$/i;

function number(value, min, max, code) {
  if (!Number.isFinite(value) || value < min || value > max) fail(code);
  return value;
}
function text(value, max, code) {
  if (typeof value !== 'string' || value.length > max) fail(code);
  return value;
}
function assetUrl(value, projectId) {
  const prefix = '/v1/projects/' + projectId + '/asset-packs/';
  if (typeof value !== 'string' || !value.startsWith(prefix) ||
      value.length > 500 || value.includes('%') || value.includes('\\') ||
      /[\u0000-\u0020\u007f?#]/.test(value)) return null;
  const segments = value.slice(prefix.length).split('/');
  return segments.length >= 2 && segments.every(segment =>
    PATH_SEGMENT.test(segment) && segment !== '.' && segment !== '..'
  ) ? value : null;
}

/** Strict, project-scoped Creative Studio document. It stores composition metadata only;
 * binary artwork remains in the existing project asset store / asset-pack pipeline. */
export function normalizeCreativeStudioComposition(input, projectId) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !/^[a-f0-9]{32}$/.test(projectId ?? '')) fail('CREATIVE_STUDIO_DOCUMENT_INVALID');
  if (input.width !== 960 || input.height !== 600 ||
      !Array.isArray(input.layers) || input.layers.length > 40 ||
      !Array.isArray(input.libraryAssets) || input.libraryAssets.length > 48) {
    fail('CREATIVE_STUDIO_DOCUMENT_LIMIT_INVALID');
  }

  const layerIds = new Set();
  const layers = input.layers.map(layer => {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer) ||
        !ID.test(layer.id ?? '') || layerIds.has(layer.id) || !TYPES.has(layer.type) ||
        !ANIMATIONS.has(layer.animation ?? 'none') ||
        typeof layer.color !== 'string' || !HEX.test(layer.color)) {
      fail('CREATIVE_STUDIO_LAYER_INVALID');
    }
    layerIds.add(layer.id);
    const normalized = {
      id: layer.id,
      type: layer.type,
      name: text(layer.name, 80, 'CREATIVE_STUDIO_LAYER_INVALID'),
      x: number(layer.x, -1920, 2880, 'CREATIVE_STUDIO_LAYER_INVALID'),
      y: number(layer.y, -1200, 1800, 'CREATIVE_STUDIO_LAYER_INVALID'),
      size: number(layer.size, 0.05, 8, 'CREATIVE_STUDIO_LAYER_INVALID'),
      color: layer.color,
      text: text(layer.text ?? '', 500, 'CREATIVE_STUDIO_LAYER_INVALID'),
      rotation: number(layer.rotation ?? 0, -3600, 3600, 'CREATIVE_STUDIO_LAYER_INVALID'),
      opacity: number(layer.opacity ?? 1, 0, 1, 'CREATIVE_STUDIO_LAYER_INVALID'),
      animation: layer.animation ?? 'none'
    };
    if (layer.type === 'image') {
      const url = assetUrl(layer.url, projectId);
      if (!url || !ID.test(layer.assetId ?? '')) fail('CREATIVE_STUDIO_IMAGE_LAYER_INVALID');
      normalized.assetId = layer.assetId;
      normalized.url = url;
      normalized.role = text(layer.role ?? '', 80, 'CREATIVE_STUDIO_IMAGE_LAYER_INVALID');
    }
    return normalized;
  });

  const libraryIds = new Set();
  const libraryAssets = input.libraryAssets.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        !ID.test(item.assetId ?? '') || libraryIds.has(item.assetId) ||
        !assetUrl(item.url, projectId)) {
      fail('CREATIVE_STUDIO_LIBRARY_ASSET_INVALID');
    }
    libraryIds.add(item.assetId);
    return {
      assetId: item.assetId,
      url: item.url,
      role: text(item.role ?? '', 80, 'CREATIVE_STUDIO_LIBRARY_ASSET_INVALID')
    };
  });

  const libraryById = new Map(libraryAssets.map(item => [item.assetId, item.url]));
  for (const layer of layers) {
    if (layer.type === 'image' && libraryById.get(layer.assetId) !== layer.url) {
      fail('CREATIVE_STUDIO_IMAGE_REFERENCE_INVALID');
    }
  }

  const document = {
    schema: 'nyaninja/creative-studio-composition/v1',
    name: text(input.name, 80, 'CREATIVE_STUDIO_DOCUMENT_INVALID'),
    width: 960,
    height: 600,
    duration: number(input.duration, 500, 10000, 'CREATIVE_STUDIO_DOCUMENT_INVALID'),
    loop: input.loop !== false,
    layers,
    libraryAssets
  };
  if (!document.name.trim()) fail('CREATIVE_STUDIO_DOCUMENT_INVALID');
  const content = JSON.stringify(document);
  if (new TextEncoder().encode(content).byteLength > 48 * 1024) fail('CREATIVE_STUDIO_DOCUMENT_TOO_LARGE');
  return { document, content };
}
