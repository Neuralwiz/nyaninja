import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { deriveStructuralRequirements } from '../src/core/creative-identity.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { compareVisualCandidates, observeCreativeVisuals } from '../src/core/creative-visual-observation.mjs';
import { encodePng } from '../src/core/game-asset-raster-tools.mjs';
import { composeAlgorithmMethods } from '../src/core/algorithm-composition.mjs';
import { createAlgorithmEvaluateTool } from '../src/core/algorithm-evaluate.mjs';
import { evaluateIsolatedCandidate } from '../src/core/isolated-capability-runner.mjs';
import { isolationAvailable, localCoordinator, localExecution, localRepairSandbox, repoRoot, runFixtureChat } from './support/algorithm-chat-harness.mjs';
import * as chain from './support/method-construction-chain.mjs';

const { invoke, opResult, script, deliver, exportGlb, driveChat } = chain;
const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp', scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const armContext = { length: 0.6, load: 40, modulus: 69, density: 2700 };
const armSearch = { context: armContext, baseline: { radius: 0.02 }, parameters: [{ name: 'radius', min: 0.004, max: 0.025 }],
  objective: { metric: 'mass', direction: 'minimize' }, invariants: [{ metric: 'deflection', op: 'lte', value: 6 }], adaptive: true, budget: 10 };
const developRod = extra => ({ name: 'algorithm_evaluate', args: { algorithmId: 'rod_stiffness', language: 'python', source: chain.rodSource,
  tolerance: 1e-6, ...chain.rodSuite(0), properties: chain.rodProperties, persistMethod: true, applicability: ['cantilever_rod'], ...extra } });

test('method instructions are not treated as physical parts', () => {
  const derived = deriveStructuralRequirements('Build a 3D model in Blender of a mount and an arm. Develop and verify an algorithm for the arm stiffness and search for the lightest radius.');
  assert.deepEqual(derived.parts.map(part => part.name).sort(), ['arm', 'mount']);
  assert.equal(derived.methodInstructions.length, 1);
  assert.deepEqual(deriveStructuralRequirements('Build a 3D model in Blender of a ring using the stored ring method.').parts.map(p => p.name), ['ring']);
  assert.deepEqual(deriveStructuralRequirements('Use an algorithm to build a chair with four legs.').parts.map(p => p.name).sort(), ['chair', 'leg']);
  const chair = deriveStructuralRequirements('Build a chair with four legs using an algorithm.');
  assert.equal(chair.parts.find(part => part.name === 'leg')?.count, 4);
  assert.deepEqual(chair.methodInstructions, ['using an algorithm.']);
  const kept = deriveStructuralRequirements('Build a core and an arm. The arm must be connected to the core after the method runs.');
  assert.ok(kept.constraints.some(item => item.kind === 'connected'));
});

test('a structural requirement after a method clause in the same sentence is still enforced', () => {
  const requirements = 'Build a base and a bracket using an algorithm, and the bracket must not intersect the base.';
  const derived = deriveStructuralRequirements(requirements);
  assert.deepEqual(derived.parts.map(part => part.name).sort(), ['base', 'bracket']);
  assert.deepEqual(derived.methodInstructions, ['using an algorithm']);
  const observe = penetrating => ({
    sceneDigest: 'd'.repeat(64),
    objects: ['Base', 'Bracket'].map((name, index) => {
      const z = index * (penetrating ? 0.9 : 1.1);
      return { name, type: 'MESH', location: [0, 0, z], scale: [1, 1, 1], vertices: 8, meshIdentity: String(index).repeat(64),
        worldBounds: { min: [0, 0, z], max: [1, 1, z + 1] } };
    }),
    actions: [],
    geometryMeasurements: { pairs: [{ kind: 'non_penetration', a: 'Bracket', b: 'Base', penetrating, depth: penetrating ? 0.1 : 0, distance: penetrating ? 0 : 0.1 }] }
  });
  const overlapping = verifyStructuralRequirements({ requirements, observation: observe(true) });
  assert.equal(overlapping.status, 'failed');
  assert.ok(overlapping.unsatisfied.some(item => item.kind === 'non_penetration' && item.instance === 'Bracket'));
  assert.equal(verifyStructuralRequirements({ requirements, observation: observe(false) }).status, 'passed');
});

