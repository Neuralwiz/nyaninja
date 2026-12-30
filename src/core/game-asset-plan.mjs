/**
 * General-game asset demand plan.
 *
 * Adapted from Ninja's game-asset-plan / asset-DNA invariants: derive the roles
 * this brief actually needs, give each role a unique silhouette, reuse only an
 * exact identity/hash/binding match, and keep planned, reused, generated and
 * used as separate states. This module plans. It does not generate, spend
 * budget, write a second registry, or claim that an asset was loaded.
 */
import { createHash } from 'node:crypto';
import { validStyleBible } from './game-art-bible.mjs';

export const GAME_ASSET_PLAN_SCHEMA = 'nyaninja/game-asset-plan/v1';
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const STYLE_BIBLE_SCHEMA = {
  type: 'object',
  properties: {
    styleId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' },
    palette: { type: 'array', minItems: 3, maxItems: 8, items: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } },
    camera: { type: 'string', minLength: 4, maxLength: 200 },
    lighting: { type: 'string', minLength: 4, maxLength: 200 },
    outline: { type: 'string', maxLength: 200 },
    scale: { type: 'string', maxLength: 200 },
    mood: { type: 'string', maxLength: 200 }
  },
  required: ['styleId', 'palette', 'camera', 'lighting'],
  additionalProperties: false
};

export const GAME_ASSET_PLAN_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    brief: { type: 'string', minLength: 12, maxLength: 2000 },
    gameId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,47}$' },
    artDirection: { type: 'string', minLength: 12, maxLength: 1000 },
    styleBible: STYLE_BIBLE_SCHEMA,
    offset: { type: 'integer', minimum: 0, maximum: 160 },
    batchSize: { type: 'integer', minimum: 2, maximum: 6 }
  },
  required: ['brief', 'artDirection'],
  additionalProperties: false
});

const digest = value => createHash('sha256').update(value).digest('hex');
const slug = value => String(value || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 40) || 'game';
const has = (text, pattern) => pattern.test(String(text || ''));

const ROLE_DNA = Object.freeze({
  hero: {
    kind: 'character', aspectRatio: '1:1',
    silhouette: 'recognizable player silhouette with readable hands, feet and equipment clearance',
    artSpec: { canvas: [96, 96], pivot: 'bottom-center', frames: { idle: 4, run: 6, attack: 4, hurt: 2 } },
    prompt: 'Create the playable hero for this exact game. Unique player silhouette, readable face or visor, distinct costume and weapon, whole body inside the frame. Never a recolor of an enemy or a leftover character from another game.'
  },
  enemy: {
    kind: 'enemy', aspectRatio: '1:1',
    silhouette: 'distinct anatomy and attack tell; never a recolored hero',
    artSpec: { canvas: [80, 80], pivot: 'bottom-center', frames: { idle: 4, move: 6, attack: 4, hit: 2 } },
    prompt: 'Create one original enemy for this exact game. Distinct anatomy, readable attack tell and a silhouette that cannot be mistaken for the hero or another enemy. Never a recolor of the player.'
  },
  boss: {
    kind: 'enemy', aspectRatio: '1:1',
    silhouette: 'oversized silhouette, readable weak point and attack wind-up',
    artSpec: { canvas: [192, 192], pivot: 'bottom-center', frames: { idle: 6, attack: 6, telegraph: 4, hit: 2 } },
    prompt: 'Create the signature boss for this exact game. Oversized silhouette, readable weak point and attack wind-up, clearly larger and more elaborate than ordinary enemies.'
  },
  tileset: {
    kind: 'tileset', aspectRatio: '1:1',
    silhouette: 'seamless repeat, directional texture and controlled contrast',
    artSpec: { canvas: [128, 128], pivot: 'tile', frames: { idle: 1 } },
    prompt: 'Create the ground or floor material for this exact game as a seamless tile. Directional texture, controlled contrast, no characters, no UI, no text.'
  },
  environment: {
    kind: 'background', aspectRatio: '16:9',
    silhouette: 'strong focal silhouette and foreground/background separation',
    artSpec: { canvas: [320, 180], pivot: 'center', frames: { idle: 1 } },
    prompt: 'Create the playfield background for this exact game. Layered depth, readable play space, no HUD, no text, no characters covering the centre.'
  },
  landmark: {
    kind: 'prop', aspectRatio: '1:1',
    silhouette: 'strong focal silhouette and foreground/background separation',
    artSpec: { canvas: [160, 160], pivot: 'bottom-center', frames: { idle: 1 } },
    prompt: 'Create one landmark prop that makes this game world recognizable. Strong focal silhouette, isolated subject, no text.'
  },
  pickup: {
    kind: 'icon', aspectRatio: '1:1',
    silhouette: 'instantly readable collectible silhouette with clear collection feedback',
    artSpec: { canvas: [64, 64], pivot: 'center', frames: { idle: 4, collect: 6 } },
    prompt: 'Create one collectible pickup for this exact game. Instantly readable silhouette at small size, isolated subject, no text or numbers.'
  },
  interactable: {
    kind: 'prop', aspectRatio: '1:1',
    silhouette: 'clear affordance and distinct inactive/active states',
    artSpec: { canvas: [96, 96], pivot: 'bottom-center', frames: { idle: 2, active: 4 } },
    prompt: 'Create one interactable world object for this exact game, such as a gate, chest, shrine or switch. Clear affordance, isolated subject, no text.'
  },
  vfx: {
    kind: 'vfx', aspectRatio: '1:1',
    silhouette: 'clear shape, short readable timing and transparent edges',
    artSpec: { canvas: [96, 96], pivot: 'center', frames: { impact: 6 } },
    prompt: 'Create one combat or interaction effect for this exact game. One readable gameplay signal, isolated on a flat key background, no text.'
  },
  ui: {
    kind: 'ui', aspectRatio: '1:1',
    silhouette: 'recognizable at 24px with high contrast',
    artSpec: { canvas: [48, 48], pivot: 'center', frames: { idle: 1 } },
    prompt: 'Create one HUD or UI emblem for this exact game. Recognizable at small size, high contrast, no readable words, no watermark.'
  },
  weapon: {
    kind: 'prop', aspectRatio: '3:2',
    silhouette: 'distinct blade or haft, readable grip and contact edge',
    artSpec: { canvas: [128, 96], pivot: 'bottom-right', frames: { idle: 1, attack: 4 } },
    prompt: 'Create the primary weapon for this exact game as its own readable silhouette. Distinct grip and contact edge, isolated subject, no text.'
  }
});

