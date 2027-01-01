import test from 'node:test';
import assert from 'node:assert/strict';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';

test('active plan and recent strategy reorder only the authorized contracts', () => {
  const tools = [{ name: 'game_build' }, { name: 'workspace_reconcile', description: 'avstämning' }, { name: 'inspect' }];
  const context = { goal: 'game', mission: { plan: [{ status: 'in_progress', title: 'avstämning' }] } };
  assert.equal(focusMissionTools(tools, context)[0], tools[1]);
  context.receipts = [{ kind: 'tool', name: tools[1].name, status: 'failed' }];
  assert.equal(focusMissionTools(tools, context)[0], tools[0]);
  context.receipts.push({ kind: 'strategy', name: 'adaptive.strategy_decision', status: 'ok', output: { selected: { toolName: 'inspect' } } });
  assert.equal(focusMissionTools(tools, context)[0], tools[2]);
  context.receipts.at(-1).output.selected.toolName = 'unauthorized';
  assert.notEqual(focusMissionTools(tools, context)[0], tools[2]);
});

import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createWorkspaceReconcileTool } from '../src/tools/workspace-reconcile.mjs';

test('ordinary agent loop presents the relevant workspace tool without granting hidden access', async () => {
  const registry = new ToolRegistry();
  for (const name of ['game_probe', 'private_probe']) registry.register({
    name, risk: 'read', description: 'Observe a probe',
    capabilities: [name === 'game_probe' ? 'workspace.read' : 'private.read'], execute: async () => ({})
  });
  registry.register(createWorkspaceReconcileTool({}));
  let presented;
  await runAgent({ runId: 'financial-focus', goal: 'Gör avstämning av leverantörer',
    registry, toolCapabilities: ['workspace.read'], authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    model: { complete: async ({ tools }) => {
      presented = tools.map(tool => tool.name);
      return { kind: 'final', text: 'Underlag saknas.' };
    } }, policy: runPolicy({ maxSteps: 1 }) });
  assert.deepEqual(presented, ['workspace_reconcile', 'game_probe']);
});

test('a current-news question keeps web search ahead of incidental workspace and game tools', () => {
  const tools = [
    { name: 'search_web', capabilities: ['web.search'], description: 'Search the public web for current information.' },
    { name: 'workspace_apply_edits', capabilities: ['workspace.write'], description: 'Use the latest workspace_read_file receipt before editing.' },
    { name: 'subninja_review', capabilities: ['agent.review'], description: 'Challenge a bounded engineering decision with the Pattern Engine.' },
    { name: 'game_inspect_project', capabilities: ['workspace.read'], description: 'Inspect the existing game project before changing it.' }
  ];
  assert.equal(focusMissionTools(tools, { goal: 'What is the latest game engine news?', mission: { plan: [] } })[0].name, 'search_web');
  assert.deepEqual(
    focusMissionTools(tools, { goal: 'the and for with', mission: { plan: [] } }).map(tool => tool.name),
    tools.map(tool => tool.name)
  );
});

test('an own-codebase investigation presents public source inspection ahead of incidental tools', () => {
  const tools = [
    { name: 'web_read', capabilities: ['web.read'], description: 'Read a public web page.' },
    { name: 'terminal_exec', capabilities: ['process.execute'], description: 'Run shell commands in the isolated workspace.' },
    { name: 'github_inspect_public_source', capabilities: ['github.repositories.read'], description: 'Read confirmed-public GitHub source at an exact commit.' }
  ];
  assert.equal(focusMissionTools(tools, {
    goal: 'Undersök din egen kodbas och identifiera ett verkligt problem.',
    mission: { plan: [] }
  })[0].name, 'github_inspect_public_source');
});

