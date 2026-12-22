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

export function searchBeamDesignSpace({widthRangeM,heightRangeM,steps,...conditions}){
 if(!Number.isInteger(steps)||steps<2||steps>32||![widthRangeM,heightRangeM].every(r=>Array.isArray(r)&&r.length===2&&r.every(Number.isFinite)&&r[0]>0&&r[1]>r[0]))throw Error('BEAM_SEARCH_INVALID');
 const candidates=[];
 for(let i=0;i<steps;i++)for(let j=0;j<steps;j++)candidates.push({id:'grid-'+i+'-'+j,widthM:widthRangeM[0]+(widthRangeM[1]-widthRangeM[0])*i/(steps-1),heightM:heightRangeM[0]+(heightRangeM[1]-heightRangeM[0])*j/(steps-1)});
 const results=[];
 for(let i=0;i<candidates.length;i+=64)results.push(...runBeamScreening({...conditions,candidates:candidates.slice(i,i+64)}).results);
 const feasible=results.filter(r=>r.feasible).sort((a,b)=>a.massKg-b.massKg||a.deflectionM-b.deflectionM||a.id.localeCompare(b.id));
 const frontier=[];let best=Infinity;
 for(const r of feasible)if(r.deflectionM<best){frontier.push(r);best=r.deflectionM;}
 const evidence={schema:'nyaninja/beam-search/v1',conditions,widthRangeM,heightRangeM,steps,evaluated:results.length,feasibleCount:feasible.length,lightest:feasible[0]??null,frontier,method:'bounded_uniform_grid',globalOptimality:'not_established',physicalValidation:'not_run'};
 return {...evidence,evidenceSha256:createHash('sha256').update(JSON.stringify(evidence)).digest('hex')};
}
export function createBeamSearchTool({emit}){
 const number={type:'number'},range={type:'array',minItems:2,maxItems:2,items:number};
 return {name:'engineering_beam_search',description:'Search up to 1024 rectangular cantilever dimensions with deterministic analytical screening. Return lightest feasible sampled design and mass-deflection frontier. Not a global optimum or physical validation.',risk:'read',version:'1.0.0',capabilities:['mission.research'],effects:[],inputSchema:{type:'object',properties:{lengthM:number,loadN:number,youngPa:number,densityKgM3:number,maxStressPa:number,maxDeflectionM:number,widthRangeM:range,heightRangeM:range,steps:{type:'integer',minimum:2,maximum:32}},required:['lengthM','loadN','youngPa','densityKgM3','maxStressPa','maxDeflectionM','widthRangeM','heightRangeM','steps'],additionalProperties:false},execute:async input=>{const r=searchBeamDesignSpace(input);emit({type:'engineering.beam_search_observed',evidenceSha256:r.evidenceSha256,admission:'analytical_screening_only'});return {status:'passed',...r};}};
}
