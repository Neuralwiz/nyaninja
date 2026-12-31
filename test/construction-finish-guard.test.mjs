import test from 'node:test';
import assert from 'node:assert/strict';
import { constructionFinishGuard, constructionState, constructionFeedback, constructionProductUnderstanding } from '../src/core/construction-finish-guard.mjs';
import { creativeStructureDigest } from '../src/core/creative-geometry-structure.mjs';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
const options = {goal:'Skapa en interaktiv 3D-modell med gånganimation',available:true};
test('model delivery requires a stored candidate, not a promise or failed tool',()=>{
  assert.equal(constructionFinishGuard([],options).reason,'MODEL_DELIVERY_INCOMPLETE');
  const row = {kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'not_run',continueMission:true}};
  assert.ok(constructionFinishGuard([row],options));
  assert.ok(constructionFinishGuard([{...row,output:{status:'candidate_stored'}}],options));
  assert.equal(constructionFinishGuard([{...row,output:{status:'candidate_stored',chatAsset:{assetId:'candidate-1',sha256:'a'.repeat(64)}}}],options),null);
  assert.equal(constructionFinishGuard([],{goal:'Simulera ett fysikexperiment',available:true}),null);
  assert.equal(constructionFinishGuard([],{goal:'Hur skapar man en modell?',available:true}),null);
  assert.equal(constructionFinishGuard([],{goal:'Skapa en original animerad AAA-stil boss och ett sparat 3D-asset',available:true}).reason,'MODEL_DELIVERY_INCOMPLETE');
  assert.equal(constructionFinishGuard([],{goal:'Skapa en original kort animation: en lysande komet som rör sig över en mörk himmel.',available:true}).reason,'MODEL_DELIVERY_INCOMPLETE');
});

test('inspection evidence is revision-bound and cannot prove visual or physical quality',()=>{
  const opts={...options,goal:options.goal+' och inspektera resultatet'};
  const candidate=(id,hash)=>({kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:id,sha256:hash}}});
  const a=candidate('a','a'.repeat(64)), b=candidate('b','b'.repeat(64));
  const inspection={kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:'a',sha256:'a'.repeat(64)}};
  assert.equal(constructionFinishGuard([a],opts).reason,'MODEL_INSPECTION_INCOMPLETE');
  assert.equal(constructionFinishGuard([a,inspection],opts),null);
  assert.equal(constructionFinishGuard([a,inspection,b],opts).reason,'MODEL_INSPECTION_INCOMPLETE');
  assert.equal(constructionState([a,inspection,b]).inspection,null);
  assert.equal(constructionState([a,inspection]).physicalValidity,'not_verified');
});

test('construction feedback distinguishes failed transport from stored revision and preserves uncertainty',()=>{
  const failed={kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'not_run',reason:'ASSET_GRAPH_INVALID',diagnostic:'joint hierarchy'}};
  const feedback=constructionFeedback([failed],options.goal);
  assert.equal(feedback.next,'resolve_diagnostic_or_change_method');
  assert.equal(feedback.lastFailure.diagnostic,'joint hierarchy');
  assert.equal(feedback.candidate,null);
  const stored={kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:'a',sha256:'a'.repeat(64)}}};
  const next=constructionFeedback([failed,stored],options.goal);
  assert.equal(next.next,'inspect_current_revision');
  assert.equal(next.lastFailure,null);
  assert.equal(next.visualQuality,'not_verified');
  assert.equal(constructionFeedback([], 'Simulera ett fysikexperiment'),null);
  const gameTarget = constructionFeedback([], 'Skapa ett actionspel med en bunden bossmodell', ['chat_asset_revision_brief'], {
    constructionTarget: {
      assetId: 'boss-1', sha256: 'b'.repeat(64), gameObjectId: 'boss-model',
      status: 'bound_model_not_instantiated', artifactDigest: 'a'.repeat(64)
    }
  });
  assert.equal(gameTarget.constructionTarget.assetId, 'boss-1');
  assert.equal(gameTarget.constructionTarget.sha256, 'b'.repeat(64));
  assert.ok(gameTarget.toolHints.includes('chat_asset_revision_brief'));
  assert.match(gameTarget.observations[0], /bound_model_not_instantiated/);
});

