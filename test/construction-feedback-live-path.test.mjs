import test from 'node:test';
import assert from 'node:assert/strict';
import {
  localCoordinator, localExecution, localRepairSandbox, runFixtureChat
} from './support/algorithm-chat-harness.mjs';

const evidenceOf = input => String((input ?? []).find(entry => String(entry?.content ?? '').startsWith('CURRENT PROJECT EVIDENCE'))?.content ?? '');

test('live Operator construction feedback exposes the next missing verified effect', async () => {
  const execution = await localExecution({ blender: true });
  const context = { coordinator: localCoordinator(), execution, sandbox: localRepairSandbox() };
  try {
    const run = await runFixtureChat({
      ...context,
      missionId: 'construction-feedback-live-1',
      connectingIp: '198.51.100.121',
      maxSteps: 1,
      message: 'Skapa en interaktiv 3D-modell med gånganimation',
      decide: ({ input, tools }) => {
        const evidence = evidenceOf(input);
        assert.match(evidence, /"evidenceBoundNext"/);
        assert.match(evidence, /"effect":"computer.observe"/);
        assert.match(evidence, /"tool":"application_discover"/);
        assert.match(evidence, /"toolHints":\[[^\]]*"application_discover"/);
        assert.equal(tools.includes('application_discover'), true, tools.join(','));
        return null;
      }
    });
    assert.equal(run.status, 200, run.stream.slice(-400));
    assert.equal(run.inputs.length >= 1, true);
  } finally {
    execution.cleanup();
  }
});
