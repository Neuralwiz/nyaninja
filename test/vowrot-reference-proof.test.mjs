import test from 'node:test';
import assert from 'node:assert/strict';
import { VOWROT_REFERENCE, verifyVowrotHarness, inspectPng } from '../src/adapters/game/vowrot-reference-proof.mjs';

test('VOWROT reference runner pins the actual source and engine revisions', () => {
  assert.equal(VOWROT_REFERENCE.repository, 'Neuralwiz/vowrot');
  assert.equal(VOWROT_REFERENCE.commit, '0b19795a14debd1e4a47ce83d4ee1ee480e5807a');
  assert.equal(VOWROT_REFERENCE.godotVersion, '4.7.2');
});

test('gate harness must prove both denial and traversal', () => {
  const output = [
    'gate demands acute 4',
    'shut:  reached x=-278 (blocked)',
    'acute 4, gate_open true',
    'fed:   reached x=270 (through)',
    'after extract: acute 0, reach 1.00'
  ].join('\n');
  assert.equal(verifyVowrotHarness('verify-gate', output).status, 'passed');
  assert.throws(() => verifyVowrotHarness('verify-gate', output.replace('(blocked)', '(through)')), /VOWROT_GATE_BEHAVIOR_FAILED/);
});

test('boss harness must prove phase transitions, rising pressure and mercy protection', () => {
  const output = [
    'awake, phase 1, hp 900',
    'after chipping to 599: phase 2',
    'after chipping to 300: phase 3, vacancy 1.00',
    'acute over 2.2s of vacancy: 0 -> 2 (must climb)',
    'lethal blow during vacancy: killed=false hp=1 (must be false, 1)'
  ].join('\n');
  assert.equal(verifyVowrotHarness('verify-boss', output).status, 'passed');
  assert.throws(() => verifyVowrotHarness('verify-boss', output.replace('killed=false', 'killed=true')), /VOWROT_BOSS_FAIRNESS_FAILED/);
});

test('mend harness must prove delay, regeneration and reset after damage', () => {
  const output = [
    'hurt to 40',
    'before delay elapses: 40 (must be unchanged)',
    'after delay + 1.8s:   52.6 (must have climbed)',
    '1.5s after a fresh hit: 51.6 (must equal 51.6)'
  ].join('\n');
  assert.equal(verifyVowrotHarness('verify-mend', output).status, 'passed');
  assert.throws(() => verifyVowrotHarness('verify-mend', output.replace('before delay elapses: 40', 'before delay elapses: 41')), /VOWROT_MEND_FAIRNESS_FAILED/);
});

test('drift must visibly move the ability slots; hold is explicitly observation-only', () => {
  assert.equal(verifyVowrotHarness('verify-drift', 'slots before: [0, 1, 2]\nslots after drift: [1, 0, 2]').status, 'passed');
  assert.equal(verifyVowrotHarness('verify-hold', "holding 'attack' for three seconds").status, 'observed_only');
  assert.throws(() => verifyVowrotHarness('verify-drift', 'slots before: [0, 1, 2]\nslots after drift: [0, 1, 2]'), /VOWROT_DRIFT_DID_NOT_CHANGE_SLOTS/);
});

test('stress harness requires all four measurements and does not invent an FPS guarantee', () => {
  const output = [
    '10 kneelers            fps  60.0   process   1.20 ms   physics  0.80 ms   draws   20',
    '12 kneelers            fps  59.0   process   1.40 ms   physics  0.90 ms   draws   24',
    '20 kneelers            fps  58.0   process   1.90 ms   physics  1.10 ms   draws   32',
    '32 kneelers            fps  55.0   process   2.80 ms   physics  1.70 ms   draws   48'
  ].join('\n');
  const result = verifyVowrotHarness('stress', output);
  assert.equal(result.status, 'measured');
  assert.equal(result.samples.length, 4);
  assert.throws(() => verifyVowrotHarness('stress', output.split('\n').slice(0, 3).join('\n')), /VOWROT_STRESS_MEASUREMENTS_INCOMPLETE/);
});

test('captured PNG must have valid signature and expected viewport dimensions', () => {
  const png = Buffer.alloc(1024);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png, 0);
  png.writeUInt32BE(1600, 16);
  png.writeUInt32BE(900, 20);
  const result = inspectPng(png);
  assert.equal(result.width, 1600);
  assert.equal(result.height, 900);
  assert.equal(result.format, 'image/png');
  assert.throws(() => inspectPng(Buffer.alloc(1024)), /VOWROT_SCREENSHOT_PNG_INVALID/);
});
