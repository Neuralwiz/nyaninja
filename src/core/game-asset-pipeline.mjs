import { createHash } from 'node:crypto';

export const GAME_ASSET_MANIFEST_PATH = 'assets/asset-manifest.json';
export const GAME_ASSET_MANIFEST_SCHEMA = 'nyaninja/game-asset-manifest/v1';

const MAX_MANIFEST_CHARS = 24_000;
const MAX_SVG_BYTES = 64 * 1024;
const MAX_ASSETS = 160;
const SAFE_KINDS = new Set(['character','enemy','environment','tileset','prop','vfx','ui','portrait','icon','background']);
const SAFE_SVG_TAGS = new Set([
  'svg','g','path','rect','circle','ellipse','line','polyline','polygon',
  'defs','linearGradient','radialGradient','stop','clipPath','mask','pattern',
  'title','desc','text','tspan','filter','feGaussianBlur','feColorMatrix',
  'feMerge','feMergeNode','feOffset','feFlood','feComposite','feBlend'
]);
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const safeAssetPath = value => typeof value === 'string' &&
  value.length <= 220 && value.startsWith('public/assets/') &&
  value.endsWith('.svg') && !value.includes('\\') &&
  value.split('/').every(part => part && part !== '.' && part !== '..' && !part.startsWith('.')) &&
  /^[A-Za-z0-9._/-]+$/.test(value);

async function readCompleteText(readFile, path, maxBytes) {
  let offset = 0;
  let content = '';
  let expectedHash = null;
  let expectedSize = null;
  for (let page = 0; page < 8; page += 1) {
    const part = await readFile({ path, offset, maxChars: 24_000 });
    if (!part || typeof part.content !== 'string') return null;
    if (expectedHash === null) {
      expectedHash = part.sha256 ?? null;
      expectedSize = part.size ?? null;
    } else if (part.sha256 !== expectedHash || part.size !== expectedSize) {
      fail('GAME_ASSET_FILE_CHANGED_DURING_READ');
    }
    content += part.content;
    if (new TextEncoder().encode(content).byteLength > maxBytes) fail('GAME_ASSET_FILE_TOO_LARGE');
    if (part.nextOffset === null || part.nextOffset === undefined) {
      return { content, sha256: expectedHash, size: expectedSize };
    }
    if (!Number.isSafeInteger(part.nextOffset) || part.nextOffset <= offset || part.nextOffset > 100_000) {
      fail('GAME_ASSET_READ_CURSOR_INVALID');
    }
    offset = part.nextOffset;
  }
  fail('GAME_ASSET_FILE_READ_LIMIT');
}

