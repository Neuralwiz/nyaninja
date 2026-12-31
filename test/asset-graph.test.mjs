import test from 'node:test';
import assert from 'node:assert/strict';
import {compileAssetGraph} from '../src/asset3d/asset-graph.ts';
const material={name:'alloy',color:[.3,.5,.7],metallic:.8,roughness:.3};
const graph=()=>({schema:'nyaninja.asset-graph/v1',name:'asymmetric machine',cell:.08,materials:[material],joints:[{name:'base',parent:-1,head:[0,0,0]},{name:'arm',parent:0,head:[.4,0,0]}],primitives:[{kind:'ellipsoid',c:[0,0,0],r:[.5,.3,.3],joint:0,material:0,k:.02},{kind:'capsule',a:[.3,0,0],b:[.9,.4,0],ra:.12,rb:.08,joint:1,material:0,k:.02}],clips:[{name:'reach',duration:1,tracks:[{joint:1,euler:[[0,0,0],[0,0,1]]}]}]});
function json(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);assert.equal(d.getUint32(0,true),0x46546c67);assert.equal(d.getUint32(8,true),bytes.length);return JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+d.getUint32(12,true))));}
test('arbitrary graph exports deterministic mesh, skin, PBR and motion',()=>{const a=compileAssetGraph(graph());assert.deepEqual(a,compileAssetGraph(graph()));const j=json(a);assert.ok(j.meshes.length);assert.equal(j.skins[0].joints.length,2);assert.equal(j.animations[0].name,'reach');assert.equal(j.materials[0].pbrMetallicRoughness.metallicFactor,.8);assert.equal(j.asset.extras.recipe.kind,'custom');});
test('static graph exports without skin',()=>{const g=graph();g.joints=[];g.clips=[];g.primitives.forEach(p=>p.joint=0);assert.equal(json(compileAssetGraph(g)).skins,undefined);});
test('rejects invalid joints, excessive voxel allocation and empty subtractive geometry',()=>{for(const mutate of [g=>g.joints[1].parent=1,g=>{g.cell=.025;g.primitives[0].c=[-8,-8,-8];g.primitives[1].b=[8,8,8];},g=>g.primitives.forEach(p=>p.sub=true)]){const g=graph();mutate(g);assert.throws(()=>compileAssetGraph(g),/ASSET_GRAPH_INVALID/);}});

test('creation pipeline binds DNA and measured motion to the committed revision',async()=>{
 const {createAssetGraphTool}=await import('../src/asset3d/asset-graph-tool.mjs');
 let head=null,commits=0;
 const store={readHead:async()=>head,commitRevision:async({expectedParent,candidate,dna,motion})=>{
  assert.equal(expectedParent,head?.versionId??null);
  assert.equal(dna.revision.glbSha256,candidate.revision.glbSha256);
  assert.equal(dna.clips[0].name,'reach');
  assert.equal(motion.status,'measured');
  head=candidate.revision;commits++;
  return {...head,committed:true};
 }};
 const tool=createAssetGraphTool({projectId:'test-project',store,validateBytes:async()=>({issues:{numErrors:0,numWarnings:0,messages:[],truncated:false}})});
 const first=await tool.execute({assetId:'machine',expectedParent:null,graph:graph()});
 assert.equal(first.status,'passed');assert.equal(first.visual,'not_run');
 await assert.rejects(tool.execute({assetId:'machine',expectedParent:null,graph:graph()}),/ASSET_REVISION_CONFLICT/);
 assert.equal(commits,1);
 const {bindWorldAsset}=await import('../src/asset3d/asset-dna.mjs');
 const binding=bindWorldAsset({projectId:'test-project',dna:first.dna,instanceId:'world-machine',clip:'reach'});
 assert.equal(binding.sha256,first.revision.glbSha256);
 assert.equal(binding.runtime,'not_run');
 assert.throws(()=>bindWorldAsset({projectId:'other',dna:first.dna,instanceId:'machine'}),/ASSET_SCOPE_MISMATCH/);
});

 test('oriented mechanical geometry is deterministic and rejects invalid quaternion input',()=>{
 const g=graph();g.primitives=[{kind:'box',c:[0,0,0],h:[.7,.15,.25],round:.04,joint:0,material:0,k:.02}];
 const axisAligned=compileAssetGraph(g);
 g.primitives[0].q=[0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)];
 const rotated=compileAssetGraph(g);
 assert.notDeepEqual(rotated,axisAligned);
 assert.deepEqual(rotated,compileAssetGraph(g));
 assert.ok(json(rotated).meshes.length);
 assert.deepEqual(compileAssetGraph({...g,primitives:[{...g.primitives[0],q:[0,0,0,2]}]}),compileAssetGraph({...g,primitives:[{...g.primitives[0],q:[0,0,0,1]}]}));
 for(const q of [[0,0,0,0],[0,0,NaN,1],[0,0,1]]){
  g.primitives[0].q=q;assert.throws(()=>compileAssetGraph(g),/ASSET_GRAPH_INVALID/);
 }
});

