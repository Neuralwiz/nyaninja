import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  observeAdaptiveEnvironment, adaptiveStrategyLearningScope, rankAdaptiveStrategies, formatAdaptiveStrategyInstruction
} from '../src/core/adaptive-strategy.mjs';

function registry() {
  const value = new ToolRegistry();
  value.register({ name: 'browser_read', description: 'Read page', risk: 'read', capabilities: ['web.read'], effects: ['observe.page'], execute: async () => ({}) });
  value.register({ name: 'browser_extract', description: 'Extract page', risk: 'read', capabilities: ['web.read'], effects: ['observe.page', 'extract.data'], execute: async () => ({}) });
  value.register({ name: 'browser_write', description: 'Write page', risk: 'write', capabilities: ['web.read'], effects: ['observe.page'], execute: async () => ({}) });
  value.register({ name: 'terminal_exec', description: 'Run shell', risk: 'write', capabilities: ['workspace.execute'], effects: ['mutate.workspace'], availability: false, availabilityReason: 'SHELL_EXECUTION_BLOCKED', execute: async () => ({}) });
  value.register({ name: 'github_push', description: 'Push source', risk: 'external', capabilities: ['repository.write'], effects: ['publish.external'], approvalPolicy: 'always', execute: async () => ({}) });
  value.register({ name: 'unrelated', description: 'Unrelated', risk: 'read', capabilities: ['weather.read'], effects: ['observe.weather'], execute: async () => ({}) });
  return value;
}

test('environment observation is derived from the registry and content addressed', () => {
  const registryValue = registry();
  const first = observeAdaptiveEnvironment({ registry: registryValue, toolCapabilities: ['web.read', 'workspace.execute'] });
  const second = observeAdaptiveEnvironment({ registry: registryValue, toolCapabilities: ['web.read', 'workspace.execute'] });
  assert.equal(first.digest, second.digest);
  assert.equal(first.tools.find(item => item.name === 'terminal_exec').eligible, false);
  assert.equal(first.tools.find(item => item.name === 'unrelated').eligible, false);
  assert.equal(first.tools.find(item => item.name === 'browser_read').eligible, true);
});

test('ranks an equivalent safe alternative using capability and effect overlap', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue, toolCapabilities: ['web.read', 'workspace.execute'] });
  const decision = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'terminal_exec',
    diagnosis: { category: 'capability_unavailable', stopCurrentPath: false },
    failedStatus: 'blocked', receipts: [
      { kind: 'tool', name: 'browser_read', status: 'ok', id: 'r3' },
      { kind: 'tool', name: 'browser_extract', status: 'failed', id: 'r4' }
    ]
  });
  assert.equal(decision.status, 'no_safe_alternative');
  const webDecision = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'browser_read',
    diagnosis: { category: 'capability_unavailable', stopCurrentPath: false },
    failedStatus: 'failed', receipts: [{ kind: 'tool', name: 'browser_extract', status: 'ok', id: 'r5' }]
  });
  assert.equal(webDecision.selected.toolName, 'browser_extract');
  assert.equal(webDecision.alternatives.some(item => item.toolName === 'browser_write'), false);
  assert.match(formatAdaptiveStrategyInstruction(webDecision), /browser_extract/);
  assert.match(formatAdaptiveStrategyInstruction(webDecision), /not proof of goal completion/i);
});

test('never route around an unknown non-read effect', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue });
  const decision = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'terminal_exec',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'unknown'
  });
  assert.equal(decision.selected, null);
  assert.equal(decision.reason, 'non_read_effect_requires_reconciliation');
});

test('external effect failures require reconciliation and approval handoff is never bypassed', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue });
  const unknownExternal = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'github_push',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'failed'
  });
  assert.equal(unknownExternal.reason, 'non_read_effect_requires_reconciliation');
  const auth = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'github_push',
    diagnosis: { category: 'authentication_required', stopCurrentPath: true },
    failedStatus: 'blocked'
  });
  assert.equal(auth.reason, 'owner_or_integration_handoff_required');
});

