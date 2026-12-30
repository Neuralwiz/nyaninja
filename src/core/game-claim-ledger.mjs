import { momentFindings } from './game-moments.mjs';
import { replaySlotRounds } from './game-slot-math.mjs';
/**
 * Proof-carrying games: the feature-claim ledger.
 *
 * Claims are derived server-side from the owner's own words (never chosen by
 * the model), each claim has a fixed playtest scenario that drives the exact
 * signed build artifact with real keyboard/mouse input, and each claim ends as
 * proven / failed / not_implemented / not_run with the state evidence that
 * decided it. The final answer, the project outcome and the studio checklist
 * may only call a feature working when its ledger row is proven.
 */
const fail = code => { throw new Error(code); };
const at = (value, path) => path.split('.').reduce((node, key) => node && typeof node === 'object' ? node[key] : undefined, value);
const num = (value, path) => { const v = at(value, path); return Number.isFinite(v) ? v : undefined; };
const first = (value, paths) => { for (const p of paths) { const v = num(value, p); if (v !== undefined) return { path: p, value: v }; } return null; };
const COUNT_WORDS = { en: 1, ett: 1, one: 1, två: 2, two: 2, tre: 3, three: 3, fyra: 4, four: 4, fem: 5, five: 5, sex: 6, six: 6 };
const countNear = (text, noun) => {
  const re = new RegExp('(?:minst|at least|)\\s*(\\d+|en|ett|one|två|two|tre|three|fyra|four|fem|five|sex|six)\\s+(?:olika\\s+|different\\s+|sammanhängande\\s+|connected\\s+|distinct\\s+|unika\\s+)?' + noun, 'i');
  const m = re.exec(text);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : COUNT_WORDS[m[1].toLowerCase()];
  return Number.isSafeInteger(n) && n > 0 && n < 20 ? n : null;
};

/** Claim catalogue: Swedish label, how the owner says it, and which scenario proves it. */
export const CLAIM_CATALOGUE = Object.freeze([
  { id: 'game_starts', label: 'Spelet startar och går att spela', match: null, always: true, scenario: 'boot' },
  { id: 'movement', label: 'Spelaren rör sig med tangentbordet', match: /\b(wasd|piltangent\w*|arrow keys?|rör(?:a|else|er)\b|röra sig|move|movement|styr\w*|rpg|rollspel|platform\w*|plattform\w*|snake|arcade|action|shooter|roguelike|äventyr\w*|adventure)/i, scenario: 'move' },
  { id: 'melee_attack', label: 'Attack träffar och skadar en fiende', match: /\b(attack\w*|närstrid\w*|melee|svärd|sword|hugg\w*|slå|strid\w*|combat|fight\w*|skjut\w*|shoot\w*)/i, scenario: 'attack' },
  { id: 'enemy_kill', label: 'Fiender kan besegras', match: /\b(fiend\w*|enem\w*|monster\w*|döda|kill\w*|besegra\w*)/i, scenario: 'kill' },
  { id: 'enemy_ai', label: 'Fiender upptäcker och jagar spelaren', match: /\b(upptäck\w*|jaga\w*|förfölj\w*|chase\w*|detect\w*|hunt\w*|fiende-?ai|enemy ai)/i, scenario: 'chase' },
  { id: 'enemy_variety', label: 'Flera fiendetyper', match: /\b(fiendetyp\w*|enemy types?|types? of enem\w*|olika fiender)/i, count: t => countNear(t, '(?:olika\\s+)?(?:fiendetyper|fiendetyp|enemy types|types of enemies|fiender)'), scenario: 'global' },
  { id: 'player_damage', label: 'Spelaren tar skada och har hälsa', match: /\b(hälsa|health|hp|skada|damage|liv\b|lives)/i, scenario: 'death' },
  { id: 'xp_progression', label: 'Erfarenhet och nivåer ökar', match: /\b(erfarenhet|experience|xp|level\w*|nivå\w*|progression)/i, scenario: 'kill' },
  { id: 'loot_drop', label: 'Fiender släpper loot', match: /\b(loot|släpp\w*|drops?|byte\b)/i, scenario: 'kill' },
  { id: 'loot_pickup', label: 'Loot går att plocka upp', match: /\b(loot|plocka|pick ?up|samla|collect)/i, scenario: 'pickup' },
  { id: 'inventory', label: 'Inventariet går att öppna', match: /\b(inventari\w*|inventory|ryggsäck|väska|bag)/i, scenario: 'inventory' },
  { id: 'equipment', label: 'Utrustning går att ta på', match: /\b(utrustning\w*|equip\w*|vapen|weapon|rustning|armor|armour)/i, count: t => countNear(t, '(?:olika\\s+)?(?:utrustningsföremål|föremål|items|equipment)'), scenario: 'equip' },
  { id: 'areas', label: 'Flera sammanhängande områden', match: /\b(områden|område|areas?|zones?|levels|banor|rum\b|rooms?|världar)/i, count: t => countNear(t, '(?:områden|areas|zones|levels|banor|rooms|rum)'), scenario: 'area' },
  { id: 'boss', label: 'Bossen finns och går att skada', match: /\b(boss\w*|slutboss)/i, scenario: 'boss' },
  { id: 'boss_patterns', label: 'Bossen har flera attackmönster', match: /\b(attackmönster|attack patterns?|faser|phases|mönster)/i, count: t => countNear(t, '(?:attackmönster|attack patterns|mönster|faser|phases)') || 2, requires: 'boss', scenario: 'boss' },
  { id: 'pause_menu', label: 'Pausmeny', match: /\b(paus\w*|pause\w*|meny|menu)/i, scenario: 'pause' },
  { id: 'death', label: 'Spelaren kan dö', match: /(?:^|[^\p{L}])(?:dö|dör|death|die|dies|game over|förlora\w*)(?![\p{L}])/iu, scenario: 'death' },
  { id: 'restart', label: 'Omstart efter död', match: /\b(starta om|omstart|börja om|restart|play again|spela igen)/i, scenario: 'restart' },
  { id: 'score', label: 'Poäng räknas', match: /\b(poäng|score|points)/i, scenario: 'global' },
  { id: 'audio', label: 'Ljudeffekter spelas', match: /\b(ljud\w*|sound\w*|audio|sfx|musik|music)/i, scenario: 'global' },
  { id: 'raster_visuals', label: 'Riktiga sprites, inga platshållarformer', match: /\b(assets?|grafik|sprites?|riktiga|placeholder|platshållar\w*|detaljerad|snygg\w*|graphics)/i, scenario: 'global' },
  { id: 'sprite_alpha', label: 'Sprites har genomskinlig bakgrund', match: /\b(assets?|sprites?|grafik|riktiga spelassets)/i, scenario: 'global' },
  { id: 'animation', label: 'Animationer syns (gång, attack)', match: /\b(animation\w*|animera\w*|animated)/i, scenario: 'global' },
  { id: 'asset_readability', label: 'Grafiken syns tydligt i spelet, även på mobil', match: /\b(assets?|grafik|sprites?|riktiga|detaljerad|snygg\w*|graphics|mobil\w*|telefon|phone|mobile|läsbar\w*|tydlig\w*)/i, scenario: 'readability' },
  { id: 'slot_rounds', label: 'Varje runda i spelet är exakt motorns resultat (vinst, visning, saldo)', match: /\b(slot\w*|casino\w*|kasino\w*|rtp|enarmad\w*|spelautomat\w*)\b/i, scenario: 'slotplay' },
  { id: 'big_moments', label: 'De stora stunderna (stor vinst, bonus) håller studionivå', match: /\b(slot\w*|casino|kasino|big ?win\w*|stor\w* vinst\w*|storvinst\w*|free ?spins?|frispel\w*|bonus\w*|jackpot\w*|pragmatic|studionivå|wow)/i, scenario: 'moments' }
]);

const GAME_WORDS = /\b(game|gameplay|spel(?:et|en|ar|a)?|rpg|rollspel|platformer|plattformsspel|roguelike|snake|arcade|shooter|slot\w*|slotspel\w*|casinospel\w*)\b/i;

/**
 * Derive the claims the owner asked for, plus the ones the project itself implies.
 * Deterministic from the owner's words and objective project facts; the model cannot add or drop rows.
 * facts.hasGeneratedArt: the project holds generated or uploaded game images (or a locked art bible),
 * so the owner never has to say "graphics" for them to be shown as sprites, cut out and readable on a phone.
 * facts.usesMoments: the project loads NyaMoments, so its big moments are held to MOMENT_RULES.
 * facts.usesNyaSlot: the project has slot-math.json, so every played round is replayed against it.
 */
