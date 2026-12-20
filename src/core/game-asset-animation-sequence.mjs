import { decodeRaster } from './game-asset-raster-tools.mjs';

const fail = code => { throw new Error(code); };
const hashPattern = /^[a-f0-9]{64}$/;

function readU24LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function jpegDimensions(bytes) {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) { offset += 1; continue; }
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
      if (length < 7) break;
      return { width: (bytes[offset + 5] << 8) | bytes[offset + 6], height: (bytes[offset + 3] << 8) | bytes[offset + 4] };
    }
    offset += length;
  }
  fail('GAME_ASSET_IMAGE_DIMENSIONS_UNREADABLE');
}

export function inspectRasterImage(bytes, contentType) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12 || bytes.byteLength > 4 * 1024 * 1024) {
    fail('GAME_ASSET_IMAGE_BYTES_INVALID');
  }
  let dimensions;
  if (contentType === 'image/png') {
    const signature = [137,80,78,71,13,10,26,10];
    if (!signature.every((value,index) => bytes[index] === value) ||
        String.fromCharCode(...bytes.slice(12,16)) !== 'IHDR') fail('GAME_ASSET_IMAGE_SIGNATURE_INVALID');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    dimensions = { width: view.getUint32(16), height: view.getUint32(20) };
  } else if (contentType === 'image/jpeg') {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) fail('GAME_ASSET_IMAGE_SIGNATURE_INVALID');
    dimensions = jpegDimensions(bytes);
  } else if (contentType === 'image/webp') {
    if (String.fromCharCode(...bytes.slice(0,4)) !== 'RIFF' ||
        String.fromCharCode(...bytes.slice(8,12)) !== 'WEBP') fail('GAME_ASSET_IMAGE_SIGNATURE_INVALID');
    const chunk = String.fromCharCode(...bytes.slice(12,16));
    if (chunk === 'VP8X' && bytes.length >= 30) {
      dimensions = { width: readU24LE(bytes,24) + 1, height: readU24LE(bytes,27) + 1 };
    } else if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      dimensions = {
        width: 1 + bytes[21] + ((bytes[22] & 0x3f) << 8),
        height: 1 + (bytes[22] >> 6) + (bytes[23] << 2) + ((bytes[24] & 0x0f) << 10)
      };
    } else if (chunk === 'VP8 ' && bytes.length >= 30) {
      dimensions = { width: ((bytes[26] | (bytes[27] << 8)) & 0x3fff), height: ((bytes[28] | (bytes[29] << 8)) & 0x3fff) };
    } else fail('GAME_ASSET_IMAGE_DIMENSIONS_UNREADABLE');
  } else fail('GAME_ASSET_IMAGE_FORMAT_UNSUPPORTED');

  if (!Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height) ||
      dimensions.width < 1 || dimensions.height < 1 || dimensions.width > 8192 || dimensions.height > 8192) {
    fail('GAME_ASSET_IMAGE_DIMENSIONS_INVALID');
  }
  return dimensions;
}

export function buildGameAssetAnimationSequence({ assets, fps = 8, loop = true, name = 'idle', pivot } = {}) {
  if (!Array.isArray(assets) || assets.length < 2 || assets.length > 64) fail('GAME_ASSET_SEQUENCE_FRAME_COUNT_INVALID');
  if (!Number.isSafeInteger(fps) || fps < 1 || fps > 24) fail('GAME_ASSET_SEQUENCE_FPS_INVALID');
  if (typeof loop !== 'boolean') fail('GAME_ASSET_SEQUENCE_LOOP_INVALID');
  if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(name)) fail('GAME_ASSET_SEQUENCE_NAME_INVALID');
  if (pivot !== undefined && (!pivot || typeof pivot !== 'object' || Array.isArray(pivot) ||
      !Number.isFinite(pivot.x) || !Number.isFinite(pivot.y) ||
      pivot.x < 0 || pivot.x > 1 || pivot.y < 0 || pivot.y > 1)) {
    fail('GAME_ASSET_SEQUENCE_PIVOT_INVALID');
  }
  const seen = new Set();
  const frames = assets.map((asset, index) => {
    if (!asset || typeof asset.assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(asset.assetId) ||
        !hashPattern.test(asset.sha256 ?? '') || !hashPattern.test(asset.expectedSha256 ?? '') ||
        asset.sha256 !== asset.expectedSha256 ||
        typeof asset.path !== 'string' || !asset.path.startsWith('public/assets/') ||
        !/^public\/assets\/[A-Za-z0-9._/-]+$/.test(asset.path) ||
        asset.path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
        !['image/png','image/jpeg','image/webp'].includes(asset.contentType) ||
        !asset.dimensions || !Number.isSafeInteger(asset.dimensions.width) || !Number.isSafeInteger(asset.dimensions.height)) {
      fail('GAME_ASSET_SEQUENCE_FRAME_INVALID');
    }
    if (seen.has(asset.assetId) || seen.has(asset.path)) fail('GAME_ASSET_SEQUENCE_DUPLICATE_FRAME');
    seen.add(asset.assetId); seen.add(asset.path);
    if (index > 0 && (asset.dimensions.width !== assets[0].dimensions.width ||
        asset.dimensions.height !== assets[0].dimensions.height)) {
      fail('GAME_ASSET_SEQUENCE_DIMENSIONS_MISMATCH');
    }
    return {
      index, assetId: asset.assetId, src: asset.path.replace(/^public\//, ''),
      sha256: asset.sha256, width: asset.dimensions.width, height: asset.dimensions.height
    };
  });
  return {
    schema: 'nyaninja/game-asset-animation-sequence/v1',
    name, fps, frameDurationMs: Math.round(1000 / fps), loop,
    ...(pivot === undefined ? {} : { pivot: { x: pivot.x, y: pivot.y } }),
    width: frames[0].width, height: frames[0].height,
    frameCount: frames.length, durationMs: Math.round(1000 / fps) * frames.length,
    frames
  };
}

