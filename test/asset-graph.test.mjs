import test from 'node:test';
import assert from 'node:assert/strict';
import {compileAssetGraph} from '../src/asset3d/asset-graph.ts';
const material={name:'alloy',color:[.3,.5,.7],metallic:.8,roughness:.3};
const graph=()=>({schema:'nyaninja.asset-graph/v1',name:'asymmetric machine',cell:.08,materials:[material],joints:[{name:'base',parent:-1,head:[0,0,0]},{name:'arm',parent:0,head:[.4,0,0]}],primitives:[{kind:'ellipsoid',c:[0,0,0],r:[.5,.3,.3],joint:0,material:0,k:.02},{kind:'capsule',a:[.3,0,0],b:[.9,.4,0],ra:.12,rb:.08,joint:1,material:0,k:.02}],clips:[{name:'reach',duration:1,tracks:[{joint:1,euler:[[0,0,0],[0,0,1]]}]}]});
function json(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);assert.equal(d.getUint32(0,true),0x46546c67);assert.equal(d.getUint32(8,true),bytes.length);return JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+d.getUint32(12,true))));}
test('arbitrary graph exports deterministic mesh, skin, PBR and motion',()=>{const a=compileAssetGraph(graph());assert.deepEqual(a,compileAssetGraph(graph()));const j=json(a);assert.ok(j.meshes.length);assert.equal(j.skins[0].joints.length,2);assert.equal(j.animations[0].name,'reach');assert.equal(j.materials[0].pbrMetallicRoughness.metallicFactor,.8);});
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
 for(const q of [[0,0,0,0],[0,0,0,2],[0,0,NaN,1],[0,0,1]]){
  g.primitives[0].q=q;assert.throws(()=>compileAssetGraph(g),/ASSET_GRAPH_INVALID/);
 }
});
