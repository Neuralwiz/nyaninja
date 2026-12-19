import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngineeringFinishGuard } from '../src/runner/engineering-proof-integration.mjs';

const write = (name = 'workspace_apply_edits') => ({
  kind: 'tool', name, status: 'ok', input: {}, output: { status: 'applied' }
});
const command = (cmd, exitCode = 0) => ({
  kind: 'tool', name: 'terminal_exec', status: 'ok',
  input: { command: cmd }, output: { exitCode, stdout: '', stderr: '' }
});

test('engineering finish guard is inactive for ordinary tasks', () => {
  assert.equal(createEngineeringFinishGuard({ enabled: false }), null);
});

test('engineering finish guard requires verification after the latest source mutation', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  assert.equal(guard([write()]).reason, 'ENGINEERING_CHANGES_NOT_VERIFIED');
  assert.equal(guard([write(), command('npm test', 0)]), null);
  assert.equal(guard([write(), command('npx tsc --noEmit', 0)]), null);
  assert.equal(guard([write(), command('npm run lint', 0)]), null);
  assert.equal(guard([write(), command('npm test', 0), write()]).reason, 'ENGINEERING_SOURCE_CHANGED_AFTER_VERIFICATION');
});

test('successful non-verification terminal commands do not count as proof', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  assert.equal(guard([write(), command('npm install', 0)]).reason, 'ENGINEERING_CHANGES_NOT_VERIFIED');
  assert.equal(createEngineeringFinishGuard({ enabled: true })([write(), command('ls -la', 0)]).reason, 'ENGINEERING_CHANGES_NOT_VERIFIED');
});

test('failed verification prompts diagnosis rather than blind retry', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  const result = guard([write(), command('npm test', 1)]);
  assert.equal(result.reason, 'ENGINEERING_VERIFICATION_FAILED');
  assert.match(result.message, /Do not rerun the same unchanged command/);
  assert.equal(guard([write(), command('npm test', 1)]).reason, 'ENGINEERING_VERIFICATION_FAILED');
});

test('content-addressed product asset uploads require a fresh build verification', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  const upload = {
    kind: 'tool', name: 'project_asset_upload', status: 'ok', input: {},
    output: { path: 'public/assets/brand.webp', sha256: 'a'.repeat(64), version: 2 }
  };
  assert.equal(guard([upload]).reason, 'ENGINEERING_CHANGES_NOT_VERIFIED');
  assert.equal(guard([upload, command('npm run build', 0)]), null);
});

test('terminal workspace sync is treated as a source mutation', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  const terminalWrite = {
    kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'python patch.py' },
    output: { workspaceSync: { saved: ['src/a.mjs'], deleted: [] } }
  };
  assert.equal(guard([terminalWrite]).reason, 'ENGINEERING_CHANGES_NOT_VERIFIED');
});

test('successful project build can close the source verification gap', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  const build = {
    kind: 'tool', name: 'project_build', status: 'ok', input: {},
    output: { schema: 'nyaninja/project-build-result/v1', mode: 'built' }
  };
  assert.equal(guard([write(), build]), null);
});


test('a verification command that also changes source needs a subsequent check', () => {
  const guard = createEngineeringFinishGuard({ enabled: true });
  const mutatingCheck = command('npm test', 0);
  mutatingCheck.output.workspaceSync = { saved: ['src/a.mjs'], deleted: [] };
  assert.equal(guard([write(), mutatingCheck]).reason, 'ENGINEERING_CHANGES_NOT_VERIFIED');
  assert.equal(guard([write(), mutatingCheck, command('npm test', 0)]), null);
});
