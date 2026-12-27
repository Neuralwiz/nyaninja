import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import {
  composeBoundExecutionIdentity,
  composeComputationCompatibility,
  composeExecutionIdentity,
  inspectBoundExecutionIdentity
} from '../src/core/execution-identity.mjs';
import {
  bindRevisionVerificationEvidence,
  createRevisionVerificationContract,
  revisionVerificationLimits
} from '../src/core/laboratory-revision-verification.mjs';
import { composeDeclaredOutputCapture, verifyDeclaredOutputCapture } from '../src/core/declared-output-capture.mjs';
import {
  composeComputationIdentity,
  createActionIdentity,
  createActionMemoryRecord,
  inspectComputationReuse
} from '../src/core/action-memory.mjs';
import {
  classifyExecutionFailure,
  executionFailureStillApplies
} from '../src/core/preview-failure-scope.mjs';
import { isLinuxComputerMutation } from '../src/core/computer-working-set.mjs';
import { compileMissionPlan } from '../src/core/mission-task-graph.mjs';
import { createRegistryMissionVerifier } from '../src/core/mission-commander-bridge.mjs';
import { createMissionTaskDispatcher } from '../src/core/mission-task-dispatcher.mjs';
import { createMemoryMissionTaskStore } from '../src/core/mission-task-scheduler.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  LABORATORY_MISSION_CAPABILITY_PROFILES,
  LABORATORY_MISSION_TOOL_BINDINGS,
  LABORATORY_MISSION_VERIFIER_BINDINGS,
  createLaboratoryMissionTools,
  createLaboratoryMissionVerifierTools
} from '../src/runner/mission-laboratory-bindings.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const COMMIT = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const FIXTURE_PATCH = 'diff --git a/src/core/example.mjs b/src/core/example.mjs\n';

function executionIdentity() {
  return composeExecutionIdentity({
    workerRevision: 'c'.repeat(40),
    containerStartedWorkerRevision: 'c'.repeat(40),
    containerInstanceId: 'd'.repeat(64),
    toolchainIdentity: 'e'.repeat(64),
    previewScriptSha256: 'f'.repeat(64),
    blenderAvailable: true
  });
}

function laboratoryFixture() {
  const files = new Map([
    ['src/core/example.mjs', { content: 'export const value = 1;\n', sha256: sha256('export const value = 1;\n') }]
  ]);
  const state = {
    commitSha: COMMIT,
    dirtyFiles: 0,
    changedPaths: [],
    patchSha256: sha256(''),
    fileCount: 12,
    acceptanceTestDigest: 'b'.repeat(64),
    remote: 'https://github.com/Neuralwiz/nyaninja.git'
  };
  const workspace = new Map();
  return {
    state,
    files,
    workspace,
    executionAgent: {
      async executeTerminal({ command }) {
        if (command.includes('git clone') || command.includes('ISOLATED_NEW_CHECKOUT') || command.includes('fetch --depth 50')) {
          return {
            success: true,
            stdout: `receipt=${JSON.stringify({ status: 'checked_out', preflight: state.dirtyFiles ? 'RESUMABLE' : 'READY', commit: COMMIT, commitSha: COMMIT, shallow: true, dirty: state.dirtyFiles, dirtyFiles: state.dirtyFiles, reused: true, root: '/opt/nyaninja-source' })}\nreused=true\ncommit=${COMMIT}\nshallow=true\ndirty=${state.dirtyFiles}\nroot=/opt/nyaninja-source\n`
          };
        }
        workspace.set('self-repair/nyaninja-' + COMMIT.slice(0, 12) + '.patch', {
          path: 'self-repair/nyaninja-' + COMMIT.slice(0, 12) + '.patch',
          content: FIXTURE_PATCH
        });
        return {
          success: true,
          stdout: `status=dirty\ncommit=${COMMIT}\npath=self-repair/nyaninja-${COMMIT.slice(0, 12)}.patch\nbytes=${FIXTURE_PATCH.length}\n`,
          workspaceFiles: [...workspace.values()]
        };
      },
      async observeComputer() {
        const identity = executionIdentity();
        return { digest: identity.digest, executionIdentity: identity };
      },
      async inspectProductSource() {
        return { status: 'ok', ...state, untrackedPaths: [], independent: true };
      },
      async readProductSourceFile({ path, offset = 0, maxChars = 12000 }) {
        const file = files.get(path);
        if (!file) return { status: 'failed', reason: 'PRODUCT_SOURCE_FILE_MISSING' };
        return {
          status: 'ok', path, sha256: file.sha256, content: file.content.slice(offset, offset + maxChars),
          offset, size: file.content.length
        };
      },
      async applyProductSourceEdits({ commitSha, edits }) {
        if (commitSha !== state.commitSha) return { status: 'failed', reason: 'PRODUCT_SOURCE_COMMIT_MISMATCH' };
        const applied = [];
        for (const edit of edits) {
          const file = files.get(edit.path);
          if (!file || file.sha256 !== edit.expectedSha256) return { status: 'failed', reason: 'PRODUCT_SOURCE_HASH_MISMATCH' };
          const next = file.content.replace(edit.oldString, edit.newString);
          const updated = { content: next, sha256: sha256(next) };
          files.set(edit.path, updated);
          applied.push({ path: edit.path, oldSha256: file.sha256, newSha256: updated.sha256 });
        }
        state.dirtyFiles = applied.length;
        state.changedPaths = applied.map(item => item.path);
        state.patchSha256 = sha256(FIXTURE_PATCH);
        return { status: 'applied', commitSha, files: applied };
      }
    },
    projectCoordinator: {
      async getWorkspaceExecutionSnapshot() {
        return { files: [...workspace.values()].map(file => ({ ...file, sha256: sha256(file.content) })) };
      },
      async writeWorkspaceFile({ path, content }) {
        const saved = { path, content, sha256: sha256(content) };
        workspace.set(path, saved);
        return saved;
      },
      async readWorkspaceFile({ path }) {
        const file = workspace.get(path);
        return file ? { ...file, content: file.content } : null;
      },
      records: new Map(),
      async getGitHubWriteback({ writebackId }) {
        return this.records.get(writebackId) ?? null;
      }
    }
  };
}

