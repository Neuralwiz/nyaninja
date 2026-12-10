/**
 * NyaMoments: memorable, game-specific reward and action moments as one
 * self-contained runtime that NyaNinja installs into a project
 * (nyaninja-moments.js, window.NyaMoments).
 *
 * Studio-quality games are not made by art alone. Most of what feels premium is
 * timing: how a win counts up, when the title slams in, how long the screen
 * holds, that a tap always skips, that turbo halves everything, that the final
 * number is exactly the win. Models get these details wrong when they hand-roll
 * them per game, so the kit owns them and records what it actually did.
 *
 * The runtime draws on its own full-screen overlay canvas, so it works on top of
 * any game (canvas or DOM) without touching the game's rendering, RNG or maths.
 * Every moment records telemetry in window.__NYANINJA_MOMENTS__ (duration, skip
 * latency, frame times, smallest title size, shown vs. expected amount), which
 * the playtester measures against MOMENT_RULES below.
 *
 * Moments: bigWin (configurable reward tiers), bonusIntro, clusterBurst,
 * scatterTease, multiplier, symbolLand, winCountUp; living symbols: liven, celebrate, still, pose.
 */
export function installNyaMoments(root) {
  'use strict';
  if (!root || root.NyaMoments) return root && root.NyaMoments;
  const doc = root.document;
  const now = () => (root.performance && typeof root.performance.now === 'function' ? root.performance.now() : Date.now());
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = {
    linear: t => t,
    outCubic: t => 1 - Math.pow(1 - t, 3),
    outQuart: t => 1 - Math.pow(1 - t, 4),
    inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
    outBack: t => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
    outElastic: t => t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI) / 3) + 1
  };
  const prefersReduced = () => { try { return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; } };

  // ---------- configuration ----------
  const cfg = {
    turbo: false,
    reducedMotion: prefersReduced(),
    sound: true,
    locale: 'en-US',
    currency: '',
    decimals: 2,
    format: null,
    font: '"Arial Black", "Segoe UI Black", Impact, system-ui, sans-serif',
    stage: null,             // optional element to shake together with the overlay
    tiers: [
      { id: 'big', label: 'GREAT!', x: 10, color: '#ffcf3f', glow: '#ff9d00' },
      { id: 'mega', label: 'EPIC!', x: 25, color: '#ff8a3d', glow: '#ff3d1f' },
      { id: 'epic', label: 'LEGENDARY!', x: 50, color: '#e36bff', glow: '#8a2bff' },
      { id: 'legendary', label: 'MYTHIC!', x: 100, color: '#7ff6ff', glow: '#2b9bff' }
    ],
    labels: { freeSpins: 'BONUS ROUND', tapToStart: 'TAP TO CONTINUE', tapToSkip: '' }
  };
  function configure(o = {}) {
    if (!o || typeof o !== 'object') return api;
    for (const k of ['turbo', 'reducedMotion', 'sound']) if (typeof o[k] === 'boolean') cfg[k] = o[k];
    for (const k of ['locale', 'currency', 'font']) if (typeof o[k] === 'string' && o[k]) cfg[k] = o[k];
    if (Number.isInteger(o.decimals) && o.decimals >= 0 && o.decimals <= 4) cfg.decimals = o.decimals;
    if (typeof o.format === 'function') cfg.format = o.format;
    if (o.stage && typeof o.stage.animate === 'function') cfg.stage = o.stage;
    if (Array.isArray(o.tiers) && o.tiers.length) {
      cfg.tiers = o.tiers.filter(t => t && Number.isFinite(t.x) && t.x > 0).slice(0, 6)
        .map((t, i) => ({ id: String(t.id || 'tier' + i), label: String(t.label || 'GREAT!').slice(0, 24), x: t.x, color: t.color || '#ffcf3f', glow: t.glow || t.color || '#ff9d00' }))
        .sort((a, b) => a.x - b.x);
    }
    if (o.labels && typeof o.labels === 'object') for (const k of Object.keys(cfg.labels)) if (typeof o.labels[k] === 'string') cfg.labels[k] = o.labels[k].slice(0, 32);
    return api;
  }
  const speed = () => (cfg.turbo ? 0.5 : 1);
  function money(v) {
    if (cfg.format) return String(cfg.format(v));
    let s;
    try { s = new Intl.NumberFormat(cfg.locale, { minimumFractionDigits: cfg.decimals, maximumFractionDigits: cfg.decimals }).format(v); }
    catch { s = Number(v).toFixed(cfg.decimals); }
    return cfg.currency ? s + ' ' + cfg.currency : s;
  }
  const roundTo = (v) => { const k = Math.pow(10, cfg.decimals); return Math.round(v * k) / k; };

  // ---------- overlay ----------
  let canvas = null, ctx = null, W = 0, H = 0, dpr = 1;
  function ensureOverlay() {
    if (!doc) return false;
    if (canvas && canvas.isConnected) return true;
    canvas = doc.createElement('canvas');
    canvas.id = 'nyamoments-overlay';
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, { position: 'fixed', left: '0', top: '0', width: '100vw', height: '100vh', zIndex: '2147483600', pointerEvents: 'none', touchAction: 'none' });
    (doc.body || doc.documentElement).appendChild(canvas);
    ctx = canvas.getContext('2d');
    resize();
    return Boolean(ctx);
  }
  function resize() {
    if (!canvas) return;
    dpr = Math.min(3, root.devicePixelRatio || 1);
    W = root.innerWidth || 800; H = root.innerHeight || 600;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  if (root.addEventListener) root.addEventListener('resize', () => { if (canvas) resize(); });
  function rectOf(target) {
    if (!target) return { x: W / 2 - 40, y: H / 2 - 40, width: 80, height: 80 };
    if (typeof target.getBoundingClientRect === 'function') { const r = target.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }
    const x = Number(target.x) || 0, y = Number(target.y) || 0;
    return { x, y, width: Number(target.width) || 0, height: Number(target.height) || 0 };
  }
  const center = r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

  // ---------- telemetry ----------
  const log = [];
  function record(row) { log.push(row); if (log.length > 60) log.shift(); return row; }

  // ---------- particles ----------
  const parts = [];
  let coinSprites = null;
  /** Front and back face of a gold coin, pre-rendered once so hundreds of coins stay cheap on phones. */
  function coin() {
    if (coinSprites || !doc) return coinSprites;
    const face = (stops, rim, shine) => {
      const c = doc.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d');
      const grad = g.createRadialGradient(24, 22, 4, 32, 32, 30);
      stops.forEach(([o, col]) => grad.addColorStop(o, col));
      g.fillStyle = grad; g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
      g.lineWidth = 3; g.strokeStyle = rim; g.beginPath(); g.arc(32, 32, 22, 0, Math.PI * 2); g.stroke();
      if (shine) { g.fillStyle = 'rgba(255,255,255,0.55)'; g.beginPath(); g.ellipse(24, 20, 9, 4, -0.6, 0, Math.PI * 2); g.fill(); }
      return c;
    };
    coinSprites = {
      front: face([[0, '#fff7c2'], [0.45, '#ffd24a'], [0.85, '#d48a12'], [1, '#8a4f06']], '#a8650a', true),
      back: face([[0, '#f2d27a'], [0.5, '#c98f1c'], [1, '#6e3e04']], '#8a5207', false)
    };
    return coinSprites;
  }
  const maxParts = () => (cfg.reducedMotion ? 120 : 900);
  function spawn(p) { if (parts.length < maxParts()) parts.push(Object.assign({ age: 0, rot: 0, vr: 0, drag: 0.4, gravity: 0, alpha: 1 }, p)); }
  function sparks(x, y, n, color, speedPx = 260, o = {}) {
    const k = cfg.reducedMotion ? 0.3 : 1;
    for (let i = 0; i < Math.round(n * k); i++) {
      const a = (o.angle ?? Math.random() * Math.PI * 2) + (o.spread != null ? (Math.random() - 0.5) * o.spread : 0);
      const sp = speedPx * (0.35 + Math.random() * 0.9);
      spawn({ kind: o.kind || 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: (o.life || 0.7) * (0.6 + Math.random() * 0.7), size: (o.size || 3) * (0.6 + Math.random() * 0.8), color, gravity: o.gravity ?? 220, drag: o.drag ?? 1.6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12 });
    }
  }
  function coins(x, y, n, angle, spread, speedPx) {
    for (let i = 0; i < n; i++) {
      const a = angle + (Math.random() - 0.5) * spread, sp = speedPx * (0.7 + Math.random() * 0.5);
      spawn({ kind: 'coin', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 2.4 + Math.random() * 0.8, size: Math.max(14, Math.min(W, H) * 0.035) * (0.75 + Math.random() * 0.5), gravity: Math.max(700, H * 1.25), drag: 0.15, rot: Math.random() * 6, vr: 6 + Math.random() * 10 });
    }
  }
  function ring(x, y, r0, r1, color, life = 0.45, width = 6) { spawn({ kind: 'ring', x, y, r0, r1, color, life, width, gravity: 0, vx: 0, vy: 0 }); }
  function updateParts(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.age += dt;
      if (p.age >= p.life || p.y > H + 120) { parts.splice(i, 1); continue; }
      p.vx *= Math.max(0, 1 - p.drag * dt); p.vy = p.vy * Math.max(0, 1 - p.drag * dt) + p.gravity * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
    }
  }
  function drawParts(c) {
    const cs = coin();
    for (const p of parts) {
      const k = 1 - p.age / p.life;
      if (p.kind === 'coin' && cs) {
        const sx = Math.cos(p.rot);
        c.save(); c.globalAlpha = Math.min(1, k * 3); c.translate(p.x, p.y); c.scale(Math.max(0.08, Math.abs(sx)), 1);
        c.drawImage(sx < 0 ? cs.back : cs.front, -p.size / 2, -p.size / 2, p.size, p.size);
        c.restore();
      } else if (p.kind === 'ring') {
        const t = ease.outCubic(p.age / p.life);
        c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = k; c.strokeStyle = p.color; c.lineWidth = p.width * k + 1;
        c.beginPath(); c.arc(p.x, p.y, lerp(p.r0, p.r1, t), 0, Math.PI * 2); c.stroke(); c.restore();
      } else if (p.kind === 'shard') {
        c.save(); c.globalAlpha = k; c.translate(p.x, p.y); c.rotate(p.rot); c.fillStyle = p.color; c.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size); c.restore();
      } else {
        c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = k; c.fillStyle = p.color;
        c.translate(p.x, p.y); c.rotate(p.rot);
        const s = p.size * (0.6 + 0.4 * k);
        c.beginPath(); c.moveTo(0, -s * 2.2); c.lineTo(s * 0.5, -s * 0.5); c.lineTo(s * 2.2, 0); c.lineTo(s * 0.5, s * 0.5); c.lineTo(0, s * 2.2); c.lineTo(-s * 0.5, s * 0.5); c.lineTo(-s * 2.2, 0); c.lineTo(-s * 0.5, -s * 0.5); c.closePath(); c.fill();
        c.restore();
      }
    }
  }

  // ---------- drawing helpers ----------
  function shade(hex, f) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const ch = s => clamp(Math.round(f >= 0 ? s + (255 - s) * f : s * (1 + f)), 0, 255);
    return 'rgb(' + ch(n >> 16) + ',' + ch((n >> 8) & 255) + ',' + ch(n & 255) + ')';
  }
  /** Big title text: light-to-deep gradient, thick dark outline and an outer glow. Returns the font size used. */
  function title(c, text, x, y, size, color, o = {}) {
    let px = size;
    c.save();
    c.font = '900 ' + px + 'px ' + cfg.font;
    const maxW = o.maxWidth || W * 0.92;
    const w = c.measureText(text).width;
    if (w > maxW) { px = Math.floor(px * maxW / w); c.font = '900 ' + px + 'px ' + cfg.font; }
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.shadowColor = o.glow || color; c.shadowBlur = px * 0.45;
    c.lineWidth = Math.max(4, px * 0.16); c.strokeStyle = o.outline || 'rgba(35,14,0,0.95)';
    c.strokeText(text, x, y);
    c.shadowBlur = 0;
    const g = c.createLinearGradient(0, y - px * 0.55, 0, y + px * 0.55);
    g.addColorStop(0, shade(color, 0.85)); g.addColorStop(0.45, shade(color, 0.15)); g.addColorStop(0.55, color); g.addColorStop(1, shade(color, -0.45));
    c.fillStyle = g; c.fillText(text, x, y);
    c.globalAlpha = 0.5; c.lineWidth = Math.max(1, px * 0.03); c.strokeStyle = 'rgba(255,255,255,0.7)'; c.strokeText(text, x, y - px * 0.02);
    c.restore();
    return px;
  }
  // Light rays are rendered once per colour and size at half resolution, then rotated: one drawImage per frame
  // instead of many gradient-filled wedges, which matters on large screens without a GPU.
  const rayCache = new Map();
  function rayCanvas(color, count, r) {
    const key = color + '|' + count + '|' + Math.round(r / 64);
    let el = rayCache.get(key);
    if (el) return el;
    const size = Math.ceil(r * 2 * 0.5);
    el = doc.createElement('canvas'); el.width = el.height = size;
    const g2 = el.getContext('2d'), h = size / 2;
    const g = g2.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, color); g.addColorStop(0.55, color); g.addColorStop(1, 'rgba(0,0,0,0)');
    g2.fillStyle = g;
    const step = (Math.PI * 2) / count;
    for (let i = 0; i < count; i++) { g2.beginPath(); g2.moveTo(h, h); g2.arc(h, h, h, i * step, i * step + step * 0.45); g2.closePath(); g2.fill(); }
    if (rayCache.size > 8) rayCache.clear();
    rayCache.set(key, el);
    return el;
  }
  function rays(c, x, y, color, t, alpha, count = 16) {
    const r = Math.hypot(W, H);
    const el = rayCanvas(color, count, r);
    c.save(); c.translate(x, y); c.rotate(cfg.reducedMotion ? 0 : t * 0.22); c.globalCompositeOperation = 'lighter'; c.globalAlpha = alpha;
    c.drawImage(el, -r, -r, r * 2, r * 2);
    c.restore();
  }
  function glow(c, x, y, radius, color, alpha) {
    c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = alpha;
    const g = c.createRadialGradient(x, y, 0, x, y, radius); g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g; c.fillRect(x - radius, y - radius, radius * 2, radius * 2); c.restore();
  }

  // ---------- sound ----------
  let actx = null, master = null;
  function audio() {
    if (!cfg.sound) return null;
    if (actx) return actx.state === 'running' ? actx : null;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try { actx = new AC(); master = actx.createGain(); master.gain.value = 0.32; master.connect(actx.destination); } catch { actx = null; }
    return actx && actx.state === 'running' ? actx : null;
  }
  function unlock() { if (!cfg.sound) return; audio(); if (actx && actx.state === 'suspended') actx.resume().catch(() => {}); }
  if (root.addEventListener) { root.addEventListener('pointerdown', unlock, { once: true, capture: true }); root.addEventListener('keydown', unlock, { once: true, capture: true }); }
  let soundsPlayed = 0;
  function tone(a, wave, f0, f1, t0, dur, vol) {
    const g = a.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    const o = a.createOscillator(); o.type = wave; o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function noise(a, t0, dur, vol, f0, f1) {
    const buf = a.createBuffer(1, Math.max(1, Math.floor(a.sampleRate * dur)), a.sampleRate);
    const ch = buf.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
    const s = a.createBufferSource(); s.buffer = buf;
    const f = a.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.8; f.frequency.setValueAtTime(f0, t0); f.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    const g = a.createGain(); g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t0); s.stop(t0 + dur);
  }
  const SOUND = {
    impact(a, t) { tone(a, 'sine', 110, 38, t, 0.55, 0.9); noise(a, t, 0.35, 0.6, 2400, 200); tone(a, 'triangle', 220, 110, t, 0.18, 0.3); },
    tick(a, t, p = 0) { tone(a, 'sine', 1500 + p * 1400, 1700 + p * 1600, t, 0.045, 0.16); },
    fanfare(a, t, step = 0) {
      const base = 262 * Math.pow(2, step / 12);
      [[1, 0], [1.25, 0.09], [1.5, 0.18], [2, 0.27]].forEach(([m, d]) => { tone(a, 'triangle', base * m, base * m, t + d, 0.5, 0.28); tone(a, 'sawtooth', base * m * 0.5, base * m * 0.5, t + d, 0.35, 0.05); });
    },
    final(a, t) { [1, 1.25, 1.5, 2, 2.5].forEach((m, i) => tone(a, 'triangle', 392 * m, 392 * m, t + i * 0.025, 1.1, 0.16)); noise(a, t, 0.6, 0.25, 6000, 9000); },
    riser(a, t, dur = 0.8) { tone(a, 'sawtooth', 120, 880, t, dur, 0.08); noise(a, t, dur, 0.18, 400, 5000); },
    sparkle(a, t, i = 0) { const f = 1300 * Math.pow(2, (i % 8) * 2 / 12); tone(a, 'sine', f, f * 1.5, t, 0.16, 0.14); },
    heartbeat(a, t) { tone(a, 'sine', 62, 40, t, 0.22, 0.9); tone(a, 'sine', 58, 38, t + 0.24, 0.2, 0.6); },
    thud(a, t) { tone(a, 'sine', 90, 45, t, 0.16, 0.5); noise(a, t, 0.08, 0.2, 800, 200); },
    whoosh(a, t) { noise(a, t, 0.35, 0.35, 500, 3500); }
  };
  let lastTick = 0;
  function play(name, arg) {
    soundsPlayed++;
    if (name === 'tick') { const n = now(); if (n - lastTick < 55) return; lastTick = n; }
    const a = audio(); if (!a || !SOUND[name]) return;
    try { SOUND[name](a, a.currentTime + 0.005, arg); } catch { /* audio is decoration */ }
  }

  // ---------- shake ----------
  let shakeAmp = 0, shakeUntil = 0;
  function shake(amp, ms) {
    if (cfg.reducedMotion) return;
    shakeAmp = Math.max(shakeAmp, amp); shakeUntil = Math.max(shakeUntil, now() + ms);
    if (cfg.stage) {
      const frames = []; for (let i = 0; i < 8; i++) { const k = 1 - i / 8; frames.push({ transform: 'translate(' + ((Math.random() - 0.5) * amp * k).toFixed(1) + 'px,' + ((Math.random() - 0.5) * amp * k).toFixed(1) + 'px)' }); }
      frames.push({ transform: 'translate(0,0)' });
      try { cfg.stage.animate(frames, { duration: ms, easing: 'linear' }); } catch { /* optional */ }
    }
  }

  // ---------- loop and input ----------
  const active = new Set();
  let raf = 0, last = 0, blocking = 0;
  function start(m) {
    if (!ensureOverlay()) return false;
    active.add(m);
    if (m.blocking) { blocking++; canvas.style.pointerEvents = 'auto'; }
    if (!raf) { last = now(); raf = (root.requestAnimationFrame || (f => setTimeout(() => f(now()), 16)))(frame); }
    return true;
  }
  function finish(m) {
    if (!active.has(m)) return;
    active.delete(m);
    if (m.blocking) { blocking = Math.max(0, blocking - 1); if (!blocking && canvas) canvas.style.pointerEvents = 'none'; }
    const row = m.row; row.endedAt = Math.round(now()); row.durationMs = Math.round(row.endedAt - row.startedAt);
    m.resolve && m.resolve(row);
  }
  function frame(t) {
    raf = 0;
    const dtMs = Math.max(0, t - last); last = t;
    const dt = Math.min(0.05, dtMs / 1000);
    for (const m of active) { const r = m.row; r.frames++; if (r.frames > 2 && dtMs > 34) r.slowFrames++; if (r.frames > 2 && dtMs > 100) r.hitches++; if (r.frames > 2) r.worstFrameMs = Math.max(r.worstFrameMs, Math.round(dtMs)); }
    updateParts(dt);
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const tn = now();
      if (tn < shakeUntil) { const k = (shakeUntil - tn) / 400; ctx.translate((Math.random() - 0.5) * shakeAmp * Math.min(1, k), (Math.random() - 0.5) * shakeAmp * Math.min(1, k)); } else shakeAmp = 0;
      // Three passes: backdrops and light, then particles, then titles and numbers, so coins never cover the amount.
      const list = [...active].sort((a, b) => (a.layer || 0) - (b.layer || 0));
      const pass = (key) => { for (const m of list) { if (typeof m[key] !== 'function' || m.done) continue; try { m[key](ctx, dt, tn); } catch (err) { m.row.error = String(err && err.message || err).slice(0, 120); m.done = true; } } };
      pass('back');
      const shakeT = ctx.getTransform ? ctx.getTransform() : null;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawParts(ctx);
      if (shakeT) ctx.setTransform(shakeT);
      pass('draw');
      for (const m of active) m.row.peakParticles = Math.max(m.row.peakParticles, parts.length);
    }
    for (const m of [...active]) if (m.done) finish(m);
    if (active.size || parts.length) raf = (root.requestAnimationFrame || (f => setTimeout(() => f(now()), 16)))(frame);
    else if (ctx) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); }
  }
  function onTap(ev) {
    if (!blocking) return;
    if (ev && ev.type === 'keydown' && !['Space', 'Enter', 'Escape'].includes(ev.code)) return;
    const top = [...active].filter(m => m.blocking).pop();
    if (top && top.tap) { if (ev) { ev.preventDefault && ev.preventDefault(); ev.stopPropagation && ev.stopPropagation(); } top.tap(now()); }
  }
  if (root.addEventListener) { root.addEventListener('pointerdown', onTap, true); root.addEventListener('keydown', onTap, true); }
  function newRow(name, extra = {}) {
    return Object.assign({ name, startedAt: Math.round(now()), endedAt: null, durationMs: null, plannedMs: null, skipped: false, skipLatencyMs: null, frames: 0, slowFrames: 0, hitches: 0, worstFrameMs: 0, peakParticles: 0, titlePx: null, viewport: { width: W || root.innerWidth || 0, height: H || root.innerHeight || 0 }, turbo: cfg.turbo, reducedMotion: cfg.reducedMotion }, extra);
  }
  function run(m) {
    return new Promise(resolve => {
      m.resolve = resolve;
      record(m.row);
      if (!start(m)) { m.row.error = 'no-document'; m.row.endedAt = m.row.startedAt; m.row.durationMs = 0; resolve(m.row); }
    });
  }

  // ---------- moments ----------
  /** Tier reached for a win of `x` times the bet, or -1 when it is not a big win. */
  function tierIndex(x) { let k = -1; cfg.tiers.forEach((t, i) => { if (x + 1e-9 >= t.x) k = i; }); return k; }

  /**
   * bigWin({ amount, bet }) → Promise<telemetry row> | null when amount/bet is below the first tier.
   * Counts from 0 to the exact amount, escalating through every tier it passes.
   * First tap jumps to the final amount, a second tap closes.
   */
  function bigWin(o = {}) {
    const amount = roundTo(Number(o.amount)), bet = Number(o.bet);
    if (!(amount > 0) || !(bet > 0)) return null;
    const topTier = tierIndex(amount / bet);
    if (topTier < 0) return null;
    const sp = speed();
    // Count segments: tier 0 is shown from the start; each later tier starts a new segment at its threshold.
    const marks = [0];
    for (let i = 1; i <= topTier; i++) marks.push(cfg.tiers[i].x * bet);
    marks.push(amount);
    const segMs = (o.segmentMs || 2100) * sp, introMs = 380 * sp, slamHoldMs = 320 * sp, holdMs = (o.holdMs || 1500) * sp, outMs = 260;
    const countMs = (marks.length - 1) * segMs + (marks.length - 2) * slamHoldMs;
    const row = newRow('bigWin', { amount, bet, tier: cfg.tiers[topTier].id, tiersShown: [], expectedText: money(amount), finalText: null, plannedMs: Math.round(introMs + countMs + holdMs + outMs) });
    let phase = 'intro', t0 = now(), phaseAt = t0, shownTier = 0, value = 0, tapAt = null, popAt = 0, lastShownTier = -1;
    const m = { row, blocking: true, layer: 10 };
    function enterTier(i, tn) {
      shownTier = i; popAt = tn; const tier = cfg.tiers[i];
      if (!row.tiersShown.includes(tier.id)) row.tiersShown.push(tier.id);
      play(i === 0 ? 'impact' : 'impact'); play('fanfare', i * 3);
      shake(8 + i * 5, 380 + i * 60);
      const cx = W / 2, cy = H * 0.42;
      ring(cx, cy, 20, Math.max(W, H) * 0.55, tier.color, 0.6, 10);
      sparks(cx, cy, 40 + i * 20, tier.color, Math.min(W, H) * 0.9, { life: 0.9, size: 3.5 });
    }
    function valueAt(elapsed) {
      // Piecewise: segment k counts marks[k] → marks[k+1], then holds for the slam of the next tier.
      let e = elapsed;
      for (let k = 0; k < marks.length - 1; k++) {
        if (e <= segMs) return { v: lerp(marks[k], marks[k + 1], k === marks.length - 2 ? ease.outCubic(e / segMs) : ease.inOutSine(e / segMs)), k, done: false };
        e -= segMs;
        if (k < marks.length - 2) { if (e <= slamHoldMs) return { v: marks[k + 1], k: k + 1, done: false }; e -= slamHoldMs; }
      }
      return { v: amount, k: marks.length - 2, done: true };
    }
    function toFinal(tn) {
      if (phase === 'final' || phase === 'out') return;
      phase = 'final'; phaseAt = tn; value = amount;
      if (shownTier !== topTier) enterTier(topTier, tn);
      play('final'); popAt = tn;
      shake(6, 260);
      sparks(W / 2, H * 0.56, 60, cfg.tiers[topTier].color, Math.min(W, H), { life: 1 });
    }
    m.tap = (tn) => {
      if (phase === 'intro' || phase === 'count') { row.skipped = true; tapAt = tn; toFinal(tn); }
      else if (phase === 'final' && tn - phaseAt > 250) { phase = 'out'; phaseAt = tn; }
    };
    let fade = 0;
    m.back = (c, dt, tn) => {
      const elapsed = tn - t0;
      if (phase === 'intro' && elapsed >= introMs) { phase = 'count'; phaseAt = tn; enterTier(0, tn); }
      if (phase === 'count') {
        const r = valueAt(tn - phaseAt);
        value = r.v;
        if (r.k !== shownTier) enterTier(r.k, tn);
        if (Math.random() < 0.9) play('tick', clamp(value / amount, 0, 1));
        if (r.done) toFinal(tn);
      }
      if (phase === 'final' && tn - phaseAt >= holdMs) { phase = 'out'; phaseAt = tn; }
      fade = phase === 'intro' ? ease.outCubic(clamp(elapsed / introMs, 0, 1)) : phase === 'out' ? 1 - clamp((tn - phaseAt) / outMs, 0, 1) : 1;
      if (phase === 'out' && fade <= 0) { m.done = true; return; }
      const tier = cfg.tiers[shownTier];
      // backdrop
      c.save(); c.globalAlpha = 0.74 * fade; c.fillStyle = '#05030a'; c.fillRect(-20, -20, W + 40, H + 40); c.restore();
      const cx = W / 2, cy = H * 0.42, minSide = Math.min(W, H);
      if (phase !== 'intro') {
        rays(c, cx, cy, tier.glow, tn / 1000, 0.15 * fade, 18);
        glow(c, cx, cy, minSide * (0.55 + 0.04 * Math.sin(tn / 180)), tier.glow, 0.45 * fade);
        // coin fountain, stronger per tier
        const rate = (cfg.reducedMotion ? 4 : [16, 28, 44, 64][Math.min(3, shownTier)]) * (phase === 'final' ? 0.6 : 1);
        const n = Math.random() < (rate * dt) % 1 ? Math.ceil(rate * dt) : Math.floor(rate * dt);
        if (phase !== 'out' && n > 0) {
          coins(W * 0.12, H + 10, Math.ceil(n / 2), -Math.PI / 2 + 0.35, 0.5, H * 1.45);
          coins(W * 0.88, H + 10, Math.floor(n / 2) || (Math.random() < 0.5 ? 1 : 0), -Math.PI / 2 - 0.35, 0.5, H * 1.45);
          if (shownTier >= 3) coins(W * Math.random(), -20, 1, Math.PI / 2, 0.3, 120);
        }
        if (!cfg.reducedMotion && Math.random() < 0.5) sparks(cx + (Math.random() - 0.5) * minSide * 0.9, cy + (Math.random() - 0.5) * minSide * 0.35, 1, '#fff3b0', 40, { life: 0.8, gravity: -30, size: 2.4 });
      }
    };
    m.draw = (c, dt, tn) => {
      const tier = cfg.tiers[shownTier];
      const cx = W / 2, cy = H * 0.42;
      // title slam: scale from 2.6 to 1 with overshoot, then breathe
      const sinceTier = (tn - popAt) / (300 * speed());
      const slam = sinceTier < 1 ? lerp(2.6, 1, ease.outBack(clamp(sinceTier, 0, 1))) : 1 + 0.025 * Math.sin(tn / 220);
      const titleSize = Math.min(W * 0.15, H * 0.12, 120);
      if (phase !== 'intro') {
        c.save(); c.globalAlpha = fade * clamp(sinceTier * 3, 0, 1); c.translate(cx, cy - titleSize * 0.55); c.scale(slam, slam);
        const px = title(c, tier.label, 0, 0, titleSize, tier.color, { glow: tier.glow, maxWidth: W * 0.9 / slam });
        c.restore();
        if (sinceTier >= 1) row.titlePx = row.titlePx == null ? px : Math.min(row.titlePx, px);
        // amount
        const shown = phase === 'final' || phase === 'out' ? amount : value;
        const text = money(roundTo(shown));
        const popK = phase === 'final' ? 1 + 0.18 * Math.max(0, 1 - (tn - phaseAt) / 260) : 1;
        c.save(); c.globalAlpha = fade; c.translate(cx, cy + titleSize * 0.7); c.scale(popK, popK);
        const apx = title(c, text, 0, 0, Math.min(W * 0.12, H * 0.09, 92), '#fff2b8', { glow: tier.glow, maxWidth: W * 0.9 });
        c.restore();
        row.amountPx = row.amountPx == null ? apx : Math.min(row.amountPx, apx);
        if (phase === 'final' || phase === 'out') {
          row.finalText = text;
          // Skip latency: from the tap to the first frame that actually shows the final amount.
          if (tapAt != null && row.skipLatencyMs == null) row.skipLatencyMs = Math.round(tn - tapAt);
        }
      }
    };
    return run(m);
  }

  /** bonusIntro({ title, count, subtitle, autoMs }) → resolves on tap (after a short guard) or after autoMs. */
  function bonusIntro(o = {}) {
    const label = String(o.title || cfg.labels.freeSpins).slice(0, 24);
    const count = Number.isFinite(o.count) ? Math.max(0, Math.floor(o.count)) : null;
    const sub = o.subtitle ? String(o.subtitle).slice(0, 48) : '';
    const sp = speed(), autoMs = (o.autoMs ?? 4800) * sp, guardMs = 700 * sp, color = o.color || '#ffcf3f', glowC = o.glow || '#ff7a00';
    const row = newRow('bonusIntro', { title: label, count, plannedMs: Math.round(autoMs + 300), finalText: null, expectedText: count != null ? String(count) : label });
    const t0 = now(); let out = null, numberAt = null;
    const m = { row, blocking: true, layer: 9 };
    play('riser', 0.7 * sp);
    m.tap = (tn) => { if (out == null && tn - t0 > guardMs) { out = tn; row.skipped = tn - t0 < autoMs; } };
    let fade = 0;
    m.back = (c, dt, tn) => {
      const e = tn - t0;
      if (out == null && e >= autoMs) out = tn;
      fade = out != null ? 1 - clamp((tn - out) / 300, 0, 1) : ease.outCubic(clamp(e / 300, 0, 1));
      if (out != null && fade <= 0) { m.done = true; return; }
      const cx = W / 2, cy = H * 0.4, minSide = Math.min(W, H);
      c.save(); c.globalAlpha = 0.8 * fade; c.fillStyle = '#05030a'; c.fillRect(-20, -20, W + 40, H + 40); c.restore();
      rays(c, cx, cy, glowC, tn / 1000, 0.17 * fade, 14);
      glow(c, cx, cy, minSide * 0.6, glowC, 0.4 * fade);
    };
    m.draw = (c, dt, tn) => {
      const e = tn - t0;
      const cx = W / 2, cy = H * 0.4, minSide = Math.min(W, H);
      const tIn = (e - 450 * sp) / (320 * sp);
      if (tIn > 0) {
        if (!m.slammed) { m.slammed = true; play('impact'); shake(12, 420); ring(cx, cy, 10, minSide * 0.7, color, 0.6, 10); sparks(cx, cy, 50, color, minSide); }
        const s = lerp(2.4, 1, ease.outBack(clamp(tIn, 0, 1)));
        const size = Math.min(W * 0.14, H * 0.1, 110);
        c.save(); c.globalAlpha = fade; c.translate(cx, cy - size * 0.6); c.scale(s, s);
        const px = title(c, label, 0, 0, size, color, { glow: glowC, maxWidth: W * 0.9 / s }); c.restore();
        if (tIn >= 1) row.titlePx = row.titlePx == null ? px : Math.min(row.titlePx, px);
      }
      const tNum = (e - 1050 * sp) / (420 * sp);
      if (count != null && tNum > 0) {
        if (numberAt == null) { numberAt = tn; play('fanfare', 5); ring(cx, cy + minSide * 0.12, 10, minSide * 0.5, '#ffffff', 0.5, 8); sparks(cx, cy + minSide * 0.12, 40, '#fff3b0', minSide * 0.8); }
        const s = ease.outElastic(clamp(tNum, 0, 1));
        const size = Math.min(W * 0.3, H * 0.2, 200);
        c.save(); c.globalAlpha = fade; c.translate(cx, cy + size * 0.55); c.scale(s, s);
        title(c, String(count), 0, 0, size, '#fff2b8', { glow: color }); c.restore();
        row.finalText = String(count);
      }
      if (sub && e > 1500 * sp) { c.save(); c.globalAlpha = fade * clamp((e - 1500 * sp) / 300, 0, 1); title(c, sub, cx, cy + Math.min(W * 0.3, H * 0.2, 200) * 1.25, Math.min(W * 0.06, 34), '#ffffff', { glow: glowC }); c.restore(); }
      if (e > guardMs + 400 && cfg.labels.tapToStart) { c.save(); c.globalAlpha = fade * (0.55 + 0.45 * Math.sin(tn / 260)); title(c, cfg.labels.tapToStart, cx, H * 0.86, Math.min(W * 0.055, 30), '#ffffff', { glow: '#000', outline: 'rgba(0,0,0,0.85)' }); c.restore(); }
    };
    return run(m);
  }

  /** clusterBurst(targets[, { color, stagger }]): winning symbols pop one after another. Non-blocking. */
  function clusterBurst(targets, o = {}) {
    const list = (Array.isArray(targets) ? targets : [targets]).filter(Boolean).slice(0, 40).map(rectOf);
    const sp = speed(), stagger = (o.stagger ?? 55) * sp, color = o.color || '#ffd24a';
    const row = newRow('clusterBurst', { count: list.length, plannedMs: Math.round(list.length * stagger + 600 * sp) });
    const t0 = now(); let fired = 0;
    const m = { row, blocking: false, layer: 5 };
    m.draw = (c, dt, tn) => {
      while (fired < list.length && tn - t0 >= fired * stagger) {
        const r = list[fired], p = center(r), size = Math.max(r.width, r.height);
        ring(p.x, p.y, size * 0.15, size * 0.7, color, 0.38 * sp + 0.1, 4);
        sparks(p.x, p.y, 14, color, size * 3, { life: 0.6 });
        for (let i = 0; i < 5; i++) sparks(p.x, p.y, 1, shade(color, -0.3), size * 2.4, { kind: 'shard', size: size * 0.06, life: 0.7, gravity: 900, drag: 0.5 });
        play('sparkle', fired);
        fired++;
      }
      for (let i = 0; i < fired; i++) {
        const age = (tn - t0 - i * stagger) / (380 * sp);
        if (age > 1) continue;
        const r = list[i], p = center(r);
        glow(c, p.x, p.y, Math.max(r.width, r.height) * (0.5 + 0.5 * ease.outCubic(age)), color, 0.7 * (1 - age));
      }
      if (fired >= list.length && tn - t0 > list.length * stagger + 600 * sp) m.done = true;
    };
    return run(m);
  }

  /** scatterTease(target[, { beats }]): anticipation on the last reels; the game decides how long its reel lingers. */
  function scatterTease(target, o = {}) {
    const r = rectOf(target), sp = speed(), beats = clamp(Math.floor(o.beats || 2), 1, 6), beatMs = 620 * sp;
    const color = o.color || '#7ff6ff';
    const row = newRow('scatterTease', { beats, plannedMs: Math.round(beats * beatMs + 200) });
    const t0 = now(); let beat = -1;
    const m = { row, blocking: false, layer: 4 };
    m.back = (c, dt, tn) => {
      const e = tn - t0, p = center(r), size = Math.max(r.width, r.height);
      const fade = clamp(e / 200, 0, 1) * (1 - clamp((e - beats * beatMs) / 200, 0, 1));
      const v = c.createRadialGradient(p.x, p.y, size * 0.7, p.x, p.y, Math.max(W, H) * 0.8);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,' + (0.55 * fade).toFixed(3) + ')');
      c.fillStyle = v; c.fillRect(0, 0, W, H);
    };
    m.draw = (c, dt, tn) => {
      const e = tn - t0, p = center(r), size = Math.max(r.width, r.height);
      const k = Math.floor(e / beatMs);
      if (k > beat && k < beats) { beat = k; play('heartbeat'); ring(p.x, p.y, size * 0.5, size * 1.4, color, 0.55, 5); }
      const fade = clamp(e / 200, 0, 1) * (1 - clamp((e - beats * beatMs) / 200, 0, 1));
      if (e > beats * beatMs + 200) { m.done = true; return; }
      const pulse = 0.5 + 0.5 * Math.sin((e / beatMs) * Math.PI * 2);
      glow(c, p.x, p.y, size * (0.8 + 0.25 * pulse), color, 0.55 * fade);
      if (!cfg.reducedMotion && Math.random() < 0.6) sparks(p.x + (Math.random() - 0.5) * r.width, p.y + r.height * 0.4, 1, color, 30, { life: 0.9, gravity: -160, size: 2.2 });
    };
    return run(m);
  }

  /** multiplier(from, to, { value }): "x5" flies from a symbol to a target (win meter) and slams. Non-blocking. */
  function multiplier(from, to, o = {}) {
    const a = center(rectOf(from)), b = to ? center(rectOf(to)) : { x: W / 2, y: H * 0.3 };
    const text = (o.prefix ?? 'x') + String(o.value ?? 2);
    const sp = speed(), popMs = 260 * sp, flyMs = 620 * sp, holdMs = 360 * sp, color = o.color || '#ff5ad1';
    const row = newRow('multiplier', { value: o.value ?? 2, expectedText: text, finalText: null, plannedMs: Math.round(popMs + flyMs + holdMs) });
    const t0 = now(); let landed = false;
    const ctrl = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - Math.min(W, H) * 0.25 };
    const m = { row, blocking: false, layer: 8 };
    play('whoosh');
    m.draw = (c, dt, tn) => {
      const e = tn - t0, size = Math.min(W * 0.11, 72);
      let x = a.x, y = a.y, s = 1;
      if (e < popMs) s = ease.outBack(clamp(e / popMs, 0, 1)) * 1.3;
      else if (e < popMs + flyMs) {
        const t = ease.inOutSine((e - popMs) / flyMs);
        x = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * ctrl.x + t * t * b.x; y = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * ctrl.y + t * t * b.y; s = 1.3 - 0.3 * t;
        if (!cfg.reducedMotion) sparks(x, y, 2, color, 40, { life: 0.4, gravity: 0, size: 2.6 });
      } else {
        x = b.x; y = b.y;
        if (!landed) { landed = true; play('impact'); shake(7, 260); ring(x, y, 10, size * 2.2, color, 0.45, 8); sparks(x, y, 30, color, size * 6); }
        s = 1 + 0.25 * Math.max(0, 1 - (e - popMs - flyMs) / 200);
        if (e > popMs + flyMs + holdMs) { m.done = true; return; }
      }
      c.save(); c.translate(x, y); c.scale(s, s); const px = title(c, text, 0, 0, size, color, { glow: color }); c.restore();
      if (e >= popMs) row.titlePx = row.titlePx == null ? px * Math.min(1, s) : Math.min(row.titlePx, px * Math.min(1, s));
      if (landed) row.finalText = text;
    };
    return run(m);
  }

  /** symbolLand(targets[, { heavy }]): squash-and-settle on DOM symbols; dust and a thud for heavy symbols. */
  function symbolLand(targets, o = {}) {
    const list = (Array.isArray(targets) ? targets : [targets]).filter(Boolean).slice(0, 40);
    const sp = speed(), dur = 280 * sp;
    for (const el of list) {
      if (el && typeof el.animate === 'function' && !cfg.reducedMotion) {
        try { el.animate([{ transform: 'translateY(-8%) scale(0.96,1.06)' }, { transform: 'translateY(0) scale(1.08,0.88)', offset: 0.45 }, { transform: 'translateY(0) scale(0.98,1.03)', offset: 0.75 }, { transform: 'translateY(0) scale(1,1)' }], { duration: dur, easing: 'ease-out' }); } catch { /* optional */ }
      }
    }
    if (o.heavy) {
      ensureOverlay();
      for (const t of list) { const r = rectOf(t); sparks(r.x + r.width / 2, r.y + r.height, 8, 'rgba(230,220,200,0.9)', r.width * 1.5, { angle: -Math.PI / 2, spread: Math.PI, life: 0.45, gravity: 300, size: 2.4 }); }
      play('thud'); shake(4, 160);
      if (!raf && canvas) { last = now(); raf = (root.requestAnimationFrame || (f => setTimeout(() => f(now()), 16)))(frame); }
    }
    return record(newRow('symbolLand', { count: list.length, heavy: Boolean(o.heavy), plannedMs: Math.round(dur), durationMs: Math.round(dur), endedAt: Math.round(now() + dur) }));
  }

  /** winCountUp(el, { to, from, durationMs, format }): rolls a meter to the exact value. Tap/turbo-safe. */
  function winCountUp(el, o = {}) {
    const to = roundTo(Number(o.to)), from = Number.isFinite(o.from) ? Number(o.from) : 0;
    if (!Number.isFinite(to)) return Promise.resolve(null);
    const fmt = typeof o.format === 'function' ? o.format : money;
    const ratio = Number(o.bet) > 0 ? to / Number(o.bet) : 1;
    const durationMs = (o.durationMs ?? clamp(500 + 260 * Math.log2(1 + ratio), 500, 2200)) * speed();
    const row = newRow('winCountUp', { expectedText: fmt(to), finalText: null, plannedMs: Math.round(durationMs) });
    record(row);
    return new Promise(resolve => {
      const t0 = now();
      const step = () => {
        const e = now() - t0, done = e >= durationMs || cfg.turbo && e >= durationMs;
        const v = done ? to : lerp(from, to, ease.outCubic(clamp(e / durationMs, 0, 1)));
        const text = fmt(done ? to : roundTo(v));
        if (el) { if (typeof el === 'function') el(text, v); else el.textContent = text; }
        row.frames++;
        if (!done) { play('tick', clamp(e / durationMs, 0, 1)); (root.requestAnimationFrame || (f => setTimeout(f, 16)))(step); }
        else { row.finalText = text; row.endedAt = Math.round(now()); row.durationMs = Math.round(row.endedAt - row.startedAt); resolve(row); }
      };
      step();
    });
  }

  // ---------- living symbols ----------
  // Generated art is a still image. Premium slots keep every symbol alive: a slow breath, a light sweep
  // that follows the symbol's own silhouette, a sway for wilds, a pulse for scatters, and a bounce-and-glow
  // when it wins. Pure CSS on the game's own elements, staggered so a grid never moves in lockstep.
  const LIVING_STYLES = {
    premium: { idle: 'nyl-breathe 2.8s ease-in-out infinite', shine: 4.6 },
    low: { idle: 'nyl-breathe 3.8s ease-in-out infinite', shine: 0 },
    wild: { idle: 'nyl-sway 2.4s ease-in-out infinite, nyl-glow 2.4s ease-in-out infinite', shine: 3.4 },
    scatter: { idle: 'nyl-pulse 1.6s ease-in-out infinite, nyl-glow 1.6s ease-in-out infinite', shine: 2.8 },
    multiplier: { idle: 'nyl-spin 6s linear infinite, nyl-glow 2s ease-in-out infinite', shine: 3 }
  };
  function livingCss() {
    if (!doc || doc.getElementById('nyamoments-living')) return;
    const st = doc.createElement('style'); st.id = 'nyamoments-living';
    st.textContent = '.nyl{position:relative;isolation:isolate}.nyl-shine{position:absolute;inset:0;pointer-events:none;z-index:2;background:linear-gradient(105deg,transparent 38%,rgba(255,255,255,.85) 50%,transparent 62%) -160% 0/260% 100% no-repeat;-webkit-mask:var(--nyl-mask) center/contain no-repeat;mask:var(--nyl-mask) center/contain no-repeat;mix-blend-mode:screen;opacity:0}' +
      '@keyframes nyl-breathe{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-2.5%) scale(1.035)}}' +
      '@keyframes nyl-sway{0%,100%{transform:rotate(-3deg) scale(1.02)}50%{transform:rotate(3deg) scale(1.05)}}' +
      '@keyframes nyl-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}' +
      '@keyframes nyl-spin{to{transform:rotate(360deg)}}' +
      '@keyframes nyl-glow{0%,100%{filter:drop-shadow(0 0 0 rgba(255,214,110,0))}50%{filter:drop-shadow(0 0 .35em rgba(255,214,110,.95))}}' +
      '@keyframes nyl-shine{0%{background-position:-160% 0;opacity:0}6%{opacity:1}34%{background-position:160% 0;opacity:1}36%,100%{background-position:160% 0;opacity:0}}' +
      '@keyframes nyl-win{0%{transform:scale(1);filter:brightness(1) drop-shadow(0 0 0 rgba(255,214,110,0))}25%{transform:scale(1.22) rotate(-4deg);filter:brightness(1.35) drop-shadow(0 0 .5em rgba(255,214,110,1))}55%{transform:scale(.95) rotate(3deg)}80%{transform:scale(1.06)}100%{transform:scale(1);filter:brightness(1) drop-shadow(0 0 .25em rgba(255,214,110,.6))}}' +
      '@media (prefers-reduced-motion: reduce){.nyl,.nyl-shine{animation:none!important}}';
    (doc.head || doc.documentElement).appendChild(st);
  }
  const elementsOf = targets => (Array.isArray(targets) ? targets : targets && typeof targets.length === 'number' && typeof targets !== 'string' ? Array.from(targets) : [targets])
    .filter(el => el && el.nodeType === 1).slice(0, 200);
  function imageOf(el) {
    if (el.tagName === 'IMG' && el.currentSrc) return el.currentSrc;
    if (el.tagName === 'IMG' && el.src) return el.src;
    const img = el.querySelector && el.querySelector('img');
    if (img && (img.currentSrc || img.src)) return img.currentSrc || img.src;
    try { const bg = root.getComputedStyle(el).backgroundImage; const m = /url\(["']?([^"')]+)["']?\)/.exec(bg || ''); return m ? m[1] : null; } catch { return null; }
  }
  /** liven(targets, { style }) — keep symbols alive. style: premium | low | wild | scatter | multiplier. */
  function liven(targets, o = {}) {
    const style = LIVING_STYLES[o.style] ? o.style : 'premium';
    const list = elementsOf(targets);
    livingCss();
    list.forEach((el, i) => {
      if (cfg.reducedMotion) return;
      const host = el.tagName === 'IMG' && el.parentElement ? el.parentElement : el;
      host.classList.add('nyl');
      const def = LIVING_STYLES[style];
      // Stagger by position so neighbours never breathe in step.
      const delay = -((i * 0.618) % 1) * 3;
      el.style.animation = def.idle; el.style.animationDelay = delay.toFixed(2) + 's'; el.style.transformOrigin = '50% 60%'; el.style.willChange = 'transform';
      host.querySelectorAll(':scope > .nyl-shine').forEach(n => n.remove());
      const src = imageOf(el);
      if (def.shine && src) {
        const shine = doc.createElement('span'); shine.className = 'nyl-shine'; shine.setAttribute('aria-hidden', 'true');
        shine.style.setProperty('--nyl-mask', 'url("' + String(src).replace(/"/g, '%22') + '")');
        shine.style.animation = 'nyl-shine ' + (def.shine * (cfg.turbo ? 0.7 : 1)).toFixed(2) + 's ease-in-out infinite';
        shine.style.animationDelay = (delay * 1.7).toFixed(2) + 's';
        if (el !== host) { const r = el.getBoundingClientRect(), hr = host.getBoundingClientRect(); Object.assign(shine.style, { inset: 'auto', left: (r.left - hr.left) + 'px', top: (r.top - hr.top) + 'px', width: r.width + 'px', height: r.height + 'px' }); }
        host.appendChild(shine);
      }
      el.dataset.nyl = style;
    });
    return record(newRow('liven', { style, count: list.length, durationMs: 0, endedAt: Math.round(now()), plannedMs: 0 }));
  }
  /** celebrate(targets) — the winning symbols bounce and glow once (≈0.9 s, half in turbo), then return to idle. */
  function celebrate(targets, o = {}) {
    const list = elementsOf(targets);
    const ms = Math.round((o.durationMs || 900) * speed());
    livingCss();
    if (!cfg.reducedMotion) list.forEach((el, i) => {
      const idle = el.style.animation;
      el.style.animation = 'nyl-win ' + ms + 'ms cubic-bezier(.2,1.2,.4,1) ' + Math.round(i * 40 * speed()) + 'ms both';
      setTimeout(() => { if (el.style.animation.startsWith('nyl-win')) { el.style.animation = idle || ''; if (el.dataset.nyl && LIVING_STYLES[el.dataset.nyl]) el.style.animation = LIVING_STYLES[el.dataset.nyl].idle; } }, ms + list.length * 40 + 50);
    });
    if (list.length) play('sparkle', list.length);
    return record(newRow('celebrate', { count: list.length, plannedMs: ms, durationMs: ms, endedAt: Math.round(now() + ms) }));
  }
  /** still(targets) — stop living animation (e.g. while reels spin). */
  function still(targets) {
    for (const el of elementsOf(targets)) { el.style.animation = ''; delete el.dataset.nyl; const host = el.tagName === 'IMG' && el.parentElement ? el.parentElement : el; host.querySelectorAll(':scope > .nyl-shine').forEach(n => n.remove()); }
  }
  /**
   * pose(style, timeMs, index) — the same motion for canvas games: { scale, rotate (rad), dy (fraction of size), glow 0..1, shine -1..1 or null }.
   * Draw the symbol with ctx.translate/rotate/scale and a light band at x = shine across the symbol when it is not null.
   */
  function pose(style, t, index = 0) {
    const def = LIVING_STYLES[style] ? style : 'premium';
    if (cfg.reducedMotion) return { scale: 1, rotate: 0, dy: 0, glow: 0, shine: null };
    const phase = (index * 0.618) % 1;
    const wave = p => 0.5 - 0.5 * Math.cos(2 * Math.PI * (((t / 1000) / p + phase) % 1));
    const out = { scale: 1, rotate: 0, dy: 0, glow: 0, shine: null };
    if (def === 'premium' || def === 'low') { const w = wave(def === 'premium' ? 2.8 : 3.8); out.scale = 1 + 0.035 * w; out.dy = -0.025 * w; }
    if (def === 'wild') { const w = wave(2.4); out.rotate = (w - 0.5) * 0.105; out.scale = 1.02 + 0.03 * w; out.glow = w; }
    if (def === 'scatter') { const w = wave(1.6); out.scale = 1 + 0.08 * w; out.glow = w; }
    if (def === 'multiplier') { out.rotate = ((t / 6000 + phase) % 1) * 2 * Math.PI; out.glow = wave(2); }
    const shineP = LIVING_STYLES[def].shine;
    if (shineP) { const p = ((t / 1000) / shineP + phase * 1.7) % 1; if (p < 0.34) out.shine = -1.6 + (p / 0.34) * 3.2; }
    return out;
  }

  // ---------- rehearsal for the playtester ----------
  const wait = ms => new Promise(r => setTimeout(r, ms));
  /**
   * rehearse(names, { bet, skipAfterMs }) plays each moment with plausible demo values through the same code paths,
   * so the playtester can measure pacing, frame times and readability at the current viewport. It never touches the game.
   */
  async function rehearse(names = ['bigWin', 'bonusIntro', 'clusterBurst', 'scatterTease', 'multiplier'], o = {}) {
    const bet = Number(o.bet) > 0 ? Number(o.bet) : 1;
    const out = [];
    ensureOverlay();
    const cell = Math.min(W, H) * 0.16;
    const grid = (n) => Array.from({ length: n }, (_, i) => ({ x: W / 2 - cell * 1.5 + (i % 3) * cell, y: H * 0.4 - cell + Math.floor(i / 3) * cell, width: cell * 0.9, height: cell * 0.9 }));
    for (const name of (Array.isArray(names) ? names : [names]).slice(0, 8)) {
      let p = null;
      const skip = Number(o.skipAfterMs) > 0 ? Number(o.skipAfterMs) : null;
      if (name === 'bigWin') p = bigWin({ amount: (Number(o.multiple) > 0 ? Number(o.multiple) : 62.35) * bet, bet });
      else if (name === 'bonusIntro') p = bonusIntro({ count: 10, autoMs: 3200 });
      else if (name === 'clusterBurst') p = clusterBurst(grid(6));
      else if (name === 'scatterTease') p = scatterTease(grid(1)[0]);
      else if (name === 'multiplier') p = multiplier(grid(1)[0], { x: W / 2 - 40, y: H * 0.12, width: 80, height: 40 }, { value: 5 });
      if (!p) continue;
      if (skip && (name === 'bigWin' || name === 'bonusIntro')) { await wait(skip); onTap(null); }
      out.push(await p);
      await wait(150);
    }
    return out.map(r => ({ ...r }));
  }

  const api = {
    version: '1.1.0', configure, bigWin, bonusIntro, clusterBurst, scatterTease, multiplier, symbolLand, winCountUp, rehearse, liven, celebrate, still, pose,
    tierFor: (amount, bet) => { const i = tierIndex(Number(amount) / Number(bet)); return i < 0 ? null : cfg.tiers[i].id; },
    get busy() { return blocking > 0; },
    report: () => ({ kit: 'nyamoments/1', moments: log.map(r => ({ ...r })), sounds: soundsPlayed, config: { turbo: cfg.turbo, reducedMotion: cfg.reducedMotion, tiers: cfg.tiers.map(t => ({ id: t.id, label: t.label, x: t.x })), labels: { ...cfg.labels } } })
  };
  root.NyaMoments = api;
  root.__NYANINJA_MOMENTS__ = { report: api.report, rehearse };
  return api;
}

