import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { validateToolArguments } from './tool-registry.mjs';

const fail = code => { throw new Error(code); };
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const ID = /^[a-z][a-z0-9._:-]{1,95}$/;

/**
 * Resolve a model-authored proposal to one exact, trusted ToolRegistry adapter.
 * This function admits no execution and grants no permissions. The returned pin
 * is suitable for inclusion in the committed research-plan digest.
 */
export function resolveResearchExperimentAdapter({ registry, proposal } = {}) {
  if (typeof registry?.names !== 'function' || typeof registry?.get !== 'function' ||
      !isRecord(proposal) || !isRecord(proposal.input) ||
      !ID.test(proposal.adapterId ?? '') ||
      typeof proposal.adapterVersion !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/.test(proposal.adapterVersion) ||
      proposal.executionClass !== 'offline') {
    fail('RESEARCH_ADAPTER_PROPOSAL_INVALID');
  }

  const matches = registry.names().map(name => registry.get(name))
    .filter(tool => tool?.researchAdapter?.id === proposal.adapterId);
  if (matches.length !== 1) fail(matches.length ? 'RESEARCH_ADAPTER_ID_AMBIGUOUS' : 'RESEARCH_ADAPTER_NOT_REGISTERED');
  const tool = matches[0];
  const adapter = tool.researchAdapter;
  if (tool.availability !== true || tool.risk !== 'read' || tool.effects.length !== 0 ||
      adapter.version !== proposal.adapterVersion || adapter.executionClass !== proposal.executionClass) {
    fail('RESEARCH_ADAPTER_BINDING_MISMATCH');
  }

  const validation = validateToolArguments(tool.inputSchema, proposal.input);
  if (!validation.ok) fail('RESEARCH_ADAPTER_INPUT_INVALID:' + validation.code + ':' + validation.path);

  let costUnits;
  try { costUnits = adapter.estimateCost(structuredClone(proposal.input)); }
  catch { fail('RESEARCH_ADAPTER_COST_ESTIMATE_FAILED'); }
  if (!Number.isSafeInteger(costUnits) || costUnits < 0 ||
      costUnits > adapter.maxCostUnits) fail('RESEARCH_ADAPTER_COST_LIMIT_EXCEEDED');

  const schemaDigest = digest(tool.inputSchema);
  const inputDigest = digest(proposal.input);
  const pin = {
    adapterId: adapter.id,
    adapterVersion: adapter.version,
    executionClass: adapter.executionClass,
    toolName: tool.name,
    toolVersion: tool.version,
    schemaDigest,
    inputDigest,
    costUnits,
    maxCostUnits: adapter.maxCostUnits,
    verifierId: adapter.verifierId
  };
  return Object.freeze({
    ...pin,
    adapterDigest: digest(pin),
    input: structuredClone(proposal.input)
  });
}

/** Recheck a previously pinned adapter immediately before dispatch. */
export function verifyResearchExperimentAdapterPin({ registry, pin } = {}) {
  try {
    if (!isRecord(pin) || typeof pin.adapterId !== 'string' ||
        typeof pin.adapterVersion !== 'string' || typeof pin.toolName !== 'string' ||
        typeof pin.schemaDigest !== 'string' || typeof pin.inputDigest !== 'string' ||
        typeof pin.adapterDigest !== 'string' || !isRecord(pin.input)) return false;
    const tool = registry?.get?.(pin.toolName);
    if (!tool || tool.availability !== true || tool.risk !== 'read' || tool.effects.length !== 0) return false;
    const adapter = tool.researchAdapter;
    if (!adapter || adapter.id !== pin.adapterId || adapter.version !== pin.adapterVersion ||
        tool.version !== pin.toolVersion || adapter.verifierId !== pin.verifierId ||
        adapter.executionClass !== pin.executionClass ||
        adapter.maxCostUnits !== pin.maxCostUnits ||
        digest(tool.inputSchema) !== pin.schemaDigest ||
        digest(pin.input) !== pin.inputDigest) return false;
    const costUnits = adapter.estimateCost(structuredClone(pin.input));
    if (!Number.isSafeInteger(costUnits) || costUnits !== pin.costUnits ||
        costUnits > adapter.maxCostUnits) return false;
    const { adapterDigest, input, ...body } = pin;
    return digest(body) === adapterDigest &&
      validateToolArguments(tool.inputSchema, input).ok;
  } catch { return false; }
}
