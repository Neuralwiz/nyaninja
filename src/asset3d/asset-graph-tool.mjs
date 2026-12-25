import {buildAssetRevision} from './asset-revision.ts';
import {verifyAssetRevision} from './asset-verifier.mjs';
import {deriveAssetDNA} from './asset-dna.mjs';
import {inspectMotion} from './motion-inspector.mjs';
import {deriveCreativeIdentity, extendAssetDnaWithCreativeIdentity} from '../core/creative-identity.mjs';
// Storage and validation are trusted host bindings, never model-provided arguments.
export function createAssetGraphTool({projectId,store,validateBytes}){
 if(!projectId||typeof store?.readHead!=='function'||typeof store?.commitRevision!=='function')throw Error('ASSET_HOST_BINDINGS_REQUIRED');
 return {
 name:'asset3d_create_revision',
 description:'Create or revise an arbitrary 3D asset from a complete morphology graph. Reuse the logical asset ID and exact current version when refining. Generates real GLB geometry, PBR factors, custom skeleton and authored rotation clips. Format verification is distinct from visual quality.',
 risk:'write',version:'1.0.0',capabilities:['workspace.write'],effects:['workspace.write'],
 inputSchema:{type:'object',properties:{assetId:{type:'string',minLength:1,maxLength:128},expectedParent:{type:['string','null']},graph:{type:'object',description:'nyaninja.asset-graph/v1: name, cell, materials, joints, primitives, clips. Complete graph, not executable code.'}},required:['assetId','expectedParent','graph'],additionalProperties:false},
 async execute({assetId,expectedParent,graph}){
  if(typeof assetId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(assetId)||!(expectedParent===null||typeof expectedParent==='string'&&/^[a-f0-9]{64}$/.test(expectedParent)))throw Error('ASSET_IDENTITY_INVALID');
  const parent=await store.readHead({projectId,assetId});
  if((parent?.versionId??null)!==expectedParent)throw Error('ASSET_REVISION_CONFLICT');
  const candidate=await buildAssetRevision({projectId,assetId,graph,parent,expectedParent});
  const format=await verifyAssetRevision(candidate,validateBytes);
  if(format.status!=='passed')return {status:format.status,revision:candidate.revision,format,persistence:'not_run',visual:'not_run'};
  const derived=await deriveAssetDNA(candidate);
  const dna=extendAssetDnaWithCreativeIdentity(derived, deriveCreativeIdentity({
    requirements:typeof graph?.name==='string'?graph.name:'',
    artifact:{joints:derived.joints.map(joint=>joint.name)}
  }));
  let motion;
  try{motion={...inspectMotion(candidate.bytes),revision:{...candidate.revision}};}catch(error){return {status:'not_run',revision:candidate.revision,format,motion:{status:'not_run',reason:String(error?.message||error).slice(0,160)},persistence:'not_run',visual:'not_run'};}
  const result=await store.commitRevision({projectId,assetId,expectedParent,candidate,format,dna,motion});
  if(result?.versionId!==candidate.revision.versionId||result?.glbSha256!==candidate.revision.glbSha256||result?.committed!==true)throw Error('ASSET_COMMIT_UNCONFIRMED');
  return {status:'passed',revision:candidate.revision,format,dna,motion,persistence:'passed',visual:'not_run',animation:'not_run'};
 }
 };
}

// Read the actual prior construction, never reconstruct it from a thumbnail or recipe label.
export function createAssetGraphReadTool({projectId,store}){
 if(typeof projectId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(projectId)||typeof store?.readHead!=='function'||typeof store?.readGraph!=='function')throw Error('ASSET_HOST_BINDINGS_REQUIRED');
 return {
 name:'asset3d_read_graph',description:'Read the exact verified construction graph of an existing asset revision. Omit versionId to read the current head. Use the returned versionId as expectedParent when revising the same asset.',
 risk:'read',version:'1.0.0',capabilities:['workspace.read'],effects:[],
 inputSchema:{type:'object',properties:{assetId:{type:'string',minLength:1,maxLength:128},versionId:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['assetId'],additionalProperties:false},
 async execute({assetId,versionId}){
  if(typeof assetId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(assetId))throw Error('ASSET_IDENTITY_INVALID');
  const version=versionId===undefined?(await store.readHead({projectId,assetId}))?.versionId:versionId;
  if(typeof version!=='string'||!/^[a-f0-9]{64}$/.test(version))throw Error('ASSET_REVISION_UNAVAILABLE');
  const result=await store.readGraph({projectId,assetId,versionId:version});
  if(result?.revision?.projectId!==projectId||result.revision.assetId!==assetId||result.revision.versionId!==version||!result.graph)throw Error('ASSET_REVISION_UNAVAILABLE');
  return {status:'passed',revision:result.revision,graph:result.graph};
 }
 };
}
