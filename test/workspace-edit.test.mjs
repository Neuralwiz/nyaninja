import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {applyExactReplacement,applyUnifiedPatch,createWorkspaceEditTools} from '../src/tools/workspace-edit.mjs';
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
test('precise replacement preserves all unrelated bytes in a 200 KB file',()=>{
 const source='prefix\n'+'x'.repeat(200000)+'\nold-value\nsuffix',result=applyExactReplacement(source,{oldString:'old-value',newString:'new-value'});
 assert.equal(result.matches,1);assert.equal(result.content,source.replace('old-value','new-value'));assert.equal(Buffer.byteLength(result.content),Buffer.byteLength(source));
});
test('replacement rejects missing and ambiguous matches unless replaceAll is explicit',()=>{
 assert.throws(()=>applyExactReplacement('abc',{oldString:'z',newString:'x'}),/MATCH_NOT_FOUND/);
 assert.throws(()=>applyExactReplacement('aba',{oldString:'a',newString:'x'}),/MATCH_NOT_UNIQUE/);
 assert.equal(applyExactReplacement('aba',{oldString:'a',newString:'x',replaceAll:true}).content,'xbx');
});
test('unified patch verifies context, counts and path while preserving final newline',()=>{
 const source='alpha\nbeta\ngamma\n',patch='--- a/src/file.mjs\n+++ b/src/file.mjs\n@@ -1,3 +1,3 @@\n alpha\n-beta\n+BETA\n gamma';
 assert.equal(applyUnifiedPatch(source,patch,'src/file.mjs'),'alpha\nBETA\ngamma\n');
 assert.throws(()=>applyUnifiedPatch(source,patch.replace('\n alpha','\n wrong'),'src/file.mjs'),/CONTEXT_MISMATCH|REMOVE_MISMATCH/);
 assert.throws(()=>applyUnifiedPatch(source,patch,'else.mjs'),/PATH_MISMATCH/);
});
test('workspace edit reads large files in chunks and writes with exact CAS',async()=>{
 let content='a'.repeat(199999)+'target'+'b'.repeat(10),current=sha(content),version=1;const offsets=[];
 const coordinator={async readWorkspaceFile({offset,maxChars}){offsets.push(offset);return{content:content.slice(offset,offset+maxChars),sha256:current,nextOffset:offset+maxChars<content.length?offset+maxChars:null};},async writeWorkspaceFile(input){assert.equal(input.expectedSha256,current);content=input.content;current=sha(content);return{sha256:current,version:++version};}};
 const events=[],tool=createWorkspaceEditTools({projectCoordinator:coordinator,emit:e=>events.push(e)}).find(x=>x.name==='workspace_edit_file');
 const result=await tool.execute({path:'src/large.mjs',oldString:'target',newString:'changed',expectedSha256:current});
 assert.equal(content,'a'.repeat(199999)+'changed'+'b'.repeat(10));assert.equal(result.status,'written');assert.equal(events.at(-1).diff.kind,'exact-replacement');
 assert.deepEqual(offsets,[0,24000,48000,72000,96000,120000,144000,168000,192000]);
});
test('stale SHA is rejected before mutation',async()=>{
 const content='safe',coordinator={async readWorkspaceFile(){return{content,sha256:sha(content),nextOffset:null};},async writeWorkspaceFile(){throw Error('MUST_NOT_WRITE');}};
 const tool=createWorkspaceEditTools({projectCoordinator:coordinator})[0];
 await assert.rejects(tool.execute({path:'safe.txt',oldString:'safe',newString:'unsafe',expectedSha256:'0'.repeat(64)}),/SHA256_CONFLICT/);
});
test('unified patch is persisted through the same CAS boundary',async()=>{
 let content='one\ntwo\nthree\n',current=sha(content);const coordinator={async readWorkspaceFile(){return{content,sha256:current,nextOffset:null};},async writeWorkspaceFile(input){assert.equal(input.expectedSha256,current);content=input.content;current=sha(content);return{sha256:current,version:2};}};
 const tool=createWorkspaceEditTools({projectCoordinator:coordinator})[1];
 const result=await tool.execute({path:'app.txt',expectedSha256:current,patch:'--- a/app.txt\n+++ b/app.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three'});
 assert.equal(result.operation,'patch');assert.equal(content,'one\nTWO\nthree\n');
});
