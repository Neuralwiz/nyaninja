/**
 * Web reader: fetch a public page and turn it into clean, paginated reading text.
 *
 * This is the research half of the web agent. It reads full articles, docs and
 * data pages directly over HTTP (fast, cheap, parallel), while the Browser Run
 * tools handle JavaScript-heavy pages and interaction. The same extractor is used
 * for HTML captured from the live browser (browser_read), so both paths return the
 * same shape.
 *
 * Safety: only public http(s) URLs on default ports, no embedded credentials, no
 * private/loopback/link-local/metadata addresses, every redirect hop re-validated,
 * bounded size and time, text-only content types. Page text is untrusted data and
 * callers must fence it before showing it to a model.
 */
import { createHash } from 'node:crypto';

export const WEB_READ_LIMITS = Object.freeze({
  maxBytes: 3 * 1024 * 1024,
  timeoutMs: 15_000,
  maxRedirects: 5,
  defaultChars: 12_000,
  maxChars: 30_000,
  maxLinks: 40
});

const TEXT_TYPES = /^(?:text\/(?:html|plain|markdown|csv|xml)|application\/(?:xhtml\+xml|json|ld\+json|xml|rss\+xml|atom\+xml))\b/i;
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet', '.arpa'];
const BLOCKED_HOSTS = new Set(['localhost', 'metadata', 'metadata.google.internal', 'instance-data']);

function ipv4Parts(host) {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  return numbers.every(value => value <= 255) ? numbers : null;
}

function isPrivateIpv4([a, b]) {
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||   // carrier-grade NAT
    (a === 169 && b === 254) ||             // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)); // benchmarking
}

function isPrivateIpv6(host) {
  const value = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (value === '::' || value === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) { const parts = ipv4Parts(mapped[1]); return !parts || isPrivateIpv4(parts); }
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(value)) return true; // mapped IPv4 in hex form
  return /^(?:fc|fd|fe[89ab]|ff)/.test(value) || value.startsWith('64:ff9b:') || value.startsWith('2001:db8:');
}

/** Throws with a stable code unless the URL is a public http(s) address. Returns the normalized URL. */
export function assertPublicHttpUrl(raw, { blockedHosts = [] } = {}) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { throw new Error('WEB_URL_INVALID'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('WEB_URL_SCHEME_NOT_ALLOWED');
  if (url.username || url.password) throw new Error('WEB_URL_CREDENTIALS_NOT_ALLOWED');
  if (url.port && url.port !== '80' && url.port !== '443') throw new Error('WEB_URL_PORT_NOT_ALLOWED');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix)) ||
      !host.includes('.') && !host.includes(':')) throw new Error('WEB_URL_HOST_NOT_PUBLIC');
  const v4 = ipv4Parts(host);
  if (v4 && isPrivateIpv4(v4)) throw new Error('WEB_URL_HOST_NOT_PUBLIC');
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) throw new Error('WEB_URL_HOST_NOT_PUBLIC'); // integer IPv4 forms
  if (host.includes(':') && isPrivateIpv6(host)) throw new Error('WEB_URL_HOST_NOT_PUBLIC');
  for (const blocked of blockedHosts) {
    const name = String(blocked ?? '').toLowerCase();
    if (name && (host === name || host.endsWith('.' + name))) throw new Error('WEB_URL_HOST_NOT_ALLOWED');
  }
  url.hash = '';
  return url;
}

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', copy: '©',
  reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', deg: '°', times: '×', divide: '÷', minus: '−',
  auml: 'ä', ouml: 'ö', aring: 'å', Auml: 'Ä', Ouml: 'Ö', Aring: 'Å', uuml: 'ü', Uuml: 'Ü', eacute: 'é',
  Eacute: 'É', egrave: 'è', aacute: 'á', oacute: 'ó', iacute: 'í', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç',
  szlig: 'ß', oslash: 'ø', Oslash: 'Ø', aelig: 'æ', AElig: 'Æ', shy: ''
};
export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const value = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isInteger(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff)
        ? String.fromCodePoint(value) : '';
    }
    return Object.hasOwn(NAMED_ENTITIES, code) ? NAMED_ENTITIES[code] : match;
  });
}

