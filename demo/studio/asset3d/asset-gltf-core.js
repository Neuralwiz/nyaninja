/** Minimal GLB 2.0 reader/writer used by Asset DNA, Asset Doctor and repairs.
 * Bounded and strict: anything malformed throws a stable code. No DOM, no network. */
const MAX_BYTES=64*1024*1024;
const COMPONENTS={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16};
const TYPED={5120:Int8Array,5121:Uint8Array,5122:Int16Array,5123:Uint16Array,5125:Uint32Array,5126:Float32Array};
const fail=code=>{throw Error(code);};

export function readGlb(input){
 const bytes=input instanceof Uint8Array?input:input instanceof ArrayBuffer?new Uint8Array(input):fail('GLB_INPUT_INVALID');
 if(bytes.byteLength<28||bytes.byteLength>MAX_BYTES)fail('GLB_FILE_SIZE_INVALID');
 const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(dv.getUint32(0,true)!==0x46546c67||dv.getUint32(4,true)!==2||dv.getUint32(8,true)!==bytes.byteLength)fail('GLB_HEADER_INVALID');
 let offset=12,doc=null,bin=new Uint8Array(0);
 while(offset+8<=bytes.byteLength){
  const length=dv.getUint32(offset,true),type=dv.getUint32(offset+4,true);offset+=8;
  if(length>bytes.byteLength-offset)fail('GLB_CHUNK_BOUNDS');
  const chunk=bytes.subarray(offset,offset+length);
  if(type===0x4e4f534a){try{doc=JSON.parse(new TextDecoder().decode(chunk).replace(/[\0 ]+$/,''));}catch{fail('GLB_JSON_INVALID');}}
  else if(type===0x004e4942)bin=chunk.slice();
  offset+=length;
 }
 if(!doc||doc.asset?.version!=='2.0')fail('GLB_VERSION_UNSUPPORTED');
 return {doc,bin};
}

/** Accessor values as a typed array (copied, de-strided). */
export function readAccessor(doc,bin,index){
 const a=doc.accessors?.[index];if(!a)fail('GLB_ACCESSOR_INVALID');
 const view=doc.bufferViews?.[a.bufferView],Ctor=TYPED[a.componentType],n=COMPONENTS[a.type];
 if(!view||!Ctor||!n||!Number.isSafeInteger(a.count)||a.count<1)fail('GLB_ACCESSOR_INVALID');
 const size=Ctor.BYTES_PER_ELEMENT,stride=view.byteStride||n*size,start=(view.byteOffset||0)+(a.byteOffset||0);
 if(start+(a.count-1)*stride+n*size>(view.byteOffset||0)+view.byteLength||(view.byteOffset||0)+view.byteLength>bin.byteLength)fail('GLB_ACCESSOR_BOUNDS');
 const out=new Ctor(a.count*n),src=new DataView(bin.buffer,bin.byteOffset,bin.byteLength);
 const get={5120:(o)=>src.getInt8(o),5121:(o)=>src.getUint8(o),5122:(o)=>src.getInt16(o,true),5123:(o)=>src.getUint16(o,true),5125:(o)=>src.getUint32(o,true),5126:(o)=>src.getFloat32(o,true)}[a.componentType];
 for(let i=0;i<a.count;i++)for(let k=0;k<n;k++)out[i*n+k]=get(start+i*stride+k*size);
 return out;
}

/** Append data to a document (new buffer view + accessor); returns the accessor index. */
export function appendAccessor(state,typed,type,componentType,count,extra={}){
 const raw=new Uint8Array(typed.buffer,typed.byteOffset,typed.byteLength),pad=(4-(state.bin.byteLength%4))%4;
 const next=new Uint8Array(state.bin.byteLength+pad+raw.byteLength);next.set(state.bin);next.set(raw,state.bin.byteLength+pad);
 const byteOffset=state.bin.byteLength+pad;state.bin=next;
 state.doc.bufferViews=[...(state.doc.bufferViews||[]),{buffer:0,byteOffset,byteLength:raw.byteLength}];
 state.doc.accessors=[...(state.doc.accessors||[]),{bufferView:state.doc.bufferViews.length-1,componentType,count,type,...extra}];
 return state.doc.accessors.length-1;
}

export function writeGlb(doc,bin){
 const padded=new Uint8Array((bin.byteLength+3)&~3);padded.set(bin);
 const next={...doc,buffers:[{byteLength:padded.byteLength}]};
 const json=new TextEncoder().encode(JSON.stringify(next)),jsonLen=(json.length+3)&~3,total=12+8+jsonLen+8+padded.byteLength;
 const out=new Uint8Array(total),dv=new DataView(out.buffer);
 dv.setUint32(0,0x46546c67,true);dv.setUint32(4,2,true);dv.setUint32(8,total,true);dv.setUint32(12,jsonLen,true);dv.setUint32(16,0x4e4f534a,true);
 out.fill(0x20,20,20+jsonLen);out.set(json,20);dv.setUint32(20+jsonLen,padded.byteLength,true);dv.setUint32(24+jsonLen,0x004e4942,true);out.set(padded,28+jsonLen);
 return out;
}

