import test from 'node:test';
import assert from 'node:assert/strict';
import { executeReadOnlyTerminalBatch } from '../src/runner/terminal-batch-executor.mjs';
test('capture failure terminates diagnostic process group', async () => {
  const killed = [], groups = [];
  const result = await executeReadOnlyTerminalBatch({
    container: {exec: async () => ({pid: 123, kill: signal => killed.push(signal), stdout: {}, stderr: {}, exitCode: Promise.resolve(0)})},
    commands: [{id:'probe',command:'git --version',cwd:'/workspace',timeoutSeconds:5,executable:'git',argv:['--version']}],
    readHeadTail: async () => { throw Error('CAPTURE_FAILED'); },
    terminalText: () => '', maxOutputBytes:1024,
    terminateProcessGroup: async pid => groups.push(pid)
  });
  assert.deepEqual(killed,[9]);
  assert.deepEqual(groups,[123]);
  assert.equal(result.failedCount,1);
  assert.equal(result.status,'partial');
});

const diagnostic = {id:'probe',command:'git --version',cwd:'/workspace',timeoutSeconds:5,executable:'git',argv:['--version']};

test('abort during fence check prevents process dispatch', async () => {
  const controller = new AbortController();
  let dispatched = 0;
  const result = await executeReadOnlyTerminalBatch({
    container: {exec: async () => { dispatched++; throw Error('UNEXPECTED'); }},
    commands: [diagnostic], signal: controller.signal,
    assertCurrent: async () => controller.abort(),
    readHeadTail: async () => ({truncated:false}), terminalText: () => '', maxOutputBytes:1024
  });
  assert.equal(dispatched,0);
  assert.equal(result.commands[0].errorCode,'MISSION_RUN_FENCE_REJECTED');
});

test('abort during capture awaits one process group cleanup and cannot report success', async () => {
  const controller = new AbortController();
  let killed = 0, cleaned = 0;
  const result = await executeReadOnlyTerminalBatch({
    container: {exec: async () => ({pid:123,kill:()=>killed++,stdout:{},stderr:{},exitCode:Promise.resolve(0)})},
    commands:[diagnostic],signal:controller.signal,
    readHeadTail: async () => {controller.abort();return {truncated:false};},
    terminalText:()=>'',maxOutputBytes:1024,
    terminateProcessGroup:async () => {await new Promise(resolve=>setTimeout(resolve,10));cleaned++;}
  });
  assert.equal(killed,1);
  assert.equal(cleaned,1);
  assert.equal(result.commands[0].success,false);
  assert.equal(result.commands[0].errorCode,'MISSION_RUN_FENCE_REJECTED');
});
