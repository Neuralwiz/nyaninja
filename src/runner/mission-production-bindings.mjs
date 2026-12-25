/**
 * Reviewed production Mission capability profiles, executor bindings and
 * independent workspace and repository verifiers. These reuse the existing
 * Operator registry, Mission store and verifier contract. They are not a
 * second planner, runner or journal. Environment JSON may override the
 * reviewed defaults; missing tools keep the corresponding capability unavailable.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';
import { parseMissionRunnerCapabilityBindings } from './mission-runner-runtime-binding.mjs';
import {
  LABORATORY_MISSION_CAPABILITY_PROFILES,
  LABORATORY_MISSION_TOOL_BINDINGS,
  LABORATORY_MISSION_VERIFIER_BINDINGS
} from './mission-laboratory-bindings.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const PRODUCTION_MISSION_CAPABILITY_PROFILES = Object.freeze([
  Object.freeze({
    id: 'workspace.read', version: '1.0.0', permissions: Object.freeze(['workspace.read']), maxRisk: 'read'
  }),
  Object.freeze({
    id: 'workspace.list', version: '1.0.0', permissions: Object.freeze(['workspace.read']), maxRisk: 'read'
  }),
  Object.freeze({
    id: 'workspace.write', version: '1.0.0', permissions: Object.freeze(['workspace.write']), maxRisk: 'write'
  }),
  Object.freeze({
    id: 'workspace.edit', version: '1.0.0',
    permissions: Object.freeze(['workspace.read', 'workspace.write', 'workspace.delete']),
    maxRisk: 'write'
  }),
  Object.freeze({
    id: 'repository.observe', version: '1.0.0',
    permissions: Object.freeze(['github.repositories.read']),
    maxRisk: 'read'
  })
]);

export const PRODUCTION_MISSION_TOOL_BINDINGS = Object.freeze([
  Object.freeze({
    capabilityId: 'workspace.read', capabilityVersion: '1.0.0',
    toolName: 'workspace_read_file', toolVersion: '1.0.0',
    permissions: Object.freeze(['workspace.read']), toolCapabilities: Object.freeze(['workspace.read'])
  }),
  Object.freeze({
    capabilityId: 'workspace.list', capabilityVersion: '1.0.0',
    toolName: 'mission_workspace_list', toolVersion: '1.0.0',
    permissions: Object.freeze(['workspace.read']), toolCapabilities: Object.freeze(['mission.workspace.list'])
  }),
  Object.freeze({
    capabilityId: 'workspace.write', capabilityVersion: '1.0.0',
    toolName: 'workspace_write_file', toolVersion: '1.0.0',
    permissions: Object.freeze(['workspace.write']), toolCapabilities: Object.freeze(['workspace.write'])
  }),
  Object.freeze({
    capabilityId: 'workspace.edit', capabilityVersion: '1.0.0',
    toolName: 'workspace_apply_edits', toolVersion: '1.0.0',
    permissions: Object.freeze(['workspace.read', 'workspace.write', 'workspace.delete']),
    toolCapabilities: Object.freeze(['workspace.read', 'workspace.write', 'workspace.delete'])
  }),
  Object.freeze({
    capabilityId: 'repository.observe', capabilityVersion: '1.0.0',
    toolName: 'mission_repository_observe', toolVersion: '1.0.0',
    permissions: Object.freeze(['github.repositories.read']),
    toolCapabilities: Object.freeze(['mission.repository.observe'])
  })
]);

export const PRODUCTION_MISSION_VERIFIER_BINDINGS = Object.freeze([
  Object.freeze({
    capabilityId: 'workspace.read', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_workspace_read', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'workspace.list', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_workspace_list', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'workspace.write', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_workspace_write', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'workspace.edit', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_workspace_edit', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  }),
  Object.freeze({
    capabilityId: 'repository.observe', capabilityVersion: '1.0.0',
    toolName: 'mission_verify_repository_observe', toolVersion: '1.0.0',
    toolCapabilities: Object.freeze(['mission.verify'])
  })
]);

function parseJsonArray(encoded, key) {
  if (encoded == null || encoded === '') return null;
  if (typeof encoded !== 'string' || encoded.length > 64 * 1024) throw new Error(key + '_INVALID');
  let value;
  try { value = JSON.parse(encoded); } catch { throw new Error(key + '_INVALID'); }
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) throw new Error(key + '_INVALID');
  return value;
}

function runnerMissionBindings(capabilityBindings) {
  const profiles = [];
  const executionBindings = [];
  const verifierBindings = [];
  for (const binding of capabilityBindings) {
    profiles.push(Object.freeze({
      id: binding.capabilityId,
      version: binding.capabilityVersion,
      permissions: Object.freeze(['workspace.write']),
      maxRisk: 'write'
    }));
    executionBindings.push(Object.freeze({
      capabilityId: binding.capabilityId,
      capabilityVersion: binding.capabilityVersion,
      toolName: 'mission_runner_dispatch',
      toolVersion: '1.0.0',
      permissions: Object.freeze(['workspace.write']),
      toolCapabilities: Object.freeze(['workspace.write'])
    }));
    verifierBindings.push(Object.freeze({
      capabilityId: binding.capabilityId,
      capabilityVersion: binding.capabilityVersion,
      toolName: 'mission_verify_runner_settlement',
      toolVersion: '1.0.0',
      toolCapabilities: Object.freeze(['mission.verify'])
    }));
  }
  return { profiles, executionBindings, verifierBindings };
}

export function resolveProductionMissionBindings(env = {}) {
  const capabilityProfiles = parseJsonArray(env.MISSION_CAPABILITY_PROFILES_JSON, 'MISSION_CAPABILITY_PROFILES_JSON');
  const executionBindings = parseJsonArray(env.MISSION_TOOL_BINDINGS_JSON, 'MISSION_TOOL_BINDINGS_JSON');
  const verifierBindings = parseJsonArray(env.MISSION_TASK_VERIFIER_BINDINGS_JSON, 'MISSION_TASK_VERIFIER_BINDINGS_JSON');
  const configured = [capabilityProfiles, executionBindings, verifierBindings].filter(Boolean).length;
  const runnerBindings = parseMissionRunnerCapabilityBindings(env.MISSION_RUNNER_CAPABILITY_BINDINGS_JSON);
  if (configured === 0) {
    const merged = runnerMissionBindings(runnerBindings);
    return Object.freeze({
      capabilityProfiles: Object.freeze([
        ...PRODUCTION_MISSION_CAPABILITY_PROFILES, ...LABORATORY_MISSION_CAPABILITY_PROFILES, ...merged.profiles
      ]),
      executionBindings: Object.freeze([
        ...PRODUCTION_MISSION_TOOL_BINDINGS, ...LABORATORY_MISSION_TOOL_BINDINGS, ...merged.executionBindings
      ]),
      verifierBindings: Object.freeze([
        ...PRODUCTION_MISSION_VERIFIER_BINDINGS, ...LABORATORY_MISSION_VERIFIER_BINDINGS, ...merged.verifierBindings
      ]),
      runnerCapabilityBindings: runnerBindings,
      source: runnerBindings.length ? 'reviewed_defaults_with_runner' : 'reviewed_defaults'
    });
  }
  return Object.freeze({
    capabilityProfiles,
    executionBindings,
    verifierBindings,
    runnerCapabilityBindings: runnerBindings,
    source: 'environment'
  });
}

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
    verifier: { type: 'string' }
  },
  required: ['status', 'resultDigest', 'verifier'],
  additionalProperties: false
});

function verdict(status, resultDigest, verifier) {
  return { status, resultDigest, verifier };
}

function boundResult(input) {
  if (!isRecord(input) || !DIGEST.test(input.resultDigest ?? '') ||
      !(isRecord(input.result) || Array.isArray(input.result))) {
    return { ok: false, reason: 'MISSION_VERIFIER_INPUT_INVALID' };
  }
  const digest = sha256(canonicalJson(input.result));
  if (digest !== input.resultDigest) return { ok: false, reason: 'MISSION_VERIFIER_RESULT_DIGEST_MISMATCH' };
  return { ok: true };
}

async function readCurrentFile(coordinator, path, { offset = 0, maxChars = 24000 } = {}) {
  if (typeof coordinator?.readWorkspaceFile !== 'function' || typeof path !== 'string' || !path.trim()) return null;
  try {
    return await coordinator.readWorkspaceFile({ path, offset, maxChars });
  } catch {
    return null;
  }
}

function requestedPath(task) {
  const path = task?.context?.toolArguments?.path;
  return typeof path === 'string' && path.trim() ? path : null;
}

function requestedEdits(task) {
  const edits = task?.context?.toolArguments?.edits;
  return Array.isArray(edits) ? edits : null;
}

function requestedReadRange(task) {
  const args = task?.context?.toolArguments ?? {};
  return {
    offset: Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0,
    maxChars: Number.isSafeInteger(args.maxChars) && args.maxChars >= 1 ? args.maxChars : 12000
  };
}

function inventoryDigest(files) {
  if (!Array.isArray(files) || files.some(file => typeof file?.path !== 'string' || typeof file?.sha256 !== 'string')) {
    return null;
  }
  return files.map(file => file.path + ':' + file.sha256).sort().join('|');
}

const REPOSITORY_OBSERVE_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    repository: { type: 'string', maxLength: 201 },
    ref: { type: 'string', pattern: '^[a-fA-F0-9]{40}$' },
    path: { type: 'string', maxLength: 512 },
    prefix: { type: 'string', maxLength: 512 },
    query: { type: 'string', minLength: 3, maxLength: 80 },
    startLine: { type: 'integer', minimum: 1 },
    lineCount: { type: 'integer', minimum: 1, maximum: 400 }
  },
  required: ['repository', 'ref'],
  additionalProperties: false
});

const REPOSITORY_OBSERVE_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    status: { type: 'string' },
    repository: { type: ['string', 'null'] },
    commitSha: { type: ['string', 'null'] },
    path: { type: ['string', 'null'] },
    query: { type: ['string', 'null'] },
    startLine: { type: ['integer', 'null'] },
    endLine: { type: ['integer', 'null'] },
    contentSha256: { type: ['string', 'null'] },
    sourceRead: { type: 'boolean' },
    knowledgeState: { type: ['string', 'null'] },
    cacheHit: { type: 'boolean' },
    coalesced: { type: 'boolean' }
  },
  required: ['status', 'repository', 'commitSha', 'sourceRead'],
  additionalProperties: true
});

function boundRepositoryObservation(output) {
  if (!isRecord(output)) throw new Error('MISSION_REPOSITORY_OBSERVE_INVALID');
  const matches = Array.isArray(output.matches)
    ? output.matches.slice(0, 24).map(item => ({
      path: item?.path ?? null, line: item?.line ?? null, text: typeof item?.text === 'string' ? item.text.slice(0, 240) : null
    }))
    : null;
  const files = Array.isArray(output.files)
    ? output.files.slice(0, 100).map(item => ({ path: item?.path ?? null, size: item?.size ?? null, sha: item?.sha ?? null }))
    : null;
  return {
    status: typeof output.status === 'string' ? output.status : (output.sourceRead === true ? 'ok' : 'incomplete'),
    repository: output.repository ?? null,
    commitSha: output.commitSha ?? null,
    path: output.path ?? output.requestedPath ?? null,
    query: output.query ?? null,
    prefix: output.prefix ?? null,
    startLine: Number.isSafeInteger(output.startLine) ? output.startLine : null,
    endLine: Number.isSafeInteger(output.endLine) ? output.endLine : null,
    contentSha256: DIGEST.test(output.contentSha256 ?? '') ? output.contentSha256 : null,
    sourceRead: output.sourceRead === true,
    knowledgeState: output.knowledgeState ?? null,
    cacheHit: output.cacheHit === true,
    coalesced: output.coalesced === true,
    matches,
    files,
    matchDigest: matches ? sha256(canonicalJson(matches)) : null,
    fileDigest: files ? sha256(canonicalJson(files)) : null,
    reason: typeof output.reason === 'string' ? output.reason.slice(0, 120) : null
  };
}

/**
 * Mission-facing repository observation. Chat keeps the full GitHub inspect
 * payload; the DAG stores a revision-pinned digest record that fits the task
 * result bound and can be independently re-read.
 */
