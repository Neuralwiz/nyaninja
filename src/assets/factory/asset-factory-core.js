// Adapted into NyaNinja from Neuralwiz/Ninja@74e0d348326542cc99519e1c717c904483ec071c
// public/asset-factory-core.js (generated from src/game3d-foundation/assetFactory.ts).
// NyaNinja extensions: recipe.tentacles (4–12), recipe.arms (2 or 4), horror height up to 8 m.
// The recipe remains the asset. Do not treat this file as a second asset registry.
/**
 * Ninja Asset Factory v2: deterministic, dependency-free production of rigged, skinned and
 * animated game assets from a recipe. The same file runs in the Worker, in Node tests, in
 * Asset Studio (public/asset-factory-core.js, types stripped) and inside every Foundation
 * game (src/game3d/assetFactory.ts), so the recipe IS the asset: the GLB is a cache that can
 * always be rebuilt bit-for-bit and its SHA-256 compared.
 *
 *  - Rig profiles (ninja-humanoid/v1) with standard joint names.
 *  - Bodies sculpted from signed distance fields (smooth unions, carved details), polygonized
 *    with surface nets; skin weights come from the same distance field, so joints bend smoothly.
 *  - Hard-surface parts (blades, shields) built as exact geometry, rigidly bound to a joint.
 *  - Motion library: 14 humanoid clips; legs use two-bone IK on planted foot paths, so
 *    locomotion carries a design speed and feet do not slide.
 *  - GLB 2.0 export with skin, inverse bind matrices, PBR materials and animations.
 *  - Forward kinematics for verification (foot slide, bounds per frame).
 *  - Props (kind 'prop'): static, unrigged world pieces, weapons and whole dioramas from the same
 *    sculptor with seeded erosion noise and baked vertex colour (moss, bark, foliage, soot),
 *    exported as plain GLB meshes with COLOR_0. Rigged kinds are untouched byte for byte.
 * Pure math only: no DOM, no three.js, no I/O.
 */

export const FACTORY_VERSION=2;
export const FACTORY_GENERATOR='ninja-asset-factory';
export const HUMANOID_RIG='ninja-humanoid/v1';

/** Cross authored clip markers, preserving traversal order across loop wrap and one-shot restart. */
export function collectCrossedMotionEvents(events            ,previousTime       ,currentTime       ,loop=false)            {
 if(!Number.isFinite(currentTime)||currentTime<0)return [];
 const valid=events.filter(event=>Number.isFinite(event.time)&&event.time>=0);
 const previous=Number.isFinite(previousTime)?previousTime:Number.NEGATIVE_INFINITY;
 if(currentTime<previous){
  if(loop)return [...valid.filter(event=>event.time>previous),...valid.filter(event=>event.time<=currentTime)];
  return valid.filter(event=>event.time<=currentTime);
 }
 return valid.filter(event=>event.time>previous&&event.time<=currentTime);
}

                                        
                                               
                                                            
                                                                                   
                                                                                                                                         
                                                                                    
                                    
                                                                                                                                                                          
                                                                                                
                      
                                                                
                                                    
                                                                                                                              
                                                                 
                                                                     
export const ASSET_KINDS                     =['humanoid','skeleton','wraith','horror'];
export const HORROR_RIG='ninja-horror/v1';
                                                         
                                                                                                                     
                                                                                            
                                                                                                                                                                                                                                           
                                                                                          
                                                                                             
                                                                                                                                       
                                                                                   
                                                                                   