function namedEnemySubjects(brief) {
  const text = String(brief || '');
  const named = [];
  const add = (id, label) => { if (!named.some(item => item.id === id)) named.push({ id, label }); };
  if (has(text, /skelett|skeleton|benrang/i)) add('skeleton', 'skeleton');
  if (has(text, /kultist|cultist|ockult/i)) add('cultist', 'cultist');
  if (has(text, /odjur|beast|varg|wolf/i)) add('beast', 'beast');
  if (has(text, /ande|wraith|spöke|ghost|specter/i)) add('wraith', 'wraith');
  if (has(text, /demon|djävul/i)) add('demon', 'demon');
  return named.slice(0, 4);
}

function briefSubject(brief, fallback) {
  const text = String(brief || '').replace(/\s+/g, ' ').trim();
  return text.length >= 12 ? text.slice(0, 160) : fallback;
}

function requirementEvidenceText(requirementContract) {
  if (!requirementContract || typeof requirementContract !== 'object' || Array.isArray(requirementContract)) return '';
  const parts = [];
  if (typeof requirementContract.intent === 'string') parts.push(requirementContract.intent);
  const design = requirementContract.gameDesign;
  if (design && typeof design === 'object') {
    for (const key of ['coreLoop', 'visualDirection']) {
      if (typeof design[key] === 'string') parts.push(design[key]);
    }
    for (const item of Array.isArray(design.constraints) ? design.constraints : []) {
      if (typeof item === 'string') parts.push(item);
    }
  }
  for (const objective of Array.isArray(requirementContract.objectives) ? requirementContract.objectives : []) {
    if (typeof objective?.sourceText === 'string') parts.push(objective.sourceText);
    if (typeof objective?.outcome === 'string') parts.push(objective.outcome);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function assessGameAssetDemandCompleteness(brief, requirementContract = null) {
  const missing = [];
  if (!requirementContract || requirementContract.schema !== 'nyaninja/game-requirement-contract/v1') {
    missing.push('requirement_contract_missing');
  } else if (requirementContract.gameDesign?.readiness && requirementContract.gameDesign.readiness !== 'ready') {
    missing.push('requirement_contract_not_ready');
  }
  const text = [brief, requirementEvidenceText(requirementContract)].filter(Boolean).join(' ');
  if (!has(text, /spel|game|playable|hero|hjälte|protagonist|player|spelare|crate|puzzle|craft|vehicle/i)) {
    missing.push('playable_subject_unspecified');
  }
  return {
    status: missing.length ? 'incomplete' : 'complete',
    missing,
    requirementDigest: typeof requirementContract?.digest === 'string' ? requirementContract.digest : null
  };
}

export function deriveGameAssetDemand(brief, { requirementContract = null } = {}) {
  const briefText = String(brief || '').replace(/\s+/g, ' ').trim();
  if (briefText.length < 12) throw new Error('GAME_ASSET_PLAN_BRIEF_INVALID');
  const text = [briefText, requirementEvidenceText(requirementContract)].filter(Boolean).join(' ');
  const playable = has(text, /spel|game|playable|hero|hjälte|protagonist|player|spelare/i);
  const combat = has(text, /fiende|fiender|enemy|enemies|monster|boss|strid|combat|attack|svärd|sword|loot/i);
  const topDown = has(text, /top[-\s]?down|isometr|ovanifrån|tile(?:set)?|rutnät|grid/i);
  const roles = [];
  const add = (role, extras = {}) => {
    const dna = ROLE_DNA[role] || ROLE_DNA.environment;
    roles.push({
      role: extras.role || role,
      kind: extras.kind || dna.kind,
      subject: extras.subject || role,
      silhouette: extras.silhouette || dna.silhouette,
      aspectRatio: extras.aspectRatio || dna.aspectRatio,
      artSpec: extras.artSpec || dna.artSpec,
      prompt: extras.prompt || dna.prompt
    });
  };
  if (playable || combat) add('hero', { subject: briefSubject(text, 'playable protagonist') });
  if (topDown) add('tileset', { subject: 'playfield floor for: ' + briefSubject(text, 'this game') });
  else add('environment', { subject: 'playfield for: ' + briefSubject(text, 'this game') });
  const namedEnemies = namedEnemySubjects(text);
  if (namedEnemies.length) {
    for (const enemy of namedEnemies) {
      add('enemy', {
        role: 'enemy-' + enemy.id,
        subject: enemy.label,
        prompt: ROLE_DNA.enemy.prompt + ' Subject: ' + enemy.label + '.'
      });
    }
  } else if (combat) {
    add('enemy', {
      role: 'enemy',
      subject: briefSubject(text, 'distinct enemy from this brief'),
      prompt: ROLE_DNA.enemy.prompt + ' Derive the enemy from this brief only: ' + briefSubject(text, 'this game') + '.'
    });
  }
  if (combat) add('vfx', { subject: 'gameplay effect for: ' + briefSubject(text, 'this game') });
  if (has(text, /boss/i)) add('boss', { subject: 'boss from: ' + briefSubject(text, 'this game') });
  if (has(text, /vapen|weapon|svärd|sword|yxa|axe|båge|bow|stav|staff/i)) {
    add('weapon', { subject: 'primary implement from: ' + briefSubject(text, 'this game') });
  }
  if (has(text, /landmark|altare|altar|tron|throne/i)) add('landmark', { subject: 'landmark from: ' + briefSubject(text, 'this game') });
  if (has(text, /loot|pickup|byte|skatt|treasure|nyckel|key|sigill|seal/i)) {
    add('pickup', { subject: 'collectible from: ' + briefSubject(text, 'this game') });
  }
  if (has(text, /port|gate|dörr|door|kista|chest|spak|lever|lås|lock/i)) {
    add('interactable', { subject: 'interactable from: ' + briefSubject(text, 'this game') });
  }
  add('ui', { subject: 'interface emblem for: ' + briefSubject(text, 'this game') });
  return roles;
}

function identity(gameId, role) {
  const key = digest(gameId + ':' + role);
  return {
    assetId: ('g-' + key.slice(0, 24)).slice(0, 64),
    gameObjectId: ('go-' + digest(gameId + ':obj:' + role).slice(0, 24)).slice(0, 64)
  };
}

function requiredAssets(gameId, demand, brief) {
  const root = 'public/assets/' + gameId;
  const briefNote = String(brief || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  return demand.map(item => {
    const ids = identity(gameId, item.role);
    return {
      assetId: ids.assetId,
      kind: item.kind,
      role: item.role,
      binding: { gameObjectId: ids.gameObjectId },
      pathBase: root + '/' + item.role,
      prompt: (item.prompt + ' Subject: ' + item.subject +
        '. Brief: ' + briefNote +
        '. Silhouette rule: ' + item.silhouette +
        '. Canvas ' + item.artSpec.canvas[0] + 'x' + item.artSpec.canvas[1] +
        ', pivot ' + item.artSpec.pivot +
        ', frames ' + Object.entries(item.artSpec.frames).map(([name, count]) => name + ':' + count).join(', ') +
        '.').slice(0, 1800),
      aspectRatio: item.aspectRatio,
      resolution: item.role === 'hero' || item.role === 'boss' ? '2k' : '1k',
      quality: 'medium',
      dna: { silhouette: item.silhouette, subject: item.subject, artSpec: item.artSpec }
    };
  });
}

function styleCompatible(asset, styleBible) {
  if (!styleBible?.styleId) return true;
  const assetStyle = asset?.styleId || asset?.styleBible?.styleId;
  return !assetStyle || assetStyle === styleBible.styleId;
}

function pathMatches(assetPath, pathBase) {
  return assetPath === pathBase ||
    assetPath === pathBase + '.png' || assetPath === pathBase + '.jpg' ||
    assetPath === pathBase + '.jpeg' || assetPath === pathBase + '.webp' ||
    assetPath === pathBase + '.avif' || assetPath === pathBase + '.cutout.png';
}

/**
 * Compile a brief into a bounded batch accepted by game_asset_generate_set.
 * Reuse requires exact planned identity, role, binding and hash. Leftover art
 * from another game stays unmatched.
 */
export function buildGameAssetPlan({
  brief, gameId, artDirection, styleBible, existingAssets = [], offset = 0, batchSize = 6,
  requirementContract = null
} = {}) {
  if (typeof brief !== 'string' || brief.trim().length < 12 || brief.length > 2000 ||
      typeof artDirection !== 'string' || artDirection.trim().length < 12 || artDirection.length > 1000 ||
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(batchSize) || batchSize < 2 || batchSize > 6) {
    throw new Error('GAME_ASSET_PLAN_INPUT_INVALID');
  }
  if (styleBible !== undefined && !validStyleBible(styleBible)) throw new Error('GAME_ASSET_PLAN_STYLE_BIBLE_INVALID');
  const resolvedGameId = typeof gameId === 'string' && ID.test(gameId) ? gameId : slug(brief.split(/\s+/).slice(0, 4).join(' '));
  if (!ID.test(resolvedGameId)) throw new Error('GAME_ASSET_PLAN_GAME_ID_INVALID');
  const demand = deriveGameAssetDemand(brief, { requirementContract });
  const completeness = assessGameAssetDemandCompleteness(brief, requirementContract);
  const required = requiredAssets(resolvedGameId, demand, brief);
  if (offset > required.length) throw new Error('GAME_ASSET_PLAN_OFFSET_INVALID');

  const inventory = Array.isArray(existingAssets) ? existingAssets.filter(asset => asset && asset.scope !== 'product') : [];
  const existingById = new Map(inventory.filter(asset => typeof asset.assetId === 'string').map(asset => [asset.assetId, asset]));
  const claimed = new Set();
  const selected = required.slice(offset, offset + batchSize);
  const assets = [], reused = [];
  for (const item of selected) {
    const match = existingById.get(item.assetId) ||
      inventory.find(asset => pathMatches(asset.path, item.pathBase));
    if (match) {
      if (match.assetId !== item.assetId || match.binding?.gameObjectId !== item.binding.gameObjectId ||
          match.role !== item.role || typeof match.sha256 !== 'string' || !HASH.test(match.sha256) ||
          !pathMatches(match.path, item.pathBase) || !styleCompatible(match, styleBible)) {
        throw new Error('GAME_ASSET_EXISTING_BINDING_CONFLICT');
      }
      claimed.add(match.assetId);
      reused.push({
        assetId: match.assetId, path: match.path, sha256: match.sha256,
        role: item.role, status: 'reused'
      });
    } else {
      const { dna, ...payload } = item;
      assets.push(payload);
    }
  }
  const unmatched = inventory
    .filter(asset => typeof asset.assetId === 'string' && !claimed.has(asset.assetId) &&
      !required.some(item => item.assetId === asset.assetId))
    .map(asset => ({
      assetId: asset.assetId, path: asset.path || null, role: asset.role || null,
      sha256: typeof asset.sha256 === 'string' ? asset.sha256 : null,
      status: 'unmatched',
      reason: 'identity_or_style_mismatch'
    }));
  const nextOffset = Math.min(required.length, offset + selected.length);
  const result = {
    schema: GAME_ASSET_PLAN_SCHEMA,
    status: assets.length === 0 ? 'reused' : assets.length === 1 ? 'single_asset' : 'batch_ready',
    gameId: resolvedGameId,
    brief: brief.trim(),
    completeness,
    artDirection: artDirection.trim(),
    styleBible: styleBible ? structuredClone(styleBible) : null,
    demand: required.map(item => ({
      role: item.role, kind: item.kind, assetId: item.assetId,
      gameObjectId: item.binding.gameObjectId, silhouette: item.dna.silhouette,
      subject: item.dna.subject, artSpec: item.dna.artSpec
    })),
    offset, nextOffset, totalRequired: required.length,
    remainingAfterBatch: required.length - nextOffset,
    reused,
    unmatched,
    assets,
    states: {
      planned: required.length,
      reused: reused.length,
      missing: required.length - inventory.filter(asset => required.some(item => item.assetId === asset.assetId)).length,
      generated: 'not_run',
      bound: 'not_run',
      loaded: 'not_run',
      used: 'not_run'
    }
  };
  if (assets.length >= 2) {
    result.assetSet = {
      artDirection: result.artDirection,
      ...(styleBible ? { styleBible: structuredClone(styleBible) } : {}),
      styleReference: 'none',
      negativeConstraints: 'No leftover characters or props from another game, no copyrighted characters or logos, no readable text, no watermark, no UI labels.',
      assets
    };
  } else if (assets.length === 1) {
    result.singleAsset = { ...assets[0], expectedSha256: null };
    result.nextAction = 'Use game_asset_generate for this one remaining asset; do not pad the set with duplicates.';
  } else {
    result.nextAction = 'All assets in this batch already exist with matching immutable identity and hash.';
  }
  return result;
}

export function createGameAssetPlanTool({
  projectCoordinator, projectId, getRunBudget = null, getRequirementContract = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId ||
      typeof projectCoordinator?.listProjectAssets !== 'function') {
    throw new Error('GAME_ASSET_PLAN_ADAPTERS_REQUIRED');
  }
  return {
    name: 'game_asset_plan',
    idempotency: 'per_call',
    description: 'Plan the visual roles this exact game brief and registered requirement contract need. Derive subjects from those sources; do not add genre fallback enemies, bosses, landmarks or world templates. Incomplete demand stays incomplete. Reads the existing project asset inventory, locked art bible when present, and remaining budget. Reuses only exact matching asset IDs, roles, bindings and hashes. Leftover art from another game stays unmatched. Returns the exact game_asset_generate_set batch. It does not generate images, spend budget, create a second asset store, or claim that assets were loaded or used.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: GAME_ASSET_PLAN_INPUT_SCHEMA,
    execute: async ({ brief, gameId, artDirection, styleBible, offset = 0, batchSize = 6 } = {}) => {
      const [assets, budget, runBudget, bibleFile, requirementContract] = await Promise.all([
        projectCoordinator.listProjectAssets({ projectId }),
        typeof projectCoordinator.getGameAssetBudget === 'function'
          ? projectCoordinator.getGameAssetBudget() : Promise.resolve(null),
        typeof getRunBudget === 'function' ? getRunBudget() : Promise.resolve(null),
        typeof projectCoordinator.readWorkspaceFile === 'function'
          ? projectCoordinator.readWorkspaceFile({ path: 'assets/art-bible.json', offset: 0, maxChars: 24000 }).catch(() => null)
          : Promise.resolve(null),
        typeof getRequirementContract === 'function' ? getRequirementContract() : Promise.resolve(null)
      ]);
      if (!Array.isArray(assets)) throw new Error('GAME_ASSET_INVENTORY_UNAVAILABLE');
      let lockedStyle = styleBible;
      if (!lockedStyle && bibleFile && typeof bibleFile.content === 'string' && bibleFile.nextOffset == null) {
        try {
          const parsed = JSON.parse(bibleFile.content);
          if (validStyleBible(parsed?.styleBible)) lockedStyle = parsed.styleBible;
          else if (validStyleBible(parsed)) lockedStyle = parsed;
        } catch { /* Unreadable art bible means none yet. */ }
      }
      if (!lockedStyle) throw new Error('GAME_ASSET_PLAN_STYLE_BIBLE_REQUIRED');
      const result = buildGameAssetPlan({
        brief, gameId, artDirection, styleBible: lockedStyle, existingAssets: assets, offset, batchSize,
        requirementContract
      });
      if (budget || runBudget) result.budget = { ...(budget ?? {}), ...(runBudget ?? {}) };
      return result;
    }
  };
}