export function createMissionRepositoryObserveTool({ inspect } = {}) {
  if (!inspect || typeof inspect.execute !== 'function') return null;
  return Object.freeze({
    name: 'mission_repository_observe',
    description: 'Read confirmed GitHub source at an exact commit and return a digest-bound observation record. The commit ref must be a 40-character SHA. This does not modify GitHub or the workspace.',
    risk: 'read',
    version: '1.0.0',
    capabilities: Object.freeze(['mission.repository.observe']),
    effects: Object.freeze(['network.read']),
    approvalPolicy: 'never',
    concurrency: 'parallel',
    inputSchema: REPOSITORY_OBSERVE_INPUT_SCHEMA,
    outputSchema: REPOSITORY_OBSERVE_OUTPUT_SCHEMA,
    execute: async (args, context = {}) => boundRepositoryObservation(await inspect.execute(args, context))
  });
}

function observationIdentity(value) {
  if (!isRecord(value)) return null;
  return {
    repository: typeof value.repository === 'string' ? value.repository.toLowerCase() : null,
    commitSha: COMMIT.test(value.commitSha ?? '') ? value.commitSha.toLowerCase() : null,
    path: typeof value.path === 'string' ? value.path : null,
    query: typeof value.query === 'string' ? value.query : null,
    startLine: Number.isSafeInteger(value.startLine) ? value.startLine : null,
    endLine: Number.isSafeInteger(value.endLine) ? value.endLine : null,
    contentSha256: DIGEST.test(value.contentSha256 ?? '') ? value.contentSha256 : null,
    matchDigest: DIGEST.test(value.matchDigest ?? '') ? value.matchDigest : null,
    fileDigest: DIGEST.test(value.fileDigest ?? '') ? value.fileDigest : null,
    knowledgeState: typeof value.knowledgeState === 'string' ? value.knowledgeState : null,
    sourceRead: value.sourceRead === true
  };
}

