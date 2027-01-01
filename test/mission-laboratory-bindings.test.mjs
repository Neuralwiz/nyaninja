import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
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
import { resolveProductionMissionBindings } from '../src/runner/mission-production-bindings.mjs';
import { composeBoundExecutionIdentity, composeExecutionIdentity } from '../src/core/execution-identity.mjs';

const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const COMMIT = 'a'.repeat(40);
const CLAIM = 'claim-1234567890123456';
const FIXTURE_PATCH = 'diff --git a/src/core/example.mjs b/src/core/example.mjs\n';
const committedContext = (taskId, missionId = 'mission-lab') => ({ missionId, taskId, claimId: CLAIM });

function laboratoryFixture({ dirtyFiles = 0, fileCount = 12, evaluation = null } = {}) {
  const files = new Map([
    ['src/core/example.mjs', { content: 'export const value = 1;\n', sha256: sha256('export const value = 1;\n') }]
  ]);
  const state = {
    commitSha: COMMIT,
    dirtyFiles,
    changedPaths: dirtyFiles ? ['src/core/example.mjs'] : [],
    patchSha256: sha256(dirtyFiles ? FIXTURE_PATCH : ''),
    fileCount,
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
        const patch = FIXTURE_PATCH;
        workspace.set('self-repair/nyaninja-' + COMMIT.slice(0, 12) + '.patch', {
          path: 'self-repair/nyaninja-' + COMMIT.slice(0, 12) + '.patch',
          content: patch
        });
        return {
          success: true,
          stdout: `status=dirty\ncommit=${COMMIT}\npath=self-repair/nyaninja-${COMMIT.slice(0, 12)}.patch\nbytes=${patch.length}\n`,
          workspaceFiles: [...workspace.values()]
        };
      },
      async observeComputer() {
        const identity = composeExecutionIdentity({
          workerRevision: 'b'.repeat(40),
          containerStartedWorkerRevision: 'b'.repeat(40),
          containerInstanceId: 'c'.repeat(64),
          toolchainIdentity: 'd'.repeat(64),
          previewScriptSha256: 'e'.repeat(64),
          blenderAvailable: true
        });
        return { digest: identity.digest, executionIdentity: identity };
      },
      async inspectProductSource() {
        return { status: 'ok', ...state, untrackedPaths: state.untrackedPaths ?? [], independent: true };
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
          if (file.content.split(edit.oldString).length !== 2) return { status: 'failed', reason: 'PRODUCT_SOURCE_EDIT_AMBIGUOUS' };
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
    },
    evaluateCandidate: evaluation
  };
}

function committedBoundIdentity({ missionId, taskId, claimId = CLAIM, commitSha = COMMIT } = {}) {
  return composeBoundExecutionIdentity({
    executionIdentity: composeExecutionIdentity({
      workerRevision: 'b'.repeat(40),
      containerStartedWorkerRevision: 'b'.repeat(40),
      containerInstanceId: 'c'.repeat(64),
      toolchainIdentity: 'd'.repeat(64),
      previewScriptSha256: 'e'.repeat(64),
      blenderAvailable: true
    }),
    missionId,
    taskId,
    claimId,
    repository: 'Neuralwiz/nyaninja',
    commitSha
  });
}

function registerLaboratory(registry, fixture, { missionId = 'mission-lab' } = {}) {
  for (const tool of createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    probeCommit: async ({ repository, commitSha }) => ({ repository, commitSha }),
    evaluateCandidate: fixture.evaluateCandidate,
    getMissionFence: () => ({
      projectId: 'a'.repeat(32), missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 2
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
        missionId: 'mission-lab'
      };
      fixture.projectCoordinator.records.set(record.writebackId, record);
      return record;
    }
  })) registry.register(tool);
  for (const tool of createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    evaluateCandidate: fixture.evaluateCandidate
  })) registry.register(tool);
}

