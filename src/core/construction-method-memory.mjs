/**
 * Verified construction techniques stored in existing project memory.
 * A stored method is reference data: it grants no permission, never keeps a
 * creative mesh, and is reusable only after two distinct verified cases whose
 * measured preconditions still match.
 */
import { digestValue, fail, isRecord, SHA256 } from './capability-identity.mjs';

export const CONSTRUCTION_METHOD_SCHEMA = 'nyaninja/construction-method/v1';
export const CONSTRUCTION_METHOD_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
export const CONSTRUCTION_METHOD_MIN_CASES = 2;

const TECHNIQUES = Object.freeze({
  local_refine: 'local_refine_or_change_params',
  change_params: 'change_params_or_resolve_missing_prerequisite',
  change_method: 'change_method_or_resolve_missing_prerequisite'
});
const SAMPLING_LOSSES = new Set(['lost_sharp_edges', 'small_details_below_sampling']);
const STRUCTURAL_LOSSES = new Set(['lost_cavity', 'volume_mismatch', 'lost_thin_wall']);

const refuse = reason => Object.freeze({ reusable: false, reason, grantsPermission: false });

function strings(values, limit = 12) {
  return (Array.isArray(values) ? values : [])
    .filter(item => typeof item === 'string' && item.trim())
    .map(item => item.trim().slice(0, 80))
    .slice(0, limit);
}

function defectClass(lostFeatures, coveragePercent, disconnected = false, hardTransition = false, primitiveFusionCeiling = false) {
  const lost = Array.isArray(lostFeatures) ? lostFeatures : [];
  if (primitiveFusionCeiling === true) return 'representation';
  if (hardTransition === true) return 'transition';
  if (disconnected === true || lost.some(item => STRUCTURAL_LOSSES.has(item)) || (Number.isFinite(coveragePercent) && coveragePercent < 95)) {
    return 'structural';
  }
  if (lost.some(item => SAMPLING_LOSSES.has(item))) return 'sampling';
  return 'none';
}

export function situationFromMeasurement(sample = {}) {
  const lostFeatures = strings(sample.lostFeatures);
  const vertices = Number.isFinite(sample.vertices) ? sample.vertices : null;
  const maxVertices = Number.isFinite(sample.maxVertices) ? sample.maxVertices : null;
  const remainingVertices = vertices != null && maxVertices != null ? Math.max(0, maxVertices - vertices) : null;
  return Object.freeze({
    object: typeof sample.object === 'string' ? sample.object.slice(0, 63) : null,
    lostFeatures: Object.freeze(lostFeatures),
    coveragePercent: Number.isFinite(sample.coveragePercent) ? sample.coveragePercent : null,
    vertices,
    maxVertices,
    remainingVertices,
    thinWall: sample.thinWall === true,
    cavity: sample.cavity === true,
    disconnected: sample.disconnected === true,
    hardTransition: sample.hardTransition === true,
    primitiveFusionCeiling: sample.primitiveFusionCeiling === true,
    defectClass: defectClass(lostFeatures, sample.coveragePercent, sample.disconnected === true, sample.hardTransition === true, sample.primitiveFusionCeiling === true),
    preserved: sample.preserved === true
  });
}

function identityBody(record) {
  return {
    schema: record.schema,
    methodId: record.methodId,
    version: record.version,
    technique: record.technique,
    contract: record.contract,
    preconditions: record.preconditions,
    environmentDigest: record.environmentDigest,
    grantsPermission: false,
    generalSkillVerified: false
  };
}

// Keep the method contract identity stable while separately binding the actual
// observations, failures and freshness used to justify reuse. Older unbound
// records fail closed until regenerated from verified receipts.
function evidenceBody(record) {
  return {
    verifiedCases: record.verifiedCases,
    knownFailures: record.knownFailures,
    quality: record.quality,
    cost: record.cost,
    origin: record.origin,
    storedAt: record.storedAt,
    distinctObjects: record.distinctObjects,
    ...(Array.isArray(record.lessons) ? { lessons: record.lessons } : {})
  };
}