// ── Deterministic randomness ────────────────────────────────────────────────
export function hashSeed(value       )       {let h=2166136261;for(const c of String(value)){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return h>>>0;}
export function seededRandom(seed       )           {let s=seed>>>0;return()=>{s=(s+0x6d2b79f5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}

// ── Small vector / quaternion kit ───────────────────────────────────────────
const add=(a     ,b     )     =>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const sub=(a     ,b     )     =>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const scl=(a     ,s       )     =>[a[0]*s,a[1]*s,a[2]*s];
const dot=(a     ,b     )=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const len=(a     )=>Math.hypot(a[0],a[1],a[2]);
const norm=(a     )     =>{const l=len(a)||1;return [a[0]/l,a[1]/l,a[2]/l];};
const clamp=(v       ,a       ,b       )=>v<a?a:v>b?b:v;
const mix=(a       ,b       ,t       )=>a+(b-a)*t;
const smooth=(t       )=>{const x=clamp(t,0,1);return x*x*(3-2*x);};
export function quatMul(a     ,b     )     {return [a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
 a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];}
/** Euler XYZ (three.js default order) to quaternion. */
export function quatFromEuler(x       ,y       ,z       )     {
 const qx     =[Math.sin(x/2),0,0,Math.cos(x/2)],qy     =[0,Math.sin(y/2),0,Math.cos(y/2)],qz     =[0,0,Math.sin(z/2),Math.cos(z/2)];
 return quatMul(quatMul(qx,qy),qz);
}
export function quatRotate(q     ,v     )     {
 const [x,y,z,w]=q,ix=w*v[0]+y*v[2]-z*v[1],iy=w*v[1]+z*v[0]-x*v[2],iz=w*v[2]+x*v[1]-y*v[0],iw=-x*v[0]-y*v[1]-z*v[2];
 return [ix*w+iw*-x+iy*-z-iz*-y,iy*w+iw*-y+iz*-x-ix*-z,iz*w+iw*-z+ix*-y-iy*-x];
}

// ── Rig profiles ────────────────────────────────────────────────────────────
/** The standard humanoid. Character faces +Z, its left side is +X, feet on y=0, A-pose arms. */
export function humanoidRig(height=1.8,build=1,arms=2)           {
 const s=height/1.8,w=build;
 const arm=norm([Math.sin(.62),-Math.cos(.62),0]);
 const J                            =[
  ['Hips',null,[0,.98,0]],['Spine','Hips',[0,1.1,0]],['Chest','Spine',[0,1.3,0]],['Neck','Chest',[0,1.5,0]],['Head','Neck',[0,1.6,0]]];
 for(const [side,m] of [['Left',1],['Right',-1]]                     ){
  const ua     =[m*.19*w,1.45,0],el=add(ua,scl([arm[0]*m,arm[1],0],.29)),wr=add(el,scl([arm[0]*m,arm[1],0],.26));
  J.push([side+'Shoulder','Chest',[m*.05*w,1.46,0]],[side+'UpperArm',side+'Shoulder',ua],[side+'LowerArm',side+'UpperArm',el],[side+'Hand',side+'LowerArm',wr]);
 }
 if(arms===4){
  for(const [side,m] of [['MidLeft',1],['MidRight',-1]]){
   const ua=[m*.16*w,1.28,.05],el=add(ua,scl([arm[0]*m,arm[1],.12],.26)),wr=add(el,scl([arm[0]*m,arm[1],.12],.24));
   J.push([side+'Shoulder','Chest',[m*.04*w,1.3,.03]],[side+'UpperArm',side+'Shoulder',ua],[side+'LowerArm',side+'UpperArm',el],[side+'Hand',side+'LowerArm',wr]);
  }
 }
 for(const [side,m] of [['Left',1],['Right',-1]]                     )
  J.push([side+'UpperLeg','Hips',[m*.1*w,.94,0]],[side+'LowerLeg',side+'UpperLeg',[m*.1*w,.52,.01]],[side+'Foot',side+'LowerLeg',[m*.1*w,.09,0]],[side+'Toes',side+'Foot',[m*.1*w,.03,.13]]);
 const names=J.map(j=>j[0]);
 return {id:HUMANOID_RIG,feet:['LeftFoot','RightFoot'],hands:['LeftHand','RightHand'],
  joints:J.map(([name,parent,head])=>({name,parent:parent?names.indexOf(parent):-1,head:scl(head,s)}))};
}
export const HUMANOID_JOINTS=Object.freeze(humanoidRig().joints.map(j=>j.name));
/** Known names from other pipelines, mapped onto the Ninja standard (case-insensitive, prefixes removed). */
const RETARGET_ALIASES                      ={hips:'Hips',pelvis:'Hips',spine:'Spine',spine1:'Chest',spine2:'Chest',chest:'Chest',upperchest:'Chest',neck:'Neck',head:'Head',
 leftshoulder:'LeftShoulder',leftarm:'LeftUpperArm',leftupperarm:'LeftUpperArm',leftforearm:'LeftLowerArm',leftlowerarm:'LeftLowerArm',lefthand:'LeftHand',
 rightshoulder:'RightShoulder',rightarm:'RightUpperArm',rightupperarm:'RightUpperArm',rightforearm:'RightLowerArm',rightlowerarm:'RightLowerArm',righthand:'RightHand',
 leftupleg:'LeftUpperLeg',leftupperleg:'LeftUpperLeg',leftthigh:'LeftUpperLeg',leftleg:'LeftLowerLeg',leftlowerleg:'LeftLowerLeg',leftshin:'LeftLowerLeg',leftfoot:'LeftFoot',lefttoebase:'LeftToes',lefttoes:'LeftToes',
 rightupleg:'RightUpperLeg',rightupperleg:'RightUpperLeg',rightthigh:'RightUpperLeg',rightleg:'RightLowerLeg',rightlowerleg:'RightLowerLeg',rightshin:'RightLowerLeg',rightfoot:'RightFoot',righttoebase:'RightToes',righttoes:'RightToes'};
export function canonicalJointName(name       )            {
 const key=String(name||'').replace(/^.*[:|]/,'').replace(/^(?:mixamorig|bip0?1|def|j|bn|b)[_ -]?/i,'').replace(/[_ .-]/g,'').toLowerCase()
  .replace(/^l(?=(?:upper|lower|fore|up|hand|foot|thigh|shin|toe|leg|arm|shoulder))/,'left').replace(/^r(?=(?:upper|lower|fore|up|hand|foot|thigh|shin|toe|leg|arm|shoulder))/,'right');
 return RETARGET_ALIASES[key]||null;
}
/** Can clips made for one skeleton play on another? direct | retarget (rename map) | incompatible. */
export function rigCompatibility(sourceJoints         ,targetJoints         ){
 const target=new Set(targetJoints),direct=sourceJoints.every(n=>target.has(n));
 if(direct)return {status:'direct'         ,map:Object.fromEntries(sourceJoints.map(n=>[n,n])),missing:[]            };
 const byCanon=new Map               ();for(const n of targetJoints){const c=canonicalJointName(n)||n;if(!byCanon.has(c))byCanon.set(c,n);}
 const map                      ={},missing         =[];
 for(const n of sourceJoints){const c=canonicalJointName(n)||n,t=byCanon.get(c);if(t)map[n]=t;else missing.push(n);}
 const core=['Hips','Spine','LeftUpperLeg','LeftLowerLeg','RightUpperLeg','RightLowerLeg','LeftUpperArm','RightUpperArm'];
 const coreMissing=core.filter(c=>!Object.keys(map).some(n=>(canonicalJointName(n)||n)===c));
 return {status:coreMissing.length?'incompatible'         :'retarget'         ,map,missing:[...missing,...coreMissing.map(c=>'core:'+c)]};
}

// ── Signed distance sculpting ───────────────────────────────────────────────
                                                                                                               
                                                                                     
                                                                                                     
function primDist(p     ,x       ,y       ,z       )       {
 if(p.kind==='capsule'){
  const ax=x-p.a[0],ay=y-p.a[1],az=z-p.a[2],bx=p.b[0]-p.a[0],by=p.b[1]-p.a[1],bz=p.b[2]-p.a[2];
  const h=clamp((ax*bx+ay*by+az*bz)/(bx*bx+by*by+bz*bz||1),0,1);
  return Math.hypot(ax-bx*h,ay-by*h,az-bz*h)-mix(p.ra,p.rb,h);
 }
 if(p.kind==='ellipsoid'){
  const qx=(x-p.c[0])/p.r[0],qy=(y-p.c[1])/p.r[1],qz=(z-p.c[2])/p.r[2],k0=Math.hypot(qx,qy,qz);
  const k1=Math.hypot(qx/p.r[0],qy/p.r[1],qz/p.r[2]);return k1>1e-9?k0*(k0-1)/k1:-Math.min(p.r[0],p.r[1],p.r[2]);
 }
 let lx=x-p.c[0],ly=y-p.c[1],lz=z-p.c[2];
 // A rotated box (props only) is evaluated in its own frame.
 if(p.q){const l=quatRotate([-p.q[0],-p.q[1],-p.q[2],p.q[3]],[lx,ly,lz]);lx=l[0];ly=l[1];lz=l[2];}
 const qx=Math.abs(lx)-p.h[0]+p.round,qy=Math.abs(ly)-p.h[1]+p.round,qz=Math.abs(lz)-p.h[2]+p.round;
 return Math.hypot(Math.max(qx,0),Math.max(qy,0),Math.max(qz,0))+Math.min(Math.max(qx,qy,qz),0)-p.round;
}
function primBox(p     ,pad       )                                            {
 if(p.kind==='capsule'){const r=Math.max(p.ra,p.rb)+pad;return [Math.min(p.a[0],p.b[0])-r,Math.min(p.a[1],p.b[1])-r,Math.min(p.a[2],p.b[2])-r,Math.max(p.a[0],p.b[0])+r,Math.max(p.a[1],p.b[1])+r,Math.max(p.a[2],p.b[2])+r];}
 if(p.kind==='box'&&p.q){const r=Math.hypot(p.h[0],p.h[1],p.h[2])+pad;return [p.c[0]-r,p.c[1]-r,p.c[2]-r,p.c[0]+r,p.c[1]+r,p.c[2]+r];}
 const e=p.kind==='ellipsoid'?p.r:p.h;return [p.c[0]-e[0]-pad,p.c[1]-e[1]-pad,p.c[2]-e[2]-pad,p.c[0]+e[0]+pad,p.c[1]+e[1]+pad,p.c[2]+e[2]+pad];
}
const smin=(a       ,b       ,k       )=>{if(k<=0)return Math.min(a,b);const h=clamp(.5+.5*(b-a)/k,0,1);return mix(b,a,h)-k*h*(1-h);};
const smax=(a       ,b       ,k       )=>-smin(-a,-b,k);

/** Polygonize the union of primitives with surface nets, then weight every vertex to joints. */
                         
                                                                                                       
                                                         
                                                                             
             
                                                                               
               
                                                                                                   
                                                                     
 
function sculpt(name       ,prims       ,cell       ,jointCount       ,blend=.05,opts              ={})         {
 const solid=prims.filter(p=>!p.sub),pad=opts.pad??.06;
 const boxes=prims.map(p=>primBox(p,pad));
 const lo     =[Infinity,Infinity,Infinity],hi     =[-Infinity,-Infinity,-Infinity];
 for(let i=0;i<prims.length;i++)if(!prims[i].sub)for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],boxes[i][k]);hi[k]=Math.max(hi[k],boxes[i][k+3]);}
 const nx=Math.ceil((hi[0]-lo[0])/cell)+1,ny=Math.ceil((hi[1]-lo[1])/cell)+1,nz=Math.ceil((hi[2]-lo[2])/cell)+1;
 const field=new Float32Array(nx*ny*nz),idx=(i       ,j       ,k       )=>(k*ny+j)*nx+i;
 // Coarse blocks list the primitives whose box touches them (in original order, so the
 // blend sequence and therefore the bytes are the same as testing every primitive).
 const B=6,bx=Math.ceil(nx/B),by=Math.ceil(ny/B),bz=Math.ceil(nz/B),blocks           =Array.from({length:bx*by*bz},()=>[]);
 for(let i=0;i<prims.length;i++){const b=boxes[i];
  const r0=(v       ,o       )=>Math.max(0,Math.floor((v-lo[o])/cell/B)),r1=(v       ,o       ,n       )=>Math.min(n-1,Math.floor((v-lo[o])/cell/B));
  for(let k=r0(b[2],2);k<=r1(b[5],2,bz);k++)for(let j=r0(b[1],1);j<=r1(b[4],1,by);j++)for(let q=r0(b[0],0);q<=r1(b[3],0,bx);q++)blocks[(k*by+j)*bx+q].push(i);}
 const evalAt=(x       ,y       ,z       ,list         )=>{
  let d=1e3;
  for(const i of list){const p=prims[i],b=boxes[i];
   if(x<b[0]||y<b[1]||z<b[2]||x>b[3]||y>b[4]||z>b[5])continue;
   const v=primDist(p,x,y,z);d=p.sub?smax(d,-v,p.k):smin(d,v,p.k);}
  if(opts.displace&&d<1e2)d=opts.displace(x,y,z,d);
  return opts.floor!==undefined?Math.max(d,opts.floor-y):d;
 };
 for(let k=0;k<nz;k++)for(let j=0;j<ny;j++)for(let i=0;i<nx;i++)
  field[idx(i,j,k)]=evalAt(lo[0]+i*cell,lo[1]+j*cell,lo[2]+k*cell,blocks[(Math.floor(k/B)*by+Math.floor(j/B))*bx+Math.floor(i/B)]);
 // One vertex per sign-changing cell, at the mean of its edge crossings.
 const cellVert=new Int32Array((nx-1)*(ny-1)*(nz-1)).fill(-1),cid=(i       ,j       ,k       )=>(k*(ny-1)+j)*(nx-1)+i;
 const pos         =[],nrm         =[];
 const corner=[[0,0,0],[1,0,0],[0,1,0],[1,1,0],[0,0,1],[1,0,1],[0,1,1],[1,1,1]];
 const edges=[[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
 const grad=(i       ,j       ,k       )     =>{const g=(a       ,b       ,c       )=>field[idx(clamp(a,0,nx-1),clamp(b,0,ny-1),clamp(c,0,nz-1))];
  return [g(i+1,j,k)-g(i-1,j,k),g(i,j+1,k)-g(i,j-1,k),g(i,j,k+1)-g(i,j,k-1)];};
 for(let k=0;k<nz-1;k++)for(let j=0;j<ny-1;j++)for(let i=0;i<nx-1;i++){
  const v=corner.map(([a,b,c])=>field[idx(i+a,j+b,k+c)]);
  let inside=0;for(const x of v)if(x<0)inside++;
  if(inside===0||inside===8)continue;
  let sx=0,sy=0,sz=0,n=0;const g     =[0,0,0];
  for(const [e0,e1] of edges){const a=v[e0],b=v[e1];if((a<0)===(b<0))continue;const t=a/(a-b);
   const c0=corner[e0],c1=corner[e1];sx+=c0[0]+(c1[0]-c0[0])*t;sy+=c0[1]+(c1[1]-c0[1])*t;sz+=c0[2]+(c1[2]-c0[2])*t;n++;}
  for(const [a,b,c] of corner){const q=grad(i+a,j+b,k+c);g[0]+=q[0];g[1]+=q[1];g[2]+=q[2];}
  cellVert[cid(i,j,k)]=pos.length/3;
  pos.push(lo[0]+(i+sx/n)*cell,lo[1]+(j+sy/n)*cell,lo[2]+(k+sz/n)*cell);
  const gn=norm(g);nrm.push(gn[0],gn[1],gn[2]);
 }
 // Faces: every grid edge that crosses the surface joins the four cells around it.
 const tris         =[];
 const quad=(a       ,b       ,c       ,d       ,flip        )=>{if(a<0||b<0||c<0||d<0)return;if(flip)tris.push(a,b,c,a,c,d);else tris.push(a,c,b,a,d,c);};
 for(let k=1;k<nz-1;k++)for(let j=1;j<ny-1;j++)for(let i=0;i<nx-1;i++){const a=field[idx(i,j,k)],b=field[idx(i+1,j,k)];if((a<0)===(b<0))continue;
  quad(cellVert[cid(i,j-1,k-1)],cellVert[cid(i,j,k-1)],cellVert[cid(i,j,k)],cellVert[cid(i,j-1,k)],a<0);}
 for(let k=1;k<nz-1;k++)for(let j=0;j<ny-1;j++)for(let i=1;i<nx-1;i++){const a=field[idx(i,j,k)],b=field[idx(i,j+1,k)];if((a<0)===(b<0))continue;
  quad(cellVert[cid(i-1,j,k-1)],cellVert[cid(i-1,j,k)],cellVert[cid(i,j,k)],cellVert[cid(i,j,k-1)],a<0);}
 for(let k=0;k<nz-1;k++)for(let j=1;j<ny-1;j++)for(let i=1;i<nx-1;i++){const a=field[idx(i,j,k)],b=field[idx(i,j,k+1)];if((a<0)===(b<0))continue;
  quad(cellVert[cid(i-1,j-1,k)],cellVert[cid(i,j-1,k)],cellVert[cid(i,j,k)],cellVert[cid(i-1,j,k)],a<0);}
 // Material and skin from the same field: nearest solid primitive decides the material;
 // every primitive within the blend band contributes weight to its joint (top four kept).
 const count=pos.length/3,joints=new Uint16Array(count*4),weights=new Float32Array(count*4),material=new Uint8Array(count);
 const acc=new Float32Array(jointCount);
 for(let v=0;v<count;v++){
  const x=pos[v*3],y=pos[v*3+1],z=pos[v*3+2];acc.fill(0);let best=Infinity,bestMat=0;
  // Only primitives whose padded box holds the vertex can be nearest or inside the blend band
  // (pad >= blend for the humanoid), in their original order.
  const bi=clamp(Math.floor((x-lo[0])/cell/B),0,bx-1),bj=clamp(Math.floor((y-lo[1])/cell/B),0,by-1),bk=clamp(Math.floor((z-lo[2])/cell/B),0,bz-1);
  const near=blocks[(bk*by+bj)*bx+bi].filter(i=>!prims[i].sub),ds         =[];
  for(const i of near){const d=primDist(prims[i],x,y,z);ds.push(d);if(d<best){best=d;bestMat=prims[i].material;}}
  for(let n=0;n<near.length;n++){const t=1-(ds[n]-best)/blend;if(t>0)acc[prims[near[n]].joint]+=t*t;}
  material[v]=bestMat;
  const order=[...acc.keys()].filter(j=>acc[j]>0).sort((a,b)=>acc[b]-acc[a]).slice(0,4);
  let total=0;for(const j of order)total+=acc[j];
  order.forEach((j,s)=>{joints[v*4+s]=j;weights[v*4+s]=acc[j]/total;});
 }
 const byMat=new Map                 ();
 for(let t=0;t<tris.length;t+=3){const m=[material[tris[t]],material[tris[t+1]],material[tris[t+2]]];
  const mat=m[1]===m[2]?m[1]:m[0];if(!byMat.has(mat))byMat.set(mat,[]);byMat.get(mat) .push(tris[t],tris[t+1],tris[t+2]);}
 const part         ={name,positions:new Float32Array(pos),normals:new Float32Array(nrm),joints,weights,
  groups:[...byMat.entries()].sort((a,b)=>a[0]-b[0]).map(([m,list])=>({material:m,indices:new Uint32Array(list)}))};
 if(opts.colorize){const colors=new Float32Array(count*3);
  for(let v=0;v<count;v++){const c=opts.colorize(pos[v*3],pos[v*3+1],pos[v*3+2],[nrm[v*3],nrm[v*3+1],nrm[v*3+2]],material[v]);
   colors[v*3]=clamp(c[0],0,1);colors[v*3+1]=clamp(c[1],0,1);colors[v*3+2]=clamp(c[2],0,1);}
  part.colors=colors;}
 return part;
}

// ── Hard-surface parts (exact geometry, rigid to one joint) ─────────────────
class Builder{pos         =[];nrm         =[];idx         =[];
 /** Flat-shaded convex polygon fan, wound to face away from `inside` (a point within the solid). */
 face(points       ,inside      ){let pts=points,n=norm(cross(sub(pts[1],pts[0]),sub(pts[2],pts[0])));
  if(inside){const c=scl(pts.reduce((m,p)=>add(m,p),[0,0,0]        ),1/pts.length);if(dot(n,sub(c,inside))<0){pts=[...pts].reverse();n=scl(n,-1);}}
  const base=this.pos.length/3;
  for(const p of pts){this.pos.push(...p);this.nrm.push(...n);}for(let i=1;i<pts.length-1;i++)this.idx.push(base,base+i,base+i+1);}
 /** Convex prism between two rings of points (same count), optionally capped; always outward. */
 loft(a       ,b       ,caps=true){const inside=scl([...a,...b].reduce((m,p)=>add(m,p),[0,0,0]        ),1/(a.length+b.length));
  for(let i=0;i<a.length;i++){const j=(i+1)%a.length;this.face([a[i],a[j],b[j],b[i]],inside);}
  if(caps){this.face(a,inside);this.face(b,inside);}}
 part(name       ,joint       ,material       )         {const count=this.pos.length/3,joints=new Uint16Array(count*4),weights=new Float32Array(count*4);
  for(let v=0;v<count;v++){joints[v*4]=joint;weights[v*4]=1;}
  return {name,positions:new Float32Array(this.pos),normals:new Float32Array(this.nrm),joints,weights,groups:[{material,indices:new Uint32Array(this.idx)}]};}
}
const cross=(a     ,b     )     =>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const ring=(c     ,rx       ,ry       ,n       ,axis        ='z')       =>Array.from({length:n},(_,i)=>{const a=i/n*Math.PI*2;
 return axis==='z'?[c[0]+Math.cos(a)*rx,c[1]+Math.sin(a)*ry,c[2]]:[c[0]+Math.cos(a)*rx,c[1],c[2]+Math.sin(a)*ry];});

/** A sword in the hand's frame: grip along +Z (forward), centred at the palm. */
function swordParts(hand     ,handJoint       ,mats                                       ,great=false)           {
 const L=great?1.15:.82,W=great?.07:.055,T=.012,b=new Builder(),g=new Builder();
 // Diamond cross-section: sharp edges up and down, flat faces to the sides.
 const at=(z       ,w       ,t       )       =>[[hand[0],hand[1]+w,hand[2]+z],[hand[0]+t,hand[1],hand[2]+z],[hand[0],hand[1]-w,hand[2]+z],[hand[0]-t,hand[1],hand[2]+z]];
 const base=.11,ridge=at(base,W,T),mid=at(base+L*.72,W*.92,T*.9),tipStart=at(base+L*.9,W*.6,T*.7);
 b.loft(ridge,mid,false);b.loft(mid,tipStart,false);
 const tip     =[hand[0],hand[1],hand[2]+base+L],inside     =[hand[0],hand[1],hand[2]+base+L*.5];
 for(let i=0;i<4;i++)b.face([tipStart[i],tipStart[(i+1)%4],tip],inside);b.face(ridge,inside);
 // Guard, grip and pommel.
 g.loft(ring([hand[0],hand[1],hand[2]-.09],.018,.018,8),ring([hand[0],hand[1],hand[2]+.085],.016,.016,8));
 const t=new Builder(),gw=great?.17:.13;
 t.loft([[hand[0]-.016,hand[1]-gw,hand[2]+.085],[hand[0]+.016,hand[1]-gw,hand[2]+.085],[hand[0]+.016,hand[1]+gw,hand[2]+.085],[hand[0]-.016,hand[1]+gw,hand[2]+.085]],
  [[hand[0]-.016,hand[1]-gw,hand[2]+.115],[hand[0]+.016,hand[1]-gw,hand[2]+.115],[hand[0]+.016,hand[1]+gw,hand[2]+.115],[hand[0]-.016,hand[1]+gw,hand[2]+.115]]);
 t.loft(ring([hand[0],hand[1],hand[2]-.125],.03,.03,8),ring([hand[0],hand[1],hand[2]-.09],.026,.026,8));
 return [b.part('Sword blade',handJoint,mats.blade),g.part('Sword grip',handJoint,mats.grip),t.part('Sword guard',handJoint,mats.trim)];
}
/** A bearded axe: haft along +Z from the palm, the bit pointing up. */
function axeParts(hand     ,handJoint       ,mats                                       )           {
 const L=.62,h=new Builder(),bit=new Builder(),band=new Builder();
 h.loft(ring([hand[0],hand[1],hand[2]-.14],.017,.017,8),ring([hand[0],hand[1],hand[2]+L+.05],.016,.016,8));
 const shape                  =[[L-.05,.012],[L+.035,.012],[L+.1,.19],[L+.03,.235],[L-.13,.205]];
 const side=(dx       ,shrink=1)       =>shape.map(([z,yy])=>[hand[0]+dx,hand[1]+yy*shrink,hand[2]+z]);
 bit.loft(side(-.011),side(.011));
 const spike       =[[hand[0],hand[1]-.012,hand[2]+L-.03],[hand[0],hand[1]-.012,hand[2]+L+.02],[hand[0],hand[1]-.08,hand[2]+L-.005]];
 bit.loft(spike.map(p=>[p[0]-.008,p[1],p[2]]        ),spike.map(p=>[p[0]+.008,p[1],p[2]]        ));
 band.loft(ring([hand[0],hand[1],hand[2]+L-.07],.022,.022,8),ring([hand[0],hand[1],hand[2]+L+.045],.022,.022,8));
 return [bit.part('Axe head',handJoint,mats.blade),h.part('Axe haft',handJoint,mats.grip),band.part('Axe collar',handJoint,mats.trim)];
}
/** A kite shield strapped to the forearm, facing outward (+X for the left arm). */
function shieldParts(center     ,joint       ,mats                         ,side       )           {
 const shape                  =[[0,.36],[.2,.3],[.26,.12],[.22,-.12],[.12,-.3],[0,-.44],[-.12,-.3],[-.22,-.12],[-.26,.12],[-.2,.3]];
 const front=new Builder(),rim=new Builder();
 const ringAt=(dx       ,s       )       =>shape.map(([zz,yy])=>[center[0]+dx*side,center[1]+yy*s,center[2]+zz*s]);
 const back=ringAt(0,1),face=ringAt(.035,.96),boss=ringAt(.05,.3);
 const inner     =[center[0]-.2*side,center[1],center[2]];
 front.loft(face,boss,false);front.face(boss,inner);
 rim.loft(back,face,false);rim.face(back,[center[0]+.3*side,center[1],center[2]]);
 return [front.part('Shield face',joint,mats.face),rim.part('Shield rim',joint,mats.rim)];
}

// ── Materials and palettes ──────────────────────────────────────────────────
function hex(color                 ,fallback                       )                       {
 const m=/^#?([0-9a-f]{6})$/i.exec(String(color||''));if(!m)return fallback;const n=parseInt(m[1],16);
 // sRGB to linear for glTF baseColorFactor.
 return [(n>>16)&255,(n>>8)&255,n&255].map(c=>Math.pow(c/255,2.2))                          ;
}
const M={skin:0,cloth:1,leather:2,armor:3,trim:4,blade:5,grip:6,shield:7,glow:8};

// ── Humanoid body recipe ────────────────────────────────────────────────────
function humanoidBody(rig           ,recipe            ,random           )       {
 const J=(n       )=>rig.joints.findIndex(j=>j.name===n),H=(n       )=>rig.joints[J(n)].head;
 const arche=recipe.archetype||'knight',s=(recipe.height||1.8)/1.8,b=(recipe.build||1)*(arche==='brute'?1.18:arche==='ranger'?.93:1),v=()=>.94+random()*.12;
 const limb=arche==='brute'?M.skin:M.cloth,torso=arche==='brute'?M.skin:M.cloth,legs=arche==='brute'?M.leather:M.cloth;
 const armored=arche==='knight'||arche==='warden',P       =[];
 const cap=(a     ,c     ,ra       ,rb       ,joint       ,material       ,k=.03)     =>({kind:'capsule',a,b:c,ra:ra*s,rb:rb*s,joint:J(joint),material,k:k*s});
 const ell=(c     ,r     ,joint       ,material       ,k=.03)     =>({kind:'ellipsoid',c,r:scl(r,s),joint:J(joint),material,k:k*s});
 const box=(c     ,h     ,round       ,joint       ,material       ,k=.012,sub=false)     =>({kind:'box',c,h:scl(h,s),round:round*s,joint:J(joint),material,k:k*s,sub});
 const y=(n       )=>n*s;
 // Core body.
 P.push(ell([0,y(.97),0],[.17*b,.12,.115],'Hips',M.cloth));
 P.push(cap([0,y(1.0),0],[0,y(1.22),y(.005)],.135*b,.14*b,'Spine',torso));
 P.push(ell([0,y(1.33),y(.005)],[.2*b*v(),.15,.125],'Chest',torso));
 P.push(cap(H('Neck'),add(H('Neck'),[0,y(.11),y(.01)]),.052,.048,'Neck',M.skin,.02));
 P.push(ell([0,y(1.705),y(.012)],[.093,.112,.104],'Head',M.skin,.02));
 P.push(ell([0,y(1.66),y(.07)],[.05,.045,.05],'Head',M.skin,.02));
 for(const side of ['Left','Right']){
  const m=side==='Left'?1:-1,ua=H(side+'UpperArm'),el=H(side+'LowerArm'),wr=H(side+'Hand'),dir=norm(sub(wr,el));
  P.push(ell(add(H(side+'Shoulder'),[m*y(.08),y(-.01),0]),[.075*b,.06,.07],side+'Shoulder',M.cloth,.04));
  P.push(cap(ua,el,.058*b,.046*b,side+'UpperArm',limb));
  P.push(cap(el,wr,.045*b,.034,side+'LowerArm',limb));
  if(!armored)P.push(cap(add(el,scl(dir,y(.07))),add(wr,scl(dir,y(-.01))),.043*b,.037,side+'LowerArm',M.leather,.006));
  P.push(ell(add(wr,scl(dir,y(.05))),[.032,.05,.024],side+'Hand',M.leather,.02));
  const hip=H(side+'UpperLeg'),knee=H(side+'LowerLeg'),ank=H(side+'Foot'),toe=H(side+'Toes');
  P.push(cap(add(hip,[0,y(-.02),0]),knee,.088*b,.062*b,side+'UpperLeg',legs,.04));
  P.push(cap(knee,ank,.058*b,.04,side+'LowerLeg',legs));
  P.push(box([ank[0],y(.05),ank[2]+y(.035)],[.048,.05,.1],.025,side+'Foot',M.leather,.02));
  P.push(box([toe[0],y(.03),toe[2]],[.046,.03,.045],.022,side+'Toes',M.leather,.02));
  if(armored){
   // Plate over the arm, pauldron, vambrace, cuisse, greave, sabaton.
   P.push(ell(add(H(side+'Shoulder'),[m*y(.11),y(.02),0]),[.1*b,.075,.095],side+'Shoulder',M.armor,.008));
   P.push(ell(add(H(side+'Shoulder'),[m*y(.12),y(.055),0]),[.09*b,.03,.085],side+'Shoulder',M.trim,.006));
   P.push(cap(add(el,scl(dir,y(.04))),add(wr,scl(dir,y(-.02))),.052,.044,side+'LowerArm',M.armor,.006));
   P.push(cap(add(ua,scl(norm(sub(el,ua)),y(.07))),add(el,scl(norm(sub(el,ua)),y(-.03))),.064*b,.052*b,side+'UpperArm',M.armor,.006));
   P.push(ell(el,[.05,.05,.05],side+'LowerArm',M.trim,.006));
   P.push(ell(add(wr,scl(dir,y(.055))),[.04,.058,.032],side+'Hand',M.armor,.006));
   P.push(cap(add(hip,[0,y(-.08),y(.01)]),add(knee,[0,y(.05),y(.01)]),.098*b,.074*b,side+'UpperLeg',M.armor,.006));
   P.push(ell(add(knee,[0,0,y(.045)]),[.05,.055,.04],side+'LowerLeg',M.trim,.006));
   P.push(cap(add(knee,[0,y(-.07),y(.005)]),add(ank,[0,y(.06),0]),.066,.05,side+'LowerLeg',M.armor,.006));
   P.push(box([ank[0],y(.055),ank[2]+y(.05)],[.054,.045,.11],.03,side+'Foot',M.armor,.006));
  }
 }
 for(const side of ['MidLeft','MidRight']){
  if(J(side+'Hand')<0)continue;
  const m=side==='MidLeft'?1:-1,ua=H(side+'UpperArm'),el=H(side+'LowerArm'),wr=H(side+'Hand'),dir=norm(sub(wr,el));
  P.push(ell(add(H(side+'Shoulder'),[m*y(.07),y(-.01),y(.02)]),[.07*b,.055,.065],side+'Shoulder',M.cloth,.04));
  P.push(cap(ua,el,.052*b,.042*b,side+'UpperArm',limb));
  P.push(cap(el,wr,.04*b,.032,side+'LowerArm',limb));
  P.push(ell(add(wr,scl(dir,y(.05))),[.03,.046,.022],side+'Hand',M.leather,.02));
  if(armored){
   P.push(ell(add(H(side+'Shoulder'),[m*y(.1),y(.02),y(.02)]),[.09*b,.07,.085],side+'Shoulder',M.armor,.008));
   P.push(cap(add(ua,scl(norm(sub(el,ua)),y(.06))),add(el,scl(norm(sub(el,ua)),y(-.03))),.058*b,.048*b,side+'UpperArm',M.armor,.006));
   P.push(cap(add(el,scl(dir,y(.04))),add(wr,scl(dir,y(-.02))),.048,.04,side+'LowerArm',M.armor,.006));
  }
 }
 if(armored){
  // Breastplate with a ridge, fauld, belt, gorget and a helm with a visor slit.
  P.push(ell([0,y(1.31),y(.03)],[.22*b,.17,.15],'Chest',M.armor,.006));
  P.push(box([0,y(1.31),y(.17)],[.012,.13,.02],.01,'Chest',M.trim,.01));
  P.push(cap([0,y(1.1),0],[0,y(1.17),0],.155*b,.16*b,'Spine',M.armor,.006));
  P.push(box([0,y(1.02),0],[.17*b,.03,.13],.02,'Hips',M.leather,.006));
  P.push(box([0,y(1.02),y(.135)],[.03,.028,.012],.006,'Hips',M.trim,.004));
  P.push(cap([0,y(1.49),0],[0,y(1.53),0],.085,.075,'Neck',M.armor,.006));
  P.push(ell([0,y(1.72),y(.008)],[.112,.13,.122],'Head',M.armor,.006));
  P.push(box([0,y(1.7),y(.12)],[.075,.011,.05],.005,'Head',M.armor,.004,true));
  if(arche==='knight')P.push(box([0,y(1.82),0],[.012,.03,.115],.008,'Head',M.trim,.01));
  else{
   // Warden: an open hood over the helm and a cape hanging from the shoulders.
   P.push(ell([0,y(1.74),y(-.03)],[.13,.12,.13],'Head',M.cloth,.02));
   P.push(box([0,y(1.08),y(-.17)],[.2*b,.34,.014],.012,'Chest',M.cloth,.01));
  }
  // Tabard hanging front and back from the belt, in the cloth colour.
  P.push(box([0,y(.82),y(.115)],[.1*b,.17,.012],.01,'Hips',M.cloth,.008));
  P.push(box([0,y(.82),y(-.115)],[.11*b,.17,.012],.01,'Hips',M.cloth,.008));
 }else{
  P.push(box([0,y(1.02),0],[.16*b,.028,.125],.02,'Hips',M.leather,.008));
  if(arche==='brute'){
   // Bare-armed bruiser: crossed leather straps, one heavy pauldron, a topknot.
   P.push(cap([y(.16)*b,y(1.45),y(.115)],[y(-.14)*b,y(1.1),y(.15)],.024,.024,'Chest',M.leather,.004));
   P.push(cap([y(.16)*b,y(1.45),y(-.115)],[y(-.14)*b,y(1.1),y(-.14)],.024,.024,'Chest',M.leather,.004));
   P.push(ell([0,y(.92),0],[.2*b,.13,.155],'Hips',M.cloth,.01));
   P.push(ell(add(H('LeftShoulder'),[y(.11),y(.03),0]),[.11*b,.08,.1],'LeftShoulder',M.armor,.008));
   P.push(ell([0,y(1.83),y(-.05)],[.035,.045,.035],'Head',M.leather,.02));
  }else{
   // Ranger: hood, leather jerkin and a quiver on the back.
   P.push(ell([0,y(1.74),y(-.01)],[.11,.1,.115],'Head',M.cloth,.03));
   P.push(ell([0,y(1.31),y(.008)],[.22*b,.175,.142],'Chest',M.leather,.006));
   P.push(cap([y(-.08),y(1.08),y(-.16)],[y(.1),y(1.5),y(-.17)],.045,.05,'Chest',M.leather,.006));
   P.push(cap([y(.09),y(1.48),y(-.17)],[y(.11),y(1.56),y(-.17)],.04,.04,'Chest',M.trim,.004));
  }
 }
 return P;
}

// ── Motion library: 14 humanoid clips ───────────────────────────────────────
                                              
/** Two-bone leg IK in the sagittal plane: hip joint to ankle target. Returns X rotations. */
function legIK(rig           ,side       ,hipsOffset     ,ankle     ){
 const J=(n       )=>rig.joints.find(j=>j.name===n) .head;
 const hip=add(J(side+'UpperLeg'),hipsOffset),L1=len(sub(J(side+'LowerLeg'),J(side+'UpperLeg'))),L2=len(sub(J(side+'Foot'),J(side+'LowerLeg')));
 const dy=ankle[1]-hip[1],dz=ankle[2]-hip[2],d=clamp(Math.hypot(dy,dz),.05,L1+L2-1e-4);
 const a=Math.atan2(dz,-dy),b0=Math.acos(clamp((L1*L1+d*d-L2*L2)/(2*L1*d),-1,1));
 const knee=Math.PI-Math.acos(clamp((L1*L1+L2*L2-d*d)/(2*L1*L2),-1,1));
 const thigh=-(a+b0);
 return {thigh,knee,foot:-(thigh+knee)};
}
function gait(rig           ,phase       ,{stride,duty,lift,bob,lean,arm,elbow}                                                                                       ,s       )     {
 const rot                    ={};const ankleRest=rig.joints.find(j=>j.name==='LeftFoot') .head[1];
 const flight=duty<.5;
 const hipsY=-bob*s*(flight?Math.abs(Math.sin(phase*Math.PI*2)):(.5+.5*Math.cos(phase*Math.PI*4)))-(flight?.04*s:.012*s);
 const hips     =[0,hipsY,0];
 for(const [side,offset] of [['Left',0],['Right',.5]]                     ){
  const p=(phase+offset)%1;let z       ,yy       ,toe=0;
  if(p<duty){const t=p/duty;z=stride*s*(.5-t);yy=0;toe=t>.7?-(t-.7)*1.2:0;}
  else{const t=(p-duty)/(1-duty);z=stride*s*(-.5+smooth(t));yy=lift*s*Math.sin(Math.PI*t);toe=t<.3?.3:0;}
  const ankle     =[0,ankleRest+yy,z+.0];
  const ik=legIK(rig,side,hips,[rig.joints.find(j=>j.name===side+'UpperLeg') .head[0],ankle[1],ankle[2]]);
  rot[side+'UpperLeg']=[ik.thigh,0,0];rot[side+'LowerLeg']=[ik.knee,0,0];rot[side+'Foot']=[ik.foot+toe*.5,0,0];rot[side+'Toes']=[-toe,0,0];
  const swing=Math.sin((p)*Math.PI*2),m=side==='Left'?1:-1;
  rot[side+'UpperArm']=[arm*swing,0,m*.12];rot[side+'LowerArm']=[-elbow-Math.max(0,swing)*elbow*.6,0,0];
 }
 rot.Spine=[lean,Math.sin(phase*Math.PI*2)*.08,0];rot.Chest=[lean*.4,-Math.sin(phase*Math.PI*2)*.1,0];
 rot.Head=[-lean*1.1,Math.sin(phase*Math.PI*2)*.04,0];rot.Hips=[0,-Math.sin(phase*Math.PI*2)*.07,0];
 return {rot,hips};
}
const lerpPose=(a     ,b     ,t       )     =>{const rot                    ={};
 for(const k of new Set([...Object.keys(a.rot),...Object.keys(b.rot)])){const x=a.rot[k]||[0,0,0],y=b.rot[k]||[0,0,0];rot[k]=[mix(x[0],y[0],t),mix(x[1],y[1],t),mix(x[2],y[2],t)];}
 return {rot,hips:[mix(a.hips[0],b.hips[0],t),mix(a.hips[1],b.hips[1],t),mix(a.hips[2],b.hips[2],t)]};};
/** Keyframed pose sequence: [time, pose] pairs, eased. */
function keyed(keys                )                 {return t=>{
 if(t<=keys[0][0])return keys[0][1];
 for(let i=1;i<keys.length;i++)if(t<=keys[i][0]){const [t0,a]=keys[i-1],[t1,b]=keys[i];return lerpPose(a,b,smooth((t-t0)/(t1-t0)));}
 return keys[keys.length-1][1];};}
const P=(rot                    ,hips     =[0,0,0])     =>({rot,hips});
/** Mirror a left-side pose to the right (X stays, Y and Z flip). */
const both=(name       ,r     )                    =>({['Left'+name]:r,['Right'+name]:[r[0],-r[1],-r[2]]});

function humanoidClips(rig           ,s       ,crouchK                     )                    {
 const fps=30,out                    =[];
 const make=(name       ,duration       ,loop        ,fn                 ,meta                                                   ={})=>{
  const n=Math.max(2,Math.round(duration*fps)+1),times=new Float32Array(n);
  const tracks=rig.joints.map((_,j)=>({joint:j,rotations:new Float32Array(n*4)})),hips=new Float32Array(n*3);
  for(let f=0;f<n;f++){const t=f/(n-1)*duration;times[f]=t;const pose=fn(loop?(t/duration)%1:t);
   rig.joints.forEach((jt,j)=>{const e=pose.rot[jt.name]||[0,0,0],q=quatFromEuler(e[0],e[1],e[2]);tracks[j].rotations.set(q,f*4);});
   hips.set(pose.hips,f*3);}
  if(loop){/* exact loop seam */for(const tr of tracks)tr.rotations.set(tr.rotations.subarray(0,4),(n-1)*4);hips.set(hips.subarray(0,3),(n-1)*3);}
  out.push({name,duration,fps,loop,times,tracks,hips,speed:meta.speed||0,events:meta.events||[],tags:meta.tags||[]});
 };
 const idle=(t       )     =>{const b=Math.sin(t*Math.PI*2);return P({Spine:[.02+b*.015,0,0],Chest:[b*.02,0,0],Head:[-.03-b*.01,Math.sin(t*Math.PI*2)*.05,0],
  ...both('UpperArm',[.05+b*.02,0,.1]),...both('LowerArm',[-.25,0,0]),...legsBent(.06)},[0,-.012*s+b*.004*s,0]);};
 const legsBent=(k       )=>({...both('UpperLeg',[-k,0,0]),...both('LowerLeg',[k*2,0,0]),...both('Foot',[-k,0,0])});
 // Locomotion: design speed = stride / (duty * period) for the planted foot.
 const loco=(name       ,period       ,o                                                                                       )=>
  make(name,period,true,t=>gait(rig,t,o,s),{speed:o.stride*s/(o.duty*period),events:[{name:'footstep',time:0},{name:'footstep',time:period/2}],tags:['locomotion']});
 make('Idle',2.4,true,idle,{tags:['idle']});
 loco('Walk',1.0,{stride:.68,duty:.6,lift:.1,bob:.025,lean:.04,arm:.35,elbow:.25});
 loco('Run',.68,{stride:.92,duty:.4,lift:.2,bob:.05,lean:.14,arm:.7,elbow:1.1});
 loco('Sprint',.58,{stride:1.12,duty:.34,lift:.26,bob:.06,lean:.24,arm:.95,elbow:1.35});
 const crouch=crouchK(.32),tuck=P({...both('UpperLeg',[-1.0,0,.05]),...both('LowerLeg',[1.5,0,0]),...both('Foot',[-.4,0,0]),...both('UpperArm',[-.4,0,.5]),...both('LowerArm',[-.9,0,0]),Spine:[.1,0,0]},[0,.0,0]);
 make('Jump',.42,false,keyed([[0,crouch],[.18,P({...both('UpperLeg',[.15,0,0]),...both('LowerLeg',[.05,0,0]),...both('Foot',[.5,0,0]),...both('UpperArm',[-.9,0,.3]),...both('LowerArm',[-.4,0,0]),Spine:[-.05,0,0]},[0,.06*s,0])],[.42,tuck]]),{events:[{name:'takeoff',time:.16}],tags:['air']});
 make('Fall',.8,true,t=>lerpPose(tuck,P({...both('UpperLeg',[-.5,0,.1]),...both('LowerLeg',[.8,0,0]),...both('UpperArm',[-.2,0,1.0+Math.sin(t*Math.PI*2)*.15]),...both('LowerArm',[-.5,0,0])}),.5+.5*Math.sin(t*Math.PI*2)),{tags:['air']});
 make('Land',.4,false,keyed([[0,crouchK(.42)],[.4,crouchK(.06)]]),{events:[{name:'land',time:0}],tags:['air']});
 // Combat: right-handed sword, shield on the left arm.
 const guard=P({...both('UpperLeg',[-.18,0,.06]),...both('LowerLeg',[.36,0,0]),...both('Foot',[-.18,0,0]),LeftUpperArm:[-.7,0,.35],LeftLowerArm:[-1.2,0,0],RightUpperArm:[-.35,0,-.25],RightLowerArm:[-.9,0,0],RightHand:[.3,0,0],Spine:[.06,.1,0]},[0,-.04*s,0]);
 const windup=P({...guard.rot,Chest:[-.05,.55,0],Spine:[.0,.25,0],RightUpperArm:[-.2,.3,-1.9],RightLowerArm:[-1.3,0,0],RightHand:[.6,0,0]},[0,-.05*s,0]);
 const slash=P({...guard.rot,Chest:[.12,-.65,0],Spine:[.1,-.3,0],RightUpperArm:[-1.35,-.2,-.35],RightLowerArm:[-.15,0,0],RightHand:[-.3,0,0],LeftUpperArm:[-.3,0,.6]},[0,-.07*s,.04*s]);
 make('Attack',.62,false,keyed([[0,guard],[.18,windup],[.3,slash],[.62,guard]]),{events:[{name:'hit',time:.26}],tags:['combat']});
 const over=P({...guard.rot,Spine:[-.25,0,0],Chest:[-.2,0,0],...both('UpperArm',[-2.6,0,.2]),...both('LowerArm',[-.6,0,0]),RightHand:[.5,0,0]},[0,.0,-.02*s]);
 const slam=P({...guard.rot,Spine:[.45,0,0],Chest:[.35,0,0],...both('UpperArm',[-.9,0,.1]),...both('LowerArm',[-.1,0,0]),RightHand:[-.4,0,0],...both('UpperLeg',[-.6,0,.08]),...both('LowerLeg',[1.0,0,0]),...both('Foot',[-.4,0,0])},[0,-.2*s,.08*s]);
 make('HeavyAttack',1.1,false,keyed([[0,guard],[.4,over],[.58,slam],[.8,slam],[1.1,guard]]),{events:[{name:'hit',time:.56}],tags:['combat']});
 const block=P({...guard.rot,LeftUpperArm:[-1.25,.2,.25],LeftLowerArm:[-1.45,0,0],LeftHand:[0,0,0],Spine:[.12,.25,0],Chest:[.05,.15,0]},[0,-.07*s,0]);
 make('Block',1.2,true,t=>lerpPose(block,P({...block.rot,Spine:[.14,.25,0]},[0,-.075*s,0]),.5+.5*Math.sin(t*Math.PI*2)),{tags:['combat']});
 // Dodge: a full forward roll over the hips.
 make('Dodge',.62,false,t=>{const k=clamp(t/.62,0,1),r=-Math.PI*2*smooth(k),tk=Math.sin(Math.PI*k);
  const pose=lerpPose(guard,tuck,clamp(tk*1.6,0,1));pose.rot.Hips=[r,0,0];pose.hips=[0,-.45*s*tk,0];return pose;},{events:[{name:'iframes-start',time:.04},{name:'iframes-end',time:.42}],tags:['combat','evade']});
 make('Hit',.42,false,keyed([[0,guard],[.08,P({...guard.rot,Spine:[-.3,.15,0],Chest:[-.25,.1,.08],Head:[-.35,.2,0],RightUpperArm:[-.1,0,-.6],LeftUpperArm:[-.2,0,.7]},[0,-.03*s,-.06*s])],[.42,guard]]),{tags:['reaction']});
 make('Death',1.4,false,keyed([[0,guard],[.25,P({...guard.rot,Spine:[-.3,0,0],Chest:[-.3,0,0],Head:[-.4,0,0],...both('UpperLeg',[-.4,0,.1]),...both('LowerLeg',[.9,0,0])},[0,-.25*s,-.08*s])],
  [.9,P({Hips:[-1.45,0,.05],Spine:[-.1,0,0],Head:[-.3,.4,0],...both('UpperArm',[-.3,0,1.3]),...both('LowerArm',[-.3,0,0]),...both('UpperLeg',[-.25,0,.15]),...both('LowerLeg',[.5,0,0])},[0,-.84*s,-.3*s])],
  [1.4,P({Hips:[-1.55,0,.05],Head:[-.2,.6,0],...both('UpperArm',[-.2,0,1.4]),...both('LowerArm',[-.2,0,0]),...both('UpperLeg',[-.15,0,.18]),...both('LowerLeg',[.3,0,0])},[0,-.86*s,-.32*s])]]),{events:[{name:'fall',time:.8}],tags:['reaction','final']});
 make('Victory',1.6,true,t=>{const b=.5+.5*Math.sin(t*Math.PI*2);return P({Spine:[-.1,0,0],Chest:[-.15,0,0],Head:[-.25,0,0],RightUpperArm:[0,0,-2.5-b*.2],RightLowerArm:[-.3*b,0,0],RightHand:[.6,0,0],LeftUpperArm:[-.2,0,.3],LeftLowerArm:[-1.3,0,0],...legsBent(.04)},[0,b*.02*s,0]);},{tags:['emote']});
 return out;
}

// ── Forward kinematics (verification and runtime-free inspection) ───────────
/** World positions of all joints for one frame of a clip. */
export function poseWorld(rig           ,clip                  ,frame       )       {
 const world       =[],wq       =[];
 rig.joints.forEach((j,i)=>{
  const r=clip.tracks[i].rotations,q     =[r[frame*4],r[frame*4+1],r[frame*4+2],r[frame*4+3]];
  if(j.parent<0){wq[i]=q;world[i]=add(j.head,[clip.hips[frame*3],clip.hips[frame*3+1],clip.hips[frame*3+2]]);return;}
  const p=rig.joints[j.parent],local=sub(j.head,p.head);world[i]=add(world[j.parent],quatRotate(wq[j.parent],local));wq[i]=quatMul(wq[j.parent],q);
 });
 return world;
}
/** Foot slide of a locomotion clip: how far a planted foot moves relative to the ground (m/s).
 * The game moves the root at clip.speed; a planted foot should move backward at that speed. */
export function footSlide(rig           ,clip                  ){
 if(!clip.speed)return {measured:false,maxSlide:0,meanSlide:0};
 const feet=rig.feet.map(n=>rig.joints.findIndex(j=>j.name===n)),n=clip.times.length,dt=clip.times[1]-clip.times[0];
 const frames=Array.from({length:n},(_,f)=>poseWorld(rig,clip,f));
 let max=0,sum=0,count=0;
 for(const foot of feet){
  const ground=Math.min(...frames.map(w=>w[foot][1]));
  for(let f=1;f<n;f++){const a=frames[f-1][foot],b=frames[f][foot];
   if(a[1]>ground+.012||b[1]>ground+.012)continue;
   const slide=Math.abs((b[2]-a[2])/dt+clip.speed);max=Math.max(max,slide);sum+=slide;count++;}
 }
 return {measured:count>0,maxSlide:Math.round(max*1000)/1000,meanSlide:count?Math.round(sum/count*1000)/1000:0,plantedFrames:count};
}

// ── Build an asset from a recipe ────────────────────────────────────────────
export function buildAsset(input            )             {
 if(input&&input.kind==='prop')return buildProp(input);
 if(input&&(input.kind==='skeleton'||input.kind==='wraith'||input.kind==='horror'))return buildCreature(input);
 if(!input||input.kind!=='humanoid')throw Error('ASSET_FACTORY_KIND_UNSUPPORTED');
 const seed=String(input.seed||'ninja-hero').trim().slice(0,80)||'ninja-hero';
 const random=seededRandom(hashSeed(seed+'|'+FACTORY_VERSION));
 // Recipes can arrive from the network: keep only known fields, enums and #rrggbb colors.
 const pick=                  (v        ,allowed             ,d  )  =>allowed.includes(v     )?v     :d;
 const palette                      ={};
 for(const key of ['armor','cloth','trim','skin','leather','glow'])if(/^#[0-9a-f]{6}$/i.test(String((input.palette       )?.[key]||'')))palette[key]=String((input.palette       )[key]).toLowerCase();
 const recipe={archetype:pick(input.archetype,['knight','ranger','warden','brute']         ,'knight'),height:Number(input.height)||1.8,build:Number(input.build)||1,
  weapon:pick(input.weapon,['sword','greatsword','axe','none']         ,'sword'),shield:input.shield!==false,cell:Number(input.cell)||.017,
  ...(Object.keys(palette).length?{palette}:{}),kind:'humanoid'         ,seed,
  generator:FACTORY_GENERATOR,generatorVersion:FACTORY_VERSION};
 recipe.height=clamp(Number(recipe.height)||1.8,1.2,4.6);recipe.build=clamp(Number(recipe.build)||1,.8,1.4);
 // Keep the sculpt grid bounded when a chat turn doubles a boss: coarser cells above the old 2.6 m cap.
 recipe.cell=clamp((Number(recipe.cell)||.017)*Math.max(1,recipe.height/2.6),.01,.04);
 const arms=input.arms===4?4:2;recipe.arms=arms;
 const rig=humanoidRig(recipe.height,recipe.build,arms),s=recipe.height/1.8,pal=recipe.palette||{};
 const tint=(c                       )=>c.map(x=>clamp(x*(.92+random()*.16),0,1))                          ;
 const materials              =[
  {name:'Skin',color:hex(pal.skin,[.62,.38,.27]),metallic:0,roughness:.62},
  {name:'Cloth',color:tint(hex(pal.cloth,[.16,.022,.02])),metallic:0,roughness:.88},
  {name:'Leather',color:hex(pal.leather,[.2,.11,.055]),metallic:0,roughness:.7},
  {name:'Armor',color:tint(hex(pal.armor,[.42,.44,.47])),metallic:.95,roughness:.3},
  {name:'Trim',color:hex(pal.trim,[.86,.6,.22]),metallic:.95,roughness:.28},
  {name:'Blade',color:[.85,.88,.92],metallic:1,roughness:.16},
  {name:'Grip',color:[.08,.05,.035],metallic:0,roughness:.8},
  {name:'Shield',color:tint(hex(pal.cloth,[.16,.022,.02])),metallic:.25,roughness:.55},
  {name:'Glow',color:hex(pal.glow,[1,.55,.2]),metallic:0,roughness:.4,emissive:hex(pal.glow,[1,.55,.2])}];
 const J=(n       )=>rig.joints.findIndex(j=>j.name===n);
 const parts           =[sculpt('Body',humanoidBody(rig,recipe,random),recipe.cell*s,rig.joints.length)];
 const hand=rig.joints[J('RightHand')].head,handDir=norm(sub(hand,rig.joints[J('RightLowerArm')].head)),palm=add(hand,scl(handDir,.06*s));
 if(recipe.weapon==='sword'||recipe.weapon==='greatsword')parts.push(...swordParts(palm,J('RightHand'),{blade:M.blade,grip:M.grip,trim:M.trim},recipe.weapon==='greatsword'));
 if(recipe.weapon==='axe')parts.push(...axeParts(palm,J('RightHand'),{blade:M.blade,grip:M.grip,trim:M.trim}));
 if(recipe.shield){const el=rig.joints[J('LeftLowerArm')].head,wr=rig.joints[J('LeftHand')].head;
  parts.push(...shieldParts(add(scl(add(el,wr),.5),[.075*s,0,0]),J('LeftLowerArm'),{face:M.shield,rim:M.trim},1));}
 const crouch=(k       )=>P({...both('UpperLeg',[-k*1.1,0,.04]),...both('LowerLeg',[k*2.2,0,0]),...both('Foot',[-k*1.1,0,0]),Spine:[k*.4,0,0],...both('UpperArm',[-.2,0,.3]),...both('LowerArm',[-.6,0,0])},[0,-k*.28*s,0]);
 const clips=humanoidClips(rig,s,crouch);
 const lo     =[Infinity,Infinity,Infinity],hi     =[-Infinity,-Infinity,-Infinity];let vertices=0,triangles=0;
 for(const p of parts){vertices+=p.positions.length/3;for(const g of p.groups)triangles+=g.indices.length/3;
  for(let i=0;i<p.positions.length;i+=3)for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],p.positions[i+k]);hi[k]=Math.max(hi[k],p.positions[i+k]);}}
 return {recipe,rig,materials,parts,clips,stats:{vertices,triangles,bounds:{min:lo,max:hi},height:Math.round((hi[1]-lo[1])*1000)/1000}};
}

