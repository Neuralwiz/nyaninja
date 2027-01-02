import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessConstructionMethodReuse,
  createConstructionMethodLibrary,
  createConstructionMethodRecord,
  ingestVerifiedConstructionCases,
  verifiedCasesFromReceipts,
  verifiedStructuralCasesFromReceipts,
  verifiedTransitionCasesFromReceipts,
  situationFromMeasurement,
  SWEPT_SKELETON_LESSONS
} from '../src/core/construction-method-memory.mjs';
import { constructionFeedback } from '../src/core/construction-finish-guard.mjs';
import { createDurableObjectProjectMemoryStore, selectProjectMemoryForMission } from '../src/core/project-memory.mjs';

const environmentDigest = 'a'.repeat(64);
const otherEnvironment = 'b'.repeat(64);

function memory() {
  const rows = [];
  return {
    rows,
    async remember(record) { rows.push({ ...record, status: 'active' }); return record; },
    async list() { return rows; }
  };
}

function measurement({
  object, lostFeatures = [], coveragePercent = 100, vertices = 400, maxVertices = 6000,
  preserved = lostFeatures.length === 0, thinWall = true, cavity = true
} = {}) {
  return {
    object,
    lostFeatures,
    coveragePercent,
    vertices,
    maxVertices,
    preserved,
    thinWall,
    cavity
  };
}

function invokeReceipt({ object, resolution, lostFeatures, coveragePercent, vertices, maxVertices, op = 'add_sdf_mesh' }) {
  return {
    kind: 'tool',
    name: 'application_invoke',
    status: 'ok',
    input: { operations: [{ op, args: { name: object, resolution, maxVertices, primitives: [] } }] },
    output: {
      status: 'ok',
      operationResults: [{
        op,
        output: {
          name: object,
          resolution,
          meshingResolution: resolution,
          vertices,
          coverage: { percent: coveragePercent, missP95: coveragePercent < 95 ? 0.08 : 0.001, missMax: coveragePercent < 95 ? 0.2 : 0.002 },
          featureReport: {
            lostFeatures,
            preserved: lostFeatures.length === 0,
            thinWalls: { lost: lostFeatures.includes('lost_thin_wall'), fieldMinThickness: 0.02 },
            cavities: { lostCavity: lostFeatures.includes('lost_cavity'), enclosedCavitySamples: 40 }
          },
          tradeoff: { maxVertices, vertices }
        }
      }]
    }
  };
}

test('one verified object cannot generalize a construction method', async () => {
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'p1' });
  const record = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: [{
      caseId: 'cup-1',
      object: 'Cup',
      situation: situationFromMeasurement(measurement({ object: 'Cup', lostFeatures: ['lost_sharp_edges'] })),
      quality: { coveragePercent: 100, preserved: true },
      cost: { vertices: 1440, elapsedMs: 1200 }
    }],
    quality: { coveragePercent: 100, preserved: true },
    cost: { vertices: 1440, elapsedMs: 1200 }
  });
  await library.remember(record);
  const unseen = situationFromMeasurement(measurement({ object: 'Tray', lostFeatures: ['lost_sharp_edges'] }));
  const decision = library.assess(record.identity, { situation: unseen, environmentDigest });
  assert.equal(decision.reusable, false);
  assert.equal(decision.reason, 'CONSTRUCTION_METHOD_INSUFFICIENT_CASES');
});

