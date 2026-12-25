/**
 * Design audit for a built website or web app, measured in the real browser at a given viewport.
 *
 * Looks are judged by a model from screenshots; these are the things that are not a matter of taste
 * and that premium products never get wrong: text contrast against its real background, touch target
 * size on phones, smallest and body text size, how many font families and sizes the page uses, line
 * length, one h1, no horizontal overflow, layout shift and largest paint, placeholder copy and dead links.
 * WEB_DESIGN_AUDIT_EXPRESSION runs in the page; webDesignFindings judges the result (pure).
 */

/** Install in the page before load (Page.addScriptToEvaluateOnNewDocument): LCP and CLS observers. */
export const WEB_PERF_PROBE = `(() => {
  if (window.__nyaPerf) return;
  const perf = window.__nyaPerf = { lcp: null, cls: 0 };
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) perf.lcp = Math.round(e.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
  try { new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) perf.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch {}
})();`;

export const WEB_DESIGN_AUDIT_EXPRESSION = `JSON.stringify((() => {
  // A too-wide page makes mobile Chrome zoom out (innerWidth grows to the content): judge against the device width.
  const vv = window.visualViewport;
  const vw = vv && vv.scale < 0.999 ? Math.round(vv.width * vv.scale) : innerWidth, vh = innerHeight;
  const toLin = c => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const fromLin = c => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  const cl = v => Math.max(0, Math.min(1, v));
  const oklab = (L, a, b) => {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3), m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3), s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(v => cl(fromLin(cl(v))));
  };
  // CIE Lab (D50) → sRGB: Chrome serialises many modern colours (oklch tokens included) as lab().
  const cielab = (L, A, B) => {
    const fy = (L + 16) / 116, fx = fy + A / 500, fz = fy - B / 200, e = 216 / 24389, k = 24389 / 27;
    const xr = fx * fx * fx > e ? fx * fx * fx : (116 * fx - 16) / k, yr = L > k * e ? fy * fy * fy : L / k, zr = fz * fz * fz > e ? fz * fz * fz : (116 * fz - 16) / k;
    const X50 = xr * 0.96422, Y50 = yr, Z50 = zr * 0.82521;
    const X = 0.9554734527042182 * X50 - 0.023098536874261423 * Y50 + 0.0632593086610217 * Z50, Y = -0.028369706963208136 * X50 + 1.0099954580058226 * Y50 + 0.021041398966943008 * Z50, Z = 0.012314001688319899 * X50 - 0.020507696433477912 * Y50 + 1.3303659366080753 * Z50;
    return [3.2409699419045226 * X - 1.537383177570094 * Y - 0.4986107602930034 * Z, -0.9692436362808796 * X + 1.8759675015077202 * Y + 0.04155505740717559 * Z, 0.05563007969699366 * X - 0.20397695888897652 * Y + 1.0569715142428786 * Z].map(v => cl(fromLin(cl(v))));
  };
  // Computed colours come back as rgb(), color(srgb …), lab(), lch(), oklch() or oklab(); returns [r,g,b,a] in 0..1 or null.
  const parse = str => {
    const s = String(str || '').trim();
    let m;
    const nums = t => t.split(/[\\s,\\/]+/).filter(Boolean).map(x => x.endsWith('%') ? parseFloat(x) / 100 : x === 'none' ? 0 : parseFloat(x));
    if ((m = /^rgba?\\(([^)]+)\\)$/i.exec(s))) { const n = nums(m[1]); return [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1]; }
    if ((m = /^color\\(srgb\\s+([^)]+)\\)$/i.exec(s))) { const n = nums(m[1]); return [n[0], n[1], n[2], n[3] ?? 1]; }
    if ((m = /^oklch\\(([^)]+)\\)$/i.exec(s))) { const n = nums(m[1]); const L = n[0] > 1 ? n[0] / 100 : n[0], C = n[1], H = (n[2] || 0) * Math.PI / 180; return [...oklab(L, C * Math.cos(H), C * Math.sin(H)), n[3] ?? 1]; }
    if ((m = /^oklab\\(([^)]+)\\)$/i.exec(s))) { const n = nums(m[1]); const L = n[0] > 1 ? n[0] / 100 : n[0]; return [...oklab(L, n[1], n[2]), n[3] ?? 1]; }
    if ((m = /^lab\\(([^)]+)\\)$/i.exec(s))) { const n = nums(m[1]); return [...cielab(n[0] <= 1 && /%/.test(m[1]) ? n[0] * 100 : n[0], n[1], n[2]), n[3] ?? 1]; }
    if ((m = /^lch\\(([^)]+)\\)$/i.exec(s))) { const n = nums(m[1]); const H = (n[2] || 0) * Math.PI / 180; return [...cielab(n[0] <= 1 && /%/.test(m[1]) ? n[0] * 100 : n[0], n[1] * Math.cos(H), n[1] * Math.sin(H)), n[3] ?? 1]; }
    if (s === 'transparent') return [0, 0, 0, 0];
    return null;
  };
  const lum = c => 0.2126 * toLin(c[0]) + 0.7152 * toLin(c[1]) + 0.0722 * toLin(c[2]);
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; };
  // The solid colour actually behind an element, or null when an image/gradient decides it.
  const bgOf = el => {
    const layers = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
      const c = parse(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 0.999) break; }
    }
    let base = [1, 1, 1, 1];
    if (!layers.length || layers[layers.length - 1][3] < 0.999) { const root = parse(getComputedStyle(document.documentElement).backgroundColor); if (root && root[3] > 0) base = over(root, base); }
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };
  const visible = el => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05; };
  const label = el => (el.textContent || el.getAttribute('aria-label') || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 48);
  const all = [...document.body.querySelectorAll('*')].slice(0, 4000);
  const textEls = all.filter(el => !/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH|TEMPLATE)$/i.test(el.tagName) && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 1) && visible(el));
  const contrastFails = [];
  const observations = [];
  const rectOf = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; };
  const cssOf = cs => ({ color: cs.color, backgroundColor: cs.backgroundColor, fontSize: cs.fontSize, fontFamily: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), fontWeight: cs.fontWeight, display: cs.display, width: cs.width, height: cs.height });
  const observe = (code, el, extra) => {
    if (observations.length >= 24) return;
    const cs = getComputedStyle(el);
    observations.push({ code, elementId: el.id || null, selector: el.id ? '#' + el.id : el.tagName.toLowerCase(), component: el.getAttribute('data-component') || el.tagName.toLowerCase(), text: label(el), rect: rectOf(el), css: cssOf(cs), ...extra });
  };
  let checked = 0, unknownBg = 0, minFont = Infinity;
  const families = new Map(), sizes = new Map();
  for (const el of textEls.slice(0, 1500)) {
    const cs = getComputedStyle(el), size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10) || 400;
    minFont = Math.min(minFont, size);
    const family = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim().toLowerCase();
    families.set(family, (families.get(family) || 0) + 1);
    sizes.set(Math.round(size), (sizes.get(Math.round(size)) || 0) + 1);
    const fg = parse(cs.color), bg = bgOf(el);
    if (!fg) continue;
    if (!bg) { unknownBg++; if (unknownBg <= 3) observe('DESIGN_CONTRAST_UNMEASURED', el, { reason: 'BACKGROUND_NOT_SOLID' }); continue; }
    checked++;
    const r = ratio(fg[3] < 1 ? over(fg, bg) : fg, bg);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    if (r + 0.01 < need) {
      const fail = { text: label(el), ratio: Math.round(r * 100) / 100, need, size: Math.round(size) };
      contrastFails.push(fail);
      observe('DESIGN_CONTRAST_LOW', el, fail);
    }
  }
  const paragraphs = [...document.querySelectorAll('p, li')].filter(visible).filter(p => (p.textContent || '').trim().length > 80);
  const bodySizes = paragraphs.map(p => parseFloat(getComputedStyle(p).fontSize)).sort((a, b) => a - b);
  const bodyFont = bodySizes.length ? bodySizes[Math.floor(bodySizes.length / 2)] : null;
  let maxLineChars = 0;
  for (const p of paragraphs.slice(0, 80)) {
    const cs = getComputedStyle(p), w = p.getBoundingClientRect().width, fs = parseFloat(cs.fontSize);
    const chars = Math.round(w / (fs * 0.5));
    if (chars > maxLineChars) maxLineChars = chars;
  }
  const interactive = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], summary')].filter(visible);
  const smallTargets = [];
  for (const el of interactive) {
    const r = el.getBoundingClientRect();
    const inlineLink = el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.parentElement && /^(P|LI|SPAN|TD|DD)$/.test(el.parentElement.tagName);
    if (inlineLink) continue;
    if (Math.min(r.width, r.height) < 43.5) {
      const small = { text: label(el), width: Math.round(r.width), height: Math.round(r.height) };
      smallTargets.push(small);
      observe('DESIGN_TOUCH_TARGET_SMALL', el, small);
    }
  }
  const overflowing = all.filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== 'fixed'; });
  const offRight = overflowing.length;
  for (const el of overflowing.slice(0, 6)) observe('DESIGN_HORIZONTAL_OVERFLOW', el, { right: Math.round(el.getBoundingClientRect().right), viewport: vw });
  const imgs = [...document.images].filter(visible);
  const text = (document.body.innerText || '').slice(0, 200000);
  const placeholders = (text.match(/lorem ipsum|dolor sit amet|placeholder|your (?:company|title|text) here|TODO|TBD|\\bxxx\\b/gi) || []).length;
  const deadLinks = [...document.querySelectorAll('a')].filter(a => visible(a) && (!a.getAttribute('href') || a.getAttribute('href') === '#')).length;
  const perf = window.__nyaPerf || {};
  return {
    viewport: { width: vw, height: vh },
    contrast: { checked, unknownBackground: unknownBg, unmeasured: unknownBg, failures: contrastFails.length, worst: contrastFails.sort((a, b) => a.ratio - b.ratio).slice(0, 6) },
    observations,
    touch: { interactive: interactive.length, small: smallTargets.length, examples: smallTargets.slice(0, 6) },
    type: { minFontPx: Number.isFinite(minFont) ? Math.round(minFont * 10) / 10 : null, bodyFontPx: bodyFont, families: [...families.keys()].slice(0, 8), familyCount: families.size, sizeCount: sizes.size, maxLineChars, h1Count: document.querySelectorAll('h1').length },
    layout: { horizontalOverflow: document.documentElement.scrollWidth > vw + 1, offRightElements: offRight },
    media: { images: imgs.length, missingAlt: imgs.filter(i => !i.hasAttribute('alt')).length, oversized: imgs.filter(i => i.naturalWidth > 2.5 * i.getBoundingClientRect().width * (devicePixelRatio || 1) && i.naturalWidth > 1200).length },
    content: { placeholders, deadLinks, words: text.split(/\\s+/).filter(Boolean).length },
    perf: { lcpMs: Number.isFinite(perf.lcp) ? perf.lcp : null, cls: Math.round((perf.cls || 0) * 1000) / 1000 }
  };
})())`;