test('reviewed defaults bind Laboratory capabilities without Runner credentials', () => {
  const defaults = resolveProductionMissionBindings({});
  assert.equal(defaults.executionBindings.some(binding => binding.toolName === 'mission_laboratory_construct'), true);
  assert.equal(defaults.executionBindings.some(binding => binding.toolName === 'terminal_exec'), false);
  assert.equal(defaults.verifierBindings.every((binding, index) =>
    binding.toolName !== defaults.executionBindings[index].toolName), true);
});

test('laboratory checkout, inspect and scoped construct settle only after independent verification', async () => {
  const fixture = laboratoryFixture();
  const registry = new ToolRegistry();
  registerLaboratory(registry, fixture, { missionId: 'mission-lab' });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-lab',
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
        id: 'inspect',
        goal: 'Read the pinned source file.',
        capability: { id: 'laboratory.inspect', version: '1.0.0' },
        risk: 'read', permissions: ['process.execute', 'workspace.read'], dependsOn: ['checkout'],
        context: { toolArguments: { path: 'src/core/example.mjs', commitSha: COMMIT } },
        resultSchema: 'nyaninja/mission-task-result/v1'
      }, {
        id: 'construct',
        goal: 'Apply the authorized scoped replacement.',
        capability: { id: 'laboratory.construct', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: ['inspect'],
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
    missionId: 'mission-lab',
    projectId: 'a'.repeat(32)
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.taskStates.checkout.verification.status, 'passed');
  assert.equal(result.taskStates.inspect.verification.status, 'passed');
  assert.equal(result.taskStates.construct.verification.status, 'passed');
  assert.equal(fixture.files.get('src/core/example.mjs').content.includes('value = 2'), true);
});

test('construct allows ordinary product tests and still rejects runtime-core and write-scope escapes', async () => {
  const fixture = laboratoryFixture();
  const tool = createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  }).find(item => item.name === 'mission_laboratory_construct');
  await assert.rejects(() => tool.execute({
    commitSha: COMMIT,
    allowedWritePaths: ['src/core'],
    edits: [{
      path: 'test/example.test.mjs',
      expectedSha256: 'd'.repeat(64),
      oldString: 'a',
      newString: 'b'
    }]
  }), /OUTSIDE_ALLOWED_WRITE_PATHS|LABORATORY_WRITE_SCOPE_DENIED/);
  await assert.rejects(() => tool.execute({
    commitSha: COMMIT,
    allowedWritePaths: ['src/core'],
    edits: [{
      path: 'src/runner/worker-api.mjs',
      expectedSha256: 'd'.repeat(64),
      oldString: 'a',
      newString: 'b'
    }]
  }), /PROTECTED_PATH|OUTSIDE_ALLOWED_WRITE_PATHS/);
});

