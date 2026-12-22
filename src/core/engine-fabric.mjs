import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateAdapterContractDescriptor } from './adapter-contract.mjs';

const hash = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const SHA = /^[a-f0-9]{64}$/;

// Discovery is not conformance. Only trusted runtime selection may admit an adapter.
export function describeEngineFabric({ contracts, observations = [], requiredCapabilities = [] }) {
  if (!Array.isArray(contracts) || contracts.length > 32 ||
      !Array.isArray(observations) || observations.length > 32 ||
      !Array.isArray(requiredCapabilities) || requiredCapabilities.length > 64 ||
      requiredCapabilities.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9_.-]{1,95}$/.test(id)) ||
      new Set(requiredCapabilities).size !== requiredCapabilities.length) throw Error('ENGINE_FABRIC_INPUT_INVALID');
  const seen = new Set();
  const engines = contracts.map(contract => {
    const declaration = validateAdapterContractDescriptor(contract);
    const key = declaration.adapterId + '@' + declaration.version;
    if (seen.has(key)) throw Error('ENGINE_FABRIC_DUPLICATE_ADAPTER');
    seen.add(key);
    const descriptorSha256 = hash(contract);
    const matches = observations.filter(o => o?.adapterId === declaration.adapterId &&
      o?.version === declaration.version && o?.descriptorSha256 === descriptorSha256 &&
      SHA.test(o?.receiptSha256 ?? ''));
    const capabilities = new Map(declaration.capabilities.map(c => [c.id, c.status]));
    const missing = requiredCapabilities.filter(id => !capabilities.has(id) || capabilities.get(id) === 'unsupported');
    const bestEffort = requiredCapabilities.filter(id => capabilities.get(id) === 'best_effort');
    return { adapterId: declaration.adapterId, version: declaration.version, descriptorSha256,
      missing, bestEffort, observationRefs: matches.map(o => o.receiptSha256),
      availability: 'not_verified', conformance: 'not_run',
      next: missing.length ? 'incompatible' : 'verify_runtime_and_conformance' };
  }).sort((a,b) => a.missing.length-b.missing.length || a.bestEffort.length-b.bestEffort.length || a.adapterId.localeCompare(b.adapterId));
  const result = { schema: 'nyaninja/engine-fabric-discovery/v1', requiredCapabilities, engines,
    authority: 'reference_only', executionAuthorized: false };
  return { ...result, discoverySha256: hash(result) };
}