export const SWEPT_SKELETON_LESSONS = Object.freeze([
  Object.freeze({
    claim: 'Glance angle and sibling spacing separate improved appendage roots from regressed ones.',
    status: 'refuted',
    measurement: 'Showcase glance and sibling distance overlapped across tentacles A-F.'
  }),
  Object.freeze({
    claim: 'Thin shafts lose the root flare before the section clears the parent; a local-normal exit restores the flare.',
    status: 'supported',
    measurement: 'After the local-normal exit, every showcase tentacle beat the prior flare, neck and junction.'
  }),
  Object.freeze({
    claim: 'A residual body-to-tentacle crease remains after the local-normal root exit.',
    status: 'open',
    measurement: 'Showcase max tentacle junction curvature 0.2498 on tentacleD; grey close-up still shows the crease.'
  }),
  Object.freeze({
    claim: 'The showcase root measurement needs more than the default 180s Blender limit.',
    status: 'supported',
    measurement: 'Local showcase build elapsedMs 129796; Laboratory timed out at 180000 and passed with a 300000 limit.'
  }),
  Object.freeze({
    claim: 'A fixed primary-scale change can improve hierarchy without a measured root trade-off.',
    status: 'refuted',
    measurement: 'On 11351fb4 the scale change raised hierarchy and regressed root metrics versus current main.'
  }),
  Object.freeze({
    claim: 'Blind one-at-a-time radius perturbation can resolve form hierarchy without breaking appendage roots.',
    status: 'refuted',
    measurement: 'Primitive 0 improved volume dominance 1.91 to 1.58, spiked tentacle A junction 0.161 to 0.274, and cost 864s over 6 Blender builds.'
  }),
  Object.freeze({
    claim: 'Re-deriving attachment stations after a parent-scale change holds every appendage root metric.',
    status: 'refuted',
    measurement: 'Scale 1.08 with re-derived frames recovered tentacle A junction 0.274 to 0.155, but A flare 1.777 to 1.675 and C junction 0.142 to 0.181.'
  }),
  Object.freeze({
    claim: 'Receding the front-dominant tentacle lets the primary mass own the front silhouette.',
    status: 'refuted',
    measurement: 'Tentacle C front share fell 0.174 to 0.155, shell rose 0.173 to 0.177, mantle stayed 0.132, hierarchy still failed.'
  }),
  Object.freeze({
    claim: 'A hierarchy pass from rederived parent scale is an open trade-off under the no-regression rule.',
    status: 'open',
    measurement: 'rederived-1.18 passed hierarchy; tentacle A flare fell about 9% and tentacle C junction rose about 25%. Main was kept.'
  })
]);

function normalizeLessons(lessons) {
  return (Array.isArray(lessons) ? lessons : []).slice(0, 12).map(item => ({
    claim: String(item?.claim ?? '').slice(0, 180),
    status: ['refuted', 'supported', 'open'].includes(item?.status) ? item.status : 'open',
    measurement: String(item?.measurement ?? '').slice(0, 180)
  })).filter(item => item.claim);
}

function caseDigest(item) {
  return digestValue({
    object: item.object,
    situation: {
      defectClass: item.situation?.defectClass ?? null,
      lostFeatures: item.situation?.lostFeatures ?? [],
      thinWall: item.situation?.thinWall === true,
      cavity: item.situation?.cavity === true,
      hardTransition: item.situation?.hardTransition === true,
      primitiveFusionCeiling: item.situation?.primitiveFusionCeiling === true,
      remainingVertices: item.situation?.remainingVertices ?? null
    }
  });
}

function normalizeCase(item) {
  if (!isRecord(item) || typeof item.object !== 'string' || !item.object.trim()) fail('CONSTRUCTION_METHOD_CASE_INVALID');
  if (item.mesh || item.vertices || item.blend || item.creativeOutput) fail('CONSTRUCTION_METHOD_CREATIVE_OUTPUT_REFUSED');
  const situation = situationFromMeasurement({ ...item.situation, object: item.object });
  const quality = isRecord(item.quality) ? {
    coveragePercent: Number.isFinite(item.quality.coveragePercent) ? item.quality.coveragePercent : null,
    preserved: item.quality.preserved === true
  } : { coveragePercent: null, preserved: false };
  if (quality.preserved !== true) fail('CONSTRUCTION_METHOD_EVIDENCE_REQUIRED');
  return Object.freeze({
    caseId: typeof item.caseId === 'string' && item.caseId.trim() ? item.caseId.trim().slice(0, 80) : caseDigest({ object: item.object, situation }),
    object: item.object.trim().slice(0, 63),
    situation,
    quality,
    cost: {
      vertices: Number.isFinite(item.cost?.vertices) ? item.cost.vertices : null,
      elapsedMs: Number.isFinite(item.cost?.elapsedMs) ? item.cost.elapsedMs : null
    }
  });
}

