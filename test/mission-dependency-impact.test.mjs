import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissionDependencyGraph, analyzeMissionDependencyImpact } from '../src/core/mission-dependency-impact.mjs';

const files = [
  { path: 'src/entry.mjs', content: "import '../lib/core.mjs';" },
  { path: 'lib/core.mjs', content: "export { run } from './runtime.mjs';" },
  { path: 'lib/runtime.mjs', content: 'export const run = () => true;' },
  { path: 'test/runtime.test.mjs', content: "import '../lib/runtime.mjs';" },
  { path: 'test/entry.test.mjs', content: "import '../src/entry.mjs';" }
];

test('dependency graph maps imports deterministically and hashes its content', () => {
  const graph = buildMissionDependencyGraph(files);
  assert.match(graph.digest, /^[a-f0-9]{64}$/);
  assert.ok(graph.imports.some(([from, targets]) => from === 'lib/core.mjs' && targets.includes('lib/runtime.mjs')));
});

test('impact analysis finds direct, transitive and affected test dependents', () => {
  const impact = analyzeMissionDependencyImpact({
    files,
    edits: [{ path: 'lib/runtime.mjs', op: 'replace', content: 'export const run = () => false;' }]
  });
  assert.deepEqual(impact.directDependents, ['lib/core.mjs', 'test/runtime.test.mjs']);
  assert.ok(impact.transitiveDependents.includes('src/entry.mjs'));
  assert.ok(impact.affectedTests.includes('test/runtime.test.mjs'));
  assert.ok(impact.affectedTests.includes('test/entry.test.mjs'));
  assert.equal(impact.blastRadius, 4);
});

test('impact analysis rejects traversal, duplicate edits and edits against the wrong base', () => {
  assert.throws(() => buildMissionDependencyGraph([{ path: '../escape.mjs', content: '' }]), /MISSION_IMPACT_PATH_INVALID/);
  assert.throws(() => analyzeMissionDependencyImpact({ files, edits: [
    { path: 'lib/runtime.mjs', op: 'replace', content: 'x' },
    { path: 'lib/runtime.mjs', op: 'replace', content: 'y' }
  ] }), /MISSION_IMPACT_DUPLICATE_EDIT/);
  assert.throws(() => analyzeMissionDependencyImpact({ files, edits: [
    { path: 'new.mjs', op: 'replace', content: 'x' }
  ] }), /MISSION_IMPACT_EDIT_BASE_MISMATCH/);
});

test('deleting a dependency retains its former callers and affected tests', () => {
  const impact = analyzeMissionDependencyImpact({files, edits:[{path:'lib/runtime.mjs',op:'delete'}]});
  assert.deepEqual(impact.directDependents,['lib/core.mjs','test/runtime.test.mjs']);
  assert.ok(impact.transitiveDependents.includes('src/entry.mjs'));
  assert.ok(impact.affectedTests.includes('test/entry.test.mjs'));
  assert.ok(impact.unresolvedImports.some(item=>item.from==='lib/core.mjs'));
});

test('unknown dynamic dependencies and alias configuration stay conservative', () => {
  const dynamic = analyzeMissionDependencyImpact({
    files: [
      { path: 'src/a.mjs', content: 'export const a = 1;' },
      { path: 'src/b.mjs', content: 'const name = "./a.mjs"; await import(name);' }
    ],
    edits: [{ path: 'src/a.mjs', op: 'replace', content: 'export const a = 2;' }]
  });
  assert.equal(dynamic.impactComplete, false);
  assert.ok(dynamic.unresolvedImports.some(item => item.reason === 'dynamic_import'));

  const aliased = analyzeMissionDependencyImpact({
    files: [
      { path: 'package.json', content: JSON.stringify({ imports: { '#runtime': './lib/runtime.mjs' } }) },
      { path: 'lib/runtime.mjs', content: 'export const run = () => true;' },
      { path: 'src/entry.mjs', content: "import { run } from '#runtime';" }
    ],
    edits: [{ path: 'package.json', op: 'replace', content: JSON.stringify({ imports: { '#runtime': './lib/other.mjs' } }) }]
  });
  assert.equal(aliased.configurationChanged, true);
  assert.ok(aliased.transitiveDependents.includes('src/entry.mjs'));
  assert.ok(aliased.transitiveDependents.includes('lib/runtime.mjs'));
});
