/**
 * NyaSlot: the round engine for slot games NyaNinja builds.
 *
 * A slot's maths must never be hand-written per game by a model: one wrong
 * comparison and the game pays 140 % or 60 %. NyaSlot runs a declarative spec
 * (grid, symbols, weights, paytable, pay model, tumble, free spins, multipliers,
 * feature buy, max-win cap) through one tested engine:
 *
 *   - deterministic: every round is a pure function of (spec, seed, bet, mode), so any
 *     round can be replayed exactly in Node from what the browser recorded;
 *   - integer money: every amount is in minor units (öre/cents), never fractions;
 *   - the same source runs in the browser (nyaninja-slot.js, window.NyaSlot) and in the
 *     Worker/Node, which is what makes simulation, tuning and replay honest;
 *   - results are data: the client presents round.steps and never computes a win itself.
 *
 * Pay models: 'lines' (paylines, left to right), 'ways' (adjacent reels, all ways),
 * 'cluster' (orthogonally connected groups), 'anywhere' (scatter pays, N+ anywhere).
 * The RNG (sfc32 seeded by cyrb128) is fine for play money and simulation; it is not a
 * certified RNG, and real-money deployment needs a certified RNG and independent maths
 * certification.
 */
export function installNyaSlot(root) {
  'use strict';
  root = root || {};
  if (root.NyaSlot) return root.NyaSlot;
  const SCHEMA = 'nyaslot/v1';
  const fail = (code, detail) => { const err = new Error(code + (detail ? ': ' + detail : '')); err.code = code; throw err; };
  const isObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const int = v => Number.isSafeInteger(v);
  const num = v => typeof v === 'number' && Number.isFinite(v);

  // ---------- RNG ----------
  function cyrb128(str) {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
    for (let i = 0, k; i < str.length; i++) {
      k = str.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067); h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213); h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067); h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213); h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= (h2 ^ h3 ^ h4); h2 ^= h1; h3 ^= h1; h4 ^= h1;
    return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
  }
  function rng(seed) {
    let [a, b, c, d] = cyrb128(String(seed));
    const next = () => {
      a |= 0; b |= 0; c |= 0; d |= 0;
      const t = (((a + b) | 0) + d) | 0;
      d = (d + 1) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); c = (c + t) | 0;
      return (t >>> 0) / 4294967296;
    };
    for (let i = 0; i < 12; i++) next();
    return next;
  }
  function freshSeed() {
    try { const a = new Uint32Array(4); root.crypto.getRandomValues(a); return Array.from(a, v => v.toString(36)).join('-'); }
    catch { return Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e9).toString(36); }
  }

  // ---------- spec ----------
  const PAY_MODELS = ['lines', 'ways', 'cluster', 'anywhere'];
  const KINDS = ['high', 'low', 'wild', 'scatter', 'multiplier'];
  function payTable(raw, where) {
    if (raw == null) return null;
    if (!isObj(raw)) fail('NYASLOT_PAYS_INVALID', where);
    const rows = Object.entries(raw).map(([k, v]) => [Number(k), v]);
    if (!rows.length || rows.some(([k, v]) => !int(k) || k < 1 || k > 64 || !num(v) || v < 0 || v > 100000)) fail('NYASLOT_PAYS_INVALID', where);
    rows.sort((x, y) => x[0] - y[0]);
    return rows;
  }
  function weights(raw, reels, where) {
    if (num(raw) && raw >= 0) return Array(reels).fill(raw);
    if (Array.isArray(raw) && raw.length === reels && raw.every(w => num(w) && w >= 0)) return raw.slice();
    fail('NYASLOT_WEIGHTS_INVALID', where);
  }
  /** Validate and normalise a spec. Throws NYASLOT_* codes; returns a frozen, engine-ready object. */
  function validate(spec) {
    if (!isObj(spec) || spec.schema !== SCHEMA) fail('NYASLOT_SCHEMA_REQUIRED', SCHEMA);
    if (typeof spec.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(spec.id)) fail('NYASLOT_ID_INVALID');
    const g = spec.grid;
    if (!isObj(g) || !int(g.reels) || !int(g.rows) || g.reels < 3 || g.reels > 8 || g.rows < 1 || g.rows > 8) fail('NYASLOT_GRID_INVALID');
    const reels = g.reels, rows = g.rows;
    const m = spec.money;
    if (!isObj(m) || typeof m.currency !== 'string' || !/^[A-Z]{3}$/.test(m.currency) || !int(m.minorPerMajor) || m.minorPerMajor < 1 ||
        !Array.isArray(m.bets) || !m.bets.length || m.bets.some(b => !int(b) || b < 1) || !m.bets.includes(m.defaultBet)) fail('NYASLOT_MONEY_INVALID');
    if (!PAY_MODELS.includes(spec.pays)) fail('NYASLOT_PAY_MODEL_INVALID', PAY_MODELS.join('|'));
    if (!Array.isArray(spec.symbols) || spec.symbols.length < 3 || spec.symbols.length > 24) fail('NYASLOT_SYMBOLS_INVALID');
    const seen = new Set();
    const symbols = spec.symbols.map((s, i) => {
      if (!isObj(s) || typeof s.id !== 'string' || !/^[a-z0-9_-]{1,24}$/.test(s.id) || seen.has(s.id)) fail('NYASLOT_SYMBOL_INVALID', String(i));
      seen.add(s.id);
      if (!KINDS.includes(s.kind)) fail('NYASLOT_SYMBOL_KIND_INVALID', s.id);
      const pays = payTable(s.pays, s.id);
      if ((s.kind === 'high' || s.kind === 'low') && !pays) fail('NYASLOT_SYMBOL_PAYS_REQUIRED', s.id);
      return { id: s.id, kind: s.kind, pays, weight: weights(s.weight, reels, s.id), freeWeight: s.freeWeight == null ? null : weights(s.freeWeight, reels, s.id + '.freeWeight') };
    });
    const one = kind => { const list = symbols.filter(s => s.kind === kind); if (list.length > 1) fail('NYASLOT_SYMBOL_KIND_DUPLICATE', kind); return list[0] ? symbols.indexOf(list[0]) : -1; };
    const wild = one('wild'), scatter = one('scatter'), multiplier = one('multiplier');
    if (!symbols.some(s => s.kind === 'high' || s.kind === 'low')) fail('NYASLOT_SYMBOLS_INVALID', 'no paying symbol');
    let lines = null;
    if (spec.pays === 'lines') {
      if (!Array.isArray(spec.lines) || !spec.lines.length || spec.lines.length > 200 ||
          spec.lines.some(l => !Array.isArray(l) || l.length !== reels || l.some(r => !int(r) || r < 0 || r >= rows))) fail('NYASLOT_LINES_INVALID');
      lines = spec.lines.map(l => l.slice());
    }
    const minCluster = spec.pays === 'cluster' ? (int(spec.minCluster) ? spec.minCluster : 5) : 0;
    if (spec.pays === 'cluster' && (minCluster < 3 || minCluster > reels * rows)) fail('NYASLOT_MIN_CLUSTER_INVALID');
    let freeSpins = null;
    if (spec.freeSpins != null) {
      const f = spec.freeSpins;
      if (scatter < 0) fail('NYASLOT_FREE_SPINS_NEED_SCATTER');
      if (!isObj(f) || !int(f.trigger) || f.trigger < 2 || !int(f.spins) || f.spins < 1 || f.spins > 100) fail('NYASLOT_FREE_SPINS_INVALID');
      const r = f.retrigger;
      if (r != null && (!isObj(r) || !int(r.count) || r.count < 1 || !int(r.spins) || r.spins < 1 || r.spins > 100)) fail('NYASLOT_RETRIGGER_INVALID');
      freeSpins = { trigger: f.trigger, spins: f.spins, retrigger: r ? { count: r.count, spins: r.spins } : null, maxSpins: int(f.maxSpins) ? f.maxSpins : 200 };
    }
    let multipliers = null;
    if (multiplier >= 0) {
      const mm = spec.multipliers;
      if (!isObj(mm) || !Array.isArray(mm.values) || !mm.values.length ||
          mm.values.some(v => !Array.isArray(v) || v.length !== 2 || !num(v[0]) || v[0] < 1 || v[0] > 10000 || !num(v[1]) || v[1] <= 0)) fail('NYASLOT_MULTIPLIERS_INVALID');
      const modes = Array.isArray(mm.in) && mm.in.length ? mm.in : ['free'];
      if (modes.some(x => x !== 'base' && x !== 'free')) fail('NYASLOT_MULTIPLIERS_INVALID', 'in');
      multipliers = { values: mm.values.map(v => [v[0], v[1]]), in: modes, accumulate: mm.accumulate === true };
    }
    if (freeSpins && !freeSpins.trigger) fail('NYASLOT_FREE_SPINS_INVALID');
    const maxWinMultiple = num(spec.maxWinMultiple) && spec.maxWinMultiple >= 10 ? spec.maxWinMultiple : 5000;
    let buy = null;
    if (spec.buy != null) {
      if (!freeSpins || !isObj(spec.buy) || !num(spec.buy.cost) || spec.buy.cost < 1 || spec.buy.cost > 2000) fail('NYASLOT_BUY_INVALID');
      buy = { cost: spec.buy.cost };
    }
    if (spec.targetRtp != null && (!num(spec.targetRtp) || spec.targetRtp < 0.8 || spec.targetRtp > 0.995)) fail('NYASLOT_TARGET_RTP_INVALID');
    // Cumulative weights per mode and reel; multiplier symbols only appear in the modes they are enabled for.
    const cumulative = mode => Array.from({ length: reels }, (_, reel) => {
      let total = 0;
      const cum = symbols.map((s, i) => {
        let w = mode === 'free' && s.freeWeight ? s.freeWeight[reel] : s.weight[reel];
        if (i === multiplier && !(multipliers && multipliers.in.includes(mode))) w = 0;
        total += w; return total;
      });
      if (!(total > 0)) fail('NYASLOT_WEIGHTS_INVALID', 'reel ' + reel + ' in ' + mode);
      return { cum, total };
    });
    return Object.freeze({
      schema: SCHEMA, id: spec.id, name: String(spec.name || spec.id).slice(0, 60), version: String(spec.version || '1'),
      reels, rows, money: { currency: m.currency, minorPerMajor: m.minorPerMajor, bets: m.bets.slice(), defaultBet: m.defaultBet },
      pays: spec.pays, lines, minCluster, tumble: spec.tumble === true, symbols, wild, scatter, multiplier,
      freeSpins, multipliers, maxWinMultiple, buy, targetRtp: spec.targetRtp ?? null,
      weights: { base: cumulative('base'), free: cumulative('free') }
    });
  }

  // ---------- engine ----------
  function create(input) {
    const S = input && input.weights && input.symbols && input.schema === SCHEMA && Object.isFrozen(input) ? input : validate(input);
    const R = S.reels, H = S.rows, N = R * H;
    const paying = S.symbols.map(s => s.kind === 'high' || s.kind === 'low');
    const payOf = (sym, n) => {
      const table = S.symbols[sym].pays; if (!table) return 0;
      let pay = 0; for (const [k, v] of table) if (n >= k) pay = v; return pay;
    };
    const minKey = sym => { const t = S.symbols[sym].pays; return t ? t[0][0] : Infinity; };
    const drawSymbol = (next, mode, reel) => {
      const w = S.weights[mode][reel], x = next() * w.total;
      for (let i = 0; i < w.cum.length; i++) if (x < w.cum[i]) return i;
      return w.cum.length - 1;
    };
    const drawMultiplier = next => {
      const vals = S.multipliers.values; let total = 0; for (const v of vals) total += v[1];
      let x = next() * total; for (const v of vals) { x -= v[1]; if (x < 0) return v[0]; }
      return vals[vals.length - 1][0];
    };
    const fill = (grid, mult, idx, next, mode) => {
      const s = drawSymbol(next, mode, Math.floor(idx / H));
      grid[idx] = s; mult[idx] = s === S.multiplier ? drawMultiplier(next) : 0;
    };

    // Each evaluator returns wins as { sym, cells: Int array, count, ways, pay (bet multiple) }.
    function evalLines(grid) {
      const wins = [];
      for (let li = 0; li < S.lines.length; li++) {
        const line = S.lines[li];
        let base = -1;
        for (let r = 0; r < R; r++) { const s = grid[r * H + line[r]]; if (s !== S.wild) { base = s; break; } }
        let wildRun = 0; while (wildRun < R && grid[wildRun * H + line[wildRun]] === S.wild) wildRun++;
        let best = null;
        if (base >= 0 && paying[base]) {
          let n = 0; while (n < R) { const s = grid[n * H + line[n]]; if (s === base || s === S.wild) n++; else break; }
          const pay = payOf(base, n); if (pay > 0) best = { sym: base, count: n, pay };
        }
        if (S.wild >= 0 && wildRun > 0) { const pay = payOf(S.wild, wildRun); if (pay > 0 && (!best || pay > best.pay)) best = { sym: S.wild, count: wildRun, pay }; }
        if (best) wins.push({ sym: best.sym, count: best.count, ways: 1, line: li, pay: best.pay, cells: Array.from({ length: best.count }, (_, r) => r * H + line[r]) });
      }
      return wins;
    }
    function evalWays(grid) {
      const wins = [];
      for (let s = 0; s < S.symbols.length; s++) {
        if (!paying[s]) continue;
        let ways = 1, n = 0; const cells = [];
        for (let r = 0; r < R; r++) {
          let k = 0; for (let h = 0; h < H; h++) { const v = grid[r * H + h]; if (v === s || v === S.wild) { k++; cells.push(r * H + h); } }
          if (!k) break; ways *= k; n++;
        }
        if (n >= minKey(s)) {
          const pay = payOf(s, n);
          if (pay > 0) { const keep = cells.filter(c => Math.floor(c / H) < n); wins.push({ sym: s, count: n, ways, pay: pay * ways, cells: keep }); }
        }
      }
      return wins;
    }
    function evalCluster(grid) {
      const wins = [], done = new Uint8Array(N);
      for (let start = 0; start < N; start++) {
        const s = grid[start];
        if (done[start] || !paying[s]) continue;
        const inGroup = new Uint8Array(N), stack = [start], cells = []; inGroup[start] = 1;
        while (stack.length) {
          const c = stack.pop(); cells.push(c); if (grid[c] === s) done[c] = 1;
          const r = Math.floor(c / H), h = c % H;
          const nb = [];
          if (h > 0) nb.push(c - 1); if (h < H - 1) nb.push(c + 1); if (r > 0) nb.push(c - H); if (r < R - 1) nb.push(c + H);
          for (const x of nb) if (!inGroup[x] && (grid[x] === s || grid[x] === S.wild)) { inGroup[x] = 1; stack.push(x); }
        }
        if (cells.length >= S.minCluster) { const pay = payOf(s, cells.length); if (pay > 0) wins.push({ sym: s, count: cells.length, ways: 1, pay, cells: cells.sort((a, b) => a - b) }); }
      }
      return wins;
    }
    function evalAnywhere(grid) {
      const wins = [];
      for (let s = 0; s < S.symbols.length; s++) {
        if (!paying[s]) continue;
        const cells = []; for (let c = 0; c < N; c++) if (grid[c] === s) cells.push(c);
        if (cells.length >= minKey(s)) { const pay = payOf(s, cells.length); if (pay > 0) wins.push({ sym: s, count: cells.length, ways: 1, pay, cells }); }
      }
      return wins;
    }
    const evaluate = S.pays === 'lines' ? evalLines : S.pays === 'ways' ? evalWays : S.pays === 'cluster' ? evalCluster : evalAnywhere;
    const cellOut = c => [Math.floor(c / H), c % H];
    const gridOut = (grid, mult) => Array.from({ length: R }, (_, r) => Array.from({ length: H }, (_, h) => { const c = r * H + h, id = S.symbols[grid[c]].id; return mult[c] ? id + ':x' + mult[c] : id; }));

    /** One tumble sequence (a base spin or one free spin). */
    function sequence(next, mode, betMinor, trace, fsMult) {
      const grid = new Int16Array(N), mult = new Float64Array(N);
      for (let c = 0; c < N; c++) fill(grid, mult, c, next, mode);
      const steps = trace ? [] : null;
      let win = 0;
      for (let k = 0; k < 80; k++) {
        const wins = evaluate(grid);
        let stepWin = 0; for (const w of wins) { w.winMinor = Math.round(w.pay * betMinor); stepWin += w.winMinor; }
        win += stepWin;
        if (trace) steps.push({ grid: gridOut(grid, mult), wins: wins.map(w => ({ symbol: S.symbols[w.sym].id, count: w.count, ways: w.ways, ...(w.line != null ? { line: w.line } : {}), cells: w.cells.map(cellOut), winMinor: w.winMinor })), winMinor: stepWin });
        if (!S.tumble || !wins.length) break;
        // Tumble: winning cells vanish, the rest fall, new symbols drop in from the top.
        const gone = new Uint8Array(N); for (const w of wins) for (const c of w.cells) gone[c] = 1;
        for (let r = 0; r < R; r++) {
          const keepS = [], keepM = [];
          for (let h = H - 1; h >= 0; h--) { const c = r * H + h; if (!gone[c]) { keepS.push(grid[c]); keepM.push(mult[c]); } }
          for (let h = H - 1, i = 0; h >= 0; h--, i++) {
            const c = r * H + h;
            if (i < keepS.length) { grid[c] = keepS[i]; mult[c] = keepM[i]; } else fill(grid, mult, c, next, mode);
          }
        }
      }
      // Multipliers on the final grid apply to this sequence's win (only if it won).
      let multSum = 0; const multCells = [];
      if (S.multiplier >= 0) for (let c = 0; c < N; c++) if (grid[c] === S.multiplier) { multSum += mult[c]; multCells.push({ cell: cellOut(c), value: mult[c] }); }
      let applied = 0;
      if (win > 0 && multSum > 0) {
        if (mode === 'free' && S.multipliers.accumulate) { fsMult.total += multSum; applied = fsMult.total; }
        else applied = multSum;
        win = Math.round(win * applied);
      } else if (win > 0 && mode === 'free' && S.multipliers && S.multipliers.accumulate && fsMult.total > 0) {
        applied = fsMult.total; win = Math.round(win * applied);
      }
      let scatters = 0; if (S.scatter >= 0) for (let c = 0; c < N; c++) if (grid[c] === S.scatter) scatters++;
      let scatterWin = 0;
      if (S.scatter >= 0 && scatters > 0) scatterWin = Math.round(payOf(S.scatter, scatters) * betMinor);
      win += scatterWin;
      return { win, scatters, scatterWin, multiplier: applied, multipliers: multCells, steps };
    }

    /**
     * spin({ betMinor, seed, mode: 'base' | 'buy', trace }) → round result (pure data).
     * mode 'buy' pays buy.cost × bet and goes straight to free spins.
     */
    function spin(o = {}) {
      const betMinor = o.betMinor ?? S.money.defaultBet;
      if (!S.money.bets.includes(betMinor)) fail('NYASLOT_BET_INVALID', String(betMinor));
      const mode = o.mode || 'base';
      if (mode !== 'base' && !(mode === 'buy' && S.buy)) fail('NYASLOT_MODE_INVALID', mode);
      const seed = o.seed != null ? String(o.seed) : freshSeed();
      const trace = o.trace !== false;
      const next = rng(seed);
      const wagerMinor = mode === 'buy' ? Math.round(S.buy.cost * betMinor) : betMinor;
      const capMinor = Math.round(S.maxWinMultiple * betMinor);
      const fsMult = { total: 0 };
      let baseWin = 0, base = null, triggered = false, spinsLeft = 0;
      if (mode === 'base') {
        base = sequence(next, 'base', betMinor, trace, fsMult);
        baseWin = base.win;
        if (S.freeSpins && base.scatters >= S.freeSpins.trigger) { triggered = true; spinsLeft = S.freeSpins.spins; }
      } else { triggered = true; spinsLeft = S.freeSpins.spins; }
      let freeWin = 0, played = 0, retriggers = 0, capped = false;
      const free = trace ? [] : null;
      while (spinsLeft > 0 && played < S.freeSpins.maxSpins) {
        spinsLeft--; played++;
        const seq = sequence(next, 'free', betMinor, trace, fsMult);
        freeWin += seq.win;
        if (S.freeSpins.retrigger && seq.scatters >= S.freeSpins.retrigger.count) { spinsLeft += S.freeSpins.retrigger.spins; retriggers++; }
        if (trace) free.push({ index: played, steps: seq.steps, multipliers: seq.multipliers, multiplierApplied: seq.multiplier, scatters: seq.scatters, scatterWinMinor: seq.scatterWin, winMinor: seq.win, totalMultiplier: fsMult.total, spinsLeft });
        if (baseWin + freeWin >= capMinor) break;
      }
      let total = baseWin + freeWin;
      if (total > capMinor) { total = capMinor; capped = true; } else if (total === capMinor && triggered) capped = true;
      const round = {
        schema: 'nyaslot/round/v1', game: S.id, specVersion: S.version, seed, mode, betMinor, wagerMinor,
        baseWinMinor: baseWin, freeWinMinor: freeWin, totalWinMinor: total, capped,
        featureTriggered: triggered && mode === 'base', freeSpinsPlayed: played, retriggers, freeSpinsMultiplier: fsMult.total
      };
      if (trace) { round.base = base ? { steps: base.steps, multipliers: base.multipliers, multiplierApplied: base.multiplier, scatters: base.scatters, scatterWinMinor: base.scatterWin, winMinor: base.win } : null; round.free = free; }
      return round;
    }
    const format = (minor, locale) => {
      const major = minor / S.money.minorPerMajor;
      try { return new Intl.NumberFormat(locale || 'sv-SE', { style: 'currency', currency: S.money.currency }).format(major); }
      catch { return major.toFixed(2) + ' ' + S.money.currency; }
    };
    return { spec: S, spin, format, evaluateGrid: (ids) => evaluate(Int16Array.from(ids.flat().map(id => S.symbols.findIndex(s => s.id === id)))).map(w => ({ symbol: S.symbols[w.sym].id, count: w.count, ways: w.ways, pay: w.pay, cells: w.cells.map(cellOut) })) };
  }

  /**
   * simulate(spec, { rounds, seed, betMinor, mode, observations }) — round i uses seed `${seed}:${i}`,
   * so any interesting round of a simulation can be replayed exactly.
   */
  function simulate(spec, o = {}) {
    const engine = create(spec), S = engine.spec;
    const rounds = Math.max(1, Math.min(5_000_000, Math.floor(o.rounds || 100000)));
    const seed = String(o.seed ?? 'sim'), betMinor = o.betMinor ?? S.money.defaultBet, mode = o.mode || 'base';
    let wager = 0, paid = 0, basePaid = 0, freePaid = 0, hits = 0, features = 0, capped = 0, sumSq = 0, sumSqBase = 0, maxWin = 0, maxSeed = null;
    const over = { x10: 0, x100: 0, x1000: 0 };
    const obs = o.observations ? [] : null;
    for (let i = 0; i < rounds; i++) {
      const id = seed + ':' + i;
      const r = engine.spin({ betMinor, seed: id, mode, trace: false });
      wager += r.wagerMinor; paid += r.totalWinMinor;
      const capCut = r.baseWinMinor + r.freeWinMinor - r.totalWinMinor;
      basePaid += r.baseWinMinor; freePaid += r.freeWinMinor - capCut;
      if (r.totalWinMinor > 0) hits++;
      if (r.featureTriggered) features++;
      if (r.capped) capped++;
      const x = r.totalWinMinor / r.wagerMinor; sumSq += x * x;
      const xBase = r.baseWinMinor / r.wagerMinor; sumSqBase += xBase * xBase;
      if (r.totalWinMinor > maxWin) { maxWin = r.totalWinMinor; maxSeed = id; }
      const xb = r.totalWinMinor / betMinor;
      if (xb >= 10) over.x10++; if (xb >= 100) over.x100++; if (xb >= 1000) over.x1000++;
      if (obs) obs.push({ id, wagerMinor: r.wagerMinor, payoutMinor: r.totalWinMinor, featureTriggered: r.featureTriggered });
    }
    const rtp = paid / wager, meanX = rtp;
    const variance = rounds > 1 ? Math.max(0, (sumSq - rounds * meanX * meanX) / (rounds - 1)) : 0;
    const sd = Math.sqrt(variance), half = 1.96 * sd / Math.sqrt(rounds);
    return {
      schema: 'nyaslot/simulation/v1', game: S.id, specVersion: S.version, mode, seed, rounds, betMinor,
      wagerMinor: wager, paidMinor: paid, rtp, rtpCi95: [Math.max(0, rtp - half), rtp + half],
      baseRtp: basePaid / wager, freeRtp: freePaid / wager, hitRate: hits / rounds,
      featureRate: mode === 'base' ? features / rounds : null, featureEvery: mode === 'base' && features ? Math.round(rounds / features) : null,
      baseStdDev: rounds > 1 ? Math.sqrt(Math.max(0, (sumSqBase - rounds * (basePaid / wager) ** 2) / (rounds - 1))) : 0, features,
      stdDev: sd, volatility: sd < 4 ? 'low' : sd < 10 ? 'medium' : sd < 22 ? 'high' : 'very high',
      maxWinMultiple: maxWin / betMinor, maxWinSeed: maxSeed, cappedRounds: capped,
      shareAtLeast: { x10: over.x10 / rounds, x100: over.x100 / rounds, x1000: over.x1000 / rounds },
      ...(obs ? { observations: obs } : {})
    };
  }

  const api = { version: '1.0.0', schema: SCHEMA, validate, create, simulate, rng, seed: freshSeed };
  root.NyaSlot = api;
  // What the browser actually played, for the playtester to replay against the same spec.
  if (root.document) {
    const log = [];
    root.__NYANINJA_SLOT__ = {
      rounds: log,
      record(round, shown = {}) {
        if (!round || round.schema !== 'nyaslot/round/v1') return;
        log.push({ seed: round.seed, mode: round.mode, betMinor: round.betMinor, wagerMinor: round.wagerMinor, totalWinMinor: round.totalWinMinor, game: round.game, specVersion: round.specVersion, shownWin: shown.win == null ? null : String(shown.win), balanceBeforeMinor: Number.isSafeInteger(shown.balanceBeforeMinor) ? shown.balanceBeforeMinor : null, balanceAfterMinor: Number.isSafeInteger(shown.balanceAfterMinor) ? shown.balanceAfterMinor : null, shownBalance: shown.balance == null ? null : String(shown.balance) });
        if (log.length > 500) log.shift();
      },
      ui: null,
      bind(ui) { this.ui = ui && typeof ui === 'object' ? { spin: ui.spin || null, win: ui.win || null, balance: ui.balance || null, idle: typeof ui.idle === 'function' ? ui.idle : null } : null; }
    };
  }
  return api;
}

export const GAME_SLOT_ENGINE_VERSION = 'nyaslot/1.0.0';
export const GAME_SLOT_ENGINE_PATH = 'nyaninja-slot.js';
export const GAME_SLOT_SPEC_PATH = 'slot-math.json';
export function gameSlotEngineSource() {
  return '/* NyaSlot ' + GAME_SLOT_ENGINE_VERSION + ' — installed by NyaNinja. Do not edit; the maths lives in slot-math.json. */\n' +
    '(' + installNyaSlot.toString() + ')(typeof window !== "undefined" ? window : globalThis);\n';
}

/** A Node/Worker-side engine instance that never touches globals. */
export function nyaSlot() { return installNyaSlot({}); }
