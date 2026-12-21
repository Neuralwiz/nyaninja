/** Well-known static CDNs a sandboxed Studio preview may load. Network APIs stay blocked. */
export const PREVIEW_CDN_HOSTS = Object.freeze([
  'cdn.tailwindcss.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);

export const PREVIEW_CDN_ORIGINS = Object.freeze(PREVIEW_CDN_HOSTS.map(host => 'https://' + host));

const PREVIEW_CDN_URL = /^https:\/\/(?:cdn\.tailwindcss\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)(?:\/|$)/i;

export function isAllowedPreviewCdnUrl(value) {
  return typeof value === 'string' && PREVIEW_CDN_URL.test(value.trim());
}

export function previewCdnCspSources() {
  return PREVIEW_CDN_ORIGINS.join(' ');
}
