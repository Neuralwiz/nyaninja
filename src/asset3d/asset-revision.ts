import {compileAssetGraph} from './asset-graph.ts';
import type {AssetGraph} from './asset-graph.ts';
const sha=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
export interface AssetRevision {
 projectId:string;assetId:string;versionId:string;parentVersionId:string|null;graphSha256:string;glbSha256:string;
}
const id=(s:unknown)=>typeof s==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(s);
export async function buildAssetRevision({projectId,assetId,graph,parent=null,expectedParent=null}:{projectId:string;assetId:string;graph:AssetGraph;parent?:AssetRevision|null;expectedParent?:string|null}){
 if(!id(projectId)||!id(assetId))throw Error('ASSET_IDENTITY_INVALID');
 if(parent&&(parent.projectId!==projectId||parent.assetId!==assetId))throw Error('ASSET_SCOPE_MISMATCH');
 if((parent?.versionId??null)!==expectedParent)throw Error('ASSET_REVISION_CONFLICT');
 // Snapshot before asynchronous hashing: later edits cannot change the compiled revision.
 const snapshot=JSON.stringify(graph);
 if(snapshot.length>512000)throw Error('ASSET_GRAPH_TOO_LARGE');
 const bytes=compileAssetGraph(JSON.parse(snapshot));
 const graphSha256=await sha(new TextEncoder().encode(snapshot));
 const glbSha256=await sha(bytes);
 const parentVersionId=parent?.versionId??null;
 const versionId=await sha(new TextEncoder().encode(JSON.stringify([projectId,assetId,parentVersionId,graphSha256,glbSha256])));
 const revision=Object.freeze({projectId,assetId,versionId,parentVersionId,graphSha256,glbSha256});
 // Host must atomically compare-and-swap the persistent head and store immutable bytes.
 // This function produces a candidate only; it never claims persistence or visual verification.
 return {revision,graphJson:snapshot,bytes,verification:{compilation:'passed',visual:'not_run',animation:'not_run',persistence:'not_run'}};
}
