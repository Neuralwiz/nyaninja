import { createHash } from 'node:crypto';
import { decodeRaster } from './game-asset-raster-tools.mjs';
import { inspectRasterImage } from './game-asset-animation-sequence.mjs';

const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_ASSETS = 4;
const MAX_ASSET_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_PIXELS = 20_000_000;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = code => { throw new Error(code); };
const magenta = (r, g, b) => r >= 190 && g <= 110 && b >= 190 && Math.min(r, b) - g >= 110;
const distance = (r, g, b, color) => Math.hypot(r - color[0], g - color[1], b - color[2]);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : 0;
};

/**
 * Read-only pixel diagnostics for project-owned game assets. This deliberately
 * shares the existing R2 inventory and raster decoder; it creates no derivative,
 * invokes no provider and never changes asset metadata.
 */
export function inspectGameAssetPixels(image, { backgroundRgb = null } = {}) {
  const { width, height, data } = image ?? {};
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width * height > MAX_TOTAL_PIXELS ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
      data.length !== width * height * 4) fail('GAME_ASSET_PIXEL_BUFFER_INVALID');

  // Pixel contrast is a compositing property, not a property of the transparent
  // RGB channel. A PNG's invisible pixels can contain arbitrary values.
  // Never claim scene readability without an observed (or explicitly supplied)
  // background, and never infer it from fully transparent pixels.
  if (backgroundRgb !== null && (!Array.isArray(backgroundRgb) ||
      backgroundRgb.length !== 3 ||
      backgroundRgb.some(channel => !Number.isInteger(channel) || channel < 0 || channel > 255))) {
    fail('GAME_ASSET_BACKGROUND_RGB_INVALID');
  }
  const total = width * height;
  const stride = Math.max(1, Math.floor((width + height) / 600));
  const border = [[], [], []];
  let magentaPixels = 0;
  let transparent = 0;
  let partial = 0;
  let opaque = 0;
  let alphaPresent = false;

  const sampleBorder = (x, y) => {
    const i = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel++) border[channel].push(data[i + channel]);
  };
  for (let x = 0; x < width; x += stride) {
    sampleBorder(x, 0);
    if (height > 1) sampleBorder(x, height - 1);
  }
  for (let y = stride; y < height - 1; y += stride) {
    sampleBorder(0, y);
    if (width > 1) sampleBorder(width - 1, y);
  }
  const borderColor = border.map(median);
  let uniformBorderSamples = 0;
  let opaqueBorderSamples = 0;
  let magentaBorderSamples = 0;
  const borderPixel = (x, y) => {
    const i = (y * width + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (data[i + 3] <= 8) return;
    opaqueBorderSamples++;
    if (distance(r, g, b, borderColor) <= 28) uniformBorderSamples++;
    if (magenta(r, g, b)) magentaBorderSamples++;
  };
  for (let x = 0; x < width; x += stride) {
    borderPixel(x, 0);
    if (height > 1) borderPixel(x, height - 1);
  }
  for (let y = stride; y < height - 1; y += stride) {
    borderPixel(0, y);
    if (width > 1) borderPixel(width - 1, y);
  }

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 250) alphaPresent = true;
    if (alpha <= 8) transparent++;
    else if (alpha < 247) partial++;
    else opaque++;
    if (magenta(data[i], data[i + 1], data[i + 2])) magentaPixels++;
  }

  const transparentRatio = Number((transparent / total).toFixed(4));
  let minX = width, minY = height, maxX = -1, maxY = -1, visiblePixels = 0;
  const alphaBased = transparentRatio >= 0.01;
  const threshold = alphaBased ? 16 : 32;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const visible = alphaBased
        ? data[i + 3] > threshold
        : distance(data[i], data[i + 1], data[i + 2], borderColor) > threshold;
      if (!visible) continue;
      visiblePixels++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const bounds = maxX < 0 ? null : {
    x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1
  };
  const boundsAreaRatio = bounds ? Number(((bounds.width * bounds.height) / total).toFixed(4)) : 0;
  const magentaRatio = Number((magentaPixels / total).toFixed(4));
  const magentaBorderRatio = Number((magentaBorderSamples / Math.max(1, opaqueBorderSamples)).toFixed(4));
  const uniformBorderRatio = Number((uniformBorderSamples / Math.max(1, opaqueBorderSamples)).toFixed(4));
  const luminance = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const backgroundLuminance = backgroundRgb === null ? null : luminance(...backgroundRgb);
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  let edgeContrast = 0, edgeSamples = 0, bleed = 0, semiEdges = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const alpha = data[i + 3];
      if (alpha <= 16) continue;
      let edge = false;
      for (const [dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = (ny * width + nx) * 4;
        if (data[ni + 3] <= 16) {
          if (backgroundLuminance !== null) {
            // Compare the visible, alpha-composited edge against its actual
            // declared background. Never sample RGB from invisible neighbors.
            edgeContrast += Math.abs(luminance(data[i], data[i + 1], data[i + 2]) -
              backgroundLuminance) * (alpha / 255);
            edgeSamples++;
          }
          edge = true;
        }
      }
      if (edge && alpha < 250) {
        semiEdges++;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if ((g > r * 1.25 && g > b * 1.25) || (r > g * 1.25 && b > g * 1.25)) bleed++;
      }
    }
  }
  const readability = {
    edgeContrastScore: edgeSamples ? Number((edgeContrast / edgeSamples).toFixed(4)) : null,
    edgeContrastStatus: edgeSamples ? 'measured_against_supplied_background' : 'not_run',
    chromaKeyBleedScore: semiEdges ? Number((bleed / semiEdges).toFixed(4)) : 0,
    boundingBoxUtilization: boundsAreaRatio
  };
  const issues = [];
  if (!bounds) issues.push('NO_VISIBLE_PIXELS');
  if (transparentRatio < 0.02 && magentaBorderRatio >= 0.6) issues.push('MAGENTA_KEY_BACKGROUND_REMAINS');
  else if (transparentRatio < 0.02 && uniformBorderRatio >= 0.92) issues.push('OPAQUE_UNIFORM_BORDER_BACKGROUND');
  if (bounds && (bounds.x === 0 || bounds.y === 0 || bounds.x + bounds.width >= width || bounds.y + bounds.height >= height)) {
    issues.push('SUBJECT_TOUCHES_FRAME_EDGE');
  }
  if (alphaBased && readability.chromaKeyBleedScore > 0.12) issues.push('CHROMA_KEY_BLEED');
  if (alphaBased && edgeSamples > 0 && readability.edgeContrastScore < 0.35) issues.push('EDGE_CONTRAST_LOW');
  if (bounds && boundsAreaRatio < 0.08) issues.push('BOUNDS_UNDERFILLED');
  return {
    dimensions: { width, height, aspectRatio: Number((width / height).toFixed(4)) },
    alpha: {
      present: alphaPresent,
      transparentRatio,
      partialRatio: Number((partial / total).toFixed(4)),
      opaqueRatio: Number((opaque / total).toFixed(4))
    },
    background: {
      estimatedBorderRgb: borderColor,
      uniformBorderRatio,
      magentaPixelRatio: magentaRatio,
      magentaBorderRatio
    },
    visibleBounds: bounds,
    visiblePixelRatio: Number((visiblePixels / total).toFixed(4)),
    boundsAreaRatio,
    boundsMethod: alphaBased ? 'alpha-channel' : 'border-colour-distance-heuristic',
    readability,
    issues,
    diagnosis: diagnoseGameAssetVisual({ issues, readability, alphaBased }),
    limitations: alphaBased
      ? ['Bounds use alpha only; semantic foot contact and intended world scale are not inferred.',
        ...(backgroundLuminance === null
          ? ['Scene contrast is not measured without a trusted rendered background. Transparent-pixel RGB is ignored.']
          : ['Edge contrast is measured against supplied RGB, not against an independently rendered game frame.'])]
      : ['Opaque-image bounds are a border-colour heuristic; busy backgrounds can make bounds inconclusive.']
  };
}