test('tool hints respect registered capabilities and repeated failures',()=>{
  const failed={kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'not_run',reason:'ASSET_GRAPH_INVALID'}};
  const available=['chat_asset_compile_graph','engine_runtime_probe','chat_asset_repair_draft'];
  const first=constructionFeedback([failed],options.goal,available);
  assert.deepEqual(first.toolHints,['chat_asset_repair_draft','chat_asset_compile_graph']);
  const repeated=constructionFeedback([failed,failed],options.goal,available);
  assert.equal(repeated.repeatedFailure,true);
  assert.equal(repeated.next,'change_method_or_resolve_missing_prerequisite');
  assert.deepEqual(repeated.toolHints,['engine_runtime_probe','chat_asset_repair_draft']);
  assert.deepEqual(constructionFeedback([failed,failed],options.goal,[]).toolHints,[]);
});

test('evolution feedback advances from exact revision inspection to measurement and scheduling',()=>{
  const candidate=(id,parentId)=>({kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:id,sha256:id.repeat(64),parentId}}});
  const rows=[candidate('a',null),candidate('b','a'),{kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:'b',sha256:'b'.repeat(64)}}];
  const tools=['chat_asset_measure_revisions','chat_asset_design_frontier','chat_asset_evolution_schedule'];
  assert.deepEqual(constructionFeedback(rows,options.goal,tools).toolHints,['chat_asset_measure_revisions']);
  rows.push({kind:'tool',name:'chat_asset_measure_revisions',status:'ok',output:{measurementVerification:'direct_byte_observation',measurements:[{assetId:'b',sha256:'b'.repeat(64)}]}});
  const feedback=constructionFeedback(rows,options.goal,tools);
  assert.deepEqual(feedback.toolHints,['chat_asset_design_frontier','chat_asset_evolution_schedule']);
  assert.equal(feedback.evolution.executionAuthorized,false);
  assert.equal(feedback.evolution.revisionCount,2);
  assert.equal(constructionFeedback([...rows,candidate('c','b')],options.goal,tools).evolution.measuredCurrent,false);
});

test('graph revisions invalidate old evidence and reuse current render inputs',()=>{
  const candidate=(name,id)=>({kind:'tool',name,status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:id,sha256:id.repeat(64)}}});
  const inspect=id=>({kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:id,sha256:id.repeat(64)}});
  const render=id=>({kind:'tool',name:'chat_asset_render_evidence',status:'ok',output:{model:{assetId:id,sha256:id.repeat(64)},inputEvidence:'verified',suppliedViewIds:['view-'+id]}});
  const tools=['chat_asset_inspect','chat_asset_render_evidence'];
  const rows=[candidate('chat_asset_compile_graph','a'),inspect('a'),render('a')];
  assert.equal(constructionState(rows).render.inputEvidence,'verified');
  assert.deepEqual(constructionFeedback(rows,options.goal,tools).toolHints,[]);
  rows.push(candidate('chat_asset_revise_graph','b'));
  assert.equal(constructionState(rows).candidate.assetId,'b');
  assert.equal(constructionState(rows).inspection,null);
  assert.equal(constructionState(rows).render,null);
  assert.deepEqual(constructionFeedback(rows,options.goal,tools).toolHints,['chat_asset_inspect']);
  rows.push(inspect('b'),render('b'));
  assert.deepEqual(constructionFeedback(rows,options.goal,tools).toolHints,[]);
  assert.equal(constructionState(rows).visualQuality,'not_verified');
});

