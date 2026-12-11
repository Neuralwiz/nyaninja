import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSlotAssetBatch, createSlotAssetPlanTool } from '../src/adapters/slots/slot-asset-plan.mjs';

const styleBible = {
  styleId: 'clockwork-fable',
  palette: ['#21162e', '#e7b85c', '#9d4b35', '#3d6c68'],
  camera: 'Front-facing slot symbols with a slight dimensional tilt',
  lighting: 'Warm gilded key light with deep plum shadows',
  outline: 'Clean sculpted silhouettes',
  scale: 'Readable at 48 pixels',
  mood: 'Mysterious premium fantasy'
};
const spec = {
  schema: 'nyaslot/v1', id: 'clockwork-vault', name: 'Clockwork Vault', version: '2',
  grid: { reels: 5, rows: 3 },
  money: { currency: 'SEK', minorPerMajor: 100, bets: [100], defaultBet: 100 },
  pays: 'ways',
  symbols: [
    { id: 'gear', kind: 'low', weight: 10, pays: { 3: 1, 4: 2, 5: 4 } },
    { id: 'golden_key', kind: 'high', weight: 5, pays: { 3: 2, 4: 5, 5: 12 } },
    { id: 'wild', kind: 'wild', weight: 1 },
    { id: 'scatter', kind: 'scatter', weight: 1 }
  ],
  freeSpins: { trigger: 3, spins: 8 },
  targetRtp: 0.96
};

test('slot asset batch is deterministic and derives symbol demand from the validated NyaSlot spec', () => {
  const first = buildSlotAssetBatch({ spec, artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible });
  const second = buildSlotAssetBatch({ spec, artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible });
  assert.deepEqual(first, second);
  assert.equal(first.schema, 'nyaninja/slot-asset-plan/v1');
  assert.equal(first.status, 'batch_ready');
  assert.equal(first.assets.length, 6);
  assert.equal(first.assets.filter(asset => asset.role.startsWith('slot-symbol-')).length, 3);
  assert.equal(first.assetSet.assets, first.assets);
  assert.equal(first.assetSet.styleReference, 'none');
  assert.ok(first.assets.every(asset => asset.binding.gameObjectId.startsWith('slot-')));
  assert.ok(first.assets.every(asset => asset.pathBase.startsWith('public/assets/slots/clockwork-vault/')));
  assert.equal(first.totalRequired, 8);
  assert.equal(first.nextOffset, 6);
});

test('slot asset planner reuses only exact immutable asset identities and hashes', () => {
  const initial = buildSlotAssetBatch({ spec, artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible });
  const anchor = initial.assets[0];
  const reused = {
    assetId: anchor.assetId, path: anchor.pathBase + '.webp', sha256: 'a'.repeat(64),
    binding: { gameObjectId: anchor.binding.gameObjectId }
  };
  const next = buildSlotAssetBatch({
    spec, existingAssets: [reused],
    artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible
  });
  assert.equal(next.reused.length, 1);
  assert.equal(next.reused[0].status, 'reused');
  assert.equal(next.assets.length, 5);
  assert.throws(() => buildSlotAssetBatch({
    spec, existingAssets: [{ ...reused, binding: { gameObjectId: 'another-game' } }],
    artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible
  }), /SLOT_ASSET_EXISTING_BINDING_CONFLICT/);
});

test('slot asset batches are bounded and later batches retain stable symbol IDs', () => {
  const a = buildSlotAssetBatch({ spec, artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible, batchSize: 2, offset: 0 });
  const b = buildSlotAssetBatch({ spec, artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible, batchSize: 2, offset: 2 });
  assert.equal(a.assets.length, 2);
  assert.equal(b.assets.length, 2);
  assert.equal(a.assets[0].assetId === b.assets[0].assetId, false);
  assert.equal(a.nextOffset, 2);
  assert.equal(b.nextOffset, 4);
  assert.throws(() => buildSlotAssetBatch({ spec, artDirection: 'too short', styleBible }), /SLOT_ASSET_PLAN_INPUT_INVALID/);
  assert.throws(() => buildSlotAssetBatch({ spec, artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible, batchSize: 7 }), /SLOT_ASSET_PLAN_INPUT_INVALID/);
});

test('slot_asset_plan reads the generated slot-math.json and existing project inventory', async () => {
  const calls = [];
  const tool = createSlotAssetPlanTool({
    projectId: 'project-1',
    getRunBudget: () => ({ imagesLeftThisRun: 6, imagesPerRunLimit: 6 }),
    projectCoordinator: {
      getGameAssetBudget: async () => ({ budgetUsd: 5, remainingUsd: 4.9 }),
      listWorkspaceFiles: async () => [{ path: 'slot-math.json' }],
      readWorkspaceFile: async input => {
        calls.push(['read', input.path]);
        return { content: JSON.stringify({ spec, report: { status: 'simulated' } }), nextOffset: null };
      },
      listProjectAssets: async input => {
        calls.push(['assets', input.projectId]);
        return [];
      }
    }
  });
  const result = await tool.execute({ artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.', styleBible });
  assert.equal(result.slot.id, 'clockwork-vault');
  assert.equal(result.assetSet.assets.length, 6);
  assert.deepEqual(result.budget, { budgetUsd: 5, remainingUsd: 4.9, imagesLeftThisRun: 6, imagesPerRunLimit: 6 });
  assert.deepEqual(calls, [['read', 'slot-math.json'], ['assets', 'project-1']]);
});

test('slot_asset_plan refuses to treat an unavailable asset inventory as empty', async () => {
  const tool = createSlotAssetPlanTool({
    projectId: 'p',
    projectCoordinator: {
      listWorkspaceFiles: async () => [{ path: 'slot-math.json' }],
      readWorkspaceFile: async () => ({ content: JSON.stringify({ spec }), nextOffset: null }),
      listProjectAssets: async () => null
    }
  });
  await assert.rejects(() => tool.execute({
    artDirection: 'Clockwork fantasy with antique gold and deep plum enamel.',
    styleBible
  }), /SLOT_ASSET_INVENTORY_UNAVAILABLE/);
});

test('slot_asset_plan refuses ambiguous, missing and incomplete slot specs', async () => {
  const base = {
    listWorkspaceFiles: async () => [{ path: 'one/slot-math.json' }, { path: 'two/slot-math.json' }],
    readWorkspaceFile: async () => ({ content: '{}', nextOffset: 10 }),
    listProjectAssets: async () => []
  };
  const tool = createSlotAssetPlanTool({ projectId: 'p', projectCoordinator: base });
  await assert.rejects(() => tool.execute({ artDirection: 'A sufficiently long art direction.', styleBible }), /SLOT_ASSET_SPEC_PATH_AMBIGUOUS/);
  await assert.rejects(() => tool.execute({ specPath: 'slot-math.json', artDirection: 'A sufficiently long art direction.', styleBible }), /SLOT_ASSET_SPEC_NOT_FOUND/);
  const explicit = await createSlotAssetPlanTool({
    projectId: 'p',
    projectCoordinator: { ...base, listWorkspaceFiles: async () => [{ path: 'one/slot-math.json' }] }
  });
  await assert.rejects(() => explicit.execute({ artDirection: 'A sufficiently long art direction.', styleBible }), /SLOT_ASSET_SPEC_READ_INCOMPLETE/);
});
