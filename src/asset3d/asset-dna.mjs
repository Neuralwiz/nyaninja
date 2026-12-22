import {readGlb,readAccessor} from '../../demo/studio/asset3d/asset-gltf-core.js';
const sha=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
// Derived identity, not a second store or a model-authored claim.
export async function deriveAssetDNA(candidate){
 const {revision,graphJson}=candidate,bytes=new Uint8Array(candidate.bytes).slice();
 if(await sha(bytes)!==revision.glbSha256||await sha(new TextEncoder().encode(graphJson))!==revision.graphSha256)throw Error('ASSET_DNA_DIGEST_MISMATCH');
 const {doc,bin}=readGlb(bytes);
 const clips=(doc.animations||[]).map((a,i)=>({index:i,name:a.name??'clip-'+i,loop:a.extras?.loop===true,events:a.extras?.events??[],tags:a.extras?.tags??[],duration:Math.max(0,...a.samplers.map(s=>{const t=readAccessor(doc,bin,s.input);return t[t.length-1]}))}));
 const joints=(doc.skins||[]).flatMap(s=>s.joints.map(i=>({index:i,name:doc.nodes[i]?.name??String(i)})));
 return {schema:'nyaninja.asset-dna/v1',revision:{...revision},format:'glb',clips,joints,materials:(doc.materials||[]).map((m,i)=>({index:i,name:m.name??'material-'+i})),verification:{runtime:'not_run',visual:'not_run'}};
}
// A world instance references immutable bytes. Placement never mutates the source.
export function bindWorldAsset({projectId,dna,instanceId,position=[0,0,0],rotation=[0,0,0],scale=[1,1,1],clip=null}){
 if(dna?.schema!=='nyaninja.asset-dna/v1'||dna.revision?.projectId!==projectId)throw Error('ASSET_SCOPE_MISMATCH');
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(instanceId)||! /^[a-f0-9]{64}$/.test(dna.revision.glbSha256)||! /^[a-f0-9]{64}$/.test(dna.revision.versionId))throw Error('ASSET_BINDING_INVALID');
 const vec=(v,min,max)=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isFinite(n)&&n>=min&&n<=max);
 if(!vec(position,-100000,100000)||!vec(rotation,-Math.PI*2,Math.PI*2)||!vec(scale,.001,1000))throw Error('ASSET_TRANSFORM_INVALID');
 if(clip!==null&&!dna.clips.some(c=>c.name===clip))throw Error('ASSET_CLIP_MISSING');
 return {schema:'nyaninja.world-asset-binding/v1',instanceId,projectId,assetId:dna.revision.assetId,versionId:dna.revision.versionId,sha256:dna.revision.glbSha256,position:[...position],rotation:[...rotation],scale:[...scale],clip,runtime:'not_run'};
}
