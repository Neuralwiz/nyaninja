import { classifyToolOutcome } from './tool-outcome-classification.mjs';
// Scope to explicit model deliverables, not arbitrary simulations or code tasks.
export function isModelDeliveryRequest(goal = '') {
  const value = String(goal ?? '');
  // Owner delivery requests include animation and stored assets, not only GLB nouns.
  // A how-to question is not a request to produce the artifact in this turn.
  if (/\b(?:hur skapar|how (?:do|does|can|to)|what is|vad är)\b/i.test(value)) return false;
  return /\b(?:skapa|bygg|konstruera|modellera|generate|create|construct|build|make)\b/i.test(value) &&
    /\b(?:3d[- ]?(?:modell\w*|model\w*)|glb|gltf|riggad modell|rigged model|animated model|animerad modell|mesh|animation(?:en|er)?|animering(?:en|ar)?|sprite(?:n|s)?|asset(?:s|et)?)\b/i.test(value);
}
// Explicit visual ambitions require actual pixels, not just structural validity.
export function requiresVisualReview(goal = '') {
  return /\b(?:AAA|world[- ]class|high[- ]end|photorealistic|fotorealistisk\w*|världsklass|visuell\w*|visual\w*|render\w*|snygg\w*|detaljrik\w*|cinematic|filmisk\w*)\b/iu.test(String(goal ?? ''));
}
function suppliedVisualInputs(state) {
  return Array.isArray(state.render?.suppliedViewIds) && state.render.suppliedViewIds.length > 0;
}
const deliveryTools = new Set(['chat_asset_compile_graph','chat_asset_import_candidate','chat_asset_import_chunks','chat_asset_import_engine_manifest','chat_asset_revise_graph']);
// Project only trusted tool receipts; a new revision invalidates prior inspection.
export function constructionState(rows = []) {
  let candidate = null, inspection = null, render = null;
  for (const row of rows) {
    if (row?.kind !== 'tool' || row.status !== 'ok') continue;
    const o = row.output ?? {};
    if (deliveryTools.has(row.name) && o.status === 'candidate_stored' &&
        o.chatAsset?.assetId && /^[a-f0-9]{64}$/.test(o.chatAsset.sha256 ?? '')) {
      if (candidate?.assetId !== o.chatAsset.assetId || candidate?.sha256 !== o.chatAsset.sha256) {
        candidate = o.chatAsset; inspection = null; render = null;
      }
    }
    if (!candidate) continue;
    if (row.name === 'chat_asset_inspect' && classifyToolOutcome(row) === 'success' && o.assetId === candidate.assetId && o.sha256 === candidate.sha256) inspection = o;
    if (row.name === 'chat_asset_render_evidence' && classifyToolOutcome(row) === 'success' && o.model?.assetId === candidate.assetId &&
        o.model?.sha256 === candidate.sha256 && o.inputEvidence === 'verified') render = o;
  }
  return {candidate, inspection, render, visualQuality:'not_verified', physicalValidity:'not_verified'};
}
export function constructionFinishGuard(rows = [], {goal = '', available = false} = {}) {
  if (!isModelDeliveryRequest(goal)) return null;
  const state = constructionState(rows);
  if (state.candidate) {
    if (/\b(?:inspektera|inspect|granska|analyze|analyse|analysera)\b/i.test(goal) && !state.inspection)
      return {reason:'MODEL_INSPECTION_INCOMPLETE',message:'A candidate is stored. Inspect its exact asset ID with chat_asset_inspect before concluding; prior revision evidence does not apply. Report any remaining visual or physical verification gaps.'};
    if (requiresVisualReview(goal) && !state.inspection)
      return {reason:'MODEL_INSPECTION_INCOMPLETE',message:'Inspect the exact candidate before evaluating visual quality. Structural validity alone does not establish artistic quality.'};
    if (requiresVisualReview(goal) && !suppliedVisualInputs(state))
      return {reason:'MODEL_VISUAL_EVIDENCE_INCOMPLETE',message:'The requested visual ambition requires rendered pixels of the current candidate. Obtain suitable views using authorized rendering tools and submit them through chat_asset_render_evidence. If unavailable or over budget, report the candidate as visually unverified. Do not claim AAA quality from geometry statistics.'};
    return null;
  }
  return {reason:'MODEL_DELIVERY_INCOMPLETE',message: available
    ? 'The owner requested an actual stored model, animation or asset, not a plan. No verified stored candidate exists in this run. Use an authorized construction tool now, correcting any returned diagnostic or changing method. If budget or capability prevents delivery, explicitly report the blocker and incomplete result. Never claim a deliverable exists without a receipt.'
    : 'Model delivery is incomplete: the construction tool is unavailable. Report the actual capability blocker; do not claim delivery.'};
}

