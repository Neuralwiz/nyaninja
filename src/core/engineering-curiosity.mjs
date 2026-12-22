import {createHash} from 'node:crypto';
import {buildDiscoveryAtlas,createDiscoveryAtlasTool} from './engineering-discovery-atlas.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fraction=x=>Number.isFinite(x)&&x>=0&&x<=1;
export function planDiscoveryExperiments({atlasInput,proposals,budgetMicros,attemptedFingerprints=[]}){
 const atlas=buildDiscoveryAtlas(atlasInput);
 if(!Number.isSafeInteger(budgetMicros)||budgetMicros<0||budgetMicros>10000000||!Array.isArray(proposals)||proposals.length>128||!Array.isArray(attemptedFingerprints)||attemptedFingerprints.length>1024||!attemptedFingerprints.every(digest))throw Error('DISCOVERY_PLAN_INVALID');
 const seen=new Set(attemptedFingerprints),ids=new Set(),occupied=new Set(atlas.visitedCells.map(c=>c.index.join(':')));
 const ranked=proposals.map(p=>{
  if(!p||typeof p.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(p.id)||ids.has(p.id)||!digest(p.designSha256)||!digest(p.protocolSha256)||!Number.isSafeInteger(p.costMicros)||p.costMicros<1||p.costMicros>10000000||!fraction(p.uncertainty)||!fraction(p.informationValue)||!Array.isArray(p.targetCell)||p.targetCell.length!==2||p.targetCell.some((v,i)=>!Number.isInteger(v)||v<0||v>=atlas.axes[i].bins))throw Error('DISCOVERY_PROPOSAL_INVALID');
  ids.add(p.id);
  const fingerprint=hash([atlas.experimentSha256,p.designSha256,p.protocolSha256]);
  const novelty=occupied.has(p.targetCell.join(':'))?0:1;
  return {id:p.id,designSha256:p.designSha256,protocolSha256:p.protocolSha256,targetCell:[...p.targetCell],costMicros:p.costMicros,uncertainty:p.uncertainty,informationValue:p.informationValue,fingerprint,novelty,priority:(p.uncertainty+p.informationValue+novelty)/p.costMicros};
 }).sort((a,b)=>b.priority-a.priority||(a.id<b.id?-1:a.id>b.id?1:0));
 let remaining=budgetMicros;const selected=[],deferred=[],targeted=new Set();
 for(const p of ranked){
  const cell=p.targetCell.join(':');
  const reason=seen.has(p.fingerprint)?'duplicate_or_attempted':targeted.has(cell)?'cell_already_targeted':p.costMicros>remaining?'budget':null;
  if(reason){deferred.push({id:p.id,reason});continue;}
  seen.add(p.fingerprint);targeted.add(cell);remaining-=p.costMicros;selected.push(p);
 }
 const body={schema:'nyaninja/discovery-plan/v1',atlasSha256:atlas.atlasSha256,experimentSha256:atlas.experimentSha256,proposalSha256:hash(ranked),attemptedSha256:hash([...new Set(attemptedFingerprints)].sort()),budgetMicros,estimatedSpendMicros:budgetMicros-remaining,remainingMicros:remaining,selected,deferred,method:'declared_information_uncertainty_novelty_per_cost',assessment:'operator_declared_estimates',executionAuthorized:false};
 return {...body,planSha256:hash(body)};
}

export function createCuriosityTool({emit}){
 const atlasSchema=createDiscoveryAtlasTool({emit}).inputSchema;
 const str={type:'string'},num={type:'number'};
 return {name:'engineering_curiosity_plan',description:'Rebuild a discovery atlas from supplied observations and prioritize novel experiments by declared information value, uncertainty and estimated cost. Planning only; no execution or budget authorization.',risk:'read',version:'1.0.0',capabilities:['mission.research'],effects:[],inputSchema:{type:'object',properties:{atlasInput:atlasSchema,budgetMicros:{type:'integer',minimum:0,maximum:10000000},attemptedFingerprints:{type:'array',maxItems:1024,items:str},proposals:{type:'array',maxItems:128,items:{type:'object',properties:{id:str,designSha256:str,protocolSha256:str,costMicros:{type:'integer',minimum:1},uncertainty:num,informationValue:num,targetCell:{type:'array',minItems:2,maxItems:2,items:{type:'integer'}}},required:['id','designSha256','protocolSha256','costMicros','uncertainty','informationValue','targetCell'],additionalProperties:false}}},required:['atlasInput','budgetMicros','proposals'],additionalProperties:false},execute:async input=>{const r=planDiscoveryExperiments(input);emit({type:'engineering.discovery_plan_observed',planSha256:r.planSha256,atlasSha256:r.atlasSha256,executionAuthorized:false});return {status:'passed',...r};}};
}
