import test from 'node:test';
import assert from 'node:assert/strict';
import { NyaNinjaExecutionAgent } from '../src/runner/nyaninja-execution-agent.mjs';

const stream = value => new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(value)); controller.close(); }
});

test('terminal batch runs independent allowlisted diagnostics concurrently on one imported snapshot', async () => {
  const agent = Object.create(NyaNinjaExecutionAgent.prototype);
  agent.terminalQueue = Promise.resolve();
  let imports = 0, active = 0, maximum = 0;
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
  agent.ensureContainer = async () => container;
  agent.importWorkspace = async (_container, snapshot) => {
    imports++;
    assert.equal(snapshot.revision, 42);
    return { imported: 2, revision: 42 };
  };
  const result = await agent.executeTerminalBatch({
    commands: [
      { id: 'status', command: 'git status --short' },
      { id: 'search', command: 'rg -n TODO src' },
      { id: 'version', command: 'node --version' }
    ]
  }, { revision: 42 }, []);
  assert.equal(imports, 1);
  assert.equal(maximum, 3);
  assert.equal(result.status, 'completed');
  assert.equal(result.mode, 'parallel_read_only');
  assert.equal(result.workspaceRevision, 42);
  assert.deepEqual(result.commands.map(item => item.id), ['status', 'search', 'version']);
  assert.ok(calls.every(call => call.argv[0] === 'timeout' && call.argv.includes('bash') === false));
  assert.equal(result.commands[0].success, true);
});

test('terminal batch queues behind other terminal work and never exports or synchronizes writes', async () => {
  const agent = Object.create(NyaNinjaExecutionAgent.prototype);
  let entered = false, release;
  agent.terminalQueue = new Promise(resolve => { release = resolve; });
  agent.ensureContainer = async () => ({
    exec: async () => {
      entered = true;
      return { stdout: stream('ok'), stderr: stream(''), exitCode: Promise.resolve(0) };
    }
  });
  agent.importWorkspace = async () => ({ imported: 0 });
  const resultPromise = agent.executeTerminalBatch({
    commands: [{ id: 'one', command: 'pwd' }, { id: 'two', command: 'ls' }]
  }, { revision: 1 }, []);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(entered, false);
  release();
  const result = await resultPromise;
  assert.equal(entered, true);
  assert.equal(result.status, 'completed');
  assert.equal(Object.hasOwn(result, 'workspaceFiles'), false);
});
