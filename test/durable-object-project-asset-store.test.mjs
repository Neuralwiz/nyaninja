import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDurableObjectProjectAssetStore, PROJECT_ASSET_MAX_BYTES } from '../src/core/durable-object-project-asset-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value=rows.get(key); return value===undefined?undefined:structuredClone(value); },
    put(key,value) { rows.set(key,structuredClone(value)); },
    list({prefix='' }={}) { return [...rows.entries()].filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k,structuredClone(v)])[Symbol.iterator](); }
  };
  return { kv, transactionSync(fn) { const before=new Map([...rows].map(([k,v])=>[k,structuredClone(v)])); try{return fn();}catch(e){rows=before;throw e;} } };
}
function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    async head(key) { const row=objects.get(key); return row?{size:row.bytes.length,customMetadata:row.customMetadata}:null; },
    async put(key,bytes,options) { objects.set(key,{bytes:new Uint8Array(bytes),customMetadata:options.customMetadata,httpMetadata:options.httpMetadata}); },
    async get(key) { const row=objects.get(key); return row?{body:new Blob([row.bytes]).stream(),size:row.bytes.length,customMetadata:row.customMetadata,httpMetadata:row.httpMetadata}:null; }
  };
}
const png = new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function makeStore(storage=fakeStorage(),bucket=fakeBucket()) {
  return {store:createDurableObjectProjectAssetStore({storage,bucket,projectId:'a'.repeat(32)}),storage,bucket};
}

test('stores binary image bytes in R2 and metadata in the project store', async () => {
  const {store,bucket}=makeStore();
  const row=await store.putAsset({assetId:'iron-warden',kind:'character',role:'Main hero portrait',path:'public/assets/iron-warden.png',contentType:'image/png',bytes:png});
  assert.equal(row.sha256,hash(png));
  assert.equal(row.size,png.byteLength);
  assert.equal(row.version,1);
  assert.equal(bucket.objects.size,1);
  assert.equal((await store.getAsset({assetId:'iron-warden'})).objectKey,row.objectKey);
  assert.equal((await store.getAssetByPath({path:'public/assets/iron-warden.png'})).assetId,'iron-warden');
  assert.equal((await store.listAssets()).length,1);
});

test('requires compare-and-swap when replacing an asset and preserves prior object bytes', async () => {
  const {store,bucket}=makeStore();
  const first=await store.putAsset({assetId:'iron-warden',kind:'character',role:'Hero',path:'public/assets/iron-warden.png',contentType:'image/png',bytes:png});
  const replacement=new Uint8Array([...png,1,2,3]);
  await assert.rejects(()=>store.putAsset({assetId:'iron-warden',kind:'character',role:'Hero',path:'public/assets/iron-warden.png',contentType:'image/png',bytes:replacement}),/PROJECT_ASSET_CONCURRENT_MODIFICATION/);
  const next=await store.putAsset({assetId:'iron-warden',kind:'character',role:'Hero',path:'public/assets/iron-warden.png',contentType:'image/png',bytes:replacement,expectedSha256:first.sha256});
  assert.equal(next.version,2);
  assert.equal(bucket.objects.size,2);
  assert.equal((await store.getAsset({assetId:'iron-warden'})).sha256,next.sha256);
  assert.equal((await store.getAssetRevision({assetId:'iron-warden',version:1})).sha256,first.sha256);
  assert.equal((await store.getAssetRevision({assetId:'iron-warden',version:2})).sha256,next.sha256);
});

test('rejects MIME spoofing, unsafe paths and unsupported binary formats', async () => {
  const {store}=makeStore();
  await assert.rejects(()=>store.putAsset({assetId:'fake-image',kind:'prop',role:'Fake',path:'public/assets/fake.png',contentType:'image/png',bytes:new Uint8Array([1,2,3])}),/PROJECT_ASSET_CONTENT_SIGNATURE_INVALID/);
  await assert.rejects(()=>store.putAsset({assetId:'path-escape',kind:'prop',role:'Escape',path:'public/assets/../secret.png',contentType:'image/png',bytes:png}),/PROJECT_ASSET_PATH_INVALID/);
  await assert.rejects(()=>store.putAsset({assetId:'svg',kind:'prop',role:'Unsupported',path:'public/assets/inline.svg',contentType:'image/svg+xml',bytes:png}),/PROJECT_ASSET_CONTENT_TYPE_UNSUPPORTED/);
});

