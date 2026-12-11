import test from 'node:test';
import assert from 'node:assert/strict';
import { executeReadOnlyTerminalBatch } from '../src/runner/terminal-batch-executor.mjs';
import { validateTerminalBatchInput, readHeadTail, terminalText } from '../src/runner/terminal-session.mjs';

const stream = value => new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(value)); controller.close(); }
});

test('terminal batch runs independent allowlisted diagnostics concurrently on one imported container snapshot', async () => {
  const request = validateTerminalBatchInput({
    commands: [
      { id: 'status', command: 'git status --short' },
      { id: 'search', command: 'rg -n TODO src' },
      { id: 'version', command: 'node --version' }
    ]
  });
  let active = 0, maximum = 0;
  const calls = [];
  const container = {
    exec: async (argv, options) => {
      calls.push({ argv, options });
      active++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
      return {
        stdout: stream('stdout:' + argv.slice(-2).join(' ')),
        stderr: stream(''),
        exitCode: Promise.resolve(0)
      };
    }
  };
  const result = await executeReadOnlyTerminalBatch({
    container, commands: request.commands, readHeadTail, terminalText, maxOutputBytes: 40_000
  });
  assert.equal(maximum, 3);
  assert.equal(result.status, 'completed');
  assert.equal(result.commandCount, 3);
  assert.deepEqual(result.commands.map(item => item.id), ['status', 'search', 'version']);
  assert.ok(calls.every(call => call.argv[0] === 'timeout' && !call.argv.includes('bash')));
  assert.equal(result.commands[0].success, true);
});

test('one failed terminal diagnostic remains isolated while sibling diagnostics still settle', async () => {
  const request = validateTerminalBatchInput({
    commands: [{ id: 'ok', command: 'pwd' }, { id: 'bad', command: 'ls' }]
  });
  const container = {
    exec: async argv => {
      if (argv.includes('ls')) throw new Error('CONTAINER_COMMAND_UNAVAILABLE');
      return { stdout: stream('/workspace'), stderr: stream(''), exitCode: Promise.resolve(0) };
    }
  };
  const result = await executeReadOnlyTerminalBatch({
    container, commands: request.commands, readHeadTail, terminalText, maxOutputBytes: 40_000
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.commands.find(item => item.id === 'ok').success, true);
  assert.equal(result.commands.find(item => item.id === 'bad').errorCode, 'CONTAINER_COMMAND_UNAVAILABLE');
});
