/** Bounded GLB 2.0 inspection and local Asset DNA. No uploads or project writes. */
export const GLB_INSPECT_SCHEMA='ninja-glb-inspection/v1';
const MAX_BYTES=64*1024*1024,MAX_JSON=8*1024*1024,MAX_ITEMS=1000000;
const fail=code=>{throw Error(code);};
const finite=n=>Number.isFinite(n);
function readAccessor(doc,bin,index){
 const a=doc.accessors?.[index];if(!a||!Number.isSafeInteger(a.count)||a.count<1||a.count>MAX_ITEMS)fail('GLB_ACCESSOR_INVALID');
 const view=doc.bufferViews?.[a.bufferView];if(!view||view.buffer!==0)fail('GLB_BUFFER_VIEW_INVALID');
 const types={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16},components=types[a.type];
 const ct={5120:[1,Int8Array],5121:[1,Uint8Array],5122:[2,Int16Array],5123:[2,Uint16Array],5125:[4,Uint32Array],5126:[4,Float32Array]}[a.componentType];
 if(!components||!ct)fail('GLB_ACCESSOR_TYPE_UNSUPPORTED');
 const [bytes]=ct,viewStart=view.byteOffset||0,viewLength=view.byteLength,accessorOffset=a.byteOffset||0;
 const step=view.byteStride||components*bytes,offset=viewStart+accessorOffset,end=offset+((a.count-1)*step)+components*bytes;
 if(!Number.isSafeInteger(viewStart)||!Number.isSafeInteger(viewLength)||!Number.isSafeInteger(accessorOffset)||viewStart<0||viewLength<0||accessorOffset<0||viewStart+viewLength>bin.byteLength||step<components*bytes||end>viewStart+viewLength)fail('GLB_ACCESSOR_BOUNDS');
 const out=new Float64Array(a.count*components),dv=new DataView(bin);
 for(let i=0;i<a.count;i++)for(let j=0;j<components;j++){
  const p=offset+i*step+j*bytes;let v;
  if(a.componentType===5120)v=dv.getInt8(p);else if(a.componentType===5121)v=dv.getUint8(p);
  else if(a.componentType===5122)v=dv.getInt16(p,true);else if(a.componentType===5123)v=dv.getUint16(p,true);
  else if(a.componentType===5125)v=dv.getUint32(p,true);else v=dv.getFloat32(p,true);
  if(a.normalized&&a.componentType!==5126){const max=a.componentType===5120?127:a.componentType===5121?255:a.componentType===5122?32767:a.componentType===5123?65535:4294967295;v=a.componentType===5120?Math.max(v/max,-1):v/max;}
  if(!finite(v))fail('GLB_ACCESSOR_NONFINITE');
  out[i*components+j]=v;
 }
 return {values:out,components,count:a.count};
}
export function parseGlb(input){
 const bytes=input instanceof ArrayBuffer?input:input?.buffer?.slice(input.byteOffset,input.byteOffset+input.byteLength);
 if(!(bytes instanceof ArrayBuffer)||bytes.byteLength<20||bytes.byteLength>MAX_BYTES)fail('GLB_FILE_SIZE_INVALID');
 const dv=new DataView(bytes);
 if(dv.getUint32(0,true)!==0x46546c67||dv.getUint32(4,true)!==2||dv.getUint32(8,true)!==bytes.byteLength)fail('GLB_HEADER_INVALID');
 let offset=12,json=null,bin=null;
 while(offset+8<=bytes.byteLength){const length=dv.getUint32(offset,true),type=dv.getUint32(offset+4,true);offset+=8;
  if(length>bytes.byteLength-offset)fail('GLB_CHUNK_BOUNDS');
  if(type===0x4e4f534a){if(json||length>MAX_JSON)fail('GLB_JSON_CHUNK_INVALID');json=new TextDecoder().decode(new Uint8Array(bytes,offset,length)).replace(/\0+$/,'').trim();}
  else if(type===0x004e4942){if(bin)fail('GLB_BIN_CHUNK_DUPLICATE');bin=bytes.slice(offset,offset+length);}
  offset+=length;
 }
 if(offset!==bytes.byteLength||!json||!bin)fail('GLB_CHUNKS_INVALID');
 let doc;try{doc=JSON.parse(json);}catch{fail('GLB_JSON_INVALID');}
 if(doc.asset?.version!=='2.0')fail('GLB_VERSION_UNSUPPORTED');
 const meshes=(doc.meshes||[]).map((mesh,mi)=>({name:mesh.name||'Mesh '+(mi+1),primitives:(mesh.primitives||[]).map((p,pi)=>{
  const pos=p.attributes?.POSITION===undefined?null:readAccessor(doc,bin,p.attributes.POSITION);
  const idx=p.indices===undefined?null:readAccessor(doc,bin,p.indices);
  if(pos&&pos.components!==3)fail('GLB_POSITION_NOT_VEC3');
  return {index:pi,vertices:pos?.count||0,indices:idx?.count||0,mode:p.mode??4,material:p.material??null,
   positions:pos?.values||null,indexValues:idx?.values||null};
 })}));
 const materials=(doc.materials||[]).map((m,i)=>({name:m.name||'Material '+(i+1),alphaMode:m.alphaMode||'OPAQUE',
  doubleSided:!!m.doubleSided,baseColor:m.pbrMetallicRoughness?.baseColorFactor||[1,1,1,1],
  metallic:m.pbrMetallicRoughness?.metallicFactor??1,roughness:m.pbrMetallicRoughness?.roughnessFactor??1,
  baseColorTexture:m.pbrMetallicRoughness?.baseColorTexture?.index??null,normalTexture:m.normalTexture?.index??null}));
 const nodes=doc.nodes||[],skins=doc.skins||[],animations=doc.animations||[];
 const skinInfo=skins.map((s,i)=>({name:s.name||'Skin '+(i+1),joints:s.joints?.length||0,hasInverseBindMatrices:Number.isInteger(s.inverseBindMatrices)}));
 const animationInfo=animations.map((a,i)=>({name:a.name||'Animation '+(i+1),channels:a.channels?.length||0,
  samplers:a.samplers?.length||0,targets:[...new Set((a.channels||[]).map(c=>c.target?.path).filter(Boolean))]}));
 const diagnostics=[];
 const warn=(code,message)=>diagnostics.push({severity:'warning',code,message});
 const error=(code,message)=>diagnostics.push({severity:'error',code,message});
 for(let mi=0;mi<meshes.length;mi++)for(let pi=0;pi<meshes[mi].primitives.length;pi++){
  const p=meshes[mi].primitives[pi],label=meshes[mi].name+' / primitive '+(pi+1);
  if(!p.positions)warn('MESH_POSITION_MISSING',label+' saknar POSITION-geometri');
  if(p.material!==null&&(!Number.isInteger(p.material)||p.material<0||p.material>=materials.length))
   error('MATERIAL_INDEX_INVALID',label+' refererar till ett material som saknas');
  if(![0,1,2,3,4,5,6].includes(p.mode))error('PRIMITIVE_MODE_INVALID',label+' har ogiltigt primitive mode');
  else if(p.mode!==4)warn('PREVIEW_MODE_UNSUPPORTED',label+' använder mode '+p.mode+'; preview visar endast trianglar');
  if(p.indexValues&&p.positions){
   const n=p.positions.length/3;
   for(const index of p.indexValues)if(!Number.isInteger(index)||index<0||index>=n){error('INDEX_OUT_OF_RANGE',label+' innehåller index utanför vertex-arrayen');break;}
  }
 }
 for(let ni=0;ni<nodes.length;ni++){
  const node=nodes[ni];
  if(node.mesh!==undefined&&(!Number.isInteger(node.mesh)||node.mesh<0||node.mesh>=meshes.length))error('NODE_MESH_INVALID','Node '+ni+' refererar till en mesh som saknas');
  if(node.skin!==undefined&&(!Number.isInteger(node.skin)||node.skin<0||node.skin>=skins.length))error('NODE_SKIN_INVALID','Node '+ni+' refererar till ett skin som saknas');
  for(const child of node.children||[])if(!Number.isInteger(child)||child<0||child>=nodes.length)error('NODE_CHILD_INVALID','Node '+ni+' har en ogiltig child-referens');
 }
 for(let si=0;si<skins.length;si++)for(const joint of skins[si].joints||[])
  if(!Number.isInteger(joint)||joint<0||joint>=nodes.length)error('SKIN_JOINT_INVALID','Skin '+si+' refererar till en joint som saknas');
 for(let ai=0;ai<animations.length;ai++){
  const animation=animations[ai];
  for(const channel of animation.channels||[]){
   if(!Number.isInteger(channel.sampler)||channel.sampler<0||channel.sampler>=(animation.samplers||[]).length)
    error('ANIMATION_SAMPLER_INVALID','Animation '+ai+' har en ogiltig sampler-referens');
   const target=channel.target||{};
   if(target.node!==undefined&&(!Number.isInteger(target.node)||target.node<0||target.node>=nodes.length))
    error('ANIMATION_TARGET_INVALID','Animation '+ai+' riktar sig mot en node som saknas');
   if(target.path&&!['translation','rotation','scale','weights'].includes(target.path))
    warn('ANIMATION_PATH_UNSUPPORTED','Animation '+ai+' har en target path som inte stöds');
  }
 }
 for(let ti=0;ti<(doc.textures||[]).length;ti++){
  const source=doc.textures[ti].source;
  if(source!==undefined&&(!Number.isInteger(source)||source<0||source>=(doc.images||[]).length))
   error('TEXTURE_IMAGE_INVALID','Texture '+ti+' refererar till en bild som saknas');
 }
 const positions=meshes.flatMap(m=>m.primitives.map(p=>p.positions).filter(Boolean));
 const bounds=positions.length?(()=>{const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  for(const arr of positions)for(let i=0;i<arr.length;i+=3)for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],arr[i+k]);hi[k]=Math.max(hi[k],arr[i+k]);}
  return {min:lo,max:hi,size:hi.map((v,i)=>v-lo[i])};})():null;
 let vertexOffset=0;const preview=meshes.flatMap((m,mi)=>m.primitives.map(p=>{const item={...p,meshName:m.name,meshIndex:mi,vertexOffset};vertexOffset+=p.positions?.length/3||0;return item;})).filter(p=>p.positions&&p.mode===4).slice(0,40);
 return Object.freeze({schema:GLB_INSPECT_SCHEMA,asset:doc.asset,scene:doc.scenes?.[doc.scene??0]?.name||'Default scene',
  counts:Object.freeze({meshes:meshes.length,primitives:meshes.reduce((n,m)=>n+m.primitives.length,0),nodes:nodes.length,
   materials:materials.length,textures:(doc.textures||[]).length,images:(doc.images||[]).length,skins:skins.length,
   joints:skins.reduce((n,s)=>n+(s.joints?.length||0),0),animations:animations.length,vertices:positions.reduce((n,a)=>n+a.length/3,0)}),
  bounds,meshes:meshes.map(m=>({name:m.name,primitives:m.primitives.map(({positions,indexValues,...p})=>p)})),
  materials,skins:skinInfo,animations:animationInfo,diagnostics:Object.freeze(diagnostics),
  quality:Object.freeze({errors:diagnostics.filter(x=>x.severity==='error').length,warnings:diagnostics.filter(x=>x.severity==='warning').length}),preview:Object.freeze(preview)});
}
export async function inspectGlbFile(file){
 if(!file||file.size<20||file.size>MAX_BYTES)fail('GLB_FILE_SIZE_INVALID');
 const bytes=await file.arrayBuffer(),inspection=parseGlb(bytes);
 const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
 return Object.freeze({schema:GLB_INSPECT_SCHEMA,sha256:hash,name:String(file.name||'model.glb'),size:file.size,
  inspection,assetDna:Object.freeze({id:'sha256:'+hash,format:'glb',bytes:file.size,inspectionSchema:GLB_INSPECT_SCHEMA})});
}
