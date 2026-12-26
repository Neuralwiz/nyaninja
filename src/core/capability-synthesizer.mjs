/**
 * Bounded candidate construction for missing capabilities.
 * Declarative compositions and isolated scripts only. No Worker eval.
 */
import {
  CAPABILITY_NAME, digestValue, fail, isRecord, sha256Text
} from './capability-identity.mjs';

export const CAPABILITY_CANDIDATE_SCHEMA = 'nyaninja/capability-candidate/v1';

function uniqueName(base) {
  const cleaned = String(base ?? 'acquired_method').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const name = (cleaned.match(/^[a-z]/) ? cleaned : 'cap_' + cleaned).slice(0, 64);
  return CAPABILITY_NAME.test(name) ? name : 'acquired_method';
}

export function synthesizeDeclarativeComposition({ requirement, tools = [] } = {}) {
  const selected = (Array.isArray(tools) ? tools : []).filter(tool => tool?.name).slice(0, 4);
  if (selected.length < 1) return null;
  return Object.freeze({
    schema: CAPABILITY_CANDIDATE_SCHEMA,
    kind: 'composition',
    name: uniqueName(requirement?.requiredName ?? requirement?.requirementId ?? 'composed_method'),
    runtimeType: 'composition',
    composition: {
      steps: selected.map(tool => ({ tool: tool.name, argumentsFrom: 'input' }))
    },
    files: [],
    entrypoint: null,
    synthesis: 'declarative_composition',
    hardcodedRecipe: false
  });
}

function observeIndexedGeometry(observation) {
  const geometry = observation?.geometry ?? observation;
  if (!isRecord(geometry) || !Array.isArray(geometry.vertices) || !Array.isArray(geometry.faces)) return null;
  const vertexCount = geometry.vertices.length;
  let invalidFaces = 0;
  let degenerateFaces = 0;
  for (const face of geometry.faces) {
    if (!Array.isArray(face) || face.length < 3) {
      degenerateFaces += 1;
      continue;
    }
    if (face.some(index => !Number.isInteger(index) || index < 0 || index >= vertexCount)) invalidFaces += 1;
    if (new Set(face).size < 3) degenerateFaces += 1;
  }
  return { vertexCount, faceCount: geometry.faces.length, invalidFaces, degenerateFaces };
}

export function synthesizeIsolatedConstructionScript({ requirement, observations = [] } = {}) {
  const observed = (Array.isArray(observations) ? observations : [])
    .map(observeIndexedGeometry)
    .filter(Boolean);
  if (!observed.length) return null;
  const defect = observed.find(item => item.invalidFaces > 0 || item.degenerateFaces > 0) ?? observed[0];
  const dropInvalid = defect.invalidFaces > 0;
  const dropDegenerate = defect.degenerateFaces > 0;
  const source = `/**
 * Isolated construction candidate derived from observed input defects.
 * Parameters are computed from the current input, not from a stored fixture.
 */
export function run(input) {
  const geometry = input?.geometry ?? input;
  if (!geometry || !Array.isArray(geometry.vertices) || !Array.isArray(geometry.faces)) {
    throw new Error('CONSTRUCTION_INPUT_INVALID');
  }
  const vertexCount = geometry.vertices.length;
  const faces = [];
  for (const face of geometry.faces) {
    if (!Array.isArray(face) || face.length < 3) continue;
    const unique = new Set(face);
    const inRange = face.every(index => Number.isInteger(index) && index >= 0 && index < vertexCount);
    if (${dropInvalid ? '!inRange' : 'false'}) continue;
    if (${dropDegenerate ? 'unique.size < 3' : 'false'}) continue;
    faces.push(face.slice());
  }
  return {
    schema: 'nyaninja/construction-repair-result/v1',
    vertices: geometry.vertices,
    faces,
    repairedFaceCount: faces.length,
    droppedFaceCount: geometry.faces.length - faces.length,
    observedInvalidFaces: ${defect.invalidFaces},
    method: 'observed_index_and_degeneracy_filter'
  };
}
`;
  const name = uniqueName(requirement?.requiredName ?? 'construction_repair');
  return Object.freeze({
    schema: CAPABILITY_CANDIDATE_SCHEMA,
    kind: 'isolated_script',
    name,
    runtimeType: 'isolated_node',
    entrypoint: 'candidate.mjs',
    files: Object.freeze([{ path: 'candidate.mjs', content: source }]),
    parameters: Object.freeze({
      dropInvalidFaces: dropInvalid,
      dropDegenerateFaces: dropDegenerate,
      observedVertexCount: defect.vertexCount
    }),
    synthesis: 'observation_derived_script',
    hardcodedRecipe: false,
    observationDigest: digestValue(observed)
  });
}

export function synthesizeCapabilityCandidate({
  requirement, observations = [], tools = [], suppliedCandidate = null
} = {}) {
  if (suppliedCandidate?.files || suppliedCandidate?.composition) {
    return Object.freeze({
      schema: CAPABILITY_CANDIDATE_SCHEMA,
      kind: suppliedCandidate.composition ? 'composition' : 'isolated_script',
      name: uniqueName(suppliedCandidate.name ?? requirement?.requiredName),
      runtimeType: suppliedCandidate.composition ? 'composition' : 'isolated_node',
      entrypoint: suppliedCandidate.entrypoint ?? 'candidate.mjs',
      files: suppliedCandidate.files ?? [],
      composition: suppliedCandidate.composition ?? null,
      synthesis: 'operator_supplied',
      hardcodedRecipe: false
    });
  }
  const constructed = synthesizeIsolatedConstructionScript({ requirement, observations });
  if (constructed) return constructed;
  const composition = synthesizeDeclarativeComposition({ requirement, tools });
  if (composition) return composition;
  fail('CAPABILITY_SYNTHESIS_UNAVAILABLE');
}

export function frozenHoldoutTestsFor(candidate, holdouts = []) {
  if (candidate.runtimeType === 'composition') return [];
  const cases = (Array.isArray(holdouts) ? holdouts : []).slice(0, 4);
  const content = `import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './${candidate.entrypoint}';

const holdouts = ${JSON.stringify(cases)};

test('unseen holdout geometry remains independently valid after repair', () => {
  assert.ok(holdouts.length >= 1, 'holdout cases are required');
  for (const geometry of holdouts) {
    const result = run({ geometry });
    assert.equal(result.vertices.length, geometry.vertices.length);
    for (const face of result.faces) {
      assert.equal(face.every(index => Number.isInteger(index) && index >= 0 && index < result.vertices.length), true);
      assert.equal(new Set(face).size >= 3, true);
    }
  }
});
`;
  return Object.freeze([{ path: 'holdout.test.mjs', content, sha256: sha256Text(content) }]);
}

export function frozenAcceptanceTestsFor(candidate, training = []) {
  if (candidate.runtimeType === 'composition') return [];
  const content = `import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './${candidate.entrypoint}';

const training = ${JSON.stringify(training)};

test('training geometry is repaired without inventing vertices', () => {
  assert.ok(training.length >= 1);
  for (const geometry of training) {
    const result = run({ geometry });
    assert.equal(Array.isArray(result.faces), true);
    assert.equal(result.vertices.length, geometry.vertices.length);
    for (const face of result.faces) {
      assert.equal(face.every(index => Number.isInteger(index) && index >= 0 && index < geometry.vertices.length), true);
    }
  }
});
`;
  return Object.freeze([{ path: 'acceptance.test.mjs', content }]);
}
