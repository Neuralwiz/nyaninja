import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { composeBoundExecutionIdentity, composeComputationCompatibility, composeExecutionIdentity, inspectBoundExecutionIdentity, PREVIEW_IMPLEMENTATION_ID } from '../src/core/execution-identity.mjs';
import { composeComputerKnowledge, isLinuxComputerMutation } from '../src/core/computer-working-set.mjs';
import { composeDeclaredOutputCapture, verifyDeclaredOutputCapture } from '../src/core/declared-output-capture.mjs';
import {
  classifyExecutionFailure,
  executionFailureStillApplies
} from '../src/core/preview-failure-scope.mjs';
import { JSON_STAGING_MAX_FILES } from '../src/core/laboratory-revision-verification.mjs';
import {
  composeComputationIdentity,
  createActionIdentity,
  createActionMemoryRecord,
  inspectComputationReuse,
  invalidateActionMemory
} from '../src/core/action-memory.mjs';
import { inspectRenderReuse } from '../src/core/render-reuse.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

function environmentIdentity() {
  return composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerStartedWorkerRevision: 'a'.repeat(40),
    containerInstanceId: 'b'.repeat(64),
    laboratoryWorldId: 'world-1',
    toolchainIdentity: 'c'.repeat(64),
    previewScriptSha256: 'd'.repeat(64),
    workspaceRevision: 4,
    blenderAvailable: true
  });
}

test('laboratory receipts bind Mission, lease, repository and artifact identity onto the existing execution identity', () => {
  const executionIdentity = environmentIdentity();
  const bound = composeBoundExecutionIdentity({
    executionIdentity,
    missionId: 'mission-lab',
    taskId: 'verify',
    claimId: 'claim-1234567890123456',
    runId: 'run-1',
    attemptId: 'attempt-1',
    leaseGeneration: 3,
    repository: 'Neuralwiz/nyaninja',
    commitSha: 'e'.repeat(40),
    environmentGenomeDigest: 'f'.repeat(64),
    candidateId: 'candidate-1',
    patchSha256: sha('patch'),
    artifactDigests: [sha('patch')]
  });
  assert.equal(bound.executionDigest, executionIdentity.digest);
  assert.equal(bound.missionId, 'mission-lab');
  assert.equal(bound.taskId, 'verify');
  assert.equal(bound.claimId, 'claim-1234567890123456');
  assert.equal(bound.leaseGeneration, 3);
  assert.equal(inspectBoundExecutionIdentity(bound, {
    missionId: 'mission-lab', taskId: 'verify', claimId: 'claim-1234567890123456', requireCommittedTask: true
  }).ok, true);
  assert.equal(inspectBoundExecutionIdentity(bound, { claimId: 'other-claim-1234567890' }).reason, 'BOUND_EXECUTION_IDENTITY_MISMATCH');
  assert.equal(bound.commitSha, 'e'.repeat(40));
  assert.equal(bound.artifactDigests[0], sha('patch'));
  const otherLease = composeBoundExecutionIdentity({
    executionIdentity,
    missionId: 'mission-lab',
    leaseGeneration: 4,
    repository: 'Neuralwiz/nyaninja',
    commitSha: 'e'.repeat(40)
  });
  assert.notEqual(bound.digest, otherLease.digest);
});

test('container image digest stays unknown instead of substituting another identity', () => {
  const preview = 'd'.repeat(64);
  const toolchain = 'c'.repeat(64);
  const substituted = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerImageDigest: preview,
    containerImageDigestSource: 'observed_preview_script',
    previewScriptSha256: preview,
    toolchainIdentity: toolchain
  });
  assert.equal(substituted.containerImageDigest, null);
  assert.equal(substituted.containerImageDigestSource, 'unknown');
  assert.equal(substituted.previewScriptSha256, preview);
  assert.equal(substituted.toolchainIdentity, toolchain);
  const toolchainStandIn = composeExecutionIdentity({
    containerImageDigest: toolchain,
    containerImageDigestSource: 'toolchain',
    toolchainIdentity: toolchain,
    previewScriptSha256: preview
  });
  assert.equal(toolchainStandIn.containerImageDigest, null);
  assert.equal(toolchainStandIn.containerImageDigestSource, 'unknown');
});

