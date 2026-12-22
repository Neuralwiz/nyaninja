import {buildAssetRevision} from './asset-revision.ts';
import {verifyAssetRevision} from './asset-verifier.mjs';
// Storage and validation are trusted host bindings, never model-provided arguments.
export function createAssetGraphTool({projectId,store,validateBytes}){
 if(!projectId||typeof store?.readHead!=='function'||typeof store?.commitRevision!=='function')throw Error('ASSET_HOST_BINDINGS_REQUIRED');
 return {
 name:'asset3d_create_revision',
 description:'Create or revise an arbitrary 3D asset from a complete morphology graph. Reuse the logical asset ID and exact current version when refining. Generates real GLB geometry, PBR factors, custom skeleton and authored rotation clips. Format verification is distinct from visual quality.',
 risk:'write',version:'1.0.0',capabilities:['workspace.write'],effects:['workspace.write'],
 inputSchema:{type:'object',properties:{assetId:{type:'string',minLength:1,maxLength:128},expectedParent:{type:['string','null']},graph:{type:'object',description:'nyaninja.asset-graph/v1: name, cell, materials, joints, primitives, clips. Complete graph, not executable code.'}},required:['assetId','expectedParent','graph'],additionalProperties:false},
 async execute({assetId,expectedParent,graph}){
  const parent=await store.readHead({projectId,assetId});
  if((parent?.versionId??null)!==expectedParent)throw Error('ASSET_REVISION_CONFLICT');
  const candidate=await buildAssetRevision({projectId,assetId,graph,parent,expectedParent});
  const format=await verifyAssetRevision(candidate,validateBytes);
  if(format.status!=='passed')return {status:format.status,revision:candidate.revision,format,persistence:'not_run',visual:'not_run'};
  const result=await store.commitRevision({projectId,assetId,expectedParent,candidate,format});
  if(result?.versionId!==candidate.revision.versionId||result?.glbSha256!==candidate.revision.glbSha256||result?.committed!==true)throw Error('ASSET_COMMIT_UNCONFIRMED');
  return {status:'passed',revision:candidate.revision,format,persistence:'passed',visual:'not_run',animation:'not_run'};
 }
 };
}
