// Open-ended, bounded graph compiler using the original Ninja SDF engine.
// No archetype selection, executable model code, or external dependencies.
import { FORGE_KIT, exportGlb } from './ninja-factory.ts';
import type { FactoryAsset, ForgePrim, Vec3, MaterialDef, Joint, AnimationClipData } from './ninja-factory.ts';

export interface AssetGraph {
 schema: 'nyaninja.asset-graph/v1';
 name: string;
 cell: number;
 materials: MaterialDef[];
 joints: Joint[];
 primitives: ForgePrim[];
 clips: {name:string; duration:number; loop?:boolean; rootMotion?:Vec3[]; events?:{name:string;time:number}[]; tags?:string[]; tracks:{joint:number; euler:Vec3[]}[]}[];
}
const fail=(reason:string):never=>{throw new Error('ASSET_GRAPH_INVALID: '+reason);};
function normalizeQuaternion(q:unknown, component:string):[number,number,number,number]{
 if(!Array.isArray(q)||q.length!==4||!q.every(v=>typeof v==='number'&&Number.isFinite(v))){
  const error=new Error('ASSET_GRAPH_INVALID: '+component+'.q: finite non-zero quaternion required') as Error & {code:string;component:string;field:string;value:unknown;repair:string};
  error.code='QUATERNION_INVALID'; error.component=component; error.field='q'; error.value=q; error.repair='normalize_or_replace_quaternion';
  throw error;
 }
 const length=Math.hypot(q[0],q[1],q[2],q[3]);
 if(!(length>0)||!Number.isFinite(length)){
  const error=new Error('ASSET_GRAPH_INVALID: '+component+'.q: finite non-zero quaternion required') as Error & {code:string;component:string;field:string;value:unknown;repair:string};
  error.code='QUATERNION_INVALID'; error.component=component; error.field='q'; error.value=q; error.repair='normalize_or_replace_quaternion';
  throw error;
 }
 return [q[0]/length,q[1]/length,q[2]/length,q[3]/length];
}
const finite=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max;
const vec=(v:unknown,min:number,max:number):v is Vec3=>Array.isArray(v)&&v.length===3&&v.every(n=>finite(n,min,max));
const name=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=80;
export function compileAssetGraph(g:AssetGraph):Uint8Array {
 if(!g||g.schema!=='nyaninja.asset-graph/v1'||!name(g.name)||!finite(g.cell,.025,.25))fail('header');
 if(!Array.isArray(g.materials)||!g.materials.length||g.materials.length>32||!Array.isArray(g.joints)||g.joints.length>96||!Array.isArray(g.primitives)||!g.primitives.length||g.primitives.length>128||!Array.isArray(g.clips)||g.clips.length>16)fail('limits');
 g={...g,primitives:g.primitives.map(p=>p&&typeof p==='object'?{...p}:p)};
 for(const [mi,m] of g.materials.entries())if(!m||!name(m.name)||!vec(m.color,0,1)||!finite(m.metallic,0,1)||!finite(m.roughness,0,1)||(m.emissive!==undefined&&!vec(m.emissive,0,1))||(m.alpha!==undefined&&!finite(m.alpha,0,1)))fail('materials['+mi+']: require name, RGB color, metallic and roughness in [0,1]');
 const names=new Set<string>();
 g.joints.forEach((j,i)=>{if(!j||!name(j.name)||names.has(j.name)||!vec(j.head,-8,8)||!Number.isInteger(j.parent)||(i===0?j.parent!==-1:j.parent<0||j.parent>=i))fail('joints['+i+']: unique name, head XYZ in [-8,8], root parent -1, other parent earlier index');names.add(j.name);});
 let lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity],solid=0;
 for(const [pi,p] of g.primitives.entries()){
  if(!p||!Number.isInteger(p.joint)||p.joint<0||p.joint>=Math.max(1,g.joints.length)||!Number.isInteger(p.material)||p.material<0||p.material>=g.materials.length||!finite(p.k,0,.06)||(p.sub!==undefined&&typeof p.sub!=='boolean'))fail('primitives['+pi+']: valid joint/material indices and k in [0,0.06] required');
  let a:Vec3,b:Vec3,r:Vec3;
  if(p.kind==='capsule'){if(!vec(p.a,-8,8)||!vec(p.b,-8,8)||!finite(p.ra,.02,3)||!finite(p.rb,.02,3))fail('primitives['+pi+'].capsule: a,b XYZ in [-8,8], ra,rb in [0.02,3]');a=p.a;b=p.b;r=[Math.max(p.ra,p.rb),Math.max(p.ra,p.rb),Math.max(p.ra,p.rb)];}
  else if(p.kind==='ellipsoid'){if(!vec(p.c,-8,8)||!vec(p.r,.02,3))fail('primitives['+pi+'].ellipsoid: c XYZ in [-8,8], r XYZ in [0.02,3]');a=b=p.c;r=p.r;}
  else if(p.kind==='box'){if(p.q!==undefined)p.q=normalizeQuaternion(p.q,'primitives['+pi+']');if(!vec(p.c,-8,8)||!vec(p.h,.02,3)||!finite(p.round,0,Math.min(...p.h)))fail('primitives['+pi+'].box: c XYZ, h positive half extents, round <= min(h), optional unit quaternion');a=b=p.c;const radius=Math.hypot(...p.h);r=p.q?[radius,radius,radius]:p.h;}
  else fail('unknown primitive');
  if(!p.sub){solid++;for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],a[k]-r[k]-.06,b[k]-r[k]-.06);hi[k]=Math.max(hi[k],a[k]+r[k]+.06,b[k]+r[k]+.06);}}
 }
 if(!solid)fail('voxel budget: at least one additive primitive required');
 const voxels=hi.reduce((n,v,k)=>n*(Math.ceil((v-lo[k])/g.cell)+1),1);
 if(voxels>400000){
  const count=(cell:number)=>hi.reduce((n,v,k)=>n*(Math.ceil((v-lo[k])/cell)+1),1);
  let suggestion='reduce bounds or split the construction';
  if(count(.25)<=400000){
   let lower=g.cell,upper=.25;
   for(let i=0;i<32;i++){const mid=(lower+upper)/2;if(count(mid)>400000)lower=mid;else upper=mid;}
   const safe=Math.min(.25,Math.ceil(upper*10000)/10000);
   suggestion='set cell to '+safe+' for '+count(safe)+' estimated cells; this reduces geometric resolution';
  }
  fail('voxel budget: '+voxels+' cells exceeds 400000 at cell='+g.cell+'; '+suggestion);
 }
 const clipNames=new Set<string>();
 const clips:AnimationClipData[]=g.clips.map((c,ci)=>{
  if(!c||!name(c.name)||!finite(c.duration,.1,12)||!g.joints.length||!Array.isArray(c.tracks)||!c.tracks.length||c.tracks.length>g.joints.length)fail('clip');
  if(clipNames.has(c.name)||(c.loop!==undefined&&typeof c.loop!=='boolean'))fail('clip identity');
  clipNames.add(c.name);
  const count=c.tracks[0]?.euler?.length;
  if(!Number.isInteger(count)||count<2||count>120)fail('keyframe budget');
  if(c.rootMotion!==undefined&&(!Array.isArray(c.rootMotion)||c.rootMotion.length!==count||!c.rootMotion.every(v=>vec(v,-8,8))))fail('root motion');
  if(c.events!==undefined&&(!Array.isArray(c.events)||c.events.length>128||c.events.some((e,i)=>!e||!name(e.name)||!finite(e.time,0,c.duration)||(i>0&&e.time<c.events![i-1].time))))fail('motion events');
  if(c.tags!==undefined&&(!Array.isArray(c.tags)||c.tags.length>16||!c.tags.every(name)))fail('motion tags');
  const used=new Set<number>();
  const tracks=c.tracks.map((t,ti)=>{if(!t||!Number.isInteger(t.joint)||t.joint<0||t.joint>=g.joints.length||used.has(t.joint)||!Array.isArray(t.euler)||t.euler.length!==count||!t.euler.every(v=>vec(v,-Math.PI*2,Math.PI*2)))fail('clips['+ci+'].tracks['+ti+']: unique valid joint, exactly '+count+' Euler XYZ keyframes in radians within [-2pi,2pi]');used.add(t.joint);const rotations=new Float32Array(t.euler.flatMap(v=>FORGE_KIT.quatFromEuler(...v)));for(let i=4;i<rotations.length;i+=4){let dot=0;for(let k=0;k<4;k++)dot+=rotations[i+k]*rotations[i-4+k];if(dot<0)for(let k=0;k<4;k++)rotations[i+k]*=-1;}return {joint:t.joint,rotations};});
  return {name:c.name,duration:c.duration,fps:(count-1)/c.duration,loop:c.loop===true,times:Float32Array.from({length:count},(_,i)=>i*c.duration/(count-1)),tracks,hips:c.rootMotion?new Float32Array(c.rootMotion.flat()):new Float32Array(count*3),speed:0,events:(c.events??[]).map(e=>({name:e.name,time:e.time})),tags:[...new Set(c.tags??[])]};
 });
 const part=FORGE_KIT.sculpt(g.name,g.primitives,g.cell,Math.max(1,g.joints.length));
 if(!part.positions.length||!part.groups.some(x=>x.indices.length))fail('empty geometry');
 const min:Vec3=[Infinity,Infinity,Infinity],max:Vec3=[-Infinity,-Infinity,-Infinity];
 for(let i=0;i<part.positions.length;i++){const v=part.positions[i],k=i%3;if(!Number.isFinite(v))fail('nonfinite mesh');min[k]=Math.min(min[k],v);max[k]=Math.max(max[k],v);}
 const asset:FactoryAsset={recipe:{kind:g.joints.length?'custom':'prop',seed:g.name,generator:'nyaninja-asset-graph',generatorVersion:1},rig:{id:'nyaninja-custom/v1',joints:g.joints,feet:[],hands:[]},materials:g.materials,parts:[part],clips,stats:{vertices:part.positions.length/3,triangles:part.groups.reduce((n,x)=>n+x.indices.length/3,0),bounds:{min,max},height:max[1]-min[1]}};
 return exportGlb(asset);
}