test('laboratory checkout and construct invalidate linux observations while inspect does not', () => {
  const observe = {
    id: 'obs', kind: 'tool', name: 'computer_observe', status: 'ok',
    output: {
      schema: 'nyaninja/linux-computer-observation/v1',
      digest: 'a'.repeat(64),
      cpuSlots: 2,
      toolchain: [{ name: 'node', available: true }]
    }
  };
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'mission_laboratory_inspect' }), false);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'product_source_checkout' }), false);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'mission_laboratory_checkout' }), true);
  const afterInspect = composeComputerKnowledge({
    receipts: [observe, { id: 'i1', kind: 'tool', name: 'mission_laboratory_inspect', status: 'ok', output: { path: 'src/core/example.mjs' } }]
  });
  assert.equal(afterInspect.knowledgeGaps.includes('linux_observation_stale'), false);
  const afterCheckout = composeComputerKnowledge({
    receipts: [observe, { id: 'c1', kind: 'tool', name: 'mission_laboratory_checkout', status: 'ok', output: { commitSha: 'e'.repeat(40) } }]
  });
  assert.equal(afterCheckout.knowledgeGaps.includes('linux_observation_stale'), true);
  const browser = {
    id: 'b1', kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: { authState: { state: 'signed_in', url: 'https://example.test', domain: 'example.test' }, observation: { digest: 'b'.repeat(64) } }
  };
  const mixed = composeComputerKnowledge({
    receipts: [browser, observe, { id: 'c1', kind: 'tool', name: 'mission_laboratory_construct', status: 'ok', output: {} }]
  });
  assert.equal(mixed.knowledgeGaps.includes('linux_observation_stale'), true);
  assert.equal(mixed.knowledgeGaps.includes('browser_observation_stale_after_act'), false);
});

test('declared patch capture fails closed on missing or truncated output', () => {
  const patch = Buffer.from('diff --git a/src/core/example.mjs b/src/core/example.mjs\n');
  const path = '/workspace/self-repair/nyaninja-aaaaaaaaaaaa.patch';
  const file = { path, size: patch.length, sha256: sha(patch), contentBase64: patch.toString('base64') };
  const complete = composeDeclaredOutputCapture({
    paths: [path],
    files: [file],
    executionIdentity: { digest: 'a'.repeat(64) }
  });
  assert.equal(verifyDeclaredOutputCapture(complete, { requiredPaths: [path] }).ok, true);
  const missing = composeDeclaredOutputCapture({ paths: [path], files: [], captureError: 'CONTAINER_FILE_NOT_FOUND' });
  assert.equal(verifyDeclaredOutputCapture(missing, { requiredPaths: [path] }).reason, 'DECLARED_OUTPUT_MISSING');
  const truncated = composeDeclaredOutputCapture({
    paths: [path],
    files: [{ ...file, size: patch.length + 8 }]
  });
  assert.equal(truncated.complete, false);
});

test('revision-pinned evaluation keeps the 500-file JSON staging limit', () => {
  assert.equal(JSON_STAGING_MAX_FILES, 500);
});

test('unchanged deterministic failures stay blocked and authorization failures are never retried', () => {
  const rows = [{
    kind: 'tool', name: 'mission_laboratory_verify', status: 'failed',
    output: { reason: 'LABORATORY_TESTS_FAILED', implementationId: 'lab-v1', environmentDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) }
  }];
  assert.equal(classifyExecutionFailure(rows[0]), 'deterministic');
  assert.equal(executionFailureStillApplies(rows, {
    toolName: 'mission_laboratory_verify',
    implementationId: 'lab-v1',
    environmentDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64)
  }), true);
  assert.equal(executionFailureStillApplies(rows, {
    toolName: 'mission_laboratory_verify',
    implementationId: 'lab-v2',
    environmentDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64)
  }), false);
  const auth = [{
    kind: 'tool', name: 'mission_laboratory_writeback_prepare', status: 'failed',
    output: { reason: 'APPROVAL_REQUIRED', implementationId: 'older' }
  }];
  assert.equal(classifyExecutionFailure(auth[0]), 'authorization');
  assert.equal(executionFailureStillApplies(auth, {
    toolName: 'mission_laboratory_writeback_prepare',
    implementationId: 'lab-v2'
  }), true);
});

