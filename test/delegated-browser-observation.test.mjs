import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDelegatedObservation } from '../src/adapters/browser/delegated-observation.mjs';
import { buildSnapshotProgram, buildFindProgram } from '../src/adapters/browser/page-agent.mjs';

test('delegated observations use existing fixed program builders', () => {
  assert.equal(buildDelegatedObservation({kind:'snapshot'}), buildSnapshotProgram({maxNodes:100,maxText:2000,marks:false}));
  const text = '\"; throw new Error(1); //';
  assert.equal(buildDelegatedObservation({kind:'find',text}), buildFindProgram({text,limit:10}));
});
test('delegated observations reject mutations, code and unbounded input', () => {
  for (const input of [null, [], {kind:'act'}, {kind:'snapshot',code:'evil'}, {kind:'snapshot',maxNodes:151}, {kind:'snapshot',maxText:NaN}, {kind:'find',text:'x',limit:21}, {kind:'find',text:' '}, {kind:'find',text:'x'.repeat(201)}]) {
    assert.throws(() => buildDelegatedObservation(input), /BROWSER_OBSERVATION_INVALID/);
  }
});
