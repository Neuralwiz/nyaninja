/**
 * Discover compatible neural geometry and concept-image providers from observed
 * runtime facts. Discovery is not authorization and does not spend budget.
 * Hosted geometry stays on the existing Creative Compute Fabric adapters.
 */
import {
  FAL_TRELLIS2_COSTS_USD,
  VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
  isForbiddenNeuralModel
} from './creative-compute-contract.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function toolchainHas(observation, name) {
  const tools = Array.isArray(observation?.toolchain) ? observation.toolchain : [];
  return tools.some(tool => tool?.name === name && tool.available === true);
}

function hostedProvider({ id, available, reservationUsd, remainingUsd, paidBudgetAuthorized }) {
  const budgetKnown = Number.isFinite(remainingUsd);
  const budgetCovers = budgetKnown && remainingUsd >= reservationUsd;
  const authorized = available === true && paidBudgetAuthorized === true && budgetCovers;
  let reason = null;
  if (available !== true) reason = 'NEURAL_PROVIDER_UNCONFIGURED';
  else if (paidBudgetAuthorized !== true) reason = 'PAID_BUDGET_UNAUTHORIZED';
  else if (!budgetKnown) reason = 'PAID_BUDGET_UNOBSERVED';
  else if (!budgetCovers) reason = 'PAID_BUDGET_INSUFFICIENT';
  return Object.freeze({
    id,
    kind: 'neural_geometry',
    hosted: true,
    fabric: 'creative_compute',
    available: available === true,
    paid: true,
    reservationUsd,
    authorized,
    reason
  });
}

export function discoverNeuralGeometryProviders({
  observation = null,
  imageProviderConfigured = false,
  paidBudgetAuthorized = false,
  remainingUsd = null,
  falConfigured = false,
  voyagerConfigured = false,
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
    hosted: true,
    available: imageProviderConfigured === true,
    paid: true,
    authorized: imageProviderConfigured === true && paidBudgetAuthorized === true,
    reason: imageProviderConfigured === true
      ? (paidBudgetAuthorized === true ? null : 'PAID_BUDGET_UNAUTHORIZED')
      : 'IMAGE_PROVIDER_UNCONFIGURED'
  }));
  providers.push(hostedProvider({
    id: 'fal-ai/trellis-2',
    available: falConfigured === true,
    reservationUsd: FAL_TRELLIS2_COSTS_USD[512],
    remainingUsd,
    paidBudgetAuthorized
  }));
  providers.push(hostedProvider({
    id: 'trellis-turbo',
    available: voyagerConfigured === true,
    reservationUsd: VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
    remainingUsd,
    paidBudgetAuthorized
  }));
  const models = Array.isArray(localGeometryModels) ? localGeometryModels.slice(0, 8) : [];
  for (const model of models) {
    if (!isRecord(model) || typeof model.id !== 'string') continue;
    if (isForbiddenNeuralModel(model.id)) {
      providers.push(Object.freeze({
        id: model.id.slice(0, 64),
        kind: 'neural_geometry',
        hosted: false,
        available: false,
        paid: model.paid === true,
        authorized: false,
        reason: 'CREATIVE_MODEL_LICENSE_FORBIDDEN'
      }));
      continue;
    }
    providers.push(Object.freeze({
      id: model.id.slice(0, 64),
      kind: 'neural_geometry',
      hosted: false,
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
      hosted: false,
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