test('laboratory verify does not unlock dependents when evaluator capacity is exceeded', async () => {
  const fixture = laboratoryFixture({ dirtyFiles: 1, fileCount: 1237 });
  const registry = new ToolRegistry();
  registerLaboratory(registry, fixture, { missionId: 'mission-lab-verify' });
  const compiledPlan = compileMissionPlan({
    plan: {
      schema: 'nyaninja/mission-plan/v1',
      missionId: 'mission-lab-verify',
      projectId: 'a'.repeat(32),
      maxParallelism: 1,
      tasks: [{
        id: 'verify',
        goal: 'Independently verify the candidate.',
        capability: { id: 'laboratory.verify', version: '1.0.0' },
        risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: [],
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
    missionId: 'mission-lab-verify',
    projectId: 'a'.repeat(32)
  });
  assert.equal(result.taskStates.verify.verification.status, 'not_run');
  assert.notEqual(result.taskStates.export?.status, 'completed');
});

test('independent laboratory verify rejects a substituted patch digest', async () => {
  const fixture = laboratoryFixture({
    dirtyFiles: 1,
    fileCount: 12,
    evaluation: async () => ({
      status: 'passed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox',
      verificationScope: 'focused', claimedFullVerification: false
    })
  });
  const verifier = createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    evaluateCandidate: fixture.evaluateCandidate
  }).find(item => item.name === 'mission_verify_laboratory_verify');
  const result = {
    status: 'inspected',
    candidateId: 'candidate-1',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT,
    expectedCommitSha: COMMIT,
    changedPaths: ['src/core/example.mjs'],
    patchSha256: 'e'.repeat(64),
    acceptanceTestDigest: fixture.state.acceptanceTestDigest,
    fileCount: 12,
    allowedWritePaths: ['src/core'],
    acceptanceTests: ['test/example.test.mjs'],
    verificationScope: 'focused',
    evaluationStatus: 'passed',
    evaluationReason: null,
    evaluationScope: 'focused',
    claimedFullVerification: false,
    constructorMayVerify: false,
    boundExecutionIdentity: committedBoundIdentity({ missionId: 'mission-lab', taskId: 'verify' })
  };
  const verdict = await verifier.execute({
    task: {
      id: 'verify',
      goal: 'Independently verify the candidate.',
      context: { toolArguments: {
        commitSha: COMMIT, allowedWritePaths: ['src/core'], candidateId: 'candidate-1',
        acceptanceTests: ['test/example.test.mjs'], verificationScope: 'focused'
      } }
    },
    result,
    resultDigest: digest(result),
    missionId: 'mission-lab',
    projectId: 'a'.repeat(32),
    planDigest: 'f'.repeat(64)
  }, committedContext('verify'));
  assert.equal(verdict.status, 'failed');
});

test('writeback prepare stays unpublished and binds the stored record', async () => {
  const fixture = laboratoryFixture({ dirtyFiles: 1 });
  const registry = new ToolRegistry();
  registerLaboratory(registry, fixture);
  const exportTool = registry.get('mission_laboratory_export');
  const exported = await exportTool.execute({ commitSha: COMMIT }, committedContext('export'));
  const prepare = registry.get('mission_laboratory_writeback_prepare');
  const prepared = await prepare.execute({
    accountId: '12345',
    commitSha: COMMIT,
    patchPath: exported.path,
    patchSha256: exported.sha256
  }, committedContext('prepare'));
  assert.equal(prepared.published, false);
  assert.equal(prepared.merged, false);
  assert.equal(prepared.baseSha, COMMIT);
  const verifier = registry.get('mission_verify_laboratory_writeback_prepare');
  const verdict = await verifier.execute({
    task: {
      id: 'prepare',
      context: { toolArguments: { commitSha: COMMIT, patchSha256: exported.sha256, patchPath: exported.path, accountId: '12345' } }
    },
    result: prepared,
    resultDigest: digest(prepared),
    missionId: 'mission-lab',
    projectId: 'a'.repeat(32),
    planDigest: 'f'.repeat(64)
  }, committedContext('prepare'));
  assert.equal(verdict.status, 'passed');
});

test('revision evaluator can accept a candidate larger than JSON staging without claiming full verification', async () => {
  const fixture = laboratoryFixture({
    dirtyFiles: 1,
    fileCount: 1237,
    evaluation: async ({ verificationScope }) => ({
      status: 'passed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox',
      verificationScope, claimedFullVerification: false
    })
  });
  const verifier = createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    evaluateCandidate: fixture.evaluateCandidate
  }).find(item => item.name === 'mission_verify_laboratory_verify');
  const result = {
    status: 'inspected',
    candidateId: 'candidate-1',
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT,
    expectedCommitSha: COMMIT,
    changedPaths: ['src/core/example.mjs'],
    patchSha256: fixture.state.patchSha256,
    acceptanceTestDigest: fixture.state.acceptanceTestDigest,
    fileCount: 1237,
    allowedWritePaths: ['src/core'],
    acceptanceTests: ['test/example.test.mjs'],
    verificationScope: 'focused',
    evaluationStatus: 'passed',
    claimedFullVerification: false,
    constructorMayVerify: false,
    boundExecutionIdentity: committedBoundIdentity({ missionId: 'mission-lab', taskId: 'verify' })
  };
  const verdict = await verifier.execute({
    task: {
      id: 'verify',
      context: { toolArguments: {
        commitSha: COMMIT, allowedWritePaths: ['src/core'], candidateId: 'candidate-1',
        acceptanceTests: ['test/example.test.mjs'], verificationScope: 'focused'
      } }
    },
    result,
    resultDigest: digest(result),
    missionId: 'mission-lab',
    projectId: 'a'.repeat(32),
    planDigest: 'f'.repeat(64)
  }, committedContext('verify'));
  assert.equal(verdict.status, 'passed');
});