function parseSvgDimensions(svg) {
  const opening = /^<svg\b([^>]*)>/i.exec(svg.trim());
  if (!opening) fail('GAME_ASSET_SVG_ROOT_INVALID');
  const attrs = opening[1];
  const width = /\bwidth\s*=\s*["']([0-9]+)(?:px)?["']/i.exec(attrs);
  const height = /\bheight\s*=\s*["']([0-9]+)(?:px)?["']/i.exec(attrs);
  const viewBox = /\bviewBox\s*=\s*["']\s*(-?[0-9.]+)[,\s]+(-?[0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)\s*["']/i.exec(attrs);
  if (!width || !height || !viewBox) fail('GAME_ASSET_SVG_DIMENSIONS_REQUIRED');
  const dimensions = { width: Number(width[1]), height: Number(height[1]), viewBox: viewBox.slice(1).map(Number) };
  if (!Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height) ||
      dimensions.width < 1 || dimensions.height < 1 || dimensions.width > 4096 || dimensions.height > 4096 ||
      dimensions.viewBox.some(value => !Number.isFinite(value)) ||
      dimensions.viewBox[2] <= 0 || dimensions.viewBox[3] <= 0) fail('GAME_ASSET_SVG_DIMENSIONS_INVALID');
  return dimensions;
}

function validateSvg(svg) {
  const source = svg.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!source || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) fail('GAME_ASSET_SVG_XML_DECLARATION_DENIED');
  if (/<\s*(script|foreignObject|iframe|object|embed|image|audio|video)\b/i.test(source)) {
    fail('GAME_ASSET_SVG_ACTIVE_OR_EXTERNAL_CONTENT_DENIED');
  }
  const externalCheck = source.replace(/\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i, '');
  if (/\bon[a-z][a-z0-9_-]*\s*=/i.test(source) || /\b(?:href|xlink:href)\s*=/i.test(source) ||
      /javascript\s*:|data\s*:/i.test(source) || /url\(\s*["']?(?!#)/i.test(source) ||
      /@import|https?:\/\//i.test(externalCheck)) fail('GAME_ASSET_SVG_EXTERNAL_REFERENCE_DENIED');

  const tagPattern = /<\/?[A-Za-z][A-Za-z0-9:.-]*(?:\s[^<>]*?)?\/?>/g;
  const tokens = source.match(tagPattern) ?? [];
  if (!tokens.length) fail('GAME_ASSET_SVG_MARKUP_INVALID');
  const remainder = source.replace(tagPattern, '');
  if (/[<>]/.test(remainder)) fail('GAME_ASSET_SVG_MARKUP_INVALID');
  const stack = [];
  for (const token of tokens) {
    const closing = /^<\//.test(token);
    const selfClosing = /\/>$/.test(token);
    const name = /^<\/?([A-Za-z][A-Za-z0-9:.-]*)/.exec(token)?.[1];
    if (!name || !SAFE_SVG_TAGS.has(name)) fail('GAME_ASSET_SVG_ELEMENT_NOT_ALLOWED');
    if (closing) {
      if (stack.pop() !== name) fail('GAME_ASSET_SVG_TAG_MISMATCH');
    } else if (!selfClosing) {
      stack.push(name);
    }
  }
  if (stack.length || !/^<svg\b/i.test(source) || !/<\/svg>\s*$/i.test(source)) {
    fail('GAME_ASSET_SVG_NOT_WELL_FORMED');
  }
  return parseSvgDimensions(source);
}

function validateManifestShape(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      manifest.schema !== GAME_ASSET_MANIFEST_SCHEMA ||
      !manifest.style || typeof manifest.style !== 'object' ||
      !Array.isArray(manifest.assets) || manifest.assets.length < 1 ||
      manifest.assets.length > MAX_ASSETS) fail('GAME_ASSET_MANIFEST_SHAPE_INVALID');
  const style = manifest.style;
  if (typeof style.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(style.id) ||
      typeof style.description !== 'string' || !style.description.trim() ||
      style.description.length > 1200 || !Array.isArray(style.palette) ||
      style.palette.length < 3 || style.palette.length > 12 ||
      style.palette.some(color => typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))) {
    fail('GAME_ASSET_STYLE_CONTRACT_INVALID');
  }
  const ids = new Set();
  const paths = new Set();
  for (const asset of manifest.assets) {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset) ||
        typeof asset.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(asset.id) ||
        ids.has(asset.id) || !SAFE_KINDS.has(asset.kind) ||
        typeof asset.role !== 'string' || !asset.role.trim() || asset.role.length > 180 ||
        !safeAssetPath(asset.path) || paths.has(asset.path) ||
        asset.format !== 'svg' || !isHash(asset.sha256) ||
        !Number.isSafeInteger(asset.width) || !Number.isSafeInteger(asset.height) ||
        asset.width < 1 || asset.height < 1 || asset.width > 4096 || asset.height > 4096) {
      fail('GAME_ASSET_ENTRY_INVALID');
    }
    if (asset.styleId !== undefined && asset.styleId !== style.id) fail('GAME_ASSET_STYLE_MISMATCH');
    ids.add(asset.id);
    paths.add(asset.path);
    const frames = asset.frames ?? 1;
    if (!Number.isSafeInteger(frames) || frames < 1 || frames > 64) fail('GAME_ASSET_FRAME_COUNT_INVALID');
    if (frames > 1) {
      const layout = asset.frameLayout;
      if (!layout || !Number.isSafeInteger(layout.columns) || !Number.isSafeInteger(layout.rows) ||
          layout.columns < 1 || layout.rows < 1 || layout.columns * layout.rows !== frames ||
          asset.width % layout.columns !== 0 || asset.height % layout.rows !== 0) {
        fail('GAME_ASSET_FRAME_LAYOUT_INVALID');
      }
    }
    if (asset.animations !== undefined) {
      if (!asset.animations || typeof asset.animations !== 'object' || Array.isArray(asset.animations)) {
        fail('GAME_ASSET_ANIMATION_MAP_INVALID');
      }
      for (const [name, frameList] of Object.entries(asset.animations)) {
        if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || !Array.isArray(frameList) ||
            frameList.length < 1 || frameList.length > 64 ||
            frameList.some(frame => !Number.isSafeInteger(frame) || frame < 0 || frame >= frames)) {
          fail('GAME_ASSET_ANIMATION_FRAMES_INVALID');
        }
      }
    }
  }
  return { ids, paths };
}

