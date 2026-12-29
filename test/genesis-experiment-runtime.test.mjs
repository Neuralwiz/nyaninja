import test from 'node:test';
import assert from 'node:assert/strict';
import {evolveBeam,createGenesisExperimentTool,renderGenesisBeamSummary} from '../src/core/genesis-experiment-runtime.mjs';
import {createDurableObjectProjectMemoryStore,selectProjectMemoryForMission} from '../src/core/project-memory.mjs';
const input={conditions:{lengthM:1,loadN:100,youngPa:70e9,densityKgM3:2700,maxStressPa:100e6,maxDeflectionM:.01},baseline:{id:'base',widthM:.04,heightM:.08},axes:[{metric:'massKg',unit:'kg',min:0,max:10,bins:4},{metric:'deflectionM',unit:'m',min:0,max:.01,bins:4}],generations:4,evaluationBudget:12};
test('Genesis improves feasible baseline within unique design budget and reproduces result',()=>{
 const r=evolveBeam(input);
 assert.ok(r.best.massKg<r.initial.massKg);
 assert.equal(r.best.feasible,true);
 assert.ok(r.evaluations<=12);
 assert.equal(r.replayMatches,true);
 assert.equal(r.independentVerification,'not_run');
 assert.equal(r.evolutionSha256,evolveBeam(input).evolutionSha256);
 assert.throws(()=>evolveBeam({...input,evaluationBudget:65}));
});
test('Operator capability emits bound evidence without claiming independent validation',async()=>{
 const events=[];
 const tool=createGenesisExperimentTool({emit:e=>events.push(e),projectId:'project'});
 const r=await tool.execute(input);
 assert.equal(r.status,'passed');
 assert.equal(events[0].evolutionSha256,r.evolutionSha256);
 assert.equal(r.worldState.projectId,'project');
 assert.equal(events[0].worldSha256,r.worldState.worldSha256);
 assert.ok(r.solverEvaluations>r.evaluations);
 assert.equal(events[0].independentVerification,'not_run');
 assert.equal(r.stored.status,'not_run');
});
test('a passed Genesis result is stored as project reference data for a later mission', async()=>{
 let rows = new Map();
 const storage = {
  kv: {
   get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
   put(key, value) { rows.set(key, structuredClone(value)); },
   delete(key) { return rows.delete(key); },
   list({ prefix = '' } = {}) { return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator](); }
  },
  transactionSync(callback) {
   const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
   try { return callback(); } catch (error) { rows = before; throw error; }
  }
 };
 const projectId = 'c'.repeat(32);
 const store = createDurableObjectProjectMemoryStore({ storage });
 const tool=createGenesisExperimentTool({
  emit:()=>{}, projectId, missionId:'mission-a', runId:'run-a', projectMemoryStore: store
 });
 const r=await tool.execute(input);
 assert.equal(r.status,'passed');
 assert.equal(r.stored.status,'stored');
 const later = selectProjectMemoryForMission(await store.list({ projectId }), { missionId: 'mission-b' });
 assert.equal(later.some(item => item.metadata?.schema === 'nyaninja/genesis-beam-memory/v1' && item.metadata.evolutionSha256 === r.evolutionSha256), true);
 assert.equal(later.find(item => item.metadata?.schema === 'nyaninja/genesis-beam-memory/v1').metadata.physicalValidation, 'not_run');
 assert.equal(later.find(item => item.metadata?.schema === 'nyaninja/genesis-beam-memory/v1').metadata.grantsPermission, false);
 assert.match(renderGenesisBeamSummary(later), /physicalValidation=not_run/);
 for (const budget of [13, 14, 15]) {
  await new Promise(resolve => setTimeout(resolve, 3));
  const next = await tool.execute({ ...input, evaluationBudget: budget });
  assert.equal(next.stored.status, 'stored');
  const active = await store.list({ projectId });
  assert.ok(active.length <= 3);
  assert.ok(renderGenesisBeamSummary(active).includes(next.evolutionSha256.slice(0, 12)));
 }
 const kept = await store.list({ projectId });
 assert.equal(kept.some(item => item.metadata.evolutionSha256 === r.evolutionSha256), false);
 assert.equal(renderGenesisBeamSummary([...kept].reverse()), renderGenesisBeamSummary(kept));
});
