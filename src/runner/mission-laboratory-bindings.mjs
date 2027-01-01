/**
 * Reviewed Mission bindings for the existing cloud-native Laboratory.
 * These wrap product-source checkout, scoped construction, independent
 * inspection and writeback preparation. They are not a second Runner,
 * scheduler, journal or unrestricted terminal.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { verifyCompiledMissionPlan } from '../core/mission-task-graph.mjs';
import { loadMissionToolReceipts } from '../core/mission-run-continuity.mjs';
import { composeBoundExecutionIdentity, inspectBoundExecutionIdentity } from '../core/execution-identity.mjs';
import { verifyDeclaredOutputCapture } from '../core/declared-output-capture.mjs';
import { authorizeLaboratoryCheckoutWrite, WRITE_POLICY_SCHEMA } from '../policy/write-scope.mjs';
import { PRODUCT_REPOSITORY, PRODUCT_SOURCE_ROOT, parseProductSourceCheckoutOutput, parseProductSourcePatchOutput, productSourceCheckoutCommand, productSourcePatchCommand } from './product-source-workspace.mjs';
import { JSON_STAGING_MAX_FILES, normalizeAcceptanceTests } from '../core/laboratory-revision-verification.mjs';

const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = SHA256;
const MAX_EVALUATOR_FILES = JSON_STAGING_MAX_FILES;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const LABORATORY_MISSION_CAPABILITY_PROFILES = Object.freeze([
  Object.freeze({
    id: 'laboratory.checkout', version: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']), maxRisk: 'write'
  }),
  Object.freeze({
    id: 'laboratory.inspect', version: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']), maxRisk: 'read'
  }),
  Object.freeze({
    id: 'laboratory.construct', version: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']), maxRisk: 'write'
  }),
  Object.freeze({
    id: 'laboratory.verify', version: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']), maxRisk: 'write'
  }),
  Object.freeze({
    id: 'laboratory.export', version: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']), maxRisk: 'write'
  }),
  Object.freeze({
    id: 'laboratory.writeback_prepare', version: '1.0.0',
    permissions: Object.freeze(['github.repositories.read']), maxRisk: 'read'
  })
]);

export const LABORATORY_MISSION_TOOL_BINDINGS = Object.freeze([
  Object.freeze({
    capabilityId: 'laboratory.checkout', capabilityVersion: '1.0.0',
    toolName: 'mission_laboratory_checkout', toolVersion: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']),
    toolCapabilities: Object.freeze(['process.execute', 'workspace.read'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.inspect', capabilityVersion: '1.0.0',
    toolName: 'mission_laboratory_inspect', toolVersion: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']),
    toolCapabilities: Object.freeze(['process.execute', 'workspace.read'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.construct', capabilityVersion: '1.0.0',
    toolName: 'mission_laboratory_construct', toolVersion: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']),
    toolCapabilities: Object.freeze(['process.execute', 'workspace.read'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.verify', capabilityVersion: '1.0.0',
    toolName: 'mission_laboratory_verify', toolVersion: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']),
    toolCapabilities: Object.freeze(['process.execute', 'workspace.read'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.export', capabilityVersion: '1.0.0',
    toolName: 'mission_laboratory_export', toolVersion: '1.0.0',
    permissions: Object.freeze(['process.execute', 'workspace.read']),
    toolCapabilities: Object.freeze(['process.execute', 'workspace.read'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.writeback_prepare', capabilityVersion: '1.0.0',
    toolName: 'mission_laboratory_writeback_prepare', toolVersion: '1.0.0',
    permissions: Object.freeze(['github.repositories.read']),
    toolCapabilities: Object.freeze(['github.repositories.read'])
  })
]);

export const LABORATORY_MISSION_VERIFIER_BINDINGS = Object.freeze([
  Object.freeze({
    capabilityId: 'laboratory.checkout', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_laboratory_checkout', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.inspect', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_laboratory_inspect', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.construct', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_laboratory_construct', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.verify', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_laboratory_verify', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.export', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_laboratory_export', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'laboratory.writeback_prepare', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_laboratory_writeback_prepare', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  })
]);

const VERIFIER_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    task: { type: 'object' },
    result: { type: ['object', 'array'] },
    resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    missionId: { type: 'string' },
    projectId: { type: 'string' },
    planDigest: { type: 'string' }
  },
  required: ['task', 'result', 'resultDigest', 'missionId', 'projectId', 'planDigest'],
  additionalProperties: false
});

const VERIFIER_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['passed', 'failed', 'not_run'] },
    resultDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    verifier: { type: 'string' },
    evaluatorDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' }
  },
  required: ['status', 'resultDigest', 'verifier'],
  additionalProperties: false
});

function verdict(status, resultDigest, verifier) {
  return {
    status,
    resultDigest,
    verifier,
    evaluatorDigest: sha256(canonicalJson({ verifier, resultDigest, status }))
  };
}

function boundResult(input, context = {}) {
  if (!isRecord(input) || !DIGEST.test(input.resultDigest ?? '') ||
      !(isRecord(input.result) || Array.isArray(input.result))) {
    return { ok: false };
  }
  const digest = sha256(canonicalJson(input.result));
  if (digest !== input.resultDigest) return { ok: false };
  if (typeof context?.taskId === 'string' && typeof input.task?.id === 'string' && context.taskId !== input.task.id) {
    return { ok: false };
  }
  const bound = input.result?.boundExecutionIdentity;
  if (!bound) return { ok: false };
  const inspected = inspectBoundExecutionIdentity(bound, {
    missionId: input.missionId ?? null,
    taskId: input.task?.id ?? context?.taskId ?? null,
    claimId: typeof context?.claimId === 'string' ? context.claimId : null,
    commitSha: requestedCommit(input.task),
    requireCommittedTask: true
  });
  if (inspected.ok !== true) return { ok: false };
  return { ok: true };
}

function verifierTool({ name, description, execute }) {
  return Object.freeze({
    name,
    description,
    risk: 'read',
    version: '1.0.0',
    capabilities: Object.freeze(['mission.verify']),
    effects: Object.freeze([]),
    approvalPolicy: 'never',
    inputSchema: VERIFIER_INPUT_SCHEMA,
    outputSchema: VERIFIER_OUTPUT_SCHEMA,
    execute
  });
}

function requestedCommit(task) {
  const commitSha = task?.context?.toolArguments?.commitSha;
  return SHA1.test(commitSha ?? '') ? commitSha : null;
}

function requestedPath(task) {
  const path = task?.context?.toolArguments?.path;
  return typeof path === 'string' && path.trim() ? path : null;
}

function requestedEdits(task) {
  const edits = task?.context?.toolArguments?.edits;
  return Array.isArray(edits) ? edits : null;
}

function requestedWritePaths(task) {
  const paths = task?.context?.toolArguments?.allowedWritePaths;
  return Array.isArray(paths) ? paths.filter(path => typeof path === 'string' && path.trim()) : [];
}

function acceptanceDigest(inspected) {
  return SHA256.test(inspected?.acceptanceTestDigest ?? '') ? inspected.acceptanceTestDigest : null;
}

export function remoteMatches(remote) {
  if (typeof remote !== 'string') return false;
  const expected = PRODUCT_REPOSITORY.toLowerCase();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9_.-]+\/[a-z0-9_.-]+)$/i.exec(remote);
  return match !== null && match[1].replace(/\.git$/i, '').toLowerCase() === expected;
}

function scopedWrite(path, allowedWritePaths) {
  return authorizeLaboratoryCheckoutWrite(path, { schema: WRITE_POLICY_SCHEMA, allowedWritePaths });
}

async function inspectCheckout(executionAgent, missionFence) {
  if (!executionAgent || typeof executionAgent.inspectProductSource !== 'function') return null;
  try {
    return await executionAgent.inspectProductSource(missionFence);
  } catch {
    return null;
  }
}

function requireCommittedLaboratoryIdentity(fence, context = {}) {
  if (!fence) return { taskId: null, claimId: null };
  const taskId = typeof context?.taskId === 'string' && TASK_ID.test(context.taskId) ? context.taskId : null;
  const claimId = typeof context?.claimId === 'string' && TASK_ID.test(context.claimId) ? context.claimId : null;
  if (!taskId || !claimId) throw new Error('LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED');
  if (typeof context.missionId === 'string' && fence.missionId && context.missionId !== fence.missionId) {
    throw new Error('LABORATORY_MISSION_IDENTITY_MISMATCH');
  }
  return { taskId, claimId };
}

async function bindLaboratoryExecution(executionAgent, fence, extra = {}) {
  let observation = null;
  if (executionAgent && typeof executionAgent.observeComputer === 'function') {
    try { observation = await executionAgent.observeComputer(fence); }
    catch { observation = null; }
  }
  const executionIdentity = observation?.executionIdentity ?? extra.executionIdentity ?? null;
  let boundExecutionIdentity = null;
  if (executionIdentity) {
    try {
      boundExecutionIdentity = composeBoundExecutionIdentity({
        executionIdentity,
        missionId: fence?.missionId ?? extra.missionId ?? null,
        taskId: extra.taskId ?? null,
        claimId: extra.claimId ?? null,
        runId: fence?.runId ?? null,
        attemptId: fence?.attemptId ?? null,
        leaseGeneration: Number.isSafeInteger(fence?.generation) ? fence.generation : null,
        repository: extra.repository ?? PRODUCT_REPOSITORY,
        commitSha: extra.commitSha ?? null,
        environmentGenomeDigest: extra.environmentGenomeDigest ?? observation?.capabilitySnapshot?.environmentDigest ?? null,
        candidateId: extra.candidateId ?? null,
        patchSha256: extra.patchSha256 ?? null,
        artifactDigests: extra.artifactDigests ?? []
      });
    } catch {
      boundExecutionIdentity = null;
    }
  }
  if (fence) {
    const inspected = inspectBoundExecutionIdentity(boundExecutionIdentity, {
      missionId: fence.missionId ?? null,
      taskId: extra.taskId ?? null,
      claimId: extra.claimId ?? null,
      requireCommittedTask: true
    });
    if (inspected.ok !== true) throw new Error(inspected.reason ?? 'BOUND_EXECUTION_IDENTITY_INVALID');
  }
  return {
    executionIdentity,
    boundExecutionIdentity,
    environmentDigest: observation?.digest ?? executionIdentity?.digest ?? null
  };
}

function laboratoryPatchCapturePath(commitSha) {
  return '/workspace/self-repair/nyaninja-' + commitSha.slice(0, 12) + '.patch';
}

export function createLaboratoryMissionTools({
  executionAgent,
  projectCoordinator,
  probeCommit,
  evaluateCandidate = null,
  prepareWriteback = null,
  getMissionFence = () => null,
  assertMissionFence = async () => {}
} = {}) {
  if (!executionAgent || !projectCoordinator) return [];
  const tools = [];

  tools.push(Object.freeze({
    name: 'mission_laboratory_checkout',
    description: 'Revision-pin the existing product-source checkout to Neuralwiz/nyaninja at an exact commit. Dirty trees are preserved. Studio workspace limits are unchanged. Ordinary chat must reach this tool through a committed Mission task: call mission_commit_plan first, then this tool or mission_execute_committed. Direct execution without taskId and claimId fails closed with LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED.',
    risk: 'write',
    version: '1.0.0',
    capabilities: Object.freeze(['process.execute', 'workspace.read']),
    effects: Object.freeze(['process', 'network.read']),
    approvalPolicy: 'never',
    timeoutMs: 120_000,
    inputSchema: Object.freeze({
      type: 'object',
      properties: { commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' } },
      required: ['commitSha'],
      additionalProperties: false
    }),
    execute: async ({ commitSha } = {}, context = {}) => {
      if (!SHA1.test(commitSha ?? '')) throw new Error('LABORATORY_COMMIT_REQUIRED');
      await assertMissionFence();
      const committed = requireCommittedLaboratoryIdentity(getMissionFence(), context);
      if (typeof probeCommit === 'function') {
        const probed = await probeCommit({ repository: PRODUCT_REPOSITORY, commitSha });
        if (probed?.commitSha !== commitSha || String(probed?.repository ?? '').toLowerCase() !== PRODUCT_REPOSITORY.toLowerCase()) {
          throw new Error('LABORATORY_COMMIT_UNCONFIRMED');
        }
      }
      const fence = getMissionFence();
      const workspace = await projectCoordinator.getWorkspaceExecutionSnapshot();
      const result = await executionAgent.executeTerminal({
        command: productSourceCheckoutCommand({
          repository: PRODUCT_REPOSITORY, ref: commitSha,
          missionId: fence?.missionId, projectId: fence?.projectId
        }),
        cwd: '/workspace', timeoutSeconds: 120, session: true
      }, workspace, [], fence);
      let parsed;
      try { parsed = parseProductSourceCheckoutOutput(result?.stdout ?? ''); }
      catch (error) {
        if (error?.preflight === 'BLOCKED' || String(error?.message ?? '') === 'PRODUCT_SOURCE_CHECKOUT_DIRTY') throw error;
        throw new Error('PRODUCT_SOURCE_CHECKOUT_FAILED');
      }
      if (parsed.commitSha !== commitSha) throw new Error('PRODUCT_SOURCE_COMMIT_MISMATCH');
      const inspected = await inspectCheckout(executionAgent, fence);
      const bound = await bindLaboratoryExecution(executionAgent, fence, {
        commitSha: parsed.commitSha,
        executionIdentity: result?.executionIdentity ?? null,
        taskId: committed.taskId,
        claimId: committed.claimId
      });
      return {
        status: 'checked_out',
        repository: PRODUCT_REPOSITORY,
        commitSha: parsed.commitSha,
        root: parsed.root,
        reused: parsed.reused === true,
        dirtyFiles: parsed.dirtyFiles,
        preflight: parsed.preflight,
        fileCount: inspected?.fileCount ?? null,
        acceptanceTestDigest: acceptanceDigest(inspected),
        workspaceImported: false,
        studioProjection: true,
        executionIdentity: bound.executionIdentity,
        boundExecutionIdentity: bound.boundExecutionIdentity,
        environmentDigest: bound.environmentDigest
      };
    }
  }));

  tools.push(Object.freeze({
    name: 'mission_laboratory_inspect',
    description: 'Independently read one file from the revision-pinned product-source checkout.',
    risk: 'read',
    version: '1.0.0',
    capabilities: Object.freeze(['process.execute', 'workspace.read']),
    effects: Object.freeze(['process']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 240 },
        commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        offset: { type: 'integer', minimum: 0 },
        maxChars: { type: 'integer', minimum: 1, maximum: 24000 }
      },
      required: ['path', 'commitSha'],
      additionalProperties: false
    }),
    execute: async ({ path, commitSha, offset = 0, maxChars = 12000 } = {}, context = {}) => {
      await assertMissionFence();
      const committed = requireCommittedLaboratoryIdentity(getMissionFence(), context);
      const inspected = await inspectCheckout(executionAgent, getMissionFence());
      if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha) {
        throw new Error('LABORATORY_CHECKOUT_IDENTITY_MISMATCH');
      }
      const file = await executionAgent.readProductSourceFile({ path, offset, maxChars }, getMissionFence());
      if (file?.status !== 'ok') throw new Error(file?.reason ?? 'LABORATORY_INSPECT_FAILED');
      const bound = await bindLaboratoryExecution(executionAgent, getMissionFence(), {
        commitSha, taskId: committed.taskId, claimId: committed.claimId
      });
      return {
        path: file.path,
        sha256: file.sha256,
        content: file.content,
        offset: file.offset,
        commitSha,
        repository: PRODUCT_REPOSITORY,
        executionIdentity: bound.executionIdentity,
        boundExecutionIdentity: bound.boundExecutionIdentity,
        environmentDigest: bound.environmentDigest
      };
    }
  }));

  tools.push(Object.freeze({
    name: 'mission_laboratory_construct',
    description: 'Apply authorized scoped replacements on the Mission-bound product-source checkout. Ordinary source and ordinary product tests required by the task are writable. Deploy config, secrets, CI, policy, schemas and NyaNinja runtime-core files stay denied. This is not an unrestricted terminal.',
    risk: 'write',
    version: '1.0.0',
    capabilities: Object.freeze(['process.execute', 'workspace.read']),
    effects: Object.freeze(['process']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({
      type: 'object',
      properties: {
        commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        allowedWritePaths: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 240 } },
        edits: {
          type: 'array', minItems: 1, maxItems: 8,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', minLength: 1, maxLength: 240 },
              expectedSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
              oldString: { type: 'string', minLength: 1, maxLength: 2000 },
              newString: { type: 'string', maxLength: 2000 }
            },
            required: ['path', 'expectedSha256', 'oldString', 'newString'],
            additionalProperties: false
          }
        }
      },
      required: ['commitSha', 'allowedWritePaths', 'edits'],
      additionalProperties: false
    }),
    execute: async ({ commitSha, allowedWritePaths, edits } = {}, context = {}) => {
      await assertMissionFence();
      const committed = requireCommittedLaboratoryIdentity(getMissionFence(), context);
      if (!SHA1.test(commitSha ?? '') || !Array.isArray(edits) || edits.length < 1) {
        throw new Error('LABORATORY_CONSTRUCT_INPUT_INVALID');
      }
      for (const edit of edits) {
        const decision = scopedWrite(edit.path, allowedWritePaths);
        if (!decision.allowed) {
          const error = new Error(decision.reason ?? 'LABORATORY_WRITE_SCOPE_DENIED');
          error.path = decision.path ?? edit.path;
          error.sideEffect = 'none';
          throw error;
        }
      }
      const applied = await executionAgent.applyProductSourceEdits({
        commitSha,
        edits: edits.map(edit => ({
          path: edit.path,
          expectedSha256: edit.expectedSha256,
          oldString: edit.oldString,
          newString: edit.newString
        }))
      }, getMissionFence());
      if (applied?.status !== 'applied') throw new Error(applied?.reason ?? 'LABORATORY_CONSTRUCT_FAILED');
      const inspected = await inspectCheckout(executionAgent, getMissionFence());
      if (Array.isArray(inspected?.untrackedPaths) && inspected.untrackedPaths.length) {
        throw new Error('PRODUCT_SOURCE_UNTRACKED_FILES');
      }
      const bound = await bindLaboratoryExecution(executionAgent, getMissionFence(), {
        commitSha,
        patchSha256: inspected?.patchSha256 ?? null,
        taskId: committed.taskId,
        claimId: committed.claimId
      });
      return {
        status: 'applied',
        commitSha,
        repository: PRODUCT_REPOSITORY,
        files: applied.files,
        changedPaths: inspected?.changedPaths ?? applied.files.map(file => file.path),
        patchSha256: inspected?.patchSha256 ?? null,
        allowedWritePaths,
        executionIdentity: bound.executionIdentity,
        boundExecutionIdentity: bound.boundExecutionIdentity,
        environmentDigest: bound.environmentDigest
      };
    },
    reconcile: async ({ commitSha, edits } = {}) => {
      const inspected = await inspectCheckout(executionAgent, getMissionFence());
      if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha) {
        return { status: 'unknown', evidence: { state: 'checkout_unreadable', commitSha: inspected?.commitSha ?? null } };
      }
      const files = [];
      for (const edit of Array.isArray(edits) ? edits : []) {
        let file;
        try { file = await executionAgent.readProductSourceFile({ path: edit.path, offset: 0, maxChars: 24000 }, getMissionFence()); }
        catch { return { status: 'unknown', evidence: { state: 'file_unreadable', path: edit.path } }; }
        if (file?.status !== 'ok' || typeof file.content !== 'string') {
          return { status: 'unknown', evidence: { state: 'file_unreadable', path: edit.path } };
        }
        files.push({ path: edit.path, sha256: file.sha256, hasNew: file.content.includes(edit.newString), hasOld: file.content.includes(edit.oldString) });
      }
      if (files.length && files.every(file => file.hasNew && !file.hasOld)) {
        return {
          status: 'completed',
          evidence: { state: 'applied', commitSha, patchSha256: inspected.patchSha256 ?? null, files },
          output: {
            status: 'applied', commitSha, repository: PRODUCT_REPOSITORY,
            files: files.map(file => ({ path: file.path, newSha256: file.sha256 })),
            changedPaths: inspected.changedPaths ?? files.map(file => file.path),
            patchSha256: inspected.patchSha256 ?? null
          }
        };
      }
      if (files.length && files.every(file => file.hasOld && !file.hasNew)) {
        return { status: 'not_applied', evidence: { state: 'not_applied', commitSha, files } };
      }
      return { status: 'unknown', evidence: { state: 'ambiguous', commitSha, patchSha256: inspected.patchSha256 ?? null, files } };
    }
  }));

  tools.push(Object.freeze({
    name: 'mission_laboratory_verify',
    description: 'Collect independent Laboratory identity for Mission acceptance. A successful receipt is not verification; the bound verifier re-inspects checkout, write scope, frozen tests and evaluator capacity.',
    risk: 'write',
    version: '1.0.0',
    capabilities: Object.freeze(['process.execute', 'workspace.read']),
    effects: Object.freeze(['process']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({
      type: 'object',
      properties: {
        commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        allowedWritePaths: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string' } },
        candidateId: { type: 'string', minLength: 1, maxLength: 64 },
        acceptanceTests: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 240 } },
        verificationScope: { type: 'string', enum: ['focused', 'affected', 'integration', 'full'] }
      },
      required: ['commitSha', 'allowedWritePaths', 'candidateId', 'acceptanceTests', 'verificationScope'],
      additionalProperties: false
    }),
    execute: async ({ commitSha, allowedWritePaths, candidateId, acceptanceTests, verificationScope } = {}, context = {}) => {
      await assertMissionFence();
      const committed = requireCommittedLaboratoryIdentity(getMissionFence(), context);
      const inspected = await inspectCheckout(executionAgent, getMissionFence());
      if (inspected?.status !== 'ok') throw new Error('LABORATORY_CHECKOUT_MISSING');
      if (Array.isArray(inspected.untrackedPaths) && inspected.untrackedPaths.length) {
        throw new Error('PRODUCT_SOURCE_UNTRACKED_FILES');
      }
      const tests = normalizeAcceptanceTests(acceptanceTests);
      let evaluation = { status: 'not_run', reason: 'LABORATORY_EVALUATOR_NOT_RUN' };
      if (typeof evaluateCandidate === 'function') {
        evaluation = await evaluateCandidate({
          candidateId, inspected, commitSha, allowedWritePaths,
          acceptanceTests: tests, verificationScope
        });
      } else if (Number.isSafeInteger(inspected.fileCount) && inspected.fileCount > MAX_EVALUATOR_FILES) {
        evaluation = { status: 'not_run', reason: 'LABORATORY_CANDIDATE_EXCEEDS_EVALUATOR_LIMIT' };
      }
      const bound = await bindLaboratoryExecution(executionAgent, getMissionFence(), {
        commitSha: inspected.commitSha,
        candidateId,
        patchSha256: inspected.patchSha256 ?? null,
        environmentGenomeDigest: evaluation?.environmentDigest ?? null,
        taskId: committed.taskId,
        claimId: committed.claimId
      });
      return {
        status: 'inspected',
        candidateId,
        repository: PRODUCT_REPOSITORY,
        commitSha: inspected.commitSha,
        expectedCommitSha: commitSha,
        changedPaths: inspected.changedPaths ?? [],
        untrackedPaths: inspected.untrackedPaths ?? [],
        patchSha256: inspected.patchSha256 ?? null,
        artifactDigest: inspected.patchSha256 ?? null,
        acceptanceTestDigest: acceptanceDigest(inspected),
        fileCount: inspected.fileCount ?? null,
        allowedWritePaths,
        acceptanceTests: tests,
        verificationScope,
        evaluationStatus: evaluation?.status ?? 'not_run',
        evaluationReason: evaluation?.reason ?? null,
        evaluationScope: evaluation?.verificationScope ?? verificationScope,
        claimedFullVerification: evaluation?.claimedFullVerification === true,
        reusedBaseExtract: evaluation?.reusedBaseExtract === true,
        constructorMayVerify: false,
        executionIdentity: evaluation?.executionIdentity ?? bound.executionIdentity,
        boundExecutionIdentity: evaluation?.boundExecutionIdentity ?? bound.boundExecutionIdentity,
        environmentDigest: evaluation?.environmentDigest ?? bound.environmentDigest
      };
    }
  }));

  tools.push(Object.freeze({
    name: 'mission_laboratory_export',
    description: 'Export the independently inspectable product-source patch into the durable Studio workspace. Does not publish to GitHub.',
    risk: 'write',
    version: '1.0.0',
    capabilities: Object.freeze(['process.execute', 'workspace.read']),
    effects: Object.freeze(['process']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({
      type: 'object',
      properties: { commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' } },
      required: ['commitSha'],
      additionalProperties: false
    }),
    execute: async ({ commitSha } = {}, context = {}) => {
      await assertMissionFence();
      const committed = requireCommittedLaboratoryIdentity(getMissionFence(), context);
      const workspace = await projectCoordinator.getWorkspaceExecutionSnapshot();
      const capturePath = laboratoryPatchCapturePath(commitSha);
      const boundRoot = typeof executionAgent.resolveProductSourceRoot === 'function'
        ? await executionAgent.resolveProductSourceRoot(getMissionFence())
        : { root: PRODUCT_SOURCE_ROOT };
      const result = await executionAgent.executeTerminal({
        command: productSourcePatchCommand(boundRoot?.root ?? PRODUCT_SOURCE_ROOT), cwd: '/workspace', timeoutSeconds: 60, session: true,
        capturePaths: [capturePath]
      }, workspace, [], getMissionFence());
      if (result?.exitCode === 2) throw new Error('PRODUCT_SOURCE_PATCH_TOO_LARGE');
      if (result?.exitCode === 4) throw new Error('PRODUCT_SOURCE_UNTRACKED_FILES');
      if (result?.success !== true) throw new Error('PRODUCT_SOURCE_PATCH_FAILED');
      const parsed = parseProductSourcePatchOutput(result.stdout);
      if (parsed.commitSha !== commitSha) throw new Error('PRODUCT_SOURCE_COMMIT_MISMATCH');
      const bound = await bindLaboratoryExecution(executionAgent, getMissionFence(), {
        commitSha,
        executionIdentity: result?.executionIdentity ?? null,
        taskId: committed.taskId,
        claimId: committed.claimId
      });
      if (parsed.status === 'clean') {
        return {
          status: 'clean', commitSha, saved: false, path: null, sha256: null, gitHubWrite: false,
          executionIdentity: bound.executionIdentity,
          boundExecutionIdentity: bound.boundExecutionIdentity,
          environmentDigest: bound.environmentDigest
        };
      }
      await assertMissionFence();
      let content = null;
      let capturedSha256 = null;
      if (result?.captureManifest) {
        const captureCheck = verifyDeclaredOutputCapture(result.captureManifest, { requiredPaths: [capturePath] });
        const captured = Array.isArray(result?.capturedFiles) ? result.capturedFiles.find(file => file?.path === capturePath) : null;
        if (captureCheck.ok !== true || !captured || typeof captured.contentBase64 !== 'string') {
          throw new Error(captureCheck.reason === 'DECLARED_OUTPUT_MISSING' ? 'DECLARED_OUTPUT_MISSING' : 'PRODUCT_SOURCE_PATCH_UNVERIFIED');
        }
        const bytes = Buffer.from(captured.contentBase64, 'base64');
        content = bytes.toString('utf8');
        capturedSha256 = captured.sha256;
        if (createHash('sha256').update(bytes).digest('hex') !== capturedSha256) {
          throw new Error('PRODUCT_SOURCE_PATCH_UNVERIFIED');
        }
      } else {
        const file = Array.isArray(result.workspaceFiles) ? result.workspaceFiles.find(item => item.path === parsed.path) : null;
        if (!file || typeof file.content !== 'string' || !file.content.trim()) throw new Error('PRODUCT_SOURCE_PATCH_UNVERIFIED');
        content = file.content;
        capturedSha256 = sha256(file.content);
      }
      if (!content.trim()) throw new Error('PRODUCT_SOURCE_PATCH_UNVERIFIED');
      const previous = workspace.files.find(item => item.path === parsed.path);
      const saved = await projectCoordinator.writeWorkspaceFile({
        path: parsed.path,
        content,
        mode: previous ? 'replace' : 'create',
        expectedSha256: previous?.sha256 ?? null,
        missionRunFence: getMissionFence()
      });
      if (capturedSha256 && saved.sha256 !== capturedSha256) throw new Error('PRODUCT_SOURCE_PATCH_UNVERIFIED');
      const rebound = await bindLaboratoryExecution(executionAgent, getMissionFence(), {
        commitSha,
        executionIdentity: result?.executionIdentity ?? bound.executionIdentity,
        patchSha256: saved.sha256,
        artifactDigests: [saved.sha256],
        taskId: committed.taskId,
        claimId: committed.claimId
      });
      return {
        status: 'saved',
        commitSha,
        path: parsed.path,
        sha256: saved.sha256,
        artifactDigest: saved.sha256,
        revision: commitSha,
        bytes: parsed.bytes,
        gitHubWrite: false,
        pullRequest: false,
        captureManifest: result?.captureManifest ?? null,
        executionIdentity: rebound.executionIdentity,
        boundExecutionIdentity: rebound.boundExecutionIdentity,
        environmentDigest: rebound.environmentDigest
      };
    }
  }));

  tools.push(Object.freeze({
    name: 'mission_laboratory_writeback_prepare',
    description: 'Prepare GitHub writeback for an independently verified Laboratory patch. Does not publish, merge or deploy.',
    risk: 'read',
    version: '1.0.0',
    capabilities: Object.freeze(['github.repositories.read']),
    effects: Object.freeze(['network.read']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({
      type: 'object',
      properties: {
        accountId: { type: 'string', pattern: '^\\d{1,20}$' },
        commitSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
        patchPath: { type: 'string', maxLength: 120 },
        patchSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
      },
      required: ['accountId', 'commitSha', 'patchPath', 'patchSha256'],
      additionalProperties: false
    }),
    execute: async ({ accountId, commitSha, patchPath, patchSha256 } = {}, context = {}) => {
      await assertMissionFence();
      const committed = requireCommittedLaboratoryIdentity(getMissionFence(), context);
      if (typeof prepareWriteback !== 'function') throw new Error('GITHUB_WRITEBACK_UNAVAILABLE');
      const prepared = await prepareWriteback({
        accountId, repository: PRODUCT_REPOSITORY, ref: commitSha, patchPath, patchSha256
      });
      if (prepared?.baseSha !== commitSha || prepared?.patchSha256 !== patchSha256) {
        throw new Error('GITHUB_WRITEBACK_IDENTITY_MISMATCH');
      }
      const inspected = await inspectCheckout(executionAgent, getMissionFence());
      if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha || inspected.patchSha256 !== patchSha256) {
        throw new Error('GITHUB_WRITEBACK_CANDIDATE_CHANGED');
      }
      const bound = await bindLaboratoryExecution(executionAgent, getMissionFence(), {
        commitSha,
        patchSha256,
        artifactDigests: [patchSha256],
        taskId: committed.taskId,
        claimId: committed.claimId
      });
      return {
        ...prepared,
        published: false,
        merged: false,
        deployed: false,
        executionIdentity: bound.executionIdentity,
        boundExecutionIdentity: bound.boundExecutionIdentity,
        environmentDigest: bound.environmentDigest
      };
    }
  }));

  return tools;
}

export function createLaboratoryMissionVerifierTools({
  executionAgent,
  projectCoordinator,
  evaluateCandidate = null,
  getMissionFence = () => null
} = {}) {
  if (!executionAgent) return [];
  // Verifiers must observe the checkout leased to this Mission. Without the
  // fence the execution computer falls back to the shared canonical checkout.
  const missionFence = () => getMissionFence() ?? null;
  const tools = [
    verifierTool({
      name: 'mission_verify_laboratory_checkout',
      description: 'Independently inspect the product-source checkout and require the committed repository and commit.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input, context);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_laboratory_checkout@1.0.0');
        const commitSha = requestedCommit(input.task);
        if (!commitSha) return verdict('failed', input.resultDigest, 'mission_verify_laboratory_checkout@1.0.0');
        const inspected = await inspectCheckout(executionAgent, missionFence());
        if (!inspected || inspected.status === 'missing') {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_checkout@1.0.0');
        }
        if (inspected.status !== 'ok' || inspected.commitSha !== commitSha || !remoteMatches(inspected.remote) ||
            input.result?.commitSha !== commitSha || input.result?.repository !== PRODUCT_REPOSITORY) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_checkout@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_laboratory_checkout@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_laboratory_inspect',
      description: 'Independently re-read the committed product-source path and compare digest and content.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input, context);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_laboratory_inspect@1.0.0');
        const path = requestedPath(input.task);
        const commitSha = requestedCommit(input.task);
        if (!path || !commitSha) return verdict('failed', input.resultDigest, 'mission_verify_laboratory_inspect@1.0.0');
        const inspected = await inspectCheckout(executionAgent, missionFence());
        if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha) {
          return verdict(inspected ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_laboratory_inspect@1.0.0');
        }
        let file;
        try {
          file = await executionAgent.readProductSourceFile({
            path,
            offset: Number.isSafeInteger(input.task?.context?.toolArguments?.offset) ? input.task.context.toolArguments.offset : 0,
            maxChars: Number.isSafeInteger(input.task?.context?.toolArguments?.maxChars) ? input.task.context.toolArguments.maxChars : 12000
          }, missionFence());
        } catch {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_inspect@1.0.0');
        }
        if (file?.status !== 'ok' || file.sha256 !== input.result?.sha256 || file.content !== input.result?.content ||
            input.result?.path !== path || input.result?.commitSha !== commitSha) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_inspect@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_laboratory_inspect@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_laboratory_construct',
      description: 'Independently inspect changed files and require committed edits, hashes and write scope.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input, context);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_laboratory_construct@1.0.0');
        const edits = requestedEdits(input.task);
        const commitSha = requestedCommit(input.task);
        const allowedWritePaths = requestedWritePaths(input.task);
        if (!edits || !commitSha || allowedWritePaths.length < 1) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0');
        }
        const inspected = await inspectCheckout(executionAgent, missionFence());
        if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha) {
          return verdict(inspected ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0');
        }
        const changed = Array.isArray(inspected.changedPaths) ? inspected.changedPaths : [];
        const untracked = Array.isArray(inspected.untrackedPaths) ? inspected.untrackedPaths : [];
        if (untracked.length || changed.some(path => !scopedWrite(path, allowedWritePaths).allowed)) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0');
        }
        for (const edit of edits) {
          if (!scopedWrite(edit.path, allowedWritePaths).allowed) {
            return verdict('failed', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0');
          }
          let file;
          try { file = await executionAgent.readProductSourceFile({ path: edit.path, offset: 0, maxChars: 24000 }, missionFence()); }
          catch { return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0'); }
          const reported = Array.isArray(input.result?.files) ? input.result.files.find(item => item.path === edit.path) : null;
          if (file?.status !== 'ok' || !reported || reported.newSha256 !== file.sha256 ||
              reported.oldSha256 !== edit.expectedSha256) {
            return verdict('failed', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0');
          }
        }
        return verdict('passed', input.resultDigest, 'mission_verify_laboratory_construct@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_laboratory_verify',
      description: 'Independently re-inspect candidate identity, write scope and frozen tests. Constructor receipts cannot unlock dependents.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input, context);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_laboratory_verify@1.0.0');
        const commitSha = requestedCommit(input.task);
        const allowedWritePaths = requestedWritePaths(input.task);
        const candidateId = input.task?.context?.toolArguments?.candidateId;
        const verificationScope = input.task?.context?.toolArguments?.verificationScope;
        let acceptanceTests;
        try { acceptanceTests = normalizeAcceptanceTests(input.task?.context?.toolArguments?.acceptanceTests); }
        catch { return verdict('failed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0'); }
        if (!commitSha || allowedWritePaths.length < 1 || typeof candidateId !== 'string' ||
            !['focused', 'affected', 'integration', 'full'].includes(verificationScope)) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        const inspected = await inspectCheckout(executionAgent, missionFence());
        if (!inspected || inspected.status === 'missing') {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        if (inspected.status !== 'ok' || inspected.commitSha !== commitSha ||
            input.result?.commitSha !== inspected.commitSha ||
            input.result?.patchSha256 !== inspected.patchSha256 ||
            input.result?.candidateId !== candidateId) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        const changed = Array.isArray(inspected.changedPaths) ? inspected.changedPaths : [];
        const untracked = Array.isArray(inspected.untrackedPaths) ? inspected.untrackedPaths : [];
        if (untracked.length || changed.length < 1 || changed.some(path => !scopedWrite(path, allowedWritePaths).allowed)) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        const currentTests = acceptanceDigest(inspected);
        if (!currentTests || input.result?.acceptanceTestDigest !== currentTests) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        if (input.result?.verificationScope !== verificationScope ||
            (verificationScope !== 'full' && input.result?.claimedFullVerification === true)) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        if (typeof evaluateCandidate !== 'function') {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        let evaluation;
        try {
          evaluation = await evaluateCandidate({
            candidateId, inspected, commitSha, allowedWritePaths, acceptanceTests, verificationScope
          });
        } catch {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        if (evaluation?.status !== 'passed' || evaluation?.independent !== true ||
            evaluation?.evaluatorId !== 'NyaNinjaRepairSandbox' ||
            evaluation?.verificationScope !== verificationScope ||
            (verificationScope !== 'full' && evaluation?.claimedFullVerification === true)) {
          return verdict(evaluation?.status === 'failed' ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_laboratory_verify@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_laboratory_export',
      description: 'Independently re-read the exported patch and require the committed base commit and digest.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input, context);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_laboratory_export@1.0.0');
        const commitSha = requestedCommit(input.task);
        if (!commitSha || input.result?.commitSha !== commitSha) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
        }
        if (input.result?.status === 'clean') {
          const inspected = await inspectCheckout(executionAgent, missionFence());
          if (inspected?.status !== 'ok' || inspected.dirtyFiles !== 0) {
            return verdict('failed', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
          }
          return verdict('passed', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
        }
        if (typeof input.result?.path !== 'string' || !SHA256.test(input.result?.sha256 ?? '') ||
            typeof projectCoordinator?.readWorkspaceFile !== 'function') {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
        }
        let file;
        try { file = await projectCoordinator.readWorkspaceFile({ path: input.result.path, offset: 0, maxChars: 24000 }); }
        catch { return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_export@1.0.0'); }
        if (!file || file.sha256 !== input.result.sha256) {
          return verdict(file ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
        }
        const inspected = await inspectCheckout(executionAgent, missionFence());
        if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha ||
            inspected.patchSha256 !== input.result.sha256 || file.sha256 !== inspected.patchSha256) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_laboratory_export@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_laboratory_writeback_prepare',
      description: 'Independently re-read the prepared writeback record and require base commit, patch digest and unpublished status.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input, context);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_laboratory_writeback_prepare@1.0.0');
        const commitSha = requestedCommit(input.task);
        const patchSha256 = input.task?.context?.toolArguments?.patchSha256;
        if (!commitSha || !SHA256.test(patchSha256 ?? '') ||
            input.result?.baseSha !== commitSha || input.result?.patchSha256 !== patchSha256 ||
            input.result?.published === true || input.result?.merged === true || input.result?.deployed === true) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_writeback_prepare@1.0.0');
        }
        if (typeof projectCoordinator?.getGitHubWriteback !== 'function' || typeof input.result?.writebackId !== 'string') {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_writeback_prepare@1.0.0');
        }
        let record;
        try {
          record = await projectCoordinator.getGitHubWriteback({
            projectId: input.projectId, writebackId: input.result.writebackId
          });
        } catch {
          return verdict('not_run', input.resultDigest, 'mission_verify_laboratory_writeback_prepare@1.0.0');
        }
        // Revalidation runs after the owner may have published this same writeback.
        const publishedLater = record?.status === 'published' && SHA1.test(record.commitSha ?? '') &&
          record.headBranch === input.result.headBranch;
        if (!record || record.baseSha !== commitSha || record.patchSha256 !== patchSha256 ||
            record.missionId !== input.missionId || (record.status === 'published' && !publishedLater)) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_writeback_prepare@1.0.0');
        }
        const inspected = await inspectCheckout(executionAgent, missionFence());
        if (inspected?.status !== 'ok' || inspected.commitSha !== commitSha || inspected.patchSha256 !== patchSha256) {
          return verdict('failed', input.resultDigest, 'mission_verify_laboratory_writeback_prepare@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_laboratory_writeback_prepare@1.0.0');
      }
    })
  ];
  return tools.map(tool => Object.freeze({
    ...tool,
    execute: async (input, context = {}) => {
      const fence = getMissionFence();
      if (fence?.missionId && fence.missionId !== input?.missionId) {
        return verdict('failed', input?.resultDigest ?? '0'.repeat(64), tool.name + '@1.0.0');
      }
      return tool.execute(input, context);
    }
  }));
}

/** True only for a passed, independent Repair Sandbox evaluation of this exact patch. */
export function revisionEvaluationPassed(evaluation, { commitSha, patchSha256 } = {}) {
  if (evaluation?.status !== 'passed' || evaluation.testPassed !== true || evaluation.independent !== true ||
      evaluation.evaluatorId !== 'NyaNinjaRepairSandbox' || !SHA256.test(evaluation.contractDigest ?? '')) return false;
  if (evaluation.patchSha256 != null && evaluation.patchSha256 !== patchSha256) return false;
  if (evaluation.commitSha != null && evaluation.commitSha !== commitSha) return false;
  return evaluation.verification == null || evaluation.verification.status === 'accepted';
}

