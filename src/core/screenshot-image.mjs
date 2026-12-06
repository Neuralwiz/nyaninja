import { Buffer } from 'node:buffer';

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const SIGNATURES = Object.freeze({
  'image/jpeg': bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  'image/png': bytes => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
  'image/webp': bytes => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'
});

// Why a screenshot cannot be shown to the model, or null when it is a decodable image.
// The provider rejects the whole request on one undecodable image, so this is checked before sending.
export function screenshotIssue(shot, maxLength = 3_000_000) {
  if (shot?.type !== 'browser_screenshot') return 'SCREENSHOT_MISSING';
  const check = SIGNATURES[shot.mediaType];
  if (!check) return 'SCREENSHOT_MEDIA_TYPE_UNSUPPORTED';
  const data = shot.data;
  if (typeof data !== 'string' || data.length === 0) return 'SCREENSHOT_EMPTY';
  if (data.length > maxLength) return 'SCREENSHOT_TOO_LARGE';
  if (!BASE64.test(data)) return 'SCREENSHOT_NOT_BASE64';
  if (data.length % 4 !== 0) return 'SCREENSHOT_BASE64_TRUNCATED:' + data.length;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length < 64) return 'SCREENSHOT_TOO_SMALL:' + bytes.length;
  if (!check(bytes)) return 'SCREENSHOT_SIGNATURE_MISMATCH:' + bytes.subarray(0, 4).toString('hex');
  return null;
}

export function screenshotDataUrl(shot, maxLength) {
  return screenshotIssue(shot, maxLength) ? null : 'data:' + shot.mediaType + ';base64,' + shot.data;
}

// Browser Run's code tool redacts base64 inside structured results and caps them at ~24k chars;
// only a result that *is* a screenshot passes through intact. So screenshots are their own call
// against the persistent active page, after the inspection program has run.
export const ACTIVE_PAGE_SCREENSHOT_CODE = `async () => {
  const shot = await browser.cdp({ method: 'Page.captureScreenshot', params: { format: 'jpeg', quality: 60, fromSurface: true, captureBeyondViewport: false }, sessionId: 'active', timeoutMs: 15000 });
  const data = shot?.data ?? shot?.result?.data;
  return { type: 'browser_screenshot', mediaType: 'image/jpeg', data: typeof data === 'string' ? data : '' };
}`;

export async function captureActivePageScreenshot(runBrowser) {
  try {
    const run = await runBrowser(ACTIVE_PAGE_SCREENSHOT_CODE);
    const shot = run?.status === 'completed' ? run.result : null;
    return screenshotIssue(shot, 1_000_000) ? null : shot;
  } catch { return null; }
}