const ART_CLAIMS = Object.freeze(['raster_visuals', 'sprite_alpha', 'asset_readability']);
const SLOT_WORDS = /\b(slot\w*|casino\w*|kasino\w*|spelautomat\w*|enarmad\w*|free ?spins?|frispel\w*|jackpot\w*|rtp)\b/i;
// Genres whose big moments are not slot moments (stor vinst, bonus). Arcade-like genres such as platformers can
// load NyaMoments on purpose, so they stay held to it.
const OTHER_GENRE = /\b(a?rpg|action-?rpg|diablo\w*|rollspel\w*|dungeon\w*|crawler|roguelike|roguelite|shooter|fps|strategi\w*|strategy|tower ?defen[cs]e|racing|pussel\w*|puzzle|äventyrsspel\w*|adventure)\b/i;
export function extractGameClaims(goal = '', facts = {}) {
  const text = String(goal ?? '').slice(0, 12000);
  if (!GAME_WORDS.test(text)) return [];
  const rows = [];
  const has = id => rows.some(row => row.id === id);
  for (const entry of CLAIM_CATALOGUE) {
    if (entry.requires && !(has(entry.requires))) continue;
    const matched = entry.always || (entry.match && entry.match.test(text));
    if (!matched) continue;
    const min = typeof entry.count === 'function' ? entry.count(text) : null;
    rows.push({ id: entry.id, label: min && min > 1 ? entry.label + ' (minst ' + min + ')' : entry.label, scenario: entry.scenario, ...(min ? { min } : {}) });
  }
  // Fighting implies the enemy can actually be defeated; a kill implies a target to hit.
  if (has('melee_attack') && !has('enemy_kill') && /\b(fiend\w*|enem\w*|monster\w*|boss)/i.test(text)) rows.push({ id: 'enemy_kill', label: 'Fiender kan besegras', scenario: 'kill' });
  // A game with real art is held to the art standard whether or not the owner mentioned it.
  if (facts?.hasGeneratedArt === true) {
    for (const id of ART_CLAIMS) {
      if (has(id)) continue;
      const entry = CLAIM_CATALOGUE.find(item => item.id === id);
      rows.push({ id, label: entry.label, scenario: entry.scenario, source: 'project' });
    }
  }
  // Project facts outlive the game that created them: slot-math.json or NyaMoments left behind by an earlier
  // slot game in the same project do not hold a new action-RPG (or another non-slot genre) to slot moments.
  const slotRequest = SLOT_WORDS.test(text) || !OTHER_GENRE.test(text);
  if (facts?.usesNyaSlot === true && slotRequest && !has('slot_rounds')) {
    const entry = CLAIM_CATALOGUE.find(item => item.id === 'slot_rounds');
    rows.push({ id: entry.id, label: entry.label, scenario: entry.scenario, source: 'project' });
  }
  if (facts?.usesMoments === true && slotRequest && !has('big_moments')) {
    const entry = CLAIM_CATALOGUE.find(item => item.id === 'big_moments');
    rows.push({ id: entry.id, label: entry.label, scenario: entry.scenario, source: 'project' });
  }
  return rows.slice(0, 24);
}

/**
 * Fixed playtest programs. Ops are interpreted by the Browser Run adapter:
 *  key {key, ms}         press/hold an allowlisted key
 *  control {name, ms}    press the game's declared control (attack/interact/inventory/pause/restart), else default
 *  mouse {target}        move + left click at target: enemy | boss | loot | center | restart | item
 *  arrange {name}        call __NYANINJA_GAMEPLAY__.arrange(name) (test set-up only; the claimed action is still real input)
 *  wait {ms}             let the simulation run
 *  snap {label}          capture a state snapshot
 *  shot {label}          capture a screenshot frame (thumbnail / filmstrip)
 *  repeat {times, until, body}   repeat body until a numeric path increases
 *  waitUntil {path, equals|increase, ms}
 */
export const PLAYTEST_SCENARIOS = Object.freeze({
  boot: [{ op: 'snap', label: 'loaded' }, { op: 'shot', label: 'start' }, { op: 'start' }, { op: 'wait', ms: 500 }, { op: 'snap', label: 'started' }],
  // Idle lasts as long as the five movement holds plus the 60 ms release gap after each key.
  // A shorter idle window lets ambient motion outrun the control and look like input.
  move: [{ op: 'snap', label: 'before' }, { op: 'wait', ms: 2150 }, { op: 'snap', label: 'idle' }, { op: 'key', key: 'KeyD', ms: 450 }, { op: 'snap', label: 'right' }, { op: 'key', key: 'KeyS', ms: 350 },
    { op: 'key', key: 'KeyA', ms: 350 }, { op: 'key', key: 'KeyW', ms: 350 }, { op: 'snap', label: 'wasd' }, { op: 'key', key: 'ArrowRight', ms: 350 }, { op: 'snap', label: 'after' }, { op: 'shot', label: 'move' }],
  chase: [{ op: 'arrange', name: 'enemy_in_sight' }, { op: 'snap', label: 'before' }, { op: 'wait', ms: 700 }, { op: 'snap', label: 'mid' }, { op: 'wait', ms: 900 }, { op: 'snap', label: 'after' }],
  attack: [{ op: 'arrange', name: 'near_enemy' }, { op: 'snap', label: 'before' },
    { op: 'mouse', target: 'enemy' }, { op: 'control', name: 'attack', ms: 90 }, { op: 'wait', ms: 120 }, { op: 'shot', label: 'attack-1' },
    { op: 'mouse', target: 'enemy' }, { op: 'control', name: 'attack', ms: 90 }, { op: 'wait', ms: 120 }, { op: 'shot', label: 'attack-2' },
    { op: 'mouse', target: 'enemy' }, { op: 'control', name: 'attack', ms: 90 }, { op: 'wait', ms: 200 }, { op: 'shot', label: 'attack-3' }, { op: 'snap', label: 'after' }],
  kill: [{ op: 'arrange', name: 'near_enemy' }, { op: 'snap', label: 'before' },
    { op: 'repeat', times: 14, until: ['combat.kills', 'stats.kills', 'kills'], body: [{ op: 'arrange', name: 'near_enemy' }, { op: 'mouse', target: 'enemy' }, { op: 'control', name: 'attack', ms: 80 }, { op: 'wait', ms: 260 }] },
    { op: 'wait', ms: 400 }, { op: 'snap', label: 'after' }, { op: 'shot', label: 'kill' }],
  pickup: [{ op: 'arrange', name: 'loot_nearby' }, { op: 'snap', label: 'before' }, { op: 'mouse', target: 'loot' }, { op: 'control', name: 'interact', ms: 120 },
    { op: 'key', key: 'KeyD', ms: 220 }, { op: 'key', key: 'KeyA', ms: 220 }, { op: 'control', name: 'interact', ms: 120 }, { op: 'wait', ms: 250 }, { op: 'snap', label: 'after' }],
  inventory: [{ op: 'snap', label: 'before' }, { op: 'control', name: 'inventory', ms: 90 }, { op: 'wait', ms: 350 }, { op: 'snap', label: 'open' }, { op: 'shot', label: 'inventory' }],
  equip: [{ op: 'arrange', name: 'give_item' }, { op: 'snap', label: 'before' }, { op: 'mouse', target: 'item' }, { op: 'key', key: 'Digit1', ms: 90 }, { op: 'wait', ms: 300 }, { op: 'snap', label: 'after' },
    { op: 'control', name: 'inventory', ms: 90 }, { op: 'wait', ms: 250 }, { op: 'snap', label: 'closed' }],
  area: [{ op: 'arrange', name: 'near_exit' }, { op: 'snap', label: 'before' }, { op: 'key', key: 'KeyD', ms: 900 }, { op: 'control', name: 'interact', ms: 100 }, { op: 'wait', ms: 500 }, { op: 'snap', label: 'after' }, { op: 'shot', label: 'area' }],
  boss: [{ op: 'arrange', name: 'boss_arena' }, { op: 'snap', label: 'before' }, { op: 'wait', ms: 1300 }, { op: 'snap', label: 'pattern-1' }, { op: 'wait', ms: 1300 }, { op: 'snap', label: 'pattern-2' }, { op: 'shot', label: 'boss' },
    { op: 'repeat', times: 6, until: null, body: [{ op: 'mouse', target: 'boss' }, { op: 'control', name: 'attack', ms: 80 }, { op: 'wait', ms: 220 }] }, { op: 'wait', ms: 900 }, { op: 'snap', label: 'after' }],
  // Measured in the running game: desktop first, then the same build at phone size (390 × 844).
  readability: [{ op: 'measure', on: true }, { op: 'wait', ms: 1500 }, { op: 'snap', label: 'desktop' }, { op: 'shot', label: 'readability-desktop' },
    { op: 'viewport', width: 390, height: 844, mobile: true }, { op: 'wait', ms: 1800 }, { op: 'snap', label: 'phone' }, { op: 'shot', label: 'phone' },
    { op: 'viewport', reset: true }, { op: 'wait', ms: 500 }, { op: 'measure', on: false }],
  // Real clicks on the game's own spin button (bound with __NYANINJA_SLOT__.bind) at desktop and phone size;
  // every round the player saw is then replayed in the Worker against slot-math.json.
  slotplay: [{ op: 'slotSpins', label: 'desktop', count: 6 },
    { op: 'viewport', width: 390, height: 844, mobile: true }, { op: 'wait', ms: 600 },
    { op: 'slotSpins', label: 'phone', count: 3 },
    { op: 'viewport', reset: true }, { op: 'wait', ms: 300 }],
  // The game's own NyaMoments, rehearsed through the same code paths at desktop and phone size:
  // full sequences for pacing and frame times, one tapped big win for skip latency.
  moments: [{ op: 'rehearse', label: 'desktop', names: ['bigWin', 'bonusIntro', 'multiplier', 'clusterBurst'], shotAtMs: 2600, shot: 'moment-desktop' },
    { op: 'rehearse', label: 'skip', names: ['bigWin'], tapAfterMs: 1400 },
    { op: 'viewport', width: 390, height: 844, mobile: true }, { op: 'wait', ms: 700 },
    { op: 'rehearse', label: 'phone', names: ['bigWin', 'bonusIntro'], shotAtMs: 2600, shot: 'moment-phone' },
    { op: 'viewport', reset: true }, { op: 'wait', ms: 300 }, { op: 'snap', label: 'after' }],
  pause: [{ op: 'snap', label: 'before' }, { op: 'control', name: 'pause', ms: 80 }, { op: 'wait', ms: 300 }, { op: 'snap', label: 'paused' }, { op: 'shot', label: 'pause' }, { op: 'control', name: 'pause', ms: 80 }, { op: 'wait', ms: 300 }, { op: 'snap', label: 'resumed' }],
  death: [{ op: 'arrange', name: 'low_hp' }, { op: 'arrange', name: 'near_enemy' }, { op: 'snap', label: 'before' }, { op: 'waitUntil', paths: ['scene', 'game.state'], equals: ['dead', 'gameover', 'game_over', 'död'], ms: 6000 }, { op: 'snap', label: 'after' }, { op: 'shot', label: 'death' }],
  restart: [{ op: 'snap', label: 'before' }, { op: 'mouse', target: 'restart' }, { op: 'wait', ms: 300 }, { op: 'control', name: 'restart', ms: 90 }, { op: 'wait', ms: 700 }, { op: 'snap', label: 'after' }, { op: 'shot', label: 'restart' }]
});
/** Fixed scenario order: destructive scenarios (death, restart) run last. */
export const SCENARIO_ORDER = Object.freeze(['boot', 'slotplay', 'move', 'chase', 'attack', 'kill', 'pickup', 'inventory', 'equip', 'area', 'boss', 'readability', 'moments', 'pause', 'death', 'restart']);

