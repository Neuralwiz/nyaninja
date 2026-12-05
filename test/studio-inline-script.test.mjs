import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const html = await readFile(new URL('../demo/studio/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];

test('Studio inline JavaScript parses as valid JavaScript', () => {
  assert.equal(scripts.length, 1, 'Studio should have one application script');
  assert.doesNotThrow(() => new Script(scripts[0][1], { filename: 'demo/studio/index.html' }));
});

test('interrupted text missions recover automatically without a manual resume control', () => {
  assert.match(html, /queueMicrotask\(\(\)=>resumeInterruptedChat\(pending,assistant\)\)/);
  assert.match(html, /attempt<2/);
  assert.doesNotMatch(html, /textContent="Återuppta körning"/);
  assert.match(html, /recoveringMissionRunId/);
});

test('image-backed interrupted missions fail closed until the original image is attached again', () => {
  assert.match(html, /pendingRun\.imageAttached/);
  assert.match(html, /Originalbilden sparas inte i chattjournalen/);
});

test('recovered stream completion does not append the same assistant reply twice to chat context', () => {
  const recovered = html.slice(html.indexOf('onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})') - 160,
    html.indexOf('onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})') + 180);
  assert.match(recovered, /finishChatResponse/);
  assert.doesNotMatch(recovered, /chatHistory\.push/);
});

test('SSE frames received after the terminal done event cannot mutate or duplicate the completed turn', () => {
  const handle = html.slice(html.indexOf('const handle=frame=>'), html.indexOf('while(true){const {value,done}=await reader.read()', html.indexOf('const handle=frame=>')));
  assert.match(handle, /if\(finished\)return/);
  assert.match(handle, /finished=true;onDone\(payload\)/);
});
