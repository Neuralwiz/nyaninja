/**
 * Asset packs: turn a project's generated art into a deliverable a studio would hand over.
 *
 * Every image is finished the same way — background removed when it sits on a plain backdrop,
 * trimmed to its silhouette, centred in a square with the same breathing room, resized to one
 * size — so a symbol set reads as one family. The pack also gets a contact sheet, a manifest with
 * hashes and roles, a README, the untouched sources, and a ZIP. Pure: bytes in, bytes out.
 */
import { createHash } from 'node:crypto';
import { decodeRaster, encodePng, cutout, trim, pad, resize } from './game-asset-raster-tools.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function hasAlpha(img) { const d = img.data; for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 250) return true; return false; }

/** How uniform the outer border is (0 = one flat colour). Generated symbols on a plain backdrop score low. */
export function borderVariance(img) {
  const { width: w, height: h, data } = img, px = [];
  const take = (x, y) => { const i = (y * w + x) * 4; px.push([data[i], data[i + 1], data[i + 2]]); };
  const step = Math.max(1, Math.floor(Math.min(w, h) / 64));
  for (let x = 0; x < w; x += step) { take(x, 0); take(x, h - 1); }
  for (let y = 0; y < h; y += step) { take(0, y); take(w - 1, y); }
  const mean = [0, 1, 2].map(c => px.reduce((s, p) => s + p[c], 0) / px.length);
  return Math.sqrt(px.reduce((s, p) => s + (p[0] - mean[0]) ** 2 + (p[1] - mean[1]) ** 2 + (p[2] - mean[2]) ** 2, 0) / px.length / 3);
}

/**
 * finishPackImage(bytes, { size, marginRatio, mode }) → { img, png, width, height, transparent, finishing }
 * mode 'cutout' (symbols, icons, props): background removed, trimmed, squared with even margin, resized.
 * mode 'full' (backgrounds, scenes): kept whole, resized to fit `size * 2` on the long edge.
 * mode 'auto' picks cutout when the image already has alpha or sits on a near-flat border.
 */
export async function finishPackImage(bytes, { size = 512, marginRatio = 0.07, mode = 'auto' } = {}) {
  let img = await decodeRaster(bytes);
  const finishing = [];
  const alpha = hasAlpha(img);
  const flat = !alpha && borderVariance(img) < 14;
  const asCutout = mode === 'cutout' || (mode === 'auto' && (alpha || flat));
  if (asCutout) {
    if (!alpha) { img = cutout(img, { tolerance: 40, feather: 1.6 }); finishing.push('background removed'); }
    img = trim(img, { margin: 0 }); finishing.push('trimmed');
    img = pad(img, { square: true, margin: Math.round(Math.max(img.width, img.height) * marginRatio) }); finishing.push('squared with ' + Math.round(marginRatio * 100) + ' % margin');
    img = resize(img, { width: size, height: size, fit: 'contain' }); finishing.push(size + '×' + size);
  } else {
    const long = Math.max(img.width, img.height), target = Math.min(long, size * 2);
    if (target !== long) { img = resize(img, img.width >= img.height ? { width: target } : { height: target }); finishing.push('long edge ' + target + ' px'); }
  }
  const png = await encodePng(img);
  return { img, png, width: img.width, height: img.height, transparent: asCutout, finishing };
}

/** A contact sheet: every finished image on a dark studio backdrop, in a tidy grid. */
export async function contactSheet(images, { cell = 256, gap = 24, cols = 0, background = [17, 16, 22] } = {}) {
  const list = images.filter(Boolean).slice(0, 48);
  if (!list.length) return null;
  const c = cols || Math.min(6, Math.ceil(Math.sqrt(list.length * 1.6)));
  const rows = Math.ceil(list.length / c);
  const W = c * cell + (c + 1) * gap, H = rows * cell + (rows + 1) * gap;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // soft vignette so the sheet reads like a presentation board
    const dx = x / W - 0.5, dy = y / H - 0.4, v = 1 - Math.min(0.45, Math.sqrt(dx * dx + dy * dy) * 0.55);
    const i = (y * W + x) * 4; data[i] = background[0] * v + 6 * (1 - v); data[i + 1] = background[1] * v + 5 * (1 - v); data[i + 2] = background[2] * v + 8 * (1 - v); data[i + 3] = 255;
  }
  list.forEach((src, k) => {
    const fitted = resize(src, { width: cell, height: cell, fit: 'contain' });
    const ox = gap + (k % c) * (cell + gap), oy = gap + Math.floor(k / c) * (cell + gap);
    // cell plate
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) { const i = ((oy + y) * W + ox + x) * 4; data[i] += 7; data[i + 1] += 7; data[i + 2] += 9; }
    for (let y = 0; y < fitted.height; y++) for (let x = 0; x < fitted.width; x++) {
      const s = (y * fitted.width + x) * 4, a = fitted.data[s + 3] / 255; if (!a) continue;
      const i = ((oy + y) * W + ox + x) * 4;
      for (let ch = 0; ch < 3; ch++) data[i + ch] = fitted.data[s + ch] * a + data[i + ch] * (1 - a);
    }
  });
  return { png: await encodePng({ width: W, height: H, data }), width: W, height: H, cols: c, rows };
}

