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

const HOSTED_CAPABILITIES = Object.freeze({
  'fal-ai/trellis-2': Object.freeze({
    license: 'MIT',
    licenseAllowed: true,
    pricing: 'verified_usd',
    refineResolutions: Object.freeze([1024, 1536]),
    refineReservationUsd: FAL_TRELLIS2_COSTS_USD[1024],
    compatible: true
  }),
  'trellis-turbo': Object.freeze({
    license: 'MIT',
    licenseAllowed: true,
    pricing: 'credit_mapped_conservative',
    refineResolutions: Object.freeze([]),
    refineReservationUsd: null,
    compatible: true
  })
});

function hostedProvider({ id, available, reservationUsd, remainingUsd, paidBudgetAuthorized }) {
  const budgetKnown = Number.isFinite(remainingUsd);
  const budgetCovers = budgetKnown && remainingUsd >= reservationUsd;
  const authorized = available === true && paidBudgetAuthorized === true && budgetCovers;
  const capability = HOSTED_CAPABILITIES[id] ?? Object.freeze({
    license: null,
    licenseAllowed: false,
    pricing: 'unverified',
    refineResolutions: Object.freeze([]),
    refineReservationUsd: null,
    compatible: false
  });
  let reason = null;
  if (available !== true) reason = 'NEURAL_PROVIDER_UNCONFIGURED';
  else if (capability.licenseAllowed !== true) reason = 'CREATIVE_MODEL_LICENSE_FORBIDDEN';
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
    authorized: authorized && capability.licenseAllowed === true && capability.compatible === true,
    reason,
    ...capability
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
  // Historical hosted geometry adapters remain discoverable as evidence of past
  // integration. They are not authorized for active selection.
  providers.push(Object.freeze({
    ...hostedProvider({
      id: 'fal-ai/trellis-2',
      available: false,
      reservationUsd: FAL_TRELLIS2_COSTS_USD[512],
      remainingUsd,
      paidBudgetAuthorized
    }),
    historicalConfigured: falConfigured === true,
    authorized: false,
    available: false,
    reason: 'PROVIDER_NOT_AUTHORIZED'
  }));
  providers.push(Object.freeze({
    ...hostedProvider({
      id: 'trellis-turbo',
      available: false,
      reservationUsd: VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
      remainingUsd,
      paidBudgetAuthorized
    }),
    historicalConfigured: voyagerConfigured === true,
    authorized: false,
    available: false,
    reason: 'PROVIDER_NOT_AUTHORIZED'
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
  const selectedGeometry = selectNeuralGeometryProvider({
    providers,
    remainingUsd,
    qualityRequirements: ''
  });
  const selected = selectedGeometry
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

export function qualityRequirementsFromText(requirements = '') {
  const text = String(requirements ?? '');
  if (/\b(?:cinematic|layered|intricate|professional|high[- ]detail|final boss)\b/i.test(text)) return 'high';
  if (/\b(?:organic|creature|boss|anatomy|sculpt)\b/i.test(text)) return 'organic';
  return 'standard';
}

function providerScore(item, { qualityRequirements, budget }) {
  let score = 0;
  if (item.compatible !== false && item.licenseAllowed !== false) score += 1;
  if (item.hosted === true) score += 1;
  if (item.pricing === 'verified_usd') score += 2;
  const refineResolutions = Array.isArray(item.refineResolutions) ? item.refineResolutions : [];
  if ((qualityRequirements === 'high' || qualityRequirements === 'organic') && refineResolutions.includes(1024)) {
    const refineCost = Number.isFinite(item.refineReservationUsd) ? item.refineReservationUsd : 0;
    const draftCost = Number.isFinite(item.reservationUsd) ? item.reservationUsd : 0;
    if (budget === null || budget + 1e-9 >= draftCost + refineCost) score += 3;
    else score += 1;
  }
  return score;
}

export function selectNeuralGeometryProvider({
  providers = [],
  remainingUsd = null,
  maxUsd = 2,
  qualityRequirements = 'standard'
} = {}) {
  const budget = Number.isFinite(remainingUsd) ? Math.min(remainingUsd, Number.isFinite(maxUsd) ? maxUsd : remainingUsd) : null;
  const eligible = (Array.isArray(providers) ? providers : []).filter(item =>
    item?.kind === 'neural_geometry' &&
    item.available === true &&
    item.authorized === true &&
    item.licenseAllowed !== false &&
    item.compatible !== false &&
    (budget === null || !Number.isFinite(item.reservationUsd) || item.reservationUsd <= budget + 1e-9)
  );
  if (!eligible.length) return null;
  return eligible.slice().sort((left, right) => {
    const scoreDelta = providerScore(right, { qualityRequirements, budget }) - providerScore(left, { qualityRequirements, budget });
    if (scoreDelta !== 0) return scoreDelta;
    const leftCost = Number.isFinite(left.reservationUsd) ? left.reservationUsd : Number.POSITIVE_INFINITY;
    const rightCost = Number.isFinite(right.reservationUsd) ? right.reservationUsd : Number.POSITIVE_INFINITY;
    if (leftCost !== rightCost) return leftCost - rightCost;
    return String(left.id).localeCompare(String(right.id));
  })[0];
}
