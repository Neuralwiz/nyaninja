/**
 * Host-side Playwright adapter for same-tick 2D canvas capture.
 * It reads the canvas backing store, not a separately timed page screenshot.
 * WebGL canvases require an engine-specific readback adapter.
 */
export function createPlaywrightCanvasCaptureAdapter({ page, selector = 'canvas', captureBuffer } = {}) {
  if (!page || typeof page.evaluate !== 'function' ||
      typeof selector !== 'string' || !selector.trim() ||
      !captureBuffer || typeof captureBuffer.push !== 'function') {
    throw new Error('PLAYWRIGHT_CAPTURE_ADAPTER_CONFIG_INVALID');
  }

  async function readFrame({ tick, timestampMs } = {}) {
    if (!Number.isSafeInteger(tick) || tick < 0 || !Number.isFinite(timestampMs)) {
      throw new Error('PLAYWRIGHT_CAPTURE_CLOCK_INVALID');
    }
    const result = await page.evaluate(({ selector: target }) => {
      const canvas = document.querySelector(target);
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('PLAYWRIGHT_CAPTURE_CANVAS_MISSING');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('PLAYWRIGHT_CAPTURE_2D_CONTEXT_REQUIRED');
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const bytes = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x4000) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x4000, bytes.length)));
      }
      return { width: canvas.width, height: canvas.height, rgbaBase64: btoa(binary) };
    }, { selector });
    if (!result || !Number.isInteger(result.width) || !Number.isInteger(result.height) ||
        typeof result.rgbaBase64 !== 'string') {
      throw new Error('PLAYWRIGHT_CAPTURE_FRAME_INVALID');
    }
    const data = Buffer.from(result.rgbaBase64, 'base64');
    if (data.byteLength !== result.width * result.height * 4) {
      throw new Error('PLAYWRIGHT_CAPTURE_FRAME_LENGTH_INVALID');
    }
    return Object.freeze({
      tick, timestampMs, width: result.width, height: result.height,
      data: new Uint8ClampedArray(data)
    });
  }

  return Object.freeze({
    async sample({ tick, timestampMs, telemetry, inputEvents = [] } = {}) {
      const frame = await readFrame({ tick, timestampMs });
      const result = captureBuffer.push({ tick, timestampMs, frame, telemetry, inputEvents });
      return Object.freeze({ ...result, frame });
    },
    readFrame
  });
}