function preconditionsFromCases(technique, cases) {
  const sampling = technique === 'local_refine';
  const representation = cases.length > 0 && cases.every(item => item.situation.primitiveFusionCeiling === true);
  const transition = cases.length > 0 && cases.every(item => item.situation.hardTransition === true);
  return Object.freeze({
    defectClass: sampling ? 'sampling' : representation ? 'representation' : transition ? 'transition' : 'structural',
    requiresThinWall: cases.every(item => item.situation.thinWall === true),
    requiresCavity: cases.every(item => item.situation.cavity === true),
    requiresHardTransition: cases.every(item => item.situation.hardTransition === true),
    requiresPrimitiveFusionCeiling: representation,
    minRemainingVertices: sampling ? 128 : 0
  });
}

export function createConstructionMethodRecord({
  methodId, version = '1.0.0', technique, environmentDigest, verifiedCases = [],
  knownFailures = [], quality = null, cost = null, origin = null, storedAt = Date.now(),
  contract = null, lessons = []
} = {}) {
  if (typeof methodId !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(methodId)) fail('CONSTRUCTION_METHOD_ID_INVALID');
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail('CONSTRUCTION_METHOD_VERSION_INVALID');
  if (!Object.hasOwn(TECHNIQUES, technique)) fail('CONSTRUCTION_METHOD_TECHNIQUE_INVALID');
  if (!SHA256.test(environmentDigest ?? '')) fail('CONSTRUCTION_METHOD_ENVIRONMENT_REQUIRED');
  const cases = (Array.isArray(verifiedCases) ? verifiedCases : []).map(normalizeCase);
  const distinctObjects = new Set(cases.map(item => item.object));
  const body = {
    schema: CONSTRUCTION_METHOD_SCHEMA,
    methodId,
    version,
    technique,
    contract: contract ?? {
      input: 'measured construction defect',
      output: 'preserved source features',
      verification: 'independent featureReport and coverage'
    },
    preconditions: preconditionsFromCases(technique, cases),
    verifiedCases: cases,
    lessons: normalizeLessons(lessons),
    knownFailures: (Array.isArray(knownFailures) ? knownFailures : []).slice(0, 8).map(item => ({
      reason: String(item?.reason ?? 'failed').slice(0, 80),
      object: typeof item?.object === 'string' ? item.object.slice(0, 63) : null
    })),
    quality: {
      coveragePercent: Number.isFinite(quality?.coveragePercent) ? quality.coveragePercent : null,
      preserved: quality?.preserved === true
    },
    cost: {
      vertices: Number.isFinite(cost?.vertices) ? cost.vertices : null,
      elapsedMs: Number.isFinite(cost?.elapsedMs) ? cost.elapsedMs : null
    },
    origin: {
      missionId: origin?.missionId ?? null,
      runId: origin?.runId ?? null
    },
    environmentDigest,
    storedAt: new Date(storedAt).toISOString(),
    grantsPermission: false,
    generalSkillVerified: false,
    distinctObjects: distinctObjects.size
  };
  return Object.freeze({ ...body, identity: digestValue(identityBody(body)), evidenceDigest: digestValue(evidenceBody(body)) });
}

