import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGameAssetPlan, createGameAssetPlanTool, deriveGameAssetDemand } from '../src/core/game-asset-plan.mjs';

const styleBible = {
  styleId: 'ashen-crypt',
  palette: ['#1a1210', '#c4a574', '#6b2d2d', '#2f3b32'],
  camera: 'Isometric three-quarter view with readable silhouettes',
  lighting: 'Warm torch key light with cool crypt fill',
  outline: 'Strong inked silhouettes',
  scale: 'Hero readable at gameplay distance',
  mood: 'Dark fantasy dungeon crawl'
};
const brief = 'Skapa ett Diablo-liknande action-RPG i en askkrypta med skelett, kultister, en boss, loot och en låst port.';
const artDirection = 'Dark fantasy crypt crawl with ash stone, ember accents and readable isometric silhouettes.';

test('game asset demand covers hero, distinct enemies, boss, materials and interactables from the brief', () => {
  const demand = deriveGameAssetDemand(brief);
  const roles = demand.map(item => item.role);
  assert.ok(roles.includes('hero'));
  assert.ok(roles.includes('environment') || roles.includes('tileset'));
  assert.ok(roles.includes('enemy-skeleton'));
  assert.ok(roles.includes('enemy-cultist'));
  assert.ok(roles.includes('boss'));
  assert.ok(roles.includes('pickup'));
  assert.ok(roles.includes('interactable'));
  assert.ok(roles.includes('vfx'));
  assert.ok(roles.includes('ui'));
  assert.equal(roles.includes('enemy-brute'), false);
  assert.equal(roles.includes('landmark'), false);
  assert.equal(new Set(demand.map(item => item.silhouette)).size > 3, true);
  assert.ok(demand.every(item => Array.isArray(item.artSpec?.canvas) && item.artSpec.pivot));
  assert.equal(demand.find(item => item.role === 'hero').artSpec.pivot, 'bottom-center');
  assert.equal(demand.find(item => item.role === 'boss').artSpec.canvas[0] > demand.find(item => item.role === 'hero').artSpec.canvas[0], true);
});

test('different briefs produce structurally different asset demand without genre fallbacks', () => {
  const puzzle = deriveGameAssetDemand('Create a crate-pushing puzzle game in quiet stone chambers with undo.');
  const racer = deriveGameAssetDemand('Create a top-down time-trial racing game with gates and a lap clock.');
  const combat = deriveGameAssetDemand('Create a combat game with unnamed monsters and a locked gate.');
  const puzzleRoles = puzzle.map(item => item.role);
  const racerRoles = racer.map(item => item.role);
  const combatRoles = combat.map(item => item.role);
  assert.equal(puzzleRoles.includes('boss'), false);
  assert.equal(puzzleRoles.includes('enemy'), false);
  assert.equal(puzzleRoles.includes('enemy-skeleton'), false);
  assert.equal(puzzleRoles.includes('vfx'), false);
  assert.ok(racerRoles.includes('tileset'));
  assert.equal(racerRoles.includes('environment'), false);
  assert.equal(racerRoles.includes('boss'), false);
  assert.ok(combatRoles.includes('enemy'));
  assert.equal(combatRoles.includes('enemy-skirmisher'), false);
  assert.equal(combatRoles.includes('enemy-brute'), false);
  assert.ok(combatRoles.includes('interactable'));
  assert.notDeepEqual(puzzleRoles, racerRoles);
  assert.notDeepEqual(puzzleRoles, combatRoles);
});

test('registered requirements can add evidenced roles and missing contracts stay incomplete', () => {
  const vague = 'Create an original playable game in quiet stone chambers.';
  const briefOnly = deriveGameAssetDemand(vague).map(item => item.role);
  assert.equal(briefOnly.includes('interactable'), false);
  const contract = {
    schema: 'nyaninja/game-requirement-contract/v1',
    digest: 'd'.repeat(64),
    intent: vague,
    gameDesign: {
      genre: 'emergent', certainty: 'open', readiness: 'ready',
      coreLoop: 'push crates onto marked tiles and open the locked gate',
      visualDirection: 'quiet stone chambers',
      constraints: ['undo is always available'],
      forbiddenPatterns: [], blockingQuestion: null
    },
    objectives: [
      { id: 'gate', sourceText: 'locked gate', outcome: 'the locked gate opens after the chamber is solved', importance: 1 }
    ]
  };
  const fromContract = deriveGameAssetDemand(vague, { requirementContract: contract }).map(item => item.role);
  assert.ok(fromContract.includes('interactable'));
  assert.equal(fromContract.includes('boss'), false);
  const incomplete = buildGameAssetPlan({ brief: vague, gameId: 'stone-chambers', artDirection, styleBible });
  assert.equal(incomplete.completeness.status, 'incomplete');
  assert.ok(incomplete.completeness.missing.includes('requirement_contract_missing'));
  const complete = buildGameAssetPlan({
    brief: vague, gameId: 'stone-chambers', artDirection, styleBible, requirementContract: contract
  });
  assert.equal(complete.completeness.status, 'complete');
  assert.equal(complete.completeness.requirementDigest, contract.digest);
});

