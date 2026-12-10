import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  evaluateAdapterConformance
} from '../src/core/adapter-conformance.mjs';
import { selectRuntimeTarget } from '../src/core/runtime-target-selection.mjs';

const pin = (id, char) => ({ id, sha256: char.repeat(64) });
const trustPins = {
  runBinding: { runId: 'runtime-selection-run', sourceCommitSha: 'e'.repeat(40) },
  runner: pin('core-runner-v1', 'd'),
  evaluator: pin('core-evaluator-v1', 'a'),
  probeSuite: pin('runtime-probes-v1', 'b'),
  environment: pin('linux-runner-v1', 'c')
};

function adapter(id, capabilities) {
  return {
    contract: {
      schema: 'nyaninja/adapter-contract/v1',
      adapterId: id,
      version: '1.0.0',
      operations: [{ id: 'runtime.prepare', method: 'prepare' }],
      capabilities: capabilities.map(([capabilityId, status = 'supported']) => ({
        id: capabilityId, status,
        ...(status === 'unsupported' ? { reason: 'Not implemented by this candidate.' } : {})
      })),
      limitations: ['Fixture adapter used only by the Core selection tests.']
    },
    prepare() { return { accepted: true }; }
  };
}

async function candidate(id, capabilities, { omitReceipt = false, source = pin(id + '-source', '9') } = {}) {
  const instance = adapter(id, capabilities);
  const probes = capabilities.filter(([, status = 'supported']) => status !== 'unsupported')
    .map(([capabilityId], index) => ({
      id: id.replaceAll('/', '-') + '-probe-' + index,
      capabilityId,
      run: () => ({ adapter: id, observed: true }),
      assert: evidence => evidence.adapter === id && evidence.observed === true
    }));
  const conformanceReceipt = omitReceipt ? null : await evaluateAdapterConformance({
    adapter: instance, adapterSource: source, ...trustPins, probes
  });
  return { adapter: instance, adapterSource: source, trustPins, conformanceReceipt };
}

test('selects by requested capability coverage and owner-supplied preference weights, not engine names', async () => {
  const lightweight = await candidate('fixture/canvas', [
    ['runtime.web_export'], ['runtime.input']
  ]);
  const featureRich = await candidate('fixture/scene-runtime', [
    ['runtime.web_export'], ['runtime.input'], ['runtime.scene_graph']
  ]);
  const result = selectRuntimeTarget({
    candidates: [lightweight, featureRich],
    requirements: {
      requiredCapabilities: ['runtime.web_export', 'runtime.input'],
      preferredCapabilities: [{ id: 'runtime.scene_graph', weight: 5 }]
    }
  });
  assert.equal(result.status, 'selected');
  assert.equal(result.selected.adapterId, 'fixture/scene-runtime');
  assert.equal(result.selected.preferenceScore, 1);
  assert.deepEqual(result.selected.satisfiedCapabilities, ['runtime.web_export', 'runtime.input']);
  assert.equal(result.selected.verifiedEvidence.length, 2);
  assert.ok(result.selected.verifiedEvidence.every(item => item.status === 'conformance_verified'));
});

test('self-declaration and missing conformance evidence never authorize a runtime', async () => {
  const unproven = await candidate('fixture/unproven', [['runtime.web_export']], { omitReceipt: true });
  const result = selectRuntimeTarget({
    candidates: [unproven],
    requirements: { requiredCapabilities: ['runtime.web_export'] }
  });
  assert.equal(result.status, 'verification_required');
  assert.equal(result.selected, null);
  assert.equal(result.candidates[0].status, 'verification_required');
});

test('best-effort, failed and unsupported capabilities cannot satisfy a required capability', async () => {
  const limited = await candidate('fixture/limited', [['runtime.web_export', 'best_effort']]);
  const absent = await candidate('fixture/absent', [['runtime.web_export', 'unsupported']]);
  const result = selectRuntimeTarget({
    candidates: [limited, absent],
    requirements: { requiredCapabilities: ['runtime.web_export'] }
  });
  assert.equal(result.status, 'verification_required');
  assert.equal(result.selected, null);
  assert.equal(result.candidates.find(item => item.adapterId === 'fixture/absent').status, 'incompatible');
});

test('receipt source and run pins must match the exact composed adapter', async () => {
  const valid = await candidate('fixture/pinned', [['runtime.web_export']]);
  const altered = {
    ...valid,
    adapterSource: pin('fixture-patched-source', '8')
  };
  const result = selectRuntimeTarget({
    candidates: [altered],
    requirements: { requiredCapabilities: ['runtime.web_export'] }
  });
  assert.equal(result.status, 'verification_required');
  assert.equal(result.selected, null);
});

test('allow and exclude constraints are applied after evidence checks; ties are stable', async () => {
  const first = await candidate('fixture/alpha', [['runtime.web_export']]);
  const second = await candidate('fixture/beta', [['runtime.web_export']]);
  const tied = selectRuntimeTarget({
    candidates: [second, first],
    requirements: { requiredCapabilities: ['runtime.web_export'] }
  });
  assert.equal(tied.selected.adapterId, 'fixture/alpha');

  const constrained = selectRuntimeTarget({
    candidates: [first, second],
    requirements: {
      requiredCapabilities: ['runtime.web_export'],
      allowedAdapterIds: ['fixture/beta'],
      excludedAdapterIds: ['fixture/beta']
    }
  });
  assert.equal(constrained.status, 'no_compatible_runtime');
  assert.equal(constrained.selected, null);
  assert.equal(constrained.candidates.find(item => item.adapterId === 'fixture/beta').status, 'excluded');
});

test('selection rejects duplicate adapters and malformed requirement weights', async () => {
  const one = await candidate('fixture/one', [['runtime.web_export']]);
  assert.throws(() => selectRuntimeTarget({
    candidates: [one, one], requirements: { requiredCapabilities: ['runtime.web_export'] }
  }), /RUNTIME_TARGET_CANDIDATE_DUPLICATE/);
  assert.throws(() => selectRuntimeTarget({
    candidates: [one], requirements: { preferredCapabilities: [{ id: 'runtime.web_export', weight: 0 }] }
  }), /RUNTIME_TARGET_PREFERENCES_INVALID/);
});

test('Core selection policy stays engine-neutral and never imports project-selected code', async () => {
  const source = await readFile(new URL('../src/core/runtime-target-selection.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /godot|unity|three(?:\.js)?|canvas|babylon/i);
  assert.doesNotMatch(source, /import\s*\([^)]*candidate|dynamic import/i);
});
