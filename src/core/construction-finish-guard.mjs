// Scope to explicit model deliverables, not arbitrary simulations or code tasks.
export function isModelDeliveryRequest(goal = '') {
  const value = String(goal ?? '');
  return /\b(?:skapa|bygg|konstruera|modellera|generate|create|construct|build|make)\b/i.test(value) &&
    /\b(?:3d[- ]?(?:modell\w*|model\w*)|glb|gltf|riggad modell|rigged model|animated model|animerad modell|mesh)\b/i.test(value);
}
const deliveryTools = new Set(['chat_asset_compile_graph','chat_asset_import_candidate','chat_asset_import_chunks','chat_asset_import_engine_manifest']);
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
    if (row.name === 'chat_asset_inspect' && o.assetId === candidate.assetId && o.sha256 === candidate.sha256) inspection = o;
    if (row.name === 'chat_asset_render_evidence' && o.model?.assetId === candidate.assetId &&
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
    return null;
  }
  return {reason:'MODEL_DELIVERY_INCOMPLETE',message: available
    ? 'The owner requested an actual 3D model, not a plan. No verified stored candidate exists in this run. Use an authorized construction tool now, correcting any returned diagnostic or changing method. If budget or capability prevents delivery, explicitly report the blocker and incomplete result. Never claim a model exists without a receipt.'
    : 'Model delivery is incomplete: the construction tool is unavailable. Report the actual capability blocker; do not claim delivery.'};
}

/** Bounded feedback for the existing Operator loop, not a second planner. */
export function constructionFeedback(rows = [], goal = '') {
  if (!isModelDeliveryRequest(goal)) return null;
  const state = constructionState(rows);
  const candidate = state.candidate;
  const lastAttempt = rows.filter(r => r?.kind === 'tool' && deliveryTools.has(r.name)).at(-1);
  const failure = lastAttempt && lastAttempt.output?.status !== 'candidate_stored'
    ? {tool:lastAttempt.name, reason:String(lastAttempt.output?.reason ?? lastAttempt.status ?? 'unknown').slice(0,160),
       diagnostic:String(lastAttempt.output?.diagnostic ?? '').slice(0,500)} : null;
  return {schema:'nyaninja/construction-feedback/v1',
    candidate:candidate ? {assetId:candidate.assetId,sha256:candidate.sha256,parentId:candidate.parentId ?? null} : null,
    inspection:state.inspection ? 'observed' : 'not_run',
    renderInputs:state.render ? 'verified' : 'not_run',
    visualQuality:state.visualQuality,physicalValidity:state.physicalValidity,
    lastFailure:failure,
    next:failure ? 'resolve_diagnostic_or_change_method' : !candidate ? 'construct_candidate' :
      !state.inspection ? 'inspect_current_revision' : 'evaluate_remaining_owner_requirements'};
}