test('budget pressure keeps source inspection tools and the rest of the authorized catalog', () => {
  const tools = [
    { name: 'game_inspect_project', capabilities: ['workspace.read'], description: 'Inspect the existing game project.' },
    { name: 'browser_act', capabilities: ['browser.interact'], description: 'Click a page control.' },
    { name: 'github_inspect_public_source', capabilities: ['github.repositories.read'], description: 'Read confirmed-public GitHub source.' },
    { name: 'slot_design_math', capabilities: ['workspace.write'], description: 'Tune slot math.' },
    { name: 'web_scaffold_app', capabilities: ['workspace.write'], description: 'Scaffold a website.' },
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' },
    { name: 'browser_tabs', capabilities: ['browser.inspect'], description: 'List browser tabs.' },
    { name: 'search_images', capabilities: ['web.search'], description: 'Search images.' },
    { name: 'chat_asset_produce', capabilities: ['asset.generate'], description: 'Produce a 3D model.' },
    { name: 'update_plan', capabilities: ['mission.plan.commit'], description: 'Update the mission plan.' }
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Inspect GET /health in Neuralwiz/nyaninja',
    mission: { plan: [] },
    budgetPressure: true
  }).map(tool => tool.name);
  assert.equal(focused.includes('github_inspect_public_source'), true);
  assert.equal(focused.includes('update_plan'), true);
  assert.equal(focused.length, tools.length);
});

test('game-creation budget pressure keeps apply_edits so the loop can write instead of re-reading', () => {
  const tools = [
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' },
    { name: 'search_images', capabilities: ['web.search'], description: 'Search images.' },
    { name: 'slot_design_math', capabilities: ['workspace.write'], description: 'Tune slot math.' },
    { name: 'web_scaffold_app', capabilities: ['workspace.write'], description: 'Scaffold a website.' },
    { name: 'chat_asset_produce', capabilities: ['asset.generate'], description: 'Produce a 3D model.' },
    { name: 'workspace_apply_edits', capabilities: ['workspace.write'], description: 'Patch project files.' },
    { name: 'workspace_write_file', capabilities: ['workspace.write'], description: 'Write a project file.' },
    { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Read a project file.' },
    { name: 'game_inspect_project', capabilities: ['workspace.read'], description: 'Inspect the game.' },
    { name: 'game_register_requirements', capabilities: ['workspace.write'], description: 'Register game requirements.' },
    { name: 'project_build', capabilities: ['workspace.read'], description: 'Build the project.' },
    { name: 'update_plan', capabilities: ['mission.plan.commit'], description: 'Update the mission plan.' }
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Skapa ett Diablo-liknande spel',
    mission: { plan: [] },
    budgetPressure: true
  }).map(tool => tool.name);
  for (const name of ['workspace_apply_edits', 'workspace_write_file', 'workspace_read_file', 'project_build', 'update_plan']) {
    assert.equal(focused.includes(name), true, name);
  }
});

test('repair budget pressure keeps the workspace, browser and build chain', () => {
  const tools = [
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' },
    { name: 'search_images', capabilities: ['web.search'], description: 'Search images.' },
    { name: 'slot_design_math', capabilities: ['workspace.write'], description: 'Tune slot math.' },
    { name: 'web_scaffold_app', capabilities: ['workspace.write'], description: 'Scaffold a website.' },
    { name: 'chat_asset_produce', capabilities: ['asset.generate'], description: 'Produce a 3D model.' },
    { name: 'workspace_apply_edits', capabilities: ['workspace.write'], description: 'Patch project files.' },
    { name: 'project_build', capabilities: ['workspace.read'], description: 'Build the project.' },
    { name: 'browser_act', capabilities: ['browser.interact'], description: 'Click a page control.' },
    { name: 'browser_snapshot', capabilities: ['browser.inspect'], description: 'Observe the page.' },
    { name: 'terminal_exec', capabilities: ['process.execute'], description: 'Run a command.' },
    { name: 'update_plan', capabilities: ['mission.plan.commit'], description: 'Update the mission plan.' }
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Hitta produktfel, reparera dem och verifiera i preview.',
    mission: { plan: [] },
    budgetPressure: true
  }).map(tool => tool.name);
  for (const name of ['workspace_apply_edits', 'project_build', 'browser_act', 'browser_snapshot', 'terminal_exec', 'update_plan']) {
    assert.equal(focused.includes(name), true, name);
  }
  assert.equal(focused.includes('game_asset_generate'), true);
  assert.equal(focused.length, tools.length);
});

