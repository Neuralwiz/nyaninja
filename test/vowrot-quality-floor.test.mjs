import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const reference = JSON.parse(await readFile(
  new URL('../benchmarks/vowrot/quality-floor.json', import.meta.url), 'utf8'
));

test('VOWROT quality reference is pinned to the recovered playable project revision', () => {
  assert.equal(reference.schema, 'nyaninja/game-quality-reference/v1');
  assert.equal(reference.id, 'vowrot-greybox-0b19795');
  assert.equal(reference.source.repository, 'Neuralwiz/vowrot');
  assert.equal(reference.source.commit, '0b19795a14debd1e4a47ce83d4ee1ee480e5807a');
  assert.ok(reference.source.files.includes('VOWROT.md'));
  assert.ok(reference.source.files.includes('godot/scripts/player.gd'));
  assert.ok(reference.source.files.includes('tools/pipeline/build_assets.py'));
});

test('VOWROT reference preserves the source design anchors without turning them into universal defaults', () => {
  const anchors = reference.measuredDesignAnchors;
  assert.equal(anchors.simulation.physicsTicksPerSecond, 60);
  assert.equal(anchors.camera.pitchDegrees, 42);
  assert.equal(anchors.combat.inputBufferMs, 200);
  assert.deepEqual(anchors.combat.chain.map(link => [
    link.windupMs, link.activeMs, link.recoveryMs, link.hitstopMs
  ]), [
    [130, 80, 220, 40],
    [110, 90, 240, 50],
    [220, 120, 420, 90]
  ]);
  assert.equal(anchors.combat.dash.iframeStartMs, 60);
  assert.equal(anchors.combat.dash.iframeEndMs, 240);
  assert.ok(anchors.visual.palette.baseStoneDark);
  assert.ok(anchors.visual.forbidden.includes('teal'));
  assert.equal(reference.evaluationPolicy.mode, 'reference_floor_not_template');
  assert.match(reference.evaluationPolicy.universalRule, /comparative anchors only/);
});

test('greybox scope and evidence limitations are explicit', () => {
  assert.equal(reference.implementationStatus.classification, 'playable_greybox_reference');
  assert.match(reference.implementationStatus.caveat, /does not certify the full eight-room design/);
  assert.ok(reference.evaluationPolicy.minimumEvidence.includes('exact source and built-artifact digests'));
  assert.ok(reference.evaluationPolicy.minimumEvidence.includes('event-bound screenshots or frames from the actual runtime'));
  assert.ok(reference.evaluationPolicy.verdictRules.some(rule => /not_run\/incomplete/.test(rule)));
});
