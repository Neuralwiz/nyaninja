import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyToolOutcome } from '../src/core/tool-outcome-classification.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { composeObservationBatch, observationBatchRemainsIncomplete } from '../src/core/observation-batch.mjs';
import { composeComputerKnowledge } from '../src/core/computer-working-set.mjs';
import { attributeCognitiveSkillUse, calibratedFlywheelOutcomes } from '../src/reality/cognitive-flywheel.mjs';
import {
  identifyComplementaryCandidates,
  planIsolatedRecombination,
  evaluateDualEvolutionGate,
  createMissionEvolutionCycle
} from '../src/core/mission-evolution-cycle.mjs';
import { generateParserMutants, classifyMutationOutcome, evolveGapCases } from '../src/reality/mutation-self-attack.mjs';
import { createProgressLedger } from '../src/core/progress-ledger.mjs';
import { RunJournal } from '../src/core/journal.mjs';

const digest = 'a'.repeat(64);
const otherDigest = 'b'.repeat(64);
const commit = 'c'.repeat(40);

test('successful transport with a failed semantic result is not success', () => {
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect' } }), 'failure');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'stale_ref' } }), 'failure');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'unexpected' } }), 'failure');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'needs_approval' } }), 'blocked');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'github_inspect_source', status: 'ok', output: { status: 'incomplete' } }), 'partial');
});

test('unknown tool status does not establish successful execution', () => {
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'terminal_exec', status: 'mystery' }), 'unknown');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'workspace_write_file', status: 'ok', output: { status: 'weird_new_status' } }), 'unknown');
});

test('missing source digest, long paths, partial reads and conflicts stay incomplete', () => {
  const missing = composeObservationBatch({
    receipts: [{
      id: 'r1', kind: 'tool', name: 'github_inspect_source', status: 'ok',
      input: { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' },
      output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/core/agent-loop.mjs', content: 'export {}', sourceRead: true }
    }]
  });
  assert.equal(missing.status, 'incomplete');
  assert.equal(missing.missingEvidence[0].reason, 'SOURCE_DIGEST_MISSING');

  const longA = 'src/' + 'a'.repeat(300) + '/one.mjs';
  const longB = 'src/' + 'a'.repeat(300) + '/two.mjs';
  const distinct = composeObservationBatch({
    receipts: [
      { id: 'r1', kind: 'tool', name: 'github_inspect_source', status: 'ok', input: { repository: 'Neuralwiz/nyaninja', path: longA }, output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: longA, content: 'one', contentSha256: digest, sourceRead: true } },
      { id: 'r2', kind: 'tool', name: 'github_inspect_source', status: 'ok', input: { repository: 'Neuralwiz/nyaninja', path: longB }, output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: longB, content: 'two', contentSha256: otherDigest, sourceRead: true } }
    ]
  });
  assert.equal(distinct.files[0].path, longA);
  assert.equal(distinct.files[1].path, longB);
  assert.notEqual(distinct.files[0].path, distinct.files[1].path);

  const partial = composeObservationBatch({
    receipts: [{
      id: 'r3', kind: 'tool', name: 'github_inspect_source', status: 'ok',
      input: { repository: 'Neuralwiz/nyaninja', path: 'src/a.mjs', startLine: 10 },
      output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/a.mjs', content: 'partial', contentSha256: digest, rangeSha256: digest, startLine: 10, endLine: 20, sourceRead: true }
    }]
  });
  assert.equal(partial.files[0].digestScope, 'range');

  const conflictReceipts = [];
  for (let i = 0; i < 10; i++) {
    conflictReceipts.push({
      id: 'c' + i, kind: 'tool', name: 'github_inspect_source', status: 'ok',
      input: { repository: 'Neuralwiz/nyaninja', path: 'src/keep-' + i + '.mjs' },
      output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/keep-' + i + '.mjs', content: 'ok', contentSha256: digest, sourceRead: true }
    });
  }
  conflictReceipts.unshift({
    id: 'old', kind: 'tool', name: 'github_inspect_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja', path: 'src/core/journal.mjs' },
    output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/core/journal.mjs', content: 'first', contentSha256: digest, sourceRead: true }
  });
  conflictReceipts.push({
    id: 'new', kind: 'tool', name: 'github_inspect_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja', path: 'src/core/journal.mjs' },
    output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/core/journal.mjs', content: 'second', contentSha256: otherDigest, sourceRead: true }
  });
  const conflict = composeObservationBatch({ receipts: conflictReceipts });
  assert.equal(conflict.status, 'conflict');
  assert.equal(observationBatchRemainsIncomplete({ schema: 'other' }), true);

  const expected = composeObservationBatch({
    receipts: [{
      id: 'r4', kind: 'tool', name: 'github_inspect_source', status: 'ok',
      input: { repository: 'Neuralwiz/nyaninja', path: 'src/a.mjs' },
      output: { repository: 'Neuralwiz/nyaninja', commitSha: commit, path: 'src/a.mjs', content: 'a', contentSha256: digest, sourceRead: true }
    }],
    expectedObservations: [{ path: 'src/a.mjs' }, { path: 'src/missing.mjs' }]
  });
  assert.equal(expected.status, 'incomplete');
  assert.equal(expected.completeBatchIsNotRequiredCoverage, true);
});