test('two verified cases reuse on an unseen matching situation and refuse when preconditions fail', async () => {
  const store = memory();
  const library = createConstructionMethodLibrary({ projectMemoryStore: store, projectId: 'p1', missionId: 'mission-a' });
  const cup = {
    caseId: 'cup-1',
    object: 'Cup',
    situation: situationFromMeasurement(measurement({ object: 'Cup', lostFeatures: ['lost_sharp_edges', 'small_details_below_sampling'] })),
    quality: { coveragePercent: 100, preserved: true },
    cost: { vertices: 1440, elapsedMs: 1800 }
  };
  const shell = {
    caseId: 'shell-1',
    object: 'Shell',
    situation: situationFromMeasurement(measurement({ object: 'Shell', lostFeatures: ['lost_sharp_edges'] })),
    quality: { coveragePercent: 99.2, preserved: true },
    cost: { vertices: 2309, elapsedMs: 2100 }
  };
  const record = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: [cup, shell],
    knownFailures: [],
    quality: { coveragePercent: 99.2, preserved: true },
    cost: { vertices: 2309, elapsedMs: 2100 },
    origin: { missionId: 'mission-a', runId: 'run-a' }
  });
  await library.remember(record);

  const restored = createConstructionMethodLibrary({ projectMemoryStore: store, projectId: 'p1', missionId: 'mission-b' });
  assert.equal(await restored.hydrate(), 1);
  const unseen = situationFromMeasurement(measurement({ object: 'Tray', lostFeatures: ['lost_sharp_edges'] }));
  const reused = restored.select(unseen, { environmentDigest });
  assert.equal(reused.reusable, true, JSON.stringify(reused));
  assert.equal(reused.technique, 'local_refine');
  assert.equal(reused.nextAction, 'local_refine_or_change_params');
  assert.equal(reused.grantsPermission, false);

  const tightBudget = situationFromMeasurement(measurement({
    object: 'Tray', lostFeatures: ['lost_sharp_edges'], vertices: 5900, maxVertices: 6000
  }));
  assert.equal(restored.assess(record.identity, { situation: tightBudget, environmentDigest }).reason, 'CONSTRUCTION_METHOD_PRECONDITION_FAILED');

  const structural = situationFromMeasurement(measurement({
    object: 'Tray', lostFeatures: ['lost_cavity'], coveragePercent: 62, thinWall: true, cavity: true
  }));
  assert.equal(restored.assess(record.identity, { situation: structural, environmentDigest }).reason, 'CONSTRUCTION_METHOD_PRECONDITION_FAILED');

  const solid = situationFromMeasurement(measurement({
    object: 'Block', lostFeatures: ['lost_sharp_edges'], thinWall: false, cavity: false
  }));
  assert.equal(restored.assess(record.identity, { situation: solid, environmentDigest }).reason, 'CONSTRUCTION_METHOD_PRECONDITION_FAILED');

  assert.equal(assessConstructionMethodReuse(record, { situation: unseen, environmentDigest: otherEnvironment }).reason, 'CONSTRUCTION_METHOD_ENVIRONMENT_CHANGED');
  assert.equal(JSON.stringify(record).includes('vertices":['), false);
  assert.equal(record.creativeOutput, undefined);
});

test('receipt ingest records verified cases from independent measurements only', async () => {
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'p1' });
  const rows = [
    invokeReceipt({ object: 'Cup', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 100, vertices: 400, maxVertices: 6000 }),
    invokeReceipt({ object: 'Cup', resolution: 24, lostFeatures: [], coveragePercent: 100, vertices: 1440, maxVertices: 6000, op: 'refine_local' }),
    invokeReceipt({ object: 'Shell', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 100, vertices: 500, maxVertices: 6000 }),
    invokeReceipt({ object: 'Shell', resolution: 24, lostFeatures: [], coveragePercent: 99.5, vertices: 2309, maxVertices: 6000, op: 'refine_local' })
  ];
  const ingested = await ingestVerifiedConstructionCases(library, rows, { environmentDigest });
  assert.equal(ingested.stored, 1);
  const unseen = situationFromMeasurement(measurement({ object: 'Tray', lostFeatures: ['small_details_below_sampling'] }));
  const selected = library.select(unseen, { environmentDigest });
  assert.equal(selected.reusable, true, JSON.stringify(selected));
  assert.equal(selected.verifiedCases, 2);
});

