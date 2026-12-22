import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function buildDiscoveryAtlas({experimentSha256,axes,objective,candidates}){
 if(!digest(experimentSha256)||!Array.isArray(axes)||axes.length!==2||!['min','max'].includes(objective)||!Array.isArray(candidates)||!candidates.length||candidates.length>1024)throw Error('ATLAS_INPUT_INVALID');
 const dimensions=axes.map(a=>{
  if(!a||typeof a.metric!=='string'||!a.metric||a.metric.length>64||typeof a.unit!=='string'||!a.unit||a.unit.length>32||!Number.isFinite(a.min)||!Number.isFinite(a.max)||a.max<=a.min||!Number.isFinite(a.max-a.min)||!Number.isInteger(a.bins)||a.bins<2||a.bins>32)throw Error('ATLAS_AXIS_INVALID');
  return {metric:a.metric,unit:a.unit,min:a.min,max:a.max,bins:a.bins};
 });
 if(dimensions[0].metric===dimensions[1].metric)throw Error('ATLAS_DUPLICATE_AXIS');
 const ids=new Set(),cells=new Map(),visited=new Map();let excluded=0;
 const observations=candidates.map(c=>{
  if(!c||typeof c.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(c.id)||ids.has(c.id)||!digest(c.evidenceSha256)||!Array.isArray(c.coordinates)||c.coordinates.length!==2||!c.coordinates.every(Number.isFinite)||!Number.isFinite(c.score)||typeof c.feasible!=='boolean')throw Error('ATLAS_CANDIDATE_INVALID');
  ids.add(c.id);
  return {id:c.id,evidenceSha256:c.evidenceSha256,coordinates:[...c.coordinates],score:c.score,feasible:c.feasible};
 }).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 for(const c of observations){
  if(c.coordinates.some((v,i)=>v<dimensions[i].min||v>dimensions[i].max)){excluded++;continue;}
  const index=c.coordinates.map((v,i)=>Math.min(dimensions[i].bins-1,Math.floor((v-dimensions[i].min)/(dimensions[i].max-dimensions[i].min)*dimensions[i].bins)));
  const key=index.join(':');const observation=visited.get(key)??{index,feasible:0,infeasible:0};
  observation[c.feasible?'feasible':'infeasible']++;visited.set(key,observation);
  if(!c.feasible){excluded++;continue;}
  const old=cells.get(key);
  if(!old||(objective==='min'?c.score<old.elite.score:c.score>old.elite.score))cells.set(key,{index,elite:c});
 }
 const body={schema:'nyaninja/discovery-atlas/v1',experimentSha256,axes:dimensions,objective,observationSha256:hash(observations),evaluated:observations.length,excluded,occupied:cells.size,visitedCells:[...visited.values()].sort((a,b)=>a.index[0]-b.index[0]||a.index[1]-b.index[1]),totalCells:dimensions[0].bins*dimensions[1].bins,cells:[...cells.values()].sort((a,b)=>a.index[0]-b.index[0]||a.index[1]-b.index[1]),admission:'operator_supplied_observations',sourceVerification:'not_run',physicalValidation:'not_run'};
 return {...body,atlasSha256:hash(body)};
}
export function createDiscoveryAtlasTool({emit}){
 const num={type:'number'},str={type:'string'};
 return {name:'engineering_discovery_atlas',description:'Build a quality-diversity archive from supplied experiment observations using two named metric axes and a min/max score. Retain the best feasible candidate per occupied cell. Visited cells distinguish infeasible observations from unexplored cells. Source hashes are declared, not independently verified. Not an optimizer or physical validation.',risk:'read',version:'1.0.0',capabilities:['mission.research'],effects:[],inputSchema:{type:'object',properties:{experimentSha256:str,objective:{type:'string',enum:['min','max']},axes:{type:'array',minItems:2,maxItems:2,items:{type:'object',properties:{metric:str,unit:str,min:num,max:num,bins:{type:'integer',minimum:2,maximum:32}},required:['metric','unit','min','max','bins'],additionalProperties:false}},candidates:{type:'array',minItems:1,maxItems:1024,items:{type:'object',properties:{id:str,evidenceSha256:str,coordinates:{type:'array',minItems:2,maxItems:2,items:num},score:num,feasible:{type:'boolean'}},required:['id','evidenceSha256','coordinates','score','feasible'],additionalProperties:false}}},required:['experimentSha256','objective','axes','candidates'],additionalProperties:false},execute:async input=>{const r=buildDiscoveryAtlas(input);emit({type:'engineering.discovery_atlas_observed',atlasSha256:r.atlasSha256,experimentSha256:r.experimentSha256,admission:r.admission});return {status:'passed',...r};}};
}
