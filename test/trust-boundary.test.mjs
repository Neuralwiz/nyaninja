import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeWrite, authorizeWriteSet, classifyChangeRisk, WRITE_POLICY_SCHEMA } from '../src/policy/write-scope.mjs';

const broadPolicy = { schema: WRITE_POLICY_SCHEMA, allowedWritePaths: ['src', 'scripts', '.github'] };

test('write policy protects the verifier, policy, journal, evidence and runner trust core', () => {
  const protectedPaths = [
    'src/policy/write-scope.mjs',
    'src/repair/repair-agent.mjs',
    'src/repair/bubblewrap-executor.mjs',
    'src/repair/change-capsule.mjs',
    'src/core/journal.mjs',
    'src/core/evidence-ledger.mjs',
    'src/core/adapter-contract.mjs',
    'src/core/agent-loop.mjs',
    'src/runner/runner-bridge.mjs',
    'src/runner/durable-object-store.mjs',
    'src/runner/worker-api.mjs',
    'src/runner/chat-runtime.mjs',
    'src/runner/project-preview-http.mjs',
    'src/runner/owner-project-http.mjs',
    'scripts/run-self-repair-proof.mjs',
    'scripts/verify-self-repair-proof.mjs',
    'scripts/promote-rollback-self-repair-proof.mjs',
    'SECURITY.md',
    '.github/workflows/repair.yml'
  ];
  for (const path of protectedPaths) {
    assert.equal(authorizeWrite(path, broadPolicy).allowed, false, path);
    assert.equal(authorizeWrite(path, broadPolicy).reason, 'PROTECTED_PATH', path);
  }
  assert.equal(authorizeWriteSet(['src/app/view.mjs', 'src/core/journal.mjs'], broadPolicy).allowed, false);
});

test('risk routing sends ordinary single-file work to R0 and multi-file work to R1', () => {
  assert.deepEqual(classifyChangeRisk({ paths: ['src/ui/view.mjs'], capabilities: [], effects: [], evidenceComplete: true, diffSha256: 'a'.repeat(64) }), {
    riskClass: 'R0', requiresHumanApproval: false, requiredApprovals: 0, reason: 'SINGLE_FILE_LOCAL_CHANGE'
  });
  assert.equal(classifyChangeRisk({ paths: ['src/a.mjs', 'src/b.mjs'], capabilities: [], effects: [], evidenceComplete: true, diffSha256: 'b'.repeat(64) }).riskClass, 'R1');
});

test('risk routing requires human approval for external and persistent effects', () => {
  const external = classifyChangeRisk({ paths: ['src/integrations/mail.mjs'], capabilities: ['external-api'], effects: [], evidenceComplete: true, diffSha256: 'c'.repeat(64) });
  assert.equal(external.riskClass, 'R2');
  assert.equal(external.requiresHumanApproval, true);
  assert.equal(external.requiredApprovals, 1);
  assert.equal(classifyChangeRisk({ paths: ['src/data/schema.mjs'], capabilities: [], effects: ['schema-change'], evidenceComplete: true, diffSha256: 'd'.repeat(64) }).riskClass, 'R2');
});

test('risk routing requires two approvals for trust-core and physical-control changes', () => {
  for (const result of [
    classifyChangeRisk({ paths: ['src/core/journal.mjs'] }),
    classifyChangeRisk({ paths: ['src/device/arm.mjs'], capabilities: ['physical-control'], effects: [], evidenceComplete: true, diffSha256: 'e'.repeat(64) }),
    classifyChangeRisk({ paths: ['src/security/keys.mjs'], capabilities: [], effects: ['key-custody-change'], evidenceComplete: true, diffSha256: 'f'.repeat(64) })
  ]) {
    assert.equal(result.riskClass, 'R3');
    assert.equal(result.requiresHumanApproval, true);
    assert.equal(result.requiredApprovals, 2);
  }
});

test('risk routing fails closed on malformed or missing path evidence', () => {
  assert.equal(classifyChangeRisk({}).riskClass, 'R3');
  assert.equal(classifyChangeRisk({ paths: ['src/ui/view.mjs'], capabilities: [], effects: [] }).riskClass, 'R3');
  assert.equal(classifyChangeRisk({ paths: ['src/ui/view.mjs'], capabilities: [], effects: [], evidenceComplete: true, diffSha256: 'bad' }).riskClass, 'R3');
  assert.equal(classifyChangeRisk({ paths: ['../escape.mjs'], capabilities: [], effects: [], evidenceComplete: true, diffSha256: 'a'.repeat(64) }).riskClass, 'R3');
  assert.equal(classifyChangeRisk({ paths: [null], capabilities: [], effects: [], evidenceComplete: true, diffSha256: 'a'.repeat(64) }).requiresHumanApproval, true);
});
