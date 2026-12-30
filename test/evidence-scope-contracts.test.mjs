import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import {
  receiptAppliesToCurrentContext,
  compareEvidenceIdentity
} from '../src/core/receipt-applicability.mjs';
import {
  projectNegativeKnowledge,
  strategyBlockedByNegativeKnowledge,
  strategyApplicability
} from '../src/core/negative-knowledge.mjs';
import { projectCapabilityExperience } from '../src/core/capability-experience.mjs';
import {
  composeMissionIntelligence,
  resetMissionIntelligenceCache,
  missionIntelligenceCacheStats
} from '../src/core/closed-loop-decision.mjs';
import { measureHoldoutDiversity } from '../src/core/algorithm-evaluate.mjs';
import { independentlyVerifyToolOrderingCandidate } from '../src/core/adaptive-tool-ordering-verifier.mjs';
import { TOOL_ORDERING_CANDIDATES } from '../src/core/adaptive-tool-ordering.mjs';

test('a failed file read is classified and does not refute the cause hypothesis', () => {
  const timeout = composeCausalHypothesisSet({
    receipts: [{
      id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'timed_out',
      input: { path: 'src/decoy.mjs' }, output: { reason: 'TOOL_TIMEOUT' }
    }],
    workspaceRevision: 1
  });
  assert.equal(timeout.refutedIds.includes('cause_at:src/decoy.mjs'), false);
  assert.equal(timeout.hypotheses.find(item => item.id === 'cause_at:src/decoy.mjs')?.status, 'open');

  const missing = composeCausalHypothesisSet({
    receipts: [{
      id: 'r2', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'failed',
      input: { path: 'src/decoy.mjs' }, output: { error: 'PATH_NOT_IN_WORKSPACE' }
    }],
    workspaceRevision: 1
  });
  assert.equal(missing.refutedIds.includes('cause_at:src/decoy.mjs'), false);
  assert.equal(['open', 'investigating'].includes(missing.hypotheses.find(item => item.id === 'cause_at:src/decoy.mjs')?.status), true);
  assert.equal(missing.nextProbe, 'workspace_search');
});

test('a successful search that finds another file does not refute the previously read file', () => {
  const set = composeCausalHypothesisSet({
    receipts: [
      { id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
        input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs', content: 'decoy', sha256: 'a'.repeat(64), workspaceRevision: 1 } },
      { id: 's1', seq: 2, kind: 'tool', name: 'workspace_search', status: 'ok',
        input: { query: 'normalizeCause' },
        output: { matches: [{ path: 'src/cause.mjs', line: 1, text: 'export function normalizeCause' }], workspaceRevision: 1 } }
    ],
    workspaceRevision: 1
  });
  assert.equal(set.hypotheses.find(item => item.id === 'implementation_at:src/cause.mjs')?.status, 'supported');
  assert.equal(set.refutedIds.includes('cause_at:src/decoy.mjs'), false);
});

test('missing recorded identity does not match a known current identity', () => {
  const receipt = {
    kind: 'tool', name: 'run_tests', status: 'ok',
    output: { status: 'passed', workspaceRevision: 2 }
  };
  assert.equal(receiptAppliesToCurrentContext(receipt, {
    workspaceRevision: 2,
    commitSha: 'a'.repeat(40)
  }), false);
  assert.equal(receiptAppliesToCurrentContext(receipt, {
    workspaceRevision: 2,
    environmentDigest: 'b'.repeat(64)
  }), false);
  assert.equal(receiptAppliesToCurrentContext({
    ...receipt, commitSha: 'a'.repeat(40), environmentDigest: 'b'.repeat(64)
  }, {
    workspaceRevision: 2,
    commitSha: 'a'.repeat(40),
    environmentDigest: 'b'.repeat(64)
  }), true);
});

test('missing required identity is unknown and never applicable', () => {
  const receipt = {
    kind: 'tool', name: 'run_tests', status: 'ok',
    output: { status: 'passed', workspaceRevision: 2 }
  };
  const compared = compareEvidenceIdentity(receipt, {
    workspaceRevision: 2,
    commitSha: 'a'.repeat(40),
    environmentDigest: 'b'.repeat(64)
  }, { require: ['workspaceRevision', 'commitSha', 'environmentDigest'] });
  assert.equal(compared.state, 'unknown');
  assert.equal(receiptAppliesToCurrentContext(receipt, {
    workspaceRevision: 2,
    commitSha: 'a'.repeat(40),
    environmentDigest: 'b'.repeat(64)
  }, { require: ['commitSha', 'environmentDigest'] }), false);
});

test('negative knowledge treats unknown environment identity as needing observation, not unchanged', () => {
  const failed = {
    id: 'r1', kind: 'tool', name: 'terminal_exec', status: 'failed',
    input: { command: 'npm test' },
    output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 2, environmentDigest: 'a'.repeat(64) }
  };
  const knowledge = projectNegativeKnowledge({
    receipts: [failed],
    workspaceRevision: 2,
    environmentDigest: null
  });
  const applicability = strategyApplicability(knowledge, {
    tool: 'terminal_exec', workspaceRevision: 2, input: { command: 'npm test' }, environmentDigest: null
  });
  assert.equal(applicability.state, 'unknown');
  assert.equal(strategyBlockedByNegativeKnowledge(knowledge, {
    tool: 'terminal_exec', workspaceRevision: 2, input: { command: 'npm test' }
  }), false);

  const same = strategyApplicability(knowledge, {
    tool: 'terminal_exec', workspaceRevision: 2, input: { command: 'npm test' }, environmentDigest: 'a'.repeat(64)
  });
  assert.equal(same.state, 'same');
  const changed = strategyApplicability(knowledge, {
    tool: 'terminal_exec', workspaceRevision: 2, input: { command: 'npm test' }, environmentDigest: 'c'.repeat(64)
  });
  assert.equal(changed.state, 'changed');
});

