import { Buffer } from 'node:buffer';
import { decodeRaster } from './game-asset-raster-tools.mjs';

const magenta = (r, g, b) => r >= 170 && g <= 130 && b >= 170 && Math.min(r, b) - g >= 70;

/** Magenta coverage of one decoded gameplay frame. JPEG keying shifts the pure #FF00FF matte, so the gate is wider than asset inspection. */
export function magentaCoverage(image) {
  const { width, height, data } = image ?? {};
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
    return { ratio: 0, samples: 0 };
  }
  const stride = Math.max(1, Math.floor((width + height) / 480));
  let magentaPixels = 0, samples = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const i = (y * width + x) * 4;
      samples++;
      if (data[i + 3] > 24 && magenta(data[i], data[i + 1], data[i + 2])) magentaPixels++;
    }
  }
  return { ratio: samples ? Number((magentaPixels / samples).toFixed(4)) : 0, samples };
}

/**
 * Deterministic inspection of the frames the playtest actually captured.
 * Missing or undecodable frames stay not_run. A visible magenta field fails.
 */
export async function inspectRenderedFrames(frames = []) {
  const findings = [];
  const selected = (Array.isArray(frames) ? frames : []).slice(0, 14);
  let decoded = 0;
  for (const frame of selected) {
    if (typeof frame?.data !== 'string' || !frame.data) {
      findings.push({ label: typeof frame?.label === 'string' ? frame.label.slice(0, 32) : 'frame', issue: 'FRAME_UNREADABLE' });
      continue;
    }
    try {
      const image = await decodeRaster(Buffer.from(frame.data, 'base64'));
      const coverage = magentaCoverage(image);
      if (!coverage.samples) throw new Error('FRAME_UNREADABLE');
      decoded++;
      // A completely uniform decoded frame is not evidence of visible gameplay.
      const pixels = image.data;
      let uniform = true, visiblePixels = 0;
      const low = [255,255,255], high = [0,0,0];
      // Invisible RGB noise cannot make a blank transparent canvas count as gameplay.
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] !== pixels[0] || pixels[i+1] !== pixels[1] || pixels[i+2] !== pixels[2] || pixels[i+3] !== pixels[3]) uniform = false;
        if (pixels[i + 3] > 24) visiblePixels++;
        for (let c = 0; c < 3; c++) {
          low[c] = Math.min(low[c], pixels[i+c]);
          high[c] = Math.max(high[c], pixels[i+c]);
        }
      }
      const label = typeof frame.label === 'string' ? frame.label.slice(0,32) : 'frame';
      const channelRange = Math.max(...high.map((value,c) => value-low[c]));
      if (visiblePixels === 0) findings.push({ label, issue: 'FRAME_TRANSPARENT', width: image.width, height: image.height });
      if (!uniform && channelRange <= 8 && visiblePixels > 0) findings.push({ label, issue: 'FRAME_LOW_CONTRAST', channelRange });
      if (uniform) findings.push({ label, issue: 'FRAME_UNIFORM',
        width: image.width, height: image.height, rgba: Array.from(pixels.subarray(0, 4)) });
      if (coverage.ratio >= 0.08) {
        findings.push({
          label: typeof frame.label === 'string' ? frame.label.slice(0, 32) : 'frame',
          issue: 'MAGENTA_KEY_VISIBLE',
          ratio: coverage.ratio
        });
      }
    } catch {
      findings.push({
        label: typeof frame.label === 'string' ? frame.label.slice(0, 32) : 'frame',
        issue: 'FRAME_UNREADABLE'
      });
    }
  }
  const magenta = findings.filter(row => row.issue === 'MAGENTA_KEY_VISIBLE');
  const status = magenta.length ? 'failed'
    : decoded > 0 && decoded === selected.length && !findings.some(row => row.issue === 'FRAME_UNIFORM' || row.issue === 'FRAME_TRANSPARENT') ? 'checked' : 'not_run';
  return { status, framesRequested: selected.length, framesDecoded: decoded, findings: findings.slice(0, 8), magentaFrames: magenta.map(row => row.label) };
}
