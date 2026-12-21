/**
 * Creature Graph: a bounded anatomy the factory can actually build.
 * The owner's words compile into parts, proportions, materials and motion.
 * Unsupported anatomy is reported, never faked. Tentacle horror is one recipe, not the default boss.
 */
import { buildAsset } from '../assets/factory/asset-factory-core.js';

export const CREATURE_GRAPH_SCHEMA = 'nyaninja.creature-graph/v1';

const W = source => new RegExp('(?<![\\p{L}\\p{N}])(?:' + source + ')(?![\\p{L}\\p{N}])', 'iu');
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const round = value => Math.round(value * 1000) / 1000;

const COLORS = {
  röd: '#a3201b', red: '#a3201b', svart: '#16171b', black: '#16171b', mörk: '#23252b', dark: '#23252b',
  guld: '#d4a52b', gold: '#d4a52b', blå: '#2b55a8', blue: '#2b55a8', grön: '#2f7d3a', green: '#2f7d3a',
  lila: '#6a2fa0', purple: '#6a2fa0', vit: '#e8e5df', white: '#e8e5df', ben: '#d8ccb2', bone: '#d8ccb2'
};

function kindFromBrief(value) {
  if (W('tentakel\\p{L}*|tentacle\\p{L}*|kraken|eldritch').test(value)) return 'horror';
  if (W('skelettkung|skeleton king|lich').test(value)) return 'skeleton';
  if (W('skelett|skeleton|undead|odöd').test(value)) return 'skeleton';
  if (W('vålnad|wraith|spöke|ghost|phantom').test(value)) return 'wraith';
  if (W('riddare|knight|krigare|warrior|hjälte|hero|karaktär|character').test(value) && !W('boss|slutboss|monster|demon|varelse|creature').test(value)) return 'humanoid';
  // A final boss without a named body is an armored sovereign, not the tentacle fixture.
  if (W('boss|slutboss|final boss').test(value)) return 'humanoid';
  if (W('monster|demon|varelse|creature|odjur|beast').test(value)) return 'horror';
  return 'humanoid';
}

function paletteFromBrief(value, kind) {
  const palette = {};
  const dark = W('mörk|dark|svart|black|uråldrig|ancient|diablo').test(value);
  if (dark) {
    palette.armor = '#2a2422';
    palette.cloth = '#1a1214';
    palette.skin = kind === 'horror' ? '#3a1818' : '#4a342c';
    palette.trim = '#8a6232';
    palette.glow = '#ff6a2a';
  }
  for (const [word, hex] of Object.entries(COLORS)) {
    if (!W(word).test(value)) continue;
    if (W('ögon|eyes|glöd|glow|hjärta|heart').test(value)) palette.glow = hex;
    else if (kind === 'horror') palette.skin = hex;
    else palette.armor = hex;
  }
  if (W('glödande hjärta|glowing heart|hjärta|heart').test(value) && !palette.glow) palette.glow = '#ff5a32';
  return palette;
}