test('verified raster identities without supplied pixels do not suppress visual review hints',()=>{
 const rows=[{kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:'a',sha256:'a'.repeat(64)}}},{kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:'a',sha256:'a'.repeat(64)}},{kind:'tool',name:'chat_asset_render_evidence',status:'ok',output:{model:{assetId:'a',sha256:'a'.repeat(64)},inputEvidence:'verified',suppliedViewIds:[],omittedViewIds:['large-view']}}];
 const feedback=constructionFeedback(rows,options.goal,['chat_asset_render_evidence']);
 assert.equal(feedback.visualInputs,'not_supplied');
 assert.equal(feedback.visualQuality,'not_verified');
 assert.deepEqual(feedback.toolHints,['chat_asset_render_evidence']);
 assert.deepEqual(constructionFeedback(rows,'Skapa en 3D-modell och en rendered preview',['chat_asset_render_preview','chat_asset_render_evidence']).toolHints,['chat_asset_render_evidence']);
});


test('persistent measured defects across sampling ask for a different geometric method',()=>{
  const invoke=(resolution,nonManifoldEdges,vertices)=>({
    kind:'tool',name:'application_invoke',status:'ok',
    input:{operations:[{op:'add_sdf_mesh',args:{name:'Lattice',resolution,primitives:[]}},{op:'analyze_topology',args:{name:'Lattice'}}]},
    output:{status:'ok',operationResults:[
      {op:'add_sdf_mesh',output:{name:'Lattice',resolution,meshingResolution:resolution,vertices,nonManifoldEdges,closed:nonManifoldEdges===0}},
      {op:'analyze_topology',output:{name:'Lattice',vertices,nonManifoldEdges,closed:nonManifoldEdges===0}}
    ]}
  });
  const tools=['application_discover','application_invoke','algorithm_evaluate'];
  const first=constructionFeedback([invoke(24,24,1200)],options.goal,tools);
  assert.equal(first.methodEscalation,null);
  const persisted=constructionFeedback([invoke(24,24,1200),invoke(36,16,2400)],options.goal,tools);
  assert.equal(persisted.methodEscalation.reason,'DEFECT_PERSISTS_ACROSS_SAMPLING');
  assert.equal(persisted.methodEscalation.object,'Lattice');
  assert.equal(persisted.next,'change_method_or_resolve_missing_prerequisite');
  assert.ok(persisted.toolHints.includes('algorithm_evaluate'));
  assert.equal(JSON.stringify(persisted).includes('Surface Nets'),false);
  assert.equal(JSON.stringify(persisted).includes('dual contouring'),false);
  const cleared=constructionFeedback([invoke(24,24,1200),invoke(36,0,2400)],options.goal,tools);
  assert.equal(cleared.methodEscalation,null);
});