/**
 * When is a figure readable in a real game? Heuristics, stated openly: the player must be at least
 * 28 CSS px tall on a phone (32 on desktop), other figures 16 (18); an ordinary figure may fill at most 42 %
 * of the screen height and a boss 58 %; and a figure must differ from what is behind it either in brightness
 * (contrast ratio of average colours ≥ 1.5) or in colour (distance ≥ 0.18 of the RGB range).
 */
export const READABILITY_RULES = Object.freeze({
  phone: { hero: 28, other: 16 }, desktop: { hero: 32, other: 18 }, maxShare: 0.42, bossMaxShare: 0.58, minContrast: 1.5, minColorDistance: 0.18
});
const HERO_TYPE = /^(player|hero|spelare|hjälte)/i;
const BOSS_TYPE = /^(boss|slutboss)/i;
export function readabilityFindings(views = {}) {
  const issues = [], fixes = [], summary = {}, measuredViews = [];
  for (const name of ['desktop', 'phone']) {
    const entities = views[name]?.entities;
    if (!entities || typeof entities !== 'object' || !Object.keys(entities).length) continue;
    measuredViews.push(name);
    const rules = READABILITY_RULES[name];
    for (const [type, row] of Object.entries(entities).slice(0, 12)) {
      if (!row || typeof row !== 'object') continue;
      const min = HERO_TYPE.test(type) ? rules.hero : rules.other;
      const where = name === 'phone' ? 'on a 390 px wide phone' : 'on desktop';
      if (Number.isFinite(row.cssHeight) && row.cssHeight < min) {
        issues.push(name + ':' + type + ':TOO_SMALL:' + Math.round(row.cssHeight) + 'px<' + min + 'px');
        const factor = Math.ceil((min / Math.max(1, row.cssHeight)) * 100) / 100;
        fixes.push('Make ' + type + ' at least ×' + factor + ' larger ' + where + ' (' + Math.round(row.cssHeight) + ' → ' + min + ' px): raise its NyaKit.loadSprite height or the camera zoom on small screens, and make sure the page has a width=device-width viewport tag and a window-sized canvas.');
      }
      const maxShare = BOSS_TYPE.test(type) ? READABILITY_RULES.bossMaxShare : READABILITY_RULES.maxShare;
      if (Number.isFinite(row.viewportShare) && row.viewportShare > maxShare) {
        issues.push(name + ':' + type + ':TOO_LARGE:' + Math.round(row.viewportShare * 100) + '%');
        fixes.push('Shrink ' + type + ' ' + where + ' to under ' + Math.round(maxShare * 100) + ' % of the screen height.');
      }
      if (Number.isFinite(row.contrast) && Number.isFinite(row.colorDistance) &&
          row.contrast < READABILITY_RULES.minContrast && row.colorDistance < READABILITY_RULES.minColorDistance) {
        issues.push(name + ':' + type + ':LOW_CONTRAST:' + row.contrast);
        fixes.push('Separate ' + type + ' from what is behind it (contrast ' + row.contrast + '): a light outline or rim light, a brighter sprite, or a darker or differently coloured floor under it.');
      }
    }
    const hero = Object.entries(entities).find(([type]) => HERO_TYPE.test(type));
    summary[name] = hero ? hero[0] + ' ' + Math.round(hero[1].cssHeight) + ' px' + (Number.isFinite(hero[1].contrast) ? ', kontrast ' + hero[1].contrast : '')
      : Object.keys(entities).length + ' figurtyper';
  }
  return { measuredViews, issues, fixes: [...new Set(fixes)].slice(0, 6), summary };
}
export const DEFAULT_CONTROLS = Object.freeze({ attack: ['Space', 'KeyJ'], interact: ['KeyE'], inventory: ['KeyI', 'Tab'], pause: ['Escape', 'KeyP'], restart: ['KeyR', 'Enter'], start: ['Enter', 'Space'] });

/** Which scenarios must run for a set of claims (boot always). */
export function scenariosForClaims(claims) {
  const needed = new Set(['boot']);
  for (const claim of claims ?? []) {
    if (claim.scenario && claim.scenario !== 'global') needed.add(claim.scenario);
    if (claim.id === 'restart') needed.add('death');
    if (claim.id === 'loot_pickup' || claim.id === 'loot_drop' || claim.id === 'xp_progression') needed.add('kill');
  }
  // Global claims need a run with real action; movement + attack give them something to observe.
  if ((claims ?? []).some(claim => claim.scenario === 'global')) needed.add('move');
  return SCENARIO_ORDER.filter(id => needed.has(id));
}

// ---------- evaluation ----------
const SCENES_DEAD = new Set(['dead', 'gameover', 'game_over', 'död', 'death', 'lost']);
const sceneOf = s => String(at(s, 'scene') ?? at(s, 'game.state') ?? at(s, 'state') ?? '').toLowerCase();
const PLAYER_X = ['player.x', 'player.position.x', 'player.worldX'], PLAYER_Y = ['player.y', 'player.position.y', 'player.worldY'];
const KILLS = ['combat.kills', 'stats.kills', 'kills'];
const ATTACKS = ['combat.attacks', 'player.attacks', 'stats.attacks'];
const HITS = ['combat.hits', 'combat.damageDealt', 'stats.hits', 'stats.damageDealt'];
const XP = ['player.xp', 'progression.xp', 'stats.xp', 'xp'];
const LEVEL = ['player.level', 'progression.level', 'stats.level', 'level'];
const DROPPED = ['loot.dropped', 'stats.lootDropped'];
const PICKED = ['loot.pickedUp', 'stats.lootPickedUp', 'inventory.pickedUp'];
const HP = ['player.hp', 'player.health'];
const RESTARTS = ['game.restartCount', 'game.restarts', 'restartCount', 'progression.restartCount'];
const SCORE = ['score.value', 'score.current', 'score', 'game.score', 'player.score'];
const lengthAt = (s, path) => { const v = at(s, path); return Array.isArray(v) ? v.length : undefined; };
const increased = (a, b, paths) => {
  for (const p of paths) { const x = num(a, p), y = num(b, p); if (x !== undefined && y !== undefined && y > x) return { signal: p, before: x, after: y }; }
  return null;
};
const anyField = (states, paths) => states.some(s => paths.some(p => at(s, p) !== undefined));
const enemiesOf = s => Array.isArray(at(s, 'enemies')) ? at(s, 'enemies') : [];
const nearestEnemyDistance = s => {
  const px = first(s, PLAYER_X)?.value, py = first(s, PLAYER_Y)?.value;
  let best = Infinity;
  for (const e of enemiesOf(s)) {
    if (e?.alive === false) continue;
    if (Number.isFinite(e?.distance)) { best = Math.min(best, e.distance); continue; }
    if (Number.isFinite(e?.x) && Number.isFinite(e?.y) && Number.isFinite(px) && Number.isFinite(py)) best = Math.min(best, Math.hypot(e.x - px, e.y - py));
  }
  return Number.isFinite(best) ? best : undefined;
};
const enemyHpTotal = s => enemiesOf(s).reduce((sum, e) => sum + (Number.isFinite(e?.hp) ? Math.max(0, e.hp) : 0), 0);

