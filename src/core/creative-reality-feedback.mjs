/**
 * Creative observation feedback for the existing Operator loop.
 * Reuses Product Reality Loop rules: stale revisions are not_run, pixel
 * measurement is not aesthetic proof, and the generator cannot attest quality.
 */
import { creativeRenderCoverage } from './creative-visual-critic.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function creativeRealityFeedback(rows = [], revision = null) {
  const list = Array.isArray(rows) ? rows : [];
  let laterScene;
  for (let index = list.length - 1; index >= 0; index--) {
    const row = list[index];
    if (row?.kind !== 'tool') continue;
    if (row.name === 'application_invoke' || row.name === 'application_observe') {
      const digest = row.output?.applicationState?.sceneDigest ?? row.output?.observation?.sceneDigest;
      if (row.name === 'application_invoke' || digest) {
        const unknown = row.status !== 'ok' || !/^[a-f0-9]{64}$/.test(digest ?? '') ||
          row.output?.observation?.incompleteDomains?.length;
        if (unknown || (laterScene !== undefined && laterScene !== digest)) laterScene = null;
        else laterScene = digest;
      }
      continue;
    }
    if (row.name !== 'application_visual_observe') continue;
    const output = isRecord(row.output) ? row.output : {};
    const boundRevision = output.applicationState?.workspaceRevision ?? output.workspaceRevision ?? null;
    if (Number.isSafeInteger(revision) && boundRevision !== revision) {
      return Object.freeze({
        schema: 'nyaninja/creative-reality-feedback/v1',
        revision,
        next: 'reobserve_changed_asset',
        toolHints: Object.freeze(['application_visual_observe']),
        visualQuality: 'not_run',
        reason: 'STALE_WORKSPACE_REVISION'
      });
    }
    const scene = output.applicationState?.sceneDigest ?? output.observation?.sceneDigest;
    if (row.status !== 'ok' || !Number.isSafeInteger(boundRevision) || boundRevision < 0 ||
        !/^[a-f0-9]{64}$/.test(scene ?? '') ||
        (laterScene !== undefined && (!laterScene || laterScene !== scene))) {
      return Object.freeze({
        schema: 'nyaninja/creative-reality-feedback/v1', revision,
        next: 'reobserve_changed_asset',
        toolHints: Object.freeze(['application_visual_observe']), visualQuality: 'not_run',
        reason: 'SCENE_CHANGED_OR_UNBOUND'
      });
    }
    const candidate = output.plantTrial;
    const trial = candidate?.applied === false && /^[a-f0-9]{64}$/.test(scene ?? '') &&
      candidate.sceneDigest === scene && candidate.workspaceRevision === boundRevision ? candidate : null;
    const discovery = output.supportDiscovery;
    const windows = !trial && discovery?.status === 'measured' && discovery.intentVerified === false &&
      /^[a-f0-9]{64}$/.test(scene ?? '') && discovery.sceneDigest === scene &&
      discovery.workspaceRevision === boundRevision && Array.isArray(discovery.windows)
      ? discovery.windows.slice(0, 8) : [];
    const critic = output.critic;
    const independent = ['passed', 'failed'].includes(output.independentVisualAssessment) &&
      critic?.independentVisualAssessment === output.independentVisualAssessment &&
      critic.visualQuality === output.independentVisualAssessment &&
      critic.sceneDigest === scene && /^[a-f0-9]{64}$/.test(scene ?? '') &&
      critic.workspaceRevision === boundRevision &&
      creativeRenderCoverage(output.renders, critic.assessedRenders)
      ? output.independentVisualAssessment : 'not_run';
    const defects = Array.isArray(output.visual?.defects) ? output.visual.defects : [];
    const investigations = (Array.isArray(output.repair?.investigations) ? output.repair.investigations : [])
      .filter(item => item?.sceneDigest === scene && item.workspaceRevision === boundRevision &&
        item.next === 'formulate_and_test_intervention').slice(0, 8);
    const impossibleTranslations = investigations.filter(item =>
      item.translationRegion?.status === 'infeasible_translation' &&
      item.translationRegion.contactVerified === false);
    return Object.freeze({
      schema: 'nyaninja/creative-reality-feedback/v1',
      investigations,
      revision: Number.isSafeInteger(boundRevision) ? boundRevision : revision,
      sceneDigest: output.applicationState?.sceneDigest ?? output.observation?.sceneDigest ?? null,
      measuredDefects: defects.length,
      independentVisualAssessment: independent,
      visualQuality: independent === 'passed' || independent === 'failed' ? independent : 'not_run',
      plantTrial: trial,
      supportWindows: windows,
      next: windows.length ? 'review_support_intent' : trial?.status === 'measured'
        ? (trial.reviewable === true ? 'review_plant_boundaries_and_other_joints' : 'reject_plant_trial')
        : trial?.reason === 'CONTACT_LOST' ? 'inspect_missing_contact_frames'
        : investigations.length ? 'formulate_and_test_intervention'
        : independent === 'not_run'
        ? (output.modelImagesSupplied > 0 || Array.isArray(output.modelImages) && output.modelImages.length
          ? 'inspect_attached_renders_then_obtain_independent_assessment'
          : (defects.length ? 'repair_measured_defects_without_claiming_quality' : 'obtain_independent_visual_assessment'))
        : independent === 'failed' ? 'revise_existing_asset' : 'evaluate_remaining_owner_requirements',
      instruction: windows.length
        ? 'Check whether the endpoint should remain stationary on the support. Do not lock an intended slide. Use a short plantWindow only for a confirmed plant.'
        : trial?.status === 'measured'
        ? 'The temporary action was discarded. Check boundary continuity and unaffected joints before proposing a revision. The source clip is unchanged.'
        : impossibleTranslations.length ? 'For the bound investigations with infeasible_translation, exclude translation-only interventions under the current fixed-parent bounds. Consider shape, topology or attachment changes within owner requirements. Test in isolation and independently verify; bounds are not mesh contact proof.'
        : investigations.length ? 'Formulate competing interventions from the bound investigations. Test them in isolation, preserve unaffected work and independently verify the result before learning.'
        : 'Pixel measurements and successful export are not professional visual quality. Revise the existing asset; do not replace it unless the owner asked for a new identity.'
    });
  }
  return null;
}
