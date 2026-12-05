import test from 'node:test';
import assert from 'node:assert/strict';
import { searchProjectWorkspace } from '../src/core/project-workspace-search.mjs';
function fixture(files){const reads=[];return{reads,readFile:async({path,maxChars})=>{reads.push(path);const content=files[path];return content===undefined?null:{content:content.slice(0,maxChars),sha256:'a'.repeat(64),version:3,nextOffset:content.length>maxChars?maxChars:null};}};}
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
