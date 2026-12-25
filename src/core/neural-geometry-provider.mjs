/**
 * Discover compatible neural geometry and concept-image providers from observed
 * runtime facts. Discovery is not authorization and does not spend budget.
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toolchainHas(observation, name) {
  const tools = Array.isArray(observation?.toolchain) ? observation.toolchain : [];
  return tools.some(tool => tool?.name === name && tool.available === true);
}

export function discoverNeuralGeometryProviders({
  observation = null,
  imageProviderConfigured = false,
  paidBudgetAuthorized = false,
  localGeometryModels = []
} = {}) {
  if (!isRecord(observation) && observation !== null) {
    return Object.freeze({
      schema: 'nyaninja/neural-geometry-discovery/v1',
      status: 'not_run',
      reason: 'COMPUTER_OBSERVATION_MISSING',
      providers: Object.freeze([]),
      selected: null
    });
  }
  const providers = [];
  providers.push(Object.freeze({
    id: 'xai.concept-image',
    kind: 'concept_image',
    available: imageProviderConfigured === true,
    paid: true,
    authorized: imageProviderConfigured === true && paidBudgetAuthorized === true,
    reason: imageProviderConfigured === true
      ? (paidBudgetAuthorized === true ? null : 'PAID_BUDGET_UNAUTHORIZED')
      : 'IMAGE_PROVIDER_UNCONFIGURED'
  }));
  const models = Array.isArray(localGeometryModels) ? localGeometryModels.slice(0, 8) : [];
  for (const model of models) {
    if (!isRecord(model) || typeof model.id !== 'string') continue;
    providers.push(Object.freeze({
      id: model.id.slice(0, 64),
      kind: 'neural_geometry',
      available: model.available === true,
      paid: model.paid === true,
      authorized: model.available === true && (model.paid !== true || paidBudgetAuthorized === true),
      reason: model.available === true ? null : 'LOCAL_GEOMETRY_MODEL_UNAVAILABLE'
    }));
  }
  const observedLocal = toolchainHas(observation, 'triposr') || toolchainHas(observation, 'instantmesh') ||
    observation?.neuralGeometryAvailable === true;
  if (!models.length) {
    providers.push(Object.freeze({
      id: 'local.neural-geometry',
      kind: 'neural_geometry',
      available: observedLocal,
      paid: false,
      authorized: observedLocal,
      reason: observedLocal ? null : 'NO_COMPATIBLE_NEURAL_GEOMETRY_PROVIDER'
    }));
  }
  const selected = providers.find(item => item.kind === 'neural_geometry' && item.available && item.authorized)
    ?? providers.find(item => item.kind === 'concept_image' && item.available && item.authorized)
    ?? null;
  return Object.freeze({
    schema: 'nyaninja/neural-geometry-discovery/v1',
    status: 'observed',
    reason: selected ? null : 'NO_AUTHORIZED_NEURAL_PROVIDER',
    providers: Object.freeze(providers),
    selected: selected ? selected.id : null,
    multiViewSupported: selected?.kind === 'neural_geometry',
    materialGeneration: 'not_run',
    geometrySegmentation: 'not_run'
  });
}
