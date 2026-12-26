/**
 * Structured application capability contracts for the existing ToolRegistry.
 * Discovery is not permission. MCP servers remain untrusted providers.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateToolArguments } from './tool-registry.mjs';

export const APPLICATION_CAPABILITY_SCHEMA = 'nyaninja/application-capability/v1';
export const APPLICATION_OPERATION_SCHEMA = 'nyaninja/application-operation/v1';

const ID = /^[a-z][a-z0-9._-]{1,63}$/;
const OP = /^[a-z][a-z0-9_]{1,63}$/;
const RISKS = new Set(['read', 'write', 'external']);
const METHODS = new Set(['native_api', 'script', 'cli', 'mcp', 'accessibility', 'desktop_pixels']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function boundedText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

export function validateApplicationOperation(operation) {
  if (!isRecord(operation)) fail('APPLICATION_OPERATION_INVALID');
  if (operation.schema !== APPLICATION_OPERATION_SCHEMA) fail('APPLICATION_OPERATION_SCHEMA_INVALID');
  if (!boundedText(operation.id, 64) || !OP.test(operation.id)) fail('APPLICATION_OPERATION_ID_INVALID');
  if (!METHODS.has(operation.method)) fail('APPLICATION_OPERATION_METHOD_INVALID');
  if (!RISKS.has(operation.risk)) fail('APPLICATION_OPERATION_RISK_INVALID');
  if (!isRecord(operation.inputSchema)) fail('APPLICATION_OPERATION_SCHEMA_INVALID');
  const prerequisites = Array.isArray(operation.prerequisites) ? operation.prerequisites : [];
  const effects = Array.isArray(operation.effects) ? operation.effects : [];
  if (prerequisites.length > 16 || effects.length > 16) fail('APPLICATION_OPERATION_METADATA_INVALID');
  return Object.freeze({
    schema: APPLICATION_OPERATION_SCHEMA,
    id: operation.id,
    method: operation.method,
    risk: operation.risk,
    inputSchema: Object.freeze(structuredClone(operation.inputSchema)),
    prerequisites: Object.freeze([...prerequisites]),
    effects: Object.freeze([...effects]),
    costClass: typeof operation.costClass === 'string' ? operation.costClass.slice(0, 32) : 'unknown',
    verification: typeof operation.verification === 'string' ? operation.verification.slice(0, 80) : 'independent_observation',
    environment: isRecord(operation.environment) ? Object.freeze({ ...operation.environment }) : Object.freeze({})
  });
}

export function validateApplicationCapability(capability) {
  if (!isRecord(capability)) fail('APPLICATION_CAPABILITY_INVALID');
  if (capability.schema !== APPLICATION_CAPABILITY_SCHEMA) fail('APPLICATION_CAPABILITY_SCHEMA_INVALID');
  if (!boundedText(capability.applicationId, 64) || !ID.test(capability.applicationId)) fail('APPLICATION_ID_INVALID');
  if (!Array.isArray(capability.operations) || capability.operations.length < 1 || capability.operations.length > 64) {
    fail('APPLICATION_OPERATIONS_INVALID');
  }
  const operations = capability.operations.map(validateApplicationOperation);
  const ids = new Set(operations.map(item => item.id));
  if (ids.size !== operations.length) fail('APPLICATION_OPERATION_DUPLICATE');
  const body = {
    schema: APPLICATION_CAPABILITY_SCHEMA,
    applicationId: capability.applicationId,
    version: typeof capability.version === 'string' ? capability.version.slice(0, 32) : '1.0.0',
    displayName: typeof capability.displayName === 'string' ? capability.displayName.slice(0, 80) : capability.applicationId,
    methods: Object.freeze([...(capability.methods ?? operations.map(item => item.method))].filter(method => METHODS.has(method))),
    operations: Object.freeze(operations),
    environmentRequirements: isRecord(capability.environmentRequirements)
      ? Object.freeze({ ...capability.environmentRequirements }) : Object.freeze({}),
    trust: capability.trust === 'untrusted_external' ? 'untrusted_external' : 'local_observed'
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function validateOperationArguments(operation, args) {
  const validated = validateApplicationOperation(operation);
  const result = validateToolArguments(validated.inputSchema, args ?? {});
  if (!result.ok) fail('APPLICATION_ARGUMENTS_INVALID:' + result.code);
  return true;
}

export function blenderApplicationCapability() {
  const op = (id, method, risk, inputSchema, extras = {}) => validateApplicationOperation({
    schema: APPLICATION_OPERATION_SCHEMA,
    id, method, risk, inputSchema,
    prerequisites: extras.prerequisites ?? ['blender.available'],
    effects: extras.effects ?? (risk === 'read' ? ['application.observe'] : ['application.mutate']),
    costClass: extras.costClass ?? (risk === 'read' ? 'low' : 'medium'),
    verification: extras.verification ?? 'scene_observation',
    environment: { executable: 'blender', background: true, publicPorts: false }
  });
  return validateApplicationCapability({
    schema: APPLICATION_CAPABILITY_SCHEMA,
    applicationId: 'blender',
    version: '1.0.0',
    displayName: 'Blender',
    methods: ['script', 'cli'],
    trust: 'local_observed',
    environmentRequirements: { executable: 'blender', headless: true, gpuRequired: false },
    operations: [
      op('inspect', 'script', 'read', { type: 'object', properties: {}, additionalProperties: false }),
      op('construct_batch', 'script', 'write', {
        type: 'object',
        properties: {
          operations: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'object' } },
          resumeBlend: { type: 'string', minLength: 1, maxLength: 240 },
          resetScene: { type: 'boolean' },
          expectedSceneDigest: { type: 'string', pattern: '^[a-f0-9]{64}
        },
        required: ['operations'],
        additionalProperties: false
      }, { verification: 'scene_observation_and_artifact_hash' }),
      op('render_views', 'script', 'write', {
        type: 'object',
        properties: {
          views: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' } },
          frame: { type: 'integer', minimum: 0, maximum: 240 }
        },
        additionalProperties: false
      }, { verification: 'render_file_hash' }),
      op('visual_observe', 'script', 'read', {
        type: 'object',
        properties: {
          views: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' } }
        },
        additionalProperties: false
      }, { verification: 'render_hash_and_pixel_measurement' }),
      op('export_glb', 'script', 'write', {
        type: 'object',
        properties: { path: { type: 'string', minLength: 1, maxLength: 240 } },
        additionalProperties: false
      }, { verification: 'glb_hash_and_doctor' })
    ]
  });
}
 }
        },
        required: ['operations'],
        additionalProperties: false
      }, { verification: 'scene_observation_and_artifact_hash' }),
      op('render_views', 'script', 'write', {
        type: 'object',
        properties: {
          views: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' } },
          frame: { type: 'integer', minimum: 0, maximum: 240 }
        },
        additionalProperties: false
      }, { verification: 'render_file_hash' }),
      op('visual_observe', 'script', 'read', {
        type: 'object',
        properties: {
          views: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' } }
        },
        additionalProperties: false
      }, { verification: 'render_hash_and_pixel_measurement' }),
      op('export_glb', 'script', 'write', {
        type: 'object',
        properties: { path: { type: 'string', minLength: 1, maxLength: 240 } },
        additionalProperties: false
      }, { verification: 'glb_hash_and_doctor' })
    ]
  });
}
