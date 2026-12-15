import { createHash } from 'node:crypto';
import { transitionReflexBackoff } from './reflex-backoff.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
const finite = n => Number.isFinite(n) ? n : null;

/**
 * Bounded deterministic shadow observer. Inputs are existing receipts and runtime counters;
 * forecasts are hypotheses, never facts. No timers, network, model calls or tool execution.
 */
export function observePhantom(input = {}) {
  const receipts = Array.isArray(input.receipts) ? input.receipts.slice(-80) : [];
  const tools = receipts.filter(row => row?.kind === 'tool');
  const recent = tools.slice(-12);
  const noProgress = Number.isSafeInteger(input.noProgressStreak) ? clamp(input.noProgressStreak,0,20) : 0;
  const uncertain = recent.filter(row => ['unknown','not_run','in_progress'].includes(row?.status)).length;
  const failed = recent.filter(row => ['failed','blocked','cancelled'].includes(row?.status) ||
    ['failed','error','errored'].includes(String(row?.output?.status ?? '').toLowerCase())).length;
  const duplicate = recent.filter(row => row?.status === 'duplicate').length;
  const elapsed = Math.max(0, finite(input.elapsedMs) ?? 0);
  const remaining = finite(input.remainingMs);
  const budgetPressure = remaining === null ? 0 : clamp(1 - remaining / Math.max(1, finite(input.maxRunMs) ?? remaining),0,1);
  const failureRate = recent.length ? failed / recent.length : 0;
  const uncertaintyRate = recent.length ? uncertain / recent.length : 0;
  const repetitionRate = recent.length ? clamp((noProgress + duplicate) / Math.max(1,recent.length),0,1) : 0;
  const pressure = clamp(0.38*failureRate + 0.27*uncertaintyRate + 0.22*repetitionRate + 0.13*budgetPressure,0,1);
  const hotpoints = [];
  if (failureRate >= 0.25) hotpoints.push({id:'tool_failures',level:failureRate>=0.6?'critical':'elevated',value:failureRate,observed:true});
  if (uncertaintyRate > 0) hotpoints.push({id:'uncertain_outcomes',level:uncertaintyRate>=0.4?'critical':'elevated',value:uncertaintyRate,observed:true});
  if (noProgress >= 2 || repetitionRate >= 0.35) hotpoints.push({id:'stagnation',level:noProgress>=4?'critical':'elevated',value:repetitionRate,observed:true});
  if (budgetPressure >= 0.65) hotpoints.push({id:'run_budget',level:budgetPressure>=0.85?'critical':'elevated',value:budgetPressure,observed:true});
  const trend = pressure >= 0.58 ? 'deteriorating' : pressure >= 0.3 ? 'watch' : 'stable';
  const forecast = {
    horizon:'next_model_turn',
    likelyState: pressure >= 0.72 ? 'stagnation_or_budget_pressure' : pressure >= 0.42 ? 'slower_progress_possible' : 'no_clear_pressure_signal',
    confidence: recent.length >= 6 ? 'moderate' : recent.length >= 2 ? 'low' : 'insufficient',
    basis:['recent_tool_receipts','uncertain_outcomes','repeated_non_progress','remaining_run_budget'],
    certainty:'forecast_not_observation'
  };
  const reflex = transitionReflexBackoff(input.previousReflex ?? null,{now:finite(input.now)??elapsed,pressure,progress:input.progress===true});
  const snapshot = {
    schema:'nyaninja/shadow-phantom/v1',
    observed:{toolReceipts:tools.length,recentReceipts:recent.length,failed,uncertain,noProgressStreak:noProgress,elapsedMs:elapsed,remainingMs:remaining},
    pressure,trend,forecast,hotpoints,reflex,
    shadowOnly:true,actionTaken:false,executionAuthority:'none'
  };
  return Object.freeze({...snapshot,digest:sha(snapshot)});
}

export function formatPhantomObservation(state) {
  if (!state || state.schema !== 'nyaninja/shadow-phantom/v1') throw new Error('PHANTOM_STATE_INVALID');
  return 'SHADOW PHANTOM: '+state.trend+'; pressure '+Math.round(state.pressure*100)+'%; forecast '+state.forecast.likelyState+' ('+state.forecast.confidence+'); hotpoints '+(state.hotpoints.map(x=>x.id+':'+x.level).join(', ')||'none')+'. Forecasts are not observations; shadow only.';
}
