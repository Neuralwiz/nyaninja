import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectAssetDeleteTool } from '../src/runner/project-asset-tools.mjs';

const projectId = 'a'.repeat(32);
const asset = {
  assetId: 'hero-main', projectId, scope: 'game',
  path: 'public/assets/hero-main.png', sha256: 'b'.repeat(64), size: 1024
};

function setup({ files = [], snapshotAvailable = true, currentAsset = asset } = {}) {
  const calls = [];
  const events = [];
  const coordinator = {
    async getProjectAsset(input) { calls.push(['getProjectAsset', input]); return currentAsset; },
    async getWorkspaceReferenceSnapshot() {
      calls.push(['getWorkspaceExecutionSnapshot']);
      return snapshotAvailable ? { revision: 9, files } : null;
    },
    async deleteProjectAsset(input) {
      calls.push(['deleteProjectAsset', input]);
      return { schema: 'nyaninja/project-asset-deletion/v1', assetId: input.assetId,
        projectId, scope: 'game', path: asset.path, sha256: asset.sha256,
        size: asset.size, version: 2, revision: 10, deleted: true, r2ObjectRetained: true };
    }
  };
  let fenceChecks = 0;
  const tool = createProjectAssetDeleteTool({
    coordinator, projectId, emit: event => events.push(event),
    assertMissionRunFence: async () => { fenceChecks++; },
    getMissionRunFence: () => ({ missionId: 'mission-1', generation: 4 })
  });
  return { tool, calls, events, get fenceChecks() { return fenceChecks; } };
}

test('project asset deletion is a write/delete capability and requires the exact current hash', async () => {
  const { tool, calls, events } = setup();
  assert.equal(tool.approvalPolicy, undefined);
  assert.equal(tool.risk, 'write');
  assert.ok(tool.effects.includes('project.asset.delete'));
  assert.ok(tool.capabilities.includes('workspace.delete'));
  assert.equal(tool.capabilities.includes('workspace.write'), false);
  assert.equal(tool.effects.includes('workspace.delete'), false);
  await assert.rejects(() => tool.execute({ assetId: asset.assetId, expectedSha256: 'c'.repeat(64) }),
    /PROJECT_ASSET_CONCURRENT_MODIFICATION/);
  assert.equal(calls.some(([name]) => name === 'deleteProjectAsset'), false);
  assert.equal(events.length, 0);
});

test('project asset deletion refuses to remove a path referenced by current source', async () => {
  const state = setup({
    files: [{ path: 'src/game.js', content: "const hero = new Image(); hero.src = '/assets/hero-main.png';" }]
  });
  const { tool, calls, events } = state;
  const result = await tool.execute({ assetId: asset.assetId, expectedSha256: asset.sha256 });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'PROJECT_ASSET_STILL_REFERENCED');
  assert.equal(calls.some(([name]) => name === 'deleteProjectAsset'), false);
  assert.equal(events.length, 0);
  assert.equal(state.fenceChecks, 1);
});

test('project asset deletion checks the Mission fence around the snapshot and mutation', async () => {
  const state = setup();
  const { tool, calls, events } = state;
  const result = await tool.execute({ assetId: asset.assetId, expectedSha256: asset.sha256 });
  assert.equal(result.status, 'deleted');
  assert.equal(result.r2ObjectRetained, true);
  assert.equal(state.fenceChecks, 2);
  assert.equal(calls.filter(([name]) => name === 'deleteProjectAsset').length, 1);
  assert.deepEqual(calls.at(-1)[1].missionRunFence, { missionId: 'mission-1', generation: 4 });
  assert.equal(calls.at(-1)[1].expectedWorkspaceRevision, 9);
  assert.equal(events[0].type, 'workspace.asset_deleted');
  assert.equal(events[0].sha256, asset.sha256);
  assert.equal(events[0].workspaceRevision, 9);
  assert.equal(result.workspaceRevision, 9);
});

test('project asset deletion fails closed when the durable source snapshot is unavailable', async () => {
  const { tool, calls, events } = setup({ snapshotAvailable: false });
  await assert.rejects(() => tool.execute({ assetId: asset.assetId, expectedSha256: asset.sha256 }),
    /PROJECT_ASSET_REFERENCE_SNAPSHOT_UNAVAILABLE/);
  assert.equal(calls.some(([name]) => name === 'deleteProjectAsset'), false);
  assert.equal(events.length, 0);
});
