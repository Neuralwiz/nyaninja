// Reference fixture for the proof-carrying playtest: a tiny top-down ARPG that
// uses NyaKit and implements the playtest contract. Art is painted at runtime
// on a flat magenta background (like generated JPEGs) so background removal is exercised.
(() => {
  const K = window.NyaKit;
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const BROKEN = new URLSearchParams(location.search).get('broken') === '1';
  // ?overwrite=1: the game replaces the kit contract with a bare one afterwards (seen in a live run).
  const OVERWRITE = new URLSearchParams(location.search).get('overwrite') === '1';
  const paint = (draw, w = 96, h = 120, bg = '#ff00ff') => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    g.fillStyle = bg; g.fillRect(0, 0, w, h); draw(g, w, h); return c.toDataURL('image/png');
  };
  const figure = (body, accent) => (g, w, h) => {
    g.fillStyle = body; g.beginPath(); g.ellipse(w / 2, h * 0.62, w * 0.24, h * 0.3, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = accent; g.beginPath(); g.arc(w / 2, h * 0.26, w * 0.17, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#111'; g.fillRect(w * 0.42, h * 0.22, 4, 4); g.fillRect(w * 0.54, h * 0.22, 4, 4);
  };
  // Distinct poses, rendered by NyaKit from the player's actual movement and attack states.
  const heroPose = (stride, angle) => paint((g, w, h) => {
    g.fillStyle = '#423943';
    g.fillRect(33 - stride, 94, 15, 23);
    g.fillRect(49 + stride, 94, 15, 23);
    figure('#8a8f9a', '#d9c7a0')(g, w, h);
    g.translate(61, 68);
    g.rotate(angle);
    g.fillStyle = '#d7e9fe';
    g.fillRect(-3, -34, 6, 32);
    g.fillStyle = '#efb34b';
    g.fillRect(-10, -5, 20, 5);
    g.fillStyle = '#554338';
    g.fillRect(-3, 0, 6, 10);
  });
  const seed = 1337, rnd = K.rng(seed);
  const AREAS = [{ id: 'ruins', name: 'Ruinerna', tint: '#2b2530' }, { id: 'caves', name: 'Grottorna', tint: '#1f2a2e' }, { id: 'throne', name: 'Tronsalen', tint: '#321c1c' }];
  const TYPES = { ghoul: { hp: 30, speed: 70, dmg: 6, color: '#6a8f5a' }, hound: { hp: 22, speed: 110, dmg: 5, color: '#8f5a3a' }, acolyte: { hp: 40, speed: 55, dmg: 8, color: '#5a5a8f' } };
  let S;
  function reset(keepRestarts = 0) {
    S = { scene: 'title', area: 0, visited: ['ruins'], t: 0,
      player: { x: 120, y: H / 2, hp: 100, maxHp: 100, level: 1, xp: 0, attacks: 0, facing: 1, atkT: 0, hurtT: 0, state: 'idle' },
      enemies: [], loot: [], combat: { attacks: 0, hits: 0, damageDealt: 0, damageTaken: 0, kills: 0 },
      lootStats: { dropped: 0, pickedUp: 0 }, inventory: { open: false, items: [], equipped: { weapon: null, armor: null } },
      boss: null, game: { restartCount: keepRestarts, deaths: 0, paused: false } };
    spawnArea();
  }
  function spawnArea() {
    S.enemies = []; S.loot = []; S.boss = null;
    const types = Object.keys(TYPES);
    if (S.area < 2) for (let i = 0; i < 4; i++) { const type = types[(i + S.area) % 3]; S.enemies.push({ id: 'e' + S.area + i, type, x: 420 + rnd() * 300, y: 80 + rnd() * (H - 160), hp: TYPES[type].hp, maxHp: TYPES[type].hp, alive: true, state: 'idle', cd: 0 }); }
    else S.boss = { id: 'warden', x: W - 200, y: H / 2, hp: 300, maxHp: 300, alive: true, present: true, phase: 1, pattern: 'slam', patternsSeen: ['slam'], t: 0, cd: 1 };
  }
  const keys = new Set();
  addEventListener('keydown', e => {
    keys.add(e.code);
    if (S.scene === 'title' && (e.code === 'Enter' || e.code === 'Space')) { S.scene = 'playing'; return; }
    if (e.code === 'Escape') { if (S.scene === 'playing') { S.scene = 'paused'; S.game.paused = true; } else if (S.scene === 'paused') { S.scene = 'playing'; S.game.paused = false; } }
    if (e.code === 'KeyI') S.inventory.open = !S.inventory.open;
    if (/^Digit[1-4]$/.test(e.code)) equip(Number(e.code.slice(5)) - 1);
    if (e.code === 'KeyR' && S.scene === 'dead') restart();
    if (e.code === 'Space' && S.scene === 'playing') attack();
  });
  addEventListener('keyup', e => keys.delete(e.code));
  canvas.addEventListener('mousedown', e => {
    const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left) * W / r.width;
    if (S.scene === 'title') { S.scene = 'playing'; return; }
    if (S.scene === 'playing') { S.player.facing = x < S.player.x ? -1 : 1; attack(); }
  });
  document.getElementById('restart').addEventListener('click', restart);
  function restart() { const n = S.game.restartCount + 1; reset(n); S.scene = 'playing'; document.getElementById('restart').hidden = true; }
  function equip(i) { const item = S.inventory.items[i]; if (!item) return; S.inventory.equipped[item.slot] = item.id; item.equipped = true; K.sfx('ui'); }
  function attack() {
    const p = S.player; if (p.atkT > 0) return;
    p.atkT = 0.3; p.attacks++; S.combat.attacks++; K.sfx('swing');
    if (BROKEN) return; // the deliberate bug the ledger must catch
    const reach = 70, dmg = 12 + (S.inventory.equipped.weapon ? 8 : 0);
    const targets = [...S.enemies.filter(e => e.alive), ...(S.boss && S.boss.alive ? [S.boss] : [])];
    for (const e of targets) {
      if (Math.hypot(e.x - p.x, e.y - p.y) > reach + (e === S.boss ? 40 : 0)) continue;
      e.hp -= dmg; S.combat.hits++; S.combat.damageDealt += dmg; K.juice.number(e.x, e.y - 60, dmg); K.particles.emit(e.x, e.y - 30, { count: 14, color: '#ff7a3a', speed: 160 }); K.juice.shake(4); K.sfx('hit'); e.hitT = 0.15;
      if (e.hp <= 0) { e.alive = false; e.hp = 0; S.combat.kills++; p.xp += 25; K.sfx('kill');
        if (p.xp >= p.level * 50) { p.level++; p.xp = 0; p.maxHp += 10; p.hp = p.maxHp; K.sfx('levelup'); }
        if (e !== S.boss) { const kinds = [['sword', 'weapon', 'Ashblade'], ['mail', 'armor', 'Ember Mail'], ['ring', 'armor', 'Cinder Ring']]; const k = kinds[S.combat.kills % 3]; S.loot.push({ id: k[0] + S.combat.kills, type: k[0], slot: k[1], name: k[2], x: e.x, y: e.y }); S.lootStats.dropped++; }
        else S.scene = 'won';
      }
    }
  }
  function update(dt) {
    if (S.scene !== 'playing') return;
    const p = S.player; S.t += dt;
    let dx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    let dy = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    p.state = p.atkT > 0 ? 'attack' : p.hurtT > 0 ? 'hit' : dx || dy ? 'walk' : 'idle';
    if (dx) p.facing = dx;
    p.x = Math.max(20, Math.min(W - 10, p.x + dx * 200 * dt)); p.y = Math.max(40, Math.min(H - 20, p.y + dy * 200 * dt));
    p.atkT = Math.max(0, p.atkT - dt); p.hurtT = Math.max(0, p.hurtT - dt);
    if (p.x >= W - 12 && S.area < 2 && S.enemies.every(e => !e.alive || true)) { S.area++; S.visited.push(AREAS[S.area].id); p.x = 40; spawnArea(); K.sfx('door'); }
    for (const e of S.enemies) {
      if (!e.alive) continue; const d = Math.hypot(p.x - e.x, p.y - e.y); const T = TYPES[e.type];
      e.state = d < 260 ? (d < 40 ? 'attack' : 'chase') : 'idle'; e.hitT = Math.max(0, (e.hitT || 0) - dt);
      if (e.state === 'chase') { e.x += (p.x - e.x) / d * T.speed * dt; e.y += (p.y - e.y) / d * T.speed * dt; }
      e.cd -= dt; if (e.state === 'attack' && e.cd <= 0) { e.cd = 0.8; hurt(T.dmg); }
    }
    const b = S.boss;
    if (b && b.alive) { b.t += dt; b.cd -= dt; if (b.t > 2) { b.t = 0; b.pattern = b.pattern === 'slam' ? 'fire_ring' : 'slam'; if (!b.patternsSeen.includes(b.pattern)) b.patternsSeen.push(b.pattern); }
      if (b.cd <= 0) { b.cd = 1.2; if (Math.hypot(p.x - b.x, p.y - b.y) < (b.pattern === 'slam' ? 120 : 220)) hurt(10); K.particles.emit(b.x, b.y, { count: 30, color: b.pattern === 'slam' ? '#ffcc66' : '#ff4422', speed: 220 }); } }
    for (let i = S.loot.length - 1; i >= 0; i--) { const l = S.loot[i]; if (Math.hypot(l.x - p.x, l.y - p.y) < 40) { S.inventory.items.push({ id: l.id, type: l.type, slot: l.slot, name: l.name, equipped: false }); S.loot.splice(i, 1); S.lootStats.pickedUp++; K.sfx('pickup'); } }
    K.particles.update(dt); K.juice.update(dt);
  }
  function hurt(n) { const p = S.player; p.hp = Math.max(0, p.hp - n); p.hurtT = 0.2; S.combat.damageTaken += n; K.sfx('hurt'); if (p.hp <= 0) { S.scene = 'dead'; S.game.deaths++; K.sfx('death'); document.getElementById('restart').hidden = false; } }
  function render() {
    const a = AREAS[S.area];
    ctx.save(); K.juice.applyShake(ctx, 1 / 60);
    const pat = K.pattern(ctx, 'floor'); ctx.fillStyle = pat || a.tint; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = a.tint; ctx.globalAlpha = 0.5; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
    for (const l of S.loot) { K.draw(ctx, 'loot', l.x, l.y, { type: 'loot:' + l.type, scale: 0.5 }); }
    const ents = [...S.enemies.filter(e => e.alive).map(e => ({ e, id: 'enemy-' + e.type, type: 'enemy:' + e.type })), ...(S.boss && S.boss.alive ? [{ e: S.boss, id: 'boss', type: 'boss' }] : []), { e: S.player, id: 'hero', type: 'player' }];
    ents.sort((u, v) => u.e.y - v.e.y);
    for (const { e, id, type } of ents) K.draw(ctx, id, e.x, e.y, { type, state: e === S.player ? S.player.state : e.hitT > 0 ? 'hit' : e.state === 'chase' ? 'walk' : e.state === 'attack' ? 'attack' : 'idle', flip: e === S.player ? S.player.facing < 0 : false, scale: e === S.boss ? 1.6 : 1, flash: e.hitT > 0 ? 0.7 : 0 });
    K.particles.draw(ctx); K.juice.draw(ctx);
    K.lighting(ctx, W, H, [{ x: S.player.x, y: S.player.y - 30, radius: 230, color: 'rgba(255,170,90,0.6)', flicker: true }, { x: 60, y: 60, radius: 120, color: 'rgba(255,90,40,0.5)', flicker: true }], { ambient: 'rgba(6,4,12,0.62)' });
    K.fog(ctx, W, H);
    ctx.restore();
    // HUD
    const p = S.player;
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(12, 12, 220, 46);
    ctx.fillStyle = '#5a1010'; ctx.fillRect(20, 20, 200, 12); ctx.fillStyle = '#d23a3a'; ctx.fillRect(20, 20, 200 * p.hp / p.maxHp, 12);
    ctx.fillStyle = '#20304a'; ctx.fillRect(20, 38, 200, 8); ctx.fillStyle = '#5fa8ff'; ctx.fillRect(20, 38, 200 * p.xp / (p.level * 50), 8);
    ctx.fillStyle = '#eee'; ctx.font = '12px system-ui'; ctx.fillText('Nivå ' + p.level + ' · ' + a.name, 240, 30);
    if (S.inventory.open) { ctx.fillStyle = 'rgba(10,8,14,0.9)'; ctx.fillRect(W - 260, 60, 240, 200); ctx.fillStyle = '#ddd'; ctx.fillText('Inventarie', W - 245, 82); S.inventory.items.slice(0, 8).forEach((it, i) => ctx.fillText((i + 1) + '. ' + it.name + (it.equipped ? ' (på)' : ''), W - 245, 104 + i * 18)); }
    if (S.scene === 'title') { ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#e8d7b0'; ctx.font = '28px serif'; ctx.fillText('Proof Crown — tryck Enter', W / 2 - 170, H / 2); }
    if (S.scene === 'paused') { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#fff'; ctx.font = '24px serif'; ctx.fillText('Paus', W / 2 - 30, H / 2); }
    if (S.scene === 'dead') { ctx.fillStyle = 'rgba(60,0,0,0.6)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#fff'; ctx.font = '24px serif'; ctx.fillText('Du dog', W / 2 - 40, H / 2); }
  }
  let lastT = performance.now();
  function frame(t) { const dt = Math.min(0.05, (t - lastT) / 1000); lastT = t; update(dt); render(); requestAnimationFrame(frame); }
  reset();
  Promise.all([
    K.loadAnimation('hero', {
      idle: heroPose(0, 0.4),
      walk: [heroPose(6, 0.65), heroPose(0, 0.4), heroPose(-6, 0.15), heroPose(0, 0.4)],
      attack: { loop: false, fps: 12, frames: [-0.4, 0.65, 1.55, 2.2].map(angle => ({ src: heroPose(4, angle) })) }
    }, { height: 96, fps: 10 }),
    K.loadSprite('boss', paint(figure('#bd492c', '#ffc566'), 140, 170), { height: 128 }),
    ...Object.entries(TYPES).map(([type, T]) => K.loadSprite('enemy-' + type, paint(figure(T.color, '#222')), { height: 88 })),
    K.loadSprite('loot', paint(g => { g.fillStyle = '#e0b040'; g.beginPath(); g.arc(48, 70, 22, 0, Math.PI * 2); g.fill(); }), { height: 44 }),
    K.loadSprite('floor', paint((g, w, h) => { for (let i = 0; i < 40; i++) { g.fillStyle = i % 2 ? '#3a3238' : '#2e282e'; g.fillRect((i * 37) % w, (i * 53) % h, 30, 20); } }, 128, 128, '#332b31'), { kind: 'tile' })
  ]).then(() => requestAnimationFrame(frame));
  K.contract({
    seed, canvas, worldToCanvas: (x, y) => ({ x, y }),
    controls: { attack: 'mouse', inventory: 'KeyI', pause: 'Escape', restart: 'KeyR', interact: 'KeyE' },
    // Project probes for owner excerpts. Coverage requires claim.intent to equal the registered sourceText.
    testPlan: {
      scenarios: {
        wasdmove: [{ op: 'key', key: 'KeyD', ms: 450 }],
        mousehit: [{ op: 'arrange', name: 'near_enemy' }, { op: 'mouse', target: 'enemy' }, { op: 'wait', ms: 160 }]
      },
      claims: [
        { id: 'move', label: 'WASD moves the player', intent: 'WASD movement', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } },
        { id: 'attack', label: 'Mouse attack hits', intent: 'Mouse to attack', scenario: 'mousehit', assertion: { path: 'combat.hits', op: 'increased' } },
        { id: 'wasd', label: 'WASD-rörelse flyttar spelaren', intent: 'WASD-rörelse', scenario: 'wasdmove', assertion: { path: 'player.x', op: 'changed' } },
        { id: 'mus', label: 'Musattack träffar', intent: 'musattacker', scenario: 'mousehit', assertion: { path: 'combat.hits', op: 'increased' } }
      ]
    },
    snapshot: () => ({ scene: S.scene, player: { x: S.player.x, y: S.player.y, hp: S.player.hp, maxHp: S.player.maxHp, level: S.player.level, xp: S.player.xp + (S.player.level - 1) * 1000, state: S.player.state },
      enemies: S.enemies.map(e => ({ id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, maxHp: e.maxHp, alive: e.alive, state: e.state })),
      combat: { ...S.combat }, loot: { dropped: S.lootStats.dropped, pickedUp: S.lootStats.pickedUp, onGround: S.loot.map(l => ({ id: l.id, type: l.type, x: l.x, y: l.y })) },
      inventory: { open: S.inventory.open, items: S.inventory.items.map(i => ({ id: i.id, type: i.type, equipped: i.equipped })), equipped: { ...S.inventory.equipped } },
      area: { id: AREAS[S.area].id, index: S.area, count: AREAS.length, visited: S.visited.slice() },
      boss: S.boss ? { present: true, alive: S.boss.alive, hp: S.boss.hp, maxHp: S.boss.maxHp, x: S.boss.x, y: S.boss.y, pattern: S.boss.pattern, patternsSeen: S.boss.patternsSeen.slice() } : { present: false },
      game: { ...S.game } }),
    arrange: name => {
      const p = S.player; if (S.scene === 'title') S.scene = 'playing';
      const alive = S.enemies.filter(e => e.alive);
      if (name === 'near_enemy' || name === 'enemy_in_sight') { if (!alive.length) { S.area = 0; spawnArea(); } const e = S.enemies.find(x => x.alive); p.x = e.x - (name === 'near_enemy' ? 45 : 200); p.y = e.y; return true; }
      if (name === 'loot_nearby') { S.loot.push({ id: 'ring-test', type: 'ring', slot: 'armor', name: 'Cinder Ring', x: p.x + 60, y: p.y }); S.lootStats.dropped++; return true; }
      if (name === 'give_item') { S.inventory.items.unshift({ id: 'sword-test', type: 'sword', slot: 'weapon', name: 'Ashblade', equipped: false }); S.inventory.open = true; return true; }
      if (name === 'near_exit') { if (S.area >= 2) { S.area = 0; S.visited = ['ruins']; spawnArea(); } for (const e of S.enemies) e.x = Math.max(e.x, 0), e.alive = e.alive && e.x < W - 200; p.x = W - 60; p.y = H / 2; return true; }
      if (name === 'boss_arena') { S.area = 2; if (!S.visited.includes('throne')) S.visited.push('throne'); spawnArea(); p.x = S.boss.x - 100; p.y = S.boss.y; return true; }
      if (name === 'low_hp') { p.hp = 1; return true; }
      return false;
    }
  });
  if (OVERWRITE) { const kitApi = window.__NYANINJA_GAMEPLAY__; window.__NYANINJA_GAMEPLAY__ = { snapshot: () => { const raw = kitApi.snapshot(); delete raw.render; for (const e of raw.enemies || []) delete e.screen; return raw; } }; }
})();
