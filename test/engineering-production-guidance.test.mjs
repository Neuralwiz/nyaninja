import test from 'node:test';
import assert from 'node:assert/strict';
import { engineeringProductionGuidance } from '../src/core/engineering-production-guidance.mjs';

test('engineering workflow starts from one evidence-linked project map and expands by traced dependencies', () => {
  const guidance = engineeringProductionGuidance();
  assert.ok(guidance.includes('\n'));
  assert.ok(!guidance.includes('\\n'));
  for (const phrase of [
    'workspace_analyze_project once as the joined initial map',
    'static import edges are not runtime reachability',
    'trace the task-relevant symbols through callers, consumers',
    'read the complete relevant files and adjacent contracts',
    'Expand the map when evidence reveals a missing dependency'
  ]) assert.ok(guidance.includes(phrase), 'missing discovery rule: ' + phrase);
});

test('engineering audits separate confirmed defects, risks, opportunities and unknowns', () => {
  const guidance = engineeringProductionGuidance();
  for (const phrase of [
    'reproducible failures',
    'broken or unused connections',
    'duplicated sources of truth',
    'exact file/line or receipt evidence',
    'confirmed defects, probable risks, design opportunities and unknowns',
    'do not claim an exhaustive audit'
  ]) assert.ok(guidance.includes(phrase), 'missing audit rule: ' + phrase);
});

test('large engineering assignments remain one durable mission across bounded execution waves', () => {
  const guidance = engineeringProductionGuidance();
  for (const phrase of [
    'bounded, dependency-ordered waves',
    'continue the same mission/project in a later wave',
    'persist the current plan',
    'exact receipts',
    'reload the same project and mission',
    'invalidate stale evidence'
  ]) assert.ok(guidance.includes(phrase), 'missing long-run rule: ' + phrase);
});

test('engineering verification binds results to the exact source and artifact revision', () => {
  const guidance = engineeringProductionGuidance();
  for (const phrase of [
    'Map every changed requirement to its narrowest meaningful test',
    'authorized isolated runners',
    'source revision, task/plan digest and artifact digest',
    'unknown and not_run never pass',
    'A passing unit test does not prove end-to-end integration'
  ]) assert.ok(guidance.includes(phrase), 'missing verification rule: ' + phrase);
});

test('engineering guidance does not bypass existing authority or create a parallel executor', () => {
  const guidance = engineeringProductionGuidance();
  assert.ok(guidance.includes('mission_commit_plan'));
  assert.ok(guidance.includes('mission_execute_committed'));
  assert.ok(guidance.includes('existing Mission task graph limits'));
  assert.ok(guidance.includes('Do not inflate task counts or concurrency to bypass policy'));
  assert.ok(guidance.includes('existing checkpoint/mission mechanisms'));
  assert.ok(guidance.includes('not one enormous model response'));
});