export const WEB_DESIGN_RULES = Object.freeze({
  minFontPx: 12, minBodyPhonePx: 15, maxFamilies: 3, maxSizes: 12, maxLineChars: 95, maxCls: 0.1, maxLcpMs: 3000
});

/**
 * Judge audits ([{ profile: 'mobile'|'desktop'|…, design }]) → { issues: [{ code, viewport, detail }], fixes, summary, ok }.
 */
export function webDesignFindings(audits, rules = WEB_DESIGN_RULES) {
  const issues = [], fixes = [];
  const add = (code, viewport, detail, fix) => { if (!issues.some(i => i.code === code && i.viewport === viewport)) issues.push({ code, viewport, detail }); if (fix && !fixes.includes(fix)) fixes.push(fix); };
  const list = (Array.isArray(audits) ? audits : []).filter(a => a && a.design && typeof a.design === 'object');
  for (const { profile, design: d } of list) {
    const phone = profile === 'mobile' || (d.viewport?.width ?? 0) <= 600;
    const v = profile || (phone ? 'mobile' : 'desktop');
    if (d.contrast?.failures > 0) add('DESIGN_CONTRAST_LOW', v, d.contrast.failures + ' text element(s) below WCAG AA, worst ' + (d.contrast.worst?.[0] ? '"' + d.contrast.worst[0].text + '" ' + d.contrast.worst[0].ratio + ':1 (needs ' + d.contrast.worst[0].need + ')' : ''),
      'Raise text contrast: use the ink / ink-muted tokens on surfaces (ink-subtle only for large text), or darken/lighten the background behind the failing text.');
    if (d.contrast && d.contrast.checked === 0) add('DESIGN_CONTRAST_UNMEASURED', v, (d.contrast.unknownBackground ?? d.contrast.unmeasured ?? 0) + ' text element(s) whose background could not be measured',
      'Contrast against a gradient or image stays unknown until a solid background is measured. Do not treat unmeasured contrast as a pass.');
    if (phone && d.touch?.small > 0) add('DESIGN_TOUCH_TARGET_SMALL', v, d.touch.small + ' control(s) under 44 px, e.g. ' + (d.touch.examples || []).slice(0, 3).map(e => '"' + e.text + '" ' + e.width + '×' + e.height).join(', '),
      'Give every button, link-button and input at least 44 × 44 px on phones (min-h-11 / padding), spacing them so they do not overlap.');
    if (d.type?.minFontPx != null && d.type.minFontPx < rules.minFontPx) add('DESIGN_TEXT_TOO_SMALL', v, 'smallest text ' + d.type.minFontPx + ' px', 'Nothing readable below ' + rules.minFontPx + ' px; use text-xs (12 px) as the floor and 16 px body text.');
    if (phone && d.type?.bodyFontPx != null && d.type.bodyFontPx < rules.minBodyPhonePx) add('DESIGN_BODY_TEXT_SMALL', v, 'body text ' + d.type.bodyFontPx + ' px on a phone', 'Body copy should be 16 px (at least ' + rules.minBodyPhonePx + ') on phones.');
    if (d.type?.familyCount > rules.maxFamilies) add('DESIGN_TOO_MANY_FONTS', v, d.type.familyCount + ' font families: ' + d.type.families.join(', '), 'Use the design system’s display and body fonts only (two families, plus mono for code).');
    if (d.type?.sizeCount > rules.maxSizes) add('DESIGN_TYPE_SCALE_LOOSE', v, d.type.sizeCount + ' distinct font sizes', 'Collapse font sizes onto the type scale (xs, sm, base, lg, xl, 2xl… ) instead of one-off pixel values.');
    if (!phone && d.type?.maxLineChars > rules.maxLineChars) add('DESIGN_LINES_TOO_LONG', v, 'paragraph lines ≈ ' + d.type.maxLineChars + ' characters', 'Limit running text to about 66 characters per line (measure / max-w-prose).');
    if (d.type && d.type.h1Count !== 1) add('DESIGN_H1_COUNT', v, d.type.h1Count + ' h1 elements', 'Use exactly one h1 per page for the main promise; section titles are h2.');
    if (d.layout?.horizontalOverflow) add('DESIGN_HORIZONTAL_OVERFLOW', v, (d.layout.offRightElements || 0) + ' element(s) past the right edge', 'Remove the horizontal overflow: find fixed widths, long words or wide grids and let them wrap or shrink (min-w-0, flex-wrap, break-words).');
    if (d.perf?.cls > rules.maxCls) add('DESIGN_LAYOUT_SHIFT', v, 'CLS ' + d.perf.cls, 'Stop content jumping while loading: give images width/height or aspect-ratio and reserve space for late content.');
    if (d.perf?.lcpMs > rules.maxLcpMs) add('DESIGN_SLOW_FIRST_PAINT', v, 'largest paint ' + d.perf.lcpMs + ' ms', 'Make the first view lighter: smaller hero media, fewer blocking fonts, lazy-load below the fold.');
    if (d.media?.missingAlt > 0) add('DESIGN_IMAGES_MISSING_ALT', v, d.media.missingAlt + ' image(s) without alt', 'Give every image an alt text (empty alt="" for decoration).');
    if (d.media?.oversized > 0) add('DESIGN_IMAGES_OVERSIZED', v, d.media.oversized + ' image(s) far larger than shown', 'Resize or use srcset so images are not several times larger than displayed.');
    if (d.content?.placeholders > 0) add('DESIGN_PLACEHOLDER_CONTENT', v, d.content.placeholders + ' placeholder phrase(s)', 'Replace placeholder copy with real, specific content for this product.');
    if (d.content?.deadLinks > 0) add('DESIGN_DEAD_LINKS', v, d.content.deadLinks + ' link(s) without a destination', 'Point every link somewhere real (a section id, a page or an external URL), or make it a button.');
  }
  const measured = list.map(a => a.profile || a.design.viewport?.width).join(', ');
  return { issues, fixes, ok: list.length > 0 && issues.length === 0, summary: !list.length ? 'design not measured' : issues.length ? issues.length + ' design problem(s) at ' + measured : 'design checks passed at ' + measured };
}
