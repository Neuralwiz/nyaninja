/**
 * Creative memory projection over Asset DNA, receipts and Skill Engine candidates.
 * Not a second memory store. Geometry, material, rig or animation changes
 * invalidate only the knowledge bound to those domains.
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const CREATIVE_MEMORY_SCHEMA = 'nyaninja/creative-memory/v1';

const DOMAINS = ['geometry', 'uv', 'materials', 'rig', 'animation', 'placement', 'presentation'];
const valid = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);

function names(objects, type) {
  return (Array.isArray(objects) ? objects : [])
    .filter(item => item?.type === type)
    .map(item => item.name)
    .filter(Boolean)
    .slice(0, 32);
}

export function projectCreativeMemory({
  identity = null,
  observation = null,
  visual = null,
  animation = null,
  workspaceRevision = null,
  previous = null
} = {}) {
  const objects = Array.isArray(observation?.objects) ? observation.objects : [];
  const meshes = objects.filter(item => item?.type === 'MESH');
  const current = {
    schema: CREATIVE_MEMORY_SCHEMA,
    workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
    sceneDigest: observation?.sceneDigest ?? identity?.digest ?? null,
    identityDigest: identity?.digest ?? null,
    domainDigests: observation?.domainDigests ? Object.freeze(Object.fromEntries(
      DOMAINS.map(key => [key, valid(observation.domainDigests[key]) ? observation.domainDigests[key] : null])
    )) : null,
    incompleteDomains: Object.freeze(DOMAINS.filter(key => Array.isArray(observation?.incompleteDomains) &&
      observation.incompleteDomains.includes(key))),
    geometry: Object.freeze(names(objects, 'MESH')),
    materials: Object.freeze([...new Set(meshes.flatMap(item => Array.isArray(item.materials) ? item.materials : []))].slice(0, 32)),
    rig: Object.freeze(names(objects, 'ARMATURE')),
    animation: Object.freeze((Array.isArray(observation?.actions) ? observation.actions : []).map(item => item.name).slice(0, 16)),
    observations: visual?.status ?? 'not_run',
    animationObservation: animation?.status ?? 'not_run',
    visualQuality: 'not_run',
    grantsPermission: false
  };
  if (current.domainDigests || previous?.domainDigests) {
    const baseline = previous?.schema === CREATIVE_MEMORY_SCHEMA ? previous : null;
    const invalidated = [];
    const preserved = [];
    for (const key of DOMAINS) {
      const hash = current.domainDigests?.[key];
      if (!hash || current.incompleteDomains.includes(key) || baseline?.incompleteDomains?.includes(key) ||
          (baseline && baseline.domainDigests?.[key] !== hash)) invalidated.push(key);
      else if (baseline) preserved.push(key);
    }
    if (invalidated.length || (baseline && (!valid(current.sceneDigest) || current.sceneDigest !== baseline.sceneDigest))) {
      invalidated.push('observations');
    }
    if (invalidated.some(key => ['geometry', 'rig', 'animation', 'placement'].includes(key))) {
      invalidated.push('animationObservation');
    }
    if (baseline?.identityDigest && current.identityDigest) {
      (baseline.identityDigest === current.identityDigest ? preserved : invalidated).push('identity');
    }
    return Object.freeze({ ...current, comparison: baseline ? 'compared' : 'no_baseline',
      invalidated: Object.freeze(invalidated), preserved: Object.freeze(preserved) });
  }
  if (!isRecord(previous) || previous.schema !== CREATIVE_MEMORY_SCHEMA) {
    return Object.freeze({ ...current, invalidated: Object.freeze([]), preserved: Object.freeze(['identity', 'geometry', 'materials', 'rig', 'animation']) });
  }
  const invalidated = [];
  const preserved = [];
  const changed = (left, right) => JSON.stringify(left ?? null) !== JSON.stringify(right ?? null);
  if (changed(previous.geometry, current.geometry) || previous.sceneDigest !== current.sceneDigest) invalidated.push('geometry', 'observations');
  else preserved.push('geometry');
  if (changed(previous.materials, current.materials)) invalidated.push('materials');
  else preserved.push('materials');
  if (changed(previous.rig, current.rig)) invalidated.push('rig');
  else preserved.push('rig');
  if (changed(previous.animation, current.animation)) invalidated.push('animation');
  else preserved.push('animation');
  if (previous.identityDigest && current.identityDigest && previous.identityDigest === current.identityDigest) preserved.push('identity');
  else if (previous.identityDigest !== current.identityDigest) invalidated.push('identity');
  return Object.freeze({
    ...current,
    invalidated: Object.freeze([...new Set(invalidated)]),
    preserved: Object.freeze([...new Set(preserved)])
  });
}

export function reuseVerifiedCreativeTechnique(technique, memory) {
  if (!isRecord(technique) || technique.grantsPermission === true) {
    return Object.freeze({ reusable: false, reason: 'TECHNIQUE_UNTRUSTED', grantsPermission: false });
  }
  if (!isRecord(memory) || memory.schema !== CREATIVE_MEMORY_SCHEMA) {
    return Object.freeze({ reusable: false, reason: 'CREATIVE_MEMORY_MISSING', grantsPermission: false });
  }
  const kind = String(technique.scope ?? technique.operationId ?? '');
  if (kind.includes('material') && (memory.invalidated?.includes('materials') || memory.invalidated?.includes('uv'))) {
    return Object.freeze({ reusable: false, reason: 'MATERIAL_IDENTITY_CHANGED', grantsPermission: false, reverify: true });
  }
  if ((kind.includes('rig') || kind.includes('animation')) &&
      (memory.invalidated?.includes('rig') || memory.invalidated?.includes('animation') || memory.invalidated?.includes('geometry'))) {
    return Object.freeze({ reusable: false, reason: 'RIG_OR_ANIMATION_CHANGED', grantsPermission: false, reverify: true });
  }
  if (memory.invalidated?.includes('geometry') && kind.includes('organic')) {
    return Object.freeze({ reusable: false, reason: 'GEOMETRY_CHANGED', grantsPermission: false, reverify: true });
  }
  return Object.freeze({
    reusable: true,
    reason: 'TECHNIQUE_STILL_APPLICABLE',
    grantsPermission: false,
    inheritsVerification: false,
    creativeOutcome: null,
    reverify: true
  });
}