test('knowledge gaps and repeated reads reorder the catalog without granting tools', () => {
  const tools = [
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' },
    { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Read a project file.' },
    { name: 'project_build', capabilities: ['workspace.read'], description: 'Build the project.' },
    { name: 'github_inspect_public_source', capabilities: ['github.repositories.read'], description: 'Read confirmed-public GitHub source.' },
    { name: 'product_source_checkout', capabilities: ['github.repositories.read'], description: 'Checkout a large repository.' },
    { name: 'update_plan', capabilities: ['mission.plan.commit'], description: 'Update the mission plan.' }
  ];
  const afterWrite = focusMissionTools(tools, {
    goal: 'Repair the failing route',
    mission: { plan: [] },
    receipts: [{
      id: 'w1', seq: 1, kind: 'tool', name: 'workspace_write_file', status: 'ok',
      input: { path: 'src/a.mjs' }, output: { path: 'src/a.mjs' }
    }]
  }).map(tool => tool.name);
  assert.equal(afterWrite[0], 'project_build');
  assert.equal(afterWrite.includes('game_asset_generate'), true);

  const sha = 'a'.repeat(64);
  const repeated = [
    {
      id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
      input: { path: 'src/a.mjs' },
      output: { path: 'src/a.mjs', sha256: sha, content: 'same', workspaceRevision: 1 }
    },
    {
      id: 'r2', seq: 2, kind: 'tool', name: 'workspace_read_file', status: 'ok',
      input: { path: 'src/a.mjs' },
      output: { path: 'src/a.mjs', sha256: sha, content: 'same', workspaceRevision: 1 }
    }
  ];
  const reused = focusMissionTools(tools, {
    goal: 'Repair the failing route',
    mission: { plan: [] },
    receipts: repeated,
    workspaceRevision: 1
  }).map(tool => tool.name);
  assert.notEqual(reused[0], 'workspace_read_file');
  assert.equal(reused.includes('workspace_read_file'), true);
});

 test('repair budget retains relevant newly registered specialist without hardcoded name', () => {
  const specialist={name:'novel_dynamics_probe',description:'Measure humanoid balance dynamics'};
  const tools=[...Array.from({length:12},(_,i)=>({name:'incidental_'+i,description:'Unrelated catalog entry'})),specialist];
  const focused=focusMissionTools(tools,{goal:'Debug humanoid balance dynamics',budgetPressure:true});
  assert.equal(focused[0],specialist);
  assert.equal(focused.length, tools.length);
 });

test('declared capability requirements preserve unfamiliar tools under budget pressure without expanding authority', () => {
  const tools = Array.from({length: 12}, (_, i) => ({name: 'incidental_'+i, capabilities:['workspace.read']}));
  const specialist = {name:'novel_solver', capabilities:['simulation.solve']};
  tools.push(specialist);
  const focused = focusMissionTools(tools, {goal:'Debug the experiment', budgetPressure:true, requiredCapabilities:['simulation.solve','private.write']});
  assert.equal(focused[0], specialist);
  assert.ok(focused.every(tool => tools.includes(tool)));
  assert.equal(focused.length, tools.length);
  assert.ok(!focused.some(tool => tool.capabilities.includes('private.write')));
});

test('agent forwards explicit capability needs to the authorized model catalog', async () => {
  const registry = new ToolRegistry();
  for (const [name, capability] of [['ordinary_probe','workspace.read'],['novel_solver','simulation.solve'],['hidden_solver','private.write']]) {
    registry.register({name, risk:'read', description:'Observe a probe', capabilities:[capability], execute:async()=>({})});
  }
  let presented;
  await runAgent({runId:'capability-focus-integration',goal:'Observe a probe',
    registry, toolCapabilities:['workspace.read','simulation.solve'],
    requiredCapabilities:['simulation.solve','private.write'],
    authorizeTool:async()=>({allowed:true}),
    answerPolicy:{validate:async()=>({ok:true}),strip:async text=>text},
    model:{complete:async({tools})=>{presented=tools.map(tool=>tool.name);return {kind:'final',text:'Observation complete.'};}},
    policy:runPolicy({maxSteps:1})});
  assert.deepEqual(presented,['novel_solver','ordinary_probe']);
});

test('a prior unknown write ranks read-only reconciliation ahead of another mutation', () => {
  const tools = [
    { name: 'workspace_write_file', capabilities: ['workspace.write'], effects: ['workspace.write'], description: 'Write a file.' },
    { name: 'workspace_read_file', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Read a file.' },
    { name: 'workspace_search', capabilities: ['workspace.read'], effects: ['workspace.read'], description: 'Search the project.' }
  ];
  const ranked = focusMissionTools(tools, {
    goal: 'Repair the file',
    mission: { plan: [] },
    receipts: [],
    workspaceRevision: 2,
    priorReceipts: [{
      id: 'old:r4', priorRunId: 'old', historical: true, kind: 'tool', name: 'workspace_write_file',
      status: 'unknown', hash: 'c'.repeat(64), contractDigest: 'd'.repeat(64),
      input: { path: 'src/a.mjs' },
      output: { effectRisk: 'write', idempotencyKey: 'op-1', effectState: 'reconciliation_required' }
    }]
  });
  assert.equal(ranked[0].name, 'workspace_read_file');
  assert.equal(ranked.at(-1).name, 'workspace_write_file');
});

test('current evidence prioritizes an authorized specialist without adding unavailable tools',()=>{
 const tools=Array.from({length:12},(_,i)=>({name:'ordinary_'+i}));
 const specialist={name:'novel_inspector'};tools.push(specialist);
 const ranked=focusMissionTools(tools,{goal:'Inspect',budgetPressure:true,evidenceToolHints:['novel_inspector','unavailable']});
 assert.equal(ranked[0],specialist);
 assert.ok(ranked.every(tool=>tools.includes(tool)));
 assert.equal(ranked.length, tools.length);
});
test('agent uses current project feedback before presenting the authorized catalog',async()=>{
 const registry=new ToolRegistry();
 for(const name of ['ordinary_probe','novel_inspector','hidden_probe']) registry.register({name,risk:'read',description:'Observe',capabilities:[name==='hidden_probe'?'private.read':'workspace.read'],execute:async()=>({})});
 let presented;
 await runAgent({runId:'evidence-focus',goal:'Observe',registry,toolCapabilities:['workspace.read'],authorizeTool:async()=>({allowed:true}),projectFeedback:async()=>({toolHints:['novel_inspector','hidden_probe']}),answerPolicy:{validate:async()=>({ok:true}),strip:async text=>text},model:{complete:async({tools})=>{presented=tools.map(tool=>tool.name);return {kind:'final',text:'Done'};}},policy:runPolicy({maxSteps:1})});
 assert.deepEqual(presented,['novel_inspector','ordinary_probe']);
});

test('semantic failure does not reset tool ranking penalty on transport success', () => {
  const tools = [{name:'probe_a'}, {name:'probe_b'}];
  const failed = {kind:'tool',name:'probe_a',status:'failed'};
  const incomplete = {kind:'tool',name:'probe_a',status:'ok',output:{status:'unknown'}};
  const recovered = {kind:'tool',name:'probe_a',status:'ok',output:{status:'ok'}};
  assert.equal(focusMissionTools(tools,{receipts:[failed,incomplete]})[0].name,'probe_b');
  assert.equal(focusMissionTools(tools,{receipts:[failed,incomplete,recovered]})[0].name,'probe_a');
});

test('verified experience receipts change the next tool instead of only adding lesson text', () => {
  const tools = [
    { name: 'probe_fail', description: 'Repeat the failed probe.' },
    { name: 'workspace_search', description: 'Search the project.' },
    { name: 'update_plan', description: 'Update the plan.' }
  ];
  const ranked = focusMissionTools(tools, {
    goal: 'Repair the cause',
    receipts: [],
    priorVerifiedLessons: [{
      metadata: {
        schema: 'nyaninja/verified-experience-memory/v1',
        verificationStatus: 'passed',
        conclusion: 'Searching found the cause after the probe failed.'
      }
    }],
    priorReceipts: [
      { id: 'old:r1', historical: true, verifiedExperience: true, kind: 'tool', name: 'probe_fail', status: 'failed' },
      { id: 'old:r2', historical: true, verifiedExperience: true, kind: 'tool', name: 'probe_fail', status: 'failed' },
      { id: 'old:r3', historical: true, verifiedExperience: true, kind: 'tool', name: 'workspace_search', status: 'ok' }
    ]
  });
  assert.equal(ranked[0].name, 'workspace_search');
  assert.notEqual(ranked[0].name, 'probe_fail');
});

test('a large authorized catalog keeps every authorized tool including discovery', () => {
  const tools = [
    { name: 'update_plan', description: 'Update the plan.' },
    { name: 'capability_acquire', description: 'Acquire a registered capability.' },
    { name: 'chat_asset_render_preview', description: 'Render a stored model.' },
    ...Array.from({ length: 20 }, (_, index) => ({ name: 'unrelated_' + index, description: 'Unrelated catalog entry.' }))
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Finish the rendered preview of the stored candidate',
    decisionExposure: true,
    evidenceToolHints: ['chat_asset_render_preview']
  }).map(tool => tool.name);
  assert.equal(focused.includes('chat_asset_render_preview'), true);
  assert.equal(focused.includes('capability_acquire'), true);
  assert.equal(focused.includes('update_plan'), true);
  assert.equal(focused.length, tools.length);
});

test('disproven strategies downrank the failed tool before the model chooses again', () => {
  const tools = [
    { name: 'workspace_read_file', description: 'Read a workspace file.' },
    { name: 'workspace_search', description: 'Search workspace contents.' }
  ];
  const ranked = focusMissionTools(tools, {
    goal: 'Inspect the current workspace',
    workspaceRevision: 3,
    receipts: [{
      id: 'r1', kind: 'tool', name: 'workspace_read_file', status: 'failed',
      input: { path: 'missing.mjs' },
      output: { workspaceRevision: 3, error: 'WORKSPACE_FILE_NOT_FOUND' }
    }]
  }).map(tool => tool.name);
  assert.equal(ranked[0], 'workspace_search');
});

test('applicable skill hints can raise a named authorized tool without granting permission', () => {
  const tools = [
    { name: 'workspace_read_file', description: 'Read a workspace file.' },
    { name: 'workspace_search', description: 'Search workspace contents.' }
  ];
  const ranked = focusMissionTools(tools, {
    goal: 'Recover a failed literal read',
    skillToolHints: ['workspace_search']
  }).map(tool => tool.name);
  assert.equal(ranked[0], 'workspace_search');
});

test('previous identical-failure stagnation changes tool ranking on the next turn', () => {
  const tools = [
    { name: 'terminal_exec', description: 'Run the same failing command again.' },
    { name: 'workspace_search', description: 'Search the workspace for a different observation.' },
    { name: 'update_plan', description: 'Revise the remaining plan.' }
  ];
  const ranked = focusMissionTools(tools, {
    goal: 'Fix the failing test',
    previousFailureClass: 'strategy_stagnation'
  }).map(tool => tool.name);
  assert.notEqual(ranked[0], 'terminal_exec');
  assert.ok(ranked.indexOf('workspace_search') < ranked.indexOf('terminal_exec') ||
    ranked.indexOf('update_plan') < ranked.indexOf('terminal_exec'));
});

test('an engineering repair catalog keeps Laboratory, GitHub, verification and specialist tools', () => {
  const specialists = [
    'search_web', 'web_read', 'game_asset_generate', 'chat_asset_compile_graph',
    'web_scaffold_app', 'engineering_aero_screening', 'mission_research_role_run',
    'game_inspect_project', 'slot_design_math'
  ];
  const engineering = [
    'update_plan', 'capability_acquire', 'mission_requirement_status',
    'github_diagnose_source', 'github_inspect_public_source', 'github_inspect_source',
    'product_source_checkout', 'product_source_save_patch',
    'github_writeback_prepare', 'github_writeback_publish', 'github_writeback_verify',
    'workspace_list_files', 'workspace_read_file', 'workspace_search', 'workspace_apply_edits',
    'terminal_exec', 'terminal_batch', 'project_build', 'repository_repair',
    'computer_observe', 'laboratory_world', 'laboratory_wake', 'laboratory_verify', 'laboratory_repository',
    'laboratory_tree_inspect',
    'mission_laboratory_checkout', 'mission_laboratory_inspect', 'mission_laboratory_construct',
    'mission_laboratory_verify', 'mission_laboratory_export', 'mission_laboratory_writeback_prepare',
    'mission_verify_laboratory_checkout', 'mission_verify_laboratory_inspect', 'mission_verify_laboratory_construct',
    'mission_verify_laboratory_verify', 'mission_verify_laboratory_export', 'mission_verify_laboratory_writeback_prepare',
    'mission_commit_plan', 'mission_execute_committed'
  ];
  const tools = [
    ...engineering.map(name => ({ name, description: name.replaceAll('_', ' ') })),
    ...specialists.map(name => ({ name, description: name.replaceAll('_', ' ') })),
    ...Array.from({ length: 50 }, (_, index) => ({ name: 'incidental_' + index, description: 'Unrelated catalog entry.' }))
  ];
  assert.ok(tools.length >= 80);
  const focused = focusMissionTools(tools, {
    goal: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja where product_source_checkout is missing from LINUX_MUTATION_TOOLS.',
    decisionExposure: true
  }).map(tool => tool.name);
  assert.equal(focused.length, tools.length);
  for (const name of engineering) assert.equal(focused.includes(name), true, name);
  for (const name of specialists) assert.equal(focused.includes(name), true, name);
  const widened = focusMissionTools(tools, {
    goal: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja where product_source_checkout is missing from LINUX_MUTATION_TOOLS.',
    decisionExposure: true,
    evidenceToolHints: ['game_inspect_project']
  }).map(tool => tool.name);
  assert.equal(widened.includes('capability_acquire'), true);
  assert.equal(widened.includes('game_inspect_project'), true);
});

test('construction budget pressure keeps Blender delivery on the existing asset importer', () => {
  const tools = [
    { name: 'application_discover' },
    { name: 'application_observe' },
    { name: 'application_invoke' },
    { name: 'chat_asset_import_chunks' },
    { name: 'chat_asset_import_engine_manifest' },
    { name: 'chat_asset_render_preview' },
    { name: 'habitat_unrelated_tool' },
    { name: 'finance_unrelated_tool' }
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Create an original 3D GLB asset, rig it and deliver the model',
    budgetPressure: true
  }).map(tool => tool.name);
  assert.equal(focused.includes('application_invoke'), true);
  assert.equal(focused.includes('chat_asset_import_engine_manifest'), true);
  assert.equal(focused.includes('habitat_unrelated_tool'), true);
  assert.equal(focused.length, tools.length);
});

