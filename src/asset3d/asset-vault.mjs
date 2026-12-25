// Unused publication path. Chat and Studio publish through the project asset store.
// This vault stays disconnected until its coordinator head methods exist and a
// migration proves it will not compete with that store.
// Immutable R2 payloads; the trusted coordinator owns the atomic head transaction.
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sha=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
export function createAssetVault({projectId,bucket,coordinator}){
 if(!id(projectId)||typeof bucket?.put!=='function'||typeof bucket?.get!=='function'||typeof coordinator?.readAssetHead!=='function'||typeof coordinator?.commitAssetHead!=='function'||typeof coordinator?.readAssetRevision!=='function')throw Error('ASSET_VAULT_BINDINGS_REQUIRED');
 const scope=(p,a)=>{if(p!==projectId||!id(a))throw Error('ASSET_SCOPE_MISMATCH');};
 const key=(a,v)=>'asset3d/v1/'+projectId+'/'+a+'/'+v;
 return {
 async readHead({projectId:p,assetId:a}){scope(p,a);return coordinator.readAssetHead({projectId:p,assetId:a});},
 async commitRevision({projectId:p,assetId:a,expectedParent,candidate,format,dna,motion}){
  scope(p,a);
  const r={...candidate.revision},bytes=new Uint8Array(candidate.bytes).slice(),graph=new TextEncoder().encode(candidate.graphJson);
  if(r.projectId!==p||r.assetId!==a||r.parentVersionId!==expectedParent||!digest(r.versionId)||!digest(r.glbSha256)||!digest(r.graphSha256)||format?.status!=='passed'||format.glbSha256!==r.glbSha256||dna?.revision?.projectId!==p||dna.revision.assetId!==a||dna.revision.graphSha256!==r.graphSha256||dna.revision.versionId!==r.versionId||dna.revision.glbSha256!==r.glbSha256)throw Error('ASSET_REVISION_INVALID');
  if(bytes.length>16*1024*1024||graph.length>2*1024*1024||await sha(bytes)!==r.glbSha256||await sha(graph)!==r.graphSha256||await sha(new TextEncoder().encode(JSON.stringify([p,a,expectedParent,r.graphSha256,r.glbSha256])))!==r.versionId)throw Error('ASSET_DIGEST_MISMATCH');
  if(!['measured','not_run'].includes(motion?.status)||!['projectId','assetId','versionId','parentVersionId','graphSha256','glbSha256'].every(field=>motion.revision?.[field]===r[field]))throw Error('ASSET_MOTION_REVISION_MISMATCH');
  const prefix=key(a,r.versionId);
  // Identical revision keys imply identical verified payloads. A failed CAS leaves only unreachable blobs.
  await bucket.put(prefix+'.glb',bytes,{httpMetadata:{contentType:'model/gltf-binary'},customMetadata:{sha256:r.glbSha256,projectId:p}});
  await bucket.put(prefix+'.json',graph,{httpMetadata:{contentType:'application/json'},customMetadata:{sha256:r.graphSha256,projectId:p}});
  // Confirm durable payloads before exposing a new head to Studio or simulation.
  for(const [suffix,expected,length] of [['.glb',r.glbSha256,bytes.length],['.json',r.graphSha256,graph.length]]){
   const object=await bucket.get(prefix+suffix);
   if(!object||object.size!==length)throw Error('ASSET_STORAGE_READBACK_FAILED');
   const stored=new Uint8Array(await object.arrayBuffer());
   if(stored.length!==length||await sha(stored)!==expected)throw Error('ASSET_STORAGE_READBACK_FAILED');
  }
  const result=await coordinator.commitAssetHead({projectId:p,assetId:a,expectedParent,revision:r,dna,motion,format});
  if(result?.committed!==true||result.versionId!==r.versionId||result.glbSha256!==r.glbSha256)throw Error('ASSET_COMMIT_UNCONFIRMED');
  return result;
 },
 async readGraph({projectId:p,assetId:a,versionId:v}){
  scope(p,a);if(!digest(v))throw Error('ASSET_VERSION_INVALID');
  const record=await coordinator.readAssetRevision({projectId:p,assetId:a,versionId:v});
  const r=record?.revision;
  if(r?.projectId!==p||r.assetId!==a||r.versionId!==v||!digest(r.graphSha256)||!digest(r.glbSha256))throw Error('ASSET_REVISION_UNAVAILABLE');
  if(await sha(new TextEncoder().encode(JSON.stringify([p,a,r.parentVersionId,r.graphSha256,r.glbSha256])))!==v)throw Error('ASSET_DIGEST_MISMATCH');
  const object=await bucket.get(key(a,v)+'.json');
  if(!object||!Number.isSafeInteger(object.size)||object.size<1||object.size>2*1024*1024)throw Error('ASSET_GRAPH_UNAVAILABLE');
  const bytes=new Uint8Array(await object.arrayBuffer());
  if(bytes.length!==object.size||await sha(bytes)!==r.graphSha256)throw Error('ASSET_DIGEST_MISMATCH');
  return {graph:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),revision:{...r}};
 },
 async readBytes({projectId:p,assetId:a,versionId:v}){
  scope(p,a);if(!digest(v))throw Error('ASSET_VERSION_INVALID');
  const record=await coordinator.readAssetRevision({projectId:p,assetId:a,versionId:v});
  const r=record?.revision;
  if(r?.projectId!==p||r.assetId!==a||r.versionId!==v||!digest(r.glbSha256))throw Error('ASSET_REVISION_UNAVAILABLE');
  const object=await bucket.get(key(a,v)+'.glb');
  if(!object||!Number.isSafeInteger(object.size)||object.size>16*1024*1024)throw Error('ASSET_BYTES_UNAVAILABLE');
  const bytes=new Uint8Array(await object.arrayBuffer());
  if(await sha(bytes)!==r.glbSha256)throw Error('ASSET_DIGEST_MISMATCH');
  return {bytes,sha256:r.glbSha256,projectId:p,assetId:a,versionId:v};
 }
 };
}
