import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeExperiment001ToChangeCapsule } from '../src/reality/experiment-change-bridge.mjs';

const validShell = {
  schema: 'nyaninja/experiment-001/v2',
  overall: 'planned_not_run',
  baseline: { exploitFound: false, reproducible: false },
  counterexample: { status: 'not_run', minimality: 'not_run' },
  adversarialLoop: { exploitCapsuleVerified: false },
  exploitCapsule: null
};

test('planned_not_run and incomplete Red evidence cannot enter Blue', async () => {
  await assert.rejects(() => bridgeExperiment001ToChangeCapsule({
    experiment: validShell,
    projectRoot: '/not-used',
    expectedCommitSha: 'a'.repeat(40),
    model: { propose: async () => ({ candidates: [] }) }
  }), /EXP001_NOT_EXECUTED_AND_VERIFIED/);
});

test('missing exploit capsule cannot be promoted by a forged green experiment summary', async () => {
  const forged = {
    ...validShell,
    overall: 'passed',
    baseline: { exploitFound: true, reproducible: true },
    counterexample: { status: 'minimized', minimality: 'one_minimal' },
    adversarialLoop: { exploitCapsuleVerified: true }
  };
  await assert.rejects(() => bridgeExperiment001ToChangeCapsule({
    experiment: forged,
    projectRoot: '/not-used',
    expectedCommitSha: 'a'.repeat(40),
    model: { propose: async () => ({ candidates: [] }) }
  }), /EXP001_NOT_EXECUTED_AND_VERIFIED/);
});