function evaluateClaim(claim, run) {
  const sc = id => run.scenarios?.[id] ?? null;
  const snaps = id => (sc(id)?.snaps ?? []).map(item => item.state).filter(s => s && typeof s === 'object');
  const beforeOf = id => snaps(id)[0];
  const afterOf = id => { const list = snaps(id); return list[list.length - 1]; };
  const all = run.allStates;
  const arranged = id => sc(id)?.arranged === true;
  const method = id => arranged(id) ? 'arranged_input' : 'input';
  const proven = (id, evidence) => ({ status: 'proven', scenario: id, method: method(id), evidence });
  const failed = (id, reason, observed = null) => ({ status: 'failed', scenario: id, reason, observed });
  const missing = (reason, fields) => ({ status: 'not_implemented', reason, fields });
  const notRun = (id, reason) => ({ status: 'not_run', scenario: id, reason });
  const scenarioId = claim.scenario;
  if (claim.id === 'sprite_alpha' && run.renderedVisuals?.status === 'failed') {
    return failed('global', 'RENDERED_MAGENTA_BACKGROUND', { frames: run.renderedVisuals.magentaFrames ?? [], findings: (run.renderedVisuals.findings ?? []).slice(0, 6) });
  }
  if (scenarioId !== 'global' && !sc(scenarioId)) return notRun(scenarioId, 'SCENARIO_NOT_RUN');
  if (scenarioId !== 'global' && sc(scenarioId)?.error) return notRun(scenarioId, String(sc(scenarioId).error).slice(0, 120));
  const b = scenarioId === 'global' ? all[0] : beforeOf(scenarioId);
  const a = scenarioId === 'global' ? all[all.length - 1] : afterOf(scenarioId);
  if (!b || !a) return notRun(scenarioId, 'CONTRACT_SNAPSHOT_UNAVAILABLE');
  switch (claim.id) {
    case 'game_starts': {
      const scene = sceneOf(a);
      // A slot has no player figure: its live state is the balance, the bet and the grid.
      const runtime = sc('boot')?.runtime;
      const canvases = Array.isArray(runtime?.canvases) ? runtime.canvases : [];
      const viewport = runtime?.viewport;
      const viewArea = Number.isFinite(viewport?.w) && Number.isFinite(viewport?.h) ? viewport.w * viewport.h : 0;
      const playableCanvas = canvases.some(item => item?.visible === true && item?.inViewport === true && item.width >= 80 && item.height >= 80 && (viewArea <= 0 || (item.width * item.height) / viewArea >= 0.05));
      const canvasHidden = canvases.length > 0 && !canvases.some(item => item?.visible === true && item?.inViewport === true);
      const canvasSmall = canvases.length > 0 && !canvasHidden && !playableCanvas;
      const frameStalled = Number.isSafeInteger(runtime?.frames) && runtime.frames >= 3 && Number.isFinite(runtime?.maxGapMs) && runtime.maxGapMs > 2000;
      const ok = (run.projectInputObserved || anyField([a], PLAYER_X) || anyField([a], ['player']) || anyField([a], ['balance', 'credit', 'balanceMinor']) && anyField([a], ['bet', 'betMinor', 'grid', 'reels'])) && !SCENES_DEAD.has(scene) && run.pageErrors.length === 0 && !canvasHidden && !canvasSmall && !frameStalled;
      return ok ? proven('boot', { signal: 'scene', after: scene || 'playing', errors: 0 })
        : failed('boot', run.pageErrors.length ? 'PAGE_ERRORS' : canvasHidden ? 'PLAYFIELD_CANVAS_NOT_VISIBLE' : canvasSmall ? 'PLAYFIELD_CANVAS_TOO_SMALL' : frameStalled ? 'PLAYFIELD_FRAME_STALLED' : 'PLAYER_STATE_MISSING_AFTER_START', { scene, pageErrors: run.pageErrors.slice(0, 3), canvases: canvases.slice(0, 3), maxGapMs: runtime?.maxGapMs ?? null });
    }
    case 'movement': {
      if (!anyField(all, PLAYER_X)) return missing('CONTRACT_FIELD_MISSING', ['player.x', 'player.y']);
      const moveSnaps = sc('move')?.snaps ?? [];
      const idleSnap = moveSnaps.find(item => item.label === 'idle')?.state;
      const axisDelta = (from, to, paths) => {
        const x = first(from, paths), y = first(to, paths);
        if (x && y && x.path === y.path) return { delta: Math.abs(y.value - x.value), path: x.path, before: x.value, after: y.value };
        return { delta: 0, path: null, before: null, after: null };
      };
      // An equal idle window is the negative control. Ambient motion must not
      // count as keyboard movement. Older recorded runs without an idle snap
      // keep the previous before/after check.
      if (idleSnap && b) {
        const delivered = sc('move')?.runtime?.input;
        if (delivered && Number.isSafeInteger(delivered.keyDown) && delivered.keyDown < 1) {
          return failed('move', 'PLAYTEST_INPUT_NOT_DELIVERED', { keyDown: delivered.keyDown, keyUp: delivered.keyUp ?? null });
        }
        // Compare each axis with its own idle drift. A fall during idle must not
        // hide a later horizontal move, and idle drift on one axis must not be
        // judged against input on the other.
        let provenMove = null, idleBest = 0, inputBest = 0;
        for (const paths of [PLAYER_X, PLAYER_Y]) {
          const idle = axisDelta(b, idleSnap, paths);
          idleBest = Math.max(idleBest, idle.delta);
          for (const item of moveSnaps) {
            if (!item.state || item.label === 'before' || item.label === 'idle') continue;
            const moved = axisDelta(idleSnap, item.state, paths);
            inputBest = Math.max(inputBest, moved.delta);
            if (moved.delta > 0.5 && moved.delta > idle.delta + 0.5 && (!provenMove || moved.delta - idle.delta > provenMove.delta - provenMove.idle)) {
              provenMove = { ...moved, idle: idle.delta };
            }
          }
        }
        if (provenMove) {
          return proven('move', { signal: provenMove.path, before: provenMove.before, after: provenMove.after, idle: provenMove.idle, keyDown: delivered?.keyDown ?? null });
        }
        return failed('move', idleBest > 0.5 && inputBest <= idleBest + 0.5 ? 'PLAYER_MOVED_WITHOUT_INPUT' : 'PLAYER_DID_NOT_MOVE', {
          idle: idleBest, input: inputBest, before: first(b, PLAYER_X), after: first(a, PLAYER_X)
        });
      }
      for (const s of snaps('move').slice(1)) {
        for (const paths of [PLAYER_X, PLAYER_Y]) {
          const x = first(b, paths), y = first(s, paths);
          if (x && y && x.path === y.path && Math.abs(y.value - x.value) > 0.5) return proven('move', { signal: x.path, before: x.value, after: y.value });
        }
      }
      return failed('move', 'PLAYER_DID_NOT_MOVE', { before: first(b, PLAYER_X), after: first(a, PLAYER_X) });
    }
    case 'melee_attack': {
      if (!anyField(all, [...ATTACKS, ...HITS]) && !enemiesOf(b).length) return missing('CONTRACT_FIELD_MISSING', ['combat.attacks', 'combat.hits', 'enemies[].hp']);
      if (!enemiesOf(b).length && !anyField([b], HITS)) return failed('attack', 'NO_ENEMY_TO_ATTACK');
      const hit = increased(b, a, HITS);
      const hpDrop = enemyHpTotal(b) > enemyHpTotal(a) ? { signal: 'enemies[].hp', before: enemyHpTotal(b), after: enemyHpTotal(a) } : null;
      if (hit || hpDrop) return proven('attack', hit || hpDrop);
      const swing = increased(b, a, ATTACKS);
      return failed('attack', swing ? 'ATTACK_SWUNG_BUT_NEVER_HIT' : 'ATTACK_INPUT_HAD_NO_EFFECT', { attacks: swing, hitsBefore: first(b, HITS), hitsAfter: first(a, HITS) });
    }
    case 'enemy_kill': {
      if (!anyField(all, KILLS)) return missing('CONTRACT_FIELD_MISSING', ['combat.kills']);
      const k = increased(b, a, KILLS);
      return k ? proven('kill', k) : failed('kill', 'NO_ENEMY_DEFEATED_AFTER_REPEATED_ATTACKS', { kills: first(a, KILLS), enemyHp: enemyHpTotal(a) });
    }
    case 'enemy_ai': {
      if (!enemiesOf(b).length) return missing('CONTRACT_FIELD_MISSING', ['enemies[].x', 'enemies[].state']);
      const chasing = snaps('chase').some(s => enemiesOf(s).some(e => /chase|attack|hunt|aggro|jaga|alert/i.test(String(e?.state ?? ''))));
      const d0 = nearestEnemyDistance(b), d1 = nearestEnemyDistance(a);
      if (Number.isFinite(d0) && Number.isFinite(d1) && d1 < d0 - 4) return proven('chase', { signal: 'nearestEnemyDistance', before: Math.round(d0), after: Math.round(d1) });
      if (chasing) return proven('chase', { signal: 'enemies[].state', after: 'chase' });
      return failed('chase', 'ENEMY_DID_NOT_APPROACH', { before: d0, after: d1 });
    }
    case 'enemy_variety': {
      const types = new Set();
      for (const s of all) for (const e of enemiesOf(s)) if (e?.type) types.add(String(e.type));
      if (!types.size) return missing('CONTRACT_FIELD_MISSING', ['enemies[].type']);
      const need = claim.min || 2;
      return types.size >= need ? proven('global', { signal: 'enemies[].type', after: [...types].slice(0, 8) })
        : failed('global', 'TOO_FEW_ENEMY_TYPES_OBSERVED', { observed: [...types], required: need });
    }
    case 'player_damage': {
      if (!anyField(all, HP)) return missing('CONTRACT_FIELD_MISSING', ['player.hp', 'player.maxHp']);
      const drops = [];
      for (let i = 1; i < all.length; i++) { const x = first(all[i - 1], HP), y = first(all[i], HP); if (x && y && y.value < x.value) drops.push({ before: x.value, after: y.value }); }
      if (drops.length) return { status: 'proven', scenario: 'death', method: run.scenarios?.death?.arranged ? 'arranged_input' : 'input', evidence: { signal: 'player.hp', ...drops[drops.length - 1] } };
      return failed('death', 'PLAYER_NEVER_TOOK_DAMAGE');
    }
    case 'xp_progression': {
      if (!anyField(all, [...XP, ...LEVEL])) return missing('CONTRACT_FIELD_MISSING', ['player.xp', 'player.level']);
      const g = increased(b, a, [...XP, ...LEVEL]);
      return g ? proven('kill', g) : failed('kill', 'NO_XP_AFTER_COMBAT', { xp: first(a, XP), kills: first(a, KILLS) });
    }
    case 'loot_drop': {
      if (!anyField(all, [...DROPPED, 'loot.onGround'])) return missing('CONTRACT_FIELD_MISSING', ['loot.dropped', 'loot.onGround']);
      const d = increased(b, a, DROPPED);
      const ground = (lengthAt(a, 'loot.onGround') ?? 0) > (lengthAt(b, 'loot.onGround') ?? 0);
      if (d || ground) return proven('kill', d || { signal: 'loot.onGround', before: lengthAt(b, 'loot.onGround'), after: lengthAt(a, 'loot.onGround') });
      return failed('kill', increased(b, a, KILLS) ? 'KILL_DROPPED_NOTHING' : 'NO_KILL_SO_NO_DROP');
    }
    case 'loot_pickup': {
      if (!anyField(all, [...PICKED, 'inventory.items'])) return missing('CONTRACT_FIELD_MISSING', ['loot.pickedUp', 'inventory.items']);
      const p = increased(b, a, PICKED);
      const items = (lengthAt(a, 'inventory.items') ?? 0) > (lengthAt(b, 'inventory.items') ?? 0);
      if (p || items) return proven('pickup', p || { signal: 'inventory.items', before: lengthAt(b, 'inventory.items'), after: lengthAt(a, 'inventory.items') });
      return failed('pickup', sc('pickup')?.arrangeResults?.loot_nearby === false ? 'NO_LOOT_NEARBY_TO_PICK_UP' : 'PICKUP_INPUT_HAD_NO_EFFECT');
    }
    case 'inventory': {
      if (!anyField(all, ['inventory.open', 'inventory.items', 'ui.inventoryOpen'])) return missing('CONTRACT_FIELD_MISSING', ['inventory.open']);
      const open = snaps('inventory').some(s => at(s, 'inventory.open') === true || at(s, 'ui.inventoryOpen') === true || sceneOf(s) === 'inventory');
      return open ? proven('inventory', { signal: 'inventory.open', after: true }) : failed('inventory', 'INVENTORY_DID_NOT_OPEN');
    }
    case 'equipment': {
      if (!anyField(all, ['inventory.equipped', 'equipment', 'player.equipment'])) return missing('CONTRACT_FIELD_MISSING', ['inventory.equipped']);
      const eq = s => JSON.stringify(at(s, 'inventory.equipped') ?? at(s, 'equipment') ?? at(s, 'player.equipment') ?? null);
      const states = snaps('equip');
      const changed = states.some(s => eq(s) !== eq(states[0]));
      const kinds = new Set(); for (const s of all) for (const item of (at(s, 'inventory.items') ?? [])) if (item?.type || item?.id) kinds.add(String(item.type ?? item.id));
      if (!changed) return failed('equip', 'EQUIP_INPUT_HAD_NO_EFFECT', { equipped: eq(states[0]).slice(0, 160) });
      if (claim.min && kinds.size < claim.min) return failed('equip', 'TOO_FEW_ITEM_KINDS_OBSERVED', { observed: [...kinds].slice(0, 8), required: claim.min });
      return proven('equip', { signal: 'inventory.equipped', before: eq(states[0]).slice(0, 120), after: eq(states[states.length - 1]).slice(0, 120) });
    }
    case 'areas': {
      const id = s => at(s, 'area.id') ?? at(s, 'area.index') ?? at(s, 'level.id') ?? at(s, 'level.index') ?? at(s, 'room.id');
      if (!all.some(s => id(s) !== undefined)) return missing('CONTRACT_FIELD_MISSING', ['area.id', 'area.count']);
      const seen = new Set(all.map(id).filter(v => v !== undefined).map(String));
      const declared = Math.max(...all.map(s => num(s, 'area.count') ?? num(s, 'level.count') ?? 0));
      const changed = id(beforeOf('area')) !== undefined && String(id(beforeOf('area'))) !== String(id(afterOf('area')));
      const need = claim.min || 2;
      if (!changed) return failed('area', 'AREA_TRANSITION_NOT_REACHED', { area: id(afterOf('area')) ?? null });
      if (declared < need && seen.size < need) return failed('area', 'TOO_FEW_AREAS', { declared, visited: [...seen], required: need });
      return proven('area', { signal: 'area.id', before: String(id(beforeOf('area'))), after: String(id(afterOf('area'))), declared, visited: [...seen].slice(0, 6) });
    }
    case 'boss': {
      if (!anyField(all, ['boss.hp', 'boss.present'])) return missing('CONTRACT_FIELD_MISSING', ['boss.present', 'boss.hp']);
      const present = snaps('boss').some(s => at(s, 'boss.present') === true || Number.isFinite(at(s, 'boss.hp')));
      if (!present) return failed('boss', 'BOSS_NOT_PRESENT_IN_ARENA');
      const h0 = num(b, 'boss.hp'), h1 = num(a, 'boss.hp');
      return Number.isFinite(h0) && Number.isFinite(h1) && h1 < h0 ? proven('boss', { signal: 'boss.hp', before: h0, after: h1 })
        : failed('boss', 'BOSS_TOOK_NO_DAMAGE', { before: h0, after: h1 });
    }
    case 'boss_patterns': {
      const patterns = new Set();
      for (const s of snaps('boss')) { for (const p of (at(s, 'boss.patternsSeen') ?? [])) patterns.add(String(p)); if (at(s, 'boss.pattern') !== undefined) patterns.add(String(at(s, 'boss.pattern'))); }
      if (!anyField(all, ['boss.patternsSeen', 'boss.pattern'])) return missing('CONTRACT_FIELD_MISSING', ['boss.pattern', 'boss.patternsSeen']);
      const need = claim.min || 2;
      return patterns.size >= need ? proven('boss', { signal: 'boss.patternsSeen', after: [...patterns].slice(0, 6) })
        : failed('boss', 'TOO_FEW_BOSS_PATTERNS_OBSERVED', { observed: [...patterns], required: need });
    }
    case 'pause_menu': {
      const states = snaps('pause');
      const paused = s => at(s, 'game.paused') === true || at(s, 'paused') === true || sceneOf(s) === 'paused' || at(s, 'ui.menuOpen') === true;
      if (!anyField(all, ['game.paused', 'paused', 'scene', 'ui.menuOpen'])) return missing('CONTRACT_FIELD_MISSING', ['game.paused']);
      if (!states.some(paused)) return failed('pause', 'PAUSE_INPUT_HAD_NO_EFFECT');
      return proven('pause', { signal: 'game.paused', after: true, resumed: !paused(states[states.length - 1]) });
    }
    case 'death': {
      if (!anyField(all, ['scene', 'game.state', 'game.deaths'])) return missing('CONTRACT_FIELD_MISSING', ['scene', 'game.deaths']);
      const died = snaps('death').some(s => SCENES_DEAD.has(sceneOf(s))) || increased(b, a, ['game.deaths', 'stats.deaths']);
      return died ? proven('death', { signal: 'scene', after: sceneOf(a) || 'dead' }) : failed('death', sc('death')?.arrangeResults?.low_hp === false ? 'COULD_NOT_ARRANGE_LOW_HP' : 'PLAYER_DID_NOT_DIE');
    }
    case 'restart': {
      if (!anyField(all, RESTARTS)) return missing('CONTRACT_FIELD_MISSING', ['game.restartCount']);
      const r = increased(b, a, RESTARTS);
      if (!r) return failed('restart', 'RESTART_INPUT_HAD_NO_EFFECT', { scene: sceneOf(a) });
      if (SCENES_DEAD.has(sceneOf(a))) return failed('restart', 'STILL_DEAD_AFTER_RESTART', r);
      return proven('restart', r);
    }
    case 'score': {
      if (!anyField(all, SCORE)) return missing('CONTRACT_FIELD_MISSING', ['score.value']);
      for (let i = 1; i < all.length; i++) { const g = increased(all[i - 1], all[i], SCORE); if (g) return proven('global', g); }
      return failed('global', 'SCORE_NEVER_INCREASED');
    }
    case 'audio': {
      const played = Math.max(0, ...all.map(s => num(s, 'audio.played') ?? 0));
      if (!anyField(all, ['audio.played'])) return missing('CONTRACT_FIELD_MISSING', ['audio.played']);
      return played > 0 ? proven('global', { signal: 'audio.played', after: played }) : failed('global', 'NO_SOUND_PLAYED_DURING_PLAYTEST');
    }
    case 'raster_visuals': {
      const modes = at(a, 'render.entityModes');
      if (!modes || typeof modes !== 'object' || !Object.keys(modes).length) return missing('RENDER_TELEMETRY_MISSING', ['render.entityModes (NyaKit.draw)']);
      const shapes = Object.entries(modes).filter(([, row]) => row?.mode === 'shape').map(([type]) => type);
      return shapes.length ? failed('global', 'ENTITIES_DRAWN_AS_PLAIN_SHAPES', { shapes: shapes.slice(0, 8) })
        : proven('global', { signal: 'render.entityModes', after: Object.keys(modes).slice(0, 10) });
    }
    case 'sprite_alpha': {
      if (run.renderedVisuals?.status === 'failed') {
        return failed('global', 'RENDERED_MAGENTA_BACKGROUND', { frames: run.renderedVisuals.magentaFrames ?? [], findings: (run.renderedVisuals.findings ?? []).slice(0, 6) });
      }
      const assets = at(a, 'render.assets');
      if (!Array.isArray(assets) || !assets.length) return missing('RENDER_TELEMETRY_MISSING', ['render.assets (NyaKit.loadSprite)']);
      const sprites = assets.filter(item => !['tile', 'background'].includes(item?.kind));
      const sheets = sprites.filter(item => (item.issues ?? []).includes('SPRITE_SHEET_LIKELY'));
      if (sheets.length) return failed('global', 'SPRITE_SHEET_RENDERED', { sprites: sheets.map(item => item.id).slice(0, 8) });
      const bad = sprites.filter(item => !(item.keyed || item.hadAlpha) || (item.issues ?? []).length);
      if (!sprites.length) return failed('global', 'NO_SPRITES_LOADED');
      return bad.length ? failed('global', 'SPRITE_BACKGROUND_NOT_REMOVED', { sprites: bad.map(item => item.id + ':' + (item.issues ?? []).join('|')).slice(0, 8) })
        : proven('global', { signal: 'render.assets', after: sprites.length + ' sprites med alfa' });
    }
    case 'big_moments': {
      const rehearsals = sc('moments')?.moments ?? null;
      const rows = rehearsals ? Object.values(rehearsals).flat().filter(row => row && typeof row === 'object') : [];
      if (!rehearsals || (sc('moments')?.trace ?? []).some(item => /^rehearse:[a-z]+:unavailable$/.test(item)) && !rows.length) return missing('MOMENTS_RUNTIME_MISSING', ['NyaMoments (game_install_moments)']);
      if (!rows.length) return notRun('moments', 'MOMENTS_NOT_REHEARSED');
      const phoneRows = (rehearsals.phone ?? []).length;
      if (!phoneRows) return notRun('moments', 'PHONE_VIEWPORT_NOT_MEASURED');
      // The 'skip' rehearsal was tapped for real by the playtester: its big win must have jumped to the final amount.
      const findings = momentFindings({ moments: Object.entries(rehearsals).flatMap(([label, list]) => (Array.isArray(list) ? list : []).filter(row => row && typeof row === 'object').map(row => label === 'skip' && row.name === 'bigWin' ? { ...row, expectSkip: true } : row)) });
      return findings.issues.length ? failed('moments', 'MOMENTS_BELOW_BAR', { issues: findings.issues.slice(0, 8), fixes: findings.fixes, measured: findings.summary })
        : proven('moments', { signal: '__NYANINJA_MOMENTS__', after: findings.summary, moments: rows.length });
    }
    case 'asset_readability': {
      const view = label => (sc('readability')?.snaps ?? []).find(item => item?.label === label)?.state?.render?.readability ?? null;
      const findings = readabilityFindings({ desktop: view('desktop'), phone: view('phone') });
      if (!findings.measuredViews.length) return missing('RENDER_TELEMETRY_MISSING', ['render.readability (NyaKit.draw)']);
      if (!findings.measuredViews.includes('phone')) return notRun('readability', 'PHONE_VIEWPORT_NOT_MEASURED');
      return findings.issues.length ? failed('readability', 'ASSETS_HARD_TO_READ', { issues: findings.issues.slice(0, 8), fixes: findings.fixes, measured: findings.summary })
        : proven('readability', { signal: 'render.readability', after: findings.summary });
    }
    case 'animation': {
      const frames = at(a, 'render.animationFrames');
      if (!frames || typeof frames !== 'object' || !Object.keys(frames).length) {
        return missing('RENDER_TELEMETRY_MISSING', ['render.animationFrames (NyaKit actually drawn frames)']);
      }
      const animated = [];
      for (const [type, states] of Object.entries(frames).slice(0, 48)) {
        if (!states || typeof states !== 'object') continue;
        for (const [state, row] of Object.entries(states).slice(0, 24)) {
          const indices = Array.isArray(row?.frameIndices) ? [...new Set(row.frameIndices.filter(Number.isSafeInteger))] : [];
          if (row?.animated === true && row.framesDrawn >= 2 && indices.length >= 2) {
            animated.push({ type, state, framesDrawn: row.framesDrawn, frameIndices: indices.slice(0, 16), draws: row.draws ?? 0 });
          }
        }
      }
      return animated.length ? proven('global', { signal: 'render.animationFrames', after: animated.slice(0, 4) })
        : failed('global', 'NO_MULTI_FRAME_ANIMATION_RENDERED', { animationFrames: frames, states: at(a, 'render.animStates') ?? null });
    }
    default: return notRun(scenarioId, 'CLAIM_UNKNOWN');
  }
}