/**
 * Find independent Laboratory evidence that this Mission verified the exact
 * patch on the exact base commit. The newest matching verdict decides.
 */
export async function findVerifiedLaboratoryPatch({
  coordinator, projectId, missionId, repository, commitSha, patchSha256, journal = null
} = {}) {
  const missing = reason => Object.freeze({ status: 'not_run', reason });
  if (String(repository ?? '').toLowerCase() !== PRODUCT_REPOSITORY.toLowerCase() ||
      !SHA1.test(commitSha ?? '') || !SHA256.test(patchSha256 ?? '')) {
    return missing('LABORATORY_EVIDENCE_IDENTITY_INVALID');
  }
  const verdicts = [];
  try {
    const mission = await coordinator.getMission({ projectId, missionId });
    const plan = mission?.compiledPlan;
    if (plan) {
      if (mission.planDigest !== plan.planDigest || !verifyCompiledMissionPlan(plan, { projectId, missionId })) {
        return missing('LABORATORY_EVIDENCE_UNAVAILABLE');
      }
      const states = await coordinator.getMissionTaskStates({ projectId, missionId, planDigest: plan.planDigest });
      for (const task of plan.tasks) {
        if (task.capability?.id !== 'laboratory.verify') continue;
        const state = states?.[task.id];
        const result = state?.result;
        if (!isRecord(result) || result.commitSha !== commitSha || result.patchSha256 !== patchSha256) continue;
        const verification = state.verification;
        if (task.context?.toolArguments?.commitSha !== commitSha ||
            String(result.repository ?? '').toLowerCase() !== PRODUCT_REPOSITORY.toLowerCase() ||
            sha256(canonicalJson(result)) !== state.resultDigest ||
            verification?.resultDigest !== state.resultDigest ||
            verification?.verifier !== 'mission_verify_laboratory_verify@1.0.0') continue;
        if (verification.status === 'failed') {
          verdicts.push({ status: 'failed', at: Date.parse(state.completedAt ?? '') || 0 });
        } else if (state.status === 'completed' && verification.status === 'passed' && result.evaluationStatus === 'passed') {
          verdicts.push({
            status: 'passed', at: Date.parse(state.completedAt ?? '') || 0,
            evidence: { source: 'mission.task', taskId: task.id, planDigest: plan.planDigest, resultDigest: state.resultDigest, verifier: verification.verifier }
          });
        }
      }
    }
    const history = await loadMissionToolReceipts({
      coordinator, projectId, missionId, toolName: 'laboratory_verify', currentJournal: journal
    });
    if (history.status !== 'loaded') return missing('LABORATORY_EVIDENCE_UNAVAILABLE');
    for (const row of history.receipts) {
      const verification = row.output?.verification;
      if (verification?.commitSha !== commitSha || verification?.patchSha256 !== patchSha256) continue;
      const at = Date.parse(row.finishedAt ?? '') || 0;
      if (row.status === 'ok' && row.output.status === 'ok' && verification.status === 'accepted' &&
          verification.independent === true && row.input?.artifactDigest === patchSha256 &&
          verification.revisionBound === true && SHA256.test(verification.contractDigest ?? '') &&
          verification.contractDigest === row.output.contractDigest) {
        verdicts.push({
          status: 'passed', at,
          evidence: { source: 'journal', runId: row.runId, receiptId: row.id, receiptHash: row.hash, resultDigest: row.output.contractDigest }
        });
      } else if (verification.status === 'failed') {
        verdicts.push({ status: 'failed', at });
      }
    }
  } catch {
    return missing('LABORATORY_EVIDENCE_UNAVAILABLE');
  }
  verdicts.sort((a, b) => a.at - b.at || (a.status === 'failed') - (b.status === 'failed'));
  const latest = verdicts.at(-1);
  if (!latest) return missing('LABORATORY_EVIDENCE_MISSING');
  if (latest.status !== 'passed') return Object.freeze({ status: 'failed', reason: 'LABORATORY_EVIDENCE_FAILED' });
  return Object.freeze({ status: 'passed', commitSha, patchSha256, ...latest.evidence });
}
