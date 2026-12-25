import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNewGameCreationRequest,
  isGameContinuationRequest,
  resolveCreativeGameGoal,
  shouldForkNewProject
} from '../src/core/project-creation-intent.mjs';
import { gameProductionGuidance } from '../src/core/game-production-guidance.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';

/**
 * Simulate three distinct creative missions in one conversation, then resume each.
 * This is the deterministic identity contract that Studio + Worker must uphold before
 * live agent runs are meaningful.
 */
const MISSIONS = Object.freeze([
  {
    id: 'm-arpg',
    prompt: 'Skapa ett Diablo-liknande spel med mörk fantasi och loot',
    title: 'Askskärvor',
    priorSticky: { title: 'Askvakt', goal: 'Fortsätt utveckla Askvakt.' }
  },
  {
    id: 'm-farm',
    prompt: 'Create a cozy farming game with seasons and a small village',
    title: 'Höstängen',
    priorSticky: { title: 'Askskärvor', goal: 'Skapa ett Diablo-liknande spel med mörk fantasi och loot' }
  },
  {
    id: 'm-race',
    prompt: 'Gör ett neon-racingspel med tidslopp',
    title: 'Voltspår',
    priorSticky: { title: 'Höstängen', goal: 'Create a cozy farming game with seasons and a small village' }
  }
]);

test('three distinct creative prompts each fork away from the previous sticky project', () => {
  const projectIds = [];
  for (const mission of MISSIONS) {
    assert.equal(isNewGameCreationRequest(mission.prompt), true, mission.prompt);
    assert.equal(isGameContinuationRequest(mission.prompt), false, mission.prompt);
    assert.equal(shouldForkNewProject({
      message: mission.prompt,
      currentTitle: mission.priorSticky.title,
      startScreen: false,
      previewOpen: true
    }), true, mission.id);
    const goal = resolveCreativeGameGoal({
      message: mission.prompt,
      ownerGoal: mission.priorSticky.goal
    });
    assert.equal(goal, mission.prompt);
    assert.equal(goal.includes('Askvakt'), false);
    projectIds.push(mission.id + ':' + mission.title);
    const guidance = gameProductionGuidance({ newGame: true });
    assert.match(guidance, /NEW-GAME IDENTITY PROTOCOL/);
    assert.equal(guidance.includes('EXISTING-GAME CONTINUATION PROTOCOL'), false);
    assert.equal(guidance.includes('Askvakt'), false);
  }
  assert.equal(new Set(projectIds).size, 3);
});

test('resuming each project keeps its own goal and never mixes siblings', () => {
  for (const mission of MISSIONS) {
    const resume = resolveCreativeGameGoal({
      message: 'Fortsätt utveckla spelet',
      ownerGoal: mission.prompt
    });
    assert.equal(resume, mission.prompt);
    for (const other of MISSIONS) {
      if (other.id === mission.id) continue;
      assert.equal(resume.includes(other.title), false);
      assert.notEqual(resume, other.prompt);
    }
  }
});

test('worker source isolates history, ownerGoal and unfinished-game Klar for new games', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /NEW GAME IDENTITY/);
  assert.match(source, /!newGameCreation && missionContext\.ownerGoal !== body\.message/);
  assert.match(source, /Brand-new creative games must not inherit prior-mission chat turns/);
  assert.match(source, /Do not classify leftover files from another game/);
  assert.match(source, /must not present as plain completed\/Klar/);
  assert.match(source, /mutationsNeedProjectBuild\(receipts\)/);
});

test('each new-game turn keeps apply_edits available under budget pressure', () => {
  const tools = [
    { name: 'workspace_apply_edits', capabilities: ['workspace.write'], description: 'Patch project files.' },
    { name: 'workspace_write_file', capabilities: ['workspace.write'], description: 'Write a project file.' },
    { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Read a project file.' },
    { name: 'project_build', capabilities: ['workspace.read'], description: 'Build the project.' },
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' },
    { name: 'slot_design_math', capabilities: ['workspace.write'], description: 'Tune slot math.' },
    { name: 'web_scaffold_app', capabilities: ['workspace.write'], description: 'Scaffold a website.' },
    { name: 'chat_asset_produce', capabilities: ['asset.generate'], description: 'Produce a 3D model.' },
    { name: 'search_images', capabilities: ['web.search'], description: 'Search images.' },
    { name: 'update_plan', capabilities: ['mission.plan.commit'], description: 'Update the mission plan.' }
  ];
  for (const mission of MISSIONS) {
    const focused = focusMissionTools(tools, {
      goal: mission.prompt,
      mission: { plan: [] },
      budgetPressure: true
    }).map(tool => tool.name);
    assert.equal(focused.includes('workspace_apply_edits'), true, mission.id);
  }
});