test('browser upload, tabs, stale auth and snapshot-separated failures stay visible', () => {
  const upload = composeComputerKnowledge({
    receipts: [{ id: 'u1', kind: 'tool', name: 'browser_upload', status: 'ok', output: { status: 'ok', tabId: 'tab-a', sessionGeneration: 1 } }]
  });
  assert.ok(upload.knowledgeGaps.includes('browser_upload_requires_reobservation'));
  assert.ok(upload.knowledgeGaps.includes('browser_observation_stale_after_act'));

  const tabs = composeComputerKnowledge({
    receipts: [
      { id: 's1', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { url: 'https://app.example/a', tabId: 'tab-a', sessionGeneration: 1, authState: { state: 'signed_in', domain: 'app.example' }, observation: { digest } } },
      { id: 's2', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { url: 'https://app.example/b', tabId: 'tab-b', sessionGeneration: 1, authState: { state: 'needs_sign_in', domain: 'app.example', requiresTakeover: true }, observation: { digest: otherDigest } } }
    ]
  });
  assert.equal(tabs.latestBrowser.tabId, 'tab-b');
  assert.notEqual(tabs.latestBrowser.identity, 'browser:app.example:needs_sign_in');

  const staleAuth = composeComputerKnowledge({
    receipts: [
      { id: 's3', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { url: 'https://app.example', tabId: 'tab-a', sessionGeneration: 1, authState: { state: 'signed_in', domain: 'app.example' }, observation: { digest } } },
      { id: 'a1', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'ok', url: 'https://app.example', tabId: 'tab-a', sessionGeneration: 1, authState: { state: 'signed_in', domain: 'app.example' } } }
    ]
  });
  assert.ok(staleAuth.knowledgeGaps.includes('browser_auth_stale'));

  const repeated = composeComputerKnowledge({
    receipts: [
      { id: 'f1', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect', tabId: 'tab-a', sessionGeneration: 1 } },
      { id: 'snap', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { url: 'https://app.example', tabId: 'tab-a', sessionGeneration: 1, observation: { digest } } },
      { id: 'f2', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect', tabId: 'tab-a', sessionGeneration: 1 } }
    ]
  });
  assert.equal(repeated.consecutiveFailedActions, 2);
  assert.ok(repeated.knowledgeGaps.includes('browser_action_loop'));
});

test('failed chain integrity, missing delivery digest and unverified final delivery stay closed', () => {
  const failedChain = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Repair',
    resultDigest: digest,
    chainIntegrity: 'failed',
    receipts: [{ kind: 'verification', status: 'passed', output: { status: 'passed', resultDigest: digest } }]
  });
  assert.equal(failedChain.outcomeVerification, 'failed');

  const missingDelivery = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Repair',
    receipts: [{ kind: 'verification', status: 'passed', output: { status: 'passed', resultDigest: digest } }]
  });
  assert.equal(missingDelivery.outcomeVerification, 'not_run');

  const tasksOnly = composeMissionOutcomeVerification({
    executionStatus: 'completed',
    goal: 'Repair',
    receipts: [
      { kind: 'mission', name: 'mission.task_completed', status: 'completed', projectId: 'p1', missionId: 'm1', input: { taskId: 'a', planDigest: digest }, output: { verification: 'passed', resultDigest: digest } },
      { kind: 'mission', name: 'mission.task_completed', status: 'completed', projectId: 'p1', missionId: 'm1', input: { taskId: 'b', planDigest: digest }, output: { verification: 'passed', resultDigest: otherDigest } }
    ]
  });
  assert.equal(tasksOnly.taskVerification, 'passed');
  assert.equal(tasksOnly.outcomeVerification, 'not_run');
});

