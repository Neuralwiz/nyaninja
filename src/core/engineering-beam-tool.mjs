import {createHash} from 'node:crypto';
const bounded=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;
export function runBeamScreening({lengthM,loadN,youngPa,densityKgM3,maxStressPa,maxDeflectionM,candidates}){
 if(!bounded(lengthM,.001,10)||!bounded(loadN,.001,1e6)||!bounded(youngPa,1e6,1e12)||!bounded(densityKgM3,1,30000)||!bounded(maxStressPa,1,1e10)||!bounded(maxDeflectionM,1e-9,lengthM*.05)||!Array.isArray(candidates)||!candidates.length||candidates.length>64)throw Error('BEAM_INPUT_INVALID');
 const ids=new Set();
 const results=candidates.map(({id,widthM,heightM})=>{
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||ids.has(id)||!bounded(widthM,.0001,lengthM/10)||!bounded(heightM,.0001,lengthM/10))throw Error('BEAM_GEOMETRY_INVALID');
  ids.add(id);
  const inertia=widthM*heightM**3/12;
  const massKg=densityKgM3*widthM*heightM*lengthM;
  const stressPa=loadN*lengthM*heightM/(2*inertia);
  const deflectionM=loadN*lengthM**3/(3*youngPa*inertia);
  const feasible=stressPa<=maxStressPa&&deflectionM<=maxDeflectionM;
  return {id,widthM,heightM,massKg,stressPa,deflectionM,feasible};
 });
 const frontier=results.filter(b=>b.feasible&&!results.some(a=>a.feasible&&a.massKg<=b.massKg&&a.deflectionM<=b.deflectionM&&(a.massKg<b.massKg||a.deflectionM<b.deflectionM))).map(d=>d.id);
 const evidence={schema:'nyaninja/beam-screening/v1',conditions:{lengthM,loadN,youngPa,densityKgM3,maxStressPa,maxDeflectionM},results,frontier,model:'linear_euler_bernoulli_rectangular_cantilever_tip_load',limitations:['static tip load','homogeneous isotropic material','small deflection','no fatigue, buckling, stress concentrations or manufacturing validation'],physicalValidation:'not_run'};
 return {...evidence,evidenceSha256:createHash('sha256').update(JSON.stringify(evidence)).digest('hex')};
}
export function createBeamScreeningTool({emit}){
 const number={type:'number'};
 return {name:'engineering_beam_screening',description:'Compare rectangular cantilever beam dimensions using analytical linear elastic bending under a static tip load. SI units. Rank feasible mass and deflection tradeoffs. Not FEA or structural certification; use only for exploratory screening.',risk:'read',version:'1.0.0',capabilities:['mission.research'],effects:[],inputSchema:{type:'object',properties:{lengthM:number,loadN:number,youngPa:number,densityKgM3:number,maxStressPa:number,maxDeflectionM:number,candidates:{type:'array',minItems:1,maxItems:64,items:{type:'object',properties:{id:{type:'string'},widthM:number,heightM:number},required:['id','widthM','heightM'],additionalProperties:false}}},required:['lengthM','loadN','youngPa','densityKgM3','maxStressPa','maxDeflectionM','candidates'],additionalProperties:false},execute:async input=>{const r=runBeamScreening(input);emit({type:'engineering.beam_screening_observed',evidenceSha256:r.evidenceSha256,admission:'analytical_screening_only'});return {status:'passed',...r};}};
}