test('project memory keeps a construction method available to a later mission', async () => {
  let rows = new Map();
  const storage = {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '' } = {}) { return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator](); }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
  const projectId = 'c'.repeat(32);
  const store = createDurableObjectProjectMemoryStore({ storage });
  const library = createConstructionMethodLibrary({ projectMemoryStore: store, projectId, missionId: 'mission-a' });
  const record = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: [
      { caseId: 'cup-1', object: 'Cup', situation: situationFromMeasurement(measurement({ object: 'Cup', lostFeatures: ['lost_sharp_edges'] })), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1440 } },
      { caseId: 'shell-1', object: 'Shell', situation: situationFromMeasurement(measurement({ object: 'Shell', lostFeatures: ['lost_sharp_edges'] })), quality: { coveragePercent: 99, preserved: true }, cost: { vertices: 2309 } }
    ],
    quality: { coveragePercent: 99, preserved: true },
    cost: { vertices: 2309 }
  });
  await library.remember(record);
  const later = selectProjectMemoryForMission(await store.list({ projectId }), { missionId: 'mission-b' });
  assert.equal(later.some(item => item.metadata?.schema === 'nyaninja/construction-method/v1' && item.metadata.method.identity === record.identity), true);
});

test('finish guard reuses a verified construction method on an unseen matching defect', () => {
  const record = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: [
      { caseId: 'cup-1', object: 'Cup', situation: situationFromMeasurement(measurement({ object: 'Cup', lostFeatures: ['lost_sharp_edges'] })), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 1440 } },
      { caseId: 'shell-1', object: 'Shell', situation: situationFromMeasurement(measurement({ object: 'Shell', lostFeatures: ['lost_sharp_edges'] })), quality: { coveragePercent: 99, preserved: true }, cost: { vertices: 2309 } }
    ],
    quality: { coveragePercent: 99, preserved: true },
    cost: { vertices: 2309 }
  });
  const rows = [invokeReceipt({
    object: 'Tray', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 100, vertices: 420, maxVertices: 6000
  })];
  const tools = ['application_discover', 'application_invoke'];
  const goal = 'Skapa en interaktiv 3D-modell med gånganimation';
  const withoutMemory = constructionFeedback(rows, goal, tools);
  const withMemory = constructionFeedback(rows, goal, tools, { constructionMethods: [record], environmentDigest });
  assert.equal(withoutMemory.methodEscalation.nextAction, 'local_refine_or_change_params');
  assert.equal(withMemory.methodEscalation.reusedMethod.identity, record.identity);
  assert.equal(withMemory.methodEscalation.nextAction, 'local_refine_or_change_params');
  const tight = [invokeReceipt({
    object: 'Tray', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 100, vertices: 5900, maxVertices: 6000
  })];
  const refused = constructionFeedback(tight, goal, tools, { constructionMethods: [record], environmentDigest });
  assert.equal(refused.methodEscalation.reusedMethod, null);
  assert.notEqual(refused.methodEscalation.nextAction, 'local_refine_or_change_params');
});


test('method reuse refuses changed or legacy unbound evidence even when contract identity matches', async () => {
  const cases = ['Cup', 'Shell'].map(object => ({
    caseId: object.toLowerCase() + '-verified',
    object,
    situation: situationFromMeasurement(measurement({ object, lostFeatures: ['lost_sharp_edges'] })),
    quality: { coveragePercent: 99, preserved: true },
    cost: { vertices: 1100, elapsedMs: 1200 }
  }));
  const record = createConstructionMethodRecord({
    methodId: 'local_refine_sampling',
    technique: 'local_refine',
    environmentDigest,
    verifiedCases: cases,
    quality: { coveragePercent: 99, preserved: true }
  });
  const situation = situationFromMeasurement(measurement({ object: 'Other', lostFeatures: ['lost_sharp_edges'] }));
  const context = { situation, environmentDigest };
  assert.equal(assessConstructionMethodReuse(record, context).reusable, true);

  const changedCase = structuredClone(record);
  changedCase.verifiedCases[0].quality.preserved = false;
  assert.equal(changedCase.identity, record.identity);
  assert.equal(assessConstructionMethodReuse(changedCase, context).reason, 'CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');

  const concealedFailure = structuredClone(record);
  concealedFailure.knownFailures.push({ reason: 'failed', object: 'Other' });
  assert.equal(assessConstructionMethodReuse(concealedFailure, context).reason, 'CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');

  const changedQuality = structuredClone(record);
  changedQuality.quality.coveragePercent = 100;
  assert.equal(assessConstructionMethodReuse(changedQuality, context).reason, 'CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');

  const legacy = structuredClone(record);
  delete legacy.evidenceDigest;
  assert.equal(assessConstructionMethodReuse(legacy, context).reason, 'CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');

  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'evidence-binding' });
  await assert.rejects(library.remember(changedCase), /CONSTRUCTION_METHOD_EVIDENCE_UNBOUND/);
  await assert.rejects(library.remember(legacy), /CONSTRUCTION_METHOD_EVIDENCE_UNBOUND/);
  await library.remember(record);
  assert.equal(library.select(situation, { environmentDigest }).reusable, true);
});