test('missing learning baseline is not measured improvement and forecasts stay uncertain without samples', async () => {
  const attribution = attributeCognitiveSkillUse({
    retrieval: { output: { skillIds: ['skill-investigation-recovery'] } },
    skillEngine: { getSkill: () => ({ status: 'proven_in_scope' }), evaluateApplicability: () => ({ applicable: true }) },
    investigationResult: { status: 'completed', skillUsed: true },
    verification: { status: 'passed' }
  });
  assert.equal(attribution.successfulApplication, true);
  assert.equal(attribution.verifiedEffect, false);
  const journal = new RunJournal({ runId: 'cal', projectId: 'p', missionId: 'm' });
  const calibrated = calibratedFlywheelOutcomes(journal, 'p');
  assert.equal(calibrated.source, 'explicit_uncertainty');
  assert.equal(calibrated.outcomes[0].probability, 0.5);
});

test('complementary parents do not pass a recombined candidate and mutations without application are not success', () => {
  const pair = identifyComplementaryCandidates([
    { candidateId: 'left', baseSha: commit, passedChecks: ['auth'], failedChecks: ['billing'], changedPaths: ['src/auth.mjs'] },
    { candidateId: 'right', baseSha: commit, passedChecks: ['billing'], failedChecks: ['auth'], changedPaths: ['src/billing.mjs'] }
  ]);
  assert.equal(pair.inheritedPass, false);
  const cycle = createMissionEvolutionCycle({
    missionId: 'mission-evolve-1', projectId: 'project-evolution-lab', cycleId: 'generation-1',
    parentInstanceId: 'operator-main', baseSha: commit,
    objective: { metric: 'correctness', direction: 'maximize', minImprovement: 0.1 },
    baseline: { correctness: 0.5 },
    acceptance: { requiredChecks: ['independent-verification'] },
    budget: { maxCandidates: 2, maxParallelism: 1, maxCostUnits: 8, maxWallMs: 60_000 },
    candidates: [
      { candidateId: 'left', instanceId: 'left-i', hypothesis: 'Fix auth.', variant: 'auth' },
      { candidateId: 'right', instanceId: 'right-i', hypothesis: 'Fix billing.', variant: 'billing' }
    ]
  });
  const plan = planIsolatedRecombination({ cycle, complementary: pair, generationCostUnits: 1 });
  assert.equal(plan.status, 'planned');
  assert.equal(plan.requiresFreshFullVerification, true);
  const generated = generateParserMutants('export function n(a,b){ return a === b; }');
  assert.equal(generated.status, 'generated');
  const missing = classifyMutationOutcome({ generated: { status: 'no_mutant_applicable', mutants: [] } });
  assert.equal(missing.countsAsSuccess, false);
  const gate = evaluateDualEvolutionGate({
    cycle,
    constructorResult: { status: 'completed', candidateSha: 'd'.repeat(40), baseSha: commit },
    challengerFindings: [{ independent: true, modifiedAcceptance: false, status: 'counterexample' }],
    gateResult: { status: 'passed', independent: true, candidateSha: 'd'.repeat(40), checks: [{ id: 'independent-verification', status: 'passed' }] }
  });
  assert.equal(gate.accepted, false);
  assert.equal(evolveGapCases({ gaps: [{ id: 'auth-gap', check: 'independent-verification' }] }).length, 1);
});

test('changed failure fingerprints are not verified progress', () => {
  const ledger = createProgressLedger();
  const fail = stdout => ledger.observeStep([{ kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'npm test' }, output: { exitCode: 1, stdout } }]);
  fail('expected 2 got 3');
  const shifted = fail('TypeError at line 40');
  assert.equal(shifted.transitions[0].transition, 'SHIFTED');
  assert.equal(shifted.progressed, false);
});