/**
 * Choose the cheapest repair from pixel evidence. Paid regeneration stays last:
 * a leftover matte, bleed, framing or contrast defect is not proof that a new
 * image is required. Runtime scale, camera and scene contrast stay not_run here.
 */
export function diagnoseGameAssetVisual({ issues = [], readability = null, alphaBased = false } = {}) {
  const found = Array.isArray(issues) ? issues : [];
  if (found.includes('NO_VISIBLE_PIXELS')) {
    return {
      cause: 'empty_asset', cheapestAction: 'replace_or_regenerate_after_hash_check',
      paidGeneration: 'last_resort', runtimeScale: 'not_run', sceneContrast: 'not_run'
    };
  }
  if (found.includes('MAGENTA_KEY_BACKGROUND_REMAINS') || found.includes('OPAQUE_UNIFORM_BORDER_BACKGROUND')) {
    return {
      cause: 'matte', cheapestAction: 'game_asset_process:cutout',
      paidGeneration: false, runtimeScale: 'not_run', sceneContrast: 'not_run'
    };
  }
  if (found.includes('CHROMA_KEY_BLEED')) {
    return {
      cause: 'chroma_bleed', cheapestAction: 'game_asset_process:cutout',
      paidGeneration: false, runtimeScale: 'not_run', sceneContrast: 'not_run'
    };
  }
  if (found.includes('SUBJECT_TOUCHES_FRAME_EDGE') || found.includes('BOUNDS_UNDERFILLED')) {
    return {
      cause: 'framing', cheapestAction: 'game_asset_process:trim',
      paidGeneration: false, runtimeScale: 'not_run', sceneContrast: 'not_run'
    };
  }
  if (found.includes('EDGE_CONTRAST_LOW')) {
    return {
      cause: 'asset_contrast', cheapestAction: 'game_asset_process:outline',
      paidGeneration: false, runtimeScale: 'not_run', sceneContrast: 'not_run'
    };
  }
  return {
    cause: alphaBased ? 'pixels_clean' : 'pixels_inconclusive',
    cheapestAction: 'check_runtime_scale_camera_contrast_or_binding',
    paidGeneration: false,
    runtimeScale: 'not_run',
    sceneContrast: 'not_run',
    readability: readability ?? null
  };
}