// ── Creature kinds: skeleton, wraith, tentacle horror ───────────────────────
// Same sculpt, skin and export pipeline as the humanoid; skeleton and wraith reuse the
// humanoid rig and its 14 clips, the horror has its own rig and motion set.
const quatAxis=(axis     ,angle       )     =>{const a=norm(axis),h=angle/2,sn=Math.sin(h);return [a[0]*sn,a[1]*sn,a[2]*sn,Math.cos(h)];};
                                                                                               
                                                                               
                                                                                                                                     
function primKit(rig           ,s       )    {
 const J=(n       )=>{const i=rig.joints.findIndex(j=>j.name===n);if(i<0)throw Error('ASSET_FACTORY_JOINT_MISSING:'+n);return i;};
 return {
  cap:(a,b,ra,rb,joint,material,k=.02)=>({kind:'capsule',a,b,ra:ra*s,rb:rb*s,joint:J(joint),material,k:k*s}),
  ell:(c,r,joint,material,k=.02,sub=false)=>({kind:'ellipsoid',c,r:scl(r,s),joint:J(joint),material,k:k*s,sub}),
  box:(c,h,round,joint,material,k=.01,sub=false)=>({kind:'box',c,h:scl(h,s),round:round*s,joint:J(joint),material,k:k*s,sub}),
  y:n=>n*s,H:n=>rig.joints[J(n)].head};
}
const lerp3=(a     ,b     ,t       )     =>[mix(a[0],b[0],t),mix(a[1],b[1],t),mix(a[2],b[2],t)];
const CM={bone:0,rust:1,cloth:2,trim:3,blade:4,grip:5,glow:6,spectral:7};

