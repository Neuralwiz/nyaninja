import { createHash } from 'node:crypto';
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Prepare a tiny set of strategy hypotheses; never executes or invokes tools. */
export function buildShadowThread({phantom, resonance, progressTransitions=[]} = {}) {
  if (!phantom || phantom.schema !== 'nyaninja/shadow-phantom/v1') throw new Error('SHADOW_THREAD_PHANTOM_REQUIRED');
  const stuck = progressTransitions.filter(row => ['STAGNATED','REGRESSED'].includes(row?.transition));
  const candidates = [];
  if (stuck.length || phantom.hotpoints.some(row => row.id==='stagnation')) {
    candidates.push({id:'change_observation',hypothesis:'Switch to a different observation or verification angle instead of repeating the same action.',basis:'repeated_non_progress',requiresPolicy:true});
  }
  if (phantom.hotpoints.some(row => row.id==='uncertain_outcomes')) {
    candidates.push({id:'reconcile_unknown',hypothesis:'Reconcile uncertain outcomes from existing durable evidence before considering any retry.',basis:'uncertain_receipts',requiresPolicy:true});
  }
  if (phantom.pressure >= 0.42) {
    candidates.push({id:'reduce_scope',hypothesis:'Reduce the next increment to the smallest independently verifiable unit.',basis:'rising_operational_pressure',requiresPolicy:true});
  }
  const ranked = Array.isArray(resonance?.focus) ? resonance.focus.slice(0,3).map(row=>({
    tool:row.tool,activation:row.activation,source:'resonance_candidate_not_instruction'
  })) : [];
  const result = {
    schema:'nyaninja/shadow-thread/v1',
    hypotheses:candidates.slice(0,3),
    capabilityHints:ranked,
    status:candidates.length?'alternatives_prepared':'no_intervention_signal',
    actionTaken:false,executionAuthority:'none'
  };
  return Object.freeze({...result,digest:sha(result)});
}
