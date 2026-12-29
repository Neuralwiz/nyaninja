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

function measuredBounds(object) {
  const bounds = object?.worldBounds ?? object?.bounds;
  return Array.isArray(bounds?.min) && bounds.min.length >= 3 && Array.isArray(bounds?.max) && bounds.max.length >= 3;
}

function measuredIdentity(object) {
  return typeof object?.meshIdentity === 'string' && /^[a-f0-9]{64}$/.test(object.meshIdentity);
}

function geometryMeasured(object) {
  return Number(object?.vertices) > 0 && measuredBounds(object) && measuredIdentity(object);
}

function pointInExpandedBounds(point, bounds, pad) {
  if (!Array.isArray(point) || point.length < 3 || !bounds) return false;
  return point[0] >= bounds.min[0] - pad && point[0] <= bounds.max[0] + pad
    && point[1] >= bounds.min[1] - pad && point[1] <= bounds.max[1] + pad
    && point[2] >= bounds.min[2] - pad && point[2] <= bounds.max[2] + pad;
}

function jointNearMatchedBones(object, armature, matchedGroups) {
  const bounds = object?.worldBounds ?? object?.bounds;
  if (!measuredBounds(object)) return 'unmeasured';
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
    const unmeasured = binding.objects
      .map(name => objects.find(object => object.name === name))
      .filter(object => object && !geometryMeasured(object))
      .map(object => object.name);
    if (unmeasured.length) {
      unchecked.push(Object.freeze({
        kind: 'geometry',
        part: binding.part,
        objects: Object.freeze(unmeasured),
        reason: 'GEOMETRY_UNMEASURED'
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
          const separated = constraint.relation === 'above'
            ? (Array.isArray(subject?.bounds?.min) && Array.isArray(object?.bounds?.max)
              ? subject.bounds.min[2] > object.bounds.max[2] - 0.02
              : delta > 0.02)
            : (Array.isArray(subject?.bounds?.max) && Array.isArray(object?.bounds?.min)
              ? subject.bounds.max[2] < object.bounds.min[2] + 0.04
              : delta < -0.02);
          const hangingBelowTop = constraint.relation === 'below'
            && Array.isArray(subject?.bounds?.max) && Array.isArray(object?.bounds?.max)
            && subject.bounds.max[2] <= object.bounds.max[2] + 0.02
            && subjectZ < object.bounds.max[2] - 0.04;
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
            hangingAttached = touches(measured);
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
              measurement: subject.bounds && object.bounds ? 'evaluated_bounds' : 'world_origin'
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
      : { state: 'unbound' };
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
            reason: results.find(item => item.binding.reason === 'JOINT_AWAY_FROM_MESH')
              ? 'JOINT_AWAY_FROM_MESH'
              : 'SUBJECT_NOT_BOUND_TO_ARMATURE'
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
  if (!anchor?.bounds?.min || !anchor?.bounds?.max) return worldPoint(anchor);
  const center = [
    (anchor.bounds.min[0] + anchor.bounds.max[0]) / 2,
    (anchor.bounds.min[1] + anchor.bounds.max[1]) / 2,
    (anchor.bounds.min[2] + anchor.bounds.max[2]) / 2
  ];
  if (relation === 'below') return [center[0], center[1], anchor.bounds.min[2]];
  if (relation === 'above') return [center[0], center[1], anchor.bounds.max[2]];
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
  const from = nearestSurfacePoint(left, null);
  const to = nearestSurfacePoint(right, null);
  if (!from || !to) return null;
  const gap = Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
  if (!(gap > 0.02)) return null;
  return {
    op: 'add_curve',
    args: {
      name: ('Join' + left.name + right.name).replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 63),
      location: [
        Number(((from[0] + to[0]) / 2).toFixed(3)),
        Number(((from[1] + to[1]) / 2).toFixed(3)),
        Number(((from[2] + to[2]) / 2).toFixed(3))
      ],
      points: [from, to],
      bevelDepth: 0.018,
      semanticId: 'connector'
    },
    from: from.map(value => Number(value.toFixed(3))),
    to: to.map(value => Number(value.toFixed(3))),
    measuredGap: Number(gap.toFixed(4))
  };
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
    repeatedWithoutNewObservation: false
  });
}