export function assessConstructionMethodReuse(record, {
  situation = null, environmentDigest = null, revoked = false, now = Date.now()
} = {}) {
  if (!isRecord(record) || record.schema !== CONSTRUCTION_METHOD_SCHEMA) return refuse('CONSTRUCTION_METHOD_INVALID');
  if (revoked) return refuse('CONSTRUCTION_METHOD_REVOKED');
  if (digestValue(identityBody(record)) !== record.identity) return refuse('CONSTRUCTION_METHOD_TAMPERED');
  if (!SHA256.test(record.evidenceDigest ?? '') || digestValue(evidenceBody(record)) !== record.evidenceDigest) {
    return refuse('CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');
  }
  if (record.grantsPermission !== false || record.generalSkillVerified !== false) return refuse('CONSTRUCTION_METHOD_INVALID');
  if (!SHA256.test(environmentDigest ?? '') || environmentDigest !== record.environmentDigest) {
    return refuse('CONSTRUCTION_METHOD_ENVIRONMENT_CHANGED');
  }
  const storedAt = Date.parse(record.storedAt ?? '');
  if (!Number.isFinite(now) || !Number.isFinite(storedAt) || storedAt > now || now - storedAt > CONSTRUCTION_METHOD_MAX_AGE_MS) return refuse('CONSTRUCTION_METHOD_STALE');
  const objects = new Set((record.verifiedCases ?? []).map(item => item.object));
  if (objects.size < CONSTRUCTION_METHOD_MIN_CASES) return refuse('CONSTRUCTION_METHOD_INSUFFICIENT_CASES');
  const current = situationFromMeasurement(situation ?? {});
  const needed = record.preconditions ?? {};
  if (needed.defectClass && current.defectClass !== needed.defectClass) return refuse('CONSTRUCTION_METHOD_PRECONDITION_FAILED');
  if (needed.requiresThinWall && current.thinWall !== true) return refuse('CONSTRUCTION_METHOD_PRECONDITION_FAILED');
  if (needed.requiresCavity && current.cavity !== true) return refuse('CONSTRUCTION_METHOD_PRECONDITION_FAILED');
  if (needed.requiresHardTransition && current.hardTransition !== true) return refuse('CONSTRUCTION_METHOD_PRECONDITION_FAILED');
  if (needed.requiresPrimitiveFusionCeiling && current.primitiveFusionCeiling !== true) return refuse('CONSTRUCTION_METHOD_PRECONDITION_FAILED');
  if (Number.isFinite(needed.minRemainingVertices) && needed.minRemainingVertices > 0 &&
      (current.remainingVertices == null || current.remainingVertices < needed.minRemainingVertices)) {
    return refuse('CONSTRUCTION_METHOD_PRECONDITION_FAILED');
  }
  if ((record.knownFailures ?? []).some(item => item.object && item.object === current.object)) {
    return refuse('CONSTRUCTION_METHOD_KNOWN_FAILURE');
  }
  return Object.freeze({
    reusable: true,
    reason: null,
    identity: record.identity,
    technique: record.technique,
    nextAction: TECHNIQUES[record.technique],
    verifiedCases: objects.size,
    grantsPermission: false
  });
}

// A failed construction and its successful repair must belong to the same
// identified run/mission/project. An absent identifier is not equal to a
// present one; older single-batch receipts without IDs remain comparable.
function receiptScope(row) {
  return {
    projectId: row?.projectId ?? row?.input?.projectId ?? null,
    missionId: row?.missionId ?? null,
    runId: row?.runId ?? null
  };
}

function sameReceiptScope(left, right) {
  return ['projectId', 'missionId', 'runId'].every(key => left?.[key] === right?.[key]);
}

function successfulConstructionReceipt(row) {
  return row?.kind === 'tool' && row.name === 'application_invoke' && row.status === 'ok' &&
    (row.output?.status == null || row.output.status === 'ok');
}

function pairKey(left, right) {
  return [String(left ?? ''), String(right ?? '')].sort().join('\0');
}

function bindingForIdentity(bindings, identity) {
  if (!identity) return null;
  return (Array.isArray(bindings) ? bindings : []).find(item =>
    item?.part === identity || (Array.isArray(item?.objects) && item.objects.includes(identity))) ?? null;
}

