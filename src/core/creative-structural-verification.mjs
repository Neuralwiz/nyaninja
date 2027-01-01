/**
 * Bind observed scene objects to owner-requested structures and propose
 * targeted corrections. This is not a planner and does not mutate the scene.
 * Name matches are identity hints. Physical claims require measured geometry.
 */
import { deriveStructuralRequirements } from './creative-identity.mjs';

const GEOMETRY_TYPES = new Set(['MESH', 'CURVE', 'META', 'SURFACE']);
const KNOWN_CONSTRAINTS = new Set(['elevation', 'laterality', 'extent', 'ground_contact', 'non_penetration', 'connected', 'suspended']);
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
  const fused = Array.isArray(object?.fusedParts) ? object.fusedParts : [];
  if (fused.some(item => aliases.includes(objectStem(item?.semanticId)) || aliases.includes(objectStem(item?.name)))) return true;
  const stem = objectStem(object?.name);
  return aliases.some(alias => stem === alias || (stem.startsWith(alias) && stem.length <= alias.length + 2));
}

function measuredBox(object) {
  const box = object?.worldBounds ?? object?.bounds ?? null;
  if (!box || !Array.isArray(box.min) || !Array.isArray(box.max) || box.min.length !== 3 || box.max.length !== 3) {
    return null;
  }
  if (![...box.min, ...box.max].every(Number.isFinite) || !box.min.every((value, axis) => value <= box.max[axis])) return null;
  const size = Array.isArray(box.size) && box.size.length === 3 ? box.size : [
    box.max[0] - box.min[0],
    box.max[1] - box.min[1],
    box.max[2] - box.min[2]
  ];
  return { min: box.min, max: box.max, size };
}

function meshIdentityMeasured(object) {
  return object?.type !== 'MESH' || (
    /^[a-f0-9]{64}$/.test(object?.meshIdentity ?? '') &&
    Number.isFinite(object?.vertices) && object.vertices > 0 &&
    measuredBox(object) != null
  );
}

function extentOf(object) {
  const box = measuredBox(object);
  const size = Array.isArray(box?.size) ? box.size : (Array.isArray(object?.bounds?.size) ? object.bounds.size : null);
  if (size && size.every(value => Number.isFinite(value))) {
    return Math.max(Math.abs(size[0]), Math.abs(size[1]), Math.abs(size[2]));
  }
  return null;
}

function worldPoint(object) {
  const box = measuredBox(object);
  if (Array.isArray(box?.min) && Array.isArray(box?.max)) {
    return [
      (box.min[0] + box.max[0]) / 2,
      (box.min[1] + box.max[1]) / 2,
      (box.min[2] + box.max[2]) / 2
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
  const size = Array.isArray(measuredBox(object)?.size)
    ? measuredBox(object).size
    : (Array.isArray(object?.bounds?.size) ? object.bounds.size : null);
  return Boolean(size) && size.every(value => Number.isFinite(value) && Math.abs(value) < 0.001);
}

function pointInExpandedBounds(point, bounds, pad) {
  if (!Array.isArray(point) || point.length < 3 || !bounds) return false;
  return point[0] >= bounds.min[0] - pad && point[0] <= bounds.max[0] + pad
    && point[1] >= bounds.min[1] - pad && point[1] <= bounds.max[1] + pad
    && point[2] >= bounds.min[2] - pad && point[2] <= bounds.max[2] + pad;
}

function jointNearMatchedBones(object, armature, matchedGroups) {
  const bounds = measuredBox(object);
  if (!bounds) return 'unmeasured';
  const bones = Array.isArray(armature?.bones) ? armature.bones : [];
  const relevant = bones.filter(bone => matchedGroups.includes(String(bone?.name ?? '').toLowerCase()));
  if (!relevant.length || relevant.some(bone => !Array.isArray(bone.worldHead) || !Array.isArray(bone.worldTail))) {
    return 'unmeasured';
  }
  const size = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2]
  );
  const pad = Math.max(0.08, size * 0.45);
  return relevant.some(bone =>
    pointInExpandedBounds(bone.worldHead, bounds, pad) || pointInExpandedBounds(bone.worldTail, bounds, pad)
  ) ? 'near' : 'away';
}

function bindPart(part, objects) {
  const matches = objects.filter(object => matchesPart(object, part));
  const collapsed = [];
  const seen = new Set();
  for (const item of matches) {
    const key = String(item.name ?? '').replace(/_(Frame|Glass|Core|Light)$/i, '');
    if (seen.has(key)) continue;
    seen.add(key);
    collapsed.push(matches.find(candidate => candidate.name === key) ?? item);
  }
  const solid = collapsed.filter(item => !emptyGeometry(item));
  const aliases = [part?.name, part?.id, ...(part?.aliases ?? [])].map(objectStem).filter(Boolean);
  const fusedMatches = solid.flatMap(object => (Array.isArray(object.fusedParts) ? object.fusedParts : [])
    .filter(item => aliases.includes(objectStem(item?.semanticId)) || aliases.includes(objectStem(item?.name))));
  const fusedMeasured = fusedMatches.length > 0 && fusedMatches.every(item => typeof item.present === 'boolean');
  const fusedCount = fusedMeasured ? fusedMatches.filter(item => item.present === true).length : 0;
  // Island counts are disconnected-geometry telemetry. They are not named
  // multi-part identity and cannot satisfy a required part count.
  const observed = fusedMeasured
    ? fusedCount
    : fusedMatches.length > 0
      ? 0
      : solid.length;
  const required = Number.isSafeInteger(part.count) && part.count > 0 ? part.count : 1;
  const exact = part.countMode === 'exact' && Number.isSafeInteger(part.count);
  return Object.freeze({
    part: part.name,
    required,
    countMode: exact ? 'exact' : 'minimum',
    observed,
    objects: Object.freeze(solid.map(item => item.name)),
    empty: Object.freeze(matches.filter(emptyGeometry).map(item => item.name)),
    satisfied: exact ? observed === required : observed >= required,
    identitySource: solid.some(item => item.semanticId) ? 'semantic' : 'name_hint'
  });
}

function instanceKey(name) {
  const match = String(name ?? '').match(/([A-Z])(?:_|$)/);
  return match ? match[1] : null;
}

function pairedTargets(subjects, targets) {
  if (subjects.length <= 1 || targets.length <= 1) {
    return subjects.map(subject => ({ subject, targets }));
  }
  return subjects.map((subject, index) => {
    const key = instanceKey(subject.name);
    const matched = key ? targets.filter(target => instanceKey(target.name) === key) : [];
    return { subject, targets: matched.length ? matched : [targets[index % targets.length]] };
  });
}

function touches(measured, contact = 0.02) {
  return measured?.penetrating === true || (Number.isFinite(measured?.distance) && measured.distance <= contact);
}

