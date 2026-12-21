// Diablo-like isometric action-RPG slice used to exercise NyaKit, dungeon topology
// and the proof-carrying playtest. Art is painted at runtime on magenta so
// background removal stays in the same path as generated sprites.
(() => {
  const K = window.NyaKit;
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const paint = (draw, w = 96, h = 120, bg = '#ff00ff') => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    g.fillStyle = bg; g.fillRect(0, 0, w, h); draw(g, w, h); return c.toDataURL('image/png');
  };
  const figure = (body, accent) => (g, w, h) => {
    g.fillStyle = body; g.beginPath(); g.ellipse(w / 2, h * 0.62, w * 0.24, h * 0.3, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = accent; g.beginPath(); g.arc(w / 2, h * 0.26, w * 0.17, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#111'; g.fillRect(w * 0.42, h * 0.22, 4, 4); g.fillRect(w * 0.54, h * 0.22, 4, 4);
  };
  const heroPose = (stride, angle) => paint((g, w, h) => {
    g.fillStyle = '#2c2420';
    g.fillRect(33 - stride, 94, 15, 23);
    g.fillRect(49 + stride, 94, 15, 23);
    figure('#6d6258', '#c9b48a')(g, w, h);
    g.translate(61, 68); g.rotate(angle);
    g.fillStyle = '#d9c27a'; g.fillRect(-3, -36, 6, 34);
    g.fillStyle = '#8a2a1a'; g.fillRect(-11, -6, 22, 6);
  });
  const FALLBACK_GRAPH = {
    schema: 'nyaninja/game-dungeon-graph/v1', startRoomId: 'entrance', bossRoomId: 'boss',
    rooms: [
      { id: 'entrance', kind: 'entrance', label: 'Förseglade ingången' },
      { id: 'nexus', kind: 'hub', label: 'Benvalvets korsning' },
      { id: 'chapel', kind: 'altar', label: 'Askaltaret' },
      { id: 'ossuary', kind: 'combat', label: 'Benhålan' },
      { id: 'treasury', kind: 'treasure', label: 'Skattkammaren' },
      { id: 'boss', kind: 'boss', label: 'Gravvalvet' }
    ],
    edges: [
      { id: 'entry-nexus', from: 'entrance', to: 'nexus', kind: 'corridor', initialState: 'open' },
      { id: 'nexus-chapel', from: 'nexus', to: 'chapel', kind: 'corridor', initialState: 'open' },
      { id: 'nexus-ossuary', from: 'nexus', to: 'ossuary', kind: 'corridor', initialState: 'open' },
      { id: 'ossuary-treasury', from: 'ossuary', to: 'treasury', kind: 'secret_passage', initialState: 'closed' },
      { id: 'chapel-boss', from: 'chapel', to: 'boss', kind: 'locked_gate', initialState: 'locked', requiresKey: 'ash_seal' }
    ],
    keys: [{ id: 'ash_seal', roomId: 'chapel', label: 'Sigillet från Askaltaret' }]
  };
  const ROOM_TINT = { entrance: '#241c18', nexus: '#1d1a22', chapel: '#2a2218', ossuary: '#1b2220', treasury: '#242018', boss: '#2a1414' };
  const ROOM_EXITS = {
    entrance: [{ dir: 'right', edge: 'entry-nexus' }],
    nexus: [{ dir: 'left', edge: 'entry-nexus' }, { dir: 'right', edge: 'nexus-chapel' }, { dir: 'down', edge: 'nexus-ossuary' }],
    chapel: [{ dir: 'left', edge: 'nexus-chapel' }, { dir: 'right', edge: 'chapel-boss' }],
    ossuary: [{ dir: 'up', edge: 'nexus-ossuary' }, { dir: 'right', edge: 'ossuary-treasury' }],
    treasury: [{ dir: 'left', edge: 'ossuary-treasury' }],
    boss: [{ dir: 'left', edge: 'chapel-boss' }]
  };
  const OPPOSITE = { left: 'right', right: 'left', up: 'down', down: 'up' };
  const seed = 4242, rnd = K.rng(seed);
  const TYPES = {
    ghoul: { hp: 28, speed: 68, dmg: 6, color: '#6a8f5a' },
    hound: { hp: 20, speed: 112, dmg: 5, color: '#8f5a3a' },
    acolyte: { hp: 38, speed: 54, dmg: 8, color: '#5a5a8f' }
  };
  const clock = K.createActionClock({ windupMs: 70, activeMs: 90, recoveryMs: 140, hitstopMs: 40 });
  let GRAPH = FALLBACK_GRAPH, S;
  const roomById = id => GRAPH.rooms.find(room => room.id === id) || FALLBACK_GRAPH.rooms.find(room => room.id === id);
  const edgeById = id => GRAPH.edges.find(edge => edge.id === id);
  const otherRoom = (edge, roomId) => edge.from === roomId ? edge.to : edge.from;
  function reset(keepRestarts = 0) {
    S = {
      scene: 'title', room: GRAPH.startRoomId || 'entrance', visited: [GRAPH.startRoomId || 'entrance'], t: 0, hint: '',
      player: { x: 120, y: H / 2, hp: 100, maxHp: 100, level: 1, xp: 0, attacks: 0, facing: 1, hurtT: 0, state: 'idle' },
      enemies: [], loot: [], combat: { attacks: 0, hits: 0, damageDealt: 0, damageTaken: 0, kills: 0, phase: 'idle' },
      lootStats: { dropped: 0, pickedUp: 0 }, inventory: { open: false, items: [], equipped: { weapon: null, armor: null } },
      keys: [], keyDrop: null, secretsOpen: false, cleared: {},
      boss: null, game: { restartCount: keepRestarts, deaths: 0, paused: false }
    };
    spawnRoom();
  }
  function spawnRoom() {
    S.enemies = []; S.loot = []; S.boss = null; S.keyDrop = null;
    const room = roomById(S.room), types = Object.keys(TYPES);
    if (room?.kind === 'boss') {
      S.boss = { id: 'warden', x: W - 200, y: H / 2, hp: 280, maxHp: 280, alive: true, present: true, phase: 1, pattern: 'slam', patternsSeen: ['slam'], t: 0, cd: 1 };
      return;
    }
    if (room?.kind === 'altar' || room?.kind === 'combat') {
      const count = room.kind === 'altar' ? 3 : 4;
      for (let i = 0; i < count; i++) {
        const type = types[i % 3];
        S.enemies.push({ id: 'e' + S.room + i, type, x: 420 + rnd() * 300, y: 80 + rnd() * (H - 160), hp: TYPES[type].hp, maxHp: TYPES[type].hp, alive: true, state: 'idle', cd: 0 });
      }
    }
    const key = (GRAPH.keys || []).find(item => item.roomId === S.room && !S.keys.includes(item.id));
    if (key) S.keyDrop = { id: key.id, label: key.label, x: W / 2, y: H / 2 + 40 };
    if (room?.kind === 'treasure' && !S.cleared.treasuryLoot) {
      S.loot.push({ id: 'treasury-mail', type: 'mail', slot: 'armor', name: 'Ember Mail', x: W / 2, y: H / 2 });
      S.lootStats.dropped++;
    }
  }
  function enterRoom(id, fromDir) {
    S.room = id;
    if (!S.visited.includes(id)) S.visited.push(id);
    const p = S.player;
    if (fromDir === 'left') { p.x = 48; p.y = H / 2; }
    else if (fromDir === 'right') { p.x = W - 48; p.y = H / 2; }
    else if (fromDir === 'up') { p.x = W / 2; p.y = 64; }
    else if (fromDir === 'down') { p.x = W / 2; p.y = H - 48; }
    spawnRoom();
    K.sfx('door');
  }
  function exitsHere() {
    return (ROOM_EXITS[S.room] || []).map(exit => {
      const edge = edgeById(exit.edge);
      if (!edge) return null;
      return { ...exit, to: otherRoom(edge, S.room), edge };
    }).filter(Boolean);
  }
  function edgeOpen(edge) {
    if (!edge) return false;
    if (edge.kind === 'secret_passage' || edge.initialState === 'closed') return S.secretsOpen;
    if (edge.kind === 'locked_gate' || edge.initialState === 'locked') return S.keys.includes(edge.requiresKey);
    return true;
  }
  function tryExit(dir) {
    const exit = exitsHere().find(item => item.dir === dir);
    if (!exit) return false;
    if (!edgeOpen(exit.edge)) {
      S.hint = exit.edge.requiresKey ? 'Porten kräver Asksigillet' : 'Den hemliga passagen är stängd';
      return false;
    }
    enterRoom(exit.to, OPPOSITE[dir]);
    S.hint = '';
    return true;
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
    if (e.code === 'KeyE' && S.scene === 'playing') interact();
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
    if (clock.phase !== 'idle') return;
    clock.start(); S.player.attacks++; S.combat.attacks++; K.sfx('swing');
  }
  function interact() {
    const p = S.player;
    if (S.keyDrop && Math.hypot(S.keyDrop.x - p.x, S.keyDrop.y - p.y) < 48) { takeKey(S.keyDrop); return; }
    if (S.room === 'chapel' && S.keys.includes('ash_seal')) tryExit('right');
  }
  function takeKey(drop) {
    if (!drop || S.keys.includes(drop.id)) return;
    S.keys.push(drop.id);
    S.inventory.items.push({ id: drop.id, type: 'key', slot: 'key', name: drop.label, equipped: false });
    S.keyDrop = null; S.hint = drop.label + ' upplåser gravporten'; K.sfx('pickup');
  }
  function roomCleared() {
    return S.enemies.length > 0 && S.enemies.every(enemy => !enemy.alive);
  }
  function resolveHits() {
    if (!clock.canHit) return;
    const p = S.player, reach = 72, dmg = 12 + (S.inventory.equipped.weapon ? 8 : 0);
    const targets = [...S.enemies.filter(e => e.alive), ...(S.boss && S.boss.alive ? [S.boss] : [])];
    for (const e of targets) {
      if (e.struck) continue;
      if (Math.hypot(e.x - p.x, e.y - p.y) > reach + (e === S.boss ? 40 : 0)) continue;
      e.struck = true; e.hp -= dmg; S.combat.hits++; S.combat.damageDealt += dmg; clock.hit();
      K.juice.number(e.x, e.y - 60, dmg); K.particles.emit(e.x, e.y - 30, { count: 14, color: '#ff7a3a', speed: 160 }); K.juice.shake(4); K.sfx('hit'); e.hitT = 0.15;
      if (e.hp <= 0) {
        e.alive = false; e.hp = 0; S.combat.kills++; p.xp += 25; K.sfx('kill');
        if (p.xp >= p.level * 50) { p.level++; p.xp = 0; p.maxHp += 10; p.hp = p.maxHp; K.sfx('levelup'); }
        if (e !== S.boss) {
          const kinds = [['sword', 'weapon', 'Ashblade'], ['mail', 'armor', 'Ember Mail'], ['ring', 'armor', 'Cinder Ring']];
          const k = kinds[S.combat.kills % 3];
          S.loot.push({ id: k[0] + S.combat.kills, type: k[0], slot: k[1], name: k[2], x: e.x, y: e.y });
          S.lootStats.dropped++;
        } else S.scene = 'won';
      }
    }
  }
  function update(dt) {
    if (S.scene !== 'playing') return;
    const p = S.player; S.t += dt;
    const phase = clock.step(dt * 1000); S.combat.phase = phase;
    if (phase === 'idle') for (const e of [...S.enemies, S.boss].filter(Boolean)) e.struck = false;
    resolveHits();
    if (roomCleared()) {
      S.cleared[S.room] = true;
      if (S.room === 'ossuary') S.secretsOpen = true;
    }
    let dx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    let dy = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    p.state = phase !== 'idle' ? 'attack' : p.hurtT > 0 ? 'hit' : dx || dy ? 'walk' : 'idle';
    if (dx) p.facing = dx;
    const pace = clock.frozen ? 0 : 200;
    p.x = Math.max(20, Math.min(W - 10, p.x + dx * pace * dt)); p.y = Math.max(40, Math.min(H - 20, p.y + dy * pace * dt));
    p.hurtT = Math.max(0, p.hurtT - dt);
    if (p.x >= W - 12) tryExit('right');
    else if (p.x <= 24) tryExit('left');
    else if (p.y <= 44) tryExit('up');
    else if (p.y >= H - 24) tryExit('down');
    for (const e of S.enemies) {
      if (!e.alive) continue; const d = Math.hypot(p.x - e.x, p.y - e.y); const T = TYPES[e.type];
      e.state = d < 260 ? (d < 40 ? 'attack' : 'chase') : 'idle'; e.hitT = Math.max(0, (e.hitT || 0) - dt);
      if (e.state === 'chase') { e.x += (p.x - e.x) / d * T.speed * dt; e.y += (p.y - e.y) / d * T.speed * dt; }
      e.cd -= dt; if (e.state === 'attack' && e.cd <= 0) { e.cd = 0.8; hurt(T.dmg); }
    }
    const b = S.boss;
    if (b && b.alive) {
      b.t += dt; b.cd -= dt;
      if (b.t > 2) { b.t = 0; b.pattern = b.pattern === 'slam' ? 'fire_ring' : 'slam'; if (!b.patternsSeen.includes(b.pattern)) b.patternsSeen.push(b.pattern); }
      if (b.cd <= 0) { b.cd = 1.2; if (Math.hypot(p.x - b.x, p.y - b.y) < (b.pattern === 'slam' ? 120 : 220)) hurt(10); K.particles.emit(b.x, b.y, { count: 30, color: b.pattern === 'slam' ? '#ffcc66' : '#ff4422', speed: 220 }); }
    }
    if (S.keyDrop && Math.hypot(S.keyDrop.x - p.x, S.keyDrop.y - p.y) < 40) takeKey(S.keyDrop);
    for (let i = S.loot.length - 1; i >= 0; i--) {
      const l = S.loot[i];
      if (Math.hypot(l.x - p.x, l.y - p.y) < 40) {
        S.inventory.items.push({ id: l.id, type: l.type, slot: l.slot, name: l.name, equipped: false });
        if (S.room === 'treasury') S.cleared.treasuryLoot = true;
        S.loot.splice(i, 1); S.lootStats.pickedUp++; K.sfx('pickup');
      }
    }
    K.particles.update(dt); K.juice.update(dt);
  }
  function hurt(n) {
    const p = S.player; p.hp = Math.max(0, p.hp - n); p.hurtT = 0.2; S.combat.damageTaken += n; K.sfx('hurt');
    if (p.hp <= 0) { S.scene = 'dead'; S.game.deaths++; K.sfx('death'); document.getElementById('restart').hidden = false; }
  }
  function iso(x, y) { return { x: (x - y) * 0.55 + W / 2, y: (x + y) * 0.28 + 70 }; }
  function render() {
    const room = roomById(S.room) || { label: S.room };
    ctx.save(); K.juice.applyShake(ctx, 1 / 60);
    ctx.fillStyle = ROOM_TINT[S.room] || '#241c18'; ctx.fillRect(0, 0, W, H);
    for (let gy = 0; gy < 9; gy++) for (let gx = 0; gx < 12; gx++) {
      const p = iso(gx * 70, gy * 70);
      ctx.fillStyle = (gx + gy) % 2 ? '#3a3028' : '#2c241e';
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 38, p.y + 20); ctx.lineTo(p.x, p.y + 40); ctx.lineTo(p.x - 38, p.y + 20); ctx.closePath(); ctx.fill();
    }
    for (const exit of exitsHere()) {
      const open = edgeOpen(exit.edge);
      ctx.fillStyle = open ? '#c9b48a' : '#7a3030';
      const mark = exit.dir === 'right' ? [W - 28, H / 2] : exit.dir === 'left' ? [28, H / 2] : exit.dir === 'up' ? [W / 2, 36] : [W / 2, H - 28];
      ctx.fillRect(mark[0] - 10, mark[1] - 18, 20, 36);
    }
    if (S.keyDrop) K.draw(ctx, 'key', S.keyDrop.x, S.keyDrop.y, { type: 'key', scale: 0.55 });
    for (const l of S.loot) K.draw(ctx, 'loot', l.x, l.y, { type: 'loot:' + l.type, scale: 0.5 });
    const ents = [...S.enemies.filter(e => e.alive).map(e => ({ e, id: 'enemy-' + e.type, type: 'enemy:' + e.type })), ...(S.boss && S.boss.alive ? [{ e: S.boss, id: 'boss', type: 'boss' }] : []), { e: S.player, id: 'hero', type: 'player' }];
    ents.sort((u, v) => u.e.y - v.e.y);
    for (const { e, id, type } of ents) K.draw(ctx, id, e.x, e.y, { type, state: e === S.player ? S.player.state : e.hitT > 0 ? 'hit' : e.state === 'chase' ? 'walk' : e.state === 'attack' ? 'attack' : 'idle', flip: e === S.player ? S.player.facing < 0 : false, scale: e === S.boss ? 1.6 : 1, flash: e.hitT > 0 ? 0.7 : 0 });
    K.particles.draw(ctx); K.juice.draw(ctx);
    K.lighting(ctx, W, H, [{ x: S.player.x, y: S.player.y - 30, radius: 230, color: 'rgba(255,170,90,0.55)', flicker: true }], { ambient: 'rgba(6,4,10,0.58)' });
    K.fog(ctx, W, H);
    ctx.restore();
    const p = S.player;
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(12, 12, 280, 46);
    ctx.fillStyle = '#5a1010'; ctx.fillRect(20, 20, 200, 12); ctx.fillStyle = '#d23a3a'; ctx.fillRect(20, 20, 200 * p.hp / p.maxHp, 12);
    ctx.fillStyle = '#20304a'; ctx.fillRect(20, 38, 200, 8); ctx.fillStyle = '#5fa8ff'; ctx.fillRect(20, 38, 200 * p.xp / (p.level * 50), 8);
    ctx.fillStyle = '#eee'; ctx.font = '12px system-ui'; ctx.fillText('Nivå ' + p.level + ' · ' + room.label, 300, 30);
    ctx.fillText(S.keys.includes('ash_seal') ? 'Asksigillet' : 'Ingen nyckel', 300, 48);
    if (S.hint) { ctx.fillStyle = '#e8d7b0'; ctx.fillText(S.hint, 20, H - 16); }
    if (S.inventory.open) { ctx.fillStyle = 'rgba(10,8,14,0.9)'; ctx.fillRect(W - 260, 60, 240, 200); ctx.fillStyle = '#ddd'; ctx.fillText('Inventarie', W - 245, 82); S.inventory.items.slice(0, 8).forEach((it, i) => ctx.fillText((i + 1) + '. ' + it.name + (it.equipped ? ' (på)' : ''), W - 245, 104 + i * 18)); }
    if (S.scene === 'title') { ctx.fillStyle = 'rgba(0,0,0,0.72)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#e8d7b0'; ctx.font = '28px serif'; ctx.fillText('Ashen Crypt — tryck Enter', W / 2 - 180, H / 2); }
    if (S.scene === 'paused') { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#fff'; ctx.font = '24px serif'; ctx.fillText('Paus', W / 2 - 30, H / 2); }
    if (S.scene === 'dead') { ctx.fillStyle = 'rgba(60,0,0,0.6)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#fff'; ctx.font = '24px serif'; ctx.fillText('Du dog', W / 2 - 40, H / 2); }
  }
  let lastT = performance.now();
  function frame(t) { const dt = Math.min(0.05, (t - lastT) / 1000); lastT = t; update(dt); render(); requestAnimationFrame(frame); }
  function bindContract() {
    K.contract({
      seed, canvas, worldToCanvas: (x, y) => ({ x, y }),
      controls: { attack: 'mouse', inventory: 'KeyI', pause: 'Escape', restart: 'KeyR', interact: 'KeyE' },
      snapshot: () => ({
        scene: S.scene,
        player: { x: S.player.x, y: S.player.y, hp: S.player.hp, maxHp: S.player.maxHp, level: S.player.level, xp: S.player.xp + (S.player.level - 1) * 1000, state: S.player.state },
        enemies: S.enemies.map(e => ({ id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, maxHp: e.maxHp, alive: e.alive, state: e.state })),
        combat: { ...S.combat },
        loot: { dropped: S.lootStats.dropped, pickedUp: S.lootStats.pickedUp, onGround: S.loot.map(l => ({ id: l.id, type: l.type, x: l.x, y: l.y })) },
        inventory: { open: S.inventory.open, items: S.inventory.items.map(i => ({ id: i.id, type: i.type, equipped: i.equipped })), equipped: { ...S.inventory.equipped } },
        area: { id: S.room, index: Math.max(0, GRAPH.rooms.findIndex(room => room.id === S.room)), count: GRAPH.rooms.length, visited: S.visited.slice() },
        keys: { held: S.keys.slice(), onGround: S.keyDrop ? { id: S.keyDrop.id, x: S.keyDrop.x, y: S.keyDrop.y } : null },
        gate: { id: 'chapel-boss', locked: !S.keys.includes('ash_seal'), requiresKey: 'ash_seal' },
        boss: S.boss ? { present: true, alive: S.boss.alive, hp: S.boss.hp, maxHp: S.boss.maxHp, x: S.boss.x, y: S.boss.y, pattern: S.boss.pattern, patternsSeen: S.boss.patternsSeen.slice() } : { present: false },
        game: { ...S.game }
      }),
      arrange: name => {
        const p = S.player; if (S.scene === 'title') S.scene = 'playing';
        const alive = S.enemies.filter(e => e.alive);
        if (name === 'near_enemy' || name === 'enemy_in_sight') {
          if (!alive.length) { S.room = 'chapel'; if (!S.visited.includes('chapel')) S.visited.push('chapel'); spawnRoom(); }
          const e = S.enemies.find(x => x.alive); if (!e) return false;
          p.x = e.x - (name === 'near_enemy' ? 45 : 200); p.y = e.y; return true;
        }
        if (name === 'loot_nearby') { S.loot.push({ id: 'ring-test', type: 'ring', slot: 'armor', name: 'Cinder Ring', x: p.x + 60, y: p.y }); S.lootStats.dropped++; return true; }
        if (name === 'give_item') { S.inventory.items.unshift({ id: 'sword-test', type: 'sword', slot: 'weapon', name: 'Ashblade', equipped: false }); S.inventory.open = true; return true; }
        if (name === 'near_exit') { S.room = 'entrance'; if (!S.visited.includes('entrance')) S.visited.push('entrance'); spawnRoom(); p.x = W - 60; p.y = H / 2; return true; }
        if (name === 'boss_arena') { S.room = 'boss'; if (!S.visited.includes('boss')) S.visited.push('boss'); spawnRoom(); p.x = S.boss.x - 100; p.y = S.boss.y; return true; }
        if (name === 'low_hp') { p.hp = 1; return true; }
        return false;
      }
    });
  }
  reset();
  Promise.all([
    fetch('dungeon-graph.json').then(response => response.ok ? response.json() : null).catch(() => null),
    K.loadAnimation('hero', {
      idle: heroPose(0, 0.4),
      walk: [heroPose(6, 0.65), heroPose(0, 0.4), heroPose(-6, 0.15), heroPose(0, 0.4)],
      attack: { loop: false, fps: 12, frames: [-0.4, 0.65, 1.55, 2.2].map(angle => ({ src: heroPose(4, angle) })) }
    }, { height: 96, fps: 10 }),
    K.loadSprite('boss', paint(figure('#bd492c', '#ffc566'), 140, 170), { height: 128 }),
    ...Object.entries(TYPES).map(([type, T]) => K.loadSprite('enemy-' + type, paint(figure(T.color, '#222')), { height: 88 })),
    K.loadSprite('loot', paint(g => { g.fillStyle = '#e0b040'; g.beginPath(); g.arc(48, 70, 22, 0, Math.PI * 2); g.fill(); }), { height: 44 }),
    K.loadSprite('key', paint(g => { g.fillStyle = '#f0d27a'; g.beginPath(); g.moveTo(48, 28); g.lineTo(70, 58); g.lineTo(48, 92); g.lineTo(26, 58); g.closePath(); g.fill(); g.fillStyle = '#7a4a12'; g.fillRect(44, 54, 8, 28); }), { height: 42 })
  ]).then(([graph]) => {
    if (graph && graph.schema === 'nyaninja/game-dungeon-graph/v1' && Array.isArray(graph.rooms) && Array.isArray(graph.edges)) GRAPH = graph;
    reset();
    bindContract();
    requestAnimationFrame(frame);
  });
})();
