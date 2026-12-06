import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const html = await readFile(new URL('../demo/studio/index.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
const studio = html + '\n' + source;
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];

test('Studio external application script is deferred and parses as valid JavaScript', () => {
  assert.equal(scripts.length, 1, 'Studio should load one application asset');
  assert.match(html, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[0])).length, 0);
  assert.doesNotThrow(() => new Script(source, { filename: 'demo/studio/studio.js' }));
});

test('interrupted text missions recover automatically without a manual resume control', () => {
  assert.match(studio, /queueMicrotask\(\(\)=>resumeInterruptedChat\(pending,assistant\)\)/);
  assert.match(studio, /attempt<2/);
  assert.doesNotMatch(studio, /textContent="Återuppta körning"/);
  assert.match(studio, /recoveringMissionRunId/);
});

test('image-backed interrupted missions fail closed until the original image is attached again', () => {
  assert.match(studio, /pendingRun\.imageAttached/);
  assert.match(studio, /Originalbilden sparas inte i chattjournalen/);
});

test('recovered stream completion does not append the same assistant reply twice to chat context', () => {
  const recovered = source.slice(source.indexOf('onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})') - 160,
    source.indexOf('onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})') + 180);
  assert.match(recovered, /finishChatResponse/);
  assert.doesNotMatch(recovered, /chatHistory\.push/);
});

test('SSE frames received after the terminal done event cannot mutate or duplicate the completed turn', () => {
  const handle = source.slice(source.indexOf('const handle=frame=>'), source.indexOf('while(true){const {value,done}=await reader.read()', source.indexOf('const handle=frame=>')));
  assert.match(handle, /if\(finished\)return/);
  assert.match(handle, /finished=true;onDone\(payload\)/);
});
test('owner approval UI distinguishes an applied repair candidate from an approved-but-unapplied action', async () => {
  const source = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
  assert.match(source, /data\.application\?\.status==="applied"/);
  assert.match(source, /Reparationskandidaten applicerades atomiskt/);
  assert.match(source, /data\.permit\.status==="consumed"/);
  assert.match(source, /Fortsätt med bygge och verifiering/);
  assert.match(source, /Bygg om den applicerade reparationskandidaten/);
  assert.match(source, /gameplay-verifiering mot exakt det nya artifact-digestet/);
});
