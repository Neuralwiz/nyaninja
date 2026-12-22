// Scope to explicit model deliverables, not arbitrary simulations or code tasks.
export function isModelDeliveryRequest(goal = '') {
  const value = String(goal ?? '');
  return /\b(?:skapa|bygg|konstruera|modellera|generate|create|construct|build|make)\b/i.test(value) &&
    /\b(?:3d[- ]?(?:modell\w*|model\w*)|glb|gltf|riggad modell|rigged model|animated model|animerad modell|mesh)\b/i.test(value);
}
const deliveryTools = new Set(['chat_asset_compile_graph','chat_asset_import_candidate','chat_asset_import_chunks','chat_asset_import_engine_manifest']);
export function constructionFinishGuard(rows = [], {goal = '', available = false} = {}) {
  if (!isModelDeliveryRequest(goal)) return null;
  const receipts = rows.filter(row => row?.kind === 'tool' && deliveryTools.has(row.name));
  if (receipts.some(row => row.status === 'ok' && row.output?.status === 'candidate_stored' &&
      row.output?.chatAsset?.assetId && /^[a-f0-9]{64}$/.test(row.output.chatAsset.sha256 ?? ''))) return null;
  return {reason:'MODEL_DELIVERY_INCOMPLETE',message: available
    ? 'The owner requested an actual 3D model, not a plan. No verified stored candidate exists in this run. Use an authorized construction tool now, correcting any returned diagnostic or changing method. If budget or capability prevents delivery, explicitly report the blocker and incomplete result. Never claim a model exists without a receipt.'
    : 'Model delivery is incomplete: the construction tool is unavailable. Report the actual capability blocker; do not claim delivery.'};
}