test('integrated laboratory checkout, construct, independent verify and unpublished writeback keep committed identities', async () => {
  const fixture = laboratoryFixture();
  const registry = new ToolRegistry();
  const evaluation = async ({ verificationScope, inspected }) => ({
    status: 'passed',
    independent: true,
    evaluatorId: 'NyaNinjaRepairSandbox',
    verificationScope,
    claimedFullVerification: false,
    patchSha256: inspected.patchSha256
  });
  for (const tool of createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    probeCommit: async ({ repository, commitSha }) => ({ repository, commitSha }),
    evaluateCandidate: evaluation,
    getMissionFence: () => ({
      projectId: 'a'.repeat(32), missionId: 'mission-integrate', runId: 'run-1', attemptId: 'attempt-1', generation: 2
    }),
    prepareWriteback: async ({ repository, ref, patchPath }) => {
      const file = await fixture.projectCoordinator.readWorkspaceFile({ path: patchPath });
      const record = {
        status: 'prepared',
        writebackId: 'c'.repeat(32),
        repository,
        baseSha: ref,
        patchPath,
        patchSha256: file.sha256,
        missionId: 'mission-integrate'
      };
      fixture.projectCoordinator.records.set(record.writebackId, record);
      return record;
    }
  })) registry.register(tool);
  for (const tool of createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    evaluateCandidate: evaluation
  })) registry.register(tool);

  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-integrate',
      projectId: 'a'.repeat(32),
      maxParallelism: 1,
      tasks: [{
        id: 'checkout',
        goal: 'Pin the product source checkout.',
        capability: { id: 'laboratory.checkout', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: [],
        context: { toolArguments: { commitSha: COMMIT } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'construct',
        goal: 'Apply the authorized scoped replacement.',
        capability: { id: 'laboratory.construct', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: ['checkout'],
        context: {
          toolArguments: {
            commitSha: COMMIT,
            allowedWritePaths: ['src/core'],
            edits: [{
              path: 'src/core/example.mjs',
              expectedSha256: sha256('export const value = 1;\n'),
              oldString: 'value = 1',
              newString: 'value = 2'
            }]
          }
        },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'verify',
        goal: 'Independently verify the candidate.',
        capability: { id: 'laboratory.verify', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: ['construct'],
        context: {
          toolArguments: {
            commitSha: COMMIT,
            allowedWritePaths: ['src/core'],
            candidateId: 'candidate-1',
            acceptanceTests: ['test/example.test.mjs'],
            verificationScope: 'focused'
          }
        },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'export',
        goal: 'Export the verified patch.',
        capability: { id: 'laboratory.export', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: ['verify'],
        context: { toolArguments: { commitSha: COMMIT } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }]
    },
    capabilityProfiles: LABORATORY_MISSION_CAPABILITY_PROFILES
  });
  const dispatcher = createMissionTaskDispatcher({
    registry,
    bindings: LABORATORY_MISSION_TOOL_BINDINGS,
    authorizeTask: async () => ({ allowed: true, approved: true }),
    verifyTask: createRegistryMissionVerifier({
      registry,
      executionBindings: LABORATORY_MISSION_TOOL_BINDINGS,
      verifierBindings: LABORATORY_MISSION_VERIFIER_BINDINGS
    })
  });
  const result = await dispatcher.run({
    compiledPlan,
    store: createMemoryMissionTaskStore(),
    missionId: 'mission-integrate',
    projectId: 'a'.repeat(32)
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.taskStates.checkout.result.boundExecutionIdentity.taskId, 'checkout');
  assert.equal(result.taskStates.construct.result.boundExecutionIdentity.taskId, 'construct');
  assert.equal(result.taskStates.verify.result.boundExecutionIdentity.taskId, 'verify');
  assert.equal(typeof result.taskStates.checkout.result.boundExecutionIdentity.claimId, 'string');
  assert.equal(result.taskStates.export.result.gitHubWrite, false);

  const verifiedPatch = result.taskStates.construct.result.patchSha256;
  fixture.state.patchSha256 = sha256('mutated-after-verification');
  const verifier = registry.get('mission_verify_laboratory_verify');
  const mutated = {
    ...result.taskStates.verify.result,
    patchSha256: verifiedPatch
  };
  const verdict = await verifier.execute({
    task: {
      id: 'verify',
      context: { toolArguments: compiledPlan.tasks.find(task => task.id === 'verify').context.toolArguments }
    },
    result: mutated,
    resultDigest: digest(mutated),
    missionId: 'mission-integrate',
    projectId: 'a'.repeat(32),
    planDigest: compiledPlan.planDigest
  }, { missionId: 'mission-integrate', taskId: 'verify', claimId: result.taskStates.verify.result.boundExecutionIdentity.claimId });
  assert.equal(verdict.status, 'failed');
});

test('revision verification stays independent, rejects a changed candidate and keeps sandbox limits', () => {
  const limits = revisionVerificationLimits();
  assert.equal(limits.archiveMaxBytes, 32 * 1024 * 1024);
  assert.equal(limits.extractMaxBytes, 64 * 1024 * 1024);
  assert.equal(limits.patchMaxBytes, 256 * 1024);
  const contract = createRevisionVerificationContract({
    candidateId: 'candidate-1',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT,
    treeSha: TREE,
    archiveSha256: '1'.repeat(64),
    patchSha256: '2'.repeat(64),
    allowedWritePaths: ['src/core'],
    acceptanceTests: ['test/example.test.mjs'],
    verificationScope: 'focused',
    missionId: 'mission-integrate'
  });
  const evidence = {
    evaluatorId: 'NyaNinjaRepairSandbox',
    contractDigest: contract.digest,
    archiveSha256: contract.archiveSha256,
    patchSha256: contract.patchSha256,
    commitSha: contract.commitSha,
    treeSha: contract.treeSha,
    verificationScope: 'focused',
    claimedFullVerification: false,
    baseTreeDigest: '3'.repeat(64),
    candidateTreeDigest: '4'.repeat(64),
    missionId: 'mission-integrate',
    status: 'passed',
    testPassed: true,
    logsDigest: '5'.repeat(64)
  };
  assert.equal(bindRevisionVerificationEvidence(contract, evidence).status, 'accepted');
  const changed = createRevisionVerificationContract({
    ...contract,
    patchSha256: '9'.repeat(64)
  });
  assert.equal(bindRevisionVerificationEvidence(changed, evidence).reason, 'LABORATORY_EVIDENCE_MISMATCH');
});

test('committed laboratory verification rejects a receipt that omits bound task identity', async () => {
  const fixture = laboratoryFixture();
  const verifier = createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  }).find(item => item.name === 'mission_verify_laboratory_checkout');
  const result = {
    status: 'checked_out',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT
  };
  const verdict = await verifier.execute({
    task: { id: 'checkout', context: { toolArguments: { commitSha: COMMIT } } },
    result,
    resultDigest: digest(result),
    missionId: 'mission-integrate',
    projectId: 'a'.repeat(32),
    planDigest: 'f'.repeat(64)
  }, { missionId: 'mission-integrate', taskId: 'checkout', claimId: 'claim-1234567890123456' });
  assert.equal(verdict.status, 'failed');
});