export function createGameAssetInspectionTool({ projectCoordinator, bucket, projectId } = {}) {
  if (typeof projectId !== 'string' || !projectId ||
      typeof projectCoordinator?.getProjectAsset !== 'function' ||
      typeof bucket?.get !== 'function') fail('GAME_ASSET_INSPECT_ADAPTERS_REQUIRED');

  return {
    name: 'game_asset_inspect',
    description: 'Read-only inspection of up to four existing project-owned PNG/JPEG game assets. Verifies R2 bytes against the exact asset SHA-256, then reports pixel dimensions, alpha coverage, estimated border colour, remaining magenta/chroma coverage, visible bounds, edge contrast, chroma bleed and a cheapest-repair diagnosis. No files are written and no image provider is called. Use before deciding whether to reuse, process, edit or replace an existing asset; WebP/AVIF are reported unsupported rather than guessed.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: {
      type: 'object',
      properties: {
        assets: {
          type: 'array', minItems: 1, maxItems: MAX_ASSETS,
          items: {
            type: 'object',
            properties: {
              assetId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' },
              expectedSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
            },
            required: ['assetId', 'expectedSha256'],
            additionalProperties: false
          }
        }
      },
      required: ['assets'],
      additionalProperties: false
    },
    execute: async ({ assets } = {}) => {
      if (!Array.isArray(assets) || assets.length < 1 || assets.length > MAX_ASSETS ||
          assets.some(row => !ID.test(row?.assetId ?? '') || !HASH.test(row?.expectedSha256 ?? '')) ||
          new Set(assets.map(row => row.assetId)).size !== assets.length) {
        fail('GAME_ASSET_INSPECT_INPUT_INVALID');
      }
      let totalBytes = 0;
      let totalPixels = 0;
      const results = [];
      for (const request of assets) {
        const source = await projectCoordinator.getProjectAsset({ projectId, assetId: request.assetId });
        if (!source || source.sha256 !== request.expectedSha256) fail('GAME_ASSET_INSPECT_CAS_CONFLICT');
        if (source.scope === 'product' || !source.binding ||
            typeof source.binding.gameObjectId !== 'string' || !HASH.test(source.sha256 ?? '') ||
            !Number.isSafeInteger(source.size) || source.size < 1 || source.size > MAX_ASSET_BYTES ||
            typeof source.objectKey !== 'string') fail('GAME_ASSET_INSPECT_SOURCE_INVALID');

        totalBytes += source.size;
        if (totalBytes > MAX_TOTAL_BYTES) fail('GAME_ASSET_INSPECT_TOTAL_BYTE_BUDGET_EXCEEDED');
        const object = await bucket.get(source.objectKey);
        if (!object || object.size !== source.size ||
            object.customMetadata?.sha256 !== source.sha256 ||
            object.customMetadata?.projectId !== projectId) fail('PROJECT_ASSET_OBJECT_INTEGRITY_FAILED');
        const bytes = new Uint8Array(await object.arrayBuffer());
        if (bytes.byteLength !== source.size || sha256(bytes) !== source.sha256) fail('PROJECT_ASSET_HASH_MISMATCH');
        if (!['image/png', 'image/jpeg'].includes(source.contentType)) {
          results.push({
            assetId: source.assetId, sha256: source.sha256, path: source.path,
            status: 'unsupported', contentType: source.contentType,
            reason: 'GAME_ASSET_INSPECT_FORMAT_UNSUPPORTED',
            integrity: 'r2_sha256_verified'
          });
          continue;
        }
        const dimensions = inspectRasterImage(bytes, source.contentType);
        totalPixels += dimensions.width * dimensions.height;
        if (totalPixels > MAX_TOTAL_PIXELS) fail('GAME_ASSET_INSPECT_PIXEL_BUDGET_EXCEEDED');
        const pixels = await decodeRaster(bytes);
        if (pixels.width !== dimensions.width || pixels.height !== dimensions.height) fail('GAME_ASSET_INSPECT_DIMENSION_MISMATCH');
        results.push({
          assetId: source.assetId, sha256: source.sha256, path: source.path,
          kind: source.kind, role: source.role, binding: source.binding,
          contentType: source.contentType, size: source.size,
          status: 'inspected', ...inspectGameAssetPixels(pixels)
        });
      }
      return {
        schema: 'nyaninja/game-asset-inspection/v1',
        status: results.every(row => row.status === 'inspected') ? 'inspected'
          : results.some(row => row.status === 'inspected') ? 'partial' : 'unsupported',
        inspected: results.filter(row => row.status === 'inspected').length,
        unsupported: results.filter(row => row.status === 'unsupported').length,
        assets: results,
        nextStep: 'Use these measurements with the actual game binding and rendered browser evidence. Follow each asset diagnosis: cutout, trim or outline before any paid image call. If pixels are clean, check runtime scale, pivot, camera, lighting and scene contrast before regenerating. Do not call a paid image tool merely to remove a flat background or correct dimensions.'
      };
    }
  };
}