test('focused verification cannot claim full repository verification', async () => {
  const fixture = laboratoryFixture({
    dirtyFiles: 1,
    fileCount: 1237,
    evaluation: async () => ({
      status: 'passed', independent: true, evaluatorId: 'NyaNinjaRepairSandbox',
      verificationScope: 'focused', claimedFullVerification: true
    })
  });
  const verifier = createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    evaluateCandidate: fixture.evaluateCandidate
  }).find(item => item.name === 'mission_verify_laboratory_verify');
  const result = {
    status: 'inspected', candidateId: 'candidate-1', repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT, patchSha256: fixture.state.patchSha256,
    acceptanceTestDigest: fixture.state.acceptanceTestDigest,
    changedPaths: ['src/core/example.mjs'], verificationScope: 'focused',
    claimedFullVerification: true, constructorMayVerify: false,
    boundExecutionIdentity: committedBoundIdentity({ missionId: 'mission-lab', taskId: 'verify' })
  };
  const verdict = await verifier.execute({
    task: {
      id: 'verify',
      context: { toolArguments: {
        commitSha: COMMIT, allowedWritePaths: ['src/core'], candidateId: 'candidate-1',
        acceptanceTests: ['test/example.test.mjs'], verificationScope: 'focused'
      } }
    },
    result,
    resultDigest: digest(result),
    missionId: 'mission-lab',
    projectId: 'a'.repeat(32),
    planDigest: 'f'.repeat(64)
  }, committedContext('verify'));
  assert.equal(verdict.status, 'failed');
});

test('untracked candidate files fail closed', async () => {
  const fixture = laboratoryFixture({ dirtyFiles: 1, fileCount: 12 });
  fixture.state.untrackedPaths = ['src/core/extra.mjs'];
  const tool = createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator
  }).find(item => item.name === 'mission_laboratory_verify');
  await assert.rejects(() => tool.execute({
    commitSha: COMMIT,
    allowedWritePaths: ['src/core'],
    candidateId: 'candidate-1',
    acceptanceTests: ['test/example.test.mjs'],
    verificationScope: 'focused'
  }), /PRODUCT_SOURCE_UNTRACKED_FILES/);
});

test('committed laboratory execution requires task and claim identity', async () => {
  const fixture = laboratoryFixture();
  fixture.executionAgent.observeComputer = async () => ({
    digest: 'a'.repeat(64),
    executionIdentity: composeExecutionIdentity({
      workerRevision: 'b'.repeat(40),
      containerInstanceId: 'c'.repeat(64),
      toolchainIdentity: 'd'.repeat(64),
      previewScriptSha256: 'e'.repeat(64),
      blenderAvailable: true
    })
  });
  const tool = createLaboratoryMissionTools({
    executionAgent: fixture.executionAgent,
    projectCoordinator: fixture.projectCoordinator,
    getMissionFence: () => ({
      projectId: 'a'.repeat(32), missionId: 'mission-lab', runId: 'run-1', attemptId: 'attempt-1', generation: 2
    })
  }).find(item => item.name === 'mission_laboratory_checkout');
  await assert.rejects(() => tool.execute({ commitSha: COMMIT }), /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/);
  const result = await tool.execute({ commitSha: COMMIT }, {
    missionId: 'mission-lab', taskId: 'checkout', claimId: 'claim-1234567890123456'
  });
  assert.equal(result.boundExecutionIdentity.taskId, 'checkout');
  assert.equal(result.boundExecutionIdentity.claimId, 'claim-1234567890123456');
  assert.equal(result.boundExecutionIdentity.missionId, 'mission-lab');
  assert.equal(result.boundExecutionIdentity.leaseGeneration, 2);
});

