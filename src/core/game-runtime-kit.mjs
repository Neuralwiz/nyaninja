/**
 * NyaKit: the self-contained runtime NyaNinja installs into generated games.
 *
 * It does four jobs that the Ashen Crown test showed models cannot do reliably
 * on their own, and that the playtest ledger depends on:
 *  1. Sprites: generated rasters arrive as JPEG on a flat background. The kit
 *     removes the background (edge flood fill with a soft matte), trims, anchors
 *     at the feet and normalises height, so a set of separately generated images
 *     reads as one cast. Pose variants become animation frames; a single image
 *     still gets procedural idle/walk/attack/hit/death motion.
 *  2. Procedural effects: particles, light, fog, hit flash, screen shake and
 *     floating numbers, so missing art never degrades into flat rectangles.
 *  3. Sound: a tiny WebAudio synth for combat, pickups and ambience.
 *  4. Proof: window.__NYANINJA_GAMEPLAY__ (the playtest contract) merged with
 *     render telemetry: how each named entity type was actually drawn, which
 *     animation states were shown and the asset QA report. The playtest uses this
 *     to prove or refute visual claims; the game cannot fake it without drawing.
 *
 * The source is installed as a plain script (window.NyaKit). No dependencies,
 * no network, deterministic where it matters (seeded RNG).
 */