test('vault recovers exact construction graph and rejects corrupted storage',async()=>{
 const {createAssetVault}=await import('../src/asset3d/asset-vault.mjs');
 const {createAssetGraphTool}=await import('../src/asset3d/asset-graph-tool.mjs');
 const blobs=new Map(),records=new Map();let head=null;
 const bucket={put:async(k,b)=>{blobs.set(k,new Uint8Array(b).slice());},get:async k=>{const b=blobs.get(k);return b?{size:b.length,arrayBuffer:async()=>b.slice().buffer}:null;}};
 const coordinator={readAssetHead:async()=>head,readAssetRevision:async({versionId})=>records.get(versionId),commitAssetHead:async record=>{head=record.revision;records.set(head.versionId,record);return {...head,committed:true};}};
 const store=createAssetVault({projectId:'test-project',bucket,coordinator});
 const tool=createAssetGraphTool({projectId:'test-project',store,validateBytes:async()=>({issues:{numErrors:0,numWarnings:0,messages:[],truncated:false}})});
 const original=graph();const result=await tool.execute({assetId:'machine',expectedParent:null,graph:original});
 const query={projectId:'test-project',assetId:'machine',versionId:result.revision.versionId};
 const recovered=await store.readGraph(query);assert.deepEqual(recovered.graph,original);assert.deepEqual(recovered.revision,result.revision);
 recovered.graph.name='revised machine';
 const next=await tool.execute({assetId:'machine',expectedParent:query.versionId,graph:recovered.graph});
 assert.equal(next.revision.parentVersionId,query.versionId);assert.deepEqual((await store.readGraph(query)).graph,original);
 await assert.rejects(store.readGraph({...query,projectId:'other'}),/ASSET_SCOPE_MISMATCH/);
 const key='asset3d/v1/test-project/machine/'+query.versionId+'.json';blobs.get(key)[0]^=1;
 await assert.rejects(store.readGraph(query),/ASSET_DIGEST_MISMATCH/);
});