test('missed coverage or lost features drive refine, parameter change or method escalation',()=>{
  const invoke=(resolution, coveragePercent, lostFeatures)=>({
    kind:'tool',name:'application_invoke',status:'ok',
    input:{operations:[{op:'add_sdf_mesh',args:{name:'Body',resolution,primitives:[]}}]},
    output:{status:'ok',operationResults:[
      {op:'add_sdf_mesh',output:{
        name:'Body',resolution,meshingResolution:resolution,vertices:26,nonManifoldEdges:0,closed:true,
        coverage:{percent:coveragePercent,missP95:coveragePercent<95?0.08:0.001,missMax:coveragePercent<95?0.2:0.002},
        featureReport:{lostFeatures,preserved:lostFeatures.length===0,smallDetails:{belowScale:lostFeatures.includes('small_details_below_sampling')}}
      }}
    ]}
  });
  const tools=['application_discover','application_invoke','algorithm_evaluate'];
  const lost=constructionFeedback([invoke(24,100,['small_details_below_sampling','lost_sharp_edges'])],options.goal,tools);
  assert.equal(lost.methodEscalation.reason,'FEATURE_LOSS_MEASURED');
  assert.equal(lost.methodEscalation.nextAction,'local_refine_or_change_params');
  assert.equal(lost.next,'local_refine_or_change_params');
  assert.equal(JSON.stringify(lost).includes('Surface Nets'),false);
  const missed=constructionFeedback([invoke(24,62,[]),invoke(36,58,[])],options.goal,tools);
  assert.equal(missed.methodEscalation.reason,'COVERAGE_MISS_PERSISTS_ACROSS_SAMPLING');
  assert.equal(missed.methodEscalation.nextAction,'change_method_or_resolve_missing_prerequisite');
  assert.equal(JSON.stringify(missed).includes('dual contouring'),false);
  const recovered=constructionFeedback([invoke(24,62,['lost_cavity']),invoke(36,99,[])],options.goal,tools);
  assert.equal(recovered.methodEscalation,null);
  const budgeted=(vertices,maxVertices)=>({
    kind:'tool',name:'application_invoke',status:'ok',
    input:{operations:[{op:'add_sdf_mesh',args:{name:'Body',resolution:24,maxVertices,primitives:[]}}]},
    output:{status:'ok',operationResults:[
      {op:'add_sdf_mesh',output:{
        name:'Body',resolution:24,meshingResolution:24,vertices,nonManifoldEdges:0,closed:true,
        coverage:{percent:100,missP95:0.001,missMax:0.002},
        featureReport:{lostFeatures:['lost_sharp_edges'],preserved:false},
        tradeoff:{maxVertices,vertices,peakMemoryBytes:vertices*1000}
      }}
    ]}
  });
  const roomy=constructionFeedback([budgeted(400,6000)],options.goal,tools);
  const tight=constructionFeedback([budgeted(5900,6000)],options.goal,tools);
  assert.equal(roomy.methodEscalation.nextAction,'local_refine_or_change_params');
  assert.notEqual(tight.methodEscalation.nextAction, roomy.methodEscalation.nextAction);
  assert.ok(Array.isArray(roomy.methodEscalation.candidates) && roomy.methodEscalation.candidates.length >= 2);
  assert.equal(JSON.stringify(roomy).includes('Surface Nets'),false);
});

test('prior mission receipts keep the stored candidate in continuation feedback',()=>{
 const prior=[{kind:'tool',name:'chat_asset_compile_graph',status:'ok',historical:true,priorRunId:'old',output:{status:'candidate_stored',chatAsset:{assetId:'candidate-fc7d7a1f044aa20f683d8fd01b625208',sha256:'b'.repeat(64)}}},{kind:'tool',name:'chat_asset_inspect',status:'ok',historical:true,priorRunId:'old',output:{assetId:'candidate-fc7d7a1f044aa20f683d8fd01b625208',sha256:'b'.repeat(64)}}];
 const feedback=constructionFeedback(prior,'Skapa en 3D-modell och en rendered preview',['chat_asset_render_preview','chat_asset_render_evidence','chat_asset_inspect']);
 assert.equal(feedback.candidate.assetId,'candidate-fc7d7a1f044aa20f683d8fd01b625208');
 assert.deepEqual(feedback.toolHints,['chat_asset_render_preview']);
 assert.equal(feedback.next,'produce_current_revision_raster');
});

test('high visual ambition requires exact revision inspection and supplied pixels',()=>{
 const opts={goal:'Skapa en 3D-modell i världsklass',available:true};
 const candidate=id=>({kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:id,sha256:id.repeat(64)}}});
 const inspect=id=>({kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:id,sha256:id.repeat(64)}});
 const render=(id,views)=>({kind:'tool',name:'chat_asset_render_evidence',status:'ok',output:{model:{assetId:id,sha256:id.repeat(64)},inputEvidence:'verified',suppliedViewIds:views}});
 const rows=[candidate('a')];
 assert.equal(constructionFinishGuard(rows,opts).reason,'MODEL_INSPECTION_INCOMPLETE');
 rows.push(inspect('a'),render('a',[]));
 assert.equal(constructionFinishGuard(rows,opts).reason,'MODEL_VISUAL_EVIDENCE_INCOMPLETE');
 assert.equal(constructionFeedback(rows,opts.goal).next,'obtain_current_revision_visual_inputs');
 rows.push(render('a',['front']));
 assert.equal(constructionFinishGuard(rows,opts),null);
 assert.equal(constructionState(rows).visualQuality,'not_verified');
 rows.push(candidate('b'),inspect('b'));
 assert.equal(constructionFinishGuard(rows,opts).reason,'MODEL_VISUAL_EVIDENCE_INCOMPLETE');
});