export async function sha256Hex(bytes,subtle=globalThis.crypto?.subtle){
 if(!subtle?.digest)fail('SHA256_UNAVAILABLE');
 const view=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
 return [...new Uint8Array(await subtle.digest('SHA-256',view))].map(x=>x.toString(16).padStart(2,'0')).join('');
}

// ── Node transforms and animation sampling (for rig and motion checks) ──
const qmul=(a,b)=>[a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]];
const qrot=(q,v)=>{const [x,y,z,w]=q,ix=w*v[0]+y*v[2]-z*v[1],iy=w*v[1]+z*v[0]-x*v[2],iz=w*v[2]+x*v[1]-y*v[0],iw=-x*v[0]-y*v[1]-z*v[2];
 return [ix*w+iw*-x+iy*-z-iz*-y,iy*w+iw*-y+iz*-x-ix*-z,iz*w+iw*-z+ix*-y-iy*-x];};
const slerp=(a,b,t)=>{let d=a[0]*b[0]+a[1]*b[1]+a[2]*b[2]+a[3]*b[3];const s=d<0?-1:1;d*=s;
 if(d>.9995){const r=a.map((x,i)=>x+(b[i]*s-x)*t),l=Math.hypot(...r)||1;return r.map(x=>x/l);}
 const th=Math.acos(d),sa=Math.sin(th),wa=Math.sin((1-t)*th)/sa,wb=Math.sin(t*th)/sa*s;return a.map((x,i)=>x*wa+b[i]*wb);};
/** World positions of every node at time t of an animation (TRS nodes only; matrices not supported). */
export function sampleNodeWorld(doc,bin,animationIndex,t,cache=new Map()){return sampleNodePose(doc,bin,animationIndex,t,cache).position;}
/** World position, rotation (quaternion) and scale of every node at time t (animationIndex null = rest pose). */
export function sampleNodePose(doc,bin,animationIndex,t,cache=new Map()){
 const nodes=doc.nodes||[],local=nodes.map(n=>({t:n.translation||[0,0,0],r:n.rotation||[0,0,0,1],s:n.scale||[1,1,1]}));
 const anim=animationIndex===null?null:doc.animations?.[animationIndex];
 for(const ch of anim?.channels||[]){
  if(!['rotation','translation','scale'].includes(ch.target.path))throw Error('UNSUPPORTED_ANIMATION_TARGET');
  const sampler=anim.samplers[ch.sampler],key=animationIndex+':'+ch.sampler;
  if(!cache.has(key))cache.set(key,{input:readAccessor(doc,bin,sampler.input),output:readAccessor(doc,bin,sampler.output)});
  const {input,output}=cache.get(key),n=ch.target.path==='rotation'?4:3;
  let i=0;while(i<input.length-2&&input[i+1]<t)i++;
  const span=input[i+1]-input[i],k=input.length<2||span<=0?0:Math.min(1,Math.max(0,(t-input[i])/span));
  const a=[...output.subarray(i*n,i*n+n)],b=input.length<2?a:[...output.subarray((i+1)*n,(i+1)*n+n)];
  const mode=sampler.interpolation||'LINEAR';
  let value;
  if(mode==='STEP')value=k>=1?b:a;
  else if(mode==='LINEAR')value=n===4?slerp(a,b,k):a.map((x,j)=>x+(b[j]-x)*k);
  else if(mode==='CUBICSPLINE'){
   const at=(frame,slot,j)=>output[(frame*3+slot)*n+j];
   const next=Math.min(i+1,input.length-1),u=k,u2=u*u,u3=u2*u;
   value=Array.from({length:n},(_,j)=>(2*u3-3*u2+1)*at(i,1,j)+(u3-2*u2+u)*(span||0)*at(i,2,j)+(-2*u3+3*u2)*at(next,1,j)+(u3-u2)*(span||0)*at(next,0,j));
   if(n===4){const length=Math.hypot(...value);if(!length)throw Error('INVALID_ROTATION');value=value.map(x=>x/length);}
  }else throw Error('UNSUPPORTED_INTERPOLATION');
  const target=local[ch.target.node];if(!target)continue;
  if(ch.target.path==='rotation')target.r=value;else if(ch.target.path==='translation')target.t=value;else if(ch.target.path==='scale')target.s=value;
 }
 const parent=new Array(nodes.length).fill(-1);nodes.forEach((n,i)=>(n.children||[]).forEach(c=>{parent[c]=i;}));
 const world=new Array(nodes.length),wq=new Array(nodes.length),ws=new Array(nodes.length);
 const visit=i=>{if(world[i])return;const l=local[i],p=parent[i];
  if(p<0){world[i]=l.t;wq[i]=l.r;ws[i]=l.s;return;}visit(p);
  const scaled=[l.t[0]*ws[p][0],l.t[1]*ws[p][1],l.t[2]*ws[p][2]],r=qrot(wq[p],scaled);
  world[i]=[world[p][0]+r[0],world[p][1]+r[1],world[p][2]+r[2]];wq[i]=qmul(wq[p],l.r);ws[i]=[ws[p][0]*l.s[0],ws[p][1]*l.s[1],ws[p][2]*l.s[2]];};
 for(let i=0;i<nodes.length;i++)visit(i);
 return {position:world,rotation:wq,scale:ws,parent};
}
