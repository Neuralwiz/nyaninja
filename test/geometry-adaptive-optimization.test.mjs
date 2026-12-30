import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import {
  applyGeometryParameters,
  deriveGeometryObjectives,
  discoverGeometryParameters,
  mandatoryRegression,
  optimizeGeometryConstruction,
  paretoGeometryCandidates
} from '../src/core/geometry-adaptive-optimization.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: tmpdir(),
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

function swept(requirements) {
  return compileConstructionOperations({
    requirements,
    structure: deriveCreativeGeometryStructure(requirements),
    algorithms: deriveCreativeGeometryStructure(requirements).parts.map(part => ({
      part: part.role,
      count: part.count,
      operation: 'add_sdf_mesh',
      reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
    }))
  });
}

test('parameter discovery and local edits do not depend on part names', () => {
  const compiled = swept('Build a bracket with a base plate and two supports. All parts must stay connected.');
  const parameters = discoverGeometryParameters(compiled.operations);
  assert.equal(parameters.length >= 3, true);
  assert.equal(parameters.every(item => item.id.startsWith('p') && item.kind === 'radiusScale'), true);
  const edited = applyGeometryParameters(compiled.operations, { [parameters[1].id]: 0.9 }, { mutableIds: [parameters[1].id] });
  const before = compiled.operations.find(item => item.op === 'add_sdf_mesh').args.primitives;
  const after = edited.find(item => item.op === 'add_sdf_mesh').args.primitives;
  assert.deepEqual(after[0].radii, before[0].radii);
  assert.equal(after[1].radii[0] < before[1].radii[0], true);
  assert.deepEqual(after[2].radii, before[2].radii);
});

test('mandatory regression recovers the baseline and Pareto keeps trade-offs', async () => {
  const objectives = deriveGeometryObjectives({
    connected: true,
    components: 1,
    vertices: 100,
    transitions: {
      appendageRoots: { status: 'measured', minFlareRatio: 1.4, minNeckRatio: 1.2, maxJunctionCurvature: 0.2 },
      formHierarchy: { status: 'measured', minPrimarySilhouette: 0.2, maxSecondarySilhouette: 0.3, secondaryVolumeRatio: 1.5 }
    }
  }, 'All parts must stay connected.');
  assert.equal(objectives.mandatory.some(item => item.id === 'minFlareRatio'), true);
  assert.equal(deriveGeometryObjectives({ connected: { connected: true, status: 'measured' } }, 'connected').mandatory[0].value, 1);
  assert.equal(objectives.optional.some(item => item.id === 'hierarchyMargin'), true);
  assert.equal(mandatoryRegression(
    { minFlareRatio: 1.4, maxJunctionCurvature: 0.2 },
    { minFlareRatio: 1.3, maxJunctionCurvature: 0.2 },
    objectives.mandatory
  ).some(item => item.id === 'minFlareRatio'), true);

  const front = paretoGeometryCandidates([
    { id: 'a', feasible: true, metrics: { hierarchyMargin: 0.1, maxJunctionCurvature: 0.2 } },
    { id: 'b', feasible: true, metrics: { hierarchyMargin: 0.0, maxJunctionCurvature: 0.1 } },
    { id: 'c', feasible: true, metrics: { hierarchyMargin: -0.1, maxJunctionCurvature: 0.3 } }
  ], [
    { id: 'hierarchyMargin', direction: 'maximize' },
    { id: 'maxJunctionCurvature', direction: 'minimize' }
  ]);
  assert.deepEqual(front.map(item => item.id).sort(), ['a', 'b']);

  const compiled = swept('Build a central hub with two hinged arms and a counterweight. All parts must stay connected.');
  let calls = 0;
  const result = await optimizeGeometryConstruction({
    operations: compiled.operations,
    requirements: 'Build a central hub with two hinged arms and a counterweight. All parts must stay connected.',
    maxEvaluations: 3,
    evaluate: async operations => {
      calls += 1;
      const scale = operations.find(item => item.op === 'add_sdf_mesh').args.primitives[1].radii[0];
      const baseline = compiled.operations.find(item => item.op === 'add_sdf_mesh').args.primitives[1].radii[0];
      const changed = scale !== baseline;
      return {
        status: 'ok',
        measurement: {
          connected: true,
          components: 1,
          vertices: 80,
          transitions: {
            appendageRoots: {
              status: 'measured',
              minFlareRatio: changed ? 1.1 : 1.5,
              minNeckRatio: 1.2,
              maxJunctionCurvature: 0.18
            },
            formHierarchy: {
              status: 'measured',
              minPrimarySilhouette: changed ? 0.4 : 0.2,
              maxSecondarySilhouette: 0.2,
              secondaryVolumeRatio: changed ? 0.8 : 1.4
            }
          }
        }
      };
    }
  });
  assert.equal(calls <= 3, true);
  assert.equal(result.recovered, true);
  assert.equal(result.selectedId, 'baseline');
  assert.equal(result.tradeoffs.some(item => item.regressions.some(regression => regression.id === 'minFlareRatio')), true);
  assert.equal(result.grantsPermission, false);
});

const BRIEFS = Object.freeze({
  organic: 'Build a soft bell with four trailing ribbons. All parts must stay connected.',
  branching: 'Build a trunk with four tapering branches. All parts must stay connected.',
  mechanical: 'Build a bracket with a base plate and two supports. All parts must stay connected.'
});

test('optimizer generalizes across organic, branching and mechanical constructions', { skip: !blenderAvailable }, async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'nyaninja-geometry-opt-'));
  const report = [];
  try {
    const runner = createLocalBlenderRunner({
      workspace,
      scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
    });
    for (const [kind, requirements] of Object.entries(BRIEFS)) {
      const compiled = swept(requirements);
      assert.equal(compiled.qualityPath, 'sdf_swept_skeleton', kind);
      const started = Date.now();
      const result = await optimizeGeometryConstruction({
        operations: compiled.operations,
        requirements,
        maxEvaluations: 2,
        evaluate: async operations => {
          const built = await runner.run({
            schema: 'nyaninja/blender-bridge-request/v1',
            resetScene: true,
            operations
          }, { timeoutMs: 180000 });
          const measurement = built.result?.receipts?.findLast(item => item.op === 'measure_geometry')?.output ?? null;
          return { status: built.status, reason: built.reason, measurement };
        }
      });
      assert.equal(result.status, 'measured', JSON.stringify({ kind, result }));
      assert.equal(result.recovered === true || result.tradeoffs.every(item => item.accepted === false || item.regressions.length === 0), true, JSON.stringify(result.tradeoffs));
      if (result.recovered) assert.equal(result.selectedDigest, result.baselineDigest);
      report.push({
        kind,
        recovered: result.recovered,
        evaluations: result.evaluations,
        elapsedMs: Date.now() - started,
        vertices: result.vertices,
        pareto: result.pareto,
        sensitivity: result.sensitivity.slice(0, 2)
      });
    }
    assert.equal(report.length, 3);
    assert.equal(report.every(item => item.evaluations <= 2 && item.elapsedMs > 0), true, JSON.stringify(report));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
