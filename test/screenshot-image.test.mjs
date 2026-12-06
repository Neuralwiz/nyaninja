import test from 'node:test';
import assert from 'node:assert/strict';
import { screenshotIssue, screenshotDataUrl } from '../src/core/screenshot-image.mjs';

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(96, 7)]).toString('base64');

test('a decodable JPEG becomes a data URL', () => {
  assert.equal(screenshotIssue({ type: 'browser_screenshot', mediaType: 'image/jpeg', data: jpeg }), null);
  assert.equal(screenshotDataUrl({ type: 'browser_screenshot', mediaType: 'image/jpeg', data: jpeg }), 'data:image/jpeg;base64,' + jpeg);
});

test('undecodable screenshots are named instead of sent to the provider', () => {
  const shot = data => ({ type: 'browser_screenshot', mediaType: 'image/jpeg', data });
  assert.match(screenshotIssue(shot(jpeg.slice(0, -1))), /^SCREENSHOT_BASE64_TRUNCATED/);
  assert.match(screenshotIssue(shot(Buffer.alloc(96, 1).toString('base64'))), /^SCREENSHOT_SIGNATURE_MISMATCH/);
  assert.equal(screenshotIssue(shot('')), 'SCREENSHOT_EMPTY');
  assert.equal(screenshotIssue(shot('@@@@')), 'SCREENSHOT_NOT_BASE64');
  assert.equal(screenshotDataUrl(shot('AAAA')), null);
});
