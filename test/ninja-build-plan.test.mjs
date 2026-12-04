import test from 'node:test';
import assert from 'node:assert/strict';
import { createNinjaBuildPlan, ninjaBuildCommand } from '../src/build/ninja-build-plan.mjs';

const files = (manifest, extra = []) => [
  { path: 'package.json', content: JSON.stringify(manifest) },
  ...extra
];

test('Ninja build adapter creates a deterministic npm build, test and typecheck plan', () => {
  const project = files({
    name: 'starcraft-inspired-rts',
    packageManager: 'npm@11.6.2',
    scripts: { build: 'vite build', test: 'node --test', typecheck: 'tsc --noEmit' }
  }, [{ path: 'package-lock.json', content: '{}' }]);
  const first = createNinjaBuildPlan({ files: project });
  const second = createNinjaBuildPlan({ files: project });
  assert.equal(first.schema, 'nyaninja/ninja-build-plan/v1');
  assert.equal(first.digest, second.digest);
  assert.deepEqual(first.commands.map(item => item.id), ['build', 'test', 'typecheck']);
  assert.deepEqual(first.commands.map(item => ninjaBuildCommand(item.argv)), [
    'npm run build', 'npm test', 'npm run typecheck'
  ]);
});

test('build adapter omits optional checks when tests are not requested', () => {
  const plan = createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build', test: 'node --test' } }),
    includeTests: false
  });
  assert.deepEqual(plan.commands.map(item => item.id), ['build']);
});

test('build adapter rejects missing or invalid package manifests', () => {
  assert.throws(() => createNinjaBuildPlan({ files: [] }), /BUILD_PACKAGE_MANIFEST_MISSING/);
  assert.throws(() => createNinjaBuildPlan({ files: files('{') }), /BUILD_PACKAGE_MANIFEST_INVALID/);
  assert.throws(() => createNinjaBuildPlan({ files: files({ scripts: {} }) }), /BUILD_BUILD_SCRIPT_MISSING/);
});

test('build adapter refuses package managers not installed in the NyaNinja runner image', () => {
  assert.throws(() => createNinjaBuildPlan({
    files: files({ packageManager: 'pnpm@10.0.0', scripts: { build: 'vite build' } })
  }), /BUILD_PACKAGE_MANAGER_UNSUPPORTED/);
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }, [{ path: 'pnpm-lock.yaml', content: 'lockfileVersion: 9' }])
  }), /BUILD_PACKAGE_MANAGER_UNSUPPORTED/);
});

test('build adapter rejects malformed script declarations and arbitrary command tuples', () => {
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: ['vite', 'build'] } })
  }), /BUILD_PACKAGE_SCRIPT_INVALID/);
  assert.throws(() => ninjaBuildCommand(['bash', '-lc', 'rm -rf /']), /BUILD_COMMAND_NOT_ALLOWLISTED/);
  assert.throws(() => ninjaBuildCommand(['npm', 'run', 'install']), /BUILD_COMMAND_NOT_ALLOWLISTED/);
});

test('build adapter enforces workspace bounds and duplicate path rejection', () => {
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }).concat(
      files({ scripts: { build: 'vite build' } })
    )
  }), /BUILD_WORKSPACE_FILE_INVALID/);
  assert.throws(() => createNinjaBuildPlan({
    files: Array.from({ length: 301 }, (_, index) => ({ path: 'f' + index, content: '' }))
  }), /BUILD_WORKSPACE_INVALID/);
});
