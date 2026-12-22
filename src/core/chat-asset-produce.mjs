/**
 * Produce one standalone animated GLB and store it in the existing project asset inventory.
 * Each change is a new asset id. The previous version stays readable.
 */
import { createHash } from 'node:crypto';
import { buildAsset, exportGlb } from '../assets/factory/asset-factory-core.js';
import { creatureGraphFromBrief, validateCreatureGraph } from './creature-graph.mjs';
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';
import { chatAssetIntent, chatAssetMessageContinuesMission } from './chat-asset-intent.mjs';
import { bindChatAssetToOpenGame } from './chat-asset-bind.mjs';

const ROLE_PREFIX = 'chat-asset:';

export function chatAssetFocusFromInventory(assets, message = '') {
  const rows = (Array.isArray(assets) ? assets : [])
    .filter(asset => asset && asset.contentType === 'model/gltf-binary')
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
  const named = typeof message === 'string' ? rows.find(asset => typeof asset.assetId === 'string' && message.includes(asset.assetId)) : null;
  return named || rows.find(asset => String(asset.role || '').startsWith(ROLE_PREFIX) || String(asset.assetId || '').startsWith('candidate-')) || null;
}

const PALETTE_KEYS = ['armor', 'cloth', 'skin', 'trim', 'glow'];

function hexSlot(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value).slice(1).toLowerCase() : '-';
}

function parseRole(role) {
  const parts = String(role || '').split(':');
  const palette = {};
  const named = parts.length >= 16;
  if (named) {
    PALETTE_KEYS.forEach((key, index) => {
      const slot = parts[10 + index];
      if (/^[0-9a-f]{6}$/i.test(slot || '')) palette[key] = '#' + slot.toLowerCase();
    });
  }
  return {
    version: Number(parts[2]) || 1,
    parentId: parts[3] && parts[3] !== '-' ? parts[3] : null,
    kind: parts[4] || 'humanoid',
    arms: Number(parts[5]) === 4 ? 4 : 2,
    tentacles: Number(parts[6]) || 0,
    height: Number(parts[7]) || 1.8,
    phase: Number(parts[8]) === 2 ? 2 : 1,
    motion: parts[9] === 'heavy' ? 'heavy' : 'normal',
    palette,
    name: (named ? parts.slice(15) : parts.slice(10)).join(':') || 'Asset'
  };
}

function roleFor(assetId, version, parentId, graph) {
  const palette = graph.recipe.palette || {};
  const prefix = 'chat-asset:' + assetId + ':' + version + ':' + (parentId || '-') + ':' + graph.recipe.kind + ':' + graph.recipe.arms + ':' + (graph.recipe.tentacles || 0) + ':' + graph.recipe.height + ':' + graph.phase + ':' + graph.motion + ':' + PALETTE_KEYS.map(key => hexSlot(palette[key])).join(':') + ':';
  return prefix + String(graph.name || 'Asset').slice(0, Math.max(0, 180 - prefix.length));
}

function slowClips(asset, factor) {
  for (const clip of asset.clips || []) {
    clip.duration *= factor;
    if (clip.times) for (let i = 0; i < clip.times.length; i++) clip.times[i] *= factor;
    if (clip.speed) clip.speed /= factor;
  }
}

function mirrorExtraArms(asset) {
  const joints = asset.rig?.joints || [];
  const index = name => joints.findIndex(joint => joint.name === name);
  for (const clip of asset.clips || []) {
    for (const [from, to] of [['LeftUpperArm', 'MidLeftUpperArm'], ['LeftLowerArm', 'MidLeftLowerArm'], ['RightUpperArm', 'MidRightUpperArm'], ['RightLowerArm', 'MidRightLowerArm']]) {
      const source = index(from), target = index(to);
      if (source < 0 || target < 0) continue;
      const src = clip.tracks.find(track => track.joint === source);
      const dst = clip.tracks.find(track => track.joint === target);
      if (src && dst) dst.rotations.set(src.rotations);
    }
  }
}

function crackArmor(asset) {
  for (const material of asset.materials || []) {
    if (!/armor|flesh|rust/i.test(material.name || '')) continue;
    material.color = material.color.map(channel => Math.max(0, channel * 0.72));
    material.roughness = Math.min(1, (material.roughness || 0.5) + 0.18);
  }
}