/** Bounded feedback for the existing Operator loop, not a second planner. */
export function constructionFeedback(rows = [], goal = '', availableTools = []) {
  if (!isModelDeliveryRequest(goal)) return null;
  const state = constructionState(rows);
  const candidate = state.candidate;
  const lastAttempt = rows.filter(r => r?.kind === 'tool' && deliveryTools.has(r.name)).at(-1);
  const failure = lastAttempt && lastAttempt.output?.status !== 'candidate_stored'
    ? {tool:lastAttempt.name, reason:String(lastAttempt.output?.reason ?? lastAttempt.status ?? 'unknown').slice(0,160),
       diagnostic:String(lastAttempt.output?.diagnostic ?? '').slice(0,500)} : null;
  const available = new Set(availableTools);
  const revisions = new Map();
  for (const row of rows) {
    const asset = row.output?.chatAsset;
    if (row.kind === 'tool' && row.status === 'ok' && deliveryTools.has(row.name) &&
        row.output.status === 'candidate_stored' && asset?.assetId && /^[a-f0-9]{64}$/.test(asset.sha256 ?? ''))
      revisions.set(asset.assetId, asset.sha256);
  }
  const measured = rows.filter(row => row.kind === 'tool' && row.status === 'ok' &&
    row.name === 'chat_asset_measure_revisions' && row.output?.measurementVerification === 'direct_byte_observation' &&
    row.output.measurements?.some(m => m.assetId === candidate?.assetId && m.sha256 === candidate?.sha256)).at(-1);
  const schedule = rows.filter(row => row.kind === 'tool' && row.status === 'ok' &&
    row.name === 'chat_asset_evolution_schedule' && row.output?.status === 'passed').at(-1);
  const evolution = {revisionCount:revisions.size, measuredCurrent:Boolean(measured),
    scheduled:Math.min(24,schedule?.output?.selected?.length ?? 0),
    estimatedSpendMicros:schedule?.output?.estimatedSpendMicros ?? null,
    executionAuthorized:false};
  const attempts = rows.filter(r => r?.kind === 'tool' && deliveryTools.has(r.name)).slice(-3);
  const repeatedFailure = Boolean(failure && attempts.length >= 2 &&
    attempts.slice(-2).every(r => r.name === failure.tool &&
      r.output?.status !== 'candidate_stored' &&
      String(r.output?.reason ?? r.status ?? 'unknown').slice(0,160) === failure.reason));
  const hasSuppliedViews = suppliedVisualInputs(state);
  const preferred = failure
    ? repeatedFailure ? ['chat_asset_strategy_review','engine_runtime_probe','chat_asset_repair_draft']
      : failure.reason === 'ASSET_GRAPH_INVALID' || /ASSET_GRAPH_INVALID/.test(failure.diagnostic)
        ? ['chat_asset_repair_draft',failure.tool,'chat_asset_compile_graph']
        : failure.reason === 'CHAT_ASSET_BASELINE_NOT_FOUND' ? ['chat_asset_compile_graph']
        : ['chat_asset_read_graph',failure.tool,'chat_asset_strategy_review']
    : !candidate ? ['chat_asset_strategy_review','chat_asset_compile_graph','engine_runtime_probe']
    : !state.inspection ? ['chat_asset_inspect'] : [...(hasSuppliedViews ? [] : ['chat_asset_render_evidence']),...((candidate.parentId || revisions.size > 1) ? (measured ? ['chat_asset_design_frontier','chat_asset_experiment_delta','chat_asset_evolution_schedule'] : ['chat_asset_measure_revisions']) : []),'chat_asset_revision_brief'];
  return {schema:'nyaninja/construction-feedback/v1',
    toolHints:preferred.filter((name,index) => available.has(name) && preferred.indexOf(name) === index),
    repeatedFailure,
    evolution,
    selectionPolicy:'Hints are not authorization. Choose using owner requirements, actual inputs, tool contracts and budget. Do not repeat an unchanged failed call.',
    candidate:candidate ? {assetId:candidate.assetId,sha256:candidate.sha256,parentId:candidate.parentId ?? null} : null,
    inspection:state.inspection ? 'observed' : 'not_run',
    renderInputs:state.render ? 'verified' : 'not_run',
    visualReviewRequired:requiresVisualReview(goal),
    visualReviewGuidance:requiresVisualReview(goal) ? 'Assess silhouette, proportion, coherent forms, surface detail, materials and presentation against the owner brief using current rendered views. Identify localized defects and compare revisions under comparable viewing conditions. Supplied pixels do not establish rendering provenance or AAA quality.' : null,
    visualInputs:hasSuppliedViews ? 'supplied' : 'not_supplied',
    visualQuality:state.visualQuality,physicalValidity:state.physicalValidity,
    lastFailure:failure,
    next:failure ? (repeatedFailure ? 'change_method_or_resolve_missing_prerequisite' : 'resolve_diagnostic_or_change_method') : !candidate ? 'construct_candidate' :
      !state.inspection ? 'inspect_current_revision' : requiresVisualReview(goal) && !hasSuppliedViews ? 'obtain_current_revision_visual_inputs' : 'evaluate_remaining_owner_requirements'};
}
