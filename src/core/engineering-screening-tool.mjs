import { createHash } from 'node:crypto';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bounded = (v,min,max) => Number.isFinite(v) && v>=min && v<=max;
export function runAerodynamicScreening({density,area,baseline,candidates,speeds}) {
  if(!bounded(density,0.01,2)||!bounded(area,0.001,100)||!Array.isArray(speeds)||speeds.length<1||speeds.length>16||speeds.some(v=>!bounded(v,1,150))||new Set(speeds).size!==speeds.length||!Array.isArray(candidates)||candidates.length<1||candidates.length>16) throw new Error('AERO_INPUT_INVALID');
  const designs=[baseline,...candidates].map(d=>{
    if(!d||typeof d.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(d.id)||!bounded(d.cd,0.001,10)||!bounded(d.downforceCoefficient,0,10))throw new Error('AERO_DESIGN_INVALID');
    return {id:d.id,cd:d.cd,downforceCoefficient:d.downforceCoefficient};
  });
  if(new Set(designs.map(d=>d.id)).size!==designs.length)throw new Error('AERO_DUPLICATE_ID');
  const conditions={density,area,speeds:[...speeds].sort((a,b)=>a-b)};
  const results=designs.map(d=>({ ...d, efficiency:d.downforceCoefficient/d.cd, samples:conditions.speeds.map(speed=>{
    const q=0.5*density*speed**2;
    return {speedMps:speed,dragN:q*area*d.cd,downforceN:q*area*d.downforceCoefficient,dragPowerW:q*area*d.cd*speed};
  })}));
  const frontier=results.filter(b=>!results.some(a=>a.cd<=b.cd&&a.downforceCoefficient>=b.downforceCoefficient&&(a.cd<b.cd||a.downforceCoefficient>b.downforceCoefficient))).map(d=>d.id);
  const evidence={schema:'nyaninja/aero-screening/v1',conditions,baselineId:designs[0].id,results,frontier,coefficientProvenance:'user_or_operator_supplied',model:'steady_constant_coefficient',geometryValidation:'not_run',physicalValidation:'not_run'};
  return {...evidence,evidenceSha256:hash(evidence)};
}
export function createEngineeringScreeningTool({emit}){
 const design={type:'object',properties:{id:{type:'string',maxLength:64},cd:{type:'number',minimum:0.001,maximum:10},downforceCoefficient:{type:'number',minimum:0,maximum:10}},required:['id','cd','downforceCoefficient'],additionalProperties:false};
 return {name:'engineering_aero_screening',description:'Calculate drag, downforce and drag power in SI units for supplied constant aerodynamic coefficients at matched speeds. Identify nondominated coefficient tradeoffs. Does not infer coefficients from geometry, run CFD or validate real components. Use only for preliminary analytical screening.',risk:'read',version:'1.0.0',capabilities:['mission.research'],effects:[],inputSchema:{type:'object',properties:{density:{type:'number',minimum:0.01,maximum:2},area:{type:'number',minimum:0.001,maximum:100},baseline:design,candidates:{type:'array',minItems:1,maxItems:16,items:design},speeds:{type:'array',minItems:1,maxItems:16,items:{type:'number',minimum:1,maximum:150}}},required:['density','area','baseline','candidates','speeds'],additionalProperties:false},execute:async input=>{const result=runAerodynamicScreening(input);emit({type:'engineering.aero_screening_observed',evidenceSha256:result.evidenceSha256,admission:'analytical_screening_only'});return {status:'passed',...result};}};
}