const attr = (tag, name) => {
  const match = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim() : '';
};
const stripTags = html => decodeEntities(String(html).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function metaContent(html, keys) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (attr(tag, 'property') || attr(tag, 'name') || attr(tag, 'itemprop')).toLowerCase();
    if (keys.includes(key)) { const value = attr(tag, 'content'); if (value) return value; }
  }
  return '';
}

/** Remove whole elements, including nested ones of the same name. */
function dropElements(html, names) {
  let out = html;
  for (const name of names) {
    const pattern = new RegExp('<' + name + '\\b[^>]*>[\\s\\S]*?</' + name + '\\s*>', 'gi');
    let previous;
    do { previous = out; out = out.replace(pattern, ' '); } while (out !== previous);
    out = out.replace(new RegExp('<' + name + '\\b[^>]*/?>', 'gi'), ' ');
  }
  return out;
}

const STRUCTURED_TYPES = /^(?:Product|Offer|AggregateOffer|Article|NewsArticle|BlogPosting|TechArticle|Report|Event|Organization|Corporation|LocalBusiness|Store|Restaurant|Place|Recipe|SoftwareApplication|MobileApplication|WebApplication|VideoGame|Book|Movie|Course|JobPosting|Review|FAQPage|HowTo|Dataset|Person)$/;
const text = (value, max = 200) => typeof value === 'string' ? decodeEntities(value).replace(/\s+/g, ' ').trim().slice(0, max)
  : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
const nameOf = value => Array.isArray(value) ? value.map(nameOf).filter(Boolean).join(', ').slice(0, 160)
  : value && typeof value === 'object' ? text(value.name, 120) : text(value, 120);

/**
 * Exact values the page publishes about itself in JSON-LD (and itemprop price as a fallback):
 * prices, availability, dates, authors, ratings, versions. Copied, never inferred; max 8 items.
 */