test('construction learning cannot join failure and repair across different runs', () => {
  const failed = { ...invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 99, vertices: 400, maxVertices: 6000 }), runId: 'run-before', missionId: 'mission-a' };
  const repaired = { ...invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: [], coveragePercent: 100, vertices: 800, maxVertices: 6000, op: 'refine_local' }), runId: 'run-after', missionId: 'mission-a' };
  assert.deepEqual(verifiedCasesFromReceipts([failed, repaired]), []);
  assert.deepEqual(verifiedCasesFromReceipts([failed, { ...repaired, runId: null }]), []);
  const valid = verifiedCasesFromReceipts([failed, { ...repaired, runId: 'run-before' }]);
  assert.equal(valid.length, 1);
  assert.equal(valid[0].technique, 'local_refine');
});

test('construction learning requires a real matching repair operation, not a read-only observation', () => {
  const failed = invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 99, vertices: 400, maxVertices: 6000 });
  const inspected = invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: [], coveragePercent: 100, vertices: 400, maxVertices: 6000, op: 'inspect' });
  assert.deepEqual(verifiedCasesFromReceipts([failed, inspected]), []);
  const malformed = invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: [], coveragePercent: 100, vertices: 800, maxVertices: 6000, op: 'refine_local' });
  malformed.input.operations[0].op = 'inspect';
  assert.deepEqual(verifiedCasesFromReceipts([failed, malformed]), []);
});

test('a below-threshold coverage report cannot count as independently preserved quality', () => {
  const failed = invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 100, vertices: 400, maxVertices: 6000 });
  const lowCoverage = invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: [], coveragePercent: 80, vertices: 800, maxVertices: 6000, op: 'refine_local' });
  assert.deepEqual(verifiedCasesFromReceipts([failed, lowCoverage]), []);
  const goodCoverage = invokeReceipt({ object: 'Creature', resolution: 24, lostFeatures: [], coveragePercent: 98, vertices: 800, maxVertices: 6000, op: 'refine_local' });
  assert.equal(verifiedCasesFromReceipts([failed, goodCoverage]).length, 1);
});


function structuralReceipt({ part = 'mantle', object = 'Body', runId = 'a', status = 'failed', fused = false, bound = true } = {}) {
  return {
    kind: 'tool', name: 'application_invoke', status: 'ok', runId,
    input: { operations: [{ op: fused ? 'add_sdf_mesh' : 'inspect', args: { name: 'Assembly' } }] },
    output: {
      status: 'ok', sceneDigest: 'a'.repeat(64),
      structuralVerification: {
        status,
        bindings: bound ? [{ part, objects: [object] }] : [],
        unsatisfied: status === 'failed' ? [{ kind: 'connected', part }] : []
      }
    }
  };
}

