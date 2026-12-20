import test from 'node:test';
import assert from 'node:assert/strict';
import { missionResearchGuidance } from '../src/core/mission-research-guidance.mjs';

test('ordinary runs without specialist capabilities receive no research guidance', () => {
  assert.deepEqual(missionResearchGuidance(), []);
});

test('experiment and research capabilities independently select specialist context', () => {
  const experiments = missionResearchGuidance({ experiments: true });
  const research = missionResearchGuidance({ research: true });
  assert.equal(experiments.length, 3);
  assert.equal(research.length, 1);
  assert.match(experiments.join(' '), /mission_habitat_experiment/);
  assert.match(research.join(' '), /mission_research_role_run/);
  assert.deepEqual(missionResearchGuidance({ experiments: true, research: true }), [...experiments, ...research]);
  assert.doesNotMatch(experiments.join(' '), /AUTONOMOUS RESEARCH LOOP/);
});