test('writeback prepare rejects a candidate that changed after export', async () => {
  const fixture = laboratoryFixture({ dirtyFiles: 1 });
  const registry = new ToolRegistry();
  registerLaboratory(registry, fixture);
  const exported = await registry.get('mission_laboratory_export').execute({ commitSha: COMMIT }, committedContext('export'));
  fixture.state.patchSha256 = sha256('changed-after-export');
  await assert.rejects(() => registry.get('mission_laboratory_writeback_prepare').execute({
    accountId: '12345',
    commitSha: COMMIT,
    patchPath: exported.path,
    patchSha256: exported.sha256
  }, committedContext('prepare')), /GITHUB_WRITEBACK_CANDIDATE_CHANGED/);
});

test('Laboratory verifiers inspect the checkout leased to the current Mission', async () => {
  const fixture = laboratoryFixture({ dirtyFiles: 1 });
  const registry = new ToolRegistry();
  registerLaboratory(registry, fixture);
  const exported = await registry.get('mission_laboratory_export').execute({ commitSha: COMMIT }, committedContext('export'));
  const fence = { missionId: 'mission-lab' };
  const inspect = fixture.executionAgent.inspectProductSource.bind(fixture.executionAgent);
  const seen = [];
  fixture.executionAgent.inspectProductSource = async received => {
    seen.push(received);
    return received === fence ? inspect(received) : { status: 'missing' };
  };
  const verifier = createLaboratoryMissionVerifierTools({
    executionAgent: fixture.executionAgent, projectCoordinator: fixture.projectCoordinator, getMissionFence: () => fence
  }).find(item => item.name === 'mission_verify_laboratory_export');
  const verdict = await verifier.execute({
    task: { id: 'export', context: { toolArguments: { commitSha: COMMIT } } },
    result: exported, resultDigest: digest(exported), missionId: 'mission-lab', projectId: 'a'.repeat(32), planDigest: 'f'.repeat(64)
  }, committedContext('export'));
  assert.equal(verdict.status, 'passed');
  assert.deepEqual(seen, [fence]);
});


test('checkout verifier rejects repository substring impostors', async () => {
  const fixture = laboratoryFixture();
  const verifier = createLaboratoryMissionVerifierTools({ executionAgent: fixture.executionAgent, projectCoordinator: fixture.projectCoordinator }).find(item => item.name === 'mission_verify_laboratory_checkout');
  const result = { repository: 'Neuralwiz/nyaninja', commitSha: COMMIT, boundExecutionIdentity: committedBoundIdentity({ missionId: 'mission-lab', taskId: 'checkout' }) };
  const input = { task: { id: 'checkout', context: { toolArguments: { commitSha: COMMIT } } }, result, resultDigest: digest(result), missionId: 'mission-lab', projectId: 'a'.repeat(32), planDigest: 'f'.repeat(64) };
  for (const [remote, expected] of [
    ['https://github.com/Neuralwiz/nyaninja.git', 'passed'],
    ['git@github.com:Neuralwiz/nyaninja.git', 'passed'],
    ['https://github.com/Neuralwiz/nyaninja-fork.git', 'failed'],
    ['https://example.com/Neuralwiz/nyaninja.git', 'failed'],
    ['https://github.com/other/repo?target=Neuralwiz/nyaninja', 'failed']
  ]) {
    fixture.state.remote = remote;
    assert.equal((await verifier.execute(input, committedContext('checkout'))).status, expected, remote);
  }
});
