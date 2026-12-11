import test from 'node:test';
import assert from 'node:assert/strict';
import { createRepositoryRepairTool } from '../src/repair/repository-repair-tool.mjs';

const snapshot = { revision: 7, files: [{ path: 'src/index.mjs', content: 'x', sha256: 'a'.repeat(64) }] };
const context = {
  goal: 'fix regression', diagnostics: [{ source: 'build', status: 'failed', code: 'TEST_FAILURE' }],
  workspaceRevision: 7, workspaceIntegrityStatus: 'verified',
  sandboxBoundary: { status: 'verified', boundaryProbe: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true } }
};
const packet = (overrides = {}) => ({ repairContext: structuredClone(context), ...overrides });

test('web-agent tool delegates to the existing repair path and binds the active revision', async () => {
  const calls = []; let remembered = null;
  const tool = createRepositoryRepairTool({
    getSnapshot: async () => snapshot, getFailurePacket: async () => packet(),
    runRepair: async input => { calls.push(input); return { status: 'no_candidate', reviewStatus: 'no_candidate' }; },
    rememberResult: async (_packet, result) => { remembered = result; }
  });
  assert.equal(tool.name, 'repository_repair');
  const result = await tool.execute({ goal: 'Investigate the auth regression' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].snapshot, snapshot);
  assert.equal(calls[0].repairContext.goal, 'Investigate the auth regression');
  assert.equal(result.target, 'active_project_workspace');
  assert.equal(result.workspaceRevision, 7);
  assert.equal(remembered.status, 'no_candidate');
});

test('missing or untrusted failure evidence never starts repair', async () => {
  let invoked = false;
  const make = getFailurePacket => createRepositoryRepairTool({
    getSnapshot: async () => snapshot, getFailurePacket,
    runRepair: async () => { invoked = true; return {}; }
  });
  assert.equal((await make(async () => null).execute()).reason, 'REPOSITORY_FAILURE_EVIDENCE_REQUIRED');
  assert.equal((await make(async () => packet({ repairContext: { ...context, sandboxBoundary: { status: 'not_run' } } })).execute()).reason,
    'REPOSITORY_FAILURE_EVIDENCE_NOT_TRUSTED');
  assert.equal(invoked, false);
});

test('stale workspace revisions stop repair before execution', async () => {
  const tool = createRepositoryRepairTool({
    getSnapshot: async () => ({ ...snapshot, revision: 8 }), getFailurePacket: async () => packet(),
    runRepair: async () => { throw new Error('must not run'); }
  });
  assert.equal((await tool.execute()).reason, 'REPOSITORY_WORKSPACE_REVISION_CHANGED');
});

test('existing owner-review candidate is returned instead of duplicated', async () => {
  let invoked = false;
  const priorRepair = { status: 'candidate_selected_pending_review', reviewStatus: 'pending_review' };
  const tool = createRepositoryRepairTool({
    getSnapshot: async () => snapshot, getFailurePacket: async () => packet({ priorRepair }),
    runRepair: async () => { invoked = true; return {}; }
  });
  assert.equal((await tool.execute()).reason, 'EXISTING_REPAIR_CANDIDATE_ALREADY_AWAITS_OWNER_REVIEW');
  assert.equal(invoked, false);
});

test('tool requires the existing coordinator adapters', () => {
  assert.throws(() => createRepositoryRepairTool({}), /REPOSITORY_REPAIR_TOOL_ADAPTERS_REQUIRED/);
});


test('repository repair forwards the Operator-scoped model budget and bot step guard', async () => {
  const calls = [];
  const modelCostBudget = { reserve() {}, settle() {} };
  const consumeWorkerStep = () => ({ used: 1, remaining: 11 });
  const tool = createRepositoryRepairTool({
    getSnapshot: async () => snapshot, getFailurePacket: async () => packet(),
    runRepair: async input => { calls.push(input); return { status: 'no_candidate', reviewStatus: 'no_candidate' }; }
  });
  await tool.execute({ goal: 'fix regression' }, { modelCostBudget, consumeWorkerStep });
  assert.equal(calls[0].modelCostBudget, modelCostBudget);
  assert.equal(calls[0].consumeWorkerStep, consumeWorkerStep);
});