function measuredDisconnectedTarget(row) {
  const verification = row?.output?.structuralVerification;
  const bindings = Array.isArray(verification?.bindings) ? verification.bindings : [];
  const unsatisfied = (Array.isArray(verification?.unsatisfied) ? verification.unsatisfied : [])
    .filter(item => item?.kind === 'connected');
  for (const item of unsatisfied) {
    const identity = item.instance ?? item.part ?? item.subject ?? null;
    const binding = bindingForIdentity(bindings, identity) ?? bindingForIdentity(bindings, item.object);
    if (binding?.objects?.[0] || binding?.part) {
      return { part: binding.part ?? identity, object: item.instance ?? binding.objects?.[0] ?? binding.part };
    }
    if (identity) return { part: item.part ?? identity, object: item.instance ?? item.object ?? identity };
  }
  const gaps = [
    ...(Array.isArray(row?.output?.geometryMeasurements?.connected?.gaps) ? row.output.geometryMeasurements.connected.gaps : []),
    ...unsatisfied.flatMap(item => Array.isArray(item?.gaps) ? item.gaps : [])
  ].filter(gap => gap?.a && gap?.b);
  const pairs = Array.isArray(row?.output?.geometryMeasurements?.pairs)
    ? row.output.geometryMeasurements.pairs.filter(item => item?.kind === 'non_penetration' && item.a && item.b)
    : [];
  if (pairs.length && gaps.length) {
    const names = [...new Set(pairs.flatMap(item => [item.a, item.b]))];
    const gapSet = new Set(gaps.map(gap => pairKey(gap.a, gap.b)));
    const adjacency = new Map(names.map(name => [name, new Set()]));
    for (const pair of pairs) {
      const touching = pair.penetrating === true || pair.touching === true || pair.distance === 0 ||
        (Number.isFinite(pair.distance) && !gapSet.has(pairKey(pair.a, pair.b)));
      if (!touching || !adjacency.has(pair.a) || !adjacency.has(pair.b)) continue;
      adjacency.get(pair.a).add(pair.b);
      adjacency.get(pair.b).add(pair.a);
    }
    const seen = new Set();
    const components = [];
    for (const name of names) {
      if (seen.has(name)) continue;
      const stack = [name];
      const component = [];
      while (stack.length) {
        const current = stack.pop();
        if (seen.has(current)) continue;
        seen.add(current);
        component.push(current);
        for (const next of adjacency.get(current) ?? []) stack.push(next);
      }
      components.push(component);
    }
    if (components.length > 1) {
      const bound = new Set(bindings.flatMap(item => item.objects ?? []));
      const main = [...components].sort((left, right) =>
        right.filter(name => bound.has(name)).length - left.filter(name => bound.has(name)).length ||
        right.length - left.length)[0];
      if (main?.length > 1) {
        const floating = names.filter(name => !main.includes(name));
        const binding = bindings.find(item => (item.objects ?? []).some(name => floating.includes(name)));
        if (binding) {
          return {
            part: binding.part ?? null,
            object: (binding.objects ?? []).find(name => floating.includes(name)) ?? binding.objects?.[0] ?? binding.part
          };
        }
        if (floating[0]) return { part: null, object: floating[0] };
      }
    }
  }
  if (bindings.length === 1 && (bindings[0].objects?.[0] || bindings[0].part)) {
    return { part: bindings[0].part ?? null, object: bindings[0].objects?.[0] ?? bindings[0].part };
  }
  const named = row?.output?.geometryMeasurements?.connected?.object;
  if (typeof named === 'string' && named) {
    const binding = bindingForIdentity(bindings, named);
    return { part: binding?.part ?? null, object: named };
  }
  return null;
}

function repairMatchesTarget(row, pending) {
  if (!pending) return false;
  const bindings = Array.isArray(row?.output?.structuralVerification?.bindings)
    ? row.output.structuralVerification.bindings : [];
  if (pending.part && bindings.some(item => item?.part === pending.part)) return true;
  if (pending.object && bindings.some(item => (item?.objects ?? []).includes(pending.object))) return true;
  return Array.isArray(row?.input?.operations) && row.input.operations.some(item =>
    item?.op === 'add_sdf_mesh' && (item.args?.name === pending.object || item.args?.name === pending.part));
}

function measuredSamples(rows) {
  const samples = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!successfulConstructionReceipt(row)) continue;
    const operations = Array.isArray(row.input?.operations) ? row.input.operations : [];
    const results = Array.isArray(row.output?.operationResults) ? row.output.operationResults : [];
    for (const item of results) {
      const output = item?.output ?? {};
      if (typeof output.name !== 'string' || !output.name) continue;
      const requested = operations.find(operation => operation?.op === item.op && operation?.args?.name === output.name);
      if (!requested) continue;
      const lostFeatures = Array.isArray(output.featureReport?.lostFeatures) ? output.featureReport.lostFeatures : [];
      const coveragePercent = Number.isFinite(output.coverage?.percent) ? output.coverage.percent : null;
      if (coveragePercent == null && !lostFeatures.length && output.featureReport?.preserved !== false) continue;
      samples.push({
        op: item.op,
        object: output.name,
        scope: receiptScope(row),
        situation: situationFromMeasurement({
          object: output.name,
          lostFeatures,
          coveragePercent,
          vertices: Number.isFinite(output.vertices) ? output.vertices : requested?.args?.maxVertices ?? null,
          maxVertices: Number.isFinite(output.tradeoff?.maxVertices) ? output.tradeoff.maxVertices
            : Number.isFinite(requested?.args?.maxVertices) ? requested.args.maxVertices : null,
          preserved: output.featureReport?.preserved === true && lostFeatures.length === 0 && !(coveragePercent != null && coveragePercent < 95),
          thinWall: output.featureReport?.thinWalls?.lost === true || Number.isFinite(output.featureReport?.thinWalls?.fieldMinThickness),
          cavity: output.featureReport?.cavities?.lostCavity === true || (output.featureReport?.cavities?.enclosedCavitySamples ?? 0) > 0
        }),
        quality: {
          coveragePercent,
          preserved: output.featureReport?.preserved === true && lostFeatures.length === 0 &&
            (coveragePercent == null || coveragePercent >= 95)
        },
        cost: {
          vertices: Number.isFinite(output.vertices) ? output.vertices : null,
          elapsedMs: Number.isFinite(output.meshingElapsedMs) ? output.meshingElapsedMs : null
        }
      });
    }
  }
  return samples;
}