export function installNyaKit(root) {
  'use strict';
  if (!root || root.NyaKit) return root && root.NyaKit;
  const doc = root.document;
  const now = () => (root.performance && typeof root.performance.now === 'function' ? root.performance.now() : Date.now());
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- deterministic RNG ----------
  function rng(seed) {
    let s = (Number(seed) >>> 0) || 0x9e3779b9;
    const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
    next.range = (a, b) => a + (b - a) * next();
    next.int = (a, b) => Math.floor(next.range(a, b + 1));
    next.pick = list => list[Math.floor(next() * list.length)];
    return next;
  }

  // ---------- telemetry ----------
  const telemetry = {
    entityModes: Object.create(null),   // type -> { sprite, vfx, shape, lastMode, lastAt }
    animStates: Object.create(null),    // type -> Set(states)
    animFrames: Object.create(null),    // type -> state -> actually drawn frame indices
    audio: { played: 0, unlocked: false, kinds: Object.create(null) },
    particles: 0,
    lightPasses: 0,
    fogPasses: 0,
    input: { events: 0 },
    actions: { started: 0, phase: 'idle' }
  };
  function markEntity(type, mode) {
    if (typeof type !== 'string' || !type) return;
    const key = type.slice(0, 48);
    const row = telemetry.entityModes[key] || (telemetry.entityModes[key] = { sprite: 0, vfx: 0, shape: 0, lastMode: null, lastAt: 0 });
    const m = mode === 'sprite' || mode === 'vfx' ? mode : 'shape';
    row[m]++; row.lastMode = m; row.lastAt = now();
  }
  function markAnim(type, state) {
    if (!type || !state) return;
    const key = String(type).slice(0, 48);
    const set = telemetry.animStates[key] || (telemetry.animStates[key] = new Set());
    if (set.size < 12) set.add(String(state).slice(0, 24));
  }
  function markAnimFrame(type, state, index, count, loop, evidence = null) {
    if (!type || !state || !Number.isSafeInteger(index) || !Number.isSafeInteger(count) || count < 1) return;
    const key = String(type).slice(0, 48);
    const byState = telemetry.animFrames[key] || (telemetry.animFrames[key] = Object.create(null));
    const stateKey = String(state).slice(0, 24);
    const row = byState[stateKey] || (byState[stateKey] = { frames: new Set(), assets: Object.create(null), draws: 0, frameCount: count, loop: Boolean(loop), lastFrame: null });
    row.draws = Math.min(1_000_000, row.draws + 1);
    row.frameCount = Math.max(row.frameCount, count);
    row.loop = Boolean(loop);
    row.lastFrame = index;
    if (row.frames.size < 64) row.frames.add(index);
    if (evidence?.assetId && evidence?.sha256 && Object.keys(row.assets).length < 64) row.assets[index] = { frameIndex: index, assetId: evidence.assetId, sha256: evidence.sha256, ...(evidence.sequenceId ? { sequenceId: evidence.sequenceId } : {}) };
  }

  // ---------- in-game readability ----------
  // How large each entity type really is on screen (CSS px) and how much it stands out from what
  // is behind it. Size comes from the real draw transform and is cheap, so it is always on. Colour
  // sampling reads canvas pixels, which can slow a canvas down, so it only runs while a playtest
  // has switched it on: players never pay for it.
  const readable = Object.create(null);
  let measuring = false;
  const READ_SAMPLE_MS = 600, READ_KEEP = 15;
  const keep = (list, value) => { list.push(value); if (list.length > READ_KEEP) list.shift(); };
  const median = list => { if (!list.length) return null; const v = list.slice().sort((a, b) => a - b); return v[v.length >> 1]; };
  const luminance = c => { const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]); };
  function averageColor(data, opaqueOnly) {
    let r = 0, g = 0, b = 0, n = 0;
    const step = Math.max(1, Math.floor(data.length / 4 / 3000)) * 4;
    for (let i = 0; i < data.length; i += step) { if (opaqueOnly && data[i + 3] < 128) continue; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    return n ? [r / n, g / n, b / n] : null;
  }
  function spriteColor(f) {
    if (f._avgColor !== undefined) return f._avgColor;
    try { f._avgColor = averageColor(f.canvas.getContext('2d').getImageData(0, 0, f.canvas.width, f.canvas.height).data, true); }
    catch { f._avgColor = null; }
    return f._avgColor;
  }
  function measureDraw(ctx, type, f) {
    if (!ctx || !ctx.canvas || typeof ctx.getTransform !== 'function') return;
    const key = String(type).slice(0, 48);
    const row = readable[key] || (readable[key] = { heights: [], widths: [], bg: null, fg: null, samples: 0, last: 0, canvas: null, blocked: false });
    const t = now();
    if (t - row.last < READ_SAMPLE_MS) return;
    row.last = t;
    const m = ctx.getTransform();
    const corners = [[-f.anchorX, -f.anchorY], [f.width - f.anchorX, -f.anchorY], [-f.anchorX, f.height - f.anchorY], [f.width - f.anchorX, f.height - f.anchorY]]
      .map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
    const left = Math.min(...xs), top = Math.min(...ys), w = Math.max(...xs) - left, h = Math.max(...ys) - top;
    if (!(w > 0 && h > 0)) return;
    row.canvas = ctx.canvas; row.samples++;
    keep(row.heights, h); keep(row.widths, w);
    if (!measuring || row.blocked) return;
    const x0 = Math.max(0, Math.floor(left)), y0 = Math.max(0, Math.floor(top));
    const x1 = Math.min(ctx.canvas.width, Math.ceil(left + w)), y1 = Math.min(ctx.canvas.height, Math.ceil(top + h));
    if (x1 - x0 < 2 || y1 - y0 < 2 || (x1 - x0) * (y1 - y0) > 640 * 640) return;
    try {
      // Read before the sprite is drawn: this is exactly what the player sees it against.
      const bg = averageColor(ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data, false);
      if (bg) row.bg = row.bg ? row.bg.map((v, i) => v * 0.6 + bg[i] * 0.4) : bg;
    } catch { row.blocked = true; }
    const fg = spriteColor(f);
    if (fg) row.fg = fg;
  }
  function readabilityReport() {
    // A page without a mobile viewport tag is laid out wide and zoomed out on a phone: what the
    // player sees is the CSS size times that zoom, so the report is in real on-screen pixels.
    const zoom = root.visualViewport && Number(root.visualViewport.scale) > 0 ? Number(root.visualViewport.scale) : 1;
    const vw = (root.innerWidth || 0) * zoom, vh = (root.innerHeight || 0) * zoom;
    const entities = {};
    for (const [type, row] of Object.entries(readable).slice(0, 16)) {
      if (!row.samples) continue;
      const rect = row.canvas && typeof row.canvas.getBoundingClientRect === 'function' ? row.canvas.getBoundingClientRect() : null;
      const scale = (rect && row.canvas.width ? rect.width / row.canvas.width : 1) * zoom;
      const h = median(row.heights) * scale, w = median(row.widths) * scale;
      const out = { cssHeight: Math.round(h * 10) / 10, cssWidth: Math.round(w * 10) / 10, viewportShare: vh ? Math.round((h / vh) * 1000) / 1000 : null, samples: row.samples };
      if (row.fg && row.bg) {
        const l1 = luminance(row.fg), l2 = luminance(row.bg);
        out.contrast = Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
        out.colorDistance = Math.round((Math.hypot(row.fg[0] - row.bg[0], row.fg[1] - row.bg[1], row.fg[2] - row.bg[2]) / 441.7) * 100) / 100;
      } else if (row.blocked) out.colorUnreadable = true;
      entities[type] = out;
    }
    return { viewport: { w: Math.round(vw), h: Math.round(vh), dpr: root.devicePixelRatio || 1, zoom: Math.round(zoom * 1000) / 1000 }, measuring, entities };
  }
  function measureReadability(on = true) {
    measuring = Boolean(on);
    for (const key of Object.keys(readable)) delete readable[key];
    return measuring;
  }
  // A new screen size is a new measurement: a phone result is never mixed with a desktop one.
  if (typeof root.addEventListener === 'function') root.addEventListener('resize', () => { for (const key of Object.keys(readable)) delete readable[key]; });

  // ---------- canvas helpers ----------
  function makeCanvas(w, h) {
    if (typeof root.OffscreenCanvas === 'function' && !doc) return new root.OffscreenCanvas(w, h);
    const c = doc.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  function loadImage(url) {
    // Atlas frames are cropped from an already decoded image into an in-memory canvas.
    // Accept that canvas directly so one atlas is decoded once, not once per frame.
    if (url && typeof url === 'object' && Number.isFinite(url.width) &&
        Number.isFinite(url.height) && typeof url.getContext === 'function') return Promise.resolve(url);
    return new Promise((resolve, reject) => {
      const img = new root.Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('NYAKIT_IMAGE_LOAD_FAILED:' + String(url).slice(0, 120)));
      img.src = url;
    });
  }

  // ---------- background removal ----------
  // Flood fill from the border with a colour tolerance, so interior pixels of the
  // same colour (eyes, highlights) survive. Edge pixels get a soft matte and
  // colour spill toward the key is reduced.
  function removeBackground(data, w, h, opts = {}) {
    const tol = clamp(Number(opts.tolerance) || 58, 8, 160);
    const soft = clamp(Number(opts.softness) || 34, 0, 120);
    const px = i => [data[i], data[i + 1], data[i + 2]];
    // Key colour: median of border pixels.
    const border = [];
    const step = Math.max(1, Math.floor((w + h) / 400));
    for (let x = 0; x < w; x += step) { border.push(px((x) * 4), px(((h - 1) * w + x) * 4)); }
    for (let y = 0; y < h; y += step) { border.push(px((y * w) * 4), px((y * w + w - 1) * 4)); }
    const med = c => { const v = border.map(p => p[c]).sort((a, b) => a - b); return v[v.length >> 1]; };
    const key = [med(0), med(1), med(2)];
    const dist = i => { const dr = data[i] - key[0], dg = data[i + 1] - key[1], db = data[i + 2] - key[2]; return Math.sqrt(dr * dr + dg * dg + db * db); };
    let uniform = 0;
    for (const p of border) { const dr = p[0] - key[0], dg = p[1] - key[1], db = p[2] - key[2]; if (Math.sqrt(dr * dr + dg * dg + db * db) < tol) uniform++; }
    const borderUniformity = border.length ? uniform / border.length : 0;
    // Already transparent?
    let alphaBorder = 0;
    for (let x = 0; x < w; x += step) if (data[(x) * 4 + 3] < 16) alphaBorder++;
    if (alphaBorder > (w / step) * 0.6) return { keyed: false, hadAlpha: true, key, borderUniformity, removed: 0 };
    // JPEG chroma keys often drift; allow slightly busier borders before bail-out.
    if (borderUniformity < 0.45) return { keyed: false, hadAlpha: false, key, borderUniformity, removed: 0 };
    const visited = new Uint8Array(w * h);
    const stack = [];
    const pushIf = (x, y) => { if (x < 0 || y < 0 || x >= w || y >= h) return; const p = y * w + x; if (visited[p]) return; if (dist(p * 4) < tol + soft) { visited[p] = 1; stack.push(p); } };
    for (let x = 0; x < w; x++) { pushIf(x, 0); pushIf(x, h - 1); }
    for (let y = 0; y < h; y++) { pushIf(0, y); pushIf(w - 1, y); }
    let removed = 0;
    while (stack.length) {
      const p = stack.pop();
      const i = p * 4;
      const d = dist(i);
      if (d < tol) { data[i + 3] = 0; removed++; }
      else {
        const a = clamp((d - tol) / Math.max(1, soft), 0, 1);
        data[i + 3] = Math.round(data[i + 3] * a);
        // Despill: pull the pixel away from the key colour.
        for (let c = 0; c < 3; c++) data[i + c] = clamp(Math.round((data[i + c] - key[c] * (1 - a)) / Math.max(0.35, a)), 0, 255);
        continue; // do not expand past the matte edge
      }
      const x = p % w, y = (p / w) | 0;
      pushIf(x + 1, y); pushIf(x - 1, y); pushIf(x, y + 1); pushIf(x, y - 1);
    }
    return { keyed: removed > 0, hadAlpha: false, key, borderUniformity, removed };
  }
  function alphaBounds(data, w, h, threshold = 24) {
    let minX = w, minY = h, maxX = -1, maxY = -1, opaque = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > threshold) { opaque++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, opaque };
  }
  // A whole animation sheet loaded as one sprite still keys cleanly, then draws every
  // pose at once. Count separated opaque bands on the long axis after the cutout.
  function looksLikeSpriteSheet(data, w, h) {
    const aspect = w / Math.max(1, h);
    if (aspect < 1.7 && aspect > 0.58) return false;
    const alongX = aspect >= 1.7;
    const length = alongX ? w : h, cross = alongX ? h : w;
    const occupied = new Array(length).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 24) occupied[alongX ? x : y]++;
    }
    const minGap = Math.max(2, Math.round(Math.min(w, h) * 0.04));
    let bands = 0, inBand = false, gap = 0;
    for (let i = 0; i < length; i++) {
      if (occupied[i] > cross * 0.08) { if (!inBand) { bands++; inBand = true; } gap = 0; }
      else if (inBand && ++gap >= minGap) inBand = false;
    }
    return bands >= 3;
  }

  // ---------- sprites ----------
  const sprites = Object.create(null);
  const animationClocks = new Map();
  const qaRows = [];
  const MAX_WORK = 1024;
  async function loadSprite(id, url, opts = {}) {
    if (typeof id !== 'string' || !id) throw new Error('NYAKIT_SPRITE_ID_REQUIRED');
    const kind = opts.kind || 'sprite';
    const worldSprite = kind !== 'tile' && kind !== 'background';
    const requestedHeight = Number(opts.height);
    if (worldSprite && (!Number.isFinite(requestedHeight) || requestedHeight <= 0 || requestedHeight > 4096)) {
      throw new Error('NYAKIT_SPRITE_WORLD_HEIGHT_REQUIRED');
    }
    const img = await loadImage(url);
    const scale = Math.min(1, MAX_WORK / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
    const work = makeCanvas(w, h);
    const wctx = work.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(img, 0, 0, w, h);
    if (opts.pivot !== undefined && (!opts.pivot || typeof opts.pivot !== 'object' || Array.isArray(opts.pivot) ||
        Object.keys(opts.pivot).some(key => !['x','y'].includes(key)) ||
        !Number.isFinite(opts.pivot.x) || !Number.isFinite(opts.pivot.y) ||
        opts.pivot.x < 0 || opts.pivot.x > 1 || opts.pivot.y < 0 || opts.pivot.y > 1)) {
      throw new Error('NYAKIT_SPRITE_PIVOT_INVALID');
    }
    const evidence = opts.assetEvidence;
    if (evidence !== undefined && (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
        typeof evidence.assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(evidence.assetId) ||
        typeof evidence.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(evidence.sha256))) {
      throw new Error('NYAKIT_ASSET_EVIDENCE_INVALID');
    }
    const qa = { id, url: String(opts.sourceLabel ?? (typeof url === 'string' ? url : '[in-memory image source]')).slice(0, 320), kind, ...(evidence ? { assetEvidence: { assetId: evidence.assetId, sha256: evidence.sha256, ...(evidence.sequenceId ? { sequenceId: String(evidence.sequenceId).slice(0, 64) } : {}), ...(Number.isSafeInteger(evidence.frameIndex) ? { frameIndex: evidence.frameIndex } : {}) } } : {}), sourceWidth: img.naturalWidth || img.width, sourceHeight: img.naturalHeight || img.height, issues: [] };
    let canvas = work, anchorX = w / 2, anchorY = h;
    if (kind === 'tile' || kind === 'background' || kind === 'portrait' || opts.key === false) {
      if (kind === 'tile') {
        const seam = tileSeamScore(wctx, w, h);
        qa.seam = Math.round(seam * 1000) / 1000;
        if (seam > 0.12 && opts.fixSeams !== false) { canvas = makeTileable(work); qa.seamFixed = true; }
        else if (seam > 0.12) qa.issues.push('TILE_SEAM_VISIBLE');
      }
      qa.keyed = false; qa.alphaCoverage = 1;
      if (opts.pivot) { anchorX = opts.pivot.x * w; anchorY = opts.pivot.y * h; }
    } else {
      let image;
      try { image = wctx.getImageData(0, 0, w, h); } catch { image = null; qa.issues.push('PIXELS_UNREADABLE'); }
      if (image) {
        const res = removeBackground(image.data, w, h, opts);
        qa.keyed = res.keyed; qa.hadAlpha = res.hadAlpha; qa.borderUniformity = Math.round(res.borderUniformity * 100) / 100;
        if (!res.keyed && !res.hadAlpha) {
          qa.issues.push('BACKGROUND_NOT_REMOVED');
          qaRows.push(qa);
          throw new Error('NYAKIT_SPRITE_BACKGROUND_NOT_REMOVED');
        }
        let edgeOpaque = 0, edgeSamples = 0;
        for (let x = 0; x < w; x++) {
          if (image.data[x * 4 + 3] > 24) edgeOpaque++;
          if (image.data[((h - 1) * w + x) * 4 + 3] > 24) edgeOpaque++;
          edgeSamples += 2;
        }
        for (let y = 1; y < h - 1; y++) {
          if (image.data[(y * w) * 4 + 3] > 24) edgeOpaque++;
          if (image.data[(y * w + w - 1) * 4 + 3] > 24) edgeOpaque++;
          edgeSamples += 2;
        }
        qa.edgeOpaqueCoverage = edgeSamples ? Math.round(edgeOpaque / edgeSamples * 1000) / 1000 : 1;
        if (qa.edgeOpaqueCoverage > 0.08) {
          qa.issues.push('BACKGROUND_REMAINS_AT_EDGE');
          qaRows.push(qa);
          throw new Error('NYAKIT_SPRITE_BACKGROUND_REMAINS');
        }
        wctx.putImageData(image, 0, 0);
        const b = alphaBounds(image.data, w, h);
        if (!b) {
          qa.issues.push('SPRITE_EMPTY_AFTER_KEY');
          qaRows.push(qa);
          throw new Error('NYAKIT_SPRITE_EMPTY_AFTER_KEY');
        }
        else {
          qa.alphaCoverage = Math.round((b.opaque / (b.w * b.h)) * 100) / 100;
          qa.trim = { x: b.x, y: b.y, w: b.w, h: b.h };
          qa.visibleBounds = { x: b.x, y: b.y, width: b.w, height: b.h };
          qa.canvasCoverage = Math.round((b.w * b.h) / (w * h) * 1000) / 1000;
          if (looksLikeSpriteSheet(image.data, w, h)) qa.issues.push('SPRITE_SHEET_LIKELY');
          if (b.w * b.h > w * h * 0.97 && !res.hadAlpha) {
            qa.issues.push('SPRITE_FILLS_FRAME');
            qaRows.push(qa);
            throw new Error('NYAKIT_SPRITE_FILLS_FRAME');
          }
          const pad = 2;
          const tw = b.w + pad * 2, th = b.h + pad * 2;
          // Normalize the visible figure height, not the padded crop height. The old
          // formula made the foot anchor depend on each pose's trimmed silhouette
          // (pad * scale), which caused subtle vertical jitter between animation frames.
          const target = Number(opts.height) > 0 ? Number(opts.height) : b.h;
          const s = target / b.h;
          canvas = makeCanvas(Math.max(1, Math.round(tw * s)), Math.max(1, Math.round(th * s)));
          const cctx = canvas.getContext('2d');
          cctx.imageSmoothingEnabled = true;
          cctx.drawImage(work, b.x - pad, b.y - pad, tw, th, 0, 0, canvas.width, canvas.height);
          anchorX = opts.pivot ? (opts.pivot.x * w - (b.x - pad)) * s : canvas.width / 2;
          anchorY = opts.pivot ? (opts.pivot.y * h - (b.y - pad)) * s : opts.anchor === 'center' ? canvas.height / 2 : target;
        }
      } else {
        qaRows.push(qa);
        throw new Error('NYAKIT_SPRITE_PIXELS_UNREADABLE');
      }
    }
    const sprite = { id, canvas, width: canvas.width, height: canvas.height, anchorX, anchorY, qa, frames: null };
    sprites[id] = sprite;
    qaRows.push(qa);
    return sprite;
  }
  // Pose variants → one animation set with shared height and foot anchor.
  async function loadAnimation(id, states, opts = {}) {
    const height = Number(opts.height);
    if (!Number.isFinite(height) || height <= 0 || height > 4096) throw new Error('NYAKIT_SPRITE_WORLD_HEIGHT_REQUIRED');
    const out = { id, states: Object.create(null), height, fps: Number(opts.fps) || 8, fpsByState: Object.create(null), loopByState: Object.create(null) };
    for (const [state, urls] of Object.entries(states || {})) {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(state)) throw new Error('NYAKIT_ANIMATION_STATE_INVALID:' + state);
      const descriptor = urls && typeof urls === 'object' && !Array.isArray(urls) && Array.isArray(urls.frames) ? urls : null;
      const list = descriptor ? descriptor.frames.map(frame => frame && typeof frame.src === 'string' ? frame.src : null) : Array.isArray(urls) ? urls : [urls];
      if (!list.length || list.some(url => typeof url !== 'string' || !url)) throw new Error('NYAKIT_ANIMATION_FRAME_URL_INVALID:' + state);
      if (descriptor && descriptor.fps !== undefined && (!Number.isFinite(descriptor.fps) || descriptor.fps < 1 || descriptor.fps > 24)) throw new Error('NYAKIT_ANIMATION_FPS_INVALID:' + state);
      if (descriptor && descriptor.loop !== undefined && typeof descriptor.loop !== 'boolean') throw new Error('NYAKIT_ANIMATION_LOOP_INVALID:' + state);
      out.states[state] = [];
      for (let i = 0; i < list.length; i++) {
        const frameEvidence = descriptor?.frames?.[i];
        out.states[state].push(await loadSprite(id + ':' + state + ':' + i, list[i], { ...opts, height: out.height,
          ...(descriptor?.pivot ? { pivot: descriptor.pivot } : {}),
          ...(frameEvidence?.assetId && frameEvidence?.sha256 ? { assetEvidence: { assetId: frameEvidence.assetId, sha256: frameEvidence.sha256, sequenceId: descriptor.name || state, frameIndex: i } } : {}) }));
      }
      out.fpsByState[state] = descriptor?.fps ?? out.fps;
      out.loopByState[state] = descriptor?.loop ?? true;
    }
    if (!Object.keys(out.states).length) throw new Error('NYAKIT_ANIMATION_EMPTY');
    sprites[id] = out;
    return out;
  }
  // Procedural atlases contain many named frame rectangles in one immutable PNG.
  // Decode the atlas once, crop each referenced frame, and feed the crops through the
  // same sprite QA/anchor path used by ordinary animation sequences.
  async function loadAtlasAnimation(id, url, descriptor, opts = {}) {
    if (typeof id !== 'string' || !id || !descriptor || typeof descriptor !== 'object' ||
        descriptor.schema !== 'ninja-sprite/v1' ||
        !Number.isSafeInteger(descriptor.width) || !Number.isSafeInteger(descriptor.height) ||
        descriptor.width < 1 || descriptor.height < 1 || descriptor.width > 4096 || descriptor.height > 4096 ||
        descriptor.width * descriptor.height > 16777216 ||
        !Array.isArray(descriptor.frames) || descriptor.frames.length < 1 || descriptor.frames.length > 512 ||
        !descriptor.animations || typeof descriptor.animations !== 'object' || Array.isArray(descriptor.animations)) {
      throw new Error('NYAKIT_ATLAS_DESCRIPTOR_INVALID');
    }
    const pivot = opts.pivot ?? descriptor.pivot;
    if (!pivot || typeof pivot !== 'object' || Array.isArray(pivot) ||
        !Number.isFinite(pivot.x) || !Number.isFinite(pivot.y) ||
        pivot.x < 0 || pivot.x > 1 || pivot.y < 0 || pivot.y > 1) {
      throw new Error('NYAKIT_ATLAS_PIVOT_INVALID');
    }
    const evidence = opts.assetEvidence;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
        typeof evidence.assetId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(evidence.assetId) ||
        typeof evidence.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(evidence.sha256)) {
      throw new Error('NYAKIT_ATLAS_ASSET_EVIDENCE_REQUIRED');
    }
    const height = Number(opts.height);
    if (!Number.isFinite(height) || height <= 0 || height > 4096) throw new Error('NYAKIT_SPRITE_WORLD_HEIGHT_REQUIRED');
    const image = await loadImage(url);
    const imageWidth = image.naturalWidth || image.width, imageHeight = image.naturalHeight || image.height;
    if (imageWidth !== descriptor.width || imageHeight !== descriptor.height) throw new Error('NYAKIT_ATLAS_DIMENSIONS_MISMATCH');
    const frameByName = new Map();
    let totalFramePixels = 0;
    for (const frame of descriptor.frames) {
      if (!frame || typeof frame.name !== 'string' || !frame.name || frameByName.has(frame.name) ||
          !Number.isSafeInteger(frame.x) || !Number.isSafeInteger(frame.y) ||
          !Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height) ||
          frame.x < 0 || frame.y < 0 || frame.width < 1 || frame.height < 1 ||
          frame.x + frame.width > descriptor.width || frame.y + frame.height > descriptor.height ||
          frame.width * frame.height > 1048576) {
        throw new Error('NYAKIT_ATLAS_FRAME_INVALID');
      }
      totalFramePixels += frame.width * frame.height;
      if (totalFramePixels > 16777216) throw new Error('NYAKIT_ATLAS_FRAME_BUDGET_EXCEEDED');
      frameByName.set(frame.name, frame);
    }
    const out = { id, states: Object.create(null), height, fps: Number(opts.fps) || 8,
      fpsByState: Object.create(null), loopByState: Object.create(null) };
    for (const [state, animation] of Object.entries(descriptor.animations)) {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(state) || !animation ||
          !Array.isArray(animation.frames) || animation.frames.length < 1 || animation.frames.length > 64 ||
          !Number.isSafeInteger(animation.fps) || animation.fps < 1 || animation.fps > 24 ||
          (animation.loop !== undefined && typeof animation.loop !== 'boolean')) {
        throw new Error('NYAKIT_ATLAS_ANIMATION_INVALID:' + state);
      }
      out.states[state] = [];
      for (let index = 0; index < animation.frames.length; index++) {
        const name = animation.frames[index], rect = frameByName.get(name);
        if (!rect) throw new Error('NYAKIT_ATLAS_FRAME_REFERENCE_INVALID:' + state + ':' + name);
        const crop = makeCanvas(rect.width, rect.height);
        const cropContext = crop.getContext('2d');
        if (!cropContext) throw new Error('NYAKIT_ATLAS_CANVAS_UNAVAILABLE');
        cropContext.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
        out.states[state].push(await loadSprite(id + ':' + state + ':' + index, crop, {
          ...opts, height, pivot,
          sourceLabel: 'atlas:' + evidence.assetId + '/' + name,
          assetEvidence: { assetId: evidence.assetId, sha256: evidence.sha256, sequenceId: state, frameIndex: index }
        }));
      }
      out.fpsByState[state] = animation.fps;
      out.loopByState[state] = animation.loop !== false;
    }
    if (!Object.keys(out.states).length) throw new Error('NYAKIT_ATLAS_ANIMATIONS_EMPTY');
    sprites[id] = out;
    return out;
  }

  function tileSeamScore(ctx, w, h) {
    try {
      const d = ctx.getImageData(0, 0, w, h).data;
      let diff = 0, n = 0;
      for (let y = 0; y < h; y += 2) { const a = (y * w) * 4, b = (y * w + w - 1) * 4; for (let c = 0; c < 3; c++) diff += Math.abs(d[a + c] - d[b + c]); n += 3; }
      for (let x = 0; x < w; x += 2) { const a = x * 4, b = ((h - 1) * w + x) * 4; for (let c = 0; c < 3; c++) diff += Math.abs(d[a + c] - d[b + c]); n += 3; }
      return n ? diff / n / 255 : 0;
    } catch { return 0; }
  }
  // Offset-and-blend: makes any texture wrap without a visible seam.
  function makeTileable(src) {
    const w = src.width, h = src.height;
    const out = makeCanvas(w, h);
    const ctx = out.getContext('2d');
    ctx.drawImage(src, 0, 0);
    const shifted = makeCanvas(w, h);
    const sctx = shifted.getContext('2d');
    const hw = w >> 1, hh = h >> 1;
    sctx.drawImage(src, hw, hh, w - hw, h - hh, 0, 0, w - hw, h - hh);
    sctx.drawImage(src, 0, hh, hw, h - hh, w - hw, 0, hw, h - hh);
    sctx.drawImage(src, hw, 0, w - hw, hh, 0, h - hh, w - hw, hh);
    sctx.drawImage(src, 0, 0, hw, hh, w - hw, h - hh, hw, hh);
    // Feathered mask: original in the middle, shifted copy at the borders.
    const mask = makeCanvas(w, h);
    const mctx = mask.getContext('2d');
    const g = mctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.18, w / 2, h / 2, Math.min(w, h) * 0.62);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,1)');
    mctx.fillStyle = g; mctx.fillRect(0, 0, w, h);
    mctx.globalCompositeOperation = 'source-in';
    mctx.drawImage(shifted, 0, 0);
    ctx.drawImage(mask, 0, 0);
    return out;
  }
  function pattern(ctx, id) {
    const s = sprites[id];
    if (!s || !s.canvas) return null;
    return s._pattern || (s._pattern = ctx.createPattern(s.canvas, 'repeat'));
  }

  // ---------- drawing with procedural animation ----------
  function frameFor(spr, state, t) {
    if (spr && spr.states) {
      const selectedState = spr.states[state] ? state : state === 'run' && spr.states.walk ? 'walk' : spr.states.idle ? 'idle' : Object.keys(spr.states)[0];
      const frames = spr.states[selectedState];
      if (!Array.isArray(frames) || !frames.length) return { sprite: null, native: false };
      const fps = spr.fpsByState?.[selectedState] || spr.fps || 8;
      const frame = Math.floor((Math.max(0, t) / 1000) * fps);
      const loop = spr.loopByState?.[selectedState] !== false;
      const index = loop ? frame % frames.length : Math.min(frame, frames.length - 1);
      return { sprite: frames[index], native: Boolean(spr.states[state]), state: selectedState, frameIndex: index, frameCount: frames.length, loop };
    }
    return { sprite: spr, native: false, state: null, frameIndex: null, frameCount: 1, loop: true };
  }
  /**
   * draw(ctx, idOrSprite, x, y, { type, animationId, animationTime, state, t, scale, flip, alpha, flash, facing })
   * `type` names the game entity (e.g. "player", "enemy:hound", "boss", "loot:potion").
   */
  function draw(ctx, ref, x, y, o = {}) {
    const spr = typeof ref === 'string' ? sprites[ref] : ref;
    const type = o.type || (typeof ref === 'string' ? ref : 'entity');
    const state = o.state || 'idle';
    const t = Number.isFinite(o.t) ? o.t : now();
    markAnim(type, state);
    if (!spr) { markEntity(type, 'shape'); return false; }
    let frameTime = t;
    if (spr.states) {
      const selectedState = spr.states[state] ? state : state === 'run' && spr.states.walk ? 'walk' : spr.states.idle ? 'idle' : Object.keys(spr.states)[0];
      const clockId = String(o.animationId || type).slice(0, 120);
      let clock = animationClocks.get(clockId);
      if (!clock || clock.state !== selectedState || clock.sprite !== spr) {
        clock = { state: selectedState, startedAt: t, sprite: spr };
        animationClocks.set(clockId, clock);
        if (animationClocks.size > 512) animationClocks.delete(animationClocks.keys().next().value);
      }
      if (spr.loopByState?.[selectedState] === false) {
        frameTime = Number.isFinite(o.animationTime) ? Math.max(0, o.animationTime) : Math.max(0, t - clock.startedAt);
      }
    }
    const { sprite: f, native, state: renderedState, frameIndex, frameCount, loop } = frameFor(spr, state, frameTime);
    if (!f || !f.canvas) { markEntity(type, 'shape'); return false; }
    markEntity(type, 'sprite');
    if (renderedState) markAnimFrame(type, renderedState, frameIndex, frameCount, loop, f.qa?.assetEvidence);
    const scale = Number(o.scale) || 1;
    let sx = scale, sy = scale, dx = 0, dy = 0, rot = 0, alpha = o.alpha == null ? 1 : o.alpha;
    const phase = (t / 1000) * Math.PI * 2;
    if (!native) {
      if (state === 'idle') { sy *= 1 + Math.sin(phase * 0.8) * 0.025; sx *= 1 - Math.sin(phase * 0.8) * 0.015; }
      else if (state === 'walk' || state === 'run') { dy = -Math.abs(Math.sin(phase * 2.2)) * 5 * scale; rot = Math.sin(phase * 2.2) * 0.06; }
      else if (state === 'attack') { const k = ((o.progress == null ? (t % 300) / 300 : o.progress)); dx = Math.sin(k * Math.PI) * 10 * scale * (o.flip ? -1 : 1); rot = (k - 0.5) * 0.35 * (o.flip ? -1 : 1); sx *= 1 + Math.sin(k * Math.PI) * 0.06; }
      else if (state === 'hit') { dx = Math.sin(phase * 9) * 3 * scale; }
      else if (state === 'death') { const k = clamp(o.progress == null ? 1 : o.progress, 0, 1); rot = k * 1.35 * (o.flip ? -1 : 1); alpha *= 1 - k * 0.7; dy = k * 6; }
    }
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x + dx, y + dy);
    if (rot) ctx.rotate(rot);
    ctx.scale(o.flip ? -sx : sx, sy);
    measureDraw(ctx, type, f);
    // Soft contact shadow grounds sprites in the scene.
    if (o.shadow !== false) {
      ctx.save(); ctx.scale(1, 0.32); ctx.globalAlpha *= 0.35; ctx.fillStyle = '#000';
      ctx.beginPath(); ctx.arc(0, 0, f.width * 0.32, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    ctx.drawImage(f.canvas, -f.anchorX, -f.anchorY);
    if (o.flash) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha *= clamp(o.flash, 0, 1);
      ctx.drawImage(f.canvas, -f.anchorX, -f.anchorY);
    }
    ctx.restore();
    return true;
  }
  /** Explicitly record a procedurally drawn entity (glow orb, spell, particle creature). */
  function drawVfxEntity(type) { markEntity(type, 'vfx'); }
  /** Call when an entity had to be drawn as a plain shape. The playtest reports it honestly. */
  function drawShapeEntity(type) { markEntity(type, 'shape'); }

  // ---------- particles ----------
  const parts = [];
  const particles = {
    emit(x, y, o = {}) {
      const n = clamp(o.count || 12, 1, 200);
      for (let i = 0; i < n && parts.length < 1500; i++) {
        const a = (o.angle ?? Math.random() * Math.PI * 2) + (Math.random() - 0.5) * (o.spread ?? Math.PI * 2);
        const sp = (o.speed || 120) * (0.4 + Math.random() * 0.8);
        parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: (o.life || 0.6) * (0.6 + Math.random() * 0.6), age: 0,
          size: (o.size || 3) * (0.6 + Math.random() * 0.8), color: o.color || '#ffb347', gravity: o.gravity || 0, drag: o.drag ?? 2, glow: o.glow !== false });
      }
      telemetry.particles += n;
    },
    update(dt) {
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]; p.age += dt;
        if (p.age >= p.life) { parts.splice(i, 1); continue; }
        p.vx *= Math.max(0, 1 - p.drag * dt); p.vy = p.vy * Math.max(0, 1 - p.drag * dt) + p.gravity * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
      }
    },
    draw(ctx) {
      ctx.save();
      for (const p of parts) {
        const k = 1 - p.age / p.life;
        ctx.globalAlpha = k;
        ctx.globalCompositeOperation = p.glow ? 'lighter' : 'source-over';
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + k * 0.5), 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    },
    get count() { return parts.length; }
  };

  // ---------- light and fog ----------
  let lightLayer = null;
  /** Darken the scene and punch warm light holes: lights = [{x,y,radius,color,intensity,flicker}] */
  function lighting(ctx, w, h, lights = [], o = {}) {
    if (!lightLayer || lightLayer.width !== w || lightLayer.height !== h) lightLayer = makeCanvas(w, h);
    const l = lightLayer.getContext('2d');
    l.globalCompositeOperation = 'source-over';
    l.clearRect(0, 0, w, h);
    l.fillStyle = o.ambient || 'rgba(10,11,14,0.72)';
    l.fillRect(0, 0, w, h);
    l.globalCompositeOperation = 'destination-out';
    const t = now() / 1000;
    for (const L of lights.slice(0, 64)) {
      const r = (L.radius || 160) * (L.flicker ? 1 + Math.sin(t * 13 + L.x) * 0.04 + Math.sin(t * 7.3 + L.y) * 0.03 : 1);
      const g = l.createRadialGradient(L.x, L.y, 0, L.x, L.y, r);
      g.addColorStop(0, 'rgba(0,0,0,' + clamp(L.intensity ?? 1, 0, 1) + ')'); g.addColorStop(1, 'rgba(0,0,0,0)');
      l.fillStyle = g; l.beginPath(); l.arc(L.x, L.y, r, 0, Math.PI * 2); l.fill();
    }
    ctx.drawImage(lightLayer, 0, 0);
    // Coloured glow on top.
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    for (const L of lights.slice(0, 64)) {
      if (!L.color) continue;
      const r = (L.radius || 160) * 0.7;
      const g = ctx.createRadialGradient(L.x, L.y, 0, L.x, L.y, r);
      g.addColorStop(0, L.color); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.35; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(L.x, L.y, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    telemetry.lightPasses++;
  }
  const fogBlobs = [];
  function fog(ctx, w, h, o = {}) {
    const r = rng(o.seed || 7);
    if (!fogBlobs.length) for (let i = 0; i < 18; i++) fogBlobs.push({ x: r() * w, y: r() * h, s: 120 + r() * 220, v: 6 + r() * 14 });
    const t = now() / 1000;
    ctx.save(); ctx.globalCompositeOperation = 'source-over';
    for (const b of fogBlobs) {
      const x = ((b.x + t * b.v) % (w + b.s * 2)) - b.s;
      const g = ctx.createRadialGradient(x, b.y, 0, x, b.y, b.s);
      g.addColorStop(0, o.color || 'rgba(180,176,168,0.09)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(x - b.s, b.y - b.s, b.s * 2, b.s * 2);
    }
    ctx.restore();
    telemetry.fogPasses++;
  }
  // ---------- juice ----------
  let shakeT = 0, shakeMag = 0;
  const floaters = [];
  const juice = {
    shake(mag = 6, dur = 0.18) { shakeMag = Math.max(shakeMag, mag); shakeT = Math.max(shakeT, dur); },
    applyShake(ctx, dt) { if (shakeT > 0) { shakeT -= dt; ctx.translate((Math.random() - 0.5) * shakeMag, (Math.random() - 0.5) * shakeMag); } else shakeMag = 0; },
    number(x, y, text, color = '#ffd27a') { if (floaters.length < 80) floaters.push({ x, y, text: String(text), color, age: 0 }); },
    update(dt) { for (let i = floaters.length - 1; i >= 0; i--) { floaters[i].age += dt; floaters[i].y -= 32 * dt; if (floaters[i].age > 0.9) floaters.splice(i, 1); } },
    draw(ctx) {
      ctx.save(); ctx.font = 'bold 16px system-ui, sans-serif'; ctx.textAlign = 'center';
      for (const f of floaters) { ctx.globalAlpha = 1 - f.age / 0.9; ctx.fillStyle = '#000'; ctx.fillText(f.text, f.x + 1, f.y + 1); ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, f.y); }
      ctx.restore();
    }
  };

  // ---------- audio ----------
  let actx = null, master = null;
  function audioCtx() {
    if (actx) return actx;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try { actx = new AC(); master = actx.createGain(); master.gain.value = 0.35; master.connect(actx.destination); } catch { actx = null; }
    return actx;
  }
  function unlockAudio() { const a = audioCtx(); if (a && a.state === 'suspended') a.resume().catch(() => {}); telemetry.audio.unlocked = Boolean(a); }
  if (root.addEventListener) { root.addEventListener('pointerdown', unlockAudio, { once: true }); root.addEventListener('keydown', unlockAudio, { once: true }); }
  const SFX = {
    swing: [['noise', 0.12, 900, 300, 0.5]], hit: [['square', 0.08, 180, 60, 0.6], ['noise', 0.06, 1800, 400, 0.4]],
    kill: [['saw', 0.25, 220, 40, 0.5]], pickup: [['sine', 0.09, 660, 990, 0.5], ['sine', 0.12, 990, 1320, 0.4]],
    levelup: [['triangle', 0.12, 440, 660, 0.5], ['triangle', 0.16, 660, 880, 0.5], ['triangle', 0.22, 880, 1320, 0.5]],
    hurt: [['square', 0.14, 140, 70, 0.6]], death: [['saw', 0.6, 200, 30, 0.6]], step: [['noise', 0.03, 300, 120, 0.15]],
    boss: [['saw', 0.8, 70, 45, 0.7]], door: [['triangle', 0.3, 120, 240, 0.4]], ui: [['sine', 0.05, 520, 520, 0.3]]
  };
  function sfx(kind = 'ui') {
    telemetry.audio.played++;
    telemetry.audio.kinds[kind] = (telemetry.audio.kinds[kind] || 0) + 1;
    const a = audioCtx();
    if (!a || a.state !== 'running') return false;
    let t0 = a.currentTime;
    for (const [wave, dur, f0, f1, vol] of SFX[kind] || SFX.ui) {
      const g = a.createGain();
      g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      let src;
      if (wave === 'noise') {
        const buf = a.createBuffer(1, Math.max(1, Math.floor(a.sampleRate * dur)), a.sampleRate);
        const ch = buf.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        src = a.createBufferSource(); src.buffer = buf;
        const f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(f0, t0); f.frequency.linearRampToValueAtTime(f1, t0 + dur);
        src.connect(f); f.connect(g);
      } else {
        src = a.createOscillator(); src.type = wave === 'saw' ? 'sawtooth' : wave;
        src.frequency.setValueAtTime(f0, t0); src.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
        src.connect(g);
      }
      g.connect(master); src.start(t0); src.stop(t0 + dur + 0.02);
      t0 += dur * 0.6;
    }
    return true;
  }

  // ---------- playtest contract ----------
  function toClient(canvas, x, y) {
    if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return { x, y };
    const r = canvas.getBoundingClientRect();
    return { x: Math.round(r.left + (x / (canvas.width || 1)) * r.width), y: Math.round(r.top + (y / (canvas.height || 1)) * r.height) };
  }
  function renderReport() {
    const modes = {};
    for (const [type, row] of Object.entries(telemetry.entityModes)) modes[type] = { mode: row.shape > 0 && row.sprite === 0 && row.vfx === 0 ? 'shape' : row.lastMode, sprite: row.sprite, vfx: row.vfx, shape: row.shape };
    const anim = {};
    for (const [type, set] of Object.entries(telemetry.animStates)) anim[type] = [...set];
    const animationFrames = {};
    for (const [type, states] of Object.entries(telemetry.animFrames)) {
      animationFrames[type] = {};
      for (const [state, row] of Object.entries(states)) animationFrames[type][state] = {
        frameCount: row.frameCount, framesDrawn: row.frames.size, frameIndices: [...row.frames].sort((a, b) => a - b),
        draws: row.draws, lastFrame: row.lastFrame, loop: row.loop, animated: row.frames.size > 1,
        assets: Object.values(row.assets).sort((a, b) => a.frameIndex - b.frameIndex)
      };
    }
    return { kit: 'nyakit/1', entityModes: modes, animStates: anim, animationFrames, particles: telemetry.particles, lightPasses: telemetry.lightPasses, fogPasses: telemetry.fogPasses,
      assets: qaRows.slice(0, 40).map(q => ({
        id: q.id, kind: q.kind, assetEvidence: q.assetEvidence ?? null,
        sourceWidth: q.sourceWidth, sourceHeight: q.sourceHeight,
        keyed: q.keyed === true, hadAlpha: q.hadAlpha === true,
        alphaCoverage: q.alphaCoverage ?? null, edgeOpaqueCoverage: q.edgeOpaqueCoverage ?? null,
        canvasCoverage: q.canvasCoverage ?? null, visibleBounds: q.visibleBounds ?? null,
        issues: q.issues.slice(0, 6)
      })),
      readability: readabilityReport() };
  }
  /**
   * contract({ snapshot, arrange, controls, testPlan, canvas, worldToCanvas, seed })
   * testPlan: { scenarios: { id: bounded real-input ops[] }, claims: [{ id, label, intent, scenario, assertion: { op, path, value? } }] }
   * Assertions are re-evaluated server-side against bounded before/after snapshots; they are not self-reported pass flags.
   *  snapshot(): the game's own state (see docs/architecture/proof-carrying-games.md)
   *  arrange(name): optional test arrangement (near_enemy, loot_nearby, near_exit, boss_arena, low_hp, give_item)
   *  worldToCanvas(x, y): optional; lets the kit add viewport coordinates for mouse aiming
   */
  function contract(o = {}) {
    if (typeof o.snapshot !== 'function') throw new Error('NYAKIT_CONTRACT_SNAPSHOT_REQUIRED');
    const withScreen = (entity) => {
      if (!entity || typeof entity !== 'object' || entity.screen || typeof o.worldToCanvas !== 'function' || !Number.isFinite(entity.x) || !Number.isFinite(entity.y)) return entity;
      const c = o.worldToCanvas(entity.x, entity.y);
      return c ? { ...entity, screen: toClient(o.canvas, c.x, c.y) } : entity;
    };
    const api = {
      version: 2,
      seed: o.seed ?? null,
      controls: o.controls || null,
      // Project-authored, bounded real-input probes; the browser adapter validates every operation.
      testPlan: o.testPlan && typeof o.testPlan === 'object' ? o.testPlan : null,
      snapshot() {
        const s = o.snapshot() || {};
        const out = { ...s };
        if (s.player) out.player = withScreen(s.player);
        if (Array.isArray(s.enemies)) out.enemies = s.enemies.slice(0, 40).map(withScreen);
        if (s.boss) out.boss = withScreen(s.boss);
        if (s.loot && Array.isArray(s.loot.onGround)) out.loot = { ...s.loot, onGround: s.loot.onGround.slice(0, 20).map(withScreen) };
        out.audio = { ...(s.audio || {}), played: Math.max(Number(s.audio?.played) || 0, telemetry.audio.played), unlocked: telemetry.audio.unlocked };
        out.render = renderReport();
        return out;
      },
      arrange(name) { return typeof o.arrange === 'function' ? Boolean(o.arrange(String(name))) : false; },
      contactSheet() { return contactSheet(); }
    };
    root.__NYANINJA_GAMEPLAY__ = api;
    harnessApi = api;
    return api;
  }
  // The playtester reads the kit's own contract, so a game that later replaces
  // window.__NYANINJA_GAMEPLAY__ cannot drop render telemetry or screen coordinates.
  let harnessApi = null;
  function harness() { return harnessApi; }
  /** Overlay every loaded sprite on a checkerboard: the asset QA frame the playtest photographs. */
  function contactSheet(show = true) {
    if (!doc) return null;
    let el = doc.getElementById('nyakit-contact-sheet');
    if (!show) { if (el) el.remove(); return null; }
    if (!el) { el = doc.createElement('canvas'); el.id = 'nyakit-contact-sheet'; doc.body.appendChild(el); }
    const list = Object.values(sprites).flatMap(s => s.states ? Object.values(s.states).flat() : [s]).filter(s => s && s.canvas).slice(0, 24);
    const cell = 150, cols = Math.min(6, Math.max(1, list.length)), rows = Math.max(1, Math.ceil(list.length / cols));
    el.width = cols * cell; el.height = rows * cell + 28;
    Object.assign(el.style, { position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', zIndex: 2147483647, background: '#111', border: '1px solid #444', maxWidth: '96vw', maxHeight: '92vh' });
    const c = el.getContext('2d');
    for (let y = 0; y < el.height; y += 12) for (let x = 0; x < el.width; x += 12) { c.fillStyle = ((x + y) / 12) % 2 ? '#2a2a2a' : '#1c1c1c'; c.fillRect(x, y, 12, 12); }
    c.fillStyle = '#ddd'; c.font = '13px system-ui, sans-serif'; c.fillText('NyaKit kontaktark · ' + list.length + ' sprites', 8, 18);
    list.forEach((s, i) => {
      const cx = (i % cols) * cell, cy = 28 + Math.floor(i / cols) * cell;
      const k = Math.min((cell - 24) / s.width, (cell - 24) / s.height, 2);
      c.drawImage(s.canvas, cx + (cell - s.width * k) / 2, cy + (cell - 18 - s.height * k) / 2, s.width * k, s.height * k);
      c.fillStyle = s.qa && s.qa.issues.length ? '#ff8a7a' : '#9fe0a0'; c.fillText(String(s.id).slice(0, 20), cx + 4, cy + cell - 6);
    });
    return el;
  }


  function createControls(config = {}) {
    const actions = config.actions || {}, move = config.move || null;
    const down = new Set(), pressed = new Set(), axis = { x: 0, y: 0 };
    let touchRoot = null;
    const codesFor = action => {
      const spec = actions[action];
      return (Array.isArray(spec) ? spec : spec && spec.keys || []).map(String);
    };
    const syncAxis = () => {
      if (!move) return;
      const held = list => (list || []).some(code => down.has(String(code)));
      axis.x = (held(move.right) ? 1 : 0) - (held(move.left) ? 1 : 0);
      axis.y = (held(move.down) ? 1 : 0) - (held(move.up) ? 1 : 0);
      const length = Math.hypot(axis.x, axis.y);
      if (length > 1) { axis.x /= length; axis.y /= length; }
    };
    const onDown = event => {
      const code = String(event.code || event.key || '');
      if (!code || down.has(code)) return;
      down.add(code); pressed.add(code); syncAxis(); telemetry.input.events++;
    };
    const onUp = event => { down.delete(String(event.code || event.key || '')); syncAxis(); };
    const clearHeld = () => { down.clear(); pressed.clear(); syncAxis(); };
    if (root.addEventListener) { root.addEventListener('keydown', onDown); root.addEventListener('keyup', onUp); root.addEventListener('blur', clearHeld); }
    if (config.touch === true && doc && doc.body) {
      touchRoot = doc.createElement('div');
      touchRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:5';
      Object.keys(actions).slice(0, 4).forEach((name, index) => {
        const spec = actions[name], el = doc.createElement('button');
        el.type = 'button'; el.textContent = String(spec && spec.label || name).slice(0, 24);
        el.style.cssText = 'pointer-events:auto;touch-action:none;position:absolute;right:18px;bottom:' + (18 + index * 72) + 'px;min-width:64px;min-height:64px;border-radius:999px;color:#fff;background:rgba(8,8,10,.45)';
        const code = codesFor(name)[0] || name;
        const release = event => { event.preventDefault(); onUp({ code }); };
        el.addEventListener('pointerdown', event => { event.preventDefault(); if (el.setPointerCapture && event.pointerId != null) el.setPointerCapture(event.pointerId); onDown({ code }); });
        el.addEventListener('pointerup', release);
        el.addEventListener('pointercancel', release);
        el.addEventListener('lostpointercapture', release);
        touchRoot.appendChild(el);
      });
      doc.body.appendChild(touchRoot);
    }
    return {
      axis,
      held: action => codesFor(action).some(code => down.has(code)),
      consume(action) { const codes = codesFor(action), hit = codes.some(code => pressed.has(code)); codes.forEach(code => pressed.delete(code)); return hit; },
      endFrame() { pressed.clear(); },
      destroy() {
        if (root.removeEventListener) { root.removeEventListener('keydown', onDown); root.removeEventListener('keyup', onUp); root.removeEventListener('blur', clearHeld); }
        clearHeld();
        if (touchRoot) touchRoot.remove();
        touchRoot = null;
      }
    };
  }
  function createCamera(config = {}) {
    const view = { x: 0, y: 0 };
    const lerp = Number.isFinite(config.lerp) ? clamp(config.lerp, 0.01, 1) : 0.18;
    const deadzone = Number.isFinite(config.deadzone) ? Math.max(0, config.deadzone) : 0;
    return { view, follow(target, dt = 1 / 60) {
      if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return view;
      const dx = target.x - view.x, dy = target.y - view.y;
      if (Math.hypot(dx, dy) <= deadzone) return view;
      const step = 1 - Math.pow(1 - lerp, Math.max(0, dt) * 60);
      view.x += dx * step; view.y += dy * step;
      const bounds = config.bounds;
      if (bounds && Number.isFinite(bounds.minX)) view.x = clamp(view.x, bounds.minX, bounds.maxX);
      if (bounds && Number.isFinite(bounds.minY)) view.y = clamp(view.y, bounds.minY, bounds.maxY);
      return view;
    } };
  }
  function createActionClock(spec = {}) {
    const windup = Number(spec.windupMs), active = Number(spec.activeMs), recovery = Number(spec.recoveryMs);
    const hitstopMs = spec.hitstopMs == null ? 0 : Number(spec.hitstopMs);
    if (![windup, active, recovery, hitstopMs].every(value => Number.isFinite(value) && value >= 0) || windup + active + recovery <= 0) throw new Error('NYAKIT_ACTION_CLOCK_INVALID');
    let elapsed = 0, running = false, freezeMs = 0;
    const phaseAt = time => time < windup ? 'windup' : time < windup + active ? 'active' : time < windup + active + recovery ? 'recovery' : 'idle';
    return {
      start() { elapsed = 0; running = true; freezeMs = 0; telemetry.actions.started++; },
      hit() { if (hitstopMs > 0) freezeMs = Math.max(freezeMs, hitstopMs); },
      step(dtMs) {
        if (!running) return 'idle';
        const dt = Math.max(0, Number(dtMs) || 0);
        if (freezeMs > 0) {
          freezeMs = Math.max(0, freezeMs - dt);
          telemetry.actions.phase = phaseAt(elapsed);
          return phaseAt(elapsed);
        }
        elapsed += dt;
        const phase = phaseAt(elapsed);
        if (phase === 'idle') running = false;
        telemetry.actions.phase = phase;
        return phase;
      },
      get phase() { return running ? phaseAt(elapsed) : 'idle'; },
      get canHit() { return running && freezeMs <= 0 && phaseAt(elapsed) === 'active'; },
      get frozen() { return freezeMs > 0; }
    };
  }

  const NyaKit = {
    version: '1.1.0', rng, loadSprite, loadAnimation, loadAtlasAnimation, sprites, draw, drawVfxEntity, drawShapeEntity, pattern, makeTileable,
    particles, lighting, fog, juice, sfx, unlockAudio, contract, harness, toClient, contactSheet, measureReadability, readability: readabilityReport,
    createControls, createCamera, createActionClock,
    qa: () => ({ sprites: qaRows.slice(), issues: qaRows.flatMap(q => q.issues.map(issue => q.id + ':' + issue)) }),
    _telemetry: telemetry, _removeBackground: removeBackground, _alphaBounds: alphaBounds
  };
  root.NyaKit = NyaKit;
  return NyaKit;
}

export const GAME_RUNTIME_KIT_VERSION = 'nyakit/1.1.1';
export const GAME_RUNTIME_KIT_PATH = 'nyaninja-kit.js';
export function gameRuntimeKitSource() {
  return '/* NyaKit ' + GAME_RUNTIME_KIT_VERSION + ' — installed by NyaNinja. Do not edit; reinstall with game_install_runtime_kit. */\n' +
    '(' + installNyaKit.toString() + ')(typeof window !== "undefined" ? window : globalThis);\n';
}
