import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createDurableObjectRunnerArtifactStore,
  RUNNER_ARTIFACT_MAX_FILE_BYTES,
  RUNNER_ARTIFACT_MAX_TOTAL_BYTES
} from '../src/runner/durable-object-runner-artifact-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value=rows.get(key); return value===undefined?undefined:structuredClone(value); },
    put(key,value) { rows.set(key,structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({prefix='' }={}) { return [...rows.entries()].filter(([key])=>key.startsWith(prefix)).map(([key,value])=>[key,structuredClone(value)])[Symbol.iterator](); }
  };
  return { kv, transactionSync(fn) { const before=new Map([...rows].map(([k,v])=>[k,structuredClone(v)])); try{return fn();}catch(error){rows=before;throw error;} } };
}
function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async head(key) {
      const row=objects.get(key);
      return row?{size:row.bytes.byteLength,customMetadata:structuredClone(row.customMetadata)}:null;
    },
    async put(key,bytes,options) {
      objects.set(key,{bytes:new Uint8Array(bytes),customMetadata:structuredClone(options.customMetadata),httpMetadata:structuredClone(options.httpMetadata)});
    },
    async get(key) {
      const row=objects.get(key);
      return row?{body:new Blob([row.bytes]).stream(),size:row.bytes.byteLength,customMetadata:structuredClone(row.customMetadata)}:null;
    },
    async delete(key) { objects.delete(key); }
  };
}
const digest = value => createHash('sha256').update(value).digest('hex');
const projectId='a'.repeat(32);
const identity = {
  jobId:'b'.repeat(32), missionId:'mission-01', taskId:'task-01',
  sourceCommitSha:'c'.repeat(40), workspaceSnapshotDigest:'d'.repeat(64),
  runnerId:'runner-a', attempt:1
};
function makeStore(storage=fakeStorage(),bucket=fakeBucket()) {
  return {store:createDurableObjectRunnerArtifactStore({storage,bucket,projectId}),storage,bucket};
}

test('stores immutable candidate files and a manifest bound to Mission, task, commit and input snapshot', async () => {
  const {store,bucket}=makeStore();
  const result=await store.put({...identity,files:[
    {path:'src/main.js',contentType:'text/javascript',bytes:new TextEncoder().encode('export const answer = 42;')},
    {path:'index.html',contentType:'text/html',bytes:new TextEncoder().encode('<main>ok</main>')}
  ]});
  assert.equal(result.fileCount,2);
  assert.equal(result.manifest.missionId,identity.missionId);
  assert.equal(result.manifest.taskId,identity.taskId);
  assert.equal(result.manifest.sourceCommitSha,identity.sourceCommitSha);
  assert.equal(result.manifest.workspaceSnapshotDigest,identity.workspaceSnapshotDigest);
  assert.equal(await store.has({artifactDigest:result.artifactDigest,jobId:identity.jobId}),true);
  assert.equal(bucket.objects.size,3);
  const loaded=await store.get({artifactDigest:result.artifactDigest,jobId:identity.jobId,missionId:identity.missionId,taskId:identity.taskId});
  assert.equal(loaded.files.length,2);
  assert.equal(new TextDecoder().decode(loaded.files.find(file=>file.path==='src/main.js').bytes),'export const answer = 42;');
  assert.equal(await store.get({artifactDigest:result.artifactDigest,jobId:'e'.repeat(32)}),null);
});

test('same candidate upload is idempotent and changed content creates a different digest', async () => {
  const {store,bucket}=makeStore();
  const files=[{path:'app.js',contentType:'text/javascript',bytes:new TextEncoder().encode('one')}];
  const first=await store.put({...identity,files});
  const again=await store.put({...identity,files});
  assert.equal(again.artifactDigest,first.artifactDigest);
  assert.equal(bucket.objects.size,2);
  const changed=await store.put({...identity,files:[{...files[0],bytes:new TextEncoder().encode('two')}]});
  assert.notEqual(changed.artifactDigest,first.artifactDigest);
  assert.equal(bucket.objects.size,4);
});

test('rejects unsafe, duplicate, empty and oversized candidate files before writing', async () => {
  const {store,bucket}=makeStore();
  const bytes=new TextEncoder().encode('ok');
  await assert.rejects(()=>store.put({...identity,files:[{path:'../secret',contentType:'text/plain',bytes}]}),/RUNNER_ARTIFACT_PATH_INVALID/);
  await assert.rejects(()=>store.put({...identity,files:[{path:'a.js',contentType:'text/plain',bytes},{path:'a.js',contentType:'text/plain',bytes}]}),/RUNNER_ARTIFACT_PATH_DUPLICATE/);
  const empty=await store.put({...identity,files:[{path:'empty.txt',contentType:'text/plain',bytes:new Uint8Array()}]});
  assert.equal(empty.fileCount,1);
  const storedBeforeInvalid = bucket.objects.size;
  await assert.rejects(()=>store.put({...identity,files:[{path:'a.js',contentType:'text/plain',bytes:new Uint8Array(RUNNER_ARTIFACT_MAX_FILE_BYTES+1)}]}),/RUNNER_ARTIFACT_FILE_SIZE_INVALID/);
  await assert.rejects(()=>store.put({...identity,files:[{path:'a.js',contentType:'text/plain',bytes:new Uint8Array(RUNNER_ARTIFACT_MAX_TOTAL_BYTES+1)}]}),/RUNNER_ARTIFACT_FILE_SIZE_INVALID/);
  assert.equal(bucket.objects.size,storedBeforeInvalid);
});

test('detects R2 object tampering when reading an artifact', async () => {
  const {store,bucket}=makeStore();
  const result=await store.put({...identity,files:[{path:'app.js',contentType:'text/javascript',bytes:new TextEncoder().encode('safe')}]});
  const key=[...bucket.objects.keys()].find(value=>value.endsWith('/files/'+digest(new TextEncoder().encode('safe'))));
  bucket.objects.get(key).bytes=new TextEncoder().encode('evil');
  await assert.rejects(()=>store.get({artifactDigest:result.artifactDigest}),/RUNNER_ARTIFACT_OBJECT_INTEGRITY_FAILED/);
});


test('Mission erasure removes only its candidate artifacts and is safe to retry', async () => {
  const {store,bucket}=makeStore();
  const first=await store.put({...identity,files:[{path:'app.js',contentType:'text/javascript',bytes:new TextEncoder().encode('one')}]});
  const other=await store.put({...identity,jobId:'e'.repeat(32),missionId:'mission-02',files:[{path:'app.js',contentType:'text/javascript',bytes:new TextEncoder().encode('two')}]});
  const erased=await store.eraseMission({missionId:'mission-01'});
  assert.deepEqual(erased,{erased:1,pending:0});
  assert.equal(await store.has({artifactDigest:first.artifactDigest}),false);
  assert.equal(await store.has({artifactDigest:other.artifactDigest}),true);
  assert.equal(bucket.objects.size,2);
  assert.deepEqual(await store.eraseMission({missionId:'mission-01'}),{erased:0,pending:0});
});

test('rejects malformed mission identity and refuses cross-project store construction', async () => {
  const {store}=makeStore();
  await assert.rejects(()=>store.put({...identity,taskId:'../task',files:[{path:'a',contentType:'text/plain',bytes:new Uint8Array([1])}]}),/RUNNER_ARTIFACT_TASK_ID_INVALID/);
  assert.throws(()=>createDurableObjectRunnerArtifactStore({storage:fakeStorage(),bucket:fakeBucket(),projectId:'wrong'}),/RUNNER_ARTIFACT_PROJECT_ID_INVALID/);
});