/** A skeleton warrior (or a crowned skeleton king) on the humanoid rig. */
function skeletonBody(rig           ,recipe            ,random           )       {
 const s=(recipe.height||1.8)/1.8,{cap,ell,box,y,H}=primKit(rig,s),king=recipe.variant==='king',P       =[];
 // Skull: cranium, maxilla, jaw, cheekbones; sockets and nose carved out, then the eye glow.
 P.push(ell([0,y(1.715),y(-.005)],[.085,.098,.1],'Head',CM.bone,.025));
 P.push(ell([0,y(1.655),y(.05)],[.058,.046,.055],'Head',CM.bone,.02));
 P.push(box([0,y(1.613),y(.045)],[.046,.016,.042],.014,'Head',CM.bone,.016));
 for(const m of [1,-1])P.push(ell([m*y(.05),y(1.672),y(.058)],[.022,.014,.024],'Head',CM.bone,.012));
 for(const m of [1,-1])P.push(ell([m*y(.033),y(1.695),y(.092)],[.025,.027,.032],'Head',CM.bone,.008,true));
 P.push(ell([0,y(1.66),y(.1)],[.011,.017,.02],'Head',CM.bone,.006,true));
 P.push(box([0,y(1.631),y(.094)],[.042,.0035,.02],.002,'Head',CM.bone,.004,true));
 for(const m of [1,-1])P.push(ell([m*y(.033),y(1.695),y(.074)],[.013,.013,.012],'Head',CM.glow,.002));
 // Neck and spine column: vertebrae as beads behind the ribs.
 for(let i=0;i<3;i++)P.push(ell(lerp3(H('Neck'),add(H('Head'),[0,y(-.02),y(-.02)]),i/2),[.022,.016,.024],'Neck',CM.bone,.012));
 for(let i=0;i<9;i++){const yy=y(.99+i*.058),joint=yy<y(1.06)?'Hips':yy<y(1.26)?'Spine':'Chest';
  P.push(ell([0,yy,y(-.055)],[.03,.019,.03],joint,CM.bone,.014));}
 // Ribcage: six pairs of curved ribs from the spine around to the sternum.
 for(let i=0;i<6;i++){const yy=1.43-i*.045,w=.155-Math.abs(i-2.2)*.01;
  for(const m of [1,-1]){const back     =[m*y(.03),y(yy),y(-.055)],side     =[m*y(w),y(yy-.03),y(.005)],front     =[m*y(.045),y(yy-.075),y(.088)];
   P.push(cap(back,side,.017,.015,'Chest',CM.bone,.012),cap(side,front,.015,.013,'Chest',CM.bone,.012));}}
 P.push(cap([0,y(1.43),y(.098)],[0,y(1.2),y(.094)],.02,.017,'Chest',CM.bone,.012));
 for(const m of [1,-1]){P.push(cap([m*y(.03),y(1.47),y(.07)],[m*y(.18),y(1.475),y(.005)],.016,.016,'Chest',CM.bone,.01));
  P.push(box([m*y(.09),y(1.37),y(-.085)],[.05,.065,.008],.008,'Chest',CM.bone,.008));}
 // Pelvis: iliac wings, sacrum, pubic arch.
 for(const m of [1,-1]){P.push(ell([m*y(.085),y(1.0),y(-.01)],[.07,.065,.034],'Hips',CM.bone,.016));
  P.push(cap([m*y(.065),y(.93),y(.04)],[0,y(.915),y(.055)],.017,.017,'Hips',CM.bone,.01));}
 P.push(ell([0,y(.975),y(-.05)],[.04,.062,.03],'Hips',CM.bone,.014));
 for(const side of ['Left','Right']){
  const m=side==='Left'?1:-1,ua=H(side+'UpperArm'),el=H(side+'LowerArm'),wr=H(side+'Hand'),dir=norm(sub(wr,el));
  // Arm: humerus with knobs, radius and ulna, a bony hand with claw fingers.
  P.push(cap(ua,el,.024,.019,side+'UpperArm',CM.bone,.012),ell(ua,[.036,.036,.036],side+'UpperArm',CM.bone,.012),ell(el,[.028,.026,.028],side+'LowerArm',CM.bone,.01));
  P.push(cap(add(el,[0,0,y(.012)]),add(wr,[0,0,y(.012)]),.014,.012,side+'LowerArm',CM.bone,.008),cap(add(el,[0,0,y(-.012)]),add(wr,[0,0,y(-.01)]),.013,.011,side+'LowerArm',CM.bone,.008));
  P.push(ell(add(wr,scl(dir,y(.035))),[.026,.032,.012],side+'Hand',CM.bone,.01));
  for(const f of [-1,0,1])P.push(cap(add(wr,add(scl(dir,y(.05)),[0,0,f*y(.014)])),add(wr,add(scl(dir,y(.11)),[m*y(.012),0,f*y(.018)])),.0105,.008,side+'Hand',CM.bone,.006));
  // Leg: femur with head and knee, tibia and fibula, a flat bony foot.
  const hip=H(side+'UpperLeg'),knee=H(side+'LowerLeg'),ank=H(side+'Foot'),toe=H(side+'Toes');
  P.push(cap(add(hip,[0,y(-.03),0]),knee,.03,.024,side+'UpperLeg',CM.bone,.012),ell(add(hip,[m*y(.01),y(-.01),0]),[.036,.036,.036],side+'UpperLeg',CM.bone,.012));
  P.push(ell(knee,[.036,.034,.034],side+'LowerLeg',CM.bone,.012));
  P.push(cap(knee,ank,.025,.019,side+'LowerLeg',CM.bone,.01),cap(add(knee,[m*y(.024),y(-.03),y(-.01)]),add(ank,[m*y(.02),y(.03),0]),.011,.01,side+'LowerLeg',CM.bone,.008));
  P.push(box([ank[0],y(.035),ank[2]+y(.04)],[.034,.022,.085],.018,side+'Foot',CM.bone,.012),box([toe[0],y(.018),toe[2]+y(.01)],[.034,.014,.04],.012,side+'Toes',CM.bone,.01));
 }
 for(const side of ['MidLeft','MidRight']){
  if(!rig.joints.some(j=>j.name===side+'Hand'))continue;
  const m=side==='MidLeft'?1:-1,ua=H(side+'UpperArm'),el=H(side+'LowerArm'),wr=H(side+'Hand'),dir=norm(sub(wr,el));
  P.push(cap(ua,el,.022,.018,side+'UpperArm',CM.bone,.012),ell(el,[.026,.024,.026],side+'LowerArm',CM.bone,.01));
  P.push(cap(el,wr,.013,.011,side+'LowerArm',CM.bone,.008));
  P.push(ell(add(wr,scl(dir,y(.035))),[.024,.03,.012],side+'Hand',CM.bone,.01));
 }
 // Gear: a rusted belt with a torn loincloth; warrior: half-helm and one pauldron; king: crown, cape, plates.
 P.push(box([0,y(1.0),y(.0)],[.125,.018,.085],.014,'Hips',CM.rust,.008));
 P.push(box([0,y(.86),y(.075)],[.075,.13,.008],.008,'Hips',CM.cloth,.006),box([0,y(.86),y(-.075)],[.085,.13,.008],.008,'Hips',CM.cloth,.006));
 for(let i=0;i<4;i++)P.push(box([y(-.06+i*.04),y(.72+random()*.03),y(.075)],[.012,.03,.012],.004,'Hips',CM.cloth,.002,true));
 if(!king){
  P.push(ell([0,y(1.772),y(-.012)],[.09,.05,.104],'Head',CM.rust,.006),box([0,y(1.73),y(.1)],[.008,.045,.012],.004,'Head',CM.rust,.004));
  P.push(ell(add(H('LeftShoulder'),[y(.13),y(.03),0]),[.085,.06,.085],'LeftShoulder',CM.rust,.008));
 }else{
  P.push(ell([0,y(1.775),0],[.098,.024,.108],'Head',CM.trim,.006));
  for(let i=0;i<7;i++){const a=i/7*Math.PI*2,c     =[Math.sin(a)*y(.092),y(1.79),Math.cos(a)*y(.1)];
   P.push(cap(c,add(c,[0,y(.07+(i%2)*.03),0]),.013,.004,'Head',CM.trim,.004));}
  P.push(box([0,y(1.0),y(-.14)],[.22,.45,.012],.012,'Chest',CM.cloth,.01));
  for(const m of [1,-1])P.push(ell(add(H(m>0?'LeftShoulder':'RightShoulder'),[m*y(.12),y(.03),0]),[.075,.05,.075],m>0?'LeftShoulder':'RightShoulder',CM.trim,.008));
 }
 return P;
}