/**
 * Evaluate a playtest run into the ledger.
 * run: { status, scenarios: { id: { snaps:[{label,state}], shots:[{label,sha256}], arranged, arrangeResults, error } }, pageErrors:[], contract:boolean }
 */
/**
 * slot_rounds does not need the gameplay snapshot contract: its evidence is the rounds the page recorded
 * after real clicks, replayed against the project's own spec. The page cannot grade itself here — the
 * replay runs in the Worker with the engine NyaNinja ships.
 */
function evaluateSlotRounds(scenarios, slotSpec) {
  const sc = scenarios.slotplay;
  if (!sc) return { status: 'not_run', scenario: 'slotplay', reason: 'SCENARIO_NOT_RUN' };
  if (sc.error) return { status: 'not_run', scenario: 'slotplay', reason: String(sc.error).slice(0, 120) };
  if (!slotSpec) return { status: 'not_implemented', reason: 'SLOT_SPEC_MISSING', fields: ['slot-math.json (slot_design_math)'] };
  const trace = (sc.trace ?? []).map(String);
  if (trace.some(item => /^slot:[a-z]+:unbound$/.test(item))) return { status: 'not_implemented', reason: 'SLOT_RUNTIME_NOT_BOUND', fields: ['__NYANINJA_SLOT__.bind({ spin, win, balance, idle })', '__NYANINJA_SLOT__.record(round, shown)'] };
  const desktop = sc.slotRounds?.desktop ?? [], phone = sc.slotRounds?.phone ?? [];
  if (!desktop.length && !phone.length) return { status: 'failed', scenario: 'slotplay', reason: 'SLOT_SPIN_DID_NOTHING', observed: { trace: trace.slice(0, 6) } };
  if (!desktop.length) return { status: 'not_run', scenario: 'slotplay', reason: 'DESKTOP_VIEWPORT_NOT_MEASURED' };
  if (!phone.length) return { status: 'not_run', scenario: 'slotplay', reason: 'PHONE_VIEWPORT_NOT_MEASURED' };
  let replay;
  try { replay = replaySlotRounds(slotSpec, [...desktop, ...phone]); }
  catch (error) { return { status: 'failed', scenario: 'slotplay', reason: 'SLOT_SPEC_INVALID', observed: { detail: String(error.message).slice(0, 120) } }; }
  if (replay.mismatches.length) return { status: 'failed', scenario: 'slotplay', reason: 'SLOT_ROUNDS_DISAGREE', observed: { checked: replay.checked, mismatches: replay.mismatches.slice(0, 6) } };
  if (replay.checked !== desktop.length + phone.length) return { status: 'failed', scenario: 'slotplay', reason: 'SLOT_ROUND_SAMPLE_INCOMPLETE', observed: { expected: desktop.length + phone.length, checked: replay.checked } };
  if (replay.shownChecked !== replay.checked) return { status: 'not_implemented', reason: 'SLOT_SHOWN_WIN_NOT_RECORDED', fields: ['__NYANINJA_SLOT__.record(round, { win: winElement.textContent })'], observed: { checked: replay.checked, shownChecked: replay.shownChecked } };
  if (replay.balanceChecked !== replay.checked) return { status: 'not_implemented', reason: 'SLOT_BALANCE_NOT_RECORDED', fields: ['__NYANINJA_SLOT__.record(round, { balanceBeforeMinor, balanceAfterMinor })'], observed: { checked: replay.checked, balanceChecked: replay.balanceChecked } };
  return { status: 'proven', scenario: 'slotplay', method: 'input', evidence: { signal: '__NYANINJA_SLOT__', rounds: replay.checked, shownChecked: replay.shownChecked, balanceChecked: replay.balanceChecked, desktop: desktop.length, phone: phone.length } };
}