test('projected subject bounds keep the studio stage out of render measurements', async () => {
  const width = 64, height = 64;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = x >= 24 && x < 40 && y >= 16 && y < 48;
    const value = inside ? 40 + ((x + y) % 7) * 6 : 120 + y;
    data.set([value, value, value, 255], (y * width + x) * 4);
  }
  const bytes = await encodePng({ width, height, data });
  const measure = camera => observeCreativeVisuals({ renders: [{ view: 'front', path: 'front.png', camera }], readBytes: async () => bytes,
    objects: [{ name: 'Body', type: 'MESH' }] });
  const plain = await measure({ lens: 50 });
  const framed = await measure({ lens: 50, subjects: [{ object: 'Body', bounds: [0.375, 0.25, 0.625, 0.75] }] });
  assert.equal(plain.views[0].cropped, true);
  assert.equal(framed.views[0].cropped, false);
  assert.ok(Math.abs(framed.views[0].occupancy - 0.125) < 0.01, String(framed.views[0].occupancy));
  const clipped = await measure({ lens: 50, subjects: [{ object: 'Body', bounds: [-0.1, 0.25, 0.625, 0.75] }] });
  assert.deepEqual(clipped.defects.find(item => item.kind === 'cropped_presentation').objects, ['Body']);
  assert.equal(compareVisualCandidates({ baseline: plain, candidate: framed }).reason, 'VISUAL_MEASUREMENT_METHOD_CHANGED');
  const beyondList = await measure({ lens: 50, subjects: [{ object: 'Body', bounds: [0.375, 0.25, 0.625, 0.75] }], subjectBounds: [0.375, 0.25, 1.2, 0.75], subjectCount: 17 });
  assert.equal(beyondList.views[0].cropped, true);
  const flat = await encodePng({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(150) });
  const faint = await observeCreativeVisuals({ renders: [{ view: 'front', path: 'f.png', camera: { subjects: [{ object: 'Body', bounds: [0.3, 0.3, 0.7, 0.7] }] } }], readBytes: async () => flat });
  assert.equal(faint.status, 'measured');
  assert.deepEqual(faint.defects.map(item => item.kind), ['low_subject_contrast']);
  const slender = await measure({ lens: 50, subjects: [{ object: 'Body', bounds: [0.45, 0.1, 0.5, 0.9] }] });
  assert.ok(slender.views[0].occupancy < 0.04);
  assert.equal(slender.defects.some(item => item.kind === 'weak_silhouette'), false);
});