test('old tool history does not hide authorized tools from the outbound catalog', () => {
  const tools = [
    { name: 'update_plan', description: 'Update the active plan.' },
    { name: 'capability_acquire', description: 'Discover capabilities on demand.' },
    { name: 'workspace_search', description: 'Search current workspace.' },
    ...Array.from({ length: 42 }, (_, index) => ({
      name: 'obsolete_' + index, description: 'Unrelated historical method ' + index
    }))
  ];
  const historical = Array.from({ length: 42 }, (_, index) => ({
    kind: 'tool', name: 'obsolete_' + index, status: 'ok', historical: true
  }));
  const focused = focusMissionTools(tools, {
    goal: 'Review the current workspace evidence',
    decisionExposure: true,
    priorReceipts: historical,
    evidenceToolHints: ['workspace_search']
  }).map(tool => tool.name);
  assert.ok(focused.includes('workspace_search'));
  assert.ok(focused.includes('capability_acquire'));
  assert.equal(focused.length, tools.length);
});

test('recently used specialist remains available while older catalog history is bounded', () => {
  const tools = [
    ...Array.from({ length: 30 }, (_, index) => ({
      name: 'incidental_' + index, description: 'Incidental tool ' + index
    })),
    { name: 'recent_specialist', description: 'Currently needed specialist.' },
    { name: 'capability_acquire', description: 'Capability discovery.' }
  ];
  const focused = focusMissionTools(tools, {
    goal: 'Review the result',
    decisionExposure: true,
    receipts: [{ kind: 'tool', name: 'recent_specialist', status: 'ok' }]
  }).map(tool => tool.name);
  assert.ok(focused.includes('recent_specialist'));
  assert.ok(focused.includes('capability_acquire'));
});

test('duplicate and unavailable hints cannot crowd out authorized evidence hints', () => {
  const tools = Array.from({ length: 30 }, (_, i) => ({ name: 'probe_' + i }));
  const options = { goal: 'inspect', mission: { plan: [] } };
  const clean = focusMissionTools(tools, { ...options, evidenceToolHints: ['probe_28'], skillToolHints: ['probe_29'] });
  const noisy = focusMissionTools(tools, {
    ...options,
    evidenceToolHints: [...Array(30).fill('unavailable'), ...Array(30).fill('probe_28')],
    skillToolHints: ['probe_29']
  });
  assert.deepEqual(noisy.map(tool => tool.name), clean.map(tool => tool.name));
  assert.equal(noisy.length, tools.length);
  assert.ok(noisy.every(tool => tools.includes(tool)));
  assert.ok(noisy.indexOf(tools[29]) < noisy.indexOf(tools[0]));
});
