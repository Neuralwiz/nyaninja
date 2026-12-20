import test from 'node:test';
import assert from 'node:assert/strict';
import { projectWorkflowGuidance } from '../src/core/project-workflow-guidance.mjs';

test('project guidance is excluded without authorized workspace availability', () => {
  assert.deepEqual(projectWorkflowGuidance(), []);
  assert.deepEqual(projectWorkflowGuidance({ workspaceAvailable: false }), []);
});

test('project context preserves inspection, continuation and verification contracts', () => {
  const guidance = projectWorkflowGuidance({ workspaceAvailable: true });
  assert.equal(guidance.length, 6);
  for (const tool of [
    'workspace_analyze_project',
    'workspace_analyze_product_experience',
    'game_inspect_project',
    'mission_requirement_status',
    'project_register_requirements',
    'game_register_requirements'
  ]) assert.ok(guidance.join(' ').includes(tool), tool);
  guidance.pop();
  assert.equal(projectWorkflowGuidance({ workspaceAvailable: true }).length, 6);
});
