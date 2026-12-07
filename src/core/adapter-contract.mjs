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
const dataProperty = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
};

/** Validate a serialized adapter descriptor without importing or executing code. */
export function validateAdapterContractDescriptor(contract) {
  if (!isRecord(contract)) fail('ADAPTER_CONTRACT_REQUIRED');
  if (dataProperty(contract, 'schema') !== 'nyaninja/adapter-contract/v1') fail('ADAPTER_CONTRACT_SCHEMA_INVALID');
  const allowedKeys = new Set(['schema', 'adapterId', 'version', 'operations', 'capabilities', 'limitations']);
  if (Object.keys(contract).some(key => !allowedKeys.has(key))) fail('ADAPTER_CONTRACT_UNKNOWN_FIELD');
  const adapterId = dataProperty(contract, 'adapterId'), version = dataProperty(contract, 'version');
  const declaredOperations = dataProperty(contract, 'operations');
  const declaredCapabilities = dataProperty(contract, 'capabilities'), limitations = dataProperty(contract, 'limitations');
  if (!boundedText(adapterId, 120) || adapterId.length < 2 || !ID.test(adapterId)) fail('ADAPTER_ID_INVALID');
  if (typeof version !== 'string' || !VERSION.test(version)) fail('ADAPTER_VERSION_INVALID');
  if (!Array.isArray(declaredOperations) || declaredOperations.length < 1 || declaredOperations.length > 32) fail('ADAPTER_OPERATIONS_INVALID');
  const operationIds = new Set(), methods = new Set();
  const operations = declaredOperations.map(operation => {
    if (!isRecord(operation) || Object.keys(operation).some(key => !['id', 'method'].includes(key)) ||
        !boundedText(dataProperty(operation, 'id'), 96) || dataProperty(operation, 'id').length < 2 || !OPERATION_ID.test(dataProperty(operation, 'id')) ||
        !boundedText(dataProperty(operation, 'method'), 64) || !METHOD.test(dataProperty(operation, 'method'))) fail('ADAPTER_OPERATION_INVALID');
    const id = dataProperty(operation, 'id'), method = dataProperty(operation, 'method');
    if (operationIds.has(id) || methods.has(method)) fail('ADAPTER_OPERATION_DUPLICATE');
    operationIds.add(id); methods.add(method);
    return Object.freeze({ id, method });
  });
  if (!Array.isArray(declaredCapabilities) || declaredCapabilities.length < 1 || declaredCapabilities.length > 64) fail('ADAPTER_CAPABILITIES_INVALID');
  const capabilityIds = new Set();
  const capabilities = declaredCapabilities.map(capability => {
    if (!isRecord(capability) || Object.keys(capability).some(key => !['id', 'status', 'reason'].includes(key)) ||
        !boundedText(dataProperty(capability, 'id'), 96) || dataProperty(capability, 'id').length < 2 || !OPERATION_ID.test(dataProperty(capability, 'id')) ||
        !CAPABILITY_STATUS.has(dataProperty(capability, 'status'))) fail('ADAPTER_CAPABILITY_INVALID');
    const id = dataProperty(capability, 'id'), status = dataProperty(capability, 'status'), reason = dataProperty(capability, 'reason');
    if (capabilityIds.has(id)) fail('ADAPTER_CAPABILITY_DUPLICATE');
    if (status === 'unsupported' && !boundedText(reason, 500)) fail('ADAPTER_UNSUPPORTED_REASON_REQUIRED');
    if (reason != null && !boundedText(reason, 500)) fail('ADAPTER_CAPABILITY_REASON_INVALID');
    capabilityIds.add(id);
    return Object.freeze({ id, status, reason: reason ?? null });
  });
  if (!Array.isArray(limitations) || limitations.length > 32 || !limitations.every(item => boundedText(item, 500))) {
    fail('ADAPTER_LIMITATIONS_INVALID');
  }
  return Object.freeze({ status: 'descriptor_validated', trust: 'unverified_self_declaration',
    adapterId, version, operations: Object.freeze(operations),
    capabilities: Object.freeze(capabilities), limitations: Object.freeze([...limitations]) });
}

/** Validate an in-memory adapter's descriptor and own-method presence. */
export function validateAdapterDeclaration(adapter) {
  if (!isRecord(adapter)) fail('ADAPTER_CONTRACT_REQUIRED');
  const declaration = validateAdapterContractDescriptor(dataProperty(adapter, 'contract'));
  for (const operation of declaration.operations) {
    const methodDescriptor = Object.getOwnPropertyDescriptor(adapter, operation.method);
    if (!methodDescriptor || !Object.hasOwn(methodDescriptor, 'value') || typeof methodDescriptor.value !== 'function') {
      fail('ADAPTER_OPERATION_METHOD_MISSING:' + operation.id);
    }
  }
  return Object.freeze({ ...declaration, status: 'declaration_validated' });
}