test('tool receipt history is explicitly not treated as causal or goal-level evidence', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue });
  const decision = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'browser_read',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'failed', receipts: [{ kind: 'tool', name: 'browser_extract', status: 'ok', id: 'r8' }]
  });
  assert.equal(decision.selected.history.interpretation, 'operational_observation_not_goal_success_proof');
  assert.equal(decision.learningBoundary, 'causal_lessons_are_admitted_and_exact_scope_matched_not_guessed');
});

test('causal lessons influence ranking only under an exact admitted scope', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue });
  const learningScope = adaptiveStrategyLearningScope({
    environment, failedToolName: 'browser_read', failureSignature: 'NETWORK_TIMEOUT', projectId: 'project-a'
  });
  const lesson = {
    schema: 'nyaninja/causal-lesson/v1',
    lessonId: 'cl_' + 'a'.repeat(40),
    claim: 'causal_under_declared_conditions',
    scope: learningScope,
    intervention: { id: 'browser_extract' },
    results: { discovery: { thresholdPassed: true }, holdout: { thresholdPassed: true } },
    provenance: {
      verifierId: 'independent-verifier', experimentDigest: 'b'.repeat(64),
      verifierEvidenceDigest: 'c'.repeat(64), verifiedAt: '2026-12-16T10:00:00.000Z'
    }
  };
  const decision = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'browser_read',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'failed', failureSignature: 'NETWORK_TIMEOUT', projectId: 'project-a', learningScope, admittedLessons: [lesson]
  });
  assert.equal(decision.selected.toolName, 'browser_extract');
  assert.equal(decision.selected.learnedLessonCount, 1);
  assert.equal(decision.selected.learningEvidence, 'admitted_exact_scope_causal_lesson');
  assert.match(formatAdaptiveStrategyInstruction(decision), /independently admitted causal lesson/i);

  const wrongEnvironment = { ...lesson, scope: { ...learningScope, environmentDigest: 'd'.repeat(64) } };
  const rejected = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'browser_read',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'failed', failureSignature: 'NETWORK_TIMEOUT', projectId: 'project-a', learningScope, admittedLessons: [wrongEnvironment]
  });
  assert.equal(rejected.selected.learnedLessonCount, 0);

  const lookupFailed = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'browser_read',
    diagnosis: { category: 'transient_failure', stopCurrentPath: false },
    failedStatus: 'failed', failureSignature: 'NETWORK_TIMEOUT', projectId: 'project-a', learningScope,
    learningLookupStatus: 'failed'
  });
  assert.equal(lookupFailed.learningStatus, 'lookup_failed');
  assert.match(formatAdaptiveStrategyInstruction(lookupFailed), /retrieval was unavailable/i);
});

test('learning scope is deterministic and requires an exact project identity', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue });
  const input = { environment, failedToolName: 'browser_read', failureSignature: 'NETWORK_TIMEOUT', projectId: 'project-a' };
  assert.deepEqual(adaptiveStrategyLearningScope(input), adaptiveStrategyLearningScope(input));
  assert.equal(adaptiveStrategyLearningScope({ ...input, projectId: null }), null);
  assert.equal(adaptiveStrategyLearningScope({ ...input, failedToolName: 'x'.repeat(57) }), null);
});

test('ambiguous writes expose inspection candidates without selecting a replacement mutation', () => {
  const registryValue = registry();
  const environment = observeAdaptiveEnvironment({ registry: registryValue, toolCapabilities: ['web.read'] });
  const decision = rankAdaptiveStrategies({
    environment, registry: registryValue, failedToolName: 'browser_write',
    diagnosis: { category: 'outcome_unknown', stopCurrentPath: false }, failedStatus: 'unknown'
  });
  assert.equal(decision.selected, null);
  assert.deepEqual(decision.alternatives, []);
  assert.deepEqual(decision.inspectionCandidates.map(item => item.toolName), ['browser_extract', 'browser_read']);
  assert.match(formatAdaptiveStrategyInstruction(decision), /exact affected resource and operation/);
  const denied = rankAdaptiveStrategies({
    environment: observeAdaptiveEnvironment({ registry: registryValue, toolCapabilities: ['weather.read'] }),
    registry: registryValue, failedToolName: 'browser_write',
    diagnosis: { category: 'outcome_unknown', stopCurrentPath: false }, failedStatus: 'unknown'
  });
  assert.equal(denied.inspectionCandidates, undefined);
});