test('game asset plan is deterministic and returns a generate_set batch without claiming use', () => {
  const first = buildGameAssetPlan({ brief, gameId: 'ashen-crypt', artDirection, styleBible });
  const second = buildGameAssetPlan({ brief, gameId: 'ashen-crypt', artDirection, styleBible });
  assert.deepEqual(first, second);
  assert.equal(first.schema, 'nyaninja/game-asset-plan/v1');
  assert.equal(first.status, 'batch_ready');
  assert.equal(first.assets.length, 6);
  assert.equal(first.assetSet.assets, first.assets);
  assert.equal(first.states.generated, 'not_run');
  assert.equal(first.states.used, 'not_run');
  assert.ok(first.assets.every(asset => asset.pathBase.startsWith('public/assets/ashen-crypt/')));
  assert.ok(first.assets.every(asset => asset.binding.gameObjectId.startsWith('go-')));
  assert.ok(first.assets.every(asset => /Canvas \d+x\d+, pivot /.test(asset.prompt)));
  assert.ok(first.assets.every(asset => asset.prompt.includes(brief)));
  assert.equal(first.demand.find(item => item.role === 'hero').artSpec.frames.run, 6);
  const panda = buildGameAssetPlan({
    brief: 'Create an original platform game with a red panda protagonist and forest ruins.',
    gameId: 'panda-run', artDirection, styleBible
  });
  const robot = buildGameAssetPlan({
    brief: 'Create an original platform game with a blue robot protagonist and factory ruins.',
    gameId: 'robot-run', artDirection, styleBible
  });
  assert.notEqual(
    panda.assets.find(asset => asset.role === 'hero').prompt,
    robot.assets.find(asset => asset.role === 'hero').prompt
  );
});

test('game asset planner reuses only exact identities and leaves leftover art unmatched', () => {
  const initial = buildGameAssetPlan({ brief, gameId: 'ashen-crypt', artDirection, styleBible });
  const hero = initial.demand.find(item => item.role === 'hero');
  const reused = {
    assetId: hero.assetId, path: 'public/assets/ashen-crypt/hero.webp', sha256: 'a'.repeat(64),
    role: 'hero', binding: { gameObjectId: hero.gameObjectId }, styleId: 'ashen-crypt'
  };
  const leftover = {
    assetId: 'askvakt-hero', path: 'public/assets/askvakt/hero.webp', sha256: 'b'.repeat(64),
    role: 'hero', binding: { gameObjectId: 'askvakt-hero' }, styleId: 'askvakt'
  };
  const next = buildGameAssetPlan({
    brief, gameId: 'ashen-crypt', artDirection, styleBible, existingAssets: [reused, leftover]
  });
  assert.equal(next.reused.length, 1);
  assert.equal(next.reused[0].assetId, hero.assetId);
  assert.equal(next.unmatched.some(asset => asset.assetId === 'askvakt-hero'), true);
  assert.equal(next.assets.some(asset => asset.role === 'hero'), false);
  assert.throws(() => buildGameAssetPlan({
    brief, gameId: 'ashen-crypt', artDirection, styleBible,
    existingAssets: [{ ...reused, binding: { gameObjectId: 'another-game' } }]
  }), /GAME_ASSET_EXISTING_BINDING_CONFLICT/);
});

test('game asset planner returns a generate-ready single asset with a creation hash', () => {
  const initial = buildGameAssetPlan({ brief, gameId: 'ashen-crypt', artDirection, styleBible });
  const existingAssets = initial.demand.slice(1).map(item => ({
    assetId: item.assetId, path: 'public/assets/ashen-crypt/' + item.role + '.png',
    sha256: 'c'.repeat(64), role: item.role, binding: { gameObjectId: item.gameObjectId },
    styleId: 'ashen-crypt'
  }));
  const leftover = buildGameAssetPlan({
    brief, gameId: 'ashen-crypt', artDirection, styleBible, existingAssets
  });
  assert.equal(leftover.status, 'single_asset');
  assert.equal(leftover.singleAsset.expectedSha256, null);
  assert.equal(leftover.assets.length, 1);
});

test('game_asset_plan reads inventory and refuses an unavailable inventory', async () => {
  const tool = createGameAssetPlanTool({
    projectId: 'project-1',
    projectCoordinator: {
      listProjectAssets: async () => [],
      getGameAssetBudget: async () => ({ remainingUsd: 4.2 }),
      readWorkspaceFile: async () => null
    }
  });
  assert.equal(tool.idempotency, 'per_call');
  const planned = await tool.execute({ brief, gameId: 'ashen-crypt', artDirection, styleBible });
  assert.equal(planned.status, 'batch_ready');
  assert.equal(planned.budget.remainingUsd, 4.2);
  const broken = createGameAssetPlanTool({
    projectId: 'project-1',
    projectCoordinator: { listProjectAssets: async () => null }
  });
  await assert.rejects(() => broken.execute({ brief, artDirection, styleBible }), /GAME_ASSET_INVENTORY_UNAVAILABLE/);
});