// Do not infer a successful method from an unrelated later scene. Require
// independently verified structure, a scoped execution and the same semantic
// part (or explicitly matching object where no part identity exists).
export function verifiedStructuralCasesFromReceipts(rows = []) {
  const cases = [];
  let pending = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!successfulConstructionReceipt(row)) continue;
    const verification = row.output?.structuralVerification;
    const target = measuredDisconnectedTarget(row);
    const connected = verification?.unsatisfied?.some(item => item.kind === 'connected') ||
      row.output?.geometryMeasurements?.connected?.connected === false;
    if (connected && verification?.status === 'failed' && target?.object) {
      pending = {
        object: target.object,
        part: target.part,
        scope: receiptScope(row),
        situation: situationFromMeasurement({ object: target.object, disconnected: true, preserved: false })
      };
      continue;
    }
    const fused = Array.isArray(row.input?.operations) && row.input.operations.some(item => item?.op === 'add_sdf_mesh');
    if (pending && fused && repairMatchesTarget(row, pending) && sameReceiptScope(pending.scope, receiptScope(row)) &&
        verification?.status === 'passed') {
      cases.push({
        technique: 'change_method',
        caseId: pending.object + ':disconnected:' + (row.output?.sceneDigest ?? cases.length),
        object: pending.object,
        situation: pending.situation,
        quality: { coveragePercent: null, preserved: true },
        cost: { vertices: Number.isFinite(row.output?.vertices) ? row.output.vertices : null, elapsedMs: null }
      });
      pending = null;
    }
  }
  return cases;
}

export function verifiedTransitionCasesFromReceipts(rows = []) {
  const cases = [];
  let pending = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!successfulConstructionReceipt(row)) continue;
    const transitions = row.output?.geometryMeasurements?.transitions ?? row.output?.transitions;
    if (transitions?.status !== 'measured' || typeof transitions.object !== 'string' || !transitions.object) continue;
    const hard = Array.isArray(transitions.hardTransitions) ? transitions.hardTransitions : null;
    if (!hard) continue;
    if (hard.length > 0) {
      pending = {
        object: transitions.object,
        scope: receiptScope(row),
        situation: situationFromMeasurement({ object: transitions.object, hardTransition: true, preserved: false })
      };
      continue;
    }
    const repaired = Array.isArray(row.input?.operations) && row.input.operations.some(item =>
      item?.op === 'add_sdf_mesh' && item.method === 'sdf_smooth_transition' && item.args?.name === transitions.object);
    if (pending && repaired && transitions.object === pending.object &&
        sameReceiptScope(pending.scope, receiptScope(row))) {
      cases.push({
        technique: 'change_method',
        caseId: pending.object + ':transition:' + (row.output?.sceneDigest ?? cases.length),
        object: pending.object,
        situation: pending.situation,
        quality: { coveragePercent: null, preserved: true },
        cost: { vertices: Number.isFinite(transitions.vertices) ? transitions.vertices : null, elapsedMs: null }
      });
      pending = null;
    }
  }
  return cases;
}

export function verifiedCasesFromReceipts(rows = []) {
  const pending = new Map();
  const cases = [];
  for (const sample of measuredSamples(rows)) {
    const previous = pending.get(sample.object);
    const current = previous && sameReceiptScope(previous.defect.scope, sample.scope) ? previous : null;
    if (previous && !current) pending.delete(sample.object);
    if (sample.situation.defectClass !== 'none' && sample.situation.preserved !== true) {
      pending.set(sample.object, { defect: sample, technique: sample.op === 'refine_local' ? 'local_refine' : current?.technique ?? null });
      continue;
    }
    if (sample.op === 'refine_local' && current) {
      pending.set(sample.object, { ...current, technique: 'local_refine' });
    } else if ((sample.op === 'add_sdf_mesh' || sample.op === 'edit_sdf_mesh') && current) {
      pending.set(sample.object, { ...current, technique: current.technique ?? 'change_params' });
    }
    if (sample.quality.preserved === true && current?.defect &&
        ['refine_local', 'edit_sdf_mesh', 'add_sdf_mesh'].includes(sample.op)) {
      const technique = sample.op === 'refine_local' || current.technique === 'local_refine' ? 'local_refine'
        : current.technique ?? 'change_params';
      cases.push({
        technique,
        caseId: sample.object + ':' + sample.situation.defectClass + ':' + (sample.cost.vertices ?? 'na'),
        object: sample.object,
        situation: current.defect.situation,
        quality: sample.quality,
        cost: sample.cost
      });
      pending.delete(sample.object);
    }
  }
  return cases;
}

