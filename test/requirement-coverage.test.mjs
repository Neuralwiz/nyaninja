import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateGameRequirementContract } from '../src/core/game-requirement-contract.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import { createEvidenceLedger } from '../src/core/evidence-ledger.mjs';
import { boundTaskArtifactDigest, collectMissionEvidenceEntries, projectRequirementCoverage, workspaceTaskEvidenceCurrent } from '../src/core/requirement-coverage.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const profiles = [{ id: 'builder', version: '1', permissions: ['project.read'], maxRisk: 'read' }];
const goal = 'Build a game with a working door and a collectible relic.';
const contract = validateGameRequirementContract({ objectives: [
  { id: 'working-door', sourceText: 'working door', outcome: 'The door opens when activated', importance: 0.9 },
  { id: 'collectible-relic', sourceText: 'collectible relic', outcome: 'The relic is added to inventory', importance: 0.8 }
] }, goal);
function plan() {
  return compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 1,
      tasks: [
        { id: 'inspect-door', goal: 'Inspect the door interaction', requirementIds: ['working-door'], capability: { id: 'builder', version: '1' }, risk: 'read', permissions: ['project.read'], dependsOn: [], context: {}, resultSchema: 'object' },
        { id: 'test-door', goal: 'Test the door interaction', requirementIds: ['working-door'], capability: { id: 'builder', version: '1' }, risk: 'read', permissions: ['project.read'], dependsOn: ['inspect-door'], context: {}, resultSchema: 'object' }
      ]
    }, capabilityProfiles: profiles
  });
}
const taskStates = {
  'inspect-door': { status: 'completed', result: { summary: 'Door interaction exists', artifactDigest: sha('artifact-inspect-door') }, resultDigest: sha('inspect'), verification: { status: 'passed', evaluatorDigest: sha('evaluator-inspect-door') } },
  'test-door': { status: 'completed', result: { passed: true, artifactDigest: sha('artifact-test-door') }, resultDigest: sha('test'), verification: { status: 'passed', evaluatorDigest: sha('evaluator-test-door') } }
};

test('maps each requirement to explicit Mission tasks and reports missing proof', async () => {
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const result = await projectRequirementCoverage({ contract, compiledPlan: plan(), taskStates, journal });
  assert.equal(result.summary.total, 2);
  assert.equal(result.summary.verified, 0);
  assert.equal(result.requirements.find(row => row.id === 'working-door').status, 'partial');
  assert.equal(result.requirements.find(row => row.id === 'working-door').missingEvidenceTaskIds.length, 2);
  assert.equal(result.requirements.find(row => row.id === 'collectible-relic').status, 'not_planned');
});

test('marks a requirement verified only with passed, source/plan/task/artifact/evaluator-bound evidence', async () => {
  const compiledPlan = plan();
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const ledger = createEvidenceLedger({ journal });
  for (const taskId of ['inspect-door', 'test-door']) {
    await ledger.append({
      runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
      kind: 'browser', status: 'passed', subjectType: 'requirement', subjectId: 'working-door',
      sourceDigest: contract.sourceDigest, artifactDigest: taskStates[taskId].result.artifactDigest,
      evaluatorDigest: taskStates[taskId].verification.evaluatorDigest,
      references: [
        { kind: 'mission_plan', id: compiledPlan.planDigest, digest: compiledPlan.planDigest },
        { kind: 'mission_task', id: taskId, digest: taskStates[taskId].resultDigest }
      ]
    });
  }
  const result = await projectRequirementCoverage({ contract, compiledPlan, taskStates, journal });
  const door = result.requirements.find(row => row.id === 'working-door');
  assert.equal(door.status, 'verified');
  assert.equal(door.evidenceRefs.length, 2);
  assert.equal(result.summary.verified, 1);
  assert.equal(result.summary.remaining, 1);
});