test('unchanged preview failure blocks another visual-evidence model round',()=>{
 const sha='a'.repeat(64);
 const rows=[
  {kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:'a',sha256:sha}}},
  {kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:'a',sha256:sha}},
  {kind:'tool',name:'chat_asset_render_preview',status:'failed',input:{candidateSha256:sha},output:{failureCode:'GLB_PREVIEW_FILE_MISSING',implementationId:'glb-preview-png-capture-v1'}}
 ];
 const guard=constructionFinishGuard(rows,{goal:'Skapa en 3D-modell i världsklass',available:true});
 assert.equal(guard.reason,'MODEL_PREVIEW_BLOCKED');
 assert.equal(guard.blocked,true);
});

test('construction observations change the Operator next action and stay revision-bound', () => {
  const stored = { kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'a', sha256: 'a'.repeat(64) } } };
  const inspected = { kind: 'tool', name: 'chat_asset_inspect', status: 'ok', output: { assetId: 'a', sha256: 'a'.repeat(64), structuralEvidence: { status: 'passed', errors: [] }, motionEvidence: { status: 'measured' } } };
  const failed = { kind: 'tool', name: 'chat_asset_inspect', status: 'ok', output: { assetId: 'a', sha256: 'a'.repeat(64), structuralEvidence: { status: 'failed', errors: ['MESH_MISSING'] }, motionEvidence: { status: 'not_run' } } };
  const rendered = { kind: 'tool', name: 'chat_asset_render_evidence', status: 'ok', output: { model: { assetId: 'a', sha256: 'a'.repeat(64) }, inputEvidence: 'verified', suppliedViewIds: ['front'] } };
  const revised = { kind: 'tool', name: 'chat_asset_revise_graph', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'b', sha256: 'b'.repeat(64), parentId: 'a' } } };

  const uninspected = constructionProductUnderstanding([stored]);
  assert.equal(uninspected.next, 'inspect_current_revision');
  assert.equal(uninspected.visualQuality, 'not_verified');
  assert.equal(uninspected.physicalValidity, 'not_verified');
  const working = composeObservationWorkingSet({ receipts: [stored] });
  assert.ok(working.knowledgeGaps.includes('product_candidate_uninspected'));
  assert.equal(composeMissionIntelligence({ receipts: [stored] }).execute.nextAction, 'observe');
  assert.match(formatMissionIntelligence(composeMissionIntelligence({ receipts: [stored] })), /PRODUCT UNDERSTANDING/);

  const broken = composeMissionIntelligence({ receipts: [stored, failed] });
  assert.equal(broken.execute.nextAction, 'diagnose');
  assert.ok(broken.observations.knowledgeGaps.includes('product_structure_failed'));
  const focused = focusMissionTools([
    { name: 'chat_asset_inspect', description: 'inspect' },
    { name: 'chat_asset_revise_graph', description: 'revise' },
    { name: 'workspace_read_file', description: 'read' }
  ], { goal: 'improve the creature', receipts: [stored, failed] });
  assert.ok(focused.slice(0, 2).some(tool => tool.name === 'chat_asset_revise_graph' || tool.name === 'chat_asset_inspect'));

  const needsViews = composeObservationWorkingSet({ receipts: [stored, inspected] });
  assert.ok(needsViews.knowledgeGaps.includes('product_raster_missing'));
  assert.ok(needsViews.knowledgeGaps.includes('product_visual_inputs_missing'));
  assert.equal(composeMissionIntelligence({ receipts: [stored, inspected, rendered] }).product.visualQuality, 'not_verified');
  assert.equal(constructionProductUnderstanding([stored, inspected, rendered, revised]).inspection, 'not_run');
  assert.equal(constructionProductUnderstanding([stored, inspected, rendered, revised]).assetId, 'b');
});