test('a stored method can be searched on reuse and a composition can expose intermediate outputs', { skip: !isolationAvailable }, async () => {
  const coordinator = localCoordinator();
  const execution = await localExecution();
  const context = { coordinator, execution, sandbox: localRepairSandbox() };
  try {
    const developed = await driveChat(context, 'reuse-search-a', 'Develop and verify algorithm methods for rod stiffness and resonance.', [
      () => developRod(),
      () => ({ name: 'algorithm_evaluate', args: { algorithmId: 'tip_resonance', language: 'python', source: chain.resonanceSource, tolerance: 1e-6,
        ...chain.resonanceSuite, properties: chain.resonanceProperties, persistMethod: true } })
    ]);
    const [rodId, resonanceId] = developed.results.map(item => item.storedMethod?.identity);
    assert.ok(rodId && resonanceId, JSON.stringify(developed.results).slice(0, 500));
    const reuse = search => ({ name: 'algorithm_method_reuse', args: { action: 'reuse', identity: rodId, ...chain.rodSuite(0.1), search } });
    const compose = expose => ({ name: 'algorithm_method_reuse', args: { action: 'compose', algorithmId: 'mast_resonance', tolerance: 1e-6,
      steps: [{ identity: rodId }, { identity: resonanceId }], expose, ...chain.mastSuite(0), properties: chain.mastProperties,
      search: { context: { ...armContext, tipMass: 1 }, baseline: { radius: 0.02 }, parameters: [{ name: 'radius', min: 0.01, max: 0.03 }],
        objective: { metric: 'mass', direction: 'minimize' }, invariants: [{ metric: 'frequency', op: 'gte', value: 5 }], budget: 6 } } });
    const later = await driveChat(context, 'reuse-search-b', 'Reuse the stored algorithm methods and search their parameters.', [
      () => reuse(armSearch),
      () => reuse({ ...armSearch, context: { length: 0.6 } }),
      () => compose(['frequency']),
      () => compose(['mass', 'stress'])
    ]);
    const [searched, mismatch, invalid, composed] = later.results;
    assert.equal(searched.search.status, 'passed', JSON.stringify(searched).slice(0, 500));
    assert.equal(searched.search.outcome, 'improved');
    assert.match(searched.search.selectedDigest, /^[a-f0-9]{64}$/);
    assert.equal(mismatch.search.reason, 'ALGORITHM_CONTRACT_MISMATCH');
    assert.equal(invalid.reason, 'ALGORITHM_COMPOSITION_EXPOSE_INVALID');
    assert.equal(composed.status, 'passed', JSON.stringify(composed).slice(0, 500));
    assert.ok(composed.search.selected.metrics.mass > 0);
    assert.ok(composed.search.selected.metrics.frequency >= 5);
  } finally {
    execution.cleanup();
  }
});

test('JavaScript compositions expose intermediate outputs', { skip: !isolationAvailable }, async () => {
  const method = (algorithmId, source, input, output) => ({ algorithmId, version: '1.0.0', language: 'javascript', source, identity: (algorithmId === 'double_v' ? 'b' : 'c').repeat(64),
    sourceDigest: 'a'.repeat(64), independentVerification: { status: 'passed' }, contract: { input: { type: 'object', fields: input }, output: { type: 'object', fields: output } } });
  const steps = [
    { method: method('double_v', 'export function solve(d) { return { twice: d.v * 2 }; }\n', { v: 'number' }, { twice: 'number' }) },
    { method: method('plus_one', 'export function solve(d) { return { next: d.twice + 1 }; }\n', { twice: 'number' }, { next: 'number' }) }
  ];
  const plain = composeAlgorithmMethods(steps);
  const exposed = composeAlgorithmMethods(steps, { expose: ['twice'] });
  assert.notEqual(plain.plan.compositionDigest, exposed.plan.compositionDigest);
  const tool = createAlgorithmEvaluateTool({ evaluateCandidate: evaluateIsolatedCandidate });
  const result = await tool.execute({ algorithmId: 'exposed_js', source: exposed.source,
    fixtures: [{ id: 'a', input: { v: 1 }, expected: { next: 3, twice: 2 } }, { id: 'b', input: { v: 2 }, expected: { next: 5, twice: 4 } }],
    holdout: [{ id: 'c', input: { v: 3 }, expected: { next: 7, twice: 6 } }], negatives: [{ id: 'd', input: [1] }] });
  assert.equal(result.status, 'passed', JSON.stringify(result).slice(0, 400));
});