test('computation reuse requires exact inputs and environment and render caching stays inactive', () => {
  const actionIdentity = createActionIdentity({
    kind: 'build',
    command: 'npm test',
    inputsDigest: 'a'.repeat(64),
    environmentDigest: 'b'.repeat(64),
    toolchainDigest: 'c'.repeat(64),
    policyDigest: 'd'.repeat(64),
    projectId: 'project-1'
  });
  const artifacts = [{ path: 'dist/app.js', content: 'ok' }];
  const actionRecord = createActionMemoryRecord(actionIdentity, {
    artifacts,
    logsDigest: '8'.repeat(64),
    verificationDigest: '9'.repeat(64),
    independentVerification: true
  });
  const firstIdentity = environmentIdentity();
  const replacedInstance = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerStartedWorkerRevision: 'a'.repeat(40),
    containerInstanceId: '9'.repeat(64),
    laboratoryWorldId: 'world-1',
    toolchainIdentity: 'c'.repeat(64),
    previewScriptSha256: 'd'.repeat(64),
    workspaceRevision: 4,
    blenderAvailable: true
  });
  const expected = {
    actionIdentity,
    executionDigest: firstIdentity.digest,
    compatibilityDigest: composeComputationCompatibility(firstIdentity).digest,
    repository: 'Neuralwiz/nyaninja',
    commitSha: 'f'.repeat(40)
  };
  const identity = composeComputationIdentity(expected);
  assert.equal(identity.renderCacheActive, false);
  const record = { ...identity, actionRecord };
  assert.equal(inspectComputationReuse(record, expected, artifacts).reuse, true);
  assert.notEqual(firstIdentity.digest, replacedInstance.digest);
  assert.equal(composeComputationCompatibility(firstIdentity).digest, composeComputationCompatibility(replacedInstance).digest);
  assert.equal(inspectComputationReuse(record, {
    ...expected,
    executionDigest: replacedInstance.digest,
    compatibilityDigest: composeComputationCompatibility(replacedInstance).digest
  }, artifacts).reuse, true);
  const changedToolchain = composeExecutionIdentity({
    workerRevision: 'a'.repeat(40),
    containerStartedWorkerRevision: 'a'.repeat(40),
    containerInstanceId: 'b'.repeat(64),
    laboratoryWorldId: 'world-1',
    toolchainIdentity: '1'.repeat(64),
    previewScriptSha256: 'd'.repeat(64),
    workspaceRevision: 4,
    blenderAvailable: true
  });
  assert.equal(inspectComputationReuse(record, {
    ...expected,
    executionDigest: changedToolchain.digest,
    compatibilityDigest: composeComputationCompatibility(changedToolchain).digest
  }, artifacts).reason, 'COMPUTATION_COMPATIBILITY_CHANGED');
  const store = { [actionRecord.identity]: actionRecord };
  const afterInstall = invalidateActionMemory(store, { kind: 'install', projectId: 'project-1' });
  assert.equal(afterInstall[actionRecord.identity], undefined);
  const camera = inspectRenderReuse({
    inputSha256: 'a'.repeat(64), view: 'front', cameraDigest: null,
    environmentDigest: 'b'.repeat(64), implementationId: PREVIEW_IMPLEMENTATION_ID,
    artifactSha256: 'c'.repeat(64), artifactSize: 12
  }, {
    inputSha256: 'a'.repeat(64), view: 'side', cameraDigest: null,
    environmentDigest: 'b'.repeat(64), implementationId: PREVIEW_IMPLEMENTATION_ID
  });
  assert.equal(camera.reason, 'RENDER_REUSE_CAMERA_CHANGED');
});
