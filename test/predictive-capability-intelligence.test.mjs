import test from 'node:test';
import assert from 'node:assert/strict';
import { RunJournal } from '../src/core/journal.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';
import {
  predictCapabilityBlockers,
  verifyPredictiveCapability
} from '../src/reality/predictive-capability-intelligence.mjs';
import { runMissionIntelligencePulse } from '../src/core/mission-intelligence-pulse.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const liveReceipts = [
  { id: 'r5', kind: 'tool', name: 'github_diagnose_source', status: 'ok', output: { visibility: 'public', connection: 'missing', publicRead: true, privateRead: false, commitSha: 'a'.repeat(40) } },
  { id: 'r8', kind: 'tool', name: 'github_inspect_public_source', status: 'failed', subject: 'Neuralwiz/nyaninja:research memory', output: { error: 'GITHUB_RATE_LIMITED' } },
  { id: 'r14', kind: 'tool', name: 'product_source_checkout', status: 'unknown', output: { error: 'PRODUCT_SOURCE_CHECKOUT_FAILED' } },
  { id: 'r18', kind: 'tool', name: 'github_connection_check', status: 'failed', output: { error: 'GITHUB_CONNECTION_NOT_FOUND' } }
];

test('predictive capability flags the live GitHub stall before another expensive retry', () => {
  const prediction = predictCapabilityBlockers({
    receipts: liveReceipts,
    availableTools: ['github_diagnose_source', 'github_inspect_public_source', 'github_connection_check', 'product_source_checkout'],
    connection: 'missing',
    remainingUsd: 1.2
  });
  assert.equal(verifyPredictiveCapability(prediction), true);
  assert.equal(prediction.nextAction, 'report_known_blocker');
  assert.equal(prediction.authorizedIdentity, false);
  assert.ok(prediction.blockers.some(item => item.code === 'GITHUB_RATE_LIMITED' && item.repeatForbidden));
  assert.ok(prediction.blockers.some(item => item.code === 'GITHUB_CONNECTION_NOT_FOUND' && item.publicReadUnaffected));
  const intelligence = composeMissionIntelligence({ receipts: liveReceipts, capability: prediction });
  assert.equal(intelligence.execute.nextAction, 'report_known_blocker');
  assert.equal(intelligence.authority.authorizesTools, false);
});

test('an authorized installation identity is the cheapest recovery after a public rate limit', () => {
  const prediction = predictCapabilityBlockers({
    receipts: liveReceipts.filter(item => item.name !== 'github_connection_check').map(item =>
      item.name === 'github_diagnose_source'
        ? { ...item, output: { ...item.output, connection: 'connected', privateRead: true } }
        : item),
    availableTools: ['github_inspect_public_source', 'product_source_checkout'],
    connection: 'connected'
  });
  assert.equal(prediction.nextAction, 'use_authorized_identity');
  assert.equal(prediction.cheapestDiagnostic, 'github_inspect_public_source');
});

test('intelligence pulse wakes the next research question from a consolidated failure without model calls', async () => {
  const journal = new RunJournal({ runId: 'pulse-1', missionId: 'intel-live-3c2c0c1e3d82', projectId: 'project-intel' });
  for (const receipt of liveReceipts) {
    await journal.append({
      kind: 'tool', name: receipt.name, status: receipt.status,
      input: { repository: 'Neuralwiz/nyaninja' }, output: receipt.output
    });
  }
  await consolidateMissionExperience({ journal });
  const pulse = await runMissionIntelligencePulse({
    journal,
    missionId: 'intel-live-3c2c0c1e3d82',
    projectId: 'project-intel',
    availableTools: ['github_diagnose_source', 'github_inspect_public_source'],
    connection: 'missing'
  });
  assert.equal(pulse.status, 'completed');
  assert.equal(pulse.modelCalls, 0);
  assert.equal(pulse.promotionPerformed, false);
  assert.equal(pulse.cycle.frontier.selected[0], 'source-evidence');
  assert.equal(pulse.nextQuestionId, 'github-recovery');
  const duplicate = await runMissionIntelligencePulse({
    journal,
    missionId: 'intel-live-3c2c0c1e3d82',
    projectId: 'project-intel'
  });
  assert.equal(duplicate.status, 'already_completed');
  assert.equal(duplicate.duplicateDelivery, true);
});