test('mixed-assembly disconnect is attributed to the measured defective part, not the first binding', () => {
  const failed = {
    kind: 'tool', name: 'application_invoke', status: 'ok', runId: 'a',
    output: {
      status: 'ok',
      structuralVerification: {
        status: 'failed',
        bindings: [
          { part: 'head', objects: ['Head'] },
          { part: 'body', objects: ['Body'] },
          { part: 'arm', objects: ['ArmL', 'ArmR'] },
          { part: 'leg', objects: ['LegL', 'LegR'] }
        ],
        unsatisfied: [{ kind: 'connected', reason: 'PARTS_NOT_IN_CONTACT', gaps: [{ a: 'Body', b: 'ArmL', distance: 0.18 }] }]
      },
      geometryMeasurements: {
        connected: { status: 'measured', connected: false, gaps: [{ a: 'Body', b: 'ArmL', distance: 0.18 }] },
        pairs: [
          { kind: 'non_penetration', a: 'Head', b: 'Body', distance: 0, penetrating: false },
          { kind: 'non_penetration', a: 'Body', b: 'ArmR', distance: 0, penetrating: false },
          { kind: 'non_penetration', a: 'Body', b: 'LegL', distance: 0, penetrating: false },
          { kind: 'non_penetration', a: 'Body', b: 'LegR', distance: 0, penetrating: false },
          { kind: 'non_penetration', a: 'Body', b: 'ArmL', distance: 0.18, penetrating: false }
        ]
      }
    }
  };
  const repairedArm = {
    kind: 'tool', name: 'application_invoke', status: 'ok', runId: 'a',
    input: { operations: [{ op: 'add_sdf_mesh', args: { name: 'ArmL' } }] },
    output: {
      status: 'ok', sceneDigest: 'b'.repeat(64),
      structuralVerification: {
        status: 'passed',
        bindings: [
          { part: 'head', objects: ['Head'] },
          { part: 'body', objects: ['Body'] },
          { part: 'arm', objects: ['ArmL', 'ArmR'] },
          { part: 'leg', objects: ['LegL', 'LegR'] }
        ]
      }
    }
  };
  const cases = verifiedStructuralCasesFromReceipts([failed, repairedArm]);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].object, 'ArmL');
  assert.notEqual(cases[0].object, 'Head');
});

test('assembly-only disconnect without a measured part identity is not learned as the first binding', () => {
  const failed = {
    kind: 'tool', name: 'application_invoke', status: 'ok', runId: 'a',
    output: {
      status: 'ok',
      structuralVerification: {
        status: 'failed',
        bindings: [
          { part: 'head', objects: ['Head'] },
          { part: 'arm', objects: ['ArmL'] }
        ],
        unsatisfied: [{ kind: 'connected', reason: 'PARTS_NOT_IN_CONTACT', gaps: [] }]
      },
      geometryMeasurements: { connected: { status: 'measured', connected: false, gaps: [] } }
    }
  };
  const repaired = {
    kind: 'tool', name: 'application_invoke', status: 'ok', runId: 'a',
    input: { operations: [{ op: 'add_sdf_mesh', args: { name: 'Assembly' } }] },
    output: {
      status: 'ok', sceneDigest: 'c'.repeat(64),
      structuralVerification: {
        status: 'passed',
        bindings: [
          { part: 'head', objects: ['Head'] },
          { part: 'arm', objects: ['ArmL'] }
        ]
      }
    }
  };
  assert.deepEqual(verifiedStructuralCasesFromReceipts([failed, repaired]), []);
});

test('structural learning requires verified same-part repair within the same run', () => {
  const failed = structuralReceipt();
  const valid = structuralReceipt({ object: 'FusedBody', status: 'passed', fused: true });
  assert.equal(verifiedStructuralCasesFromReceipts([failed, valid]).length, 1);
  assert.deepEqual(verifiedStructuralCasesFromReceipts([failed, { ...valid, runId: 'b' }]), []);
  assert.deepEqual(verifiedStructuralCasesFromReceipts([failed, structuralReceipt({ part: 'arm', object: 'Arm', status: 'passed', fused: true })]), []);
  assert.deepEqual(verifiedStructuralCasesFromReceipts([failed, structuralReceipt({ status: 'failed', fused: true })]), []);
  assert.deepEqual(verifiedStructuralCasesFromReceipts([failed, structuralReceipt({ status: 'passed', fused: true, bound: false })]), []);
});

