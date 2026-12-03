const ID = /^[a-z][a-z0-9._-]*(?:\/[a-z][a-z0-9._-]*)*$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const METHOD = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const OPERATION_ID = /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/;
const CAPABILITY_STATUS = new Set(['supported', 'best_effort', 'unsupported']);
const fail = code => { throw new Error(code); };
const isRecord = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const boundedText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/**
 * Validate an adapter's self-declared, domain-neutral interface.
 * This checks shape and own-method presence only. It does not attest capability
 * truth, runtime safety, authority or independent verification.
 */
export function validateAdapterDeclaration(adapter) {
  if (!isRecord(adapter) || !isRecord(adapter.contract)) fail('ADAPTER_CONTRACT_REQUIRED');
  const contract = adapter.contract;
  if (contract.schema !== 'nyaninja/adapter-contract/v1') fail('ADAPTER_CONTRACT_SCHEMA_INVALID');
  const allowedKeys = new Set(['schema', 'adapterId', 'version', 'operations', 'capabilities', 'limitations']);
  if (Object.keys(contract).some(key => !allowedKeys.has(key))) fail('ADAPTER_CONTRACT_UNKNOWN_FIELD');
  if (!boundedText(contract.adapterId, 120) || !ID.test(contract.adapterId)) fail('ADAPTER_ID_INVALID');
  if (typeof contract.version !== 'string' || !VERSION.test(contract.version)) fail('ADAPTER_VERSION_INVALID');

  if (!Array.isArray(contract.operations) || contract.operations.length < 1 || contract.operations.length > 32) fail('ADAPTER_OPERATIONS_INVALID');
  const operationIds = new Set();
  const methods = new Set();
  const operations = contract.operations.map(operation => {
    if (!isRecord(operation) || Object.keys(operation).some(key => !['id', 'method'].includes(key)) ||
        !boundedText(operation.id, 96) || !OPERATION_ID.test(operation.id) ||
        !boundedText(operation.method, 64) || !METHOD.test(operation.method)) fail('ADAPTER_OPERATION_INVALID');
    if (operationIds.has(operation.id) || methods.has(operation.method)) fail('ADAPTER_OPERATION_DUPLICATE');
    const methodDescriptor = Object.getOwnPropertyDescriptor(adapter, operation.method);
    if (!methodDescriptor || !Object.hasOwn(methodDescriptor, 'value') || typeof methodDescriptor.value !== 'function') fail('ADAPTER_OPERATION_METHOD_MISSING:' + operation.id);
    operationIds.add(operation.id);
    methods.add(operation.method);
    return Object.freeze({ id: operation.id, method: operation.method });
  });

  if (!Array.isArray(contract.capabilities) || contract.capabilities.length < 1 || contract.capabilities.length > 64) fail('ADAPTER_CAPABILITIES_INVALID');
  const capabilityIds = new Set();
  const capabilities = contract.capabilities.map(capability => {
    if (!isRecord(capability) || Object.keys(capability).some(key => !['id', 'status', 'reason'].includes(key)) ||
        !boundedText(capability.id, 96) || !OPERATION_ID.test(capability.id) ||
        !CAPABILITY_STATUS.has(capability.status)) fail('ADAPTER_CAPABILITY_INVALID');
    if (capabilityIds.has(capability.id)) fail('ADAPTER_CAPABILITY_DUPLICATE');
    if (capability.status === 'unsupported' && !boundedText(capability.reason, 500)) fail('ADAPTER_UNSUPPORTED_REASON_REQUIRED');
    if (capability.reason != null && !boundedText(capability.reason, 500)) fail('ADAPTER_CAPABILITY_REASON_INVALID');
    capabilityIds.add(capability.id);
    return Object.freeze({ id: capability.id, status: capability.status, reason: capability.reason ?? null });
  });

  if (!Array.isArray(contract.limitations) || contract.limitations.length > 32 ||
      !contract.limitations.every(item => boundedText(item, 500))) fail('ADAPTER_LIMITATIONS_INVALID');
  return Object.freeze({
    status: 'declaration_validated',
    trust: 'unverified_self_declaration',
    adapterId: contract.adapterId,
    version: contract.version,
    operations: Object.freeze(operations),
    capabilities: Object.freeze(capabilities),
    limitations: Object.freeze([...contract.limitations])
  });
}
