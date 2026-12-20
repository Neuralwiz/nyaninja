const MAX_RESULTS = 4;
const CACHE_LIMIT = 24;

function plainText(value, max = 500) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function commonsUrl(value, allowedHosts) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * Read-only, attribution-aware image discovery using Wikimedia Commons.
 * Results are candidates for illustration, not evidence for factual claims.
 */
export function createWebImageSearchTool({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('WEB_IMAGE_SEARCH_FETCH_REQUIRED');
  const cache = new Map();
  const allowedHosts = new Set(['commons.wikimedia.org', 'upload.wikimedia.org']);

  return Object.freeze({
    name: 'search_images',
    observations: ['web.images'],
    description: 'Find relevant, reusable editorial images on Wikimedia Commons for an explanation or research answer. Returns HTTPS thumbnail URLs, the original Commons file page, license and attribution. Use only when a visual materially improves understanding; do not decorate every answer. Embed selected results with Markdown image syntax and cite the Commons file page and license. Images illustrate a topic; they do not prove factual claims.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['web.search'],
    effects: ['network.read'],
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 2, maxLength: 180 } },
      required: ['query'],
      additionalProperties: false
    },
    concurrency: 'parallel',
    execute: async ({ query }, context = {}) => {
      const normalized = String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
      if (normalized.length < 2) throw new Error('WEB_IMAGE_QUERY_INVALID');
      const key = normalized.toLocaleLowerCase('en');
      if (cache.has(key)) return { ...cache.get(key), cached: true };

      const endpoint = new URL('https://commons.wikimedia.org/w/api.php');
      endpoint.search = new URLSearchParams({
        action: 'query',
        format: 'json',
        origin: '*',
        generator: 'search',
        gsrsearch: 'filetype:bitmap ' + normalized,
        gsrnamespace: '6',
        gsrlimit: String(MAX_RESULTS),
        prop: 'imageinfo',
        iiprop: 'url|extmetadata',
        iiurlwidth: '1440'
      }).toString();

      const response = await fetchImpl(endpoint.href, {
        method: 'GET',
        signal: context.signal,
        headers: { accept: 'application/json', 'Api-User-Agent': 'NyaNinja/1.0 (visual research)' }
      });
      if (!response?.ok) throw new Error('WEB_IMAGE_SEARCH_UNAVAILABLE');
      const payload = await response.json();
      const pages = Object.values(payload?.query?.pages ?? {});
      const results = pages.map(page => {
        const info = page?.imageinfo?.[0] ?? {};
        const meta = info.extmetadata ?? {};
        const imageUrl = commonsUrl(info.thumburl, allowedHosts);
        const pageUrl = commonsUrl(info.descriptionurl, allowedHosts);
        const license = plainText(meta.LicenseShortName?.value, 80);
        if (!imageUrl || !pageUrl || !license) return null;
        return {
          title: plainText(page.title?.replace(/^File:/, ''), 180),
          description: plainText(meta.ImageDescription?.value || meta.ObjectName?.value || page.title, 260),
          imageUrl,
          pageUrl,
          license,
          credit: plainText(meta.Artist?.value || meta.Credit?.value || 'Se källsidan för upphovsperson', 180)
        };
      }).filter(Boolean).slice(0, MAX_RESULTS);

      const result = { status: results.length ? 'ok' : 'no_results', query: normalized, results };
      cache.set(key, result);
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      return result;
    },
    toModelOutput: ({ output }) => {
      const results = Array.isArray(output?.results) ? output.results : [];
      const lines = results.map((item, index) =>
        (index + 1) + '. ![' + (item.description || item.title) + '](' + item.imageUrl + ')\n' +
        '   Source: [' + item.title + '](' + item.pageUrl + ') · License: ' + item.license + ' · Credit: ' + item.credit
      );
      return [{
        type: 'input_text',
        text: output?.status === 'ok'
          ? 'WIKIMEDIA COMMONS IMAGE CANDIDATES (illustration only; not factual evidence). Use at most 1–3 images if they genuinely improve this answer. Keep the descriptive alt text, and include a visible source link plus license/credit near each selected image. Never invent or alter image URLs, source pages, licenses or credits.\n' + lines.join('\n')
          : 'Image search found no reusable image candidates. Do not invent image URLs or imply an image was found.'
      }];
    }
  });
}