/**
 * Validates the project's own asset manifest against immutable workspace file hashes.
 * This is source integrity and SVG-safety validation, not aesthetic or runtime proof.
 */
export async function validateGameAssetManifest({ files = [], readFile } = {}) {
  if (!Array.isArray(files) || typeof readFile !== 'function') fail('GAME_ASSET_VALIDATOR_INPUT_INVALID');
  const inventory = new Map(files.filter(file => typeof file?.path === 'string').map(file => [file.path, file]));
  if (!inventory.has(GAME_ASSET_MANIFEST_PATH)) {
    return {
      schema: 'nyaninja/game-asset-validation/v1',
      status: 'not_run',
      verification: 'not_run',
      reason: 'ASSET_MANIFEST_NOT_FOUND',
      manifestPath: GAME_ASSET_MANIFEST_PATH,
      assetCount: 0,
      assets: [],
      errors: []
    };
  }

  let manifestFile;
  let manifest;
  try {
    manifestFile = await readCompleteText(readFile, GAME_ASSET_MANIFEST_PATH, MAX_MANIFEST_CHARS);
    if (!manifestFile) fail('GAME_ASSET_MANIFEST_UNREADABLE');
    if (!isHash(manifestFile.sha256) || sha256(manifestFile.content) !== manifestFile.sha256) {
      fail('GAME_ASSET_MANIFEST_HASH_MISMATCH');
    }
    manifest = JSON.parse(manifestFile.content);
    validateManifestShape(manifest);
  } catch (error) {
    return {
      schema: 'nyaninja/game-asset-validation/v1',
      status: 'failed',
      verification: 'source_integrity_only',
      manifestPath: GAME_ASSET_MANIFEST_PATH,
      manifestSha256: manifestFile?.sha256 ?? null,
      assetCount: 0,
      assets: [],
      errors: [{ code: /^[A-Z0-9_:-]{1,100}$/.test(String(error?.message ?? '')) ? error.message : 'GAME_ASSET_MANIFEST_INVALID' }]
    };
  }

  const errors = [];
  const results = [];
  for (const asset of manifest.assets) {
    const result = { id: asset.id, kind: asset.kind, path: asset.path, status: 'passed', sha256: asset.sha256 };
    try {
      if (!inventory.has(asset.path)) fail('GAME_ASSET_FILE_NOT_IN_WORKSPACE');
      const file = await readCompleteText(readFile, asset.path, MAX_SVG_BYTES);
      if (!file) fail('GAME_ASSET_FILE_UNREADABLE');
      const bytes = new TextEncoder().encode(file.content).byteLength;
      if (file.size !== null && file.size !== undefined && file.size !== bytes) fail('GAME_ASSET_FILE_SIZE_MISMATCH');
      if (!isHash(file.sha256) || file.sha256 !== asset.sha256 || sha256(file.content) !== asset.sha256) {
        fail('GAME_ASSET_HASH_MISMATCH');
      }
      const dimensions = validateSvg(file.content);
      if (dimensions.width !== asset.width || dimensions.height !== asset.height) {
        fail('GAME_ASSET_DIMENSION_MISMATCH');
      }
      result.bytes = bytes;
      result.dimensions = { width: dimensions.width, height: dimensions.height };
      result.frames = asset.frames ?? 1;
    } catch (error) {
      result.status = 'failed';
      result.error = /^[A-Z0-9_:-]{1,100}$/.test(String(error?.message ?? '')) ? error.message : 'GAME_ASSET_VALIDATION_FAILED';
      errors.push({ assetId: asset.id, path: asset.path, code: result.error });
    }
    results.push(result);
  }

  return {
    schema: 'nyaninja/game-asset-validation/v1',
    status: errors.length ? 'failed' : 'passed',
    verification: 'source_integrity_only',
    manifestPath: GAME_ASSET_MANIFEST_PATH,
    manifestSha256: manifestFile.sha256,
    styleId: manifest.style.id,
    palette: manifest.style.palette,
    assetCount: results.length,
    passedCount: results.filter(asset => asset.status === 'passed').length,
    failedCount: errors.length,
    assets: results,
    errors: errors.slice(0, 40),
    limitations: [
      'This validates manifest binding, file hashes, dimensions and a restricted static SVG subset.',
      'It does not judge visual quality, animation timing, browser rendering, gameplay integration or aesthetic consistency.',
      'Binary PNG, WebP, audio and 3D asset ingestion is not supported by the current text-only project workspace.'
    ]
  };
}
