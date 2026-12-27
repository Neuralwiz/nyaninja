/**
 * Deterministic owner preflight for creative production.
 * Reports availability only. Never includes secret values, spends budget or claims visual quality.
 */
import {
  FAL_TRELLIS2_COSTS_USD,
  TRELLIS2_LICENSE,
  VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
  HUNYUAN3D_21_LICENSE
} from './creative-compute-contract.mjs';
import { discoverNeuralGeometryProviders, qualityRequirementsFromText, selectNeuralGeometryProvider } from './neural-geometry-provider.mjs';

const SHA = /^[a-f0-9]{40}$/;

function flag(value) {
  return value === true;
}

function check(id, status, detail) {
  return Object.freeze({ id, status, detail });
}

function presence(value) {
  if (value === true) return 'available';
  if (value === false) return 'missing';
  return 'unobserved';
}

function neuralPresence(falConfigured, voyagerConfigured) {
  if (falConfigured === null || voyagerConfigured === null ||
      falConfigured === undefined || voyagerConfigured === undefined) {
    if (falConfigured == null && voyagerConfigured == null) return 'unobserved';
  }
  if (falConfigured === true || voyagerConfigured === true) return 'unauthorized_historical';
  if (falConfigured === false && voyagerConfigured === false) return 'missing';
  return 'unobserved';
}

export function composeCreativeProductionPreflight({
  xaiConfigured = false,
  falConfigured = false,
  voyagerConfigured = false,
  gameAssetsBound = false,
  gameAssetsDeclared = false,
  blenderAvailable = false,
  blenderVersion = null,
  criticConfigured = false,
  remainingUsd = null,
  maxMissionUsd = 2,
  ownerAuthorized = false,
  paidBudgetAuthorized = false,
  candidateSha = null,
  deployedSha = null,
  falPricingVerified = false,
  trellisLicenseVerified = false,
  requirements = 'Create an original nonhumanoid dark-fantasy final boss.'
} = {}) {
  const discovered = discoverNeuralGeometryProviders({
    observation: { toolchain: [] },
    falConfigured: flag(falConfigured),
    voyagerConfigured: flag(voyagerConfigured),
    imageProviderConfigured: flag(xaiConfigured),
    paidBudgetAuthorized: flag(paidBudgetAuthorized) && flag(ownerAuthorized),
    remainingUsd
  });
  const selected = selectNeuralGeometryProvider({
    providers: discovered.providers,
    remainingUsd,
    maxUsd: maxMissionUsd,
    qualityRequirements: qualityRequirementsFromText(requirements)
  });
  const gameAssetsStatus = flag(gameAssetsBound) ? 'available' : (flag(gameAssetsDeclared) ? 'declared_unverified_live' : 'missing');
  const pricingStatus = flag(falPricingVerified) && flag(trellisLicenseVerified) ? 'observed' : 'unverified';
  const checks = [
    check('xai_api_key', presence(xaiConfigured), 'Ordinary chat, concept images and the independent critic'),
    check('neural_provider', neuralPresence(falConfigured, voyagerConfigured) === 'unauthorized_historical' ? 'missing' : neuralPresence(falConfigured, voyagerConfigured), 'xAI is the only authorized external AI provider. Fal and Voyager stay historical and are not selected.'),
    check('provider_compatibility', 'observed', 'Hosted Fal/Voyager geometry is retained as historical evidence only. Native Blender construction is the permitted geometry path. Hunyuan3D stays forbidden.'),
    check('pricing_and_licensing', pricingStatus, 'Fal TRELLIS.2 reservations USD ' + FAL_TRELLIS2_COSTS_USD[512] + '/' + FAL_TRELLIS2_COSTS_USD[1024] + '/' + FAL_TRELLIS2_COSTS_USD[1536] + '. TRELLIS.2 license ' + TRELLIS2_LICENSE.license + ' worldwide. Voyager TRELLIS Turbo is 1 credit; USD settlement stays conservative at ' + VOYAGER_TRELLIS_TURBO_RESERVATION_USD + ' until a job credit mapping is observed. Hunyuan3D stays forbidden in the EU, UK and South Korea.'),
    check('game_assets', gameAssetsStatus, 'GAME_ASSETS project asset store'),
    check('blender_runtime', flag(blenderAvailable) ? 'available' : 'missing', blenderVersion ? 'Blender ' + String(blenderVersion).slice(0, 32) : 'Headless Blender'),
    check('independent_critic', presence(criticConfigured), 'Separate multimodal assessor, not the constructing Operator'),
    check('mission_budget', Number.isFinite(remainingUsd) && remainingUsd > 0 && remainingUsd <= maxMissionUsd + 1e-9 ? 'available' : (Number.isFinite(remainingUsd) ? 'insufficient_or_above_cap' : 'unobserved'), 'Initial Mission budget cap USD ' + maxMissionUsd),
    check('owner_authorization', flag(ownerAuthorized) ? 'available' : 'missing', 'Explicit owner authorization before any paid provider call'),
    check('deployed_revision', SHA.test(deployedSha ?? '') && SHA.test(candidateSha ?? '') && deployedSha === candidateSha ? 'matched' : 'mismatch_or_unobserved', 'Production health tag must equal the candidate SHA before ordinary-chat acceptance')
  ];
  const blockers = checks.filter(item => !['available', 'observed', 'matched'].includes(item.status));
  return Object.freeze({
    schema: 'nyaninja/creative-production-preflight/v1',
    status: blockers.length ? 'needs_human' : 'ready',
    unauthorizedSpend: false,
    secretValuesExposed: false,
    oneNeuralProviderSufficient: false,
    selectedProvider: selected?.id ?? null,
    unauthorizedProviders: Object.freeze(['fal-ai/trellis-2', 'trellis-turbo']),
    hunyuan: Object.freeze({ allowed: HUNYUAN3D_21_LICENSE.allowed, reason: 'CREATIVE_MODEL_LICENSE_FORBIDDEN' }),
    pricing: Object.freeze({
      falUsd: FAL_TRELLIS2_COSTS_USD,
      falPricingVerified: flag(falPricingVerified),
      voyagerCreditsPerDraft: 1,
      voyagerReservationUsd: VOYAGER_TRELLIS_TURBO_RESERVATION_USD,
      voyagerUsdSettlement: 'unverified_until_job_credits'
    }),
    license: Object.freeze({
      trellis2: TRELLIS2_LICENSE.license,
      trellisLicenseVerified: flag(trellisLicenseVerified),
      hunyuanAllowed: HUNYUAN3D_21_LICENSE.allowed
    }),
    checks: Object.freeze(checks),
    blockers: Object.freeze(blockers.map(item => item.id)),
    liveOrdinaryChat: 'not_run',
    visualQuality: 'not_run',
    animationQuality: 'not_run',
    studioDelivery: 'not_run'
  });
}