const PROJECT_PATH = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*){0,7}$/;
const PROJECT_BLOCKED_PATHS = new Set(['__proto__', 'prototype', 'constructor']);
function projectPathValue(state, path) {
  if (typeof path !== 'string' || !PROJECT_PATH.test(path)) return undefined;
  const parts = path.split('.');
  if (parts.some(part => PROJECT_BLOCKED_PATHS.has(part))) return undefined;
  return parts.reduce((value, key) => value && typeof value === 'object' ? value[key] : undefined, state);
}
function evaluateProjectClaim(claim, scenarios) {
  if (claim.scenario === '__requirement_not_planned__') return { status: 'not_run', scenario: claim.scenario, reason: 'PROJECT_REQUIREMENT_NOT_COVERED' };
  const scenario = scenarios?.[claim.scenario];
  const snaps = (scenario?.snaps ?? []).map(item => item?.state).filter(state => state && typeof state === 'object' && !Array.isArray(state));
  if (scenario?.error || snaps.length < 2) return { status: 'not_run', scenario: claim.scenario, reason: 'PROJECT_PROBE_SNAPSHOTS_UNAVAILABLE' };
  const before = projectPathValue(snaps[0], claim.assertion.path);
  const after = projectPathValue(snaps[snaps.length - 1], claim.assertion.path);
  const { op, value } = claim.assertion;
  let passed = false;
  if (op === 'exists') passed = after !== undefined && after !== null;
  else if (op === 'truthy') passed = Boolean(after);
  else if (op === 'falsy') passed = after !== undefined && after !== null && !after;
  else if (op === 'equals') passed = after === value;
  else if (op === 'changed') passed = before !== undefined && after !== undefined && JSON.stringify(before) !== JSON.stringify(after);
  else if (op === 'increased') passed = Number.isFinite(before) && Number.isFinite(after) && after > before;
  else if (op === 'decreased') passed = Number.isFinite(before) && Number.isFinite(after) && after < before;
  const observed = { path: claim.assertion.path, op, before: before === undefined ? null : before, after: after === undefined ? null : after };
  return passed
    ? { status: 'proven', scenario: claim.scenario, method: scenario.arranged === true ? 'arranged_input' : 'project_state_transition', evidence: observed }
    : { status: 'failed', scenario: claim.scenario, reason: 'PROJECT_ASSERTION_NOT_MET', observed };
}