/** A hovering wraith: hood with a skull face, bell sleeves, bony claws, a robe that tapers into wisps. */
function wraithBody(rig           ,recipe            ,random           )       {
 const s=(recipe.height||1.8)/1.8,{cap,ell,box,y,H}=primKit(rig,s),P       =[];
 P.push(ell([0,y(1.73),y(-.02)],[.135,.145,.145],'Head',CM.spectral,.02));
 P.push(ell([0,y(1.7),y(.1)],[.078,.098,.08],'Head',CM.spectral,.01,true));
 P.push(ell([0,y(1.69),y(.035)],[.058,.072,.062],'Head',CM.bone,.012));
 for(const m of [1,-1])P.push(ell([m*y(.026),y(1.705),y(.086)],[.016,.012,.01],'Head',CM.glow,.002));
 P.push(ell([0,y(1.4),y(-.01)],[.25,.19,.16],'Chest',CM.spectral,.06),ell([0,y(1.16),0],[.2,.2,.14],'Spine',CM.spectral,.06));
 P.push(ell([0,y(.97),0],[.23,.19,.17],'Hips',CM.spectral,.06));
 for(const side of ['Left','Right']){
  const m=side==='Left'?1:-1,ua=H(side+'UpperArm'),el=H(side+'LowerArm'),wr=H(side+'Hand'),dir=norm(sub(wr,el));
  P.push(cap(ua,el,.065,.075,side+'UpperArm',CM.spectral,.04),cap(el,add(wr,scl(dir,y(-.02))),.08,.115,side+'LowerArm',CM.spectral,.03));
  P.push(ell(add(wr,scl(dir,y(-.02))),[.07,.03,.07],side+'LowerArm',CM.spectral,.01,true));
  for(const f of [-1,0,1])P.push(cap(add(wr,scl(dir,y(.02))),add(wr,add(scl(dir,y(.16)),[m*y(.02),0,f*y(.03)])),.012,.006,side+'Hand',CM.bone,.006));
  // The robe below each hip follows the legs, so walking clips read as a swaying shroud.
  const hip=H(side+'UpperLeg'),knee=H(side+'LowerLeg');
  P.push(cap(add(hip,[m*y(.02),0,0]),add(knee,[m*y(.03),y(.02),y(.01)]),.15,.16,side+'UpperLeg',CM.spectral,.08));
  P.push(cap(add(knee,[m*y(.02),y(.02),0]),[knee[0]*.4,y(.16),y(-.06)],.15,.03,side+'LowerLeg',CM.spectral,.08));
 }
 for(const side of ['MidLeft','MidRight']){
  if(!rig.joints.some(j=>j.name===side+'Hand'))continue;
  const m=side==='MidLeft'?1:-1,ua=H(side+'UpperArm'),el=H(side+'LowerArm'),wr=H(side+'Hand'),dir=norm(sub(wr,el));
  P.push(cap(ua,el,.06,.07,side+'UpperArm',CM.spectral,.04),cap(el,add(wr,scl(dir,y(-.02))),.07,.1,side+'LowerArm',CM.spectral,.03));
 }
 // Torn hem: notches carved out of the robe bottom.
 for(let i=0;i<9;i++){const a=i/9*Math.PI*2+random()*.3;P.push(box([Math.sin(a)*y(.18),y(.34+random()*.06),Math.cos(a)*y(.15)],[.03,.08,.06],.01,'Hips',CM.spectral,.01,true));}
 // Hover: the whole body floats above the ground (the rig stays on it).
 const lift=y(.24);
 return P.map(p=>p.kind==='capsule'?{...p,a:add(p.a,[0,lift,0]),b:add(p.b,[0,lift,0])}:{...p,c:add(p.c,[0,lift,0])});
}

