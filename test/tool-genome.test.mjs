import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createToolCompositionProposal, verifyToolCompositionProposal,
  assessToolRetirement, verifyToolRetirementAssessment,
  buildToolGenomeSnapshot, verifyToolGenomeSnapshot,
  proposeToolCompositionFromRegistry, verifyRegistryCompositionProposal,
  assessToolRetirementFromJournal
} from '../src/core/tool-genome.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const tools = [
  { name: 'file_reader', version: '1.2.0', risk: 'read', availability: true,
    capabilities: ['files.read'], effects: ['workspace.observe'],
    inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
  { name: 'code_analyzer', version: '2.0.0', risk: 'read', availability: true,
    capabilities: ['code.analyze'], effects: ['analysis.report'],
    inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
  { name: 'unsafe_writer', version: '1.0.0', risk: 'write', availability: true,
    capabilities: ['files.write'], effects: ['workspace.mutate'] }
];

test('composes multiple existing tools into a non-executable, least-authority proposal', () => {
  const proposal = createToolCompositionProposal({
    tools, selectedToolNames: ['file_reader', 'code_analyzer'],
    proposedName: 'verified_code_review',
    description: 'Read and analyze code, then produce a review report.',
    rationale: 'Combines independent read-only inspection capabilities.',
    expectedCapabilities: ['code.review'], expectedEffects: ['review.report'],
    counterHypothesis: 'A single existing analyzer may already be sufficient.'
  });
  assert.equal(verifyToolCompositionProposal(proposal), true);
  assert.equal(proposal.authority.executable, false);
  assert.equal(proposal.authority.inheritedPermissions, false);
  assert.equal(proposal.minimumInheritedRisk, 'read');
  assert.equal(proposal.proposedRiskClassification, 'pending_independent_effect_analysis');
  assert.equal(proposal.composition.length, 2);
  assert.ok(proposal.preflight.warnings.includes('new_capability_requires_new_implementation'));
  assert.equal(proposal.preflight.defaultExecutionMode, 'serial_until_independently_proven_safe');
});

test('rejects proposed names that collide with any registered source tool', () => {
  assert.throws(() => createToolCompositionProposal({
    tools, selectedToolNames: ['file_reader', 'code_analyzer'],
    proposedName: 'unsafe_writer', description: 'collision', rationale: 'must not shadow registry'
  }), /NAME_COLLISION/);
});

test('composition cannot silently hide a write-capable source', () => {
  const proposal = createToolCompositionProposal({
    tools, selectedToolNames: ['file_reader', 'unsafe_writer'],
    proposedName: 'combined_tool', description: 'A combined tool.',
    rationale: 'Tests risk inheritance.'
  });
  assert.equal(proposal.minimumInheritedRisk, 'write');
  assert.equal(proposal.authority.executable, false);
});

test('rejects duplicate, missing, unavailable and malformed composition sources', () => {
  assert.throws(() => createToolCompositionProposal({
    tools, selectedToolNames: ['file_reader', 'file_reader'],
    proposedName: 'new_tool', description: 'x', rationale: 'y'
  }), /INVALID/);
  assert.throws(() => createToolCompositionProposal({
    tools, selectedToolNames: ['file_reader', 'missing_tool'],
    proposedName: 'new_tool', description: 'x', rationale: 'y'
  }), /MISSING/);
  assert.throws(() => createToolCompositionProposal({
    tools: tools.map(tool => tool.name === 'file_reader' ? { ...tool, availability: false } : tool),
    selectedToolNames: ['file_reader', 'code_analyzer'],
    proposedName: 'new_tool', description: 'x', rationale: 'y'
  }), /INVALID/);
});

test('detects quarantine candidates but never mutates registry or execution state', () => {
  const assessment = assessToolRetirement({
    toolName: 'unsafe_writer',
    evidence: [{ toolName: 'unsafe_writer', kind: 'security', status: 'blocked', receiptHash: 'a'.repeat(64) }]
  });
  assert.equal(verifyToolRetirementAssessment(assessment), true);
  assert.match(assessment.recommendation, /^quarantine_recommended/);
  assert.equal(assessment.action.registryChanged, false);
  assert.equal(assessment.action.executionBlocked, false);
});

test('does not treat unknown outcomes as proof of danger or safety', () => {
  const assessment = assessToolRetirement({
    toolName: 'file_reader',
    evidence: [{ toolName: 'file_reader', kind: 'tool', status: 'unknown', receiptHash: 'b'.repeat(64) }]
  });
  assert.equal(assessment.recommendation, 'investigate_unknown_outcomes');
  assert.equal(assessment.interpretation.missingEvidenceDoesNotMeanSafe, true);
});

test('rejects tampered proposal and retirement assessment digests', () => {
  const proposal = createToolCompositionProposal({
    tools, selectedToolNames: ['file_reader', 'code_analyzer'],
    proposedName: 'new_tool', description: 'x', rationale: 'y'
  });
  assert.equal(verifyToolCompositionProposal({ ...proposal, proposedTool: { ...proposal.proposedTool, name: 'changed' } }), false);
  const assessment = assessToolRetirement({ toolName: 'unsafe_writer' });
  assert.equal(verifyToolRetirementAssessment({ ...assessment, recommendation: 'safe' }), false);
});

test('builds a read-only genome from the actual registry and proposes from active tools only', () => {
  const registry = new ToolRegistry();
  for (const tool of tools) registry.register({
    ...tool, description: tool.name + ' test tool',
    execute: async () => ({ status: 'ok' })
  });
  registry.setAvailability('unsafe_writer', false);
  const snapshot = buildToolGenomeSnapshot({ registry });
  assert.equal(verifyToolGenomeSnapshot(snapshot), true);
  assert.equal(snapshot.activeTools.length, 2);
  assert.equal(snapshot.inactiveTools[0].name, 'unsafe_writer');
  assert.equal(snapshot.boundary.executableFunctionsIncluded, false);
  const result = proposeToolCompositionFromRegistry({
    registry, selectedToolNames: ['file_reader', 'code_analyzer'],
    proposedName: 'registry_review', description: 'Read and analyze code.',
    rationale: 'Use only active registry tools.'
  });
  assert.equal(verifyRegistryCompositionProposal(result), true);
  assert.equal(result.authority.registered, false);
  assert.equal(result.proposal.composition.length, 2);
  assert.throws(() => proposeToolCompositionFromRegistry({
    registry, selectedToolNames: ['file_reader', 'code_analyzer'],
    proposedName: 'unsafe_writer', description: 'collides with quarantined tool', rationale: 'inactive names remain reserved'
  }), /NAME_COLLISION/);
});

test('rejects a registry snapshot without the trusted introspection interface', () => {
  assert.throws(() => buildToolGenomeSnapshot({ registry: { get: () => null } }), /REGISTRY_UNAVAILABLE/);
});

test('derives quarantine evidence from the trusted journal rather than caller-supplied claims', () => {
  const assessment = assessToolRetirementFromJournal({
    toolName: 'unsafe_writer',
    journal: { entries: [
      { kind: 'tool', name: 'unsafe_writer', status: 'failed', hash: 'a'.repeat(64) },
      { kind: 'security', name: 'tool.security_violation', status: 'blocked',
        input: { toolName: 'unsafe_writer' }, hash: 'b'.repeat(64) },
      { kind: 'security', name: 'unrelated.event', status: 'blocked',
        input: { toolName: 'unsafe_writer' }, hash: 'c'.repeat(64) },
      { kind: 'tool', name: 'other_tool', status: 'failed', hash: 'd'.repeat(64) }
    ]}
  });
  assert.equal(verifyToolRetirementAssessment(assessment), true);
  assert.equal(assessment.evidence.length, 2);
  assert.match(assessment.recommendation, /^quarantine_recommended/);
});

test('policy-blocked tool receipts alone do not mark a tool as dangerous', () => {
  const assessment = assessToolRetirementFromJournal({
    toolName: 'file_reader',
    journal: { entries: [
      { kind: 'tool', name: 'file_reader', status: 'blocked', hash: 'e'.repeat(64) }
    ]}
  });
  assert.equal(assessment.recommendation, 'investigate_policy_blocks');
  assert.equal(assessment.observed.operationalFailures, 0);
  assert.equal(assessment.observed.policyBlocks, 1);
});