export function evaluateClaimLedger({ claims, projectClaims = [], run, artifactDigest, inspectedAt = Date.now() } = {}) {
  if (!Array.isArray(claims) || !Array.isArray(projectClaims)) fail('CLAIM_LEDGER_CLAIMS_INVALID');
  if (typeof artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(artifactDigest)) fail('CLAIM_LEDGER_ARTIFACT_DIGEST_INVALID');
  const scenarios = run?.scenarios && typeof run.scenarios === 'object' ? run.scenarios : {};
  const allStates = Object.values(scenarios).flatMap(item => (item?.snaps ?? []).map(snap => snap?.state)).filter(s => s && typeof s === 'object' && !Array.isArray(s));
  const pageErrors = Array.isArray(run?.pageErrors) ? run.pageErrors.map(String).slice(0, 12) : [];
  // A player object has no meaning in many games. A real, owner-bound
  // keyboard-driven transition can also establish that a native game started.
  const projectInputObserved = run?.projectPlanStatus === 'accepted' && run.requirementCoveredCount > 0 &&
    projectClaims.some(claim => {
      const probe = scenarios[claim.scenario];
      return run.requirementIds?.includes(claim.id) && !probe?.arranged && probe?.runtime?.input?.keyDown > 0 && probe.runtime.input.keyUp > 0 &&
        ['changed','increased','decreased'].includes(claim.assertion?.op) &&
        evaluateProjectClaim(claim, scenarios).status === 'proven';
    });
  const ctx = { scenarios, allStates, pageErrors, projectInputObserved, renderedVisuals: run?.renderedVisuals ?? null };
  const contractPresent = run?.contract === true && allStates.length > 0;
  const rows = claims.map(claim => {
    let result;
    if (run?.status !== 'completed') result = { status: 'not_run', reason: String(run?.reason ?? 'PLAYTEST_NOT_RUN').slice(0, 120) };
    else if (claim.id === 'slot_rounds') result = evaluateSlotRounds(scenarios, run?.slotSpec ?? null);
    else if (!contractPresent) result = claim.id === 'sprite_alpha' && run?.renderedVisuals?.status === 'failed'
      ? { status: 'failed', scenario: 'global', reason: 'RENDERED_MAGENTA_BACKGROUND', observed: { frames: run.renderedVisuals.magentaFrames ?? [] } }
      : claim.id === 'game_starts' && pageErrors.length === 0 && run?.pageLoaded === true
      ? { status: 'failed', scenario: 'boot', reason: 'PLAYTEST_CONTRACT_MISSING' }
      : { status: 'not_implemented', reason: 'PLAYTEST_CONTRACT_MISSING', fields: ['window.__NYANINJA_GAMEPLAY__.snapshot()'] };
    else { try { result = evaluateClaim(claim, ctx); } catch { result = { status: 'not_run', reason: 'CLAIM_EVALUATION_FAILED' }; } }
    const shots = result.scenario && scenarios[result.scenario]?.shots ? scenarios[result.scenario].shots.slice(0, 4) : [];
    return { id: claim.id, label: claim.label, ...(claim.min ? { min: claim.min } : {}), ...result, frames: shots.map(shot => ({ label: shot.label, sha256: shot.sha256 ?? null })) };
  });
  for (const claim of projectClaims) {
    const result = run?.status !== 'completed'
      ? { status: 'not_run', reason: String(run?.reason ?? 'PLAYTEST_NOT_RUN').slice(0, 120) }
      : !contractPresent
        ? { status: 'not_implemented', reason: 'PLAYTEST_CONTRACT_MISSING', fields: ['NyaKit.contract({ snapshot, testPlan })'] }
        : evaluateProjectClaim(claim, scenarios);
    rows.push({ id: 'project:' + claim.id, label: claim.label, source: 'project_intent', intent: claim.intent, ...result, frames: [] });
  }
  if (run?.status === 'completed' && run?.renderedVisuals?.status === 'failed' &&
      !rows.some(row => row.reason === 'RENDERED_MAGENTA_BACKGROUND')) {
    rows.push({
      id: 'rendered_visuals',
      label: 'Den renderade spelbilden är fri från magenta bakgrund',
      status: 'failed',
      scenario: 'global',
      reason: 'RENDERED_MAGENTA_BACKGROUND',
      observed: { frames: run.renderedVisuals.magentaFrames ?? [], findings: (run.renderedVisuals.findings ?? []).slice(0, 6) },
      frames: []
    });
  }
  if (run?.status === 'completed' && run?.renderedVisuals?.status === 'not_run' &&
      run.renderedVisuals.findings?.some(row => row.issue === 'FRAME_UNIFORM')) {
    rows.push({ id: 'rendered_visuals', label: 'Synlig spelbild verifierad', status: 'not_run',
      scenario: 'global', reason: 'RENDERED_FRAME_UNIFORM',
      observed: { findings: run.renderedVisuals.findings.slice(0, 6) }, frames: [] });
  }
  const count = status => rows.filter(row => row.status === status).length;
  const summary = { total: rows.length, proven: count('proven'), failed: count('failed'), notImplemented: count('not_implemented'), notRun: count('not_run') };
  let verdict = !rows.length ? 'not_applicable'
    : summary.notRun === rows.length ? 'not_run'
    : summary.proven === rows.length ? 'proven'
    : rows.find(row => row.id === 'game_starts')?.status === 'failed' ? 'unplayable'
    : 'partial';
  if (run?.renderedVisuals?.status === 'failed' && verdict === 'proven') verdict = 'partial';
  const scenes = [...new Set(allStates.map(state => typeof state.scene === 'string' ? state.scene.trim().slice(0, 64) : '').filter(Boolean))].sort();
  const sceneId = scenes.length ? scenes.join('+').slice(0, 160) : null;
  return { schema: 'nyaninja/game-claim-ledger/v1', artifactDigest, inspectedAt, verdict, summary, contractPresent, seed: run?.seed ?? null, sceneId, claims: rows, pageErrors: pageErrors.slice(0, 5), renderedVisuals: run?.renderedVisuals ?? null };
}

const REASON_TEXT = {
  PLAYER_DID_NOT_MOVE: 'spelaren stod still trots WASD/piltangenter',
  PLAYER_MOVED_WITHOUT_INPUT: 'spelaren rörde sig redan utan tangenttryck, så rörelsen bevisar inte styrningen',
  PLAYTEST_INPUT_NOT_DELIVERED: 'tangenttrycken nådde inte spelet',
  PLAYFIELD_CANVAS_NOT_VISIBLE: 'spelytan syntes inte i fönstret',
  PLAYFIELD_CANVAS_TOO_SMALL: 'spelytan var för liten för att räknas som spelbar',
  PLAYFIELD_FRAME_STALLED: 'bildloopen stannade i mer än två sekunder',
  ATTACK_INPUT_HAD_NO_EFFECT: 'attacken gav ingen effekt (inga träffar, ingen skada)',
  ATTACK_SWUNG_BUT_NEVER_HIT: 'attacken svingades men träffade aldrig fienden',
  NO_ENEMY_DEFEATED_AFTER_REPEATED_ATTACKS: 'ingen fiende dog efter upprepade attacker',
  ENEMY_DID_NOT_APPROACH: 'fienden närmade sig inte spelaren',
  TOO_FEW_ENEMY_TYPES_OBSERVED: 'för få fiendetyper syntes',
  PLAYER_NEVER_TOOK_DAMAGE: 'spelaren tog aldrig skada',
  NO_XP_AFTER_COMBAT: 'ingen erfarenhet efter strid',
  KILL_DROPPED_NOTHING: 'besegrad fiende släppte inget',
  NO_KILL_SO_NO_DROP: 'ingen fiende besegrades, så ingen loot kunde släppas',
  PICKUP_INPUT_HAD_NO_EFFECT: 'loot gick inte att plocka upp',
  NO_LOOT_NEARBY_TO_PICK_UP: 'ingen loot fanns att plocka upp',
  INVENTORY_DID_NOT_OPEN: 'inventariet öppnades inte',
  EQUIP_INPUT_HAD_NO_EFFECT: 'utrustningen ändrades inte',
  TOO_FEW_ITEM_KINDS_OBSERVED: 'för få olika föremål',
  AREA_TRANSITION_NOT_REACHED: 'spelaren kom aldrig till ett nytt område',
  TOO_FEW_AREAS: 'för få områden',
  BOSS_NOT_PRESENT_IN_ARENA: 'ingen boss fanns i bossarenan',
  BOSS_TOOK_NO_DAMAGE: 'bossen tog ingen skada',
  TOO_FEW_BOSS_PATTERNS_OBSERVED: 'bossen visade för få attackmönster',
  PAUSE_INPUT_HAD_NO_EFFECT: 'pausen gick inte att öppna',
  PLAYER_DID_NOT_DIE: 'spelaren dog aldrig',
  COULD_NOT_ARRANGE_LOW_HP: 'testet kunde inte sätta låg hälsa',
  RESTART_INPUT_HAD_NO_EFFECT: 'omstarten gjorde ingenting',
  STILL_DEAD_AFTER_RESTART: 'spelaren var fortfarande död efter omstart',
  SCORE_NEVER_INCREASED: 'poängen ökade aldrig',
  NO_SOUND_PLAYED_DURING_PLAYTEST: 'inget ljud spelades',
  ENTITIES_DRAWN_AS_PLAIN_SHAPES: 'några figurer ritas som enkla former',
  SPRITE_BACKGROUND_NOT_REMOVED: 'några sprites har kvar bakgrunden',
  SPRITE_SHEET_RENDERED: 'ett helt spriteark ritades som en figur',
  RENDERED_MAGENTA_BACKGROUND: 'den renderade spelbilden visar kvarvarande magenta bakgrund',
  NO_SPRITES_LOADED: 'inga sprites laddades',
  ONLY_ONE_ANIMATION_STATE_SHOWN: 'bara ett animationsläge syntes',
  NO_MULTI_FRAME_ANIMATION_RENDERED: 'ingen animation med flera faktiska bildrutor visades i speltestet',
  ASSETS_HARD_TO_READ: 'några figurer är för små, för stora eller smälter in i bakgrunden',
  PHONE_VIEWPORT_NOT_MEASURED: 'mobilstorleken gick inte att mäta',
  MOMENTS_RUNTIME_MISSING: 'spelet laddar inte NyaMoments',
  SLOT_SPEC_MISSING: 'spelet saknar slot-math.json',
  SLOT_RUNTIME_NOT_BOUND: 'spelet har inte kopplat sin snurrknapp till NyaSlot',
  SLOT_SPIN_DID_NOTHING: 'ett riktigt tryck på snurrknappen gav ingen runda',
  SLOT_ROUNDS_DISAGREE: 'rundorna spelaren såg stämmer inte med motorns resultat',
  SLOT_SHOWN_WIN_NOT_RECORDED: 'spelet rapporterar inte vilken vinst som visades',
  MOMENTS_NOT_REHEARSED: 'stunderna gick inte att spela upp i testet',
  MOMENTS_BELOW_BAR: 'stunderna håller inte måttet (tempo, text, hopp-över eller bildflyt)',
  PLAYER_STATE_MISSING_AFTER_START: 'spelet startade inte till ett spelbart läge',
  PAGE_ERRORS: 'sidan gav fel vid start',
  CONTRACT_FIELD_MISSING: 'funktionen finns inte i spelets tillstånd',
  RENDER_TELEMETRY_MISSING: 'spelet ritar inte via NyaKit, så grafiken kan inte bevisas',
  PLAYTEST_CONTRACT_MISSING: 'spelet saknar testkontraktet',
  PROJECT_REQUIREMENT_NOT_COVERED: 'kravet saknar ett eget verifierbart speltest',
  SCENARIO_NOT_RUN: 'testet kördes inte'
};
export const claimReasonText = reason => REASON_TEXT[String(reason ?? '').split(':')[0]] ?? 'kunde inte bevisas';