test('rejects path collisions and corrupt content-addressed R2 objects', async () => {
  const {store,bucket}=makeStore();
  await store.putAsset({assetId:'hero',kind:'character',role:'Hero',path:'public/assets/shared.png',contentType:'image/png',bytes:png});
  await assert.rejects(()=>store.putAsset({assetId:'enemy',kind:'enemy',role:'Enemy',path:'public/assets/shared.png',contentType:'image/png',bytes:png}),/PROJECT_ASSET_PATH_ALREADY_CLAIMED/);
  const digest=hash(png),key='projects/'+'a'.repeat(32)+'/assets/'+digest;
  bucket.objects.set(key,{bytes:png,customMetadata:{sha256:'0'.repeat(64),projectId:'a'.repeat(32)}});
  await assert.rejects(()=>store.putAsset({assetId:'other',kind:'prop',role:'Other',path:'public/assets/other.png',contentType:'image/png',bytes:png}),/PROJECT_ASSET_OBJECT_INTEGRITY_CONFLICT/);
});

test('rejects objects exceeding the hard byte limit before storage', async () => {
  const {store,bucket}=makeStore();
  const huge=new Uint8Array(PROJECT_ASSET_MAX_BYTES+1);
  await assert.rejects(()=>store.putAsset({assetId:'huge',kind:'prop',role:'Huge',path:'public/assets/huge.png',contentType:'image/png',bytes:huge}),/PROJECT_ASSET_SIZE_INVALID/);
  assert.equal(bucket.objects.size,0);
});


test('releases an old public path when an asset is moved to a new path', async () => {
  const {store}=makeStore();
  const first=await store.putAsset({assetId:'hero',kind:'character',role:'Hero',path:'public/assets/hero.png',contentType:'image/png',bytes:png});
  await store.putAsset({assetId:'hero',kind:'character',role:'Hero',path:'public/assets/hero-v2.png',contentType:'image/png',bytes:new Uint8Array([...png,1]),expectedSha256:first.sha256});
  assert.equal(await store.getAssetByPath({path:'public/assets/hero.png'}),null);
  const next=await store.putAsset({assetId:'enemy',kind:'enemy',role:'Enemy',path:'public/assets/hero.png',contentType:'image/png',bytes:new Uint8Array([...png,2])});
  assert.equal(next.path,'public/assets/hero.png');
});

test('persists validated game-object and animation-frame bindings', async () => {
  const {store}=makeStore();
  const binding={gameObjectId:'iron-warden',animationState:'walk',sequenceId:'iron-warden-walk',frameIndex:0};
  const row=await store.putAsset({assetId:'iron-walk-00',kind:'character',role:'Hero walk frame 0',path:'public/assets/iron-walk-00.png',contentType:'image/png',bytes:png,binding});
  assert.deepEqual(row.binding,binding);
  assert.deepEqual((await store.getAsset({assetId:'iron-walk-00'})).binding,binding);
  await assert.rejects(()=>store.putAsset({
    assetId:'bad-frame',kind:'character',role:'Broken frame',path:'public/assets/bad-frame.png',
    contentType:'image/png',bytes:png,binding:{gameObjectId:'iron-warden',animationState:'walk'}
  }),/PROJECT_ASSET_ANIMATION_BINDING_INVALID/);
});

test('persists validated game-object and animation-frame bindings', async () => {
  const {store}=makeStore();
  const binding={gameObjectId:'iron-warden',animationState:'walk',sequenceId:'iron-warden-walk',frameIndex:0};
  const row=await store.putAsset({assetId:'iron-walk-00',kind:'character',role:'Hero walk frame 0',path:'public/assets/iron-walk-00.png',contentType:'image/png',bytes:png,binding});
  assert.deepEqual(row.binding,binding);
  assert.deepEqual((await store.getAsset({assetId:'iron-walk-00'})).binding,binding);
  await assert.rejects(()=>store.putAsset({
    assetId:'bad-frame',kind:'character',role:'Broken frame',path:'public/assets/bad-frame.png',
    contentType:'image/png',bytes:png,binding:{gameObjectId:'iron-warden',animationState:'walk'}
  }),/PROJECT_ASSET_ANIMATION_BINDING_INVALID/);
});

