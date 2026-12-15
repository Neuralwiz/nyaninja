import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createToolCompositionProposal, verifyToolCompositionProposal,
  assessToolRetirement, verifyToolRetirementAssessment
} from '../src/core/tool-genome.mjs';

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
