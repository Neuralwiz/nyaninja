/**
 * Deterministic first observation for an unambiguous authorized read.
 * The existing Operator dispatcher still authorizes, journals and executes.
 * Ambiguity, mutation, unknown environment or a missing capability stops here.
 */
import {
  extractNamedFilePaths,
  isEngineeringRepairRequest,
  isSourceInspectionRequest
} from './source-inspection-intent.mjs';
import { resolveNamedFileInspectionTarget } from './named-file-inspection.mjs';

export const DETERMINISTIC_FIRST_READ_SCHEMA = 'nyaninja/deterministic-first-read/v1';

const WRITE_REQUEST = /\b(?:write|edit|apply|delete|commit|publish|repair|fix|implement|patch|skriv|ändra|reparera|implementera)\b/i;

function offered(tools, name) {
  return Array.isArray(tools) && tools.some(tool => tool?.name === name);
}

export function resolveDeterministicFirstRead({
  goal = '',
  tools = [],
  initialInspection = null,
  deterministicNamedFile = null
} = {}) {
  if (initialInspection) {
    return Object.freeze({
      schema: DETERMINISTIC_FIRST_READ_SCHEMA,
      ready: false,
      reason: 'INITIAL_INSPECTION_ALREADY_BOUND',
      call: null
    });
  }
  const named = deterministicNamedFile?.ready === true
    ? deterministicNamedFile
    : resolveNamedFileInspectionTarget(goal);
  if (named.ready === true && offered(tools, 'github_diagnose_source')) {
    return Object.freeze({
      schema: DETERMINISTIC_FIRST_READ_SCHEMA,
      ready: true,
      reason: null,
      path: named.path,
      repository: named.repository,
      call: Object.freeze({
        name: 'github_diagnose_source',
        arguments: Object.freeze({ repository: named.repository })
      }),
      calls: Object.freeze([Object.freeze({
        name: 'github_diagnose_source',
        arguments: Object.freeze({ repository: named.repository })
      })])
    });
  }
  const files = extractNamedFilePaths(goal);
  const inspection = isSourceInspectionRequest(goal);
  if (!inspection) {
    return Object.freeze({
      schema: DETERMINISTIC_FIRST_READ_SCHEMA,
      ready: false,
      reason: 'NOT_READ_REQUEST',
      call: null
    });
  }
  if (isEngineeringRepairRequest(goal) || WRITE_REQUEST.test(String(goal ?? ''))) {
    return Object.freeze({
      schema: DETERMINISTIC_FIRST_READ_SCHEMA,
      ready: false,
      reason: 'MUTATION_OR_REPAIR',
      call: null
    });
  }
  if (files.exact.length < 1 || files.exact.length > 4) {
    return Object.freeze({
      schema: DETERMINISTIC_FIRST_READ_SCHEMA,
      ready: false,
      reason: files.exact.length > 4 ? 'PATH_AMBIGUOUS' : 'PATH_UNKNOWN',
      call: null,
      calls: Object.freeze([])
    });
  }
  if (!offered(tools, 'workspace_read_file')) {
    return Object.freeze({
      schema: DETERMINISTIC_FIRST_READ_SCHEMA,
      ready: false,
      reason: 'WORKSPACE_READ_UNAVAILABLE',
      call: null,
      calls: Object.freeze([])
    });
  }
  const calls = Object.freeze(files.exact.map(path => Object.freeze({
    name: 'workspace_read_file',
    arguments: Object.freeze({ path })
  })));
  return Object.freeze({
    schema: DETERMINISTIC_FIRST_READ_SCHEMA,
    ready: true,
    reason: null,
    path: files.exact[0],
    repository: named.repository,
    call: calls[0],
    calls
  });
}
