/**
 * Choose neural or deterministic construction from requirements, observed
 * quality, compatibility and authorized budget. Not a second planner.
 */
import { discoverNeuralGeometryProviders, qualityRequirementsFromText, selectNeuralGeometryProvider } from './neural-geometry-provider.mjs';
import { projectCreativeProductionIntent, requiresNeuralCreativeProduction } from './creative-identity.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function selectCreativeConstructionMethod({
  requirements = '',
  blenderAvailable = false,
  graphCompilerAvailable = true,
  creativeComputeAvailable = false,
  observation = null,
  imageProviderConfigured = false,
  paidBudgetAuthorized = false,
  remainingUsd = null,
  falConfigured = false,
  voyagerConfigured = false,
  observedVisualDefects = [],
  priorCandidateValid = false
} = {}) {
  const text = String(requirements ?? '');
  const intent = projectCreativeProductionIntent({ requirements: text });
  const neuralRequired = requiresNeuralCreativeProduction(text);
  const neural = discoverNeuralGeometryProviders({
    observation,
    imageProviderConfigured,
    paidBudgetAuthorized,
    remainingUsd,
    falConfigured,
    voyagerConfigured
  });
  const wantsConcept = /\b(?:concept|reference|moodboard|turnaround|multi[- ]view)\b/i.test(text);
  const wantsOrganic = /\b(?:organic|sculpt|creature|anatomy|surface|skin|hide|chitin|boss)\b/i.test(text);
  const defects = Array.isArray(observedVisualDefects) ? observedVisualDefects : [];
  if (priorCandidateValid && defects.length) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'targeted_blender_repair',
      neural,
      reason: 'PRESERVE_VERIFIED_UNAFFECTED_WORK',
      regenerateEntireAsset: false,
      recipeFallback: false
    });
  }
  const hostedNeural = selectNeuralGeometryProvider({
    providers: neural.providers,
    remainingUsd,
    qualityRequirements: qualityRequirementsFromText(text)
  });
  const conceptAuthorized = neural.providers.some(item => item.id === 'xai.concept-image' && item.authorized);
  if (blenderAvailable && creativeComputeAvailable && hostedNeural && conceptAuthorized && (neuralRequired || wantsOrganic || wantsConcept)) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'hybrid_creative_compute_then_blender',
      neural,
      intent,
      selectedProvider: hostedNeural.id,
      operatorPath: Object.freeze([
        'game_asset_generate',
        'creative_compute_plan',
        'creative_compute_produce',
        'application_invoke',
        'application_visual_observe',
        'chat_asset_import_engine_manifest'
      ]),
      creativeComputeMode: 'neural',
      reason: 'HOSTED_NEURAL_GEOMETRY_AUTHORIZED',
      regenerateEntireAsset: true,
      recipeFallback: false,
      primitiveFallback: false
    });
  }
  if (blenderAvailable && (neuralRequired || wantsOrganic) && neural.selected === 'local.neural-geometry') {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'hybrid_neural_then_blender',
      neural,
      intent,
      reason: 'NEURAL_GEOMETRY_AVAILABLE',
      regenerateEntireAsset: true,
      recipeFallback: false,
      primitiveFallback: false
    });
  }
  if (neuralRequired || wantsOrganic) {
    const blockedProvider = hostedNeural && !conceptAuthorized
      ? neural.providers.find(item => item.id === 'xai.concept-image')
      : neural.providers.find(item => item.kind === 'neural_geometry' && item.available === true && item.authorized !== true)
        ?? neural.providers.find(item => item.kind === 'neural_geometry' && item.available !== true);
    const blocked = blockedProvider?.reason ?? neural.reason ?? 'NO_AUTHORIZED_NEURAL_PROVIDER';
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: null,
      neural,
      intent,
      status: 'not_run',
      reason: blocked,
      regenerateEntireAsset: false,
      recipeFallback: false,
      primitiveFallback: false
    });
  }
  if (wantsConcept && conceptAuthorized) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: blenderAvailable ? 'concept_image_then_blender' : 'concept_image_then_graph',
      neural,
      intent,
      reason: 'CONCEPT_REFERENCE_AUTHORIZED',
      regenerateEntireAsset: true,
      recipeFallback: false,
      primitiveFallback: false
    });
  }
  if (blenderAvailable) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'structured_blender',
      neural,
      intent,
      reason: 'BLENDER_COMPATIBLE',
      regenerateEntireAsset: !priorCandidateValid,
      recipeFallback: false,
      primitiveFallback: false
    });
  }
  if (graphCompilerAvailable) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'asset_graph',
      neural,
      reason: 'BLENDER_UNAVAILABLE',
      regenerateEntireAsset: true,
      recipeFallback: false
    });
  }
  return Object.freeze({
    schema: 'nyaninja/creative-construction-method/v1',
    method: null,
    neural,
    status: 'not_run',
    reason: 'NO_COMPATIBLE_CONSTRUCTION_METHOD',
    regenerateEntireAsset: false,
    recipeFallback: false
  });
}

export function constructionMethodUsesRecipe(method) {
  return isRecord(method) && (method.recipeFallback === true || /recipe|preset|humanoid_default|boss_template/i.test(String(method.method ?? '')));
}