export function creatureGraphFromBrief(value, previous = null) {
  const v = String(value || '');
  const kind = previous?.recipe?.kind || kindFromBrief(v);
  const boss = W('boss|slutboss|final boss').test(v) || previous?.category === 'boss';
  const baseHeight = previous?.recipe?.height || (kind === 'horror' ? (boss ? 4.2 : 3.4) : kind === 'skeleton' && W('kung|king|lich').test(v) ? 2.3 : boss ? 2.3 : 1.8);
  let height = baseHeight;
  const unsupported = [];
  if (W('dubbelt så (?:stor|lång|hög)|twice as (?:large|big|tall)|double (?:the )?size|2x').test(v)) height *= 2;
  else if (W('hälften så|half (?:the )?size').test(v)) height *= 0.5;
  else if (W('större|bigger|larger|enorm|huge|gigantisk').test(v)) height *= 1.25;
  else if (W('mindre|smaller|tiny').test(v)) height *= 0.8;
  const hi = kind === 'horror' ? 8 : kind === 'humanoid' ? 4.6 : 4.2;
  const lo = kind === 'horror' ? 2.4 : 1.2;
  const wanted = round(height);
  height = round(clamp(height, lo, hi));
  if (height !== wanted) unsupported.push({ field: 'height', reason: 'Höjden är begränsad till ' + lo + '–' + hi + ' m för den här kroppen.' });

  let tentacles = previous?.recipe?.tentacles || (kind === 'horror' ? (W('tentakel|tentacle').test(v) ? 8 : 6) : 0);
  const tentacleCount = v.match(/(\d{1,2})\s*(?:tentakl|tentacle)/iu);
  if (tentacleCount) tentacles = clamp(Number(tentacleCount[1]), 4, 12);
  let arms = previous?.recipe?.arms || 2;
  if (W('fyra armar|four arms|4 armar|4 arms').test(v)) arms = 4;
  if (W('vingar|wings').test(v)) unsupported.push({ field: 'wings', reason: 'Vingar byggs inte ännu. Kroppen lämnas utan vingar.' });

  const phase = W('andra fas|second phase|fas där|phase where|rustningen spricker|armor cracks|spricker').test(v) ? 2 : (previous?.phase || 1);
  const motion = W('tyngre|heavier|hotfull|threatening|långsam|slower').test(v) ? 'heavy' : (previous?.motion || 'normal');
  const palette = { ...(previous?.recipe?.palette || {}), ...paletteFromBrief(v, kind) };
  if (phase === 2) {
    palette.armor = '#3a221c';
    palette.glow = palette.glow || '#ff3b1f';
    palette.skin = kind === 'horror' ? '#5a2018' : (palette.skin || '#6a4034');
  }
  const archetype = kind === 'humanoid' ? (boss ? 'warden' : W('bjässe|brute|jätte|giant').test(v) ? 'brute' : 'knight') : undefined;
  const name = previous?.name || nameFromBrief(v, kind, boss);
  const recipe = {
    kind,
    seed: previous?.recipe?.seed || slug(name),
    height,
    build: boss ? 1.15 : 1,
    arms,
    ...(kind === 'horror' ? { tentacles, cell: 0.06, weapon: 'none' } : {}),
    ...(kind === 'humanoid' ? { archetype, weapon: boss ? 'greatsword' : 'sword', shield: !boss, cell: 0.028 } : {}),
    ...(kind === 'skeleton' ? { variant: W('kung|king|lich').test(v) || previous?.recipe?.variant === 'king' ? 'king' : 'warrior', cell: 0.02 } : {}),
    ...(kind === 'wraith' ? { cell: 0.028, weapon: 'none' } : {}),
    ...(Object.keys(palette).length ? { palette } : {})
  };
  return {
    schema: CREATURE_GRAPH_SCHEMA,
    name,
    category: boss ? 'boss' : kind === 'humanoid' ? 'character' : 'enemy',
    phase,
    motion,
    recipe,
    anatomy: {
      kind,
      arms,
      tentacles: kind === 'horror' ? tentacles : 0,
      height,
      heart: W('hjärta|heart').test(v) || previous?.anatomy?.heart === true,
      armor: kind !== 'horror'
    },
    unsupported
  };
}

function nameFromBrief(value, kind, boss) {
  if (W('diablo|avgrund|abyss|abyssal').test(value) && boss) return 'The Abyssal Sovereign';
  if (boss && kind === 'horror') return 'Avgrundsbossen';
  if (boss) return 'Slutbossen';
  if (kind === 'horror') return 'Tentakelvarelsen';
  if (kind === 'skeleton') return 'Skelettet';
  if (kind === 'wraith') return 'Vålnaden';
  return 'Karaktären';
}

function slug(name) {
  return String(name || 'asset').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'asset';
}

export function validateCreatureGraph(graph) {
  if (!graph || graph.schema !== CREATURE_GRAPH_SCHEMA) throw new Error('CREATURE_GRAPH_INVALID');
  if (!['humanoid', 'skeleton', 'wraith', 'horror'].includes(graph.recipe?.kind)) throw new Error('CREATURE_GRAPH_KIND_INVALID');
  if (![2, 4].includes(graph.recipe.arms)) throw new Error('CREATURE_GRAPH_ARMS_INVALID');
  if (graph.recipe.kind === 'horror' && !(graph.recipe.tentacles >= 4 && graph.recipe.tentacles <= 12)) throw new Error('CREATURE_GRAPH_TENTACLES_INVALID');
  // Building is the validation: an impossible recipe throws before any bytes are stored.
  buildAsset(graph.recipe);
  return graph;
}