test('live construction feedback follows missing verified effects, not invoke counts', () => {
  const goal = 'Skapa en interaktiv 3D-modell med gånganimation';
  const tools = ['application_discover', 'application_invoke', 'application_observe', 'application_visual_observe', 'chat_asset_import_engine_manifest'];
  const empty = constructionFeedback([], goal, tools);
  assert.equal(empty.evidenceBoundNext?.tool, 'application_discover');
  assert.equal(empty.evidenceBoundNext?.effect, 'computer.observe');
  const inspectOnly = [
    { kind: 'tool', name: 'application_discover', status: 'ok', output: { status: 'ok' } },
    { kind: 'tool', name: 'application_invoke', status: 'ok', input: { operations: [{ op: 'inspect', args: {} }] }, output: { status: 'ok', sceneDigest: 'a'.repeat(64), blendSha256: 'b'.repeat(64), observation: { objects: [{ name: 'Hull' }] }, operationResults: [{ op: 'inspect' }] } },
    { kind: 'tool', name: 'application_invoke', status: 'ok', input: { operations: [{ op: 'measure_geometry', args: {} }] }, output: { status: 'ok', sceneDigest: 'a'.repeat(64), blendSha256: 'b'.repeat(64), observation: { objects: [{ name: 'Hull' }] }, operationResults: [{ op: 'measure_geometry' }] } }
  ];
  const afterInspect = constructionFeedback(inspectOnly, goal, tools);
  assert.equal(afterInspect.next, 'construct_candidate');
  assert.equal(afterInspect.evidenceBoundNext?.effect, 'scene.construct');
  assert.equal(afterInspect.evidenceBoundNext?.tool, 'application_invoke');
  const constructed = [...inspectOnly, {
    kind: 'tool', name: 'application_invoke', status: 'ok',
    input: { operations: [{ op: 'add_primitive', args: { name: 'Hull' } }] },
    output: {
      status: 'ok', sceneDigest: 'c'.repeat(64), blendSha256: 'd'.repeat(64),
      observation: { objects: [{ name: 'Hull' }] },
      operationResults: [{ op: 'add_primitive' }],
      structuralVerification: { status: 'failed', sceneDigest: 'c'.repeat(64) }
    }
  }];
  const afterConstruct = constructionFeedback(constructed, goal, tools);
  assert.equal(afterConstruct.evidenceBoundNext?.effect, 'structure.verify');
  assert.equal(afterConstruct.next, 'construct_candidate');
});

test('an inspect-only application invoke is not a creative revision', () => {
  const goal = 'Improve the material of the existing asset';
  const sha = 'a'.repeat(64);
  const stored = { kind: 'tool', name: 'chat_asset_import_engine_manifest', status: 'ok', output: { status: 'candidate_stored', chatAsset: { assetId: 'a', sha256: sha } } };
  const visual = { kind: 'tool', name: 'application_visual_observe', status: 'ok', output: { status: 'ok' } };
  const inspectOnly = { kind: 'tool', name: 'application_invoke', status: 'ok', input: { operations: [{ op: 'inspect', args: {} }] }, output: { status: 'ok', operationResults: [{ op: 'inspect', output: { name: 'Assembly' } }] } };
  const observe = { kind: 'tool', name: 'application_observe', status: 'ok', output: { status: 'ok', requirementSatisfaction: { status: 'passed', glbSha256: sha, structureDigest: creativeStructureDigest(goal) } } };
  const revised = { kind: 'tool', name: 'application_invoke', status: 'ok', input: { operations: [{ op: 'add_material', args: { name: 'Skin', object: 'Assembly' } }] }, output: { status: 'ok', sceneDigest: 'c'.repeat(64), operationResults: [{ op: 'add_material', output: { name: 'Skin' } }] } };
  assert.equal(constructionFinishGuard([stored, visual, inspectOnly, observe], { goal, available: true }).reason, 'MODEL_DELIVERY_INCOMPLETE');
  assert.equal(constructionFinishGuard([stored, visual, revised, observe], { goal, available: true }), null);
});