test('persists normalized sprite pivots and rejects invalid anchor metadata', async () => {
  const {store}=makeStore();
  const binding={gameObjectId:'iron-warden',animationState:'walk',sequenceId:'iron-warden-walk',frameIndex:0,pivot:{x:0.5,y:0.94}};
  const row=await store.putAsset({assetId:'iron-walk-pivot',kind:'character',role:'Hero walk frame',path:'public/assets/iron-walk-pivot.png',contentType:'image/png',bytes:png,binding});
  assert.deepEqual(row.binding.pivot,{x:0.5,y:0.94});
  await assert.rejects(()=>store.putAsset({assetId:'bad-pivot',kind:'character',role:'Invalid anchor',path:'public/assets/bad-pivot.png',contentType:'image/png',bytes:png,binding:{gameObjectId:'iron-warden',pivot:{x:1.1,y:0.5}}}),/PROJECT_ASSET_BINDING_PIVOT_INVALID/);
});

test('stores product visuals in the same R2 project asset store without game-object bindings', async () => {
  const {store}=makeStore();
  const row=await store.putAsset({
    assetId:'landing-hero',scope:'product',kind:'background',role:'Website hero visual',
    path:'public/assets/landing-hero.png',contentType:'image/png',bytes:png
  });
  assert.equal(row.scope,'product');
  assert.equal(row.binding,null);
  assert.equal((await store.getAsset({assetId:'landing-hero'})).scope,'product');
  assert.equal((await store.getAssetByPath({path:'public/assets/landing-hero.png'})).scope,'product');
  await assert.rejects(()=>store.putAsset({
    assetId:'bad-product-asset',scope:'product',kind:'icon',role:'Invalid game binding',
    path:'public/assets/bad-product-asset.png',contentType:'image/png',bytes:png,
    binding:{gameObjectId:'hero'}
  }),/PROJECT_PRODUCT_ASSET_BINDING_INVALID/);
  await assert.rejects(()=>store.putAsset({
    assetId:'bad-scope',scope:'web',kind:'icon',role:'Invalid scope',
    path:'public/assets/bad-scope.png',contentType:'image/png',bytes:png
  }),/PROJECT_ASSET_SCOPE_INVALID/);
});

test('asset scope cannot be silently changed during a compare-and-swap update', async () => {
  const {store}=makeStore();
  const first=await store.putAsset({
    assetId:'shared-id',scope:'product',kind:'icon',role:'Product icon',
    path:'public/assets/shared-id.png',contentType:'image/png',bytes:png
  });
  await assert.rejects(()=>store.putAsset({
    assetId:'shared-id',scope:'game',kind:'prop',role:'Reclassified asset',
    path:'public/assets/shared-id.png',contentType:'image/png',bytes:new Uint8Array([...png,1]),
    expectedSha256:first.sha256,binding:{gameObjectId:'hero'}
  }),/PROJECT_ASSET_SCOPE_IMMUTABLE/);
});


test('deletion is compare-and-swap protected, retains history and R2 bytes, and releases project quota and path', async () => {
  const {store,storage,bucket}=makeStore();
  const first=await store.putAsset({
    assetId:'hero',kind:'character',role:'Hero',path:'public/assets/hero.png',
    contentType:'image/png',bytes:png
  });
  assert.throws(()=>store.deleteAsset({assetId:'hero',expectedSha256:'0'.repeat(64)}),
    /PROJECT_ASSET_CONCURRENT_MODIFICATION/);
  const deleted=await store.deleteAsset({assetId:'hero',expectedSha256:first.sha256});
  assert.equal(deleted.deleted,true);
  assert.equal(deleted.version,2);
  assert.equal(deleted.revision,2);
  assert.equal(deleted.r2ObjectRetained,true);
  assert.equal(await store.getAsset({assetId:'hero'}),null);
  assert.equal(await store.getAssetByPath({path:'public/assets/hero.png'}),null);
  assert.equal((await store.listAssets()).length,0);
  assert.deepEqual(storage.kv.get('nyaninja:assets:meta'),{revision:2,assetCount:0,totalBytes:0});
  assert.equal(bucket.objects.size,1);
  assert.throws(()=>store.deleteAsset({assetId:'hero',expectedSha256:first.sha256}),
    /PROJECT_ASSET_NOT_FOUND/);
  const reused=await store.putAsset({
    assetId:'hero',kind:'character',role:'Hero restored',path:'public/assets/hero.png',
    contentType:'image/png',bytes:new Uint8Array([...png,1])
  });
  assert.equal(reused.version,3);
  assert.equal((await store.getAssetByPath({path:'public/assets/hero.png'})).assetId,'hero');
});