export async function produceChatAsset({
  message, assets, projectId, putProjectAsset,
  ownerGoal = '', files = [], readProjectAssetBytes, writeWorkspaceFile,
  action = null, requestedProject = null
} = {}) {
  const focus = chatAssetFocusFromInventory(assets, message);
  const classified = chatAssetIntent(message, { focus: Boolean(focus) });
  const intent = action
    ? { action, project: requestedProject ?? classified?.project ?? null, subject: classified?.subject }
    : classified;
  if (!intent) return null;
  // Implicit text classification is a legacy hint, never permission to generate
  // a recipe. Open-ended construction belongs to the Operator's capability path.
  if (!action && ['create', 'modify', 'unsupported'].includes(intent.action)) {
    return { handled: true, status: 'not_run', reason: 'GENERAL_CONSTRUCTION_REQUIRED',
      answer: 'Välj konstruktionsmetod utifrån hela uppdraget och tillgängliga kapaciteter. Ingen receptmodell har skapats.',
      chatAsset: null, continueMission: true };
  }
  if (classified?.action === 'unsupported' && (intent.action === 'create' || intent.action === 'modify')) {
    return {
      handled: true,
      status: 'completed_with_caveat',
      answer: 'Den inbyggda receptgeneratorn stöder inte detta objekt (' + classified.subject + '). Undersök andra tillgängliga konstruktionsmetoder. Inget har skapats.',
      chatAsset: null,
      continueMission: true
    };
  }
  if (['modify', 'save', 'compare', 'use'].includes(intent.action) && !focus) {
    return {
      handled: true,
      status: 'completed_with_caveat',
      answer: 'Ingen sparad modell finns att ändra eller binda. Inget har ändrats.',
      chatAsset: null,
      continueMission: false
    };
  }
  if (focus && !String(focus.role || '').startsWith(ROLE_PREFIX) && ['modify', 'save', 'compare', 'use'].includes(intent.action)) {
    return {
      handled: true,
      status: 'completed_with_caveat',
      answer: 'Den valda modellen är en fristående konstruktion. Inspektera dess exakta asset-ID och använd den generella konstruktions- och jämförelsevägen istället för att ersätta den med ett karaktärsrecept.',
      chatAsset: null,
      continueMission: true
    };
  }
  const continueIfDone = result => {
    if (!result?.handled) return result;
    const done = Boolean(result.bind) || result.status === 'completed';
    return { ...result, continueMission: result.continueMission === true || (done && chatAssetMessageContinuesMission(message)) };
  };
  if (intent.action === 'unsupported') {
    return continueIfDone({
      handled: true,
      status: 'completed_with_caveat',
      answer: 'Receptgeneratorn stöder inte detta objekt (' + intent.subject + '). Andra konstruktionsmetoder behöver undersökas. Inget har skapats.',
      chatAsset: null
    });
  }
  if (intent.action === 'save') {
    const meta = parseRole(focus.role);
    return continueIfDone({
      handled: true,
      status: 'completed',
      answer: meta.name + ' finns redan i projektets bibliotek som version ' + meta.version + '. Originalet är kvar.',
      chatAsset: publicAsset(focus, meta)
    });
  }
  if (intent.action === 'compare') {
    const meta = parseRole(focus.role);
    return continueIfDone({
      handled: true,
      status: 'completed',
      answer: 'Aktuell version är ' + meta.version + (meta.parentId ? '. Föregående version finns kvar som ' + meta.parentId + '.' : '. Det här är första versionen.'),
      chatAsset: publicAsset(focus, meta)
    });
  }
  if (intent.action === 'use') {
    const meta = parseRole(focus.role);
    const bound = await bindChatAssetToOpenGame({
      focus: { ...focus, projectId },
      meta,
      requestedProject: intent.project,
      ownerGoal,
      message,
      files,
      readProjectAssetBytes,
      putProjectAsset,
      writeWorkspaceFile
    });
    return continueIfDone({
      handled: true,
      status: bound.status,
      answer: bound.answer,
      chatAsset: bound.chatAsset ?? publicAsset(focus, meta),
      bind: bound.binding ?? null
    });
  }

  const previous = focus ? { ...parseRole(focus.role), recipe: null, category: focus.kind === 'enemy' ? 'boss' : 'character', name: parseRole(focus.role).name } : null;
  // Recipe is rebuilt from the new words plus the previous public graph when the owner is modifying.
  const graph = creatureGraphFromBrief(message, intent.action === 'modify' ? previousGraph(focus) : null);
  // A bounded recipe is not a valid substitute for requested unsupported anatomy.
  if (graph.unsupported.length) {
    return {
      handled: true,
      status: 'not_run',
      reason: 'FACTORY_CAPABILITY_MISMATCH',
      answer: 'Receptet kan inte uppfylla konstruktionen: ' + graph.unsupported.map(item => item.reason).join(' ') + ' Använd generell grafkonstruktion eller annan tillgänglig metod. Ingen ersättningsmodell har sparats.',
      unsupported: graph.unsupported,
      chatAsset: null,
      continueMission: true
    };
  }
  validateCreatureGraph(graph);
  const asset = buildAsset(graph.recipe);
  if (graph.motion === 'heavy') slowClips(asset, 1.35);
  if (graph.recipe.arms === 4) mirrorExtraArms(asset);
  if (graph.phase === 2) crackArmor(asset);
  const bytes = exportGlb(asset);
  const doctor = inspectChatAssetGlb(bytes, { category: graph.category });
  if (doctor.status !== 'passed') {
    return continueIfDone({
      handled: true,
      status: 'completed_with_caveat',
      answer: 'Modellen byggdes men klarade inte Asset Doctor (' + doctor.errors.join(', ') + '). Den sparades inte.',
      chatAsset: null
    });
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (intent.action === 'modify' && focus && sha256 === focus.sha256) {
    return {
      handled: true,
      status: 'completed_with_caveat',
      answer: 'Receptgeneratorn gav exakt samma modell. Undersök en annan konstruktionsmetod och verifiera en verklig förbättring innan en ny version sparas.',
      chatAsset: publicAsset(focus, parseRole(focus.role)),
      continueMission: true
    };
  }
  const version = intent.action === 'modify' && focus ? (parseRole(focus.role).version + 1) : 1;
  const parentId = intent.action === 'modify' && focus ? focus.assetId : null;
  const assetId = ('mdl-' + sha256.slice(0, 16)).slice(0, 64);
  const path = 'public/assets/models/' + assetId + '.glb';
  const saved = await putProjectAsset({
    projectId,
    scope: 'game',
    assetId,
    kind: graph.category === 'boss' ? 'enemy' : graph.category === 'enemy' ? 'enemy' : 'character',
    role: roleFor(assetId, version, parentId, graph),
    path,
    binding: { gameObjectId: assetId },
    contentType: 'model/gltf-binary',
    bytes,
    expectedSha256: null
  });
  const chatAsset = {
    assetId: saved.assetId,
    path: saved.path,
    sha256: saved.sha256,
    version,
    parentId,
    name: graph.name,
    category: graph.category,
    kind: graph.recipe.kind,
    clips: doctor.clips,
    triangles: doctor.triangles,
    joints: doctor.joints,
    doctor: doctor.status,
    phase: graph.phase,
    motion: graph.motion,
    arms: graph.recipe.arms,
    tentacles: graph.recipe.tentacles || 0,
    unsupported: graph.unsupported
  };
  const change = intent.action === 'modify' ? ' Jag gjorde en ny version. Den förra finns kvar.' : '';
  const limits = graph.unsupported.length ? ' ' + graph.unsupported.map(item => item.reason).join(' ') : '';
  return continueIfDone({
    handled: true,
    status: graph.unsupported.length ? 'completed_with_caveat' : 'completed',
    continueMission: graph.unsupported.length > 0,
    answer: 'Jag har tagit fram ' + graph.name + ', en procedurgenererad modell med rigg och animationer.' + change + limits + '\n\nDu kan rotera, zooma och byta animation i vyn. Säg vad som ska ändras härnäst.',
    chatAsset
  });
}

function previousGraph(focus) {
  const meta = parseRole(focus?.role);
  return {
    name: meta.name,
    category: focus?.kind === 'enemy' ? 'boss' : 'character',
    phase: meta.phase,
    motion: meta.motion,
    recipe: { kind: meta.kind, height: meta.height, arms: meta.arms, tentacles: meta.tentacles, seed: meta.name, palette: meta.palette }
  };
}

function publicAsset(focus, meta) {
  return {
    assetId: focus.assetId,
    path: focus.path,
    sha256: focus.sha256,
    version: meta.version,
    parentId: meta.parentId,
    name: meta.name,
    clips: [],
    doctor: null
  };
}
