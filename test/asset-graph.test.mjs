import test from 'node:test';
import assert from 'node:assert/strict';
import {compileAssetGraph} from '../src/asset3d/asset-graph.ts';
const material={name:'alloy',color:[.3,.5,.7],metallic:.8,roughness:.3};
const graph=()=>({schema:'nyaninja.asset-graph/v1',name:'asymmetric machine',cell:.08,materials:[material],joints:[{name:'base',parent:-1,head:[0,0,0]},{name:'arm',parent:0,head:[.4,0,0]}],primitives:[{kind:'ellipsoid',c:[0,0,0],r:[.5,.3,.3],joint:0,material:0,k:.02},{kind:'capsule',a:[.3,0,0],b:[.9,.4,0],ra:.12,rb:.08,joint:1,material:0,k:.02}],clips:[{name:'reach',duration:1,tracks:[{joint:1,euler:[[0,0,0],[0,0,1]]}]}]});
function json(bytes){const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);assert.equal(d.getUint32(0,true),0x46546c67);assert.equal(d.getUint32(8,true),bytes.length);return JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+d.getUint32(12,true))));}
test('arbitrary graph exports deterministic mesh, skin, PBR and motion',()=>{const a=compileAssetGraph(graph());assert.deepEqual(a,compileAssetGraph(graph()));const j=json(a);assert.ok(j.meshes.length);assert.equal(j.skins[0].joints.length,2);assert.equal(j.animations[0].name,'reach');assert.equal(j.materials[0].pbrMetallicRoughness.metallicFactor,.8);});
test('static graph exports without skin',()=>{const g=graph();g.joints=[];g.clips=[];g.primitives.forEach(p=>p.joint=0);assert.equal(json(compileAssetGraph(g)).skins,undefined);});
test('rejects invalid joints, excessive voxel allocation and empty subtractive geometry',()=>{for(const mutate of [g=>g.joints[1].parent=1,g=>{g.cell=.025;g.primitives[0].c=[-8,-8,-8];g.primitives[1].b=[8,8,8];},g=>g.primitives.forEach(p=>p.sub=true)]){const g=graph();mutate(g);assert.throws(()=>compileAssetGraph(g),/ASSET_GRAPH_INVALID/);}});
