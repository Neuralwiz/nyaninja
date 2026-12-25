/**
 * Choose neural or deterministic construction from requirements, observed
 * quality, compatibility and authorized budget. Not a second planner.
 */
import { discoverNeuralGeometryProviders } from './neural-geometry-provider.mjs';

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
  const hostedNeural = neural.providers.find(item => item.hosted === true && item.kind === 'neural_geometry' && item.authorized);
  if (blenderAvailable && creativeComputeAvailable && hostedNeural && (wantsOrganic || wantsConcept)) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'hybrid_creative_compute_then_blender',
      neural,
      selectedProvider: hostedNeural.id,
      operatorPath: Object.freeze(['creative_compute_plan', 'creative_compute_produce', 'application_invoke']),
      creativeComputeMode: 'neural',
      reason: 'HOSTED_NEURAL_GEOMETRY_AUTHORIZED',
      regenerateEntireAsset: true,
      recipeFallback: false
    });
  }
  if (blenderAvailable && wantsOrganic && neural.selected === 'local.neural-geometry') {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'hybrid_neural_then_blender',
      neural,
      reason: 'NEURAL_GEOMETRY_AVAILABLE',
      regenerateEntireAsset: true,
      recipeFallback: false
    });
  }
  if (wantsConcept && neural.providers.some(item => item.id === 'xai.concept-image' && item.authorized)) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: blenderAvailable ? 'concept_image_then_blender' : 'concept_image_then_graph',
      neural,
      reason: 'CONCEPT_REFERENCE_AUTHORIZED',
      regenerateEntireAsset: true,
      recipeFallback: false
    });
  }
  if (blenderAvailable) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'structured_blender',
      neural,
      reason: wantsOrganic ? 'NEURAL_GEOMETRY_UNAVAILABLE_USE_BLENDER' : 'BLENDER_COMPATIBLE',
      regenerateEntireAsset: !priorCandidateValid,
      recipeFallback: false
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
