/**
 * Static design facts from source. Adapted from Planka designgrind facts and
 * Ninja source-quality honesty: unmeasured stays unknown. No aesthetic score,
 * section-count mandate, photo catalog, CSS line limit or SVG prohibition.
 */
import { createHash } from 'node:crypto';

export const DESIGN_SOURCE_SCHEMA = 'nyaninja/design-source-analysis/v1';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const all = (source, pattern) => [...String(source).matchAll(pattern)];

function hex(color) {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!match) return null;
  const raw = match[1].length === 3 ? match[1].split('').map(ch => ch + ch).join('') : match[1];
  return [0, 2, 4].map(index => parseInt(raw.slice(index, index + 2), 16));
}
function luminance([r, g, b]) {
  const channel = value => { value /= 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
export function sourceContrast(a, b) {
  const left = hex(a), right = hex(b);
  if (!left || !right) return null;
  const [hi, lo] = [luminance(left), luminance(right)].sort((x, y) => y - x);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

function lineAt(source, offset) {
  return source.slice(0, offset).split('\n').length;
}

export function analyzeDesignSource({ files = [] } = {}) {
  const list = Array.isArray(files) ? files.filter(file => file && typeof file.path === 'string' && typeof file.content === 'string') : [];
  if (!list.length) {
    return Object.freeze({
      schema: DESIGN_SOURCE_SCHEMA, status: 'not_run', reason: 'NO_SOURCE_FILES',
      facts: null, findings: [], aestheticScore: null, aestheticQuality: 'not_assessed'
    });
  }
  const htmlFiles = list.filter(file => /\.(?:html?|jsx|tsx|vue|svelte|astro)$/i.test(file.path));
  const cssFiles = list.filter(file => /\.(?:css|scss|sass|less)$/i.test(file.path));
  const html = htmlFiles.map(file => file.content).join('\n');
  const css = cssFiles.map(file => file.content).join('\n') +
    all(html, /<style\b[^>]*>([\s\S]*?)<\/style>/gi).map(match => match[1]).join('\n');
  const tokens = new Map(all(css, /--([a-z0-9-]+)\s*:\s*(#[0-9a-f]{3,6})\b/gi).map(match => [match[1].toLowerCase(), match[2]]));
  const resolve = raw => {
    if (!raw) return undefined;
    const bit = raw.trim().split(/\s+/)[0];
    if (/^#[0-9a-f]{3,6}$/i.test(bit)) return bit;
    const variable = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(bit);
    return variable ? tokens.get(variable[1].toLowerCase()) : undefined;
  };
  const contrastUnknown = [];
  const contrastLow = [];
  for (const [index, match] of all(css, /\{([^}]*)\}/g).entries()) {
    const body = match[1];
    const fg = resolve(/(?:^|;|\s)color:\s*([^;}]+)/i.exec(body)?.[1]);
    const bg = resolve(/background(?:-color)?:\s*([^;}]+)/i.exec(body)?.[1]);
    if (!/(?:^|;|\s)color:\s*/i.test(body) || !/background(?:-color)?:\s*/i.test(body)) continue;
    if (!fg || !bg) { contrastUnknown.push({ rule: index, reason: 'COLOR_NOT_RESOLVED' }); continue; }
    const ratio = sourceContrast(fg, bg);
    if (ratio == null) contrastUnknown.push({ rule: index, reason: 'COLOR_NOT_RESOLVED' });
    else if (ratio < 4.5) contrastLow.push({ fg, bg, ratio });
  }
  const headings = all(html, /<h([1-6])\b/gi).map(match => Number(match[1]));
  let headingSkips = 0;
  for (let i = 1; i < headings.length; i++) if (headings[i] > headings[i - 1] + 1) headingSkips++;
  const images = all(html, /<img\b[^>]*>/gi).map(match => match[0]);
  const labels = new Set(all(html, /<label\b[^>]*\b(?:for|htmlFor)=["']([^"']+)["']/gi).map(match => match[1]));
  const fields = all(html, /<(input|select|textarea)\b[^>]*>/gi).map(match => match[0])
    .filter(tag => !/type=["'](?:hidden|submit|button)["']/i.test(tag));
  const unlabeled = fields.filter(tag => !/aria-label=/i.test(tag) && !labels.has(/\bid=["']([^"']+)["']/i.exec(tag)?.[1] ?? ''));
  const fontFamilies = [...new Set(all(css, /font-family:\s*([^;}]+)/gi).map(match => match[1].split(',')[0].trim().replace(/["']/g, '').toLowerCase()))];
  const fontSizes = [...new Set(all(css, /font-size:\s*([\d.]+(?:px|rem|em))/gi).map(match => match[1]))];
  const spacing = [...new Set(all(css, /(?:margin|padding|gap)[a-z-]*:\s*([^;}]+)/gi).flatMap(match => match[1].match(/[\d.]+(?:px|rem)/g) ?? []))];
  const facts = {
    h1: (html.match(/<h1\b/gi) ?? []).length,
    landmarks: new Set(all(html, /<(header|nav|main|footer)\b/gi).map(match => match[1].toLowerCase())).size,
    headingSkips,
    fontFamilies: fontFamilies.length,
    fontSizes: fontSizes.length,
    spacingValues: spacing.length,
    images: images.length,
    imagesWithoutAlt: images.filter(tag => !/\balt=/i.test(tag)).length,
    deadLinks: (html.match(/<a\b[^>]*\bhref=["'](?:#|javascript:[^"']*)?["']/gi) ?? []).length,
    viewport: /<meta\b[^>]*name=["']viewport["']/i.test(html),
    mediaQueries: (css.match(/@media\b/gi) ?? []).length,
    fixedWideWidths: (css.match(/(?:^|[;{\s])(?:width|min-width):\s*(?:[89]\d\d|\d{4,})px/gi) ?? []).length,
    unlabeledFields: unlabeled.length,
    lang: /<html\b[^>]*\blang=/i.test(html),
    focusVisible: /:focus-visible|:focus\b/i.test(css),
    reducedMotion: /prefers-reduced-motion/i.test(css),
    contrastLow: contrastLow.length,
    contrastUnknown: contrastUnknown.length,
    htmlPresent: htmlFiles.length > 0,
    cssPresent: css.length > 0
  };
  const findings = [];
  const add = (code, path, detail, line = null) => findings.push({ code, path, line, detail, layer: 'static_source' });
  if (!facts.htmlPresent) add('SOURCE_HTML_MISSING', list[0].path, 'No HTML or component page source was available to inspect');
  if (facts.htmlPresent && facts.h1 !== 1) add('SOURCE_H1_COUNT', htmlFiles[0]?.path ?? list[0].path, facts.h1 + ' h1 elements in source');
  if (facts.headingSkips) add('SOURCE_HEADING_SKIP', htmlFiles[0]?.path ?? list[0].path, facts.headingSkips + ' heading level skip(s)');
  if (facts.imagesWithoutAlt) add('SOURCE_IMAGE_ALT_MISSING', htmlFiles[0]?.path ?? list[0].path, facts.imagesWithoutAlt + ' image(s) without alt');
  if (facts.deadLinks) add('SOURCE_DEAD_LINK', htmlFiles[0]?.path ?? list[0].path, facts.deadLinks + ' link(s) without a destination');
  if (facts.htmlPresent && !facts.viewport) add('SOURCE_VIEWPORT_MISSING', htmlFiles[0]?.path ?? list[0].path, 'Viewport metadata is missing');
  if (facts.unlabeledFields) add('SOURCE_FIELD_UNLABELED', htmlFiles[0]?.path ?? list[0].path, facts.unlabeledFields + ' field(s) without an accessible name hint');
  if (facts.contrastLow) add('SOURCE_CONTRAST_LOW', cssFiles[0]?.path ?? list[0].path, facts.contrastLow + ' resolved colour pair(s) below 4.5:1');
  if (facts.fixedWideWidths) add('SOURCE_FIXED_WIDE_WIDTH', cssFiles[0]?.path ?? list[0].path, facts.fixedWideWidths + ' fixed width(s) likely to overflow a phone');
  const locations = [];
  for (const file of list) {
    for (const match of file.content.matchAll(/<(?:h1|img|a|button|input)\b[^>]*>/gi)) {
      locations.push({ path: file.path, line: lineAt(file.content, match.index), excerpt: match[0].slice(0, 120) });
      if (locations.length >= 24) break;
    }
  }
  const body = {
    schema: DESIGN_SOURCE_SCHEMA,
    status: facts.htmlPresent || facts.cssPresent ? 'inspected' : 'unknown',
    facts,
    findings: findings.slice(0, 16),
    locations,
    contrast: {
      measured: contrastLow.length,
      low: contrastLow.slice(0, 8),
      unknown: contrastUnknown.length,
      unknownReason: contrastUnknown.length ? 'UNRESOLVED_COLOR_OR_NON_HEX' : null
    },
    aestheticScore: null,
    aestheticQuality: 'not_assessed',
    sourceDigest: sha256(list.map(file => file.path + ':' + sha256(file.content)).join('|'))
  };
  return Object.freeze(body);
}