export function createConstructionMethodLibrary({ projectMemoryStore, projectId, missionId = null, runId = null } = {}) {
  if (!projectMemoryStore?.remember || !projectMemoryStore?.list) fail('CONSTRUCTION_METHOD_STORE_REQUIRED');
  const methods = new Map();
  const revoked = new Set();
  const persist = (record, lifecycle) => projectMemoryStore.remember({
    projectId, kind: 'lesson', by: 'agent',
    text: ('Verified construction method ' + record.methodId + ' ' + record.identity.slice(0, 12)).slice(0, 400),
    source: { missionId, runId },
    metadata: {
      schema: CONSTRUCTION_METHOD_SCHEMA, projectId, lifecycle,
      method: { ...record }
    }
  });
  return {
    async hydrate() {
      methods.clear();
      revoked.clear();
      for (const row of await projectMemoryStore.list({ projectId })) {
        const method = row?.metadata?.method;
        if (row?.status !== 'active' || row.metadata?.schema !== CONSTRUCTION_METHOD_SCHEMA || method?.schema !== CONSTRUCTION_METHOD_SCHEMA) continue;
        if (row.metadata.lifecycle === 'revoked') revoked.add(method.identity);
        methods.set(method.identity, method);
      }
      return this.list().length;
    },
    list() {
      return [...methods.values()].filter(item => !revoked.has(item.identity));
    },
    get(identity) {
      return methods.get(identity) ?? null;
    },
    async remember(record) {
      if (record?.schema !== CONSTRUCTION_METHOD_SCHEMA) fail('CONSTRUCTION_METHOD_INVALID');
      if (revoked.has(record.identity)) fail('CONSTRUCTION_METHOD_REVOKED');
      if (!SHA256.test(record.evidenceDigest ?? '') || digestValue(evidenceBody(record)) !== record.evidenceDigest ||
          digestValue(identityBody(record)) !== record.identity) fail('CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');
      await persist(record, 'stored');
      methods.set(record.identity, record);
      return record;
    },
    async revoke(identity, reason = 'revoked') {
      const record = methods.get(identity);
      if (!record) fail('CONSTRUCTION_METHOD_MISSING');
      await persist(record, 'revoked');
      revoked.add(identity);
      return { status: 'revoked', identity, reason: String(reason).slice(0, 80) };
    },
    assess(identity, context) {
      return assessConstructionMethodReuse(methods.get(identity), { ...context, revoked: revoked.has(identity) });
    },
    select(situation, { environmentDigest, now = Date.now() } = {}) {
      const ranked = this.list()
        .map(record => ({ record, decision: this.assess(record.identity, { situation, environmentDigest, now }) }))
        .filter(item => item.decision.reusable)
        .sort((left, right) => (right.record.quality?.coveragePercent ?? 0) - (left.record.quality?.coveragePercent ?? 0));
      return ranked[0]?.decision ?? refuse(this.list().length ? 'CONSTRUCTION_METHOD_PRECONDITION_FAILED' : 'CONSTRUCTION_METHOD_MISSING');
    }
  };
}