/** The tentacle horror's rig: root, body, sac and radial tentacle chains (+Z is its front). */
export function horrorRig(height=3.4,tentacles=8,segments=5,arms=2)           {
 const s=height/3.4,J                            =[['Root',null,[0,0,0]],['Body','Root',[0,1.25,0]],['Sac','Body',[0,2.15,0]]];
 for(let i=0;i<tentacles;i++){
  const a=(i+.5)/tentacles*Math.PI*2,d     =[Math.sin(a),0,Math.cos(a)];
  for(let k=0;k<segments;k++){
   const reach=.78+k*.62,height=Math.max(.2,.78-k*.26);
   J.push(['Tentacle'+i+'_'+k,k?'Tentacle'+i+'_'+(k-1):'Body',[d[0]*reach,height,d[2]*reach]]);
  }
 }
 if(arms===4){
  for(const [side,m] of [['Left',1],['Right',-1],['MidLeft',1],['MidRight',-1]]){
   const z=side.startsWith('Mid')?.18:-.05;
   J.push([side+'UpperArm','Body',[m*.55,1.55,z]],[side+'LowerArm',side+'UpperArm',[m*.95,1.15,z+.12]],[side+'Hand',side+'LowerArm',[m*1.15,.82,z+.2]]);
  }
 }
 const names=J.map(j=>j[0]);
 return {id:HORROR_RIG,feet:[],hands:[],joints:J.map(([name,parent,head])=>({name,parent:parent?names.indexOf(parent):-1,head:scl(head,s)}))};
}
const HM={flesh:0,organ:1,membrane:2,sucker:3,glow:4,tooth:5};
function horrorParts(rig           ,recipe            ,random           ,cell       )           {
 const s=(recipe.height||3.4)/3.4,{cap,ell,y}=primKit(rig,s),body       =[];
 body.push(ell([0,y(1.25),0],[1.0,.72,.95],'Body',HM.flesh,.3),ell([0,y(.62),0],[1.08,.34,1.02],'Body',HM.flesh,.25));
 // Maw with a ring of teeth, a cluster of eyes above it, pustules over the hide.
 body.push(ell([0,y(1.02),y(.93)],[.36,.17,.2],'Body',HM.flesh,.04,true));
 for(let i=0;i<7;i++){const a=-1.1+i/6*2.2,c     =[Math.sin(a)*y(.33),y(1.14),y(.86)+Math.cos(a)*y(.05)];body.push(cap(c,add(c,[0,y(-.1),y(.05)]),.035,.008,'Body',HM.tooth,.01));}
 for(let i=0;i<7;i++){const a=-.9+i/6*1.8+random()*.1,r=.05+random()*.05;body.push(ell([Math.sin(a)*y(.45),y(1.38+random()*.18),y(.8)+Math.cos(a)*y(.1)],[r,r,r],'Body',HM.glow,.01));}
 for(let i=0;i<14;i++){const a=random()*Math.PI*2,h=.9+random()*.6,r=.09+random()*.13;
  body.push(ell([Math.sin(a)*y(.95-Math.abs(h-1.25)*.6),y(h),Math.cos(a)*y(.9-Math.abs(h-1.25)*.6)],[r,r*.85,r],'Body',i%3?HM.flesh:HM.organ,.08));}
 // Tentacles: tapered segments merged smoothly, suckers along the flanks.
 const n=rig.joints.filter(j=>j.name.endsWith('_0')).length,seg=rig.joints.filter(j=>j.name.startsWith('Tentacle0_')).length;
 for(let i=0;i<n;i++){
  const pts=Array.from({length:seg},(_,k)=>rig.joints.find(j=>j.name==='Tentacle'+i+'_'+k) .head);
  const d=norm(sub(pts[seg-1],pts[seg-2])),tip=add(pts[seg-1],scl(d,y(.75))),chain=[...pts,tip];
  const r0=(.36+random()*.06)*1,side=norm(cross([0,1,0],[d[0],0,d[2]]));
  for(let k=0;k<seg;k++){const ra=r0*(1-k/(seg+.4)),rb=r0*(1-(k+1)/(seg+.4));
   body.push(cap(chain[k],chain[k+1],ra,Math.max(.02,rb),'Tentacle'+i+'_'+k,HM.flesh,.12));
   // Knobbed ridge along the top: reads as a living limb from above (the iso camera).
   if(k<seg-1)body.push(ell(add(lerp3(chain[k],chain[k+1],.5),[0,y(mix(ra,rb,.5)*.75),0]),[.09*(1-k/seg)+.03,.05,.09*(1-k/seg)+.03],'Tentacle'+i+'_'+k,HM.organ,.05));}
   void side;}
 for(const side of ['Left','Right','MidLeft','MidRight']){
  const upper=rig.joints.find(j=>j.name===side+'UpperArm');if(!upper)continue;
  const lower=rig.joints.find(j=>j.name===side+'LowerArm'),hand=rig.joints.find(j=>j.name===side+'Hand');
  body.push(cap(upper.head,lower.head,.16,.11,side+'UpperArm',HM.flesh,.08));
  body.push(cap(lower.head,hand.head,.11,.06,side+'LowerArm',HM.flesh,.06));
  body.push(ell(hand.head,[.08,.07,.08],side+'Hand',HM.organ,.03));
 }
 const parts=[sculpt('Body',body,cell,rig.joints.length,.12)];
 // Inside the translucent sac: organs and veins (opaque, seen through the membrane).
 const organs       =[ell([0,y(2.05),0],[.52,.46,.5],'Sac',HM.organ,.15)];
 for(let i=0;i<6;i++){const a=random()*Math.PI*2,r=.16+random()*.16;organs.push(ell([Math.sin(a)*y(.5),y(2.0+random()*.5),Math.cos(a)*y(.45)],[r,r*.9,r],'Sac',HM.organ,.1));}
 for(let i=0;i<8;i++){const a=i/8*Math.PI*2;organs.push(cap([Math.sin(a)*y(.35),y(2.1),Math.cos(a)*y(.35)],[Math.sin(a+.4)*y(.85),y(1.75+random()*.7),Math.cos(a+.4)*y(.8)],.045,.025,'Sac',HM.flesh,.04));}
 parts.push(sculpt('Organs',organs,cell*.85,rig.joints.length,.12));
 parts.push(sculpt('Membrane',[ell([0,y(2.12),0],[1.06,.98,1.0],'Sac',HM.membrane,0)],cell,rig.joints.length,.12));
 return parts;
}