function transitionReceipt({ object = 'Assembly', runId = 'a', hard = true, measured = true, repaired = false } = {}) {
  return {
    kind: 'tool', name: 'application_invoke', status: 'ok', runId,
    input: { operations: [{ op: repaired ? 'add_sdf_mesh' : 'inspect', method: repaired ? 'sdf_smooth_transition' : null, args: { name: object } }] },
    output: { status: 'ok', sceneDigest: 'b'.repeat(64), transitions: {
      status: measured ? 'measured' : 'not_run', object, hardTransitions: hard ? [{ defect: 'neck' }] : [], vertices: 2000
    } }
  };
}

test('transition learning rejects unrelated scenes, targets, and unmeasured quality', () => {
  const failed = transitionReceipt();
  const success = transitionReceipt({ hard: false, repaired: true });
  assert.equal(verifiedTransitionCasesFromReceipts([failed, success]).length, 1);
  assert.deepEqual(verifiedTransitionCasesFromReceipts([failed, { ...success, runId: 'b' }]), []);
  assert.deepEqual(verifiedTransitionCasesFromReceipts([failed, transitionReceipt({ object: 'Other', hard: false, repaired: true })]), []);
  assert.deepEqual(verifiedTransitionCasesFromReceipts([failed, transitionReceipt({ hard: false, repaired: true, measured: false })]), []);
});