test('chat carries a searched method into Blender, delivers it and refuses unbound candidates', { skip: !blenderAvailable || !isolationAvailable }, async () => {
  const context = await chain.chainContext();
  const brief = 'Build a 3D model in Blender of an arm. Develop and verify an algorithm for its stiffness and search for the lightest radius.';
  try {
    const first = await driveChat(context, 'chain-arm', brief, [
      () => developRod({ search: armSearch }),
      developed => invoke([script('arm', developed.storedMethod.identity, chain.armScript, { selectedDigest: 'f'.repeat(64) })], { resetScene: true }),
      (_, all) => invoke([script('arm', all[0].storedMethod.identity, chain.armScript, { selectedDigest: all[0].search.selectedDigest, inputs: { radius: 0.02 } })], { resetScene: true }),
      (_, all) => invoke([script('arm', all[0].storedMethod.identity, chain.armScript, { selectedDigest: all[0].search.selectedDigest }), exportGlb], { resetScene: true }),
      built => deliver(built)
    ]);
    const [developed, unbound, overridden, built, delivered] = first.results;
    assert.equal(developed.status, 'passed', JSON.stringify(developed).slice(0, 500));
    assert.equal(unbound.reason, 'ALGORITHM_SEARCH_CANDIDATE_UNBOUND');
    assert.equal(overridden.reason, 'ALGORITHM_SEARCH_CANDIDATE_OVERRIDDEN');
    assert.equal(built.status, 'ok', JSON.stringify(built).slice(0, 500));
    const identity = developed.storedMethod.identity;
    assert.equal(built.usedMethods[0].selectedDigest, developed.search.selectedDigest);
    assert.deepEqual(built.usedMethods[0].inputs, { ...armContext, ...developed.search.selected.parameters });
    const result = opResult(built, 'run_isolated_script').result;
    assert.ok(Math.abs(result.metrics.mass - developed.search.selected.metrics.mass) < 1e-9);
    assert.equal(built.constructionSummary.structure.status, 'passed', JSON.stringify(built.constructionSummary));
    assert.ok(first.run.outputs.some(item => JSON.stringify(item.value).includes(built.delivery.manifestSha256)), 'the model sees the delivery manifest');
    assert.equal(delivered.status, 'candidate_stored', JSON.stringify(delivered).slice(0, 500));
    assert.equal(delivered.chatAsset.sha256, built.delivery.glbSha256);
    const summary = first.run.done.receipts;
    for (const [name, outputStatus] of [['algorithm_evaluate', 'passed'], ['application_invoke', 'ok'], ['chat_asset_import_engine_manifest', 'candidate_stored']]) {
      assert.ok(summary.some(row => row.name === name && row.status === 'ok' && row.outputStatus === outputStatus), name);
    }
    assert.equal(summary.find(row => row.name === 'chat_asset_import_engine_manifest').assetSha256, first.run.done.chatAsset.sha256);

    const later = await driveChat(context, 'chain-arm-2', 'Build a 3D model in Blender of an arm using the stored rod stiffness method.', [
      () => ({ name: 'algorithm_method_reuse', args: { action: 'reuse', identity, ...chain.rodSuite(0.05), search: armSearch } }),
      () => invoke([script('arm', identity, chain.armScript, { selectedDigest: developed.search.selectedDigest })], { resetScene: true }),
      (_, all) => invoke([script('arm', identity, chain.armScript, { selectedDigest: all[0].search.selectedDigest })], { expectedSceneDigest: 'e'.repeat(64) }),
      (_, all) => invoke([script('arm', identity, chain.armScript, { selectedDigest: all[0].search.selectedDigest })], { resetScene: true })
    ]);
    const [reused, same, stale, rebuilt] = later.results;
    assert.equal(reused.status, 'passed', JSON.stringify(reused).slice(0, 500));
    // The same search replays to the same digest, which this run has now measured itself.
    assert.equal(reused.search.selectedDigest, developed.search.selectedDigest);
    assert.equal(same.status, 'ok');
    assert.notEqual(stale.status, 'ok');
    assert.equal(rebuilt.status, 'ok', JSON.stringify(rebuilt).slice(0, 500));

    const unsearched = await driveChat(context, 'chain-arm-3', 'Build a 3D model in Blender of an arm using the stored rod stiffness method.', [
      () => ({ name: 'algorithm_method_reuse', args: { action: 'reuse', identity, ...chain.rodSuite(0.07) } }),
      () => invoke([script('arm', identity, chain.armScript, { selectedDigest: developed.search.selectedDigest })], { resetScene: true })
    ]);
    assert.equal(unsearched.results[1].reason, 'ALGORITHM_SEARCH_CANDIDATE_UNBOUND');
  } finally {
    context.execution.cleanup();
  }
});