test('declared capture, unknown identities, blockers, reuse and working-set defect stay fail-closed', () => {
  const identity = executionIdentity();
  assert.equal(identity.containerImageDigest, null);
  assert.equal(identity.containerImageDigestSource, 'unknown');
  const bound = composeBoundExecutionIdentity({
    executionIdentity: identity,
    missionId: 'mission-integrate',
    taskId: 'verify',
    claimId: 'claim-1234567890123456',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT
  });
  assert.equal(inspectBoundExecutionIdentity(bound, {
    missionId: 'mission-integrate', taskId: 'verify', claimId: 'claim-1234567890123456',
    commitSha: COMMIT, requireCommittedTask: true
  }).ok, true);
  assert.equal(inspectBoundExecutionIdentity(null, {
    missionId: 'mission-integrate', taskId: 'verify', requireCommittedTask: true
  }).reason, 'BOUND_EXECUTION_IDENTITY_INVALID');
  assert.equal(inspectBoundExecutionIdentity(composeBoundExecutionIdentity({
    executionIdentity: identity, missionId: 'mission-integrate', repository: 'Neuralwiz/nyaninja', commitSha: COMMIT
  }), { requireCommittedTask: true }).reason, 'BOUND_EXECUTION_TASK_IDENTITY_REQUIRED');

  const path = '/workspace/self-repair/nyaninja-aaaaaaaaaaaa.patch';
  const missing = composeDeclaredOutputCapture({ paths: [path], files: [], captureError: 'CONTAINER_FILE_NOT_FOUND' });
  assert.equal(verifyDeclaredOutputCapture(missing, { requiredPaths: [path] }).reason, 'DECLARED_OUTPUT_MISSING');

  const unknown = [{
    kind: 'tool', name: 'mission_laboratory_construct', status: 'failed',
    output: { reason: 'TASK_LEASE_EXPIRED_OUTCOME_UNKNOWN', effectState: 'unknown' }
  }];
  assert.equal(classifyExecutionFailure(unknown[0]), 'unknown_side_effect');
  assert.equal(executionFailureStillApplies(unknown, { toolName: 'mission_laboratory_construct' }), true);

  const blocked = [{
    kind: 'tool', name: 'mission_laboratory_verify', status: 'failed',
    output: { reason: 'LABORATORY_TESTS_FAILED', implementationId: 'lab-v1', environmentDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) }
  }];
  assert.equal(executionFailureStillApplies(blocked, {
    toolName: 'mission_laboratory_verify',
    implementationId: 'lab-v1',
    environmentDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64)
  }), true);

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
  const expected = {
    actionIdentity,
    executionDigest: identity.digest,
    compatibilityDigest: composeComputationCompatibility(identity).digest,
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT
  };
  const record = { ...composeComputationIdentity(expected), actionRecord };
  assert.equal(inspectComputationReuse(record, expected, artifacts).reuse, true);
  const replacedInstance = composeExecutionIdentity({
    workerRevision: 'c'.repeat(40),
    containerStartedWorkerRevision: 'c'.repeat(40),
    containerInstanceId: '9'.repeat(64),
    toolchainIdentity: 'e'.repeat(64),
    previewScriptSha256: 'f'.repeat(64),
    blenderAvailable: true
  });
  assert.notEqual(replacedInstance.digest, identity.digest);
  assert.equal(inspectComputationReuse(record, {
    ...expected,
    executionDigest: replacedInstance.digest,
    compatibilityDigest: composeComputationCompatibility(replacedInstance).digest
  }, artifacts).reuse, true);
  const changedPreview = composeExecutionIdentity({
    workerRevision: 'c'.repeat(40),
    containerStartedWorkerRevision: 'c'.repeat(40),
    containerInstanceId: 'd'.repeat(64),
    toolchainIdentity: 'e'.repeat(64),
    previewScriptSha256: '1'.repeat(64),
    blenderAvailable: true
  });
  assert.equal(inspectComputationReuse(record, {
    ...expected,
    executionDigest: changedPreview.digest,
    compatibilityDigest: composeComputationCompatibility(changedPreview).digest
  }, artifacts).reason, 'COMPUTATION_COMPATIBILITY_CHANGED');

  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'product_source_checkout' }), true);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'mission_laboratory_checkout' }), true);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'mission_laboratory_inspect' }), false);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'laboratory_world', input: { action: 'inspect' } }), false);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'laboratory_world', input: { action: 'establish' } }), true);
});
