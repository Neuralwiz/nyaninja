import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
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
      { id: 'version', command: 'node --version' },
      { id: 'python', command: 'python3 --version' },
      { id: 'files', command: 'ls src' },
      { id: 'root', command: 'pwd' }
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
  assert.equal(maximum, 4, 'six diagnostics are admitted but container fan-out stays bounded at four');
  assert.equal(result.status, 'completed');
  assert.equal(result.commandCount, 6);
  assert.deepEqual(result.commands.map(item => item.id), ['status', 'search', 'version', 'python', 'files', 'root']);
  for (const [i, call] of calls.entries()) {
    const item = request.commands[i];
    assert.deepEqual(call.argv.slice(0, 3), ['python3', '-I', '-c']);
    assert.deepEqual(call.argv.slice(4), [
      String(item.timeoutSeconds), item.executable, ...item.argv]);
    assert.equal(call.options.cwd, item.cwd);
  }
  assert.equal(result.commands[0].success, true);
});

test('terminal batch redacts credentials from command output before it reaches the model or journal', async () => {
  const request = validateTerminalBatchInput({
    commands: [{ id: 'inspect', command: 'pwd' }, { id: 'list', command: 'ls' }]
  });
  const container = {
    exec: async argv => ({
      stdout: stream(argv.includes('pwd') ? 'API_KEY=example-secret Bearer abcdef123456 xai-abcdefghijklmnopqrstuvwxyz' : 'ok'),
      stderr: stream(''),
      exitCode: Promise.resolve(0)
    })
  };
  const result = await executeReadOnlyTerminalBatch({
    container, commands: request.commands, readHeadTail, terminalText, maxOutputBytes: 40_000
  });
  assert.equal(result.commands[0].stdout, 'API_KEY=[redacted] Bearer [redacted] [redacted]');
  assert.equal(result.commands[1].stdout, 'ok');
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

const localSessionAvailable = process.platform === 'linux' && spawnSync('python3', ['--version']).status === 0;

test('real batch retains nonzero exit status with detached transport', { skip: !localSessionAvailable }, async () => {
  const request = validateTerminalBatchInput({ commands: [
    { id: 'ok', command: 'pwd' },
    { id: 'bad', command: 'ls nyaninja-regression-nonexistent-directory' }
  ] });
  const result = await executeReadOnlyTerminalBatch({
    container: {
      exec: async argv => {
        // Transport and command must own distinct sessions.
        const child = spawn(argv[0], argv.slice(1), { detached: true, cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
        return { stdout: Readable.toWeb(child.stdout), stderr: Readable.toWeb(child.stderr),
          exitCode: new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
          }) };
      }
    },
    commands: request.commands, readHeadTail, terminalText, maxOutputBytes: 40_000
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.commands[0].exitCode, 0);
  assert.equal(result.commands[1].success, false);
  assert.equal(result.commands[1].exitCode, 2);
  assert.match(result.commands[1].stderr, /nyaninja-regression-nonexistent-directory/);
});

test('fence cancellation waits for TERM-resistant descendants after leader exit', { skip: !localSessionAvailable, timeout: 10000 }, async () => {
  const controller = new AbortController();
  let descendant, transport;
  const container = {
    async exec(argv) {
      transport = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      transport.stdout.once('data', data => {
        descendant = Number(data.toString().trim());
        controller.abort();
      });
      return {
        kill: sig => transport.kill(sig),
        stdout: Readable.toWeb(transport.stdout), stderr: Readable.toWeb(transport.stderr),
        exitCode: new Promise(resolve => transport.once('exit', resolve))
      };
    }
  };
  const result = await executeReadOnlyTerminalBatch({
    container, signal: controller.signal, readHeadTail, terminalText, maxOutputBytes: 40000,
    commands: [{ id: 'group', executable: 'bash', argv: ['-c',
      '(trap "" TERM; echo "$BASHPID"; exec sleep 7) & wait'], timeoutSeconds: 8 }]
  });
  assert.equal(result.commands[0].errorCode, 'MISSION_RUN_FENCE_REJECTED');
  assert.equal(transport.exitCode, 143);
  assert.ok(descendant > 1 && descendant !== transport.pid);
  const state = spawnSync('ps', ['-o', 'stat=', '-p', String(descendant)], { encoding: 'utf8' });
  assert.ok(state.status === 1 || (state.status === 0 && /^Z/.test(state.stdout)));
});
