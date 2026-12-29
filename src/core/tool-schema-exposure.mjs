/**
 * Dynamic outbound tool schemas. Full contracts stay on the ToolRegistry.
 * Compact schemas keep required fields and types so the model can still call
 * the tool; capability_acquire remains the discovery path for omitted tools.
 */

const FULL_SCHEMA_KEEP = /^(?:capability_acquire|update_plan|chat_asset_|application_|creative_compute_|workspace_|terminal_|project_build|github_|product_source_|laboratory_|mission_)/;

function compactSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', additionalProperties: true };
  }
  const properties = {};
  const source = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  for (const [key, rule] of Object.entries(source)) {
    if (!rule || typeof rule !== 'object') {
      properties[key] = {};
      continue;
    }
    properties[key] = {
      ...(rule.type ? { type: rule.type } : {}),
      ...(Array.isArray(rule.enum) ? { enum: [...rule.enum] } : {}),
      ...(typeof rule.description === 'string' ? { description: rule.description.slice(0, 80) } : {}),
      ...(typeof rule.minimum === 'number' ? { minimum: rule.minimum } : {}),
      ...(typeof rule.maximum === 'number' ? { maximum: rule.maximum } : {}),
      ...(typeof rule.minLength === 'number' ? { minLength: rule.minLength } : {}),
      ...(typeof rule.maxLength === 'number' ? { maxLength: rule.maxLength } : {}),
      ...(typeof rule.pattern === 'string' ? { pattern: rule.pattern } : {}),
      ...(rule.properties && typeof rule.properties === 'object' ? { properties: compactSchema(rule).properties } : {}),
      ...(Array.isArray(rule.required) ? { required: rule.required } : {}),
      ...(rule.items && typeof rule.items === 'object' ? { items: compactSchema(rule.items) } : {}),
      ...(rule.additionalProperties === false ? { additionalProperties: false } : {})
    };
  }
  return {
    type: schema.type ?? 'object',
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(Array.isArray(schema.required) ? { required: schema.required } : {}),
    additionalProperties: schema.additionalProperties === false ? false : true
  };
}

export function exposeToolSchemas(tools = [], {
  uncertainty = 'medium',
  discoveredToolNames = [],
  contextPressure = false,
  relevantCapabilities = []
} = {}) {
  const catalog = Array.isArray(tools) ? tools : [];
  const discovered = new Set(Array.isArray(discoveredToolNames) ? discoveredToolNames : []);
  const relevant = new Set(Array.isArray(relevantCapabilities) ? relevantCapabilities.filter(value => typeof value === 'string') : []);
  // Full schemas stay on every authorized tool unless the outbound request is
  // genuinely under context pressure. Alphabetical first-N previously truncated
  // construction contracts such as chat_asset_compile_graph while budget allowed
  // the complete schema.
  if (contextPressure !== true) return catalog;
  return catalog.map(tool => {
    const name = tool?.name;
    const capabilityMatch = (tool?.capabilities ?? []).some(capability => relevant.has(capability));
    const full = FULL_SCHEMA_KEEP.test(String(name ?? '')) ||
      discovered.has(name) ||
      capabilityMatch;
    const description = String(tool.description ?? '');
    if (full) {
      return description.length > 240 ? { ...tool, description: description.slice(0, 240) } : tool;
    }
    return {
      ...tool,
      description: description.slice(0, 180),
      ...(tool.inputSchema ? { inputSchema: compactSchema(tool.inputSchema) } : {}),
      schemaExposure: 'compact'
    };
  });
}

export function catalogUncertainty({
  knowledgeGaps = [],
  nextAction = null,
  previousFailureClass = null,
  catalogSize = 0
} = {}) {
  if (previousFailureClass === 'strategy_stagnation') return 'high';
  if (nextAction === 'change_strategy' || nextAction === 'reconcile') return 'high';
  if ((knowledgeGaps?.length ?? 0) >= 3) return 'high';
  if (catalogSize > 16 && (knowledgeGaps?.length ?? 0) === 0 && ['observe', 'diagnose', 'verify'].includes(nextAction)) {
    return 'low';
  }
  return 'medium';
}