function measurementFor(observation, kind, subject, object) {
  const rows = Array.isArray(observation?.geometryMeasurements?.pairs) ? observation.geometryMeasurements.pairs : [];
  const exact = rows.find(row => {
    if (row?.kind !== kind) return false;
    if (subject && object) {
      return (row.subject === subject && row.object === object)
        || (row.a === subject && row.b === object)
        || (row.a === object && row.b === subject);
    }
    if (subject) return row.subject === subject || row.a === subject || row.b === subject;
    if (object) return row.object === object || row.a === object || row.b === object;
    return true;
  });
  if (exact) return exact;
  const subjectStem = subject ? objectStem(subject) : null;
  const objectStemValue = object ? objectStem(object) : null;
  const stemmed = rows.filter(row => {
    if (row?.kind !== kind) return false;
    const ends = [row.subject, row.object, row.a, row.b].map(objectStem).filter(Boolean);
    if (subjectStem && objectStemValue) {
      return ends.includes(subjectStem) && ends.includes(objectStemValue);
    }
    if (subjectStem) return ends.includes(subjectStem);
    if (objectStemValue) return ends.includes(objectStemValue);
    return true;
  });
  return stemmed.length === 1 ? stemmed[0] : null;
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
          const subjectBox = measuredBox(subject);
          const objectBox = measuredBox(object);
          const separated = constraint.relation === 'above'
            ? (subjectBox && objectBox
              ? subjectBox.min[2] > objectBox.max[2] - 0.02
              : delta > 0.02)
            : (subjectBox && objectBox
              ? subjectBox.max[2] < objectBox.min[2] + 0.04
              : delta < -0.02);
          const hangingBelowTop = constraint.relation === 'below'
            && subjectBox && objectBox
            && subjectBox.max[2] <= objectBox.max[2] + 0.02
            && subjectZ < objectBox.max[2] - 0.04;
          let hangingAttached = false;
          if (hangingBelowTop && !separated) {
            const measured = measurementFor(observation, 'non_penetration', subject.name, object.name);
            if (!measured) {
              unchecked.push(Object.freeze({
                kind: 'elevation',
                instance: subject.name,
                object: object.name,
                reason: 'HANGING_ATTACHMENT_UNMEASURED'
              }));
              continue;
            }
            // A hanging payload can be clear of its support. Both contacts
            // must use the same declared, measured connector instance.
            const suspension = structural.constraints.find(row => row.kind === 'suspended'
              && row.subject === constraint.subject && row.object === constraint.object && row.via);
            hangingAttached = suspension
              ? pairedTargets(subjects, objectsFor(suspension.via))
                .find(pair => pair.subject === subject).targets.some(via =>
                  via !== subject && via !== object &&
                  touches(measurementFor(observation, 'non_penetration', subject.name, via.name)) &&
                  touches(measurementFor(observation, 'non_penetration', via.name, object.name)))
              : touches(measured);
            if (!hangingAttached) {
              unsatisfied.push(Object.freeze({
                kind: 'elevation',
                subject: constraint.subject,
                instance: subject.name,
                relation: constraint.relation,
                object: constraint.object,
                reason: 'HANGING_PART_UNATTACHED',
                observedSubjectZ: subjectZ,
                observedObjectZ: objectZ,
                distance: measured.distance ?? null
              }));
              continue;
            }
          }
          const ok = separated
            || (constraint.relation === 'above' ? delta > 0.02 : delta < -0.02)
            || (hangingBelowTop && hangingAttached);
          if (!ok) {
            unsatisfied.push(Object.freeze({
              kind: 'elevation',
              subject: constraint.subject,
              instance: subject.name,
              relation: constraint.relation,
              object: constraint.object,
              observedSubjectZ: subjectZ,
              observedObjectZ: objectZ,
              measurement: subjectBox && objectBox ? 'evaluated_bounds' : 'world_origin'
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
        if (measured.contact !== true || Number(measured.floatingIslands) > 0) {
          unsatisfied.push(Object.freeze({
            kind: 'ground_contact',
            subject: constraint.subject,
            instance: subject.name,
            gap: measured.gap ?? null,
            floatingIslands: measured.floatingIslands ?? 0,
            reason: Number(measured.floatingIslands) > 0 ? 'FLOATING_DISCONNECTED_COMPONENT' : 'GROUND_CONTACT_MISSING'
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
      if (constraint.object) {
        for (const pair of pairedTargets(subjects, targets)) {
          const subject = pair.subject;
          let nearest = null;
          let measuredAny = false;
          for (const object of pair.targets) {
            const measured = measurementFor(observation, 'non_penetration', subject.name, object.name);
            if (!measured) continue;
            measuredAny = true;
            if (!nearest || (Number.isFinite(measured.distance) && measured.distance < (nearest.distance ?? Infinity)) || measured.penetrating === true) {
              nearest = { ...measured, object: object.name };
            }
            if (touches(measured)) {
              nearest = { ...measured, object: object.name, touching: true };
              break;
            }
          }
          if (!measuredAny) {
            unchecked.push(Object.freeze({
              kind: 'connected',
              instance: subject.name,
              object: pair.targets[0]?.name ?? constraint.object,
              reason: 'MESH_CONNECTIVITY_UNMEASURED'
            }));
            continue;
          }
          if (!nearest?.touching && !touches(nearest)) {
            unsatisfied.push(Object.freeze({
              kind: 'connected',
              subject: constraint.subject,
              instance: subject.name,
              object: nearest?.object ?? pair.targets[0]?.name ?? constraint.object,
              reason: 'PARTS_NOT_IN_CONTACT',
              distance: nearest?.distance ?? null
            }));
          }
        }
      } else {
        const measured = observation.geometryMeasurements?.connected;
        if (!measured || measured.status !== 'measured') {
          unchecked.push(Object.freeze({ kind: 'connected', reason: 'MESH_CONNECTIVITY_UNMEASURED' }));
        } else if (measured.connected !== true) {
          unsatisfied.push(Object.freeze({ kind: 'connected', reason: 'PARTS_NOT_IN_CONTACT', gaps: measured.gaps ?? [] }));
        }
      }
    } else if (constraint.kind === 'suspended') {
      const vias = constraint.via ? objectsFor(constraint.via) : [];
      if (!vias.length) {
        unsatisfied.push(Object.freeze({
          kind: 'suspended',
          subject: constraint.subject,
          object: constraint.object,
          via: constraint.via ?? null,
          reason: 'SUSPENSION_UNBOUND'
        }));
        continue;
      }
      for (const pair of pairedTargets(subjects, vias)) {
        const subject = pair.subject;
        let attached = false;
        let measuredAny = false;
        let nearest = null;
        for (const via of pair.targets) {
          const toVia = measurementFor(observation, 'non_penetration', subject.name, via.name);
          if (!toVia) continue;
          measuredAny = true;
          if (!nearest || (Number.isFinite(toVia.distance) && toVia.distance < (nearest.distance ?? Infinity))) {
            nearest = { ...toVia, via: via.name };
          }
          if (touches(toVia)) {
            attached = true;
            break;
          }
        }
        if (!measuredAny) {
          unchecked.push(Object.freeze({ kind: 'suspended', instance: subject.name, reason: 'SUSPENSION_UNMEASURED' }));
        } else if (!attached) {
          unsatisfied.push(Object.freeze({
            kind: 'suspended',
            subject: constraint.subject,
            instance: subject.name,
            via: nearest?.via ?? pair.targets[0]?.name ?? null,
            reason: 'SUSPENSION_DETACHED',
            distance: nearest?.distance ?? null
          }));
        }
        for (const object of targets) {
          const toObject = measurementFor(observation, 'non_penetration', subject.name, object.name);
          if (toObject?.penetrating === true) {
            unsatisfied.push(Object.freeze({
              kind: 'suspended',
              subject: constraint.subject,
              instance: subject.name,
              object: object.name,
              reason: 'SUSPENDED_PART_PENETRATES_SUPPORT'
            }));
          }
        }
      }
    }
  }
  if ((structural.unresolved ?? []).length) {
    unchecked.push(Object.freeze({ kind: 'unresolved', clauses: structural.unresolved, reason: 'REQUIREMENT_UNPARSED' }));
  }
  const armatures = (observation.objects ?? []).filter(item => item?.type === 'ARMATURE');
  const armatureByName = new Map(armatures.map(item => [item.name, item]));
  const rigBinding = object => {
    if (typeof object?.parent !== 'string' || !armatureByName.has(object.parent)) {
      return { state: 'unbound' };
    }
    const armature = armatureByName.get(object.parent);
    const bones = Array.isArray(armature?.bones) ? armature.bones : null;
    const groups = Array.isArray(object?.vertexGroups) ? object.vertexGroups : null;
    if (!bones || !bones.length || !groups) return { state: 'unmeasured', reason: 'RIG_EVIDENCE_UNMEASURED' };
    const boneNames = new Set(bones.map(bone => String(bone?.name ?? '').toLowerCase()).filter(Boolean));
    const matched = groups.map(name => String(name).toLowerCase()).filter(name => boneNames.has(name));
    if (!matched.length) return { state: 'unbound' };
    const summary = Array.isArray(object?.weightSummary) ? object.weightSummary : null;
    if (!summary) return { state: 'unmeasured', reason: 'RIG_WEIGHTS_UNMEASURED' };
    const weighted = summary.some(item =>
      matched.includes(String(item?.group ?? '').toLowerCase()) && Number(item?.sampledVertices) > 0
    );
    if (weighted) {
      const joint = jointNearMatchedBones(object, armature, matched);
      if (joint === 'unmeasured') return { state: 'unmeasured', reason: 'RIG_JOINT_UNMEASURED' };
      if (joint === 'away') return { state: 'unbound', reason: 'JOINT_AWAY_FROM_MESH' };
      return { state: 'bound' };
    }
    const summarized = new Set(summary.map(item => String(item?.group ?? '').toLowerCase()));
    const truncated = object?.weightSummaryComplete === false
      || groups.length > summary.length
      || matched.some(name => !summarized.has(name));
    return truncated
      ? { state: 'unmeasured', reason: 'RIG_WEIGHTS_UNMEASURED' }
      : { state: 'unbound', reason: 'SUBJECT_WEIGHTS_UNBOUND' };
  };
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
        if (!matches.length) {
          unsatisfied.push(Object.freeze({
            kind: 'articulation',
            subject,
            reason: 'STRUCTURE_UNBOUND'
          }));
          continue;
        }
        const results = matches.map(object => ({ object, binding: rigBinding(object) }));
        if (results.some(item => item.binding.state === 'unbound')) {
          unsatisfied.push(Object.freeze({
            kind: 'articulation',
            subject,
            reason: results.find(item => item.binding.state === 'unbound').binding.reason ?? 'SUBJECT_NOT_BOUND_TO_ARMATURE'
          }));
        } else if (results.some(item => item.binding.state === 'unmeasured')) {
          unchecked.push(Object.freeze({
            kind: 'articulation',
            subject,
            reason: results.find(item => item.binding.state === 'unmeasured').binding.reason
          }));
        }
      }
    }
  }
  if (structural.motions.length) {
    const motion = observation.motionMeasurement;
    const sampleCount = Number.isSafeInteger(motion?.sampleCount)
      ? motion.sampleCount
      : (Array.isArray(motion?.samples) ? motion.samples.length : 0);
    if (!motion || motion.status !== 'measured') {
      unchecked.push(Object.freeze({ kind: 'motion', reason: 'MOTION_NOT_MEASURED' }));
    } else if (sampleCount < 2) {
      unchecked.push(Object.freeze({ kind: 'motion', reason: 'MOTION_TIMESTAMPS_INSUFFICIENT' }));
    } else if (!(motion.displaced === true)) {
      unsatisfied.push(Object.freeze({ kind: 'motion', reason: 'MOTION_STATIC' }));
    } else if (Array.isArray(structural.stationary) && structural.stationary.length) {
      const measured = motion.staticObjects ?? [];
      const missingStationary = structural.stationary.filter(name =>
        !measured.some(item => objectStem(item?.name).includes(objectStem(name))));
      if (missingStationary.length) {
        unchecked.push(Object.freeze({
          kind: 'motion',
          reason: 'STATIONARY_UNMEASURED',
          objects: missingStationary
        }));
      }
      const moved = measured.filter(item =>
        item?.moved === true && structural.stationary.some(name => objectStem(item.name).includes(objectStem(name))));
      if (moved.length) {
        unsatisfied.push(Object.freeze({
          kind: 'motion',
          reason: 'STATIC_OBJECT_MOVED',
          objects: moved.map(item => item.name)
        }));
      }
    }
  }
  const boundMeshes = [...new Set(bindings.flatMap(item => item.objects))]
    .map(name => objects.find(object => object.name === name))
    .filter(object => object?.type === 'MESH');
  const unmeasuredMeshes = boundMeshes.filter(object => !meshIdentityMeasured(object));
  if (unmeasuredMeshes.length) {
    unchecked.push(Object.freeze({
      kind: 'geometry',
      reason: 'GEOMETRY_UNMEASURED',
      objects: Object.freeze(unmeasuredMeshes.map(object => object.name))
    }));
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

function nearestSurfacePoint(anchor, relation) {
  const box = measuredBox(anchor);
  if (!box?.min || !box?.max) return worldPoint(anchor);
  const center = [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2
  ];
  if (relation === 'below') return [center[0], center[1], box.min[2]];
  if (relation === 'above') return [center[0], center[1], box.max[2]];
  return center;
}

function observedAnchor(observation, structural, partName) {
  const objects = geometryObjects(observation);
  const related = structural.constraints.find(item => item.subject === partName || item.object === partName || item.via === partName);
  const anchorName = related?.subject === partName ? (related.via || related.object) : related?.subject;
  const anchor = objects.find(object => matchesPart(object, structural.parts.find(part => part.name === anchorName) ?? { name: anchorName }));
  const point = nearestSurfacePoint(anchor, related?.relation);
  return point ? point.map(value => Number(value.toFixed(3))) : null;
}

function connectionRepair(observation, defect) {
  const objects = geometryObjects(observation);
  const left = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, { name: defect.subject }));
  const right = objects.find(item => item.name === defect.object) ?? objects.find(item => matchesPart(item, { name: defect.object || defect.via }));
  if (!left || !right) return null;
  const a = measuredBox(left);
  const b = measuredBox(right);
  const worldOrigin = Array.isArray(left.worldLocation) ? left.worldLocation : (left.parent ? null : left.location);
  if (defect.kind === 'connected' && a && b && Array.isArray(worldOrigin) && worldOrigin.length === 3) {
    // Pairwise contact is measured directly, so move the part until the bounds meet.
    const delta = [0, 1, 2].map(axis => a.max[axis] < b.min[axis] ? b.min[axis] - a.max[axis]
      : a.min[axis] > b.max[axis] ? b.max[axis] - a.min[axis] : 0);
    if (delta.some(value => Math.abs(value) > 1e-4)) {
      return {
        op: 'transform',
        args: { name: left.name, space: 'world', location: worldOrigin.map((value, axis) => Number((value + delta[axis]).toFixed(4))) },
        measuredGap: Number.isFinite(defect.distance) ? defect.distance : Number(Math.hypot(...delta).toFixed(4))
      };
    }
  }
  const from = nearestSurfacePoint(left, null);
  const to = nearestSurfacePoint(right, null);
  if (!from || !to) return null;
  const gap = Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
  if (!(gap > 0.02)) return null;
  const origin = [0, 1, 2].map(axis => Number(((from[axis] + to[axis]) / 2).toFixed(3)));
  return {
    op: 'add_curve',
    args: {
      name: ('Join' + left.name + right.name).replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 63),
      location: origin,
      // Curve points are local to the curve origin.
      points: [from, to].map(point => point.map((value, axis) => Number((value - origin[axis]).toFixed(4)))),
      bevelDepth: 0.018,
      semanticId: 'connector'
    },
    from: from.map(value => Number(value.toFixed(3))),
    to: to.map(value => Number(value.toFixed(3))),
    measuredGap: Number(gap.toFixed(4))
  };
}

function round3(value) {
  return Number(Number(value).toFixed(3));
}

function primitiveFromMeasuredObject(object) {
  const box = measuredBox(object);
  const center = worldPoint(object);
  if (!box || !center) return null;
  const size = box.size.map(value => Math.max(0.02, Math.abs(value)));
  const axes = [0, 1, 2].sort((left, right) => size[right] - size[left]);
  const longest = axes[0];
  const radius = Math.max(0.02, Math.min(size[axes[1]], size[axes[2]]) / 2);
  const slab = size[axes[2]] < size[axes[1]] * 0.55 && size[longest] > size[axes[2]] * 2.2;
  if (slab) {
    return {
      kind: 'box',
      center: center.map(round3),
      halfExtents: size.map(value => round3(value / 2)),
      smoothK: 0.06
    };
  }
  if (size[longest] > Math.min(size[axes[1]], size[axes[2]]) * 1.7) {
    const start = [...center];
    const end = [...center];
    start[longest] = round3(center[longest] - size[longest] / 2 + radius);
    end[longest] = round3(center[longest] + size[longest] / 2 - radius);
    return {
      kind: 'capsule',
      start: start.map(round3),
      end: end.map(round3),
      radius: round3(radius),
      smoothK: 0.1
    };
  }
  return {
    kind: 'ellipsoid',
    center: center.map(round3),
    radii: size.map(value => round3(value / 2)),
    smoothK: 0.1
  };
}

function connectingCapsule(left, right, gap) {
  const a = worldPoint(left);
  const b = worldPoint(right);
  if (!a || !b) return null;
  const leftBox = measuredBox(left);
  const rightBox = measuredBox(right);
  const radius = Math.max(0.025, Math.min(
    Math.min(...(leftBox?.size ?? [0.12])) / 2,
    Math.min(...(rightBox?.size ?? [0.12])) / 2
  ) * 0.55);
  const direction = [0, 1, 2].map(axis => b[axis] - a[axis]);
  const length = Math.hypot(...direction) || 1;
  const inset = axis => {
    const leftHalf = (leftBox?.size?.[axis] ?? 0.08) / 2;
    const rightHalf = (rightBox?.size?.[axis] ?? 0.08) / 2;
    return [leftHalf, rightHalf];
  };
  const start = a.map((value, axis) => value + direction[axis] / length * inset(axis)[0] * 0.72);
  const end = b.map((value, axis) => value - direction[axis] / length * inset(axis)[1] * 0.72);
  return {
    kind: 'capsule',
    start: start.map(round3),
    end: end.map(round3),
    radius: round3(radius),
    smoothK: 0.08
  };
}

function assemblyFuseRepair(observation, defect) {
  const meshes = geometryObjects(observation).filter(object => object.type === 'MESH' && measuredBox(object));
  if (meshes.length < 2 || meshes.length > 12) return null;
  const primitives = meshes.map(primitiveFromMeasuredObject).filter(Boolean);
  const gaps = (Array.isArray(defect?.gaps) ? defect.gaps : [])
    .filter(gap => Number.isFinite(gap?.distance))
    .sort((left, right) => left.distance - right.distance);
  const parent = new Map(meshes.map(object => [object.name, object.name]));
  const find = name => {
    const current = parent.get(name) ?? name;
    if (current === name) return name;
    const root = find(current);
    parent.set(name, root);
    return root;
  };
  for (const gap of gaps) {
    if (primitives.length >= 16) break;
    const left = meshes.find(object => object.name === gap.a);
    const right = meshes.find(object => object.name === gap.b);
    if (!left || !right) continue;
    const leftRoot = find(left.name);
    const rightRoot = find(right.name);
    if (leftRoot === rightRoot) continue;
    const bridge = connectingCapsule(left, right, gap.distance);
    if (!bridge) continue;
    primitives.push(bridge);
    parent.set(leftRoot, rightRoot);
  }
  if (primitives.length < 2 || primitives.length > 16) return null;
  const thin = Math.min(...primitives.map(item => item.radius ?? Math.min(...(item.radii ?? [0.12]))));
  const resolution = thin < 0.07 ? 32 : 24;
  const fusedParts = meshes.map(object => ({
    name: object.name,
    semanticId: object.semanticId ?? object.name,
    points: [worldPoint(object).map(round3)],
    radii: [Math.max(...measuredBox(object).size) / 2],
    size: measuredBox(object).size.map(round3),
    role: object.semanticId ?? object.name
  }));
  const remove = meshes.map(object => object.name);
  return [
    {
      op: 'add_sdf_mesh',
      args: {
        name: 'Assembly',
        resolution,
        smoothK: 0.1,
        maxVertices: 8000,
        primitives
      },
      method: 'sdf_smooth_union',
      reason: 'MEASURED_ASSEMBLY_DISCONNECTED'
    },
    {
      op: 'run_isolated_script',
      args: {
        path: 'assets/application/scripts/retain-fused-assembly.py',
        inputs: { fusedPartsJson: JSON.stringify(fusedParts), remove },
        source: [
          'obj = bpy.data.objects.get("Assembly")',
          'if obj is None:',
          '    raise RuntimeError("ASSEMBLY_MISSING")',
          'obj["fusedParts"] = inputs["fusedPartsJson"]',
          'removed = []',
          'for name in inputs["remove"]:',
          '    other = bpy.data.objects.get(name)',
          '    if other is not None and other.name != "Assembly":',
          '        bpy.data.objects.remove(other, do_unlink=True)',
          '        removed.append(name)',
          'result = {"removed": removed, "fusedParts": len(inputs["remove"])}'
        ].join('\n')
      }
    },
    { op: 'shade_smooth', args: { name: 'Assembly' } }
  ];
}

function relocatedOrigin(object, target) {
  const center = worldPoint(object);
  const origin = Array.isArray(object?.worldLocation) ? object.worldLocation : (object?.parent ? null : object?.location);
  if (!center || !Array.isArray(origin) || origin.length !== 3) return target;
  return target.map((value, axis) => Number((origin[axis] + (value - center[axis])).toFixed(3)));
}

export function measureFormDefinition(observation = null) {
  const measured = observation?.geometryMeasurements?.transitions?.form
    ?? observation?.transitions?.form
    ?? observation?.form
    ?? null;
  if (!measured || measured.status !== 'measured') {
    return Object.freeze({ status: 'not_run', prominences: Object.freeze([]), concavities: Object.freeze([]) });
  }
  return Object.freeze({
    status: 'measured',
    object: measured.object ?? null,
    prominences: Object.freeze(measured.prominences ?? []),
    concavities: Object.freeze(measured.concavities ?? []),
    meanConcavity: Number.isFinite(measured.meanConcavity) ? measured.meanConcavity : null,
    minConcavity: Number.isFinite(measured.minConcavity) ? measured.minConcavity : null,
    curvatureContrast: Number.isFinite(measured.curvatureContrast) ? measured.curvatureContrast : null,
    curvatureContrastRaw: Number.isFinite(measured.curvatureContrastRaw) ? measured.curvatureContrastRaw : null,
    silhouetteContrast: Number.isFinite(measured.silhouetteContrast) ? measured.silhouetteContrast : null,
    silhouetteInformation: Number.isFinite(measured.silhouetteInformation) ? measured.silhouetteInformation : null,
    sectionFidelity: Number.isFinite(measured.sectionFidelity) ? measured.sectionFidelity : null,
    sectionVariation: Number.isFinite(measured.sectionVariation) ? measured.sectionVariation : null,
    sectionEccentricityRange: Number.isFinite(measured.sectionEccentricityRange) ? measured.sectionEccentricityRange : null,
    meanSectionEccentricity: Number.isFinite(measured.meanSectionEccentricity) ? measured.meanSectionEccentricity : null,
    maxSectionEccentricity: Number.isFinite(measured.maxSectionEccentricity) ? measured.maxSectionEccentricity : null,
    sectionEccentricities: Object.freeze(measured.sectionEccentricities ?? []),
    asymmetry: Number.isFinite(measured.asymmetry) ? measured.asymmetry : null,
    asymmetric: measured.asymmetric === true,
    vertices: Number.isFinite(measured.vertices) ? measured.vertices : null,
    visualQuality: 'not_run'
  });
}

const FUSION_KINDS = new Set(['sphere', 'capsule', 'ellipsoid', 'polyline', 'cylinder', 'box', 'torus']);

export function detectPrimitiveFusionCeiling({
  observation = null,
  primitives = [],
  requirements = ''
} = {}) {
  const form = measureFormDefinition(observation);
  if (form.status !== 'measured') {
    return Object.freeze({ status: 'not_run', ceiling: false, reason: 'FORM_NOT_MEASURED' });
  }
  const kinds = (Array.isArray(primitives) ? primitives : []).map(item => item?.kind).filter(Boolean);
  const fusionOnly = kinds.length > 0 && kinds.every(kind => FUSION_KINDS.has(kind));
  const connected = observation?.geometryMeasurements?.connected?.connected === true
    || observation?.connected?.connected === true;
  const eccentricities = (form.sectionEccentricities ?? []).map(item => item.eccentricity).filter(Number.isFinite);
  const appendageEccentricity = eccentricities.length > 1 ? Math.max(...eccentricities.slice(1)) : (eccentricities[0] ?? 1);
  const circularSections = appendageEccentricity < 1.2
    || (Number.isFinite(form.meanSectionEccentricity) && form.meanSectionEccentricity < 1.16);
  const limitedVariety = Number.isFinite(form.curvatureContrast) && form.curvatureContrast < 0.2;
  const ceiling = fusionOnly && connected && (circularSections || limitedVariety);
  return Object.freeze({
    status: 'measured',
    ceiling,
    reason: ceiling ? 'PRIMITIVE_FUSION_CEILING' : null,
    fusionOnly,
    connected,
    circularSections,
    limitedVariety,
    form,
    requirements: String(requirements ?? '').slice(0, 160)
  });
}

export function compareFormRepresentations({ fused = null, swept = null } = {}) {
  if (fused?.status !== 'measured' || swept?.status !== 'measured') {
    return Object.freeze({ status: 'not_run', reason: 'FORM_NOT_MEASURED' });
  }
  // Missing measurements are unknown, not zero-valued evidence that a
  // candidate has improved. Both representations must report the same
  // quality dimensions before a method is allowed to win.
  const required = ['silhouetteInformation', 'curvatureContrast', 'silhouetteContrast', 'meanConcavity'];
  const optional = ['sectionFidelity'];
  const missing = required.filter(key => !Number.isFinite(fused[key]) || !Number.isFinite(swept[key]));
  const partial = optional.filter(key => Number.isFinite(fused[key]) !== Number.isFinite(swept[key]));
  const fusedSections = Array.isArray(fused.sectionEccentricities) && fused.sectionEccentricities.some(row => Number.isFinite(row?.eccentricity));
  const sweptSections = Array.isArray(swept.sectionEccentricities) && swept.sectionEccentricities.some(row => Number.isFinite(row?.eccentricity));
  if (missing.length || partial.length || fusedSections !== sweptSections) {
    return Object.freeze({
      status: 'not_run',
      reason: 'FORM_METRICS_NOT_COMPARABLE',
      missing: Object.freeze([...missing, ...partial, ...(fusedSections !== sweptSections ? ['sectionEccentricities'] : [])])
    });
  }
  const silhouetteInformationGain = (swept.silhouetteInformation ?? 0) - (fused.silhouetteInformation ?? 0);
  const curvatureVarietyGain = (swept.curvatureContrast ?? 0) - (fused.curvatureContrast ?? 0);
  const eccentricityGain = (swept.sectionFidelity ?? 0) - (fused.sectionFidelity ?? 0);
  const appendageEccentricity = form => {
    const arms = (form.sectionEccentricities ?? []).filter(item => item.name !== 'body' && Number.isFinite(item.eccentricity));
    if (!arms.length) return 1;
    return arms.reduce((sum, item) => sum + item.eccentricity, 0) / arms.length;
  };
  const appendageEccentricityGain = appendageEccentricity(swept) - appendageEccentricity(fused);
  const silhouetteContrastGain = (swept.silhouetteContrast ?? 0) - (fused.silhouetteContrast ?? 0);
    const wins = [
    silhouetteInformationGain > 0,
    curvatureVarietyGain > 0,
    eccentricityGain > 0 || appendageEccentricityGain > 0,
    silhouetteContrastGain > 0
  ].filter(Boolean).length;
  const formDefinitionPreserved = silhouetteContrastGain >= 0
    && (fused.curvatureContrast == null || swept.curvatureContrast == null || swept.curvatureContrast >= fused.curvatureContrast * 0.9)
    && (fused.meanConcavity == null || swept.meanConcavity == null || swept.meanConcavity >= fused.meanConcavity * 0.82);
  return Object.freeze({
    status: wins >= 2 && formDefinitionPreserved ? 'swept_better' : 'fused_not_beaten',
    wins,
    formDefinitionPreserved,
    silhouetteInformationGain: Number(silhouetteInformationGain.toFixed(6)),
    curvatureVarietyGain: Number(curvatureVarietyGain.toFixed(6)),
    eccentricityGain: Number(eccentricityGain.toFixed(6)),
    appendageEccentricityGain: Number(appendageEccentricityGain.toFixed(6)),
    sectionVariationGain: Number((((swept.sectionVariation ?? 0) - (fused.sectionVariation ?? 0))).toFixed(6)),
    silhouetteContrastGain: Number(silhouetteContrastGain.toFixed(6))
  });
}

export function assessFormPreservation({
  before = null,
  after = null,
  beforeTransitions = null,
  afterTransitions = null
} = {}) {
  if (before?.status !== 'measured' || after?.status !== 'measured') {
    return Object.freeze({ status: 'not_run', preserved: false, reason: 'FORM_NOT_MEASURED' });
  }
  const drops = [];
  const uncomparable = [];
  for (const prior of before.prominences ?? []) {
    if (typeof prior?.name !== 'string' || !prior.name || !Number.isFinite(prior.radius) || prior.radius <= 0) continue;
    const matches = (after.prominences ?? []).filter(item => item?.name === prior.name);
    // Missing, duplicated or unmeasured features are not evidence of preservation.
    // In particular, losing an entire limb must never silently pass the form gate.
    if (matches.length !== 1 || !Number.isFinite(matches[0].radius) || matches[0].radius <= 0) {
      uncomparable.push(prior.name);
      continue;
    }
    const next = matches[0];
    if (next.radius < prior.radius * 0.82) drops.push({ name: prior.name, before: prior.radius, after: next.radius });
  }
  if (uncomparable.length) {
    return Object.freeze({
      status: 'not_run', preserved: false,
      reason: 'FORM_DEFINITION_PROMINENCE_NOT_COMPARABLE',
      uncomparable: Object.freeze(uncomparable)
    });
  }
  const concavityLost = Number.isFinite(before.meanConcavity) && Number.isFinite(after.meanConcavity)
    && before.meanConcavity > 0.02
    && after.meanConcavity < before.meanConcavity * 0.55;
  const contrastLost = Number.isFinite(before.curvatureContrast) && Number.isFinite(after.curvatureContrast)
    && before.curvatureContrast > 0.004
    && after.curvatureContrast < before.curvatureContrast * 0.45
    && Number.isFinite(before.meanConcavity) && Number.isFinite(after.meanConcavity)
    && after.meanConcavity < before.meanConcavity * 0.7;
  const silhouetteLost = Number.isFinite(before.silhouetteContrast) && Number.isFinite(after.silhouetteContrast)
    && before.silhouetteContrast > 0.02
    && after.silhouetteContrast < before.silhouetteContrast * 0.62;
  const overfilled = Number.isFinite(afterTransitions?.minNeckRatio) && afterTransitions.minNeckRatio > 1.28;
  if (drops.length) {
    return Object.freeze({ status: 'refused', preserved: false, reason: 'FORM_DEFINITION_PROMINENCE_LOST', drops });
  }
  if (concavityLost) {
    return Object.freeze({
      status: 'refused',
      preserved: false,
      reason: 'FORM_DEFINITION_CONCAVITY_LOST',
      before: before.meanConcavity,
      after: after.meanConcavity
    });
  }
  if (contrastLost) {
    return Object.freeze({
      status: 'refused',
      preserved: false,
      reason: 'FORM_DEFINITION_CONTRAST_LOST',
      before: before.curvatureContrast,
      after: after.curvatureContrast
    });
  }
  if (silhouetteLost) {
    return Object.freeze({
      status: 'refused',
      preserved: false,
      reason: 'FORM_DEFINITION_SILHOUETTE_LOST',
      before: before.silhouetteContrast,
      after: after.silhouetteContrast
    });
  }
  if (overfilled) {
    return Object.freeze({
      status: 'refused',
      preserved: false,
      reason: 'FORM_DEFINITION_OVERFILLED_JOIN',
      minNeckRatio: afterTransitions.minNeckRatio
    });
  }
  return Object.freeze({
    status: 'preserved',
    preserved: true,
    reason: null,
    beforeNeckRatio: beforeTransitions?.minNeckRatio ?? null,
    afterNeckRatio: afterTransitions?.minNeckRatio ?? null
  });
}

function joinFillet(left, right, neighbor) {
  const role = String(left?.semanticId ?? left?.name ?? '') + ' ' + String(right?.semanticId ?? right?.name ?? '');
  const factor = /(?:stilt|leg|support|pillar|column|hull|deck|slab)/i.test(role) ? 0.7
    : /(?:lobe|fin|fluke)/i.test(role) ? 0.95
      : 1.15;
  const cap = factor < 1 ? 0.07 : 0.09;
  return Math.max(0.055, Math.min(cap, neighbor * factor));
}

function partThinRadius(part) {
  if (Array.isArray(part?.size) && part.size.length === 3) {
    return Math.max(0.02, Math.min(...part.size.map(value => Math.abs(Number(value) || 0))) / 2);
  }
  return Math.max(0.02, Number(part?.radii?.[0]) || 0.08);
}

function joinBridge(left, right, neighbor, smoothK) {
  const startCenter = left.points[0];
  const endCenter = right.points[0];
  const delta = endCenter.map((value, axis) => value - startCenter[axis]);
  const span = Math.hypot(delta[0], delta[1], delta[2]);
  if (!(span > 0.05)) return null;
  const direction = delta.map(value => value / span);
  const leftReach = Math.min(partThinRadius(left) * 0.7, span * 0.36);
  const rightReach = Math.min(partThinRadius(right) * 0.7, span * 0.36);
  return {
    kind: 'capsule',
    start: startCenter.map((value, axis) => round3(value + direction[axis] * leftReach)),
    end: endCenter.map((value, axis) => round3(value - direction[axis] * rightReach)),
    radius: round3(Math.max(0.04, neighbor * 0.82)),
    smoothK: round3(smoothK)
  };
}

export function measureSweepSurfaceQuality(observation = null) {
  const measured = observation?.geometryMeasurements?.transitions?.surfaceQuality
    ?? observation?.transitions?.surfaceQuality
    ?? observation?.surfaceQuality
    ?? null;
  if (!measured || measured.status !== 'measured') {
    return Object.freeze({ status: 'not_run', passed: false, reason: 'SURFACE_QUALITY_NOT_MEASURED' });
  }
  return Object.freeze({
    status: 'measured',
    passed: measured.passed === true,
    terraceFrequency: Number.isFinite(measured.terraceFrequency) ? measured.terraceFrequency : null,
    maxDihedral: Number.isFinite(measured.maxDihedral) ? measured.maxDihedral : null,
    gradientNormMax: Number.isFinite(measured.gradientNormMax) ? measured.gradientNormMax : null,
    gradientNormP95: Number.isFinite(measured.gradientNormP95) ? measured.gradientNormP95 : null,
    visualQuality: 'not_run'
  });
}

export function measureBranchSeparability(observation = null) {
  const measured = observation?.geometryMeasurements?.transitions?.branchSeparability
    ?? observation?.transitions?.branchSeparability
    ?? observation?.branchSeparability
    ?? null;
  if (!measured || measured.status !== 'measured') {
    return Object.freeze({ status: 'not_run', separated: false, branchCount: 0, reason: 'BRANCH_SEPARABILITY_NOT_MEASURED' });
  }
  return Object.freeze({
    status: 'measured',
    separated: measured.separated === true,
    branchCount: Number.isFinite(measured.branchCount) ? measured.branchCount : 0,
    silhouetteLobes: Number.isFinite(measured.silhouetteLobes) ? measured.silhouetteLobes : null,
    claims: Object.freeze(measured.claims ?? []),
    visualQuality: 'not_run'
  });
}

export function measureAssemblyTransitions(observation = null) {
  const measured = observation?.geometryMeasurements?.transitions ?? observation?.transitions ?? null;
  if (!measured || measured.status !== 'measured') {
    return Object.freeze({
      status: 'not_run',
      hardTransitions: Object.freeze([]),
      pairs: Object.freeze([]),
      minNeckRatio: null,
      vertices: null
    });
  }
  return Object.freeze({
    status: 'measured',
    object: measured.object ?? null,
    pairs: Object.freeze(measured.pairs ?? []),
    hardTransitions: Object.freeze(measured.hardTransitions ?? []),
    minNeckRatio: Number.isFinite(measured.minNeckRatio) ? measured.minNeckRatio : null,
    vertices: Number.isFinite(measured.vertices) ? measured.vertices : null,
    visualQuality: 'not_run'
  });
}

function primitiveFromFusedPart(part) {
  const center = Array.isArray(part?.points?.[0]) ? part.points[0].map(round3) : null;
  const size = Array.isArray(part?.size) && part.size.length === 3
    ? part.size.map(value => Math.max(0.02, Math.abs(value)))
    : null;
  if (!center) return null;
  if (!size) {
    const radius = Math.max(0.04, Number(part?.radii?.[0]) || 0.12);
    return { kind: 'ellipsoid', center, radii: [radius, radius, radius], smoothK: 0.18 };
  }
  return primitiveFromMeasuredObject({
    worldLocation: center,
    worldBounds: {
      min: center.map((value, axis) => value - size[axis] / 2),
      max: center.map((value, axis) => value + size[axis] / 2),
      size
    }
  });
}

function assemblyTransitionRepair(observation, transitions) {
  const assembly = geometryObjects(observation).find(object => Array.isArray(object.fusedParts) && object.fusedParts.length >= 2);
  if (!assembly) return null;
  const parts = assembly.fusedParts.filter(part => Array.isArray(part?.points?.[0]));
  const primitives = parts.map(primitiveFromFusedPart).filter(Boolean).map(item => ({ ...item, smoothK: 0.04 }));
  if (primitives.length < 2) return null;
  for (const join of transitions.hardTransitions) {
    const left = parts.find(part => part.name === join.a);
    const right = parts.find(part => part.name === join.b);
    if (!left || !right) continue;
    const neighbor = Number.isFinite(join.neighborRadius) ? join.neighborRadius : 0.08;
    const smoothK = joinFillet(left, right, neighbor);
    const bridge = joinBridge(left, right, neighbor, smoothK);
    if (bridge) primitives.push(bridge);
  }
  const joinSmooth = primitives.filter(item => item.kind === 'capsule' && item.start && item.end && item.smoothK > 0.04);
  const smoothK = Math.min(0.09, Math.max(0.04, ...(joinSmooth.length ? joinSmooth : primitives).map(item => item.smoothK ?? 0.04)));
  const fusedParts = parts.map(part => ({
    name: part.name,
    semanticId: part.semanticId ?? part.name,
    points: part.points,
    radii: part.radii,
    size: part.size
  }));
  const operations = [
    {
      op: 'run_isolated_script',
      args: {
        path: 'assets/application/scripts/clear-fused-assembly.py',
        inputs: { name: assembly.name },
        source: [
          'obj = bpy.data.objects.get(inputs["name"])',
          'if obj is not None:',
          '    bpy.data.objects.remove(obj, do_unlink=True)',
          'result = {"removed": inputs["name"]}'
        ].join('\n')
      }
    },
    {
      op: 'add_sdf_mesh',
      args: {
        name: 'Assembly',
        resolution: 32,
        smoothK: round3(smoothK),
        maxVertices: 9000,
        primitives
      },
      method: 'sdf_smooth_transition',
      reason: 'MEASURED_HARD_TRANSITION'
    },
    {
      op: 'run_isolated_script',
      args: {
        path: 'assets/application/scripts/retain-fused-assembly.py',
        inputs: { fusedPartsJson: JSON.stringify(fusedParts), remove: [] },
        source: [
          'obj = bpy.data.objects.get("Assembly")',
          'if obj is None:',
          '    raise RuntimeError("ASSEMBLY_MISSING")',
          'obj["fusedParts"] = inputs["fusedPartsJson"]',
          'result = {"fusedParts": len(inputs["fusedPartsJson"])}'
        ].join('\n')
      }
    }
  ];
  for (const join of transitions.hardTransitions.slice(0, 4)) {
    if (!Array.isArray(join.midpoint)) continue;
    operations.push({
      op: 'refine_local',
      args: {
        name: 'Assembly',
        tolerance: 0.018,
        maxVertices: 10000,
        center: join.midpoint,
        radius: Math.max(0.12, (join.neighborRadius ?? 0.08) * 1.8)
      }
    });
  }
  operations.push({ op: 'shade_smooth', args: { name: 'Assembly' } });
  return operations;
}

export function proposeStructuralCorrections({
  verification = null,
  observation = null,
  algorithms = []
} = {}) {
  const transitions = measureAssemblyTransitions(observation);
  if (verification?.status === 'passed' && transitions.hardTransitions.length) {
    const operations = assemblyTransitionRepair(observation, transitions);
    if (operations) {
      return Object.freeze({
        schema: 'nyaninja/creative-structural-repair/v1',
        regenerateEntireAsset: false,
        preserveUnaffected: true,
        operations: Object.freeze(operations),
        preservedObjects: Object.freeze(verification.preservedObjects ?? []),
        comparedMeasurements: true,
        requiresMeasuredImprovement: true,
        repeatedWithoutNewObservation: false,
        grantsPermission: false,
        method: 'sdf_smooth_transition',
        requiresFormPreservation: true,
        investigation: Object.freeze({
          reason: 'CONNECTED_ASSEMBLY_WITH_PINCHED_JOINS',
          minNeckRatio: transitions.minNeckRatio,
          hardTransitions: transitions.hardTransitions,
          form: measureFormDefinition(observation)
        })
      });
    }
  }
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
      if (!location) continue;
      const name = displayName(part.name, index, required);
      if (op === 'add_metaball' || part.modifiers?.includes('organic')) {
        operations.push({ op: 'add_metaball', args: { name, location, radius: 0.2, semanticId: part.name } });
      } else if (op === 'add_curve') {
        operations.push({ op: 'add_curve', args: { name, location, semanticId: part.name } });
      } else if (op === 'add_primitive') {
        operations.push({ op: 'add_primitive', args: { kind: 'cylinder', name, location, semanticId: part.name } });
      }
    }
  }
  const objects = geometryObjects(observation);
  for (const defect of verification.unsatisfied) {
    if (defect.kind === 'elevation' && defect.subject && defect.object) {
      const subject = objects.find(item => item.name === defect.instance) ?? objects.find(item => matchesPart(item, { name: defect.subject }));
      const object = objects.find(item => matchesPart(item, { name: defect.object }));
      const subjectBox = measuredBox(subject);
      const objectBox = measuredBox(object);
      if (subject && object && subjectBox && objectBox) {
        const targetZ = defect.relation === 'above'
          ? objectBox.max[2] + Math.max(0.04, (subjectBox.size?.[2] ?? 0.1) / 2)
          : objectBox.min[2] - Math.max(0.04, (subjectBox.size?.[2] ?? 0.1) / 2);
        const current = worldPoint(subject);
        operations.push({
          op: 'transform',
          args: {
            name: subject.name,
            space: 'world',
            location: relocatedOrigin(subject, [current?.[0] ?? 0, current?.[1] ?? 0, Number(targetZ.toFixed(3))])
          },
          before: { z: defect.observedSubjectZ },
          preserves: verification.preservedObjects
        });
      }
    }
    if (defect.kind === 'ground_contact' && defect.instance) {
      const subject = objects.find(item => item.name === defect.instance);
      if (measuredBox(subject)?.min && Number.isFinite(defect.gap)) {
        const current = Array.isArray(subject.worldLocation) ? subject.worldLocation : subject.location;
        if (!Array.isArray(current)) continue;
        operations.push({
          op: 'transform',
          args: {
            name: subject.name,
            space: 'world',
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
            space: 'world',
            location: relocatedOrigin(subject, [current[0], current[1], Number((current[2] + defect.depth + 0.01).toFixed(3))])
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
          args: { name: subject.name, space: 'world', location: relocatedOrigin(subject, [Number(x.toFixed(3)), current[1], current[2]]) }
        });
      }
    }
    if (defect.kind === 'connected' && defect.reason === 'PARTS_NOT_IN_CONTACT' && !defect.object && !defect.instance) {
      const fused = assemblyFuseRepair(observation, defect);
      if (fused) operations.push(...fused);
      continue;
    }
    if ((defect.kind === 'connected' || defect.kind === 'suspended') && (defect.reason === 'PARTS_NOT_IN_CONTACT' || defect.reason === 'SUSPENSION_DETACHED')) {
      const repair = connectionRepair(observation, defect);
      if (repair) operations.push(repair);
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
    comparedMeasurements: true,
    requiresMeasuredImprovement: true,
    repeatedWithoutNewObservation: false,
    grantsPermission: false,
    method: operations.some(item => item.op === 'add_sdf_mesh') ? 'sdf_smooth_union' : null
  });
}

function defectKey(defect) {
  return [defect.kind, defect.instance ?? defect.part ?? defect.subject ?? '', defect.object ?? defect.via ?? ''].join('|');
}

function defectMagnitude(defect) {
  const value = defect.distance ?? defect.gap ?? defect.depth;
  return Number.isFinite(value) ? Math.abs(value) : null;
}

/**
 * Compare two structural verifications of the same requirements.
 * An improvement is only reported when both sides are bound to distinct,
 * measured scenes and no new defect or unrelated regression appeared.
 */
export function compareStructuralRevisions({
  before = null, after = null, beforeObservation = null, afterObservation = null,
  targetedObjects = null, artifactSha256 = null
} = {}) {
  const sha = value => /^[a-f0-9]{64}$/.test(value ?? '');
  const result = (status, reason, extra = {}) => Object.freeze({
    schema: 'nyaninja/creative-structural-revision/v1',
    status,
    reason,
    improved: status === 'improved',
    beforeSceneDigest: before?.sceneDigest ?? null,
    afterSceneDigest: after?.sceneDigest ?? null,
    artifactSha256: sha(artifactSha256) ? artifactSha256 : null,
    visualQuality: 'not_run',
    ...extra
  });
  if (!isRecord(before) || !isRecord(after) || !sha(before.sceneDigest) || !sha(after.sceneDigest)) {
    return result('not_run', 'REVISION_EVIDENCE_UNBOUND');
  }
  if (beforeObservation?.sceneDigest !== before.sceneDigest || afterObservation?.sceneDigest !== after.sceneDigest) {
    return result('not_run', 'STALE_REVISION_EVIDENCE');
  }
  if (before.sceneDigest === after.sceneDigest) return result('unchanged', 'SCENE_UNCHANGED');
  if (JSON.stringify(before.structural) !== JSON.stringify(after.structural)) {
    return result('not_run', 'REQUIREMENTS_CHANGED');
  }
  const measured = value => value.status === 'passed' || value.status === 'failed';
  if (!measured(before) || !measured(after) || (after.unchecked ?? []).length) {
    return result('not_run', 'REVISION_MEASUREMENT_INCOMPLETE');
  }
  const previous = new Map((before.unsatisfied ?? []).map(item => [defectKey(item), item]));
  const current = new Map((after.unsatisfied ?? []).map(item => [defectKey(item), item]));
  const resolved = [...previous.keys()].filter(key => !current.has(key));
  const introduced = [...current.keys()].filter(key => !previous.has(key));
  const changes = [...previous.entries()].map(([key, item]) => {
    const next = current.get(key);
    const remeasured = !next && item.kind === 'connected' && item.instance && item.object
      ? measurementFor(afterObservation, 'non_penetration', item.instance, item.object) : null;
    return Object.freeze({
      defect: key,
      before: defectMagnitude(item),
      after: next ? defectMagnitude(next) : (Number.isFinite(remeasured?.distance) ? remeasured.distance : null),
      resolved: !next
    });
  });
  const worsened = changes.filter(item => !item.resolved && item.before != null && item.after != null && item.after > item.before + 1e-4);
  const reduced = changes.filter(item => !item.resolved && item.before != null && item.after != null && item.after < item.before - 1e-4);
  const newlyMissing = (after.missing ?? []).filter(part => !(before.missing ?? []).includes(part));
  const regressions = [];
  if (Array.isArray(targetedObjects)) {
    const targeted = new Set(targetedObjects);
    const all = Array.isArray(beforeObservation.objects) ? beforeObservation.objects : [];
    for (let grew = true; grew;) {
      grew = false;
      for (const item of all) {
        if (item?.parent && targeted.has(item.parent) && !targeted.has(item.name)) {
          targeted.add(item.name);
          grew = true;
        }
      }
    }
    const later = new Map(geometryObjects(afterObservation).map(item => [item.name, item]));
    for (const object of geometryObjects(beforeObservation)) {
      if (targeted.has(object.name)) continue;
      const next = later.get(object.name);
      if (!next || next.meshIdentity !== object.meshIdentity ||
          JSON.stringify(measuredBox(next)) !== JSON.stringify(measuredBox(object))) {
        regressions.push(object.name);
      }
    }
  }
  const evidence = {
    resolved: Object.freeze(resolved),
    introduced: Object.freeze(introduced),
    changes: Object.freeze(changes),
    regressions: Object.freeze(regressions),
    rollbackRecommended: false
  };
  if (introduced.length || worsened.length || newlyMissing.length || regressions.length) {
    return result('regressed', 'REVISION_REGRESSED', { ...evidence, rollbackRecommended: true });
  }
  const beforeForm = measureFormDefinition(beforeObservation);
  const afterForm = measureFormDefinition(afterObservation);
  if (beforeForm.status === 'measured' && afterForm.status === 'measured') {
    const preservation = assessFormPreservation({
      before: beforeForm,
      after: afterForm,
      beforeTransitions: measureAssemblyTransitions(beforeObservation),
      afterTransitions: measureAssemblyTransitions(afterObservation)
    });
    if (!preservation.preserved) {
      return result('regressed', preservation.reason ?? 'FORM_DEFINITION_LOST', {
        ...evidence,
        formPreservation: preservation,
        rollbackRecommended: true
      });
    }
  }
  if (resolved.length || reduced.length || (after.missing ?? []).length < (before.missing ?? []).length) {
    return result('improved', after.status === 'passed' ? 'STRUCTURES_NOW_SATISFIED' : 'MEASURED_DEFECTS_REDUCED', evidence);
  }
  return result('unchanged', 'NO_MEASURED_IMPROVEMENT', evidence);
}