export async function ingestVerifiedConstructionCases(library, rows, { environmentDigest, origin = null } = {}) {
  if (!library?.remember) fail('CONSTRUCTION_METHOD_STORE_REQUIRED');
  await library.hydrate();
  const grouped = new Map();
  for (const item of verifiedCasesFromReceipts(rows)) {
    const methodId = item.technique === 'local_refine' ? 'local_refine_sampling' : 'rebuild_structural_features';
    const list = grouped.get(methodId) ?? [];
    list.push(item);
    grouped.set(methodId, list);
  }
  for (const item of verifiedStructuralCasesFromReceipts(rows)) {
    const list = grouped.get('sdf_fuse_disconnected') ?? [];
    list.push(item);
    grouped.set('sdf_fuse_disconnected', list);
  }
  for (const item of verifiedTransitionCasesFromReceipts(rows)) {
    const list = grouped.get('sdf_smooth_transition') ?? [];
    list.push(item);
    grouped.set('sdf_smooth_transition', list);
  }
  let stored = 0;
  for (const [methodId, cases] of grouped) {
    const now = Date.now();
    const histories = library.list().filter(item => Number.isFinite(Date.parse(item.storedAt)) && Date.parse(item.storedAt) <= now && now - Date.parse(item.storedAt) <= CONSTRUCTION_METHOD_MAX_AGE_MS && item.methodId === methodId && item.environmentDigest === environmentDigest && item.version === '1.0.0' && item.technique === cases[0].technique && digestValue(identityBody(item)) === item.identity && digestValue(evidenceBody(item)) === item.evidenceDigest);
    const existing = histories.slice().sort((a,b) => Date.parse(b.storedAt) - Date.parse(a.storedAt))[0];
    const merged = [];
    const seen = new Set();
    for (const item of [...histories.flatMap(history => history.verifiedCases), ...cases]) {
      const key = JSON.stringify([item.object, item.caseId]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    const record = createConstructionMethodRecord({
      methodId,
      technique: cases[0].technique,
      environmentDigest,
      verifiedCases: merged,
      knownFailures: [...new Map(histories.flatMap(history => history.knownFailures ?? []).map(item => [JSON.stringify([item.object,item.reason]),item])).values()],
      lessons: [...new Map(histories.flatMap(history => history.lessons ?? []).map(item => [JSON.stringify([item.claim,item.status,item.measurement]),item])).values()],
      quality: cases.at(-1).quality,
      cost: cases.at(-1).cost,
      origin: origin ?? existing?.origin ?? null
    });
    if (!existing || existing.verifiedCases.length !== record.verifiedCases.length) {
      await library.remember(record);
      stored += 1;
    }
  }
  return { stored, methods: library.list().length };
}


// Advisory performance comparison: never extrapolate across an unobserved
// crossover or treat missing timings as zero. Correctness admission is separate.
export function compareConstructionPerformance(records, { situation, environmentDigest, now = Date.now() } = {}) {
  const size = situation?.vertices;
  if (!Number.isFinite(size) || size <= 0) return { status: 'experiment_required', reason: 'WORKLOAD_UNMEASURED' };
  const eligible = (Array.isArray(records) ? records : []).filter(record =>
    assessConstructionMethodReuse(record, { situation, environmentDigest, now }).reusable);
  if (eligible.length < 2) return { status: 'experiment_required', reason: 'ALTERNATIVES_UNMEASURED' };
  const current = situationFromMeasurement(situation);
  const profiles = eligible.map(record => {
    const samples = record.verifiedCases.filter(item =>
      item.situation.defectClass === current.defectClass &&
      item.situation.hardTransition === current.hardTransition &&
      item.situation.primitiveFusionCeiling === current.primitiveFusionCeiling &&
      item.situation.disconnected === current.disconnected &&
      item.situation.thinWall === (situation.thinWall === true) &&
      item.situation.cavity === (situation.cavity === true) &&
      Number.isFinite(item.situation.vertices) && item.situation.vertices > 0 &&
      Number.isFinite(item.cost.elapsedMs) && item.cost.elapsedMs > 0);
    const lower = samples.filter(item => item.situation.vertices <= size).sort((a,b) => b.situation.vertices-a.situation.vertices)[0];
    const upper = samples.filter(item => item.situation.vertices >= size).sort((a,b) => a.situation.vertices-b.situation.vertices)[0];
    if (!lower || !upper) return null;
    const bracket = samples.filter(item => item.situation.vertices >= lower.situation.vertices && item.situation.vertices <= upper.situation.vertices);
    const timings = bracket.map(item => item.cost.elapsedMs);
    return { identity: record.identity, minMs: Math.min(...timings), maxMs: Math.max(...timings) };
  });
  if (profiles.some(item => !item)) return { status: 'experiment_required', reason: 'WORKLOAD_OUTSIDE_EVIDENCE' };
  const winners = profiles.filter(item => profiles.every(other => other === item || item.maxMs < other.minMs));
  return winners.length === 1
    ? { status: 'advisory_preference', identity: winners[0].identity, profiles, requiresVerification: true }
    : { status: 'experiment_required', reason: 'PERFORMANCE_RANGES_OVERLAP', profiles };
}