/** Concrete repair brief for the agent: what was tried, what was observed, what to change. */
export function ledgerRepairBrief(ledger) {
  if (!ledger?.claims?.length) return '';
  const open = ledger.claims.filter(row => row.status !== 'proven');
  if (!open.length && ledger.renderedVisuals?.status !== 'failed') return 'All ' + ledger.claims.length + ' claimed features are proven by the playtest on artifact ' + ledger.artifactDigest.slice(0, 12) + '.';
  const lines = ['Playtest ledger for artifact ' + ledger.artifactDigest.slice(0, 12) + ': ' + ledger.summary.proven + '/' + ledger.summary.total + ' claims proven. Repair these before claiming them:'];
  for (const row of open.slice(0, 16)) {
    const steps = row.scenario && PLAYTEST_SCENARIOS[row.scenario] ? PLAYTEST_SCENARIOS[row.scenario].filter(op => !['snap', 'shot'].includes(op.op)).map(op => op.op + (op.key ? ':' + op.key : op.name ? ':' + op.name : op.target ? ':' + op.target : '')).join(' → ') : '';
    if (Array.isArray(row.observed?.fixes) && row.observed.fixes.length) lines.push('- ' + row.id + ' [' + row.status + '] fix: ' + row.observed.fixes.join(' '));
    lines.push('- ' + row.id + ' [' + row.status + '] ' + (row.reason ?? '') +
      (row.intent ? ' · owner intent: ' + row.intent : '') +
      (row.fields ? ' · expose: ' + row.fields.join(', ') : '') +
      (row.observed ? ' · observed: ' + JSON.stringify(row.observed).slice(0, 220) : '') +
      (steps ? ' · scenario: ' + steps : ledger.scenarioTrace?.[row.scenario]?.trace?.length ? ' · observed trace: ' + ledger.scenarioTrace[row.scenario].trace.slice(0, 8).join(' → ') : ''));
  }
  if (ledger.renderedVisuals?.status === 'failed') {
    lines.push('Rendered frames still show a magenta key background: ' + (ledger.renderedVisuals.magentaFrames ?? []).join(', ') + '. Repair the bound sprite cutout or the draw path, rebuild, and compare a new playtest frame.');
  }
  if (open.some(row => row.reason === 'RENDERED_FRAME_UNIFORM')) lines.push('Uniform rendered frame is insufficient visual evidence. Capture gameplay after loading, inspect camera and visible scene objects, then reobserve the rebuilt artifact.');
  if (ledger.renderedVisuals?.findings?.some(row => row.issue === 'FRAME_LOW_CONTRAST')) lines.push('Low contrast rendered frames warrant targeted visual inspection when relevant to the owner brief; darkness alone is not a defect. Compare camera framing and visible objects before changing art.');
  const visual = ledger.visualEvidence;
  if (visual?.artifactDigest === ledger.artifactDigest && Array.isArray(visual.scenarios)) {
    const relevant = new Set(open.map(row => row.scenario));
    for (const scenario of visual.scenarios.filter(row => relevant.has(row.scenarioId))) {
      const captured = [...new Set((scenario.captured ?? []).map(frame => frame.label))];
      const missing = [...new Set(scenario.missing ?? [])];
      if (captured.length) lines.push('Visual evidence for ' + scenario.scenarioId + ': ' + captured.join(', ') + '. Inspect available frames before choosing visual changes; a frame hash alone is not a quality judgment.');
      if (missing.length) lines.push('Missing visual evidence for ' + scenario.scenarioId + ': ' + missing.join(', ') + '. Reobserve if material to the repair; do not infer appearance from missing frames.');
    }
  }
  lines.push('Fix the simulation (not the snapshot) so the scenario produces the signal, keep arrange() a pure test set-up, rebuild, and the playtest runs again automatically on the new artifact.');
  return lines.join('\n');
}

/** Compact ledger for receipts, outcomes and the studio (no image bytes). */
function compactEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object') return null;
  const out = {};
  for (const [key, value] of Object.entries(evidence).slice(0, 12)) {
    if (value === null || ['number', 'boolean'].includes(typeof value)) out[key] = value;
    else if (typeof value === 'string') out[key] = value.slice(0, 120);
    else out[key] = JSON.stringify(value).slice(0, 160);
  }
  return out;
}
export function compactLedger(ledger) {
  if (!ledger?.claims) return null;
  return { schema: ledger.schema, artifactDigest: ledger.artifactDigest, verdict: ledger.verdict, summary: ledger.summary, contractPresent: ledger.contractPresent,
    scenarioDigest: ledger.scenarioDigest ?? null, sceneId: ledger.sceneId ?? null, visualEvidence: ledger.visualEvidence ?? null,
    projectPlanStatus: ledger.projectPlanStatus ?? 'not_provided', projectPlanDigest: ledger.projectPlanDigest ?? null, projectClaimCount: ledger.projectClaimCount ?? 0, requirementContractDigest: ledger.requirementContractDigest ?? null, requirementCoverage: ledger.requirementCoverage ?? null,
    claims: ledger.claims.map(row => ({ id: row.id, label: row.label, ...(row.source ? { source: row.source } : {}), ...(row.intent ? { intent: row.intent } : {}), scenario: row.scenario ?? null, status: row.status, reason: row.reason ?? null, reasonText: row.status !== 'proven' && row.reason ? claimReasonText(row.reason) : null, method: row.method ?? null,
      evidence: compactEvidence(row.evidence),
      frames: (row.frames ?? []).map(frame => frame.label) })) };
}

// ---------- answer guard ----------
const CLAIM_WORDS = {
  movement: /\b(rör(?:else|a sig)|wasd|movement|moves?)\b/i, melee_attack: /\b(attack\w*|närstrid|melee|svärd\w*|hugg\w*)\b/i,
  enemy_kill: /\b(besegra\w*|döda\w*|kills?)\b/i, enemy_ai: /\b(jagar|jaga|upptäcker|chase\w*|fiende-?ai)\b/i,
  enemy_variety: /\b(fiendetyper|enemy types)\b/i, player_damage: /\b(tar skada|hälsa|health)\b/i,
  xp_progression: /\b(erfarenhet|xp|level ?up|nivå\w*)\b/i, loot_drop: /\b(loot|släpper)\b/i, loot_pickup: /\b(plocka\w* upp|pick ?up|loot)\b/i,
  inventory: /\b(inventari\w*|inventory)\b/i, equipment: /\b(utrustning\w*|equip\w*)\b/i, areas: /\b(områden|areas|zones)\b/i,
  boss: /\bboss\w*\b/i, boss_patterns: /\b(attackmönster|mönster|patterns?|faser)\b/i, pause_menu: /\b(paus\w*|pause)\b/i,
  death: /(?:^|[^\p{L}])(?:dö|dör|död|death|game over)(?![\p{L}])/iu, restart: /\b(omstart|starta om|börja om|restart)\b/i, score: /\b(poäng|score)\b/i,
  audio: /\b(ljud\w*|sound|sfx)\b/i, raster_visuals: /\b(sprites?|grafik|assets?)\b/i, sprite_alpha: /\b(genomskinlig\w*|transparen\w*|alfa)\b/i,
  animation: /\b(animation\w*|animerad\w*)\b/i, asset_readability: /\b(tydlig\w*|läsbar\w*|syns bra|readab\w*|lätt att se)\b/i,
  big_moments: /\b(big ?win|mega ?win|epic ?win|stor\w* vinst\w*|bonus-?intro\w*|studionivå|pragmatic)\b/i
};
const NEGATION = /\b(inte|ej|saknas|saknar|misslyck\w*|kunde inte|återstår|obevisad\w*|ofullständig\w*|oklart|ej bevisad|inte bevisad\w*|not|failed|missing|unproven|fungerar inte|kvar att|nästa steg|borde|bör|planerad|ännu)\b|❌|✗|⚠/i;
/** Sentences that present an unproven ledger feature as working. */
export function unprovenClaimsInAnswer(answer, ledger) {
  if (typeof answer !== 'string' || !ledger?.claims?.length) return [];
  const open = ledger.claims.filter(row => row.status !== 'proven' && (CLAIM_WORDS[row.id] || (row.source === 'project_intent' && typeof row.intent === 'string' && row.intent.length >= 8)));
  const provenIds = new Set(ledger.claims.filter(row => row.status === 'proven').map(row => row.id));
  if (!open.length) return [];
  const sentences = answer.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const sentence of sentences) {
    if (NEGATION.test(sentence)) continue;
    for (const row of open) {
      const matchesIntent = row.source === 'project_intent' && typeof row.intent === 'string' && sentence.toLocaleLowerCase().includes(row.intent.toLocaleLowerCase());
      if (!matchesIntent && !(CLAIM_WORDS[row.id]?.test(sentence))) continue;
      // A word shared with a proven claim (e.g. "loot") is fine when the sentence is about that proven claim.
      const sharedProven = [...provenIds].some(id => CLAIM_WORDS[id]?.test(sentence));
      if (sharedProven && ['loot_drop', 'loot_pickup'].includes(row.id)) continue;
      out.push('UNPROVEN_GAME_CLAIM:' + row.id);
    }
  }
  return [...new Set(out)].slice(0, 8);
}

/** Owner-facing Swedish checklist appended to the final answer. */
export function ledgerAnswerSection(ledger) {
  if (!ledger?.claims?.length) return '';
  const icon = { proven: '✅', failed: '❌', not_implemented: '⬜', not_run: '⏸' };
  const word = { proven: 'bevisat i speltest', failed: 'misslyckades i speltest', not_implemented: 'saknas', not_run: 'inte testat' };
  const lines = ['**Speltestarens protokoll** (' + ledger.summary.proven + ' av ' + ledger.summary.total + ' bevisade på bygget ' + ledger.artifactDigest.slice(0, 8) + ')'];
  for (const row of ledger.claims) lines.push('- ' + icon[row.status] + ' ' + row.label + ' — ' + word[row.status] + (row.status !== 'proven' && row.reason ? ' (' + claimReasonText(row.reason) + ')' : row.method === 'arranged_input' ? ' (med testuppställning)' : ''));
  return lines.join('\n');
}
