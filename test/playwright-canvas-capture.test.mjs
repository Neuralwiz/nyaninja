import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeTriggeredCaptureBuffer } from '../src/reality/runtime-capture.mjs';
import { createPlaywrightCanvasCaptureAdapter } from '../src/adapters/game/playwright-canvas-capture.mjs';

function fakePage(width = 4, height = 4) {
  const data = Buffer.alloc(width * height * 4, 127);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return {
    evaluate: async (_fn, args) => ({
      width, height, selector: args.selector,
      rgbaBase64: data.toString('base64')
    })
  };
}

const telemetry = (tick, timestampMs) => ({
  tick, timestampMs,
  player: { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  renderer: { fps: 60 }
});

test('Playwright canvas adapter reads backing-store RGBA and pushes it into the tick-bound capture ring', async () => {
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 8, preRollMs: 0, postRollMs: 0,
    maxFrameBytes: 1024, maxRetainedBytes: 4096
  });
  const adapter = createPlaywrightCanvasCaptureAdapter({
    page: fakePage(), selector: '#arena', captureBuffer: buffer
  });
  const frame = await adapter.readFrame({ tick: 0, timestampMs: 0 });
  assert.equal(frame.width, 4);
  assert.equal(frame.height, 4);
  assert.equal(frame.data.byteLength, 64);
  assert.equal(frame.tick, 0);
  const result = await adapter.sample({
    tick: 0, timestampMs: 0, telemetry: telemetry(0, 0)
  });
  assert.equal(result.accepted, true);
  assert.equal(buffer.stats.bufferedFrames, 1);
});

test('Playwright adapter rejects invalid configuration, clocks and malformed frame payloads', async () => {
  assert.throws(() => createPlaywrightCanvasCaptureAdapter({}), /PLAYWRIGHT_CAPTURE_ADAPTER_CONFIG_INVALID/);
  const buffer = createRuntimeTriggeredCaptureBuffer({ capacity: 8, preRollMs: 0, postRollMs: 0 });
  const adapter = createPlaywrightCanvasCaptureAdapter({
    page: { evaluate: async () => ({ width: 4, height: 4, rgbaBase64: 'AA==' }) },
    captureBuffer: buffer
  });
  await assert.rejects(adapter.readFrame({ tick: -1, timestampMs: 0 }), /PLAYWRIGHT_CAPTURE_CLOCK_INVALID/);
  await assert.rejects(adapter.readFrame({ tick: 0, timestampMs: 0 }), /PLAYWRIGHT_CAPTURE_FRAME_LENGTH_INVALID/);
});
