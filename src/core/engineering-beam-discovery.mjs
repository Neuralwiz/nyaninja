import {createHash} from 'node:crypto';
import {runBeamScreening} from './engineering-beam-tool.mjs';
import {buildDiscoveryAtlas} from './engineering-discovery-atlas.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function runBeamDiscovery({conditions,baseline,candidates,axes}){
 if(!Array.isArray(candidates)||candidates.length<1||candidates.length>63)throw Error('DISCOVERY_CANDIDATES_INVALID');
 const screening=runBeamScreening({...conditions,candidates:[baseline,...candidates]});
 const [base,...results]=screening.results;
 const metrics={massKg:'kg',stressPa:'Pa',deflectionM:'m',widthM:'m',heightM:'m'};
 if(!Array.isArray(axes)||axes.length!==2||axes.some(a=>!a||!Object.hasOwn(metrics,a.metric)||metrics[a.metric]!==a.unit))throw Error('DISCOVERY_METRIC_INVALID');
 const experimentSha256=hash({conditions:screening.conditions,baseline,model:screening.model});
 const atlas=buildDiscoveryAtlas({experimentSha256,axes,objective:'min',candidates:screening.results.map(r=>({id:r.id,evidenceSha256:screening.evidenceSha256,coordinates:axes.map(a=>r[a.metric]),score:r.massKg,feasible:r.feasible}))});
 const feedback=results.map(r=>({id:r.id,feasible:r.feasible,massDeltaKg:r.massKg-base.massKg,stressDeltaPa:r.stressPa-base.stressPa,deflectionDeltaM:r.deflectionM-base.deflectionM,improved:r.feasible&&base.feasible&&r.massKg<base.massKg}));
 const body={schema:'nyaninja/beam-discovery/v1',experimentSha256,screening,atlas,feedback,source:'direct_analytical_solver',independentVerification:'not_run',physicalValidation:'not_run'};
 return {...body,feedbackSha256:hash(body)};
}
