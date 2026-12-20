import test from 'node:test';
import assert from 'node:assert/strict';
import { searchProjectWorkspace } from '../src/core/project-workspace-search.mjs';
function fixture(files){const reads=[];return{reads,readFile:async({path,offset=0,maxChars})=>{reads.push(path);const content=files[path];return content===undefined?null:{content:content.slice(offset,offset+maxChars),sha256:'a'.repeat(64),version:3,nextOffset:content.length>offset+maxChars?offset+maxChars:null};}};}
test('workspace search finds symbols with line numbers and content identity',async()=>{
 const files={'src/player.js':'export function movePlayer() {}\nfunction attack() {}\nmovePlayer();','test/player.test.js':'test("movePlayer keeps velocity", () => {});','node_modules/pkg/index.js':'movePlayer','dist/app.js':'movePlayer','README.md':'Movement docs'};
 const f=fixture(files),r=await searchProjectWorkspace({files:Object.keys(files).map(path=>({path,sha256:'b'.repeat(64),version:2})),readFile:f.readFile,query:'movePlayer',maxResults:10});
 assert.equal(r.totalMatches,3);assert.equal(r.filesScanned,3);assert.equal(r.matches[0].path,'src/player.js');
 const source=r.matches.find(x=>x.path==='src/player.js');assert.equal(source.matches[0].line,1);assert.equal(source.sha256,'a'.repeat(64));assert.equal(source.version,3);
 assert.equal(f.reads.includes('node_modules/pkg/index.js'),false);assert.equal(f.reads.includes('dist/app.js'),false);
});
test('workspace search bounds result count and supports path prefixes',async()=>{
 const files={'src/a.js':'needle\nneedle','src/b.js':'needle','test/a.test.js':'needle'};
 const f=fixture(files),r=await searchProjectWorkspace({files:Object.keys(files).map(path=>({path})),readFile:f.readFile,query:'needle',pathPrefix:'src/',maxResults:1});
 assert.equal(r.totalMatches,3);assert.equal(r.returnedMatches,1);assert.equal(r.truncated,true);assert.ok(r.matches.every(x=>x.path.startsWith('src/')));
});
test('workspace search rejects invalid query and traversal prefix',async()=>{
 const f=fixture({});
 await assert.rejects(()=>searchProjectWorkspace({files:[],readFile:f.readFile,query:' '}),/PROJECT_WORKSPACE_SEARCH_INPUT_INVALID/);
 await assert.rejects(()=>searchProjectWorkspace({files:[],readFile:f.readFile,query:'x',pathPrefix:'../secret'}),/PROJECT_WORKSPACE_SEARCH_INPUT_INVALID/);
});

test('workspace search finds symbols beyond the first page with correct line identity',async()=>{
 const content='// filler\n'.repeat(1500)+'export function deepSymbol() {}';
 const f=fixture({'src/large.js':content});
 const r=await searchProjectWorkspace({files:[{path:'src/large.js'}],readFile:f.readFile,query:'deepSymbol'});
 assert.equal(r.matches[0].matches[0].line,1501);
 assert.equal(r.truncated,false);
});
test('unread files cannot masquerade as exhaustive search',async()=>{
 const r=await searchProjectWorkspace({files:[{path:'src/missing.js'}],readFile:async()=>{throw Error('unavailable')},query:'needle'});
 assert.equal(r.truncated,true);
 assert.deepEqual(r.unreadPaths,['src/missing.js']);
});

test('long source lines retain the actual match and neighboring context',async()=>{
 const line=' '.repeat(500)+'targetSymbol();';
 const f=fixture({'src/a.js':'function run() {\n'+line+'\n}'});
 const r=await searchProjectWorkspace({files:[{path:'src/a.js'}],readFile:f.readFile,query:'targetSymbol'});
 const hit=r.matches[0].matches[0];
 assert.equal(hit.column,501);assert.ok(hit.text.includes('targetSymbol'));
 assert.deepEqual(hit.contextBefore,['function run() {']);assert.deepEqual(hit.contextAfter,['}']);
});
test('a large early file cannot consume the entire search budget',async()=>{
 const f=fixture({'src/a.js':'x'.repeat(400000),'src/z.js':'targetSymbol()'});
 const r=await searchProjectWorkspace({files:[{path:'src/a.js'},{path:'src/z.js'}],readFile:f.readFile,query:'targetSymbol'});
 assert.equal(r.matches[0].path,'src/z.js');assert.equal(r.truncated,true);assert.ok(r.totalChars<=360000);
});

test('symbol navigation retains declarations and manifest-backed relative targets even when ordinary hits are capped',async()=>{
 const files={'src/a.js':"import { target } from './lib';\ntarget();",'src/lib.js':'export function target() {}','src/lib.ts':'export function target() {}','src/z.js':"import { target } from '../../outside';"};
 const f=fixture(files);
 const r=await searchProjectWorkspace({files:Object.keys(files).map(path=>({path})),readFile:f.readFile,query:'target',maxResults:2});
 assert.equal(r.returnedMatches,2);
 assert.deepEqual(r.declarationCandidates.map(x=>x.path),['src/lib.js','src/lib.ts']);
 assert.deepEqual(r.importCandidates[0].targetCandidates,['src/lib.js','src/lib.ts']);
 assert.deepEqual(r.importCandidates[1].targetCandidates,[]);
 assert.equal(r.declarationCandidates[0].sha256,'a'.repeat(64));
});