const LIST_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    files: { type: 'array' },
    count: { type: 'integer', minimum: 0 },
    revision: { type: ['integer', 'null'] }
  },
  required: ['files', 'count'],
  additionalProperties: false
});

/**
 * Mission dispatcher requires a record result. Chat keeps the historical
 * workspace_list_files array contract; this adapter is the Mission-facing list.
 */
export function createMissionWorkspaceListTool({ coordinator } = {}) {
  if (!coordinator || typeof coordinator.listWorkspaceFiles !== 'function') return null;
  return Object.freeze({
    name: 'mission_workspace_list',
    description: 'List the current project workspace as a revision-bound inventory record.',
    risk: 'read',
    version: '1.0.0',
    capabilities: Object.freeze(['mission.workspace.list']),
    effects: Object.freeze(['workspace.read']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({ type: 'object', properties: {}, additionalProperties: false }),
    outputSchema: LIST_OUTPUT_SCHEMA,
    execute: async () => {
      const files = await coordinator.listWorkspaceFiles();
      if (!Array.isArray(files)) throw new Error('MISSION_WORKSPACE_LIST_INVALID');
      const inventory = files.map(file => ({
        path: file.path, sha256: file.sha256, size: file.size, version: file.version
      }));
      let revision = null;
      if (typeof coordinator.getWorkspaceRevision === 'function') {
        const current = await coordinator.getWorkspaceRevision();
        revision = Number.isSafeInteger(current) ? current : null;
      }
      return { files: inventory, count: inventory.length, revision };
    }
  });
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

export function createMissionRunnerDispatchTool() {
  return Object.freeze({
    name: 'mission_runner_dispatch',
    description: 'Dispatcher identity for an operator-configured Runner capability. Local execution is forbidden; the Mission dispatcher hands the claimed task to the existing Runner executor.',
    risk: 'write',
    version: '1.0.0',
    capabilities: Object.freeze(['workspace.write']),
    effects: Object.freeze(['workspace.write']),
    approvalPolicy: 'never',
    inputSchema: Object.freeze({ type: 'object', additionalProperties: true }),
    execute: async () => {
      throw new Error('MISSION_RUNNER_LOCAL_EXECUTION_FORBIDDEN');
    }
  });
}

export function createProductionMissionVerifierTools({ coordinator, registry = null, runnerCapabilityBindings = [] } = {}) {
  if (!coordinator) return [];
  const runnerBindings = Array.isArray(runnerCapabilityBindings) ? runnerCapabilityBindings : [];
  return [
    verifierTool({
      name: 'mission_verify_workspace_read',
      description: 'Independently re-read the committed workspace path and range, then compare digest and content with the task result.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_read@1.0.0');
        const path = requestedPath(input.task);
        if (!path) return verdict('failed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        if (typeof input.result?.path === 'string' && input.result.path !== path) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        }
        const range = requestedReadRange(input.task);
        const file = await readCurrentFile(coordinator, path, range);
        if (!file || typeof file.sha256 !== 'string') {
          return verdict('not_run', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        }
        const claimed = typeof input.result.sha256 === 'string' ? input.result.sha256 : null;
        if (claimed !== file.sha256) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        }
        if (typeof input.result.content !== 'string' || input.result.content !== file.content) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        }
        if (!Number.isSafeInteger(input.result.offset) || input.result.offset !== range.offset ||
            (Number.isSafeInteger(file.offset) && file.offset !== range.offset)) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_workspace_list',
      description: 'Independently list the current workspace and compare path/digest inventory and revision with the task result.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_list@1.0.0');
        if (typeof coordinator.listWorkspaceFiles !== 'function') {
          return verdict('not_run', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
        }
        let files;
        try { files = await coordinator.listWorkspaceFiles(); } catch {
          return verdict('not_run', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
        }
        const listed = Array.isArray(input.result) ? input.result
          : Array.isArray(input.result?.files) ? input.result.files : null;
        const current = inventoryDigest(files);
        const claimed = inventoryDigest(listed);
        if (current == null || claimed == null) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
        }
        if (current !== claimed) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
        }
        if (typeof coordinator.getWorkspaceRevision === 'function') {
          let revision;
          try { revision = await coordinator.getWorkspaceRevision(); } catch {
            return verdict('not_run', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
          }
          if (!Number.isSafeInteger(revision)) {
            return verdict('not_run', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
          }
          if (!Number.isSafeInteger(input.result?.revision) || revision !== input.result.revision) {
            return verdict('failed', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
          }
        }
        return verdict('passed', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_workspace_write',
      description: 'Independently re-read the committed write path and require the stored digest and content to match the original task.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_write@1.0.0');
        const path = requestedPath(input.task);
        if (!path) return verdict('failed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        if (typeof input.result?.path === 'string' && input.result.path !== path) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        }
        const file = await readCurrentFile(coordinator, path);
        if (!file || typeof file.sha256 !== 'string') {
          return verdict('not_run', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        }
        const claimed = typeof input.result.sha256 === 'string' ? input.result.sha256 : null;
        if (claimed !== file.sha256) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        }
        const expectedContent = input.task?.context?.toolArguments?.content;
        if (typeof expectedContent !== 'string' || sha256(expectedContent) !== file.sha256) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        }
        if (typeof input.result.content === 'string' && input.result.content !== expectedContent) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_workspace_edit',
      description: 'Independently re-read every committed edit path and require complete coverage of the original requested edits.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_edit@1.0.0');
        const requested = requestedEdits(input.task);
        if (!requested || requested.length < 1) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
        }
        if (input.result?.applied !== true || input.result?.status !== 'applied' || !Array.isArray(input.result.files) ||
            input.result.files.length < 1) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
        }
        const requestedPaths = requested.map(edit => edit?.path).filter(path => typeof path === 'string' && path.trim());
        const reportedPaths = input.result.files.map(file => file?.path).filter(path => typeof path === 'string' && path.trim());
        if (requestedPaths.length !== requested.length ||
            new Set(requestedPaths).size !== requestedPaths.length ||
            requestedPaths.length !== reportedPaths.length ||
            requestedPaths.some(path => !reportedPaths.includes(path))) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
        }
        for (const request of requested) {
          const file = input.result.files.find(item => item?.path === request.path);
          if (!file) return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
          if (request.delete === true || file?.op === 'delete') {
            if (request.delete !== true || file?.op !== 'delete') {
              return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
            }
            if (typeof file.path !== 'string' || !file.path.trim() || typeof coordinator.listWorkspaceFiles !== 'function') {
              return verdict('not_run', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
            }
            let inventory;
            try { inventory = await coordinator.listWorkspaceFiles(); } catch {
              return verdict('not_run', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
            }
            if (!Array.isArray(inventory) || inventory.some(row => typeof row?.path !== 'string')) {
              return verdict('not_run', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
            }
            if (inventory.some(row => row.path === file.path)) return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
            continue;
          }
          if (typeof request.expected_sha256 === 'string' && typeof file.old_sha256 === 'string' &&
              request.expected_sha256 !== file.old_sha256) {
            return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
          }
          const current = await readCurrentFile(coordinator, request.path);
          if (!current || current.sha256 !== file?.new_sha256) {
            return verdict(current ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
          }
          if (typeof request.new_content === 'string' && sha256(request.new_content) !== current.sha256) {
            return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
          }
        }
        return verdict('passed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_repository_observe',
      description: 'Independently re-read the exact pinned GitHub source and compare repository, commit, path and digest with the task result.',
      execute: async (input, context = {}) => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_repository_observe@1.0.0');
        const claimed = observationIdentity(input.result);
        const args = isRecord(input.task?.context?.toolArguments) ? input.task.context.toolArguments : {};
        if (!claimed?.repository || !claimed.commitSha) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (typeof args.repository === 'string' && args.repository.toLowerCase() !== claimed.repository) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (typeof args.ref === 'string' && COMMIT.test(args.ref) && args.ref.toLowerCase() !== claimed.commitSha) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.knowledgeState !== 'manifest_listed' && claimed.sourceRead !== true) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.path && claimed.knowledgeState !== 'manifest_listed' && !claimed.contentSha256 && !claimed.matchDigest) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        const inspect = registry?.get?.('github_inspect_public_source') ?? registry?.get?.('github_inspect_source') ?? null;
        if (!inspect || typeof inspect.execute !== 'function' || inspect.availability === false) {
          return verdict('not_run', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        let observed;
        try {
          observed = boundRepositoryObservation(await inspect.execute({
            repository: args.repository ?? input.result.repository,
            ref: claimed.commitSha,
            ...(typeof args.path === 'string' ? { path: args.path } : {}),
            ...(typeof args.prefix === 'string' ? { prefix: args.prefix } : {}),
            ...(typeof args.query === 'string' ? { query: args.query } : {}),
            ...(Number.isSafeInteger(args.startLine) ? { startLine: args.startLine } : {}),
            ...(Number.isSafeInteger(args.lineCount) ? { lineCount: args.lineCount } : {})
          }, context));
        } catch {
          return verdict('not_run', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        const current = observationIdentity(observed);
        if (!current?.commitSha || current.repository !== claimed.repository || current.commitSha !== claimed.commitSha) {
          return verdict(current?.commitSha ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.path && current.path !== claimed.path) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.contentSha256 && current.contentSha256 !== claimed.contentSha256) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.matchDigest && current.matchDigest !== claimed.matchDigest) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.fileDigest && current.fileDigest !== claimed.fileDigest) {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.knowledgeState === 'manifest_listed' && current.knowledgeState !== 'manifest_listed') {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        if (claimed.sourceRead === true && current.sourceRead !== true && claimed.knowledgeState !== 'manifest_listed') {
          return verdict('failed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_repository_observe@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_runner_settlement',
      description: 'Independently re-read the settled Runner job and require Mission, plan, claim, evaluator and artifact identity to match the committed task.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_runner_settlement@1.0.0');
        const jobId = input.result?.runnerJobId;
        if (typeof jobId !== 'string' || !/^[a-f0-9]{32}$/.test(jobId) || typeof coordinator.getJob !== 'function') {
          return verdict('not_run', input.resultDigest, 'mission_verify_runner_settlement@1.0.0');
        }
        let job;
        try { job = await coordinator.getJob(jobId); } catch {
          return verdict('not_run', input.resultDigest, 'mission_verify_runner_settlement@1.0.0');
        }
        if (!job) return verdict('not_run', input.resultDigest, 'mission_verify_runner_settlement@1.0.0');
        const capabilityKey = input.task?.capability?.id + '@' + input.task?.capability?.version;
        const binding = runnerBindings.find(item => item.capabilityId + '@' + item.capabilityVersion === capabilityKey);
        const committedGoal = typeof input.task?.goal === 'string' ? input.task.goal.trim() : '';
        const writePaths = Array.isArray(job.task?.allowedWritePaths) ? job.task.allowedWritePaths : [];
        if (job.projectId !== input.projectId || job.missionId !== input.missionId ||
            job.missionTask?.planDigest !== input.planDigest || job.missionTask?.taskId !== input.task?.id ||
            job.missionTask?.claimId !== input.result?.claimId ||
            job.state !== 'completed' || job.verification?.status !== 'passed' ||
            job.verification?.artifactDigest !== job.artifactDigest ||
            job.artifactDigest !== input.result?.artifactDigest ||
            job.resultDigest !== input.result?.resultDigest ||
            job.receiptDigest !== input.result?.receiptDigest ||
            !committedGoal ||
            typeof job.task?.instructions !== 'string' || !job.task.instructions.includes(committedGoal) ||
            (binding && (
              job.source?.repository?.toLowerCase() !== binding.repository.toLowerCase() ||
              job.verification?.evaluatorSha256 !== binding.evaluator.sha256 ||
              job.evaluator?.sha256 !== binding.evaluator.sha256 ||
              writePaths.length !== binding.allowedWritePaths.length ||
              writePaths.some((path, index) => path !== binding.allowedWritePaths[index])
            ))) {
          return verdict('failed', input.resultDigest, 'mission_verify_runner_settlement@1.0.0');
        }
        return verdict('passed', input.resultDigest, 'mission_verify_runner_settlement@1.0.0');
      }
    })
  ];
}
