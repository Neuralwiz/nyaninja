/**
 * Reviewed production Mission capability profiles, executor bindings and
 * independent workspace verifiers. These reuse the existing Operator registry,
 * Mission store and verifier contract. They are not a second planner, runner
 * or journal. Environment JSON may override the reviewed defaults; missing
 * tools keep the corresponding capability unavailable.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../core/journal.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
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

export function resolveProductionMissionBindings(env = {}) {
  const capabilityProfiles = parseJsonArray(env.MISSION_CAPABILITY_PROFILES_JSON, 'MISSION_CAPABILITY_PROFILES_JSON');
  const executionBindings = parseJsonArray(env.MISSION_TOOL_BINDINGS_JSON, 'MISSION_TOOL_BINDINGS_JSON');
  const verifierBindings = parseJsonArray(env.MISSION_TASK_VERIFIER_BINDINGS_JSON, 'MISSION_TASK_VERIFIER_BINDINGS_JSON');
  const configured = [capabilityProfiles, executionBindings, verifierBindings].filter(Boolean).length;
  if (configured === 0) {
    return Object.freeze({
      capabilityProfiles: PRODUCTION_MISSION_CAPABILITY_PROFILES,
      executionBindings: PRODUCTION_MISSION_TOOL_BINDINGS,
      verifierBindings: PRODUCTION_MISSION_VERIFIER_BINDINGS,
      source: 'reviewed_defaults'
    });
  }
  return Object.freeze({
    capabilityProfiles,
    executionBindings,
    verifierBindings,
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

async function readCurrentFile(coordinator, path) {
  if (typeof coordinator?.readWorkspaceFile !== 'function' || typeof path !== 'string' || !path.trim()) return null;
  try {
    return await coordinator.readWorkspaceFile({ path, offset: 0, maxChars: 1 });
  } catch {
    return null;
  }
}

function inventoryDigest(files) {
  if (!Array.isArray(files) || files.some(file => typeof file?.path !== 'string' || typeof file?.sha256 !== 'string')) {
    return null;
  }
  return files.map(file => file.path + ':' + file.sha256).sort().join('|');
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

export function createProductionMissionVerifierTools({ coordinator } = {}) {
  if (!coordinator) return [];
  return [
    verifierTool({
      name: 'mission_verify_workspace_read',
      description: 'Independently re-read the exact workspace file and compare its digest with the task result.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_read@1.0.0');
        const path = input.task?.context?.toolArguments?.path ?? input.result?.path;
        const file = await readCurrentFile(coordinator, path);
        if (!file || typeof file.sha256 !== 'string') {
          return verdict('not_run', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
        }
        const claimed = typeof input.result.sha256 === 'string' ? input.result.sha256 : null;
        return verdict(claimed === file.sha256 ? 'passed' : 'failed', input.resultDigest, 'mission_verify_workspace_read@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_workspace_list',
      description: 'Independently list the current workspace and compare path/digest inventory with the task result.',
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
        if (Number.isSafeInteger(input.result?.revision) && typeof coordinator.getWorkspaceRevision === 'function') {
          let revision;
          try { revision = await coordinator.getWorkspaceRevision(); } catch {
            return verdict('not_run', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
          }
          if (!Number.isSafeInteger(revision)) {
            return verdict('not_run', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
          }
          if (revision !== input.result.revision) {
            return verdict('failed', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
          }
        }
        return verdict('passed', input.resultDigest, 'mission_verify_workspace_list@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_workspace_write',
      description: 'Independently re-read the written workspace file and require the stored digest to match the task result.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_write@1.0.0');
        const path = input.result?.path ?? input.task?.context?.toolArguments?.path;
        const file = await readCurrentFile(coordinator, path);
        if (!file || typeof file.sha256 !== 'string') {
          return verdict('not_run', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
        }
        const claimed = typeof input.result.sha256 === 'string' ? input.result.sha256 : null;
        return verdict(claimed === file.sha256 ? 'passed' : 'failed', input.resultDigest, 'mission_verify_workspace_write@1.0.0');
      }
    }),
    verifierTool({
      name: 'mission_verify_workspace_edit',
      description: 'Independently re-read every file named by an applied workspace edit and require matching digests.',
      execute: async input => {
        const bound = boundResult(input);
        if (!bound.ok) return verdict('failed', input?.resultDigest ?? '0'.repeat(64), 'mission_verify_workspace_edit@1.0.0');
        if (input.result?.applied !== true || input.result?.status !== 'applied' || !Array.isArray(input.result.files)) {
          return verdict('failed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
        }
        for (const file of input.result.files) {
          if (file?.op === 'delete') {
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
          const current = await readCurrentFile(coordinator, file?.path);
          if (!current || current.sha256 !== file?.new_sha256) {
            return verdict(current ? 'failed' : 'not_run', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
          }
        }
        return verdict('passed', input.resultDigest, 'mission_verify_workspace_edit@1.0.0');
      }
    })
  ];
}