/** Arbitrary-rig clip maker: fn returns per-joint quaternions and the root offset. */
function rigClip(rig           ,name       ,duration       ,loop        ,fn                                             ,meta                                                   ={})                  {
 const fps=30,n=Math.max(2,Math.round(duration*fps)+1),times=new Float32Array(n),hips=new Float32Array(n*3);
 const tracks=rig.joints.map((_,j)=>({joint:j,rotations:new Float32Array(n*4)}));
 for(let f=0;f<n;f++){const t=f/(n-1)*duration;times[f]=t;const pose=fn(loop?(t/duration)%1:t);
  for(let j=0;j<rig.joints.length;j++)tracks[j].rotations.set(pose.rot.get(j)||[0,0,0,1],f*4);hips.set(pose.root,f*3);}
 if(loop){for(const tr of tracks)tr.rotations.set(tr.rotations.subarray(0,4),(n-1)*4);hips.set(hips.subarray(0,3),(n-1)*3);}
 return {name,duration,fps,loop,times,tracks,hips,speed:meta.speed||0,events:meta.events||[],tags:meta.tags||[]};
}
function horrorClips(rig           ,s       )                    {
 const idx=(n       )=>rig.joints.findIndex(j=>j.name===n);
 const chains                                                     =[];
 for(let i=0;;i++){const first=idx('Tentacle'+i+'_0');if(first<0)break;
  const d=norm([rig.joints[first].head[0],0,rig.joints[first].head[2]]);
  const joints         =[];for(let k=0;;k++){const j=idx('Tentacle'+i+'_'+k);if(j<0)break;joints.push(j);}
  chains.push({i,front:d[2]>.6,side:norm(cross([0,1,0],d)),joints});}
 // Positive lift raises a tentacle (rotation about its side axis, sign checked once here).
 const liftSign=(()=>{const c=chains[0],q=quatAxis(c.side,.3),d=norm(sub(rig.joints[c.joints[1]].head,rig.joints[c.joints[0]].head));return quatRotate(q,d)[1]>d[1]?1:-1;})();
 const bend=(c                 ,k       ,lift       ,sway       )     =>quatMul(quatAxis([0,1,0],sway),quatAxis(c.side,liftSign*lift));
 const body=idx('Body'),sac=idx('Sac');
 const writhe=(t       ,amp       ,speed=1)=>{const rot=new Map             ();
  for(const c of chains)c.joints.forEach((j,k)=>{const ph=Math.PI*2*t*speed-k*.75+c.i*1.37;
   rot.set(j,bend(c,k,amp*.5*Math.sin(ph*1.1+.6)*(.4+k*.22),amp*Math.sin(ph)*(.35+k*.18)));});
  rot.set(sac,quatFromEuler(Math.sin(Math.PI*2*t)*.05*amp,0,Math.cos(Math.PI*2*t)*.05*amp));return rot;};
 const out                    =[];
 out.push(rigClip(rig,'Idle',3,true,t=>({rot:writhe(t,.22),root:[0,Math.sin(t*Math.PI*2)*.04*s,0]}),{tags:['idle']}));
 out.push(rigClip(rig,'Walk',2,true,t=>({rot:writhe(t,.32,2),root:[0,Math.abs(Math.sin(t*Math.PI*2))*.06*s,0]}),{speed:.9*s,tags:['locomotion']}));
 out.push(rigClip(rig,'Run',1.4,true,t=>({rot:writhe(t,.4,2),root:[0,Math.abs(Math.sin(t*Math.PI*2))*.08*s,0]}),{speed:1.6*s,tags:['locomotion']}));
 const strike=(name       ,duration       ,hit       ,all        )=>out.push(rigClip(rig,name,duration,false,t=>{
  const rot=writhe(t/duration,.12),up=smooth(t/(hit-.15))*(1-smooth((t-hit+.12)/.14)),slam=smooth((t-hit+.12)/.12)*(1-smooth((t-hit-.2)/(duration-hit-.2)));
  for(const c of chains)if(all||c.front)c.joints.forEach((j,k)=>rot.set(j,bend(c,k,(k?.42:.75)*up-(k?.08:.2)*slam,0)));
  rot.set(body,quatFromEuler(-.18*up+.22*slam,0,0));return {rot,root:[0,.05*s*up-.08*s*slam,0]};
 },{events:[{name:'hit',time:hit}],tags:['combat']}));
 strike('Attack',1.3,.62,false);strike('HeavyAttack',1.8,1.05,true);
 out.push(rigClip(rig,'Hit',.45,false,t=>{const k=Math.sin(Math.PI*clamp(t/.45,0,1));const rot=writhe(t,.15);
  rot.set(body,quatFromEuler(-.22*k,0,.06*k));rot.set(sac,quatFromEuler(.12*k,0,-.08*k));return {rot,root:[0,0,-.12*s*k]};},{tags:['reaction']}));
 out.push(rigClip(rig,'Death',2.4,false,t=>{const k=smooth(t/2);const rot=new Map             ();
  for(const c of chains)c.joints.forEach((j,n)=>rot.set(j,bend(c,n,k*(n?.55:.2),Math.sin(c.i+n)*.15*k)));
  rot.set(body,quatFromEuler(.25*k,0,.1*k));rot.set(sac,quatFromEuler(.4*k,0,.2*k));return {rot,root:[0,-1.05*s*k,0]};},{events:[{name:'fall',time:1.2}],tags:['reaction','final']}));
 out.push(rigClip(rig,'Victory',2,true,t=>{const rot=writhe(t,.25);for(const c of chains)c.joints.forEach((j,k)=>rot.set(j,quatMul(rot.get(j) ,bend(c,k,k?.25:.55,0))));
  rot.set(body,quatFromEuler(-.2,0,0));return {rot,root:[0,.12*s,0]};},{tags:['emote']}));
 return out;
}

