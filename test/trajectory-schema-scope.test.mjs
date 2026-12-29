import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMissionTrajectory } from '../src/core/mission-trajectory.mjs';
import { exposeToolSchemas } from '../src/core/tool-schema-exposure.mjs';

const fail = (command, revision = 1) => ({
  kind: 'tool', name: 'terminal_exec', status: 'failed', workspaceRevision: revision,
  input: { command }, output: { reason: 'COMMAND_FAILED' }
});

test('a passed verification from another revision does not reset current stagnation', () => {
  const stale = { kind: 'verification', status: 'passed', workspaceRevision: 1 };
  const trajectory = analyzeMissionTrajectory({
    receipts: [fail('test A', 2), fail('test B', 2), fail('test A', 2), fail('test B', 2), stale],
    workspaceRevision: 2
  });
  assert.equal(trajectory.stagnation, true);
  assert.equal(trajectory.verifiedProgress, 0);
});

test('a passed verification bound to the current revision still counts as progress', () => {
  const current = { kind: 'verification', status: 'passed', workspaceRevision: 2 };
  const trajectory = analyzeMissionTrajectory({
    receipts: [fail('test A', 2), fail('test B', 2), fail('test A', 2), fail('test B', 2), current],
    workspaceRevision: 2
  });
  assert.equal(trajectory.stagnation, false);
  assert.equal(trajectory.verifiedProgress, 1);
});

test('compact schemas keep nested constraints and full enums for a currently relevant tool', () => {
  const relevant = {
    name: 'novel_solver',
    capabilities: ['simulation.solve'],
    description: 'Solve with a nested contract.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: Array.from({ length: 16 }, (_, i) => 'mode_' + i) },
        bounds: {
          type: 'object',
          properties: { min: { type: 'number', minimum: 0 }, max: { type: 'number', maximum: 10 } },
          required: ['min', 'max'],
          additionalProperties: false
        }
      },
      required: ['mode', 'bounds'],
      additionalProperties: false
    }
  };
  const incidental = {
    name: 'zz_incidental',
    capabilities: ['workspace.read'],
    description: 'Unrelated',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
  };
  const exposed = exposeToolSchemas([incidental, relevant], {
    contextPressure: true,
    relevantCapabilities: ['simulation.solve']
  });
  const solver = exposed.find(tool => tool.name === 'novel_solver');
  assert.equal(solver.schemaExposure, undefined);
  assert.equal(solver.inputSchema.properties.mode.enum.length, 16);
  assert.equal(solver.inputSchema.properties.bounds.properties.min.minimum, 0);
  const compact = exposed.find(tool => tool.name === 'zz_incidental');
  assert.equal(compact.schemaExposure, 'compact');
  assert.deepEqual(compact.inputSchema.required, ['path']);
});
