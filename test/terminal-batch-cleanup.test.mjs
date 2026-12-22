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