/** Skeleton, wraith and horror: sanitized recipe, materials, parts and clips. */
function buildCreature(input            )             {
 const kind=input.kind                                ;
 const seed=String(input.seed||'ninja-'+kind).trim().slice(0,80)||'ninja-'+kind;
 const random=seededRandom(hashSeed(kind+'|'+seed+'|'+FACTORY_VERSION));
 const palette                      ={};
 for(const key of ['armor','cloth','trim','skin','leather','glow'])if(/^#[0-9a-f]{6}$/i.test(String((input.palette       )?.[key]||'')))palette[key]=String((input.palette       )[key]).toLowerCase();
 const variant=kind==='skeleton'&&input.variant==='king'?'king':kind==='skeleton'?'warrior':undefined;
 const defaults={skeleton:{height:variant==='king'?2.3:1.8,cell:.014,weapon:variant==='king'?'greatsword':'sword'},wraith:{height:1.9,cell:.02,weapon:'none'},horror:{height:3.4,cell:.06,weapon:'none'}}[kind];
 const weapons=['sword','greatsword','axe','none']         ;
 const tentacles=kind==='horror'?clamp(Math.round(Number(input.tentacles)||8),4,12):undefined;
 const arms=input.arms===4?4:2;
 const recipe={kind,seed,...(variant?{variant}:{}),height:clamp(Number(input.height)||defaults.height,kind==='horror'?2.4:1.2,kind==='horror'?8:4.2),
  build:clamp(Number(input.build)||1,.8,1.4),weapon:kind==='skeleton'?(weapons.includes(input.weapon       )?input.weapon :defaults.weapon           ):'none'         ,
  // Cell bounds keep the sculpt grid (and a network-supplied recipe's cost) bounded per kind.
  shield:false,cell:clamp(Number(input.cell)||defaults.cell,kind==='horror'?.045:.012,.1),arms,...(tentacles?{tentacles}:{}),...(Object.keys(palette).length?{palette}:{}),
  generator:FACTORY_GENERATOR,generatorVersion:FACTORY_VERSION}                          ;
 const pal=recipe.palette||{};
 let rig           ,materials              ,parts           ,clips                    ;
 if(kind==='horror'){
  rig=horrorRig(recipe.height,recipe.tentacles,5,recipe.arms);
  const flesh=hex(pal.skin,[.2,.022,.028]),glow=hex(pal.glow,[1,.42,.16]);
  materials=[{name:'Flesh',color:flesh,metallic:.08,roughness:.34},
   {name:'Organ',color:[.42,.035,.055],metallic:0,roughness:.28,emissive:[.22,.015,.025]},
   {name:'Membrane',color:hex(pal.cloth,[.5,.17,.2]),metallic:0,roughness:.06,emissive:[.06,.006,.01],alpha:.34},
   {name:'Sucker',color:[.78,.55,.5],metallic:0,roughness:.5},{name:'Glow',color:glow,metallic:0,roughness:.4,emissive:glow},
   {name:'Tooth',color:[.86,.8,.68],metallic:0,roughness:.45}];
  parts=horrorParts(rig,recipe,random,recipe.cell *recipe.height /3.4);
  clips=horrorClips(rig,recipe.height /3.4);
 }else{
  rig=humanoidRig(recipe.height,recipe.build,recipe.arms);const s=recipe.height /1.8;
  const spectral=hex(pal.cloth,[.22,.86,.62]),glow=hex(pal.glow,kind==='wraith'?[.6,1,.82]:[.35,1,.55]);
  materials=[{name:'Bone',color:hex(pal.skin,[.74,.68,.56]),metallic:0,roughness:.78},
   {name:'Rust',color:hex(pal.armor,[.16,.12,.09]),metallic:.7,roughness:.62},
   {name:'Cloth',color:hex(pal.cloth,variant==='king'?[.14,.03,.12]:[.12,.1,.08]),metallic:0,roughness:.92},
   {name:'Trim',color:hex(pal.trim,[.83,.62,.25]),metallic:.95,roughness:.3},
   {name:'Blade',color:[.42,.4,.38],metallic:.9,roughness:.55},{name:'Grip',color:[.08,.05,.035],metallic:0,roughness:.8},
   {name:'Glow',color:glow,metallic:0,roughness:.4,emissive:glow},
   {name:'Spectral',color:spectral,metallic:0,roughness:.55,emissive:scl(spectral,.8)                          ,alpha:.62}];
  const prims=kind==='skeleton'?skeletonBody(rig,recipe,random):wraithBody(rig,recipe,random);
  parts=[sculpt('Body',prims,recipe.cell *s,rig.joints.length,kind==='wraith'?.08:.04)];
  if(kind==='skeleton'&&recipe.weapon!=='none'){const J=(n       )=>rig.joints.findIndex(j=>j.name===n);
   const hand=rig.joints[J('RightHand')].head,palm=add(hand,scl(norm(sub(hand,rig.joints[J('RightLowerArm')].head)),.06*s)),mats={blade:CM.blade,grip:CM.grip,trim:CM.rust};
   parts.push(...(recipe.weapon==='axe'?axeParts(palm,J('RightHand'),mats):swordParts(palm,J('RightHand'),mats,recipe.weapon==='greatsword')));}
  const crouch=(k       )=>P({...both('UpperLeg',[-k*1.1,0,.04]),...both('LowerLeg',[k*2.2,0,0]),...both('Foot',[-k*1.1,0,0]),Spine:[k*.4,0,0],...both('UpperArm',[-.2,0,.3]),...both('LowerArm',[-.6,0,0])},[0,-k*.28*s,0]);
  clips=humanoidClips(rig,s,crouch);
 }
 const lo     =[Infinity,Infinity,Infinity],hi     =[-Infinity,-Infinity,-Infinity];let vertices=0,triangles=0;
 for(const p of parts){vertices+=p.positions.length/3;for(const g of p.groups)triangles+=g.indices.length/3;
  for(let i=0;i<p.positions.length;i+=3)for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],p.positions[i+k]);hi[k]=Math.max(hi[k],p.positions[i+k]);}}
 return {recipe,rig,materials,parts,clips,stats:{vertices,triangles,bounds:{min:lo,max:hi},height:Math.round((hi[1]-lo[1])*1000)/1000}};
}

// ── Props hook ───────────────────────────────────────────────────────────────
// Static props (src/asset-forge/propFactory.ts) register themselves here. They are kept out of
// this file so every compiled game, which bundles the Factory, stays under the sandbox size limit.
let propBuilder                                         =null;
export function registerPropBuilder(fn                                  ){propBuilder=fn;}
function buildProp(input            )             {if(!propBuilder)throw Error('ASSET_FACTORY_PROPS_NOT_LOADED');return propBuilder(input);}
/** Internals shared with the prop factory (same sculptor, same hard-surface builder and parts). */
export const FORGE_KIT={sculpt,Builder,cross,ring,swordParts,axeParts,shieldParts,add,sub,scl,dot,norm,clamp,mix,smooth,quatFromEuler,seededRandom,hashSeed};
                                                                    

// ── GLB 2.0 export ──────────────────────────────────────────────────────────
                                                                                                                                          
function packGlb(doc                       ,chunks             ,length       )           {
 const binary=new Uint8Array(length);let cursor=0;for(const c of chunks){binary.set(c,cursor);cursor+=c.length;}
 (doc.buffers                         )[0].byteLength=binary.length;
 const json=new TextEncoder().encode(JSON.stringify(doc)),jsonLen=(json.length+3)&~3,total=12+8+jsonLen+8+binary.length;
 const out=new Uint8Array(total),dv=new DataView(out.buffer);
 dv.setUint32(0,0x46546c67,true);dv.setUint32(4,2,true);dv.setUint32(8,total,true);dv.setUint32(12,jsonLen,true);dv.setUint32(16,0x4e4f534a,true);
 out.fill(0x20,20,20+jsonLen);out.set(json,20);dv.setUint32(20+jsonLen,binary.length,true);dv.setUint32(24+jsonLen,0x004e4942,true);out.set(binary,28+jsonLen);
 return out;
}
function exportStaticGlb(asset             ,push     ,chunks             ,views                         ,accessors                         ,offset           )           {
 const nodes                         =[],meshes                         =[];
 for(const part of asset.parts){
  const n=part.positions.length/3;if(!n)continue;
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<part.positions.length;i+=3)for(let k=0;k<3;k++){min[k]=Math.min(min[k],part.positions[i+k]);max[k]=Math.max(max[k],part.positions[i+k]);}
  const attributes                      ={POSITION:push(part.positions,'VEC3',5126,n,34962,{min,max}),NORMAL:push(part.normals,'VEC3',5126,n,34962)};
  if(part.colors)attributes.COLOR_0=push(part.colors,'VEC3',5126,n,34962);
  const primitives=part.groups.filter(g=>g.indices.length).map(g=>({attributes,indices:push(g.indices,'SCALAR',5125,g.indices.length,34963),material:g.material,mode:4}));
  meshes.push({name:part.name,primitives});nodes.push({name:part.name,mesh:meshes.length-1});
 }
 const doc={asset:{version:'2.0',generator:'Ninja Asset Factory v'+FACTORY_VERSION+' props',extras:{recipe:asset.recipe,rig:null,stats:asset.stats}},
  scene:0,scenes:[{name:asset.recipe.seed,nodes:nodes.map((_,i)=>i)}],nodes,meshes,
  materials:asset.materials.map(m=>({name:m.name,pbrMetallicRoughness:{baseColorFactor:[...m.color,m.alpha!==undefined&&m.alpha<1?m.alpha:1],metallicFactor:m.metallic,roughnessFactor:m.roughness},
   ...(m.emissive?{emissiveFactor:m.emissive}:{}),...(m.alpha!==undefined&&m.alpha<1?{alphaMode:'BLEND'}:{}),...(m.doubleSided?{doubleSided:true}:{})})),
  buffers:[{byteLength:0}],bufferViews:views,accessors};
 return packGlb(doc,chunks,offset());
}
export function exportGlb(asset             )           {
 const chunks             =[],views                                                                     =[],accessors                         =[];
 let offset=0;
 const push=(data                ,type       ,componentType       ,count       ,target        ,minmax                             )=>{
  const raw=new Uint8Array(data.buffer,data.byteOffset,data.byteLength),padded=(raw.byteLength+3)&~3,copy=new Uint8Array(padded);copy.set(raw);
  chunks.push(copy);views.push({buffer:0,byteOffset:offset,byteLength:raw.byteLength,...(target?{target}:{})});offset+=padded;
  accessors.push({bufferView:views.length-1,componentType,count,type,...(minmax||{})});return accessors.length-1;
 };
 const {rig}=asset,nodes                         =[];
 // Props have no joints: plain meshes (optionally with COLOR_0), no skin, no animation.
 if(!rig.joints.length)return exportStaticGlb(asset,push,chunks,views,accessors,()=>offset);
 rig.joints.forEach((j,i)=>{const p=j.parent>=0?rig.joints[j.parent].head:[0,0,0]        ;
  const children=rig.joints.map((c,k)=>c.parent===i?k:-1).filter(k=>k>=0);
  nodes.push({name:j.name,translation:sub(j.head,p),...(children.length?{children}:{})});});
 const ibm=new Float32Array(rig.joints.length*16);
 rig.joints.forEach((j,i)=>{ibm.set([1,0,0,0,0,1,0,0,0,0,1,0,-j.head[0],-j.head[1],-j.head[2],1],i*16);});
 const ibmAcc=push(ibm,'MAT4',5126,rig.joints.length);
 const meshes                         =[],meshNodes         =[];
 for(const part of asset.parts){
  const n=part.positions.length/3,min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<part.positions.length;i+=3)for(let k=0;k<3;k++){min[k]=Math.min(min[k],part.positions[i+k]);max[k]=Math.max(max[k],part.positions[i+k]);}
  const attributes={POSITION:push(part.positions,'VEC3',5126,n,34962,{min,max}),NORMAL:push(part.normals,'VEC3',5126,n,34962),
   JOINTS_0:push(part.joints,'VEC4',5123,n,34962),WEIGHTS_0:push(part.weights,'VEC4',5126,n,34962)};
  const primitives=part.groups.map(g=>({attributes,indices:push(g.indices,'SCALAR',5125,g.indices.length,34963),material:g.material,mode:4}));
  meshes.push({name:part.name,primitives});nodes.push({name:part.name,mesh:meshes.length-1,skin:0});meshNodes.push(nodes.length-1);
 }
 const animations=asset.clips.map(clip=>{
  const input=push(clip.times,'SCALAR',5126,clip.times.length,undefined,{min:[0],max:[clip.duration]});
  const samplers                         =[],channels                         =[];
  for(const track of clip.tracks){samplers.push({input,output:push(track.rotations,'VEC4',5126,clip.times.length),interpolation:'LINEAR'});
   channels.push({sampler:samplers.length-1,target:{node:track.joint,path:'rotation'}});}
  const hips=new Float32Array(clip.hips.length),root=rig.joints[0].head;
  for(let f=0;f<clip.times.length;f++)hips.set([root[0]+clip.hips[f*3],root[1]+clip.hips[f*3+1],root[2]+clip.hips[f*3+2]],f*3);
  samplers.push({input,output:push(hips,'VEC3',5126,clip.times.length),interpolation:'LINEAR'});channels.push({sampler:samplers.length-1,target:{node:0,path:'translation'}});
  return {name:clip.name,samplers,channels,extras:{loop:clip.loop,speed:Math.round(clip.speed*1000)/1000,events:clip.events,tags:clip.tags}};
 });
 const binary=new Uint8Array(offset);let cursor=0;for(const c of chunks){binary.set(c,cursor);cursor+=c.length;}
 const doc={asset:{version:'2.0',generator:'Ninja Asset Factory v'+FACTORY_VERSION,extras:{recipe:asset.recipe,rig:rig.id,stats:asset.stats}},
  scene:0,scenes:[{name:asset.recipe.seed,nodes:[0,...meshNodes]}],nodes,meshes,
  skins:[{name:rig.id,joints:rig.joints.map((_,i)=>i),inverseBindMatrices:ibmAcc,skeleton:0}],animations,
  materials:asset.materials.map(m=>({name:m.name,pbrMetallicRoughness:{baseColorFactor:[...m.color,m.alpha!==undefined&&m.alpha<1?m.alpha:1],metallicFactor:m.metallic,roughnessFactor:m.roughness},
   ...(m.emissive?{emissiveFactor:m.emissive}:{}),...(m.alpha!==undefined&&m.alpha<1?{alphaMode:'BLEND'}:{}),...(m.doubleSided?{doubleSided:true}:{})})),buffers:[{byteLength:binary.length}],bufferViews:views,accessors};
 const json=new TextEncoder().encode(JSON.stringify(doc)),jsonLen=(json.length+3)&~3,total=12+8+jsonLen+8+binary.length;
 const out=new Uint8Array(total),dv=new DataView(out.buffer);
 dv.setUint32(0,0x46546c67,true);dv.setUint32(4,2,true);dv.setUint32(8,total,true);dv.setUint32(12,jsonLen,true);dv.setUint32(16,0x4e4f534a,true);
 out.fill(0x20,20,20+jsonLen);out.set(json,20);dv.setUint32(20+jsonLen,binary.length,true);dv.setUint32(24+jsonLen,0x004e4942,true);out.set(binary,28+jsonLen);
 return out;
}
