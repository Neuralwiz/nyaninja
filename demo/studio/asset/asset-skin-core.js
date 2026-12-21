/** CPU skinning for Asset Studio previews: reads a skinned GLB and poses it at any clip time.
 * Pure data in, typed arrays out (no DOM, no WebGL) so it is testable in Node. Games use three.js. */
import {readGlb,readAccessor,sampleNodePose} from './asset-gltf-core.js';

const quatApply=(q,x,y,z,out,o)=>{const [qx,qy,qz,qw]=q,ix=qw*x+qy*z-qz*y,iy=qw*y+qz*x-qx*z,iz=qw*z+qx*y-qy*x,iw=-qx*x-qy*y-qz*z;
 out[o]=ix*qw+iw*-qx+iy*-qz-iz*-qy;out[o+1]=iy*qw+iw*-qy+iz*-qx-ix*-qz;out[o+2]=iz*qw+iw*-qz+ix*-qy-iy*-qx;};

export function prepareSkinnedModel(bytes){
 const {doc,bin}=readGlb(bytes),skin=doc.skins?.[0]||null;
 const joints=skin?skin.joints:[],ibm=skin&&skin.inverseBindMatrices!==undefined?readAccessor(doc,bin,skin.inverseBindMatrices):new Float32Array(0);
 const materials=(doc.materials||[]).map(m=>({name:m.name||'',color:(m.pbrMetallicRoughness?.baseColorFactor||[.7,.7,.7,1]).slice(0,3),
  metallic:m.pbrMetallicRoughness?.metallicFactor??1,roughness:m.pbrMetallicRoughness?.roughnessFactor??1,emissive:m.emissiveFactor||[0,0,0]}));
 const prims=[];
 for(const mesh of doc.meshes||[])for(const p of mesh.primitives||[]){
  if((p.mode??4)!==4||p.attributes?.POSITION===undefined)continue;
  const positions=readAccessor(doc,bin,p.attributes.POSITION),count=positions.length/3;
  const normals=p.attributes.NORMAL!==undefined?readAccessor(doc,bin,p.attributes.NORMAL):null;
  const indices=p.indices!==undefined?Uint32Array.from(readAccessor(doc,bin,p.indices)):Uint32Array.from({length:count},(_,i)=>i);
  const j=skin&&p.attributes.JOINTS_0!==undefined?readAccessor(doc,bin,p.attributes.JOINTS_0):null;
  const w=skin&&p.attributes.WEIGHTS_0!==undefined?readAccessor(doc,bin,p.attributes.WEIGHTS_0):null;
  // Baked vertex colour (Factory props): RGB of COLOR_0, multiplied with the material colour when drawn.
  let colors=null;
  if(p.attributes.COLOR_0!==undefined){const raw=readAccessor(doc,bin,p.attributes.COLOR_0),k=raw.length/count;
   colors=new Float32Array(count*3);for(let v=0;v<count;v++){colors[v*3]=raw[v*k];colors[v*3+1]=raw[v*k+1];colors[v*3+2]=raw[v*k+2];}}
  prims.push({positions,normals,indices,joints:j,weights:w,colors,material:materials[p.material]||{color:[.6,.6,.6],metallic:0,roughness:.8,emissive:[0,0,0]},
   out:{positions:new Float32Array(positions.length),normals:new Float32Array(positions.length)}});
 }
 const clips=(doc.animations||[]).map((a,index)=>{let duration=0;for(const s of a.samplers||[]){const input=readAccessor(doc,bin,s.input);duration=Math.max(duration,input[input.length-1]||0);}
  const x=a.extras||{};return {index,name:a.name||'clip'+index,duration,loop:x.loop===true,speed:Number(x.speed)||0,events:Array.isArray(x.events)?x.events:[]};});
 const triangles=prims.reduce((n,p)=>n+p.indices.length/3,0);
 return {doc,bin,joints,ibm,prims,clips,triangles,cache:new Map(),names:(doc.nodes||[]).map(n=>n.name||'')};
}

/** Pose the model at time t of clip (null = bind pose). Returns joint world positions and parents for a skeleton overlay. */
export function skinFrame(model,clipIndex,t){
 const pose=sampleNodePose(model.doc,model.bin,clipIndex,t,model.cache);
 const J=model.joints.length,rot=new Array(J),tr=new Float32Array(J*3),m=model.ibm;
 // Joint matrix = world(joint) · inverseBind; with unit scale it is R·(IBM·v)+T.
 for(let k=0;k<J;k++){const n=model.joints[k];rot[k]=pose.rotation[n];tr[k*3]=pose.position[n][0];tr[k*3+1]=pose.position[n][1];tr[k*3+2]=pose.position[n][2];}
 const tmp=new Float32Array(3),nTmp=new Float32Array(3);
 for(const p of model.prims){
  const src=p.positions,nrm=p.normals,dst=p.out.positions,dn=p.out.normals;
  if(!p.joints||!J){dst.set(src);if(nrm)dn.set(nrm);continue;}
  for(let v=0;v<src.length/3;v++){
   let x=0,y=0,z=0,nx=0,ny=0,nz=0;const px=src[v*3],py=src[v*3+1],pz=src[v*3+2];
   for(let i=0;i<4;i++){const w=p.weights[v*4+i];if(!(w>0))continue;const j=p.joints[v*4+i],o=j*16;
    const bx=m[o]*px+m[o+4]*py+m[o+8]*pz+m[o+12],by=m[o+1]*px+m[o+5]*py+m[o+9]*pz+m[o+13],bz=m[o+2]*px+m[o+6]*py+m[o+10]*pz+m[o+14];
    quatApply(rot[j],bx,by,bz,tmp,0);x+=w*(tmp[0]+tr[j*3]);y+=w*(tmp[1]+tr[j*3+1]);z+=w*(tmp[2]+tr[j*3+2]);
    if(nrm){const qx=nrm[v*3],qy=nrm[v*3+1],qz=nrm[v*3+2];
     const ax=m[o]*qx+m[o+4]*qy+m[o+8]*qz,ay=m[o+1]*qx+m[o+5]*qy+m[o+9]*qz,az=m[o+2]*qx+m[o+6]*qy+m[o+10]*qz;
     quatApply(rot[j],ax,ay,az,nTmp,0);nx+=w*nTmp[0];ny+=w*nTmp[1];nz+=w*nTmp[2];}}
   dst[v*3]=x;dst[v*3+1]=y;dst[v*3+2]=z;
   if(nrm){const l=Math.hypot(nx,ny,nz)||1;dn[v*3]=nx/l;dn[v*3+1]=ny/l;dn[v*3+2]=nz/l;}
  }
 }
 const bones=model.joints.map((n,k)=>({name:model.names[n],at:pose.position[n],parent:model.joints.indexOf(pose.parent[n])}));
 return {bones};
}
