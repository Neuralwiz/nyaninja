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
  observation = null,
  imageProviderConfigured = false,
  paidBudgetAuthorized = false,
  observedVisualDefects = [],
  priorCandidateValid = false
} = {}) {
  const text = String(requirements ?? '');
  const neural = discoverNeuralGeometryProviders({
    observation,
    imageProviderConfigured,
    paidBudgetAuthorized
  });
  const wantsConcept = /\b(?:concept|reference|moodboard|turnaround|multi[- ]view)\b/i.test(text);
  const wantsOrganic = /\b(?:organic|sculpt|creature|anatomy|surface|skin|hide|chitin)\b/i.test(text);
  const defects = Array.isArray(observedVisualDefects) ? observedVisualDefects : [];
  if (priorCandidateValid && defects.length) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'targeted_blender_repair',
      neural,
      reason: 'PRESERVE_VERIFIED_UNAFFECTED_WORK',
      regenerateEntireAsset: false
    });
  }
  if (blenderAvailable && wantsOrganic && neural.selected === 'local.neural-geometry') {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'hybrid_neural_then_blender',
      neural,
      reason: 'NEURAL_GEOMETRY_AVAILABLE',
      regenerateEntireAsset: true
    });
  }
  if (wantsConcept && neural.providers.some(item => item.id === 'xai.concept-image' && item.authorized)) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: blenderAvailable ? 'concept_image_then_blender' : 'concept_image_then_graph',
      neural,
      reason: 'CONCEPT_REFERENCE_AUTHORIZED',
      regenerateEntireAsset: true
    });
  }
  if (blenderAvailable) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'structured_blender',
      neural,
      reason: wantsOrganic ? 'NEURAL_GEOMETRY_UNAVAILABLE_USE_BLENDER' : 'BLENDER_COMPATIBLE',
      regenerateEntireAsset: !priorCandidateValid
    });
  }
  if (graphCompilerAvailable) {
    return Object.freeze({
      schema: 'nyaninja/creative-construction-method/v1',
      method: 'asset_graph',
      neural,
      reason: 'BLENDER_UNAVAILABLE',
      regenerateEntireAsset: true
    });
  }
  return Object.freeze({
    schema: 'nyaninja/creative-construction-method/v1',
    method: null,
    neural,
    status: 'not_run',
    reason: 'NO_COMPATIBLE_CONSTRUCTION_METHOD',
    regenerateEntireAsset: false
  });
}

export function constructionMethodUsesRecipe(method) {
  return isRecord(method) && /recipe|preset|humanoid_default|boss_template/i.test(String(method.method ?? ''));
}