function alphaMask(image) {
  const mask = new Uint8Array(image.width * image.height);
  let opaque = 0, sumX = 0, sumY = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3] === 0) continue;
      mask[y * image.width + x] = 1;
      opaque++;
      sumX += x;
      sumY += y;
    }
  }
  return {
    mask, opaque,
    centroid: opaque ? { x: sumX / opaque, y: sumY / opaque } : null
  };
}

function compareMasks(previous, next) {
  let changed = 0, union = 0, intersection = 0;
  for (let index = 0; index < previous.length; index++) {
    const left = previous[index], right = next[index];
    if (left || right) union++;
    if (left && right) intersection++;
    if (left !== right) changed++;
  }
  return {
    change: union ? changed / union : 0,
    overlap: union ? intersection / union : 0
  };
}

/**
 * Measure decoded PNG/JPEG frames after their hashes are already verified.
 * Frozen or empty sequences fail closed. WebP stays not_run because the
 * existing decoder does not read it. Measurements are not gameplay proof.
 */
export async function inspectAnimationSequenceMotion(frames) {
  if (!Array.isArray(frames) || frames.length < 2 || frames.length > 64) fail('GAME_ASSET_SEQUENCE_FRAME_COUNT_INVALID');
  if (frames.some(frame => frame?.contentType === 'image/webp')) {
    return {
      schema: 'nyaninja/game-asset-animation-motion/v1',
      status: 'not_run',
      reason: 'RASTER_WEBP_DECODE_UNSUPPORTED',
      frameCount: frames.length
    };
  }
  const decodeFrame = async (frame, index) => {
    if (!frame || !(frame.bytes instanceof Uint8Array)) fail('GAME_ASSET_SEQUENCE_FRAME_INVALID');
    let image;
    try { image = await decodeRaster(frame.bytes); }
    catch { fail('GAME_ASSET_SEQUENCE_FRAME_UNREADABLE'); }
    if (image.width !== frame.width || image.height !== frame.height) fail('GAME_ASSET_SEQUENCE_DIMENSIONS_MISMATCH');
    const stats = alphaMask(image);
    if (!stats.opaque) fail('GAME_ASSET_SEQUENCE_FRAME_EMPTY');
    return { index, image, ...stats };
  };
  const visibleChange = (previous, next) => {
    const length = previous.image.data.length;
    for (let offset = 0; offset < length; offset += 4) {
      const previousAlpha = previous.image.data[offset + 3];
      const nextAlpha = next.image.data[offset + 3];
      if (previousAlpha === 0 && nextAlpha === 0) continue;
      if (previousAlpha !== nextAlpha ||
          previous.image.data[offset] !== next.image.data[offset] ||
          previous.image.data[offset + 1] !== next.image.data[offset + 1] ||
          previous.image.data[offset + 2] !== next.image.data[offset + 2]) return true;
    }
    return false;
  };
  let previous = await decodeFrame(frames[0], 0);
  const measured = [{ index: 0, opaque: previous.opaque, centroid: previous.centroid }];
  let maxChange = 0, minChange = 1, minOverlap = 1, maxCentroidJump = 0, frozen = true;
  for (let index = 1; index < frames.length; index++) {
    const next = await decodeFrame(frames[index], index);
    const delta = compareMasks(previous.mask, next.mask);
    if (delta.change > 0 || visibleChange(previous, next)) frozen = false;
    maxChange = Math.max(maxChange, delta.change);
    minChange = Math.min(minChange, delta.change);
    minOverlap = Math.min(minOverlap, delta.overlap);
    const jump = Math.hypot(next.centroid.x - previous.centroid.x, next.centroid.y - previous.centroid.y);
    maxCentroidJump = Math.max(maxCentroidJump, jump);
    measured.push({ index, opaque: next.opaque, centroid: next.centroid });
    previous = next;
  }
  if (frozen) fail('GAME_ASSET_SEQUENCE_FROZEN');
  const round = value => Math.round(value * 1000) / 1000;
  return {
    schema: 'nyaninja/game-asset-animation-motion/v1',
    status: 'measured',
    frameCount: measured.length,
    frozen: false,
    maxChange: round(maxChange),
    minChange: round(minChange),
    minOverlap: round(minOverlap),
    maxCentroidJump: round(maxCentroidJump),
    frames: measured.map(frame => ({
      index: frame.index,
      opaque: frame.opaque,
      centroid: { x: round(frame.centroid.x), y: round(frame.centroid.y) }
    }))
  };
}