export const GAME_MOMENTS_VERSION = 'nyamoments/1.2.0';
export const GAME_MOMENTS_PATH = 'nyaninja-moments.js';
export function gameMomentsSource() {
  return '/* NyaMoments ' + GAME_MOMENTS_VERSION + ' — installed by NyaNinja. Do not edit; reinstall with game_install_moments. */\n' +
    '(' + installNyaMoments.toString() + ')(typeof window !== "undefined" ? window : globalThis);\n';
}

/**
 * What "studio quality" means for a moment, as numbers the playtester can check.
 * Durations are for normal speed; turbo halves the bounds.
 */
export const MOMENT_RULES = Object.freeze({
  bigWin: { minMs: 2500, maxMsPerTier: 3200, baseMs: 2600, maxSkipLatencyMs: 250, minTitlePxPhone: 34, minTitlePxDesktop: 48, minAmountPxPhone: 26 },
  bonusIntro: { minMs: 1500, maxMs: 6000, minTitlePxPhone: 30, minTitlePxDesktop: 44 },
  clusterBurst: { maxMs: 2400 },
  scatterTease: { maxMs: 4200 },
  multiplier: { minMs: 600, maxMs: 2200, minTitlePxPhone: 24 },
  winCountUp: { maxMs: 2600 },
  // A single long frame (tab switch, screenshot, GC) is noise; repeated hitches or many slow frames are not.
  frames: { maxSlowShare: 0.12, maxHitches: 6 }
});