test('graph read tool resolves current revision and preserves explicit historical identity',async()=>{
 const {createAssetGraphReadTool}=await import('../src/asset3d/asset-graph-tool.mjs');
 const current='a'.repeat(64),historical='b'.repeat(64);let reads=0;
 const store={readHead:async()=>({versionId:current}),readGraph:async({projectId,assetId,versionId})=>{reads++;return {revision:{projectId,assetId,versionId},graph:graph()};}};
 const tool=createAssetGraphReadTool({projectId:'test-project',store});
 assert.equal((await tool.execute({assetId:'machine'})).revision.versionId,current);
 assert.equal((await tool.execute({assetId:'machine',versionId:historical})).revision.versionId,historical);
 await assert.rejects(tool.execute({assetId:'../other'}),/ASSET_IDENTITY_INVALID/);
 await assert.rejects(tool.execute({assetId:'machine',versionId:null}),/ASSET_REVISION_UNAVAILABLE/);
 assert.equal(reads,2);
 store.readGraph=async()=>({revision:{projectId:'other',assetId:'machine',versionId:current},graph:graph()});
 await assert.rejects(tool.execute({assetId:'machine'}),/ASSET_REVISION_UNAVAILABLE/);
});

 test('chat graph compiler creates its first source in an empty workspace and reuses it', async()=>{
 const {createChatAssetTools}=await import('../src/core/chat-asset-tools.mjs');
 const {createHash}=await import('node:crypto');
 const digest=value=>createHash('sha256').update(value).digest('hex');
 const files=new Map(),assets=new Map(),blobs=new Map();let writes=0;
 const projectId='a'.repeat(32);
 const coordinator={
  listProjectAssets:async()=>[...assets.values()],
  getProjectAsset:async({assetId})=>assets.get(assetId),
  putProjectAsset:async input=>{const row={...input,sha256:digest(input.bytes),objectKey:input.assetId};assets.set(input.assetId,row);blobs.set(input.assetId,input.bytes);return row;},
  getWorkspaceReferenceSnapshot:async()=>({files:[...files.values()]}),
  writeWorkspaceFile:async({path,content,mode='replace',expectedSha256,missionRunFence})=>{
   assert.equal(mode,'create');assert.equal(expectedSha256,null);assert.equal(missionRunFence,'test-fence');assert.equal(files.has(path),false);
   const row={path,content,sha256:digest(content)};files.set(path,row);writes++;return row;
  },
  readWorkspaceFile:async({path})=>{assert.ok(files.has(path));return files.get(path);}
 };
 const bucket={get:async key=>({arrayBuffer:async()=>Uint8Array.from(blobs.get(key)).buffer})};
 const tool=createChatAssetTools({projectId,projectCoordinator:coordinator,bucket,getMissionRunFence:()=> 'test-fence'}).find(t=>t.name==='chat_asset_compile_graph');
 const first=await tool.execute({graph:graph()});assert.equal(first.status,'candidate_stored');assert.equal(first.graphSha256,files.get(first.graphPath).sha256);
 const second=await tool.execute({graph:graph()});assert.equal(second.assetId,first.assetId);assert.equal(writes,3);assert.equal(first.independentVerification,'not_run');assert.equal(first.assetDna.schema,'nyaninja.asset-dna/v1');
 const missing=await tool.execute({graph:graph(),baselineId:'candidate-missing-baseline'});
 assert.equal(missing.status,'not_run');
 assert.equal(missing.reason,'CHAT_ASSET_BASELINE_NOT_FOUND');
 assert.equal(missing.continueMission,true);
 assert.equal(assets.size,1);
 });

 test('revision comparison records clip and motion observations without claiming improvement', async()=>{
 const {createChatAssetTools}=await import('../src/core/chat-asset-tools.mjs');
 const {createHash}=await import('node:crypto');
 const digest=value=>createHash('sha256').update(value).digest('hex');
 const files=new Map(),assets=new Map(),blobs=new Map();
 const projectId='a'.repeat(32);
 const coordinator={
  listProjectAssets:async()=>[...assets.values()],
  getProjectAsset:async({assetId})=>assets.get(assetId),
  putProjectAsset:async input=>{const row={...input,sha256:digest(input.bytes),objectKey:input.assetId,contentType:'model/gltf-binary'};assets.set(input.assetId,row);blobs.set(input.assetId,input.bytes);return row;},
  getWorkspaceReferenceSnapshot:async()=>({files:[...files.values()]}),
  writeWorkspaceFile:async({path,content})=>{const row={path,content,sha256:digest(content)};files.set(path,row);return row;},
  readWorkspaceFile:async({path})=>files.get(path)
 };
 const bucket={get:async key=>({arrayBuffer:async()=>Uint8Array.from(blobs.get(key)).buffer})};
 const tools=createChatAssetTools({projectId,projectCoordinator:coordinator,bucket,getMissionRunFence:()=> 'test-fence'});
 const compile=tools.find(t=>t.name==='chat_asset_compile_graph');
 const compare=tools.find(t=>t.name==='chat_asset_compare_revisions');
 const first=await compile.execute({graph:graph()});
 const revised=graph(); revised.clips=[{name:'reach',duration:1.2,tracks:[{joint:1,euler:[[0,0,0],[0,0,1.2]]}]}];
 const second=await compile.execute({graph:revised,baselineId:first.assetId});
 assert.equal(second.revisionObservation.baselineSha256,first.sha256);
 assert.equal(second.revisionObservation.improvement,'not_verified');
 assert.equal(second.revisionObservation.visualQuality,'not_run');
 const comparison=await compare.execute({baselineId:first.assetId,candidateId:second.assetId});
 assert.equal(comparison.improvement,'not_verified');
 assert.equal(comparison.visualEvidence,'not_run');
 assert.equal(comparison.motionComparison.causalConclusion,'not_established');
 assert.equal(comparison.motionComparison.quality,'not_verified');
 assert.equal(comparison.motionComparison.baselineSha256,first.sha256);
 assert.equal(comparison.motionComparison.candidateSha256,second.sha256);
 });
