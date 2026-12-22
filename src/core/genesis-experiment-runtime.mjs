import {createHash} from 'node:crypto';
import {runBeamDiscovery} from './engineering-beam-discovery.mjs';
import {runBeamScreening,createBeamScreeningTool} from './engineering-beam-tool.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function evolveBeam({conditions,baseline,axes,generations=4,evaluationBudget=32}){
 if(!Number.isInteger(generations)||generations<1||generations>16||!Number.isInteger(evaluationBudget)||evaluationBudget<2||evaluationBudget>64)throw Error('GENESIS_BUDGET_INVALID');
 const initial=runBeamScreening({...conditions,candidates:[baseline]});
 if(!initial.results[0].feasible)throw Error('GENESIS_FEASIBLE_BASELINE_REQUIRED');
 let best=initial.results[0],evaluations=1;
 const history=[],all=[],seen=new Set([hash([best.widthM,best.heightM])]);
 for(let g=0;g<generations&&evaluations<evaluationBudget;g++){
  const step=.2/2**g,candidates=[];
  for(const [w,h] of [[1-step,1],[1,1-step],[1-step,1+step],[1+step,1-step]]){
   const widthM=best.widthM*w,heightM=best.heightM*h,key=hash([widthM,heightM]);
   if(widthM<.0001||heightM<.0001||widthM>conditions.lengthM/10||heightM>conditions.lengthM/10||seen.has(key)||evaluations+candidates.length>=evaluationBudget)continue;
   seen.add(key);candidates.push({id:'g'+g+'_'+candidates.length,widthM,heightM});
  }
  if(!candidates.length)continue;
  const result=runBeamDiscovery({conditions,baseline:{id:best.id,widthM:best.widthM,heightM:best.heightM},candidates,axes});
  evaluations+=candidates.length;all.push(...candidates);
  const winner=result.screening.results.filter(r=>r.feasible).sort((a,b)=>a.massKg-b.massKg||a.deflectionM-b.deflectionM)[0];
  history.push({generation:g,baselineId:best.id,winnerId:winner.id,feedbackSha256:result.feedbackSha256,screeningSha256:result.screening.evidenceSha256});
  best=winner;
 }
 const final=all.length?runBeamDiscovery({conditions,baseline,candidates:all,axes}):null;
 const replay=runBeamScreening({...conditions,candidates:[{id:best.id,widthM:best.widthM,heightM:best.heightM}]});
 const replayMatches=JSON.stringify(replay.results[0])===JSON.stringify(best);
 const body={schema:'nyaninja/genesis-beam-evolution/v1',contractSha256:hash({conditions,baseline,axes,generations,evaluationBudget}),initial:initial.results[0],best,evaluations,evaluationBudget,history,atlas:final?.atlas??null,replayMatches,replaySha256:replay.evidenceSha256,verification:'same_solver_replay',physicalValidation:'not_run',independentVerification:'not_run',globalOptimality:'not_established'};
 return {...body,evolutionSha256:hash(body)};
}