test('a strategy failure does not erase verified success of the same capability on another method', () => {
  const experience = projectCapabilityExperience({
    receipts: [
      { kind: 'tool', name: 'terminal_exec', status: 'ok', verifiedExperience: true,
        input: { command: 'python3 compute.py --ok' },
        output: { status: 'ok', workspaceRevision: 1 },
        capabilities: ['process.execute'] },
      { kind: 'tool', name: 'terminal_exec', status: 'failed',
        input: { command: 'python3 broken.py' },
        output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 1 },
        capabilities: ['process.execute'] }
    ],
    workspaceRevision: 1
  });
  assert.equal(experience.verifiedSuccess.has('terminal_exec'), true);
  assert.equal((experience.strategyFailures.get('terminal_exec:' + experience.records.at(-1).argumentFingerprint) ?? 0) >= 1, true);
  assert.equal(experience.capabilityExperience?.get('process.execute')?.verifiedSuccess === true, true);
});

test('intelligence cache invalidates when environment identity or method version changes', () => {
  resetMissionIntelligenceCache();
  const receipt = {
    id: 'r1', kind: 'tool', name: 'workspace_read_file', status: 'ok',
    output: { path: 'src/a.mjs', sha256: 'a'.repeat(64), workspaceRevision: 2, environmentDigest: 'd'.repeat(64) }
  };
  const first = composeMissionIntelligence({
    receipts: [receipt], workspaceRevision: 2, repository: 'Neuralwiz/nyaninja', sourceCommitSha: 'b'.repeat(40)
  });
  const same = composeMissionIntelligence({
    receipts: [receipt], workspaceRevision: 2, repository: 'Neuralwiz/nyaninja', sourceCommitSha: 'b'.repeat(40)
  });
  assert.equal(first, same);
  const envChanged = composeMissionIntelligence({
    receipts: [{ ...receipt, output: { ...receipt.output, environmentDigest: 'e'.repeat(64) } }],
    workspaceRevision: 2, repository: 'Neuralwiz/nyaninja', sourceCommitSha: 'b'.repeat(40)
  });
  assert.notEqual(envChanged, first);
  const versionChanged = composeMissionIntelligence({
    receipts: [{ ...receipt, capabilityVersion: '2.0.0' }],
    workspaceRevision: 2, repository: 'Neuralwiz/nyaninja', sourceCommitSha: 'b'.repeat(40)
  });
  assert.notEqual(versionChanged, first);
  assert.equal(missionIntelligenceCacheStats().misses >= 2, true);
});

test('holdout diversity is measured from varied cases, not count alone', () => {
  const repeated = measureHoldoutDiversity([
    { id: 'h1', input: { n: 1, shape: 'square' } },
    { id: 'h2', input: { n: 1, shape: 'square' } }
  ]);
  assert.equal(repeated.varied, false);
  const varied = measureHoldoutDiversity([
    { id: 'h1', input: { n: 1, shape: 'square' } },
    { id: 'h2', input: { n: 8, shape: 'triangle' } }
  ]);
  assert.equal(varied.varied, true);
  assert.ok(varied.distinctInputs >= 2);
  assert.ok(varied.distinctKeys >= 2);
});

test('independent verifier rejects a candidate that shares the scorer name-list blind spot', () => {
  const result = independentlyVerifyToolOrderingCandidate({
    candidate: TOOL_ORDERING_CANDIDATES[0],
    sharedAssumptionProbe: {
      catalog: [
        { name: 'novel_reader', capabilities: ['workspace.read'], effects: ['workspace.read'] },
        { name: 'workspace_write_file', capabilities: ['workspace.write'], effects: ['workspace.write'] }
      ],
      receipts: [{
        kind: 'tool', name: 'novel_reader', status: 'ok',
        output: { path: 'src/a.mjs', sha256: 'a'.repeat(64), workspaceRevision: 1 }
      }],
      workspaceRevision: 2
    }
  });
  assert.equal(result.sharedAssumptionAnalysis?.independentOfCandidateNames, true);
  assert.equal(result.sharedAssumptionProbe?.passed, false);
});

test('contradictory observations narrow historical conclusions without deleting them', () => {
  const knowledge = projectNegativeKnowledge({
    receipts: [
      { id: 'ok1', kind: 'tool', name: 'terminal_exec', status: 'ok',
        input: { command: 'npm test' }, output: { status: 'ok', workspaceRevision: 1, environmentDigest: 'a'.repeat(64) } },
      { id: 'fail1', kind: 'tool', name: 'terminal_exec', status: 'failed',
        input: { command: 'npm test' }, output: { status: 'failed', reason: 'ASSERTION', workspaceRevision: 1, environmentDigest: 'a'.repeat(64) } }
    ],
    workspaceRevision: 1,
    environmentDigest: 'a'.repeat(64)
  });
  assert.equal(knowledge.records.some(record => record.receiptId === 'fail1' && record.disproven === true), true);
  assert.equal(knowledge.history?.some(item => item.receiptId === 'ok1'), true);
  const reactivated = strategyApplicability(knowledge, {
    tool: 'terminal_exec', input: { command: 'npm test' }, workspaceRevision: 2, environmentDigest: 'a'.repeat(64)
  });
  assert.equal(reactivated.state, 'changed');
});