// ---------- ZIP (stored, CRC-32, UTF-8 names) ----------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
/** zipStore([{ name, bytes }]) → Uint8Array. PNG/JPEG are already compressed, so entries are stored. */
export function zipStore(entries, date = new Date('2026-01-01T00:00:00Z')) {
  const enc = new TextEncoder();
  const dosTime = ((date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1)) & 0xffff;
  const dosDate = (((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate()) & 0xffff;
  const locals = [], centrals = []; let offset = 0;
  for (const entry of entries) {
    const name = enc.encode(entry.name), data = entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes), crc = crc32(data);
    const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true); lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true); local.set(name, 30);
    const central = new Uint8Array(46 + name.length), cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); central.set(name, 46);
    locals.push(local, data); centrals.push(central); offset += local.length + data.length;
  }
  const centralSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22); let p = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, p); p += part.length; }
  return out;
}

const slug = s => String(s || 'pack').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'pack';
const extOf = type => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif' }[type] || 'bin');

/**
 * buildAssetPack({ title, items: [{ assetId, role, kind, contentType, bytes, sha256 }], size, includeSources, styleNote })
 * → { packId, files: [{ name, bytes, contentType }], zip, manifest, items, skipped }
 */
export async function buildAssetPack({ title, items, size = 512, includeSources = true, styleNote = '', now = Date.now() } = {}) {
  if (typeof title !== 'string' || !title.trim()) throw new Error('ASSET_PACK_TITLE_REQUIRED');
  if (!Array.isArray(items) || !items.length) throw new Error('ASSET_PACK_EMPTY');
  if (![256, 512, 1024].includes(size)) throw new Error('ASSET_PACK_SIZE_INVALID');
  const base = slug(title);
  const finished = [], skipped = [], files = [];
  for (const item of items.slice(0, 48)) {
    const bytes = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes);
    if (item.sha256 && sha256(bytes) !== item.sha256) { skipped.push({ assetId: item.assetId, reason: 'HASH_MISMATCH' }); continue; }
    const wide = ['background', 'environment', 'tileset'].includes(item.kind);
    try {
      const out = await finishPackImage(bytes, { size, mode: wide ? 'full' : 'auto' });
      const folder = wide ? 'backgrounds' : 'symbols';
      const name = folder + '/' + slug(item.assetId) + '.png';
      files.push({ name, bytes: out.png, contentType: 'image/png' });
      if (includeSources) files.push({ name: 'source/' + slug(item.assetId) + '.' + extOf(item.contentType), bytes, contentType: item.contentType });
      finished.push({ assetId: item.assetId, role: item.role ?? null, kind: item.kind ?? null, file: name, width: out.width, height: out.height, transparent: out.transparent, finishing: out.finishing, sha256: sha256(out.png), sourceSha256: sha256(bytes), img: out.img });
    } catch (error) {
      // An image the finisher cannot decode still ships, untouched.
      files.push({ name: 'source/' + slug(item.assetId) + '.' + extOf(item.contentType), bytes, contentType: item.contentType });
      skipped.push({ assetId: item.assetId, reason: String(error.message || 'FINISH_FAILED').slice(0, 60) });
    }
  }
  if (!finished.length && !files.length) throw new Error('ASSET_PACK_EMPTY');
  const sheet = await contactSheet(finished.filter(f => f.transparent).map(f => f.img));
  if (sheet) files.push({ name: 'contact-sheet.png', bytes: sheet.png, contentType: 'image/png' });
  const packId = base + '-' + sha256(new TextEncoder().encode(finished.map(f => f.sha256).join(',') + title)).slice(0, 10);
  const manifest = {
    schema: 'nyaninja/asset-pack/v1', packId, title: title.trim().slice(0, 100), createdAt: new Date(now).toISOString(), size,
    style: String(styleNote || '').slice(0, 400), count: finished.length,
    items: finished.map(({ img, ...rest }) => rest), skipped
  };
  const readme = [title.trim(), '', 'Asset pack by NyaNinja.', '', 'symbols/      transparent PNG, ' + size + '×' + size + ', trimmed and centred with an even margin',
    'backgrounds/  full scenes, long edge up to ' + size * 2 + ' px', includeSources ? 'source/       the original generated files, untouched' : '', 'contact-sheet.png  every symbol on one board', 'manifest.json      roles, sizes, finishing and SHA-256 of every file',
    '', 'Original art generated for this project. Check the image model provider\'s terms before commercial use.'].filter(line => line !== '').join('\n') + '\n';
  files.push({ name: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n'), contentType: 'application/json' });
  files.push({ name: 'README.txt', bytes: new TextEncoder().encode(readme), contentType: 'text/plain' });
  const zip = zipStore(files.map(f => ({ name: packId + '/' + f.name, bytes: f.bytes })));
  return { packId, files, zip, manifest, items: manifest.items, skipped, contactSheet: sheet ? { width: sheet.width, height: sheet.height } : null };
}