test('Method Memory keeps the swept-root lessons bound to the stored method', async () => {
  const record = createConstructionMethodRecord({
    methodId: 'sdf_swept_skeleton',
    technique: 'change_method',
    environmentDigest,
    verifiedCases: [
      { caseId: 'showcase', object: 'Assembly', situation: situationFromMeasurement({ object: 'Assembly', primitiveFusionCeiling: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 9800, elapsedMs: 129796 } },
      { caseId: 'trunk', object: 'Trunk', situation: situationFromMeasurement({ object: 'Trunk', primitiveFusionCeiling: true }), quality: { coveragePercent: 100, preserved: true }, cost: { vertices: 4200 } }
    ],
    lessons: SWEPT_SKELETON_LESSONS,
    cost: { vertices: 9800, elapsedMs: 129796 }
  });
  assert.equal(record.lessons.some(item => item.status === 'refuted' && /Glance angle and sibling spacing/.test(item.claim)), true);
  assert.equal(record.lessons.some(item => item.status === 'supported' && /local-normal exit/.test(item.claim)), true);
  assert.equal(record.lessons.some(item => item.status === 'open' && /crease/.test(item.claim) && /0\.2498/.test(item.measurement)), true);
  assert.equal(record.lessons.some(item => /129796/.test(item.measurement) && /300000/.test(item.measurement)), true);
  assert.equal(record.lessons.some(item => item.status === 'refuted' && /regressed root metrics/.test(item.measurement)), true);
  assert.equal(record.lessons.some(item => item.status === 'refuted' && /1\.91 to 1\.58/.test(item.measurement) && /0\.161 to 0\.274/.test(item.measurement) && /864s/.test(item.measurement)), true);
  assert.equal(record.lessons.some(item => item.status === 'refuted' && /0\.274 to 0\.155/.test(item.measurement) && /1\.777 to 1\.675/.test(item.measurement)), true);
  assert.equal(record.lessons.some(item => item.status === 'refuted' && /shell rose 0\.173 to 0\.177/.test(item.measurement)), true);
  assert.equal(record.lessons.some(item => item.status === 'open' && /rederived-1\.18 passed hierarchy/.test(item.measurement) && /A flare fell about 9%/.test(item.measurement) && /C junction rose about 25%/.test(item.measurement)), true);
  assert.equal(record.cost.elapsedMs, 129796);
  const library = createConstructionMethodLibrary({ projectMemoryStore: memory(), projectId: 'swept-lessons' });
  await library.remember(record);
  assert.equal(library.list()[0].lessons.length, SWEPT_SKELETON_LESSONS.length);
  const tampered = structuredClone(record);
  tampered.lessons[0].status = 'supported';
  assert.equal(assessConstructionMethodReuse(tampered, {
    situation: situationFromMeasurement({ object: 'Assembly', primitiveFusionCeiling: true }),
    environmentDigest
  }).reason, 'CONSTRUCTION_METHOD_EVIDENCE_UNBOUND');
});

test('future-dated method evidence or invalid observation clocks cannot authorize reuse', () => {
  const now = Date.now();
  const situation = measurement({ object: 'Tray', lostFeatures: ['lost_sharp_edges'] });
  const make = storedAt => createConstructionMethodRecord({
    methodId: 'local_refine_sampling', technique: 'local_refine', environmentDigest, storedAt,
    verifiedCases: ['Cup', 'Shell'].map(object => ({
      object, situation: measurement({ object, lostFeatures: ['lost_sharp_edges'] }),
      quality: { preserved: true, coveragePercent: 100 }
    }))
  });
  assert.equal(assessConstructionMethodReuse(make(now + 1000), { environmentDigest, now, situation }).reason, 'CONSTRUCTION_METHOD_STALE');
  assert.equal(assessConstructionMethodReuse(make(now), { environmentDigest, now: NaN, situation }).reason, 'CONSTRUCTION_METHOD_STALE');
  assert.equal(assessConstructionMethodReuse(make(now), { environmentDigest, now, situation }).reusable, true);
});

test('a configured vertex limit is not a measured vertex count', () => {
  const defect = invokeReceipt({ object: 'Cup', resolution: 24, lostFeatures: ['lost_sharp_edges'], coveragePercent: 100, maxVertices: 6000 });
  const repair = invokeReceipt({ object: 'Cup', resolution: 24, lostFeatures: [], coveragePercent: 100, vertices: 1440, maxVertices: 6000, op: 'refine_local' });
  repair.output.operationResults[0].output.meshingElapsedMs = -10;
  const [learned] = verifiedCasesFromReceipts([defect, repair]);
  assert.equal(learned.situation.vertices, null);
  assert.equal(learned.situation.maxVertices, 6000);
  assert.equal(learned.situation.remainingVertices, null);
  assert.equal(learned.cost.elapsedMs, null);
});

test('revocation survives a stale method library attempting to restore the previous record', async () => {
  const data = new Map();
  const storage = {
    kv: {
      get: key => structuredClone(data.get(key)),
      put: (key, value) => data.set(key, structuredClone(value)),
      delete: key => data.delete(key),
      list: ({ prefix = '' } = {}) => [...data.entries()].filter(([key]) => key.startsWith(prefix))[Symbol.iterator]()
    },
    transactionSync: callback => callback()
  };
  const projectId = 'c'.repeat(32);
  const store = createDurableObjectProjectMemoryStore({ storage });
  const first = createConstructionMethodLibrary({ projectMemoryStore: store, projectId });
  const stale = createConstructionMethodLibrary({ projectMemoryStore: store, projectId });
  const record = createConstructionMethodRecord({
    methodId: 'local_refine_sampling', technique: 'local_refine', environmentDigest,
    verifiedCases: ['Cup', 'Shell'].map(object => ({
      object, situation: measurement({ object, lostFeatures: ['lost_sharp_edges'] }),
      quality: { preserved: true, coveragePercent: 100 }
    }))
  });
  await first.remember(record);
  await stale.hydrate();
  await first.revoke(record.identity);
  await assert.rejects(first.remember(record), /CONSTRUCTION_METHOD_REVOKED/);
  await assert.rejects(stale.remember(record), /CONSTRUCTION_METHOD_REVOKED/);
  const fresh = createConstructionMethodLibrary({ projectMemoryStore: store, projectId });
  await fresh.hydrate();
  assert.equal(fresh.list().length, 0);
  assert.equal(fresh.assess(record.identity, { environmentDigest, situation: measurement({ object: 'Tray', lostFeatures: ['lost_sharp_edges'] }) }).reason, 'CONSTRUCTION_METHOD_REVOKED');
});