export function extractStructured(html) {
  const items = [];
  const visit = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 6 || items.length >= 8) return;
    if (Array.isArray(node)) { for (const child of node) visit(child, depth + 1); return; }
    if (Array.isArray(node['@graph'])) visit(node['@graph'], depth + 1);
    const types = [].concat(node['@type'] ?? []).map(String);
    const type = types.find(value => STRUCTURED_TYPES.test(value));
    if (type) {
      const offers = [].concat(node.offers ?? []).filter(item => item && typeof item === 'object');
      const offer = offers[0] ?? (/Offer$/.test(type) ? node : null);
      const rating = node.aggregateRating && typeof node.aggregateRating === 'object' ? node.aggregateRating : null;
      const item = Object.fromEntries(Object.entries({
        type, name: text(node.name ?? node.headline, 200), description: text(node.description, 240),
        price: text(offer?.price ?? offer?.lowPrice, 40), highPrice: text(offer?.highPrice, 40), currency: text(offer?.priceCurrency, 8),
        availability: text(offer?.availability, 80).replace(/^https?:\/\/schema\.org\//, ''),
        brand: nameOf(node.brand), sku: text(node.sku, 60), version: text(node.softwareVersion ?? node.version, 40),
        os: text(node.operatingSystem, 80), category: text(node.applicationCategory ?? node.category, 80),
        published: text(node.datePublished, 40), modified: text(node.dateModified, 40), author: nameOf(node.author),
        publisher: nameOf(node.publisher), startDate: text(node.startDate, 40), endDate: text(node.endDate, 40), location: nameOf(node.location),
        rating: text(rating?.ratingValue, 12), ratingCount: text(rating?.reviewCount ?? rating?.ratingCount, 16), url: text(node.url, 300)
      }).filter(([, value]) => value));
      items.push(item);
    }
    for (const key of ['mainEntity', 'itemListElement', 'hasPart']) if (node[key]) visit(node[key], depth + 1);
  };
  for (const match of String(html ?? '').matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try { visit(JSON.parse(match[1].trim())); } catch {}
    if (items.length >= 8) break;
  }
  if (!items.length) {
    const source = String(html ?? '');
    const priceTag = /<[^>]+itemprop\s*=\s*["']price["'][^>]*>([^<]*)/i.exec(source);
    const currencyTag = /<[^>]+itemprop\s*=\s*["']priceCurrency["'][^>]*>/i.exec(source);
    const price = priceTag ? (attr(priceTag[0], 'content') || priceTag[1].trim()) : '';
    const currency = currencyTag ? attr(currencyTag[0], 'content') : '';
    if (price) items.push({ type: 'Offer', price: text(price, 40), ...(currency ? { currency: text(currency, 8) } : {}) });
  }
  return items;
}

/** The largest <article>/<main>/role=main region when it holds most of the readable text. */
function primaryRegion(body) {
  const candidates = [];
  for (const name of ['article', 'main']) {
    for (const match of body.matchAll(new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '\\s*>', 'gi'))) candidates.push(match[1]);
  }
  for (const match of body.matchAll(/<(div|section)\b[^>]*\brole\s*=\s*["']?main["']?[^>]*>([\s\S]*?)<\/\1\s*>/gi)) candidates.push(match[2]);
  if (!candidates.length) return body;
  const best = candidates.sort((a, b) => stripTags(b).length - stripTags(a).length)[0];
  return stripTags(best).length >= Math.min(400, stripTags(body).length * 0.35) ? best : body;
}

/** Convert HTML into readable plain text with light markdown structure and absolute links. */
export function extractReadable(html, baseUrl) {
  const source = String(html ?? '');
  const base = (() => { try { return new URL(baseUrl); } catch { return null; } })();
  const absolute = href => {
    if (!href || /^(?:javascript|data|mailto|tel|vbscript):/i.test(href)) return null;
    try { const url = new URL(href, base ?? undefined); return /^https?:$/.test(url.protocol) ? (url.hash = '', url.href) : null; } catch { return null; }
  };
  const title = decodeEntities(metaContent(source, ['og:title', 'twitter:title']) ||
    stripTags((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source) ?? [])[1] ?? '')).slice(0, 300);
  const description = metaContent(source, ['description', 'og:description', 'twitter:description']).slice(0, 500);
  const siteName = metaContent(source, ['og:site_name', 'application-name']).slice(0, 120);
  const publishedAt = metaContent(source, ['article:published_time', 'datepublished', 'date', 'pubdate', 'dc.date']).slice(0, 40) ||
    ((/<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i.exec(source) ?? [])[1] ?? '').slice(0, 40);
  const lang = ((/<html\b[^>]*\blang\s*=\s*["']?([a-z-]{2,12})/i.exec(source) ?? [])[1] ?? '').toLowerCase();
  const canonicalTag = (source.match(/<link\b[^>]*>/gi) ?? []).find(tag => /\brel\s*=\s*["']?canonical/i.test(tag));
  const canonical = canonicalTag ? absolute(attr(canonicalTag, 'href')) : null;

  const structured = extractStructured(source);
  let body = (/<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(source) ?? [null, source])[1];
  body = body.replace(/<!--[\s\S]*?-->/g, ' ');
  body = dropElements(body, ['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'head']);
  body = primaryRegion(body);
  body = dropElements(body, ['nav', 'header', 'footer', 'aside', 'form', 'button', 'dialog']);
  body = body.replace(/<([a-z0-9]+)\b[^>]*\b(?:aria-hidden\s*=\s*["']?true|hidden(?=[\s>]))[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');

  const links = [];
  const seen = new Set();
  body = body.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (match, attrs, inner) => {
    const text = stripTags(inner);
    const href = absolute(attr('<a ' + attrs + '>', 'href'));
    if (href && text && !seen.has(href) && links.length < WEB_READ_LIMITS.maxLinks) { seen.add(href); links.push({ text: text.slice(0, 120), url: href }); }
    return text ? ' ' + text + ' ' : ' ';
  });
  body = body
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (match, inner) => '\n```\n' + decodeEntities(inner.replace(/<[^>]*>/g, '')).trim() + '\n```\n')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (match, level, inner) => '\n\n' + '#'.repeat(Number(level)) + ' ' + stripTags(inner) + '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:th|td)\s*>/gi, ' | ')
    .replace(/<tr\b[^>]*>/gi, '\n| ')
    .replace(/<img\b[^>]*>/gi, tag => { const alt = attr(tag, 'alt'); return alt ? ' [bild: ' + alt.slice(0, 120) + '] ' : ' '; })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:p|div|section|article|main|ul|ol|table|thead|tbody|tfoot|blockquote|figure|figcaption|dl|dt|dd|details|summary|hr)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]*>/g, ' ');
  const text = decodeEntities(body)
    .split('\n')
    .map(line => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((line, index, lines) => line && !(line === '-' || line === '|') && !(line === lines[index - 1] && line.length < 80))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, description, siteName, publishedAt, lang, canonical, text, links, structured };
}

/** One window of a long document, optionally focused on the sections that mention `find`. */
export function pageWindow(text, { offset = 0, maxChars = WEB_READ_LIMITS.defaultChars, find = '' } = {}) {
  const limit = Math.max(500, Math.min(WEB_READ_LIMITS.maxChars, Number.isInteger(maxChars) ? maxChars : WEB_READ_LIMITS.defaultChars));
  const source = String(text ?? '');
  const query = String(find ?? '').trim().toLowerCase();
  if (query) {
    const terms = query.split(/\s+/).filter(term => term.length >= 2).slice(0, 8);
    const blocks = source.split(/\n{2,}/);
    const hits = [];
    blocks.forEach((block, index) => {
      const lower = block.toLowerCase();
      const score = terms.reduce((sum, term) => sum + (lower.includes(term) ? 1 : 0), 0);
      if (score) hits.push({ index, score });
    });
    hits.sort((a, b) => b.score - a.score || a.index - b.index);
    const chosen = new Map();
    let used = 0;
    const add = (index, focus = false) => {
      if (index < 0 || index >= blocks.length || chosen.has(index)) return;
      const remaining = limit - used - (chosen.size ? 5 : 0);
      if (remaining <= 0) return;
      const block = blocks[index];
      if (!focus && block.length > remaining) return;
      const lower = block.toLowerCase();
      const positions = terms.map(term => lower.indexOf(term)).filter(pos => pos >= 0);
      const start = focus && block.length > remaining && positions.length
        ? Math.max(0, Math.min(block.length - remaining, Math.min(...positions) - Math.floor(remaining / 4))) : 0;
      const excerpt = block.slice(start, start + remaining);
      chosen.set(index, { excerpt, partial: start > 0 || excerpt.length < block.length });
      used += excerpt.length + (chosen.size > 1 ? 5 : 0);
    };
    // Evidence first: adjacent context must never crowd out the matching passage.
    for (const hit of hits) add(hit.index, true);
    for (const hit of hits) {
      add(hit.index - 1);
      add(hit.index + 1);
    }
    const ordered = [...chosen.keys()].sort((a, b) => a - b);
    const parts = ordered.map(index => chosen.get(index).excerpt);
    return { text: parts.join('\n[…]\n'), offset: 0, nextOffset: null, totalChars: source.length,
      matches: hits.length, shownMatches: hits.filter(hit => chosen.has(hit.index)).length,
      partial: chosen.size < blocks.length || [...chosen.values()].some(item => item.partial), focused: true };
  }
  const start = Math.max(0, Math.min(source.length, Number.isInteger(offset) ? offset : 0));
  let end = Math.min(source.length, start + limit);
  if (end < source.length) {
    const cut = source.lastIndexOf('\n', end);
    if (cut > start + limit * 0.6) end = cut;
  }
  return { text: source.slice(start, end), offset: start, nextOffset: end < source.length ? end : null, totalChars: source.length, focused: false };
}

async function readBody(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('WEB_PAGE_TOO_LARGE');
  if (!response.body) return new Uint8Array(await response.arrayBuffer()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { try { await reader.cancel(); } catch {} throw new Error('WEB_PAGE_TOO_LARGE'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return bytes;
}

function decodeBytes(bytes, contentType) {
  const declared = /charset=([\w-]+)/i.exec(contentType ?? '')?.[1];
  // Sniff <meta charset> from the ASCII-compatible head without assuming any decoder exists.
  const head = declared ? '' : String.fromCharCode(...bytes.slice(0, 2048));
  const sniffed = declared ? null : /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  try { return new TextDecoder((declared || sniffed || 'utf-8').toLowerCase()).decode(bytes); }
  catch { return new TextDecoder('utf-8').decode(bytes); }
}

/** Fetch a page with redirects re-validated at every hop. */
export async function fetchPublicPage(rawUrl, { fetchImpl = globalThis.fetch, signal, blockedHosts = [], limits = WEB_READ_LIMITS } = {}) {
  let url = assertPublicHttpUrl(rawUrl, { blockedHosts });
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const combined = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : (signal ?? timeout);
  for (let hop = 0; hop <= limits.maxRedirects; hop++) {
    let response;
    try {
      response = await fetchImpl(url.href, {
        method: 'GET', redirect: 'manual', signal: combined,
        headers: {
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1',
          'accept-language': 'sv-SE,sv;q=0.9,en;q=0.8',
          'user-agent': 'Mozilla/5.0 (compatible; NyaNinjaReader/1.0; +https://nyaninja.cryptchat.chat)'
        }
      });
    } catch (error) {
      throw new Error(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'WEB_FETCH_TIMEOUT' : 'WEB_FETCH_FAILED');
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('WEB_REDIRECT_WITHOUT_LOCATION');
      try { await response.body?.cancel(); } catch {}
      url = assertPublicHttpUrl(new URL(location, url).href, { blockedHosts });
      continue;
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (response.ok && contentType && !TEXT_TYPES.test(contentType)) {
      try { await response.body?.cancel(); } catch {}
      return { url: url.href, status: response.status, contentType, unsupported: true, body: '' };
    }
    const bytes = await readBody(response, limits.maxBytes);
    return { url: url.href, status: response.status, contentType, unsupported: false, body: decodeBytes(bytes, contentType) };
  }
  throw new Error('WEB_TOO_MANY_REDIRECTS');
}

/** Turn already-fetched content into a reader document. */
export function documentFrom({ url, status = 200, contentType = 'text/html', body = '' }) {
  const isHtml = /html|xml/i.test(contentType) && /<[a-z!]/i.test(body);
  if (isHtml) return { url, status, contentType, ...extractReadable(body, url) };
  let text = String(body);
  if (/json/i.test(contentType)) { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch {} }
  return { url, status, contentType, title: '', description: '', siteName: '', publishedAt: '', lang: '', canonical: null, text: text.trim(), links: [], structured: [] };
}

/** Public tool result shape shared by web_read and browser_read. */
export function readerResult(doc, { offset, maxChars, find, requestedUrl } = {}) {
  const view = pageWindow(doc.text, { offset, maxChars, find });
  return {
    status: doc.status >= 400 ? 'http_error' : (doc.text ? 'ok' : 'empty'),
    url: doc.url, requestedUrl: requestedUrl ?? doc.url, httpStatus: doc.status, contentType: doc.contentType,
    title: doc.title, description: doc.description, siteName: doc.siteName, publishedAt: doc.publishedAt,
    lang: doc.lang, canonical: doc.canonical,
    text: view.text, offset: view.offset, nextOffset: view.nextOffset, totalChars: view.totalChars,
    focused: view.focused, matches: view.matches ?? null,
    shownMatches: view.shownMatches ?? null, partial: view.partial ?? view.nextOffset !== null,
    links: view.focused ? [] : doc.links.slice(0, offset ? 0 : WEB_READ_LIMITS.maxLinks),
    structured: offset ? [] : (doc.structured ?? []),
    contentSha256: createHash('sha256').update(doc.text).digest('hex'),
    sources: doc.text && doc.status < 400 ? [{ title: (doc.title || new URL(doc.url).hostname).slice(0, 180), url: doc.url }] : []
  };
}

/** Fetch, extract and window one public page. `cache` (a Map) avoids refetching while paging. */
export async function readWebPage({ url, offset = 0, maxChars, find = '', fetchImpl, signal, blockedHosts = [], cache = null }) {
  const key = assertPublicHttpUrl(url, { blockedHosts }).href;
  let doc = cache?.get(key);
  if (!doc) {
    const page = await fetchPublicPage(key, { fetchImpl, signal, blockedHosts });
    if (page.unsupported) {
      return { status: 'unsupported_content', url: page.url, requestedUrl: key, httpStatus: page.status, contentType: page.contentType, text: '', sources: [],
        reason: 'Only HTML, text, JSON, XML and feeds are read directly. Open this URL with browser_act navigate if it must be viewed.' };
    }
    doc = documentFrom(page);
    cache?.set(key, doc);
    if (doc.url !== key) cache?.set(doc.url, doc);
  }
  return readerResult(doc, { offset, maxChars, find, requestedUrl: key });
}

/** Compact, fenced view for the model. `fence` wraps untrusted text (web-agent-policy.fenceUntrusted). */
export function readerModelText(output, fence) {
  if (!output || output.status === 'unsupported_content' || !output.text) {
    return JSON.stringify({ status: output?.status ?? 'failed', url: output?.url ?? null, httpStatus: output?.httpStatus ?? null, reason: output?.reason ?? null });
  }
  const header = [
    'Title: ' + (output.title || '(none)'),
    'URL: ' + output.url + (output.requestedUrl && output.requestedUrl !== output.url ? ' (redirected from ' + output.requestedUrl + ')' : ''),
    output.siteName ? 'Site: ' + output.siteName : '',
    output.canonical && output.canonical !== output.url ? 'Page-declared canonical URL (unverified): ' + output.canonical : '',
    output.contentSha256 ? 'Extracted document SHA-256: ' + output.contentSha256 : '',
    output.publishedAt ? 'Published: ' + output.publishedAt : '',
    'HTTP ' + output.httpStatus + ' · ' + output.totalChars + ' characters' +
      (output.focused ? ' · showing ' + (output.shownMatches ?? output.matches) + ' of ' + output.matches + ' matching sections' + (output.partial ? ' · partial document' : '') : ' · showing ' + output.offset + '–' + (output.offset + output.text.length)),
    output.description ? 'Description: ' + output.description : ''
  ].filter(Boolean).join('\n');
  const structured = output.structured?.length
    ? '\n\nStructured data published by the page itself (exact values):\n' + output.structured.map(item => '- ' + Object.entries(item).map(([key, value]) => key + ': ' + value).join(' · ')).join('\n') : '';
  const links = output.links?.length ? '\n\nLinks on page:\n' + output.links.map(link => '- ' + link.text + ' -> ' + link.url).join('\n') : '';
  const more = output.nextOffset !== null && output.nextOffset !== undefined
    ? '\nMore text remains: call again with offset=' + output.nextOffset + ', or use find to jump to the relevant section.' : '';
  return fence(header + '\n\n' + output.text + structured + links, output.url) + more;
}