test('runtime suppression changes environment identity and excludes failed inspection routes', () => {
  const registryValue = registry();
  const baseline = observeAdaptiveEnvironment({ registry: registryValue });
  const environment = observeAdaptiveEnvironment({ registry: registryValue, suppressedToolNames: ['browser_extract'] });
  assert.notEqual(environment.digest, baseline.digest);
  assert.equal(environment.tools.find(tool => tool.name === 'browser_extract').eligible, false);
  const decision = rankAdaptiveStrategies({ environment, registry: registryValue, failedToolName: 'browser_write', failedStatus: 'unknown', diagnosis: { category: 'outcome_unknown' } });
  assert.deepEqual(decision.inspectionCandidates.map(item => item.toolName), ['browser_read']);
  const alternative = rankAdaptiveStrategies({ environment, registry: registryValue, failedToolName: 'browser_read', failedStatus: 'failed', diagnosis: { category: 'transient_failure' } });
  assert.equal(alternative.selected, null);
});

test('recent blocked alternatives lose priority without becoming permanently unavailable', () => {
  const registryValue = registry();
  registryValue.register({name:'browser_probe',description:'Probe page',risk:'read',capabilities:['web.read'],effects:['observe.page'],execute:async()=>({})});
  const environment = observeAdaptiveEnvironment({registry:registryValue});
  const input = {environment,registry:registryValue,failedToolName:'browser_read',diagnosis:{category:'transient_failure',stopCurrentPath:false}};
  assert.equal(rankAdaptiveStrategies(input).selected.toolName,'browser_extract');
  const decision = rankAdaptiveStrategies({...input,receipts:[{kind:'tool',name:'browser_extract',status:'blocked',id:'blocked-1'}]});
  assert.equal(decision.selected.toolName,'browser_probe');
  assert.ok(decision.alternatives.some(item=>item.toolName==='browser_extract'));
});

test('shared generic network effects do not establish tool equivalence',()=>{
 const value=registry();
 value.register({name:'source_read',description:'Read source',risk:'read',capabilities:['repository.read'],effects:['network.read'],execute:async()=>({})});
 value.register({name:'weather_lookup',description:'Weather',risk:'read',capabilities:['weather.read'],effects:['network.read'],execute:async()=>({})});
 const decision=rankAdaptiveStrategies({environment:observeAdaptiveEnvironment({registry:value}),registry:value,failedToolName:'source_read',diagnosis:{category:'transient_failure'},failedStatus:'failed'});
 assert.equal(decision.selected,null);
 assert.equal(decision.alternatives.length,0);
});

test('shared permissions require matching observations when the registry describes the evidence', () => {
  const registry = new ToolRegistry();
  const definition = {
    name: 'inspect_source', description: 'Read text', risk: 'read',
    capabilities: ['workspace.read'], effects: ['workspace.read'],
    observations: ['source.text'], execute: async () => ({})
  };
  registry.register(definition)
    .register({ ...definition, name: 'asset_budget', observations: ['asset.cost'] })
    .register({ ...definition, name: 'asset_inventory', observations: undefined })
    .register({ ...definition, name: 'find_matches', observations: ['source.text', 'source.paths'] });
  const decision = rankAdaptiveStrategies({
    registry, environment: observeAdaptiveEnvironment({ registry }),
    failedToolName: 'inspect_source', diagnosis: { category: 'transient_failure' }
  });
  assert.deepEqual(decision.alternatives.map(item => item.toolName), ['find_matches']);
  assert.deepEqual(decision.selected.matchingObservations, ['source.text']);
  assert.throws(() => new ToolRegistry().register({ ...definition, observations: ['../admin'] }), /TOOL_METADATA_INVALID/);
  const old = new ToolRegistry().register({ ...definition, observations: undefined });
  const current = new ToolRegistry().register(definition);
  assert.equal(old.get(definition.name).contractDigest, current.get(definition.name).contractDigest,
    'adding recommendation metadata must not invalidate execution receipts');
  assert.notEqual(observeAdaptiveEnvironment({registry: old}).digest, observeAdaptiveEnvironment({registry: current}).digest);
});