test('does not accept evidence for a different artifact or evaluator than the verified task result', async () => {
  const compiledPlan = plan();
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const ledger = createEvidenceLedger({ journal });
  await ledger.append({
    runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
    kind: 'test', status: 'passed', subjectType: 'requirement', subjectId: 'working-door',
    sourceDigest: contract.sourceDigest, artifactDigest: sha('different-artifact'),
    evaluatorDigest: taskStates['inspect-door'].verification.evaluatorDigest,
    references: [
      { kind: 'mission_plan', id: compiledPlan.planDigest, digest: compiledPlan.planDigest },
      { kind: 'mission_task', id: 'inspect-door', digest: taskStates['inspect-door'].resultDigest }
    ]
  });
  const result = await projectRequirementCoverage({ contract, compiledPlan, taskStates, journal });
  const door = result.requirements.find(row => row.id === 'working-door');
  assert.equal(door.status, 'partial');
  assert.ok(door.missingEvidenceTaskIds.includes('inspect-door'));
});

test('fails closed when the append-only journal integrity check fails', async () => {
  const journal = new RunJournal({ runId: 'run-1' });
  journal.verify = async () => false;
  await assert.rejects(() => projectRequirementCoverage({ contract, compiledPlan: plan(), taskStates, journal }),
    /REQUIREMENT_COVERAGE_JOURNAL_INTEGRITY_INVALID/);
});

test('rejects task mappings to requirements outside the owner contract', async () => {
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1', missionId: 'mission-1', projectId: 'project-1', maxParallelism: 1,
      tasks: [{ id: 'inspect-door', goal: 'Inspect door', requirementIds: ['made-up'], capability: { id: 'builder', version: '1' }, risk: 'read', permissions: ['project.read'], dependsOn: [], context: {}, resultSchema: 'object' }]
    }, capabilityProfiles: profiles
  });
  const journal = new RunJournal({ runId: 'run-1' });
  await assert.rejects(() => projectRequirementCoverage({ contract, compiledPlan, taskStates, journal }),
    /REQUIREMENT_COVERAGE_UNKNOWN_REQUIREMENT/);
});

test('rejects a mutated owner contract even when its old digest is retained', async () => {
  const journal = new RunJournal({ runId: 'run-1' });
  const tampered = { ...contract, objectives: contract.objectives.map(row => ({ ...row, outcome: 'Invented outcome' })) };
  await assert.rejects(() => projectRequirementCoverage({ contract: tampered, compiledPlan: plan(), taskStates, journal }),
    /REQUIREMENT_COVERAGE_CONTRACT_DIGEST_MISMATCH/);
});


test('projects proof coverage for the generic project requirement contract schema', async () => {
  const intent = 'Build a web app with a working door and a collectible relic.';
  const body = {
    schema: 'nyaninja/requirement-contract/v1', intent,
    objectives: contract.objectives,
    sourceDigest: sha(intent)
  };
  const genericContract = { ...body, digest: sha(JSON.stringify(body)) };
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const result = await projectRequirementCoverage({
    contract: genericContract, compiledPlan: plan(), taskStates, journal
  });
  assert.equal(result.contractDigest, genericContract.digest);
  assert.equal(result.requirements.find(row => row.id === 'working-door').status, 'partial');
});


test('deduplicates identical evidence receipt copies across journal views', async () => {
  const first = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const second = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const input = {
    evidenceId: 'ev_shared-retry', runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
    kind: 'test', status: 'passed', subjectType: 'requirement', subjectId: 'working-door',
    sourceDigest: contract.sourceDigest, artifactDigest: sha('artifact'), evaluatorDigest: sha('evaluator'),
    createdAt: '2026-12-09T12:00:00.000Z'
  };
  await createEvidenceLedger({ journal: first }).append(input);
  await createEvidenceLedger({ journal: second }).append(input);
  const entries = collectMissionEvidenceEntries([first, second]);
  assert.equal(entries.length, 1);
});

test('fails closed when identical evidence payload is attached to a conflicting receipt envelope', async () => {
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  await createEvidenceLedger({ journal }).append({
    evidenceId: 'ev_envelope_conflict', runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
    kind: 'test', status: 'passed', subjectType: 'requirement', subjectId: 'working-door',
    sourceDigest: contract.sourceDigest, artifactDigest: sha('artifact'), evaluatorDigest: sha('evaluator')
  });
  const original = journal.entries.find(entry => entry.kind === 'evidence');
  const conflictingEnvelope = { ...original, runId: 'run-other' };
  assert.throws(() => collectMissionEvidenceEntries([
    journal,
    { entries: [conflictingEnvelope] }
  ]), /REQUIREMENT_EVIDENCE_ID_COLLISION/);
});

