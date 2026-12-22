import {bindWorldAsset} from './asset-dna.mjs';
// Resolve trusted library records, never model-supplied DNA or arbitrary URLs.
export async function composeWorldAssets({projectId,instances,resolveRevision}){
 if(typeof resolveRevision!=='function'||!Array.isArray(instances)||instances.length>512)throw Error('WORLD_ASSET_INPUT_INVALID');
 const ids=new Set(),cache=new Map(),bindings=[];
 for(const item of instances){
  if(!item||typeof item.instanceId!=='string'||ids.has(item.instanceId))throw Error('WORLD_INSTANCE_DUPLICATE_OR_INVALID');
  ids.add(item.instanceId);
  if(typeof item.assetId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(item.assetId)||typeof item.versionId!=='string'||!/^[a-f0-9]{64}$/.test(item.versionId))throw Error('WORLD_ASSET_ID_INVALID');
  const key=JSON.stringify([item.assetId,item.versionId]);
  if(!cache.has(key)){
   const dna=await resolveRevision({projectId,assetId:item.assetId,versionId:item.versionId});
   if(dna?.revision?.projectId!==projectId||dna.revision.assetId!==item.assetId||dna.revision.versionId!==item.versionId)throw Error('WORLD_ASSET_REVISION_UNAVAILABLE');
   cache.set(key,dna);
  }
  bindings.push(bindWorldAsset({projectId,dna:cache.get(key),instanceId:item.instanceId,position:item.position,rotation:item.rotation,scale:item.scale,clip:item.clip}));
 }
 const dependencies=[...cache.values()].map(d=>({assetId:d.revision.assetId,versionId:d.revision.versionId,sha256:d.revision.glbSha256}));
 return {schema:'nyaninja.world-asset-manifest/v1',projectId,dependencies,instances:bindings,runtime:'not_run'};
}
