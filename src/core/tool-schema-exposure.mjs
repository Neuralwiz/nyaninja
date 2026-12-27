/**
 * Dynamic outbound tool schemas. Full contracts stay on the ToolRegistry.
 * Compact schemas keep required fields and types so the model can still call
 * the tool; capability_acquire remains the discovery path for omitted tools.
 */

const PRIMARY_LIMIT = 8;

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
      ...(Array.isArray(rule.enum) ? { enum: rule.enum.slice(0, 12) } : {}),
      ...(typeof rule.description === 'string' ? { description: rule.description.slice(0, 80) } : {})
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
  discoveredToolNames = []
} = {}) {
  const catalog = Array.isArray(tools) ? tools : [];
  const discovered = new Set(Array.isArray(discoveredToolNames) ? discoveredToolNames : []);
  const fullCount = uncertainty === 'high' ? catalog.length : Math.min(catalog.length, PRIMARY_LIMIT);
  // Choose full schemas by a stable name order so ranking changes do not rewrite
  // the outbound tool contracts and break the provider prompt-cache prefix.
  const primary = new Set(catalog.map(tool => tool?.name).filter(name => typeof name === 'string').sort().slice(0, fullCount));
  return catalog.map(tool => {
    const full = uncertainty === 'high' || primary.has(tool?.name) ||
      tool?.name === 'capability_acquire' ||
      tool?.name === 'update_plan' ||
      discovered.has(tool?.name);
    if (full) return tool;
    return {
      ...tool,
      description: String(tool.description ?? '').slice(0, 180),
      inputSchema: compactSchema(tool.inputSchema),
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