test('fails closed when the same evidence ID names conflicting proof across runs', async () => {
  const first = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const second = new RunJournal({ runId: 'run-2', projectId: 'project-1', missionId: 'mission-1' });
  const base = {
    evidenceId: 'ev_conflicting', projectId: 'project-1', missionId: 'mission-1',
    kind: 'test', status: 'passed', subjectType: 'requirement', subjectId: 'working-door',
    sourceDigest: contract.sourceDigest, artifactDigest: sha('artifact-a'), evaluatorDigest: sha('evaluator')
  };
  await createEvidenceLedger({ journal: first }).append({ ...base, runId: 'run-1' });
  await createEvidenceLedger({ journal: second }).append({
    ...base, runId: 'run-2', artifactDigest: sha('artifact-b')
  });
  assert.throws(() => collectMissionEvidenceEntries([first, second]),
    /REQUIREMENT_EVIDENCE_ID_COLLISION/);
});


test('workspace sha256 binds as the artifact digest when no explicit artifactDigest exists', async () => {
  const fileDigest = sha('workspace-file');
  assert.equal(boundTaskArtifactDigest({ path: 'src/a.mjs', sha256: fileDigest }), fileDigest);
  assert.equal(boundTaskArtifactDigest({ artifactDigest: sha('explicit'), sha256: fileDigest }), sha('explicit'));
  assert.equal(boundTaskArtifactDigest({ patchSha256: sha('laboratory-patch') }), sha('laboratory-patch'));
  assert.equal(boundTaskArtifactDigest({ sha256: fileDigest, patchSha256: sha('laboratory-patch') }), fileDigest);
  const compiledPlan = plan();
  const journal = new RunJournal({ runId: 'run-1', projectId: 'project-1', missionId: 'mission-1' });
  const workspaceStates = {
    'inspect-door': { status: 'completed', result: { path: 'src/a.mjs', sha256: fileDigest }, resultDigest: sha('inspect'), verification: { status: 'passed', evaluatorDigest: sha('evaluator-inspect-door') } },
    'test-door': { status: 'completed', result: { path: 'src/b.mjs', sha256: sha('workspace-b') }, resultDigest: sha('test'), verification: { status: 'passed', evaluatorDigest: sha('evaluator-test-door') } }
  };
  const ledger = createEvidenceLedger({ journal });
  for (const taskId of ['inspect-door', 'test-door']) {
    await ledger.append({
      runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
      kind: 'test', status: 'passed', subjectType: 'requirement', subjectId: 'working-door',
      sourceDigest: contract.sourceDigest, artifactDigest: boundTaskArtifactDigest(workspaceStates[taskId].result),
      evaluatorDigest: workspaceStates[taskId].verification.evaluatorDigest,
      references: [
        { kind: 'mission_plan', id: compiledPlan.planDigest, digest: compiledPlan.planDigest },
        { kind: 'mission_task', id: taskId, digest: workspaceStates[taskId].resultDigest }
      ]
    });
  }
  const result = await projectRequirementCoverage({ contract, compiledPlan, taskStates: workspaceStates, journal });
  assert.equal(result.requirements.find(row => row.id === 'working-door').status, 'verified');
  assert.equal(await workspaceTaskEvidenceCurrent({
    readWorkspaceFile: async ({ path }) => ({ sha256: path === 'src/a.mjs' ? fileDigest : sha('workspace-b') })
  }, workspaceStates), true);
  assert.equal(await workspaceTaskEvidenceCurrent({
    readWorkspaceFile: async () => ({ sha256: sha('changed') })
  }, workspaceStates), false);
});

test('fails closed when a Mission evidence receipt has no stable evidence ID', () => {
  const malformed = {
    kind: 'evidence', runId: 'run-1', projectId: 'project-1', missionId: 'mission-1',
    id: 'receipt-1', input: { evidence: { schema: 'nyaninja/evidence/v1' } }
  };
  assert.throws(() => collectMissionEvidenceEntries([{ entries: [malformed] }]),
    /REQUIREMENT_EVIDENCE_ID_INVALID/);
});
