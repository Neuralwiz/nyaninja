/**
 * Bind observed scene objects to owner-requested structures and propose
 * targeted corrections. This is not a planner and does not mutate the scene.
 * Name matches are identity hints. Physical claims require measured geometry.
 */
import { deriveStructuralRequirements } from './creative-identity.mjs';

const GEOMETRY_TYPES = new Set(['MESH', 'CURVE', 'META', 'SURFACE']);
const KNOWN_CONSTRAINTS = new Set(['elevation', 'laterality', 'extent', 'ground_contact', 'non_penetration', 'connected']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function geometryObjects(observation) {
  return (Array.isArray(observation?.objects) ? observation.objects : [])
    .filter(item => GEOMETRY_TYPES.has(item?.type) && item.hide !== true);
}

function objectStem(name) {
  return String(name ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function matchesPart(object, part) {
  const aliases = [part?.name, part?.id, ...(part?.aliases ?? [])].map(objectStem).filter(Boolean);
  const semantic = objectStem(object?.semanticId ?? object?.identity ?? '');
  if (semantic && aliases.includes(semantic)) return true;
  const stem = objectStem(object?.name);
  return aliases.some(alias => stem === alias || (stem.startsWith(alias) && stem.length <= alias.length + 2));
}

function extentOf(object) {
  const size = Array.isArray(object?.bounds?.size) ? object.bounds.size : null;
  if (size && size.every(value => Number.isFinite(value))) {
    return Math.max(Math.abs(size[0]), Math.abs(size[1]), Math.abs(size[2]));
  }
  return null;
}

function worldPoint(object) {
  if (Array.isArray(object?.bounds?.min) && Array.isArray(object?.bounds?.max)) {
    return [
      (object.bounds.min[0] + object.bounds.max[0]) / 2,
      (object.bounds.min[1] + object.bounds.max[1]) / 2,
      (object.bounds.min[2] + object.bounds.max[2]) / 2
    ];
  }
  if (Array.isArray(object?.worldLocation) && object.worldLocation.length >= 3) return object.worldLocation;
  if (Array.isArray(object?.location) && object.location.length >= 3) return object.location;
  return null;
}

function axis(object, index) {
  const point = worldPoint(object);
  return point ? Number(point[index] ?? 0) : null;
}

function emptyGeometry(object) {
  if (Number.isFinite(object?.vertices) && object.vertices < 1) return true;
  const size = Array.isArray(object?.bounds?.size) ? object.bounds.size : null;
  return Boolean(size) && size.every(value => Number.isFinite(value) && Math.abs(value) < 0.001);
}

function bindPart(part, objects) {
  const matches = objects.filter(object => matchesPart(object, part));
  const solid = matches.filter(item => !emptyGeometry(item));
  const required = Number.isSafeInteger(part.count) && part.count > 0 ? part.count : 1;
  const exact = part.countMode === 'exact' && Number.isSafeInteger(part.count);
  return Object.freeze({
    part: part.name,
    required,
    countMode: exact ? 'exact' : 'minimum',
    observed: solid.length,
    objects: Object.freeze(solid.map(item => item.name)),
    empty: Object.freeze(matches.filter(emptyGeometry).map(item => item.name)),
    satisfied: exact ? solid.length === required : solid.length >= required,
    identitySource: solid.some(item => item.semanticId) ? 'semantic' : 'name_hint'
  });
}

function measurementFor(observation, kind, subject, object) {
  const rows = Array.isArray(observation?.geometryMeasurements?.pairs) ? observation.geometryMeasurements.pairs : [];
  return rows.find(row => row?.kind === kind &&
    (!subject || objectStem(row.subject) === objectStem(subject) || objectStem(row.a) === objectStem(subject)) &&
    (!object || objectStem(row.object) === objectStem(object) || objectStem(row.b) === objectStem(object))) ?? null;
}

export function verifyStructuralRequirements({
  requirements = '',
  observation = null,
  glbSha256 = null,
  workspaceRevision = null,
  missionId = null
} = {}) {
  const structural = deriveStructuralRequirements(requirements);
  const requirementsDigest = null;
  if (!structural.parts.length && !structural.constraints.length && !(structural.unresolved ?? []).length && !structural.motions.length) {
    return Object.freeze({
      schema: 'nyaninja/creative-structural-verification/v1',
      status: 'not_run',
      reason: 'NO_STRUCTURAL_REQUIREMENTS',
      structural,
      bindings: Object.freeze([]),
      missing: Object.freeze([]),
      unsatisfied: Object.freeze([]),
      unsupported: Object.freeze([]),
      preservedObjects: Object.freeze([]),
      visualQuality: 'not_run',
      glbSha256,
      workspaceRevision,
      missionId,
      requirementsDigest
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
      unsupported: Object.freeze([]),
      preservedObjects: Object.freeze([]),
      visualQuality: 'not_run',
      sceneDigest: null,
      glbSha256,
      workspaceRevision,
      missionId
    });
  }
  const objects = geometryObjects(observation);
  const bindings = structural.parts.map(part => bindPart(part, objects));
  const byPart = new Map(bindings.map(item => [item.part, item]));
  const missing = bindings.filter(item => item.observed === 0 && item.empty.length === 0).map(item => item.part);
  const unsatisfied = [];
  const unsupported = [];
  const unchecked = [];
  for (const binding of bindings) {
    if (binding.empty.length) {
      unsatisfied.push(Object.freeze({ kind: 'empty_geometry', part: binding.part, objects: binding.empty }));
    }
    if (binding.observed > 0 && !binding.satisfied) {
      unsatisfied.push(Object.freeze({
        kind: 'count',
        part: binding.part,
        required: binding.required,
        observed: binding.observed,
        countMode: binding.countMode
      }));
    }
  }
  const objectsFor = name => {
    const part = structural.parts.find(item => item.name === name) ?? { name, aliases: [name] };
    const binding = byPart.get(name);
    const bound = objects.filter(object => binding?.objects.includes(object.name));
    if (bound.length) return bound;
    return objects.filter(object => matchesPart(object, part));
  };
  for (const constraint of structural.constraints) {
    if (!KNOWN_CONSTRAINTS.has(constraint.kind)) {
      unsupported.push(Object.freeze({ kind: constraint.kind ?? 'unknown', reason: 'UNSUPPORTED_CONSTRAINT' }));
      continue;
    }
    const subjects = objectsFor(constraint.subject);
    const targets = constraint.object && constraint.object !== 'ground' ? objectsFor(constraint.object) : [];
    if (!subjects.length || (constraint.object && constraint.object !== 'ground' && !targets.length)) {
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
          const subjectZ = axis(subject, 2);
          const objectZ = axis(object, 2);
          if (subjectZ == null || objectZ == null) {
            unchecked.push(Object.freeze({ kind: 'elevation', reason: 'WORLD_SURFACE_UNOBSERVED', instance: subject.name }));
            continue;
          }
          const delta = subjectZ - objectZ;
          const ok = constraint.relation === 'above' ? delta > 0.02 : delta < -0.02;
          if (!ok) {
            unsatisfied.push(Object.freeze({
              kind: 'elevation',
              subject: constraint.subject,
              instance: subject.name,
              relation: constraint.relation,
              object: constraint.object,
              observedSubjectZ: subjectZ,
              observedObjectZ: objectZ,
              measurement: subject.bounds && object.bounds ? 'bounds_center' : 'world_origin'
            }));
          }
        }
      }
    } else if (constraint.kind === 'laterality') {
      for (const subject of subjects) {
        const others = objects.filter(item => item.name !== subject.name);
        const reference = others.length
          ? others.reduce((sum, item) => sum + (axis(item, 0) ?? 0), 0) / others.length
          : 0;
        const x = axis(subject, 0);
        if (x == null) {
          unchecked.push(Object.freeze({ kind: 'laterality', reason: 'WORLD_SURFACE_UNOBSERVED', instance: subject.name }));
          continue;
        }
        const ok = constraint.relation === 'left' ? x < reference - 0.02 : x > reference + 0.02;
        if (!ok) {
          unsatisfied.push(Object.freeze({
            kind: 'laterality',
            subject: constraint.subject,
            instance: subject.name,
            relation: constraint.relation,
            observedX: x,
            referenceX: Number(reference.toFixed(4))
          }));
        }
      }
    } else if (constraint.kind === 'extent') {
      for (const subject of subjects) {
        for (const object of targets) {
          const subjectExtent = extentOf(subject);
          const objectExtent = extentOf(object);
          if (subjectExtent == null || objectExtent == null) {
            unchecked.push(Object.freeze({ kind: 'extent', reason: 'BOUNDS_UNOBSERVED' }));
            continue;
          }
          if (!(subjectExtent > objectExtent + 0.02)) {
            unsatisfied.push(Object.freeze({
              kind: 'extent',
              subject: constraint.subject,
              instance: subject.name,
              relation: constraint.relation,
              object: constraint.object,
              observedSubjectExtent: subjectExtent,
              observedObjectExtent: objectExtent
            }));
          }
        }
      }
    } else if (constraint.kind === 'ground_contact') {
      for (const subject of subjects) {
        const measured = measurementFor(observation, 'ground_contact', subject.name, 'ground');
        if (!measured) {
          unchecked.push(Object.freeze({ kind: 'ground_contact', instance: subject.name, reason: 'MESH_CONTACT_UNMEASURED' }));
          continue;
        }
        if (measured.contact !== true) {
          unsatisfied.push(Object.freeze({
            kind: 'ground_contact',
            subject: constraint.subject,
            instance: subject.name,
            gap: measured.gap ?? null
          }));
        }
      }
    } else if (constraint.kind === 'non_penetration') {
      for (const subject of subjects) {
        for (const object of targets) {
          const measured = measurementFor(observation, 'non_penetration', subject.name, object.name);
          if (!measured) {
            unchecked.push(Object.freeze({
              kind: 'non_penetration',
              instance: subject.name,
              object: object.name,
              reason: 'MESH_SEPARATION_UNMEASURED'
            }));
            continue;
          }
          if (measured.penetrating === true) {
            unsatisfied.push(Object.freeze({
              kind: 'non_penetration',
              subject: constraint.subject,
              instance: subject.name,
              object: object.name,
              depth: measured.depth ?? null
            }));
          }
        }
      }
    } else if (constraint.kind === 'connected') {
      const measured = observation.geometryMeasurements?.connected;
      if (!measured || measured.status !== 'measured') {
        unchecked.push(Object.freeze({ kind: 'connected', reason: 'MESH_CONNECTIVITY_UNMEASURED' }));
      } else if (measured.connected !== true) {
        unsatisfied.push(Object.freeze({ kind: 'connected', reason: 'PARTS_NOT_IN_CONTACT', gaps: measured.gaps ?? [] }));
      }
    }
  }
  if ((structural.unresolved ?? []).length) {
    unchecked.push(Object.freeze({ kind: 'unresolved', clauses: structural.unresolved, reason: 'REQUIREMENT_UNPARSED' }));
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
        if (!matches.length || matches.some(object => !boundToRig(object))) {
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
    const motion = observation.motionMeasurement;
    if (!motion || motion.status !== 'measured') {
      unchecked.push(Object.freeze({ kind: 'motion', reason: 'MOTION_NOT_MEASURED' }));
    } else if (!(motion.displaced === true)) {
      unsatisfied.push(Object.freeze({ kind: 'motion', reason: 'MOTION_STATIC' }));
    }
  }
  const satisfiedBindings = bindings.filter(item => item.satisfied);
  const preservedObjects = satisfiedBindings.flatMap(item => item.objects);
  let status = 'passed';
  let reason = 'STRUCTURES_SATISFIED';
  if (missing.length || unsatisfied.length) {
    status = 'failed';
    reason = 'STRUCTURES_UNSATISFIED';
  } else if (unsupported.length) {
    status = 'unsupported';
    reason = 'UNSUPPORTED_CONSTRAINT';
  } else if (unchecked.length) {
    status = 'not_run';
    reason = unchecked[0].reason;
  }
  if (typeof glbSha256 === 'string' && observation.glbSha256 && observation.glbSha256 !== glbSha256) {
    status = 'not_run';
    reason = 'STALE_GLB_EVIDENCE';
  }
  return Object.freeze({
    schema: 'nyaninja/creative-structural-verification/v1',
    status,
    reason,
    sceneDigest: observation.sceneDigest ?? null,
    structural,
    bindings: Object.freeze(bindings),
    missing: Object.freeze(missing),
    unsatisfied: Object.freeze(unsatisfied),
    unsupported: Object.freeze(unsupported),
    unchecked: Object.freeze(unchecked),
    preservedObjects: Object.freeze([...new Set(preservedObjects)].slice(0, 24)),
    visualQuality: 'not_run',
    glbSha256: glbSha256 ?? observation.glbSha256 ?? null,
    workspaceRevision: workspaceRevision ?? observation.workspaceRevision ?? null,
    missionId: missionId ?? null
  });
}

function displayName(part, index, count) {
  const stem = String(part).replace(/(^|_)(\p{L})/gu, (_, prefix, letter) => prefix + letter.toUpperCase());
  if (count > 1) return stem + String.fromCharCode(65 + index);
  return stem;
}

function observedAnchor(observation, structural, partName) {
  const objects = geometryObjects(observation);
  const related = structural.constraints.find(item => item.subject === partName || item.object === partName);
  const anchorName = related?.subject === partName ? related.object : related?.subject;
  const anchor = objects.find(object => matchesPart(object, structural.parts.find(part => part.name === anchorName) ?? { name: anchorName }));
  if (anchor?.bounds?.min && anchor?.bounds?.max) {
    const z = related?.relation === 'below' || related?.kind === 'elevation' && related.relation === 'below'
      ? anchor.bounds.min[2] - 0.08
      : related?.relation === 'above'
        ? anchor.bounds.max[2] + 0.08
        : (anchor.bounds.min[2] + anchor.bounds.max[2]) / 2;
    return [
      Number((((anchor.bounds.min[0] + anchor.bounds.max[0]) / 2)).toFixed(3)),
      Number((((anchor.bounds.min[1] + anchor.bounds.max[1]) / 2)).toFixed(3)),
      Number(z.toFixed(3))
    ];
  }
  const point = worldPoint(anchor);
  return point ? point.map(value => Number(value.toFixed(3))) : null;
}

export function proposeStructuralCorrections({
  verification = null,
  observation = null,
  algorithms = []
} = {}) {
  if (!verification || verification.status === 'not_run' || verification.status === 'passed' || verification.status === 'unsupported') {
    return Object.freeze({
      schema: 'nyaninja/creative-structural-repair/v1',
      regenerateEntireAsset: false,
      preserveUnaffected: true,
      operations: Object.freeze([]),
      preservedObjects: Object.freeze(verification?.preservedObjects ?? []),
      reason: verification?.status === 'passed' ? 'NO_REPAIR_NEEDED' : 'OBSERVATION_OR_SUPPORT_MISSING'
    });
  }
  const structural = verification.structural;
  const selected = Array.isArray(algorithms) ? algorithms : [];
  const operations = [];
  const algorithmFor = partName => selected.find(item => item.part === partName)?.operation ?? null;
  for (const binding of verification.bindings) {
    const part = structural.parts.find(item => item.name === binding.part);
    if (!part) continue;
    const required = binding.required;
    const start = binding.empty.length ? binding.observed + binding.empty.length : binding.observed;
    for (let index = start; index < required; index += 1) {
      const op = algorithmFor(part.name);
      const location = observedAnchor(observation, structural, part.name);
      if (!op || !location) continue;
      const name = displayName(part.name, index, required);
      if (op === 'add_metaball') operations.push({ op, args: { name, location, radius: 0.2, semanticId: part.name } });
      else if (op === 'add_curve') operations.push({ op, args: { name, location, semanticId: part.name } });
      else operations.push({ op: 'add_primitive', args: { kind: 'cube', name, location, semanticId: part.name } });
    }
  }
  const objects = geometryObjects(observation);
  for (const defect of verification.unsatisfied) {
    if (defect.kind === 'elevation' && defect.subject && defect.object) {
      const subject = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, { name: defect.subject }));
      const object = objects.find(item => matchesPart(item, { name: defect.object }));
      if (subject && object && subject.bounds && object.bounds) {
        const targetZ = defect.relation === 'above'
          ? object.bounds.max[2] + Math.max(0.04, (subject.bounds.size?.[2] ?? 0.1) / 2)
          : object.bounds.min[2] - Math.max(0.04, (subject.bounds.size?.[2] ?? 0.1) / 2);
        const current = worldPoint(subject);
        operations.push({
          op: 'transform',
          args: {
            name: subject.name,
            space: subject.parent ? 'world' : 'local',
            location: [current?.[0] ?? 0, current?.[1] ?? 0, Number(targetZ.toFixed(3))]
          },
          before: { z: defect.observedSubjectZ },
          preserves: verification.preservedObjects
        });
      }
    }
    if (defect.kind === 'ground_contact' && defect.instance) {
      const subject = objects.find(item => item.name === defect.instance);
      if (subject?.bounds?.min && Number.isFinite(defect.gap)) {
        const current = worldPoint(subject) ?? subject.worldLocation;
        operations.push({
          op: 'transform',
          args: {
            name: subject.name,
            space: subject.parent ? 'world' : 'local',
            location: [current[0], current[1], Number((current[2] - defect.gap).toFixed(3))]
          }
        });
      }
    }
    if (defect.kind === 'non_penetration' && defect.instance && Number.isFinite(defect.depth)) {
      const subject = objects.find(item => item.name === defect.instance);
      const current = worldPoint(subject);
      if (subject && current) {
        operations.push({
          op: 'transform',
          args: {
            name: subject.name,
            space: subject.parent ? 'world' : 'local',
            location: [current[0], current[1], Number((current[2] + defect.depth + 0.01).toFixed(3))]
          }
        });
      }
    }
    if (defect.kind === 'laterality' && defect.subject) {
      const subject = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, { name: defect.subject }));
      const current = worldPoint(subject);
      if (subject && current && Number.isFinite(defect.referenceX)) {
        const x = defect.relation === 'left' ? defect.referenceX - 0.12 : defect.referenceX + 0.12;
        operations.push({
          op: 'transform',
          args: { name: subject.name, space: subject.parent ? 'world' : 'local', location: [Number(x.toFixed(3)), current[1], current[2]] }
        });
      }
    }
    if (defect.kind === 'extent' && defect.subject && Number.isFinite(defect.observedObjectExtent)) {
      const subject = objects.find(item => item.name === defect.instance);
      const scale = Array.isArray(subject?.scale) ? subject.scale : null;
      const extent = extentOf(subject);
      if (subject && scale && extent) {
        const factor = (defect.observedObjectExtent + 0.04) / extent;
        operations.push({
          op: 'transform',
          args: { name: subject.name, scale: [Number((Math.abs(scale[0]) * factor).toFixed(3)), scale[1], scale[2]] }
        });
      }
    }
  }
  return Object.freeze({
    schema: 'nyaninja/creative-structural-repair/v1',
    regenerateEntireAsset: false,
    preserveUnaffected: true,
    operations: Object.freeze(operations.slice(0, 8)),
    preservedObjects: Object.freeze(verification.preservedObjects ?? []),
    comparedMeasurements: true
  });
}
