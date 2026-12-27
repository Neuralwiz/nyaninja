/**
 * Bind observed scene objects to owner-requested structures and propose
 * targeted corrections. This is not a planner and does not mutate the scene.
 */
import { deriveStructuralRequirements } from './creative-identity.mjs';

const GEOMETRY_TYPES = new Set(['MESH', 'CURVE', 'META', 'SURFACE']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function geometryObjects(observation) {
  return (Array.isArray(observation?.objects) ? observation.objects : [])
    .filter(item => GEOMETRY_TYPES.has(item?.type) && item.hide !== true);
}

function objectStem(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function matchesPart(object, partName) {
  const stem = objectStem(object?.name);
  const part = objectStem(partName);
  return Boolean(part) && (stem === part || stem.startsWith(part) || stem.includes(part));
}

function extentOf(object) {
  const size = Array.isArray(object?.bounds?.size) ? object.bounds.size : null;
  if (size && size.every(value => Number.isFinite(value))) {
    return Math.max(Math.abs(size[0]), Math.abs(size[1]), Math.abs(size[2]));
  }
  const scale = Array.isArray(object?.scale) ? object.scale : [1, 1, 1];
  return Math.max(Math.abs(scale[0] ?? 1), Math.abs(scale[1] ?? 1), Math.abs(scale[2] ?? 1));
}

function axis(object, index) {
  if (Array.isArray(object?.worldLocation)) return Number(object.worldLocation[index] ?? 0);
  return Array.isArray(object?.location) ? Number(object.location[index] ?? 0) : 0;
}

function boneObjects(observation) {
  return (Array.isArray(observation?.objects) ? observation.objects : [])
    .filter(item => item?.type === 'ARMATURE')
    .flatMap(armature => (Array.isArray(armature.bones) ? armature.bones : []).map(bone => ({
      name: bone.name,
      type: 'BONE',
      parent: armature.name,
      location: Array.isArray(bone.worldTail) ? bone.worldTail : bone.tail,
      worldLocation: Array.isArray(bone.worldTail) ? bone.worldTail : bone.worldHead,
      scale: [1, 1, 1]
    })));
}

function emptyGeometry(object) {
  if (object?.type === 'BONE') return false;
  if (Number.isFinite(object?.vertices) && object.vertices < 1) return true;
  const size = Array.isArray(object?.bounds?.size) ? object.bounds.size : null;
  return Boolean(size) && size.every(value => Number.isFinite(value) && Math.abs(value) < 0.001);
}

function bindPart(part, objects, bones = []) {
  const meshMatches = objects.filter(object => matchesPart(object, part.name));
  const matches = meshMatches.length ? meshMatches : bones.filter(bone => matchesPart(bone, part.name));
  const solid = matches.filter(item => !emptyGeometry(item));
  const required = Number.isSafeInteger(part.count) && part.count > 0 ? part.count : 1;
  return Object.freeze({
    part: part.name,
    required,
    observed: solid.length,
    objects: Object.freeze(solid.map(item => item.name)),
    empty: Object.freeze(matches.filter(emptyGeometry).map(item => item.name)),
    satisfied: solid.length >= required
  });
}

export function verifyStructuralRequirements({
  requirements = '',
  observation = null
} = {}) {
  const structural = deriveStructuralRequirements(requirements);
  if (!structural.parts.length && !structural.constraints.length) {
    return Object.freeze({
      schema: 'nyaninja/creative-structural-verification/v1',
      status: 'not_run',
      reason: 'NO_STRUCTURAL_REQUIREMENTS',
      structural,
      bindings: Object.freeze([]),
      missing: Object.freeze([]),
      unsatisfied: Object.freeze([]),
      preservedObjects: Object.freeze([]),
      visualQuality: 'not_run'
    });
  }
  if (!isRecord(observation) || !Array.isArray(observation.objects)) {
    return Object.freeze({
      schema: 'nyaninja/creative-structural-verification/v1',
      status: 'not_run',
      reason: 'SCENE_NOT_OBSERVED',
      structural,
      bindings: Object.freeze([]),
      missing: Object.freeze(structural.parts.map(part => part.name)),
      unsatisfied: Object.freeze([]),
      preservedObjects: Object.freeze([]),
      visualQuality: 'not_run'
    });
  }
  const objects = geometryObjects(observation);
  const bones = boneObjects(observation);
  const bindings = structural.parts.map(part => bindPart(part, objects, bones));
  const byPart = new Map(bindings.map(item => [item.part, item]));
  const missing = bindings.filter(item => item.observed === 0 && item.empty.length === 0).map(item => item.part);
  const unsatisfied = [];
  for (const binding of bindings) {
    if (binding.empty.length) {
      unsatisfied.push(Object.freeze({
        kind: 'empty_geometry',
        part: binding.part,
        objects: binding.empty
      }));
    }
    if (binding.observed > 0 && !binding.satisfied) {
      unsatisfied.push(Object.freeze({
        kind: 'count',
        part: binding.part,
        required: binding.required,
        observed: binding.observed
      }));
    }
  }
  const objectsFor = name => {
    const binding = byPart.get(name);
    const bound = [...objects, ...bones].filter(object => binding?.objects.includes(object.name));
    if (bound.length) return bound;
    const meshes = objects.filter(object => matchesPart(object, name));
    return meshes.length ? meshes : bones.filter(bone => matchesPart(bone, name));
  };
  for (const constraint of structural.constraints) {
    const subjects = objectsFor(constraint.subject);
    const targets = constraint.object ? objectsFor(constraint.object) : [];
    if (!subjects.length || (constraint.object && !targets.length)) {
      unsatisfied.push(Object.freeze({
        kind: constraint.kind,
        subject: constraint.subject,
        relation: constraint.relation,
        object: constraint.object,
        reason: 'STRUCTURE_UNBOUND'
      }));
      continue;
    }
    if (constraint.kind === 'elevation') {
      for (const subject of subjects) {
        for (const object of targets) {
          const delta = axis(subject, 2) - axis(object, 2);
          const ok = constraint.relation === 'above' ? delta > 0.02 : delta < -0.02;
          if (!ok) {
            unsatisfied.push(Object.freeze({
              kind: 'elevation',
              subject: constraint.subject,
              instance: subject.name,
              relation: constraint.relation,
              object: constraint.object,
              observedSubjectZ: axis(subject, 2),
              observedObjectZ: axis(object, 2)
            }));
          }
        }
      }
    } else if (constraint.kind === 'laterality') {
      for (const subject of subjects) {
        const others = objects.filter(item => item.name !== subject.name);
        const reference = others.length
          ? others.reduce((sum, item) => sum + axis(item, 0), 0) / others.length
          : 0;
        const ok = constraint.relation === 'left' ? axis(subject, 0) < reference - 0.02 : axis(subject, 0) > reference + 0.02;
        if (!ok) {
          unsatisfied.push(Object.freeze({
            kind: 'laterality',
            subject: constraint.subject,
            instance: subject.name,
            relation: constraint.relation,
            observedX: axis(subject, 0),
            referenceX: Number(reference.toFixed(4))
          }));
        }
      }
    } else if (constraint.kind === 'extent') {
      for (const subject of subjects) {
        for (const object of targets) {
          if (!(extentOf(subject) > extentOf(object) + 0.02)) {
            unsatisfied.push(Object.freeze({
              kind: 'extent',
              subject: constraint.subject,
              instance: subject.name,
              relation: constraint.relation,
              object: constraint.object,
              observedSubjectExtent: extentOf(subject),
              observedObjectExtent: extentOf(object)
            }));
          }
        }
      }
    }
  }
  const armatures = (observation.objects ?? []).filter(item => item?.type === 'ARMATURE');
  const armatureNames = new Set(armatures.map(item => item.name));
  const boundToRig = object => typeof object?.parent === 'string' && armatureNames.has(object.parent);
  if (structural.articulations.length || structural.motions.length) {
    if (!armatures.length) {
      unsatisfied.push(Object.freeze({ kind: 'articulation', reason: 'ARMATURE_MISSING' }));
    } else {
      const subjects = [...new Set([
        ...structural.articulations,
        ...structural.motions.map(item => item.subject).filter(Boolean)
      ])];
      for (const subject of subjects) {
        const matches = objectsFor(subject);
        if (!matches.length || matches.some(object => object.type !== 'BONE' && !boundToRig(object))) {
          unsatisfied.push(Object.freeze({
            kind: 'articulation',
            subject,
            reason: matches.length ? 'SUBJECT_NOT_BOUND_TO_ARMATURE' : 'STRUCTURE_UNBOUND'
          }));
        }
      }
    }
  }
  if (structural.motions.length) {
    const actions = Array.isArray(observation.actions) ? observation.actions : [];
    if (!actions.length) {
      unsatisfied.push(Object.freeze({ kind: 'motion', reason: 'ACTION_MISSING' }));
    } else {
      for (const motion of structural.motions) {
        const subject = objectStem(motion.subject);
        const bound = actions.some(action => (Array.isArray(action.channels) ? action.channels : [])
          .some(channel => objectStem(channel?.dataPath).includes(subject)));
        if (!subject || !bound) {
          unsatisfied.push(Object.freeze({
            kind: 'motion',
            subject: motion.subject ?? null,
            reason: 'MOTION_NOT_BOUND_TO_SUBJECT'
          }));
        }
      }
    }
  }
  const satisfiedBindings = bindings.filter(item => item.satisfied);
  const preservedObjects = satisfiedBindings.flatMap(item => item.objects);
  const status = missing.length === 0 && unsatisfied.length === 0 ? 'passed' : 'failed';
  return Object.freeze({
    schema: 'nyaninja/creative-structural-verification/v1',
    status,
    reason: status === 'passed' ? 'STRUCTURES_SATISFIED' : 'STRUCTURES_UNSATISFIED',
    sceneDigest: observation.sceneDigest ?? null,
    structural,
    bindings: Object.freeze(bindings),
    missing: Object.freeze(missing),
    unsatisfied: Object.freeze(unsatisfied),
    preservedObjects: Object.freeze([...new Set(preservedObjects)].slice(0, 24)),
    visualQuality: 'not_run'
  });
}

function displayName(part, index, count) {
  const stem = part.replace(/(^|_)([a-z])/g, (_, prefix, letter) => prefix + letter.toUpperCase());
  if (count > 1) return stem + String.fromCharCode(65 + index);
  return stem;
}

function defaultLocation(part, structural, index, count) {
  const laterality = structural.constraints.find(item => item.kind === 'laterality' && item.subject === part.name);
  const elevation = structural.constraints.find(item => item.kind === 'elevation' && (item.subject === part.name || item.object === part.name));
  const x = laterality?.relation === 'left' ? -0.45 : laterality?.relation === 'right' ? 0.45 : (index - (count - 1) / 2) * 0.18;
  let z = 0.4;
  if (elevation?.subject === part.name && elevation.relation === 'above') z = 0.95;
  if (elevation?.subject === part.name && elevation.relation === 'below') z = 0.12;
  if (elevation?.object === part.name && elevation.relation === 'below') z = 0.7;
  if (part.elevation === 'below') z = 0.12;
  if (part.elevation === 'above') z = 0.9;
  return [Number(x.toFixed(3)), 0, Number(z.toFixed(3))];
}

export function proposeStructuralCorrections({
  verification = null,
  observation = null,
  algorithms = []
} = {}) {
  if (!verification || verification.status === 'not_run' || verification.status === 'passed') {
    return Object.freeze({
      schema: 'nyaninja/creative-structural-repair/v1',
      regenerateEntireAsset: false,
      preserveUnaffected: true,
      operations: Object.freeze([]),
      preservedObjects: Object.freeze(verification?.preservedObjects ?? [])
    });
  }
  const structural = verification.structural;
  const selected = Array.isArray(algorithms) ? algorithms : [];
  const operations = [];
  const algorithmFor = partName => selected.find(item => item.part === partName)?.operation ?? 'add_primitive';
  for (const binding of verification.bindings) {
    const part = structural.parts.find(item => item.name === binding.part);
    if (!part) continue;
    const required = binding.required;
    const start = binding.empty.length ? binding.observed + binding.empty.length : binding.observed;
    for (let index = start; index < required; index += 1) {
      const op = algorithmFor(part.name);
      const name = displayName(part.name, index, required);
      const location = defaultLocation(part, structural, index, required);
      if (op === 'add_metaball') {
        operations.push({ op, args: { name, location, radius: 0.45 } });
      } else if (op === 'add_curve') {
        operations.push({ op, args: { name, location } });
      } else {
        const extent = structural.constraints.some(item => item.kind === 'extent' && item.subject === part.name);
        operations.push({
          op: 'add_primitive',
          args: {
            kind: part.modifiers.includes('triangular') ? 'cone' : 'cube',
            name,
            location,
            scale: extent ? [0.9, 0.12, 0.12] : [0.28, 0.22, 0.18]
          }
        });
      }
    }
  }
  const objects = geometryObjects(observation);
  for (const defect of verification.unsatisfied) {
    if (defect.kind === 'elevation' && defect.subject && defect.object) {
      const subject = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, defect.subject));
      const object = objects.find(item => matchesPart(item, defect.object));
      if (subject && object) {
        const targetZ = defect.relation === 'above' ? axis(object, 2) + 0.35 : axis(object, 2) - 0.35;
        operations.push({
          op: 'transform',
          args: { name: subject.name, location: [axis(subject, 0), axis(subject, 1), Number(targetZ.toFixed(3))] }
        });
      }
    }
    if (defect.kind === 'laterality' && defect.subject) {
      const subject = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, defect.subject));
      if (subject) {
        const x = defect.relation === 'left' ? Math.min(axis(subject, 0), -0.4) - 0.05 : Math.max(axis(subject, 0), 0.4) + 0.05;
        operations.push({
          op: 'transform',
          args: { name: subject.name, location: [Number(x.toFixed(3)), axis(subject, 1), axis(subject, 2)] }
        });
      }
    }
    if (defect.kind === 'extent' && defect.subject) {
      const subject = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, defect.subject));
      if (subject) {
        const scale = Array.isArray(subject.scale) ? subject.scale : [1, 1, 1];
        operations.push({
          op: 'transform',
          args: { name: subject.name, scale: [Number((Math.abs(scale[0]) * 1.4).toFixed(3)), scale[1], scale[2]] }
        });
      }
    }
  }
  return Object.freeze({
    schema: 'nyaninja/creative-structural-repair/v1',
    regenerateEntireAsset: false,
    preserveUnaffected: true,
    operations: Object.freeze(operations.slice(0, 8)),
    preservedObjects: Object.freeze(verification.preservedObjects ?? [])
  });
}