/**
 * Judge recorded moments against MOMENT_RULES. Returns { issues, fixes, summary } where each issue
 * names the moment and the rule it broke. Pure: no DOM, safe in the Worker and in tests.
 */
export function momentFindings(report) {
  const rows = Array.isArray(report?.moments) ? report.moments : [];
  const issues = [], fixes = [];
  const add = (code, row, detail, fix) => { issues.push({ code, moment: row.name, detail }); if (fix && !fixes.includes(fix)) fixes.push(fix); };
  for (const row of rows) {
    if (row.error) { add('MOMENT_CRASHED', row, row.error, 'Fix the error thrown while drawing ' + row.name + '; the moment ended early.'); continue; }
    const rule = MOMENT_RULES[row.name];
    if (!rule) continue;
    const k = row.turbo ? 0.5 : 1;
    const phone = (row.viewport?.width || 0) > 0 && row.viewport.width < 600;
    const dur = Number(row.durationMs);
    const finished = Number.isFinite(dur) && row.endedAt != null;
    if (!finished) { add('MOMENT_NOT_FINISHED', row, 'never ended', 'Make sure ' + row.name + ' ends: a tap must always close it, and nothing may keep it open forever.'); continue; }
    if (row.expectedText != null && row.finalText != null && row.finalText !== row.expectedText) {
      add('MOMENT_WRONG_FINAL_VALUE', row, 'showed ' + row.finalText + ', expected ' + row.expectedText, 'Pass the exact settled win to ' + row.name + ' — the last number on screen must equal the win the round paid.');
    } else if (row.expectedText != null && row.finalText == null && (row.name === 'bigWin' || row.name === 'winCountUp')) {
      add('MOMENT_FINAL_VALUE_NOT_SHOWN', row, 'closed before showing ' + row.expectedText, 'Do not close ' + row.name + ' before the final amount has been shown.');
    }
    if (row.name === 'bigWin') {
      const tiers = Math.max(1, (row.tiersShown || []).length);
      const max = (rule.baseMs + rule.maxMsPerTier * tiers) * k;
      if (!row.skipped && dur < rule.minMs * k) add('MOMENT_TOO_SHORT', row, dur + ' ms', 'Let the big win breathe: at least ' + Math.round(rule.minMs * k) + ' ms before it closes on its own.');
      if (!row.skipped && dur > max) add('MOMENT_TOO_LONG', row, dur + ' ms for ' + tiers + ' tier(s)', 'Shorten the big win to at most ' + Math.round(max) + ' ms for ' + tiers + ' tier(s); players skip long celebrations.');
      if (row.skipped && row.skipLatencyMs != null && row.skipLatencyMs > rule.maxSkipLatencyMs) add('MOMENT_SKIP_SLOW', row, row.skipLatencyMs + ' ms', 'A tap must jump to the final amount within ' + rule.maxSkipLatencyMs + ' ms.');
      if ((row.skipped && row.skipLatencyMs == null) || (row.expectSkip === true && !row.skipped)) add('MOMENT_SKIP_IGNORED', row, 'a tap did not jump to the final amount', 'A tap anywhere during the big win must skip to the final amount: do not stop pointer events above the NyaMoments overlay or close it before the amount is shown.');
      if (row.amountPx != null && phone && row.amountPx < rule.minAmountPxPhone) add('MOMENT_TEXT_SMALL', row, 'amount ' + row.amountPx + ' px on a phone', 'Make the win amount at least ' + rule.minAmountPxPhone + ' px on a phone (shorter currency text or a larger font).');
    }
    if (rule.minMs && row.name !== 'bigWin' && !row.skipped && dur < rule.minMs * k) add('MOMENT_TOO_SHORT', row, dur + ' ms', 'Give ' + row.name + ' at least ' + Math.round(rule.minMs * k) + ' ms.');
    if (rule.maxMs && !row.skipped && dur > rule.maxMs * k) add('MOMENT_TOO_LONG', row, dur + ' ms', 'Keep ' + row.name + ' under ' + Math.round(rule.maxMs * k) + ' ms.');
    const minTitle = phone ? rule.minTitlePxPhone : rule.minTitlePxDesktop;
    if (minTitle && row.titlePx != null && row.titlePx < minTitle) add('MOMENT_TEXT_SMALL', row, 'title ' + row.titlePx + ' px', 'Make the ' + row.name + ' title at least ' + minTitle + ' px at this screen size (shorter label or larger font).');
    if (row.frames > 10) {
      const share = row.slowFrames / row.frames;
      if (share > MOMENT_RULES.frames.maxSlowShare || (row.hitches || 0) > MOMENT_RULES.frames.maxHitches) {
        add('MOMENT_JANK', row, Math.round(share * 100) + ' % slow frames, worst ' + row.worstFrameMs + ' ms', 'Lighten ' + row.name + ': fewer particles or glow passes while it plays (peak ' + (row.peakParticles ?? '?') + ' particles).');
      }
    }
  }
  const names = [...new Set(rows.map(r => r.name))];
  return { issues, fixes, summary: rows.length ? (issues.length ? issues.length + ' problem(s) in ' + names.join(', ') : names.length + ' moment type(s) met the studio bar') : 'no moments recorded' };
}
