import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createTreeManifest,compareTreeManifests} from '../src/integrity/tree-manifest.mjs';
test('manifest detects changed, missing and unexpected files',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'nyaninja-integrity-'));
 try {
  await mkdir(path.join(root,'src')); await writeFile(path.join(root,'src/a.mjs'),'alpha');
  const baseline=await createTreeManifest(root);
  assert.deepEqual(await createTreeManifest(root),baseline);
  await writeFile(path.join(root,'src/a.mjs'),'beta'); await writeFile(path.join(root,'new.txt'),'new');
  const drift=compareTreeManifests(baseline,await createTreeManifest(root));
  assert.equal(drift.ok,false); assert.deepEqual(drift.changed.map(x=>x.path),['src/a.mjs']); assert.deepEqual(drift.unexpected,['new.txt']);
  await rm(path.join(root,'src/a.mjs'));
  assert.deepEqual(compareTreeManifests(baseline,await createTreeManifest(root)).missing,['src/a.mjs']);
 } finally { await rm(root,{recursive:true,force:true}); }
});
test('manifest records symlinks but never follows them',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'nyaninja-link-')),outside=await mkdtemp(path.join(os.tmpdir(),'nyaninja-outside-'));
 try {
  await writeFile(path.join(outside,'secret.txt'),'private'); await symlink(outside,path.join(root,'linked'),'dir');
  const manifest=await createTreeManifest(root);
  assert.equal(manifest.entries.length,0); assert.deepEqual(manifest.skipped,[{path:'linked',reason:'symlink'}]);
 } finally { await rm(root,{recursive:true,force:true}); await rm(outside,{recursive:true,force:true}); }
});