test('a budget stop keeps the verified method and the saved construction', { skip: !blenderAvailable || !isolationAvailable }, async () => {
  const context = await chain.chainContext({ budgetUsd: 0.5 });
  const missionId = 'chain-budget';
  try {
    let identity = null;
    const run = await runFixtureChat({
      ...context, missionId, connectingIp: '198.51.100.99',
      message: 'Build a 3D model in Blender of an arm. Develop and verify an algorithm for its stiffness.',
      usage: { input_tokens: 200, output_tokens: 40, total_tokens: 240, cost_in_usd_ticks: 2_000_000_000 },
      decide: async ({ step }) => {
        if (step === 1) return developRod();
        if (step === 2) {
          const rows = await context.coordinator.listJournalEntries({ prefix: 'run:' });
          identity = rows.find(row => row.name === 'algorithm_evaluate')?.output?.storedMethod?.identity;
          return invoke([script('arm', identity, chain.armScript, { inputs: { ...armContext, radius: 0.02 } })], { resetScene: true });
        }
        return { name: 'application_observe', args: {} };
      }
    });
    assert.equal(run.done.reason, 'COST_CEILING_EXCEEDED');
    assert.equal(run.modelCalls, 2);
    assert.equal(run.done.missionBudget.budgetMicroUsd, 500_000);
    const built = run.receipts.find(row => row.name === 'application_invoke')?.output;
    assert.equal(built?.status, 'ok', JSON.stringify(built).slice(0, 400));
    const resumed = await driveChat(context, 'chain-budget-next', 'Build a 3D model in Blender of an arm using the stored rod stiffness method.', [
      () => ({ name: 'application_observe', args: {} }),
      () => ({ name: 'algorithm_method_reuse', args: { action: 'discover', identity } })
    ]);
    assert.equal(resumed.results[0].sceneDigest, built.constructionSummary.sceneDigest);
    assert.equal(resumed.results[1].selected.reuse.reusable, true);
  } finally {
    context.execution.cleanup();
  }
});

test('an owner cost cap lowers the durable mission budget and cannot be raised', async () => {
  const coordinator = localCoordinator({ budgetUsd: 10 });
  const execution = await localExecution();
  const context = { coordinator, execution, sandbox: localRepairSandbox(), missionId: 'capped-mission', message: 'Discover stored algorithm methods for distance.' };
  try {
    const invalid = await runFixtureChat({ ...context, message: '', maxMissionCostUsd: 0, connectingIp: '198.51.100.97', decide: () => null });
    assert.equal(invalid.status, 400);
    assert.equal(JSON.parse(invalid.stream).error, 'CHAT_MISSION_COST_CAP_INVALID');
    assert.equal(invalid.modelCalls, 0);
    const run = await runFixtureChat({ ...context, maxMissionCostUsd: 0.5, connectingIp: '198.51.100.98',
      usage: { input_tokens: 200, output_tokens: 40, total_tokens: 240, cost_in_usd_ticks: 4_000_000_000 },
      decide: ({ step }) => step < 4 ? { name: 'algorithm_method_reuse', args: { action: 'discover' } } : null });
    assert.equal(run.done.reason, 'COST_CEILING_EXCEEDED');
    assert.equal(run.done.missionBudget.budgetMicroUsd, 500_000);
    assert.equal((await coordinator.continueMissionModelCostBudget({ missionId: 'capped-mission', grantKey: 'owner-run-1' })).raised, false);
    assert.equal((await coordinator.capMissionModelCostBudget({ missionId: 'capped-mission', capMicroUsd: 5_000_000 })).budgetMicroUsd, 500_000);
  } finally {
    execution.cleanup();
  }
});
