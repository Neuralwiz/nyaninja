import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { verifyRegistryCompositionProposal, proposeToolCompositionFromRegistry } from '../src/core/tool-genome.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

test('runtime binds capability gap, competing hypotheses, evaluation and approval to one journal', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'capability-cycle-runtime',
    buildCapabilityCandidateAdapter: async () => ({ status: 'completed',
      candidateDigest: hash('candidate'), environmentDigest: hash('candidate-env'),
      buildEvidenceDigest: hash('candidate-build'), isolationAttestationDigest: hash('candidate-isolation') }),
    verifyCapabilityBuildAttestation: async evidence => evidence.candidateDigest === hash('candidate') && evidence.productionAccess === false,
    verifyCapabilityAttestation: attestation => attestation.signature === 'trusted-verifier-signature',
    verifyCapabilityOwnerApproval: approval => approval.signature === 'trusted-owner-signature'
  });
  const sourceReceipt = await runtime.journal.append({
    kind: 'requirement', name: 'requirement.verification_gap', status: 'completed',
    input: { taskClass: 'unseen structured problem solving' },
    output: { gap: 'cross-domain transfer did not generalize' }
  });
  const { gap } = await runtime.recordCapabilityGap({
    gapId: 'gap-runtime-001', capability: 'cross_domain_transfer',
    taskClass: 'unseen structured problem solving',
    observation: 'A verified method did not transfer to a new task class.',
    impact: 'The mission required repeated manual recovery.',
    evidence: [{ receiptId: sourceReceipt.id, receiptHash: sourceReceipt.hash, kind: 'verification_gap' }]
  });
  const candidateDigest = hash('candidate');
  const baselineDigest = hash('baseline');
  const { research } = await runtime.recordCapabilityResearch({
    gap,
    sources: [{ sourceId: 'research-doc-1', sourceDigest: hash('research-doc-1'),
      sourceType: 'documentation', finding: 'Typed adapters can constrain composition.',
      relevance: 'A possible implementation pattern.', supportsGap: true },
    { sourceId: 'research-paper-2', sourceDigest: hash('research-paper-2'),
      sourceType: 'paper', finding: 'Transfer performance may depend on task diversity.',
      relevance: 'Potential counterevidence to a narrow candidate.', supportsGap: false }]
  });
  const { hypotheses } = await runtime.recordCapabilityHypotheses({
    gap, research,
    hypotheses: [
      { id: 'reuse', strategy: 'reuse_existing', explanation: 'Improve tool selection.',
        prediction: 'Better holdout performance.', candidateDigest: hash('reuse'),
        baselineDigest, sourceDigests: [hash('source-a')] },
      { id: 'compose', strategy: 'compose_existing', explanation: 'Compose existing tools.',
        prediction: 'Better transfer with bounded effects.', candidateDigest,
        baselineDigest, sourceDigests: [hash('source-b')] },
      { id: 'control', strategy: 'no_change', explanation: 'Keep current implementation.',
        prediction: 'The apparent gap may be noise.', candidateDigest: baselineDigest,
        baselineDigest, sourceDigests: [] }
    ]
  });
  assert.equal(hypotheses.gapDigest, gap.digest);
  const registry = new ToolRegistry();
  registry.register({ name: 'read_alpha', description: 'Read alpha data.', risk: 'read',
    capabilities: ['data.read'], effects: ['data.observe'], execute: async () => ({ ok: true }) });
  registry.register({ name: 'read_beta', description: 'Read beta data.', risk: 'read',
    capabilities: ['web.read'], effects: ['network.read'], execute: async () => ({ ok: true }) });
  const composition = await runtime.proposeCapabilityComposition({
    gap, research, hypotheses, hypothesisId: 'compose', registry,
    selectedToolNames: ['read_alpha', 'read_beta'], proposedName: 'cross_domain_reader',
    description: 'Candidate typed composition for cross-domain reading.',
    rationale: 'Reuse existing read-only capabilities behind one explicit contract.',
    expectedCapabilities: ['data.read', 'web.read'],
    expectedEffects: ['data.observe', 'network.read'],
    counterHypothesis: 'The composition may add complexity without improving transfer.'
  });
  assert.equal(verifyRegistryCompositionProposal(composition), true);
  assert.equal(composition.authority.registered, false);
  const candidateBuild = await runtime.buildCapabilityCandidate({
    proposal: composition, gapDigest: gap.digest,
    researchDigest: research.digest, hypothesesDigest: hypotheses.digest,
    hypothesisId: 'compose'
  });
  assert.equal(candidateBuild.status, 'completed');
  assert.equal(candidateBuild.independentlyVerified, true);
  assert.equal(candidateBuild.candidateDigest, hash('candidate'));

  const { experiment } = await runtime.createCapabilityExperiment({
    experimentId: 'runtime-experiment-001', capability: gap.capability,
    taskClass: gap.taskClass, hypothesis: 'Composition improves transfer.',
    counterHypothesis: 'The apparent gain is noise.',
    baselineDigest, candidateDigest, evaluatorDigest: hash('evaluator'),
    successCriteria: ['holdout gain', 'no regression'],
    resourceBudget: { maxAttempts: 100, maxCostUnits: 500 },
    gapDigest: gap.digest, hypothesesDigest: hypotheses.digest, researchDigest: research.digest
  });
  const measurements = ['baseline', 'candidate', 'no_change'].flatMap(arm =>
    ['development', 'holdout'].map(partition => ({
      arm, partition,
      environmentDigest: arm === 'candidate' ? candidateDigest : baselineDigest,
      evaluatorDigest: hash('evaluator'), evidenceDigest: hash(arm + ':' + partition),
      attempts: 10, verifiedSuccesses: arm === 'candidate' ? 8 : 5,
      costUnits: 10, latencyMs: 100, regressions: 0
    }))
  );
  const evaluation = await runtime.evaluateCapabilityExperiment({ experiment, measurements });
  assert.equal(evaluation.verdict, 'capability_gain_supported');
  assert.equal(evaluation.learningStatus, 'observed_not_promoted');
  const learned = await runtime.findCapabilityLearning({ capability: gap.capability });
  assert.equal(learned.length, 1);
  assert.equal(learned[0].outcome, 'capability_gain_supported');

  const assessment = await runtime.assessCapabilityPromotion({
    evaluation, candidateDigest,
    independentAttestation: {
      status: 'passed', evaluationDigest: evaluation.digest,
      candidateDigest, verifierId: 'independent-verifier',
      signature: 'trusted-verifier-signature'
    },
    ownerApproval: {
      status: 'approved', evaluationDigest: evaluation.digest,
      candidateDigest, approverId: 'owner',
      signature: 'trusted-owner-signature'
    }
  });
  assert.equal(assessment.recommendation, 'approved_for_separate_registration_review');
  assert.equal(assessment.authority.registryChanged, false);
  assert.equal(runtime.journal.entries.at(-1).name, 'cognition.capability_promotion_assessed');
  assert.equal(runtime.journal.entries.at(-1).output.executionAuthority, 'none');
});

test('runtime refuses capability gaps whose evidence is not an exact mission receipt', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'capability-cycle-unbound' });
  await assert.rejects(() => runtime.recordCapabilityGap({
    gapId: 'gap-runtime-002', capability: 'missing_capability',
    taskClass: 'new task', observation: 'A capability is missing.',
    impact: 'The task cannot be completed.',
    evidence: [{ receiptId: 'r999', receiptHash: hash('invented'), kind: 'verification_gap' }]
  }), /CAPABILITY_GAP_EVIDENCE_NOT_IN_MISSION_JOURNAL/);
});

test('runtime records unsuccessful capability outcomes as learning rather than deleting them', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'capability-cycle-negative' });
  const { experiment } = await runtime.createCapabilityExperiment({
    experimentId: 'negative-experiment-001', capability: 'bounded_reasoning',
    taskClass: 'unseen structured tasks', hypothesis: 'Candidate improves outcomes.',
    counterHypothesis: 'Candidate regresses on unseen tasks.',
    baselineDigest: hash('negative-baseline'), candidateDigest: hash('negative-candidate'),
    evaluatorDigest: hash('negative-evaluator'), successCriteria: ['holdout gain'],
    resourceBudget: { maxAttempts: 100, maxCostUnits: 500 }
  });
  const measurements = ['baseline', 'candidate', 'no_change'].flatMap(arm =>
    ['development', 'holdout'].map(partition => ({
      arm, partition,
      environmentDigest: arm === 'candidate' ? hash('negative-candidate') : hash('negative-baseline'),
      evaluatorDigest: hash('negative-evaluator'), evidenceDigest: hash(arm + ':' + partition),
      attempts: 10, verifiedSuccesses: arm === 'candidate' ? 3 : 7,
      costUnits: 10, latencyMs: 100, regressions: 0
    }))
  );
  const evaluation = await runtime.evaluateCapabilityExperiment({ experiment, measurements });
  assert.equal(evaluation.verdict, 'candidate_underperforms');
  const learned = await runtime.findCapabilityLearning({ capability: 'bounded_reasoning' });
  assert.equal(learned.length, 1);
  assert.equal(learned[0].outcome, 'candidate_underperforms');
});

test('capability surface inspection snapshots real registry metadata without executable functions', async () => {
  const registry = new ToolRegistry();
  registry.register({ name: 'read_alpha', description: 'Read alpha data.', risk: 'read',
    capabilities: ['data.read'], effects: ['data.observe'], execute: async () => ({ ok: true }) });
  registry.register({ name: 'read_beta', description: 'Read beta data.', risk: 'read',
    capabilities: ['web.read'], effects: ['network.read'], execute: async () => ({ ok: true }) });
  const runtime = createNyaNinjaRuntime({ runId: 'capability-surface-inspection' });
  const { snapshot } = await runtime.inspectCapabilitySurface({ registry });
  assert.equal(snapshot.activeTools.length, 2);
  assert.deepEqual(snapshot.activeTools.map(tool => tool.name), ['read_alpha', 'read_beta']);
  assert.equal(snapshot.boundary.executableFunctionsIncluded, false);
  assert.equal(snapshot.boundary.registryChanged, false);
});

test('candidate build requires an independent isolation attestation before it is considered complete', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'capability-build-attestation',
    buildCapabilityCandidateAdapter: async () => ({
      status: 'completed', candidateDigest: hash('built-candidate'),
      environmentDigest: hash('isolated-env'), buildEvidenceDigest: hash('build-evidence'),
      isolationAttestationDigest: hash('isolation-attestation')
    }),
    verifyCapabilityBuildAttestation: async attestation =>
      attestation.productionAccess === false && attestation.candidateDigest === hash('built-candidate')
  });
  const registry = new ToolRegistry();
  registry.register({ name: 'read_alpha', description: 'Read alpha data.', risk: 'read',
    capabilities: ['data.read'], effects: ['data.observe'], execute: async () => ({ ok: true }) });
  registry.register({ name: 'read_beta', description: 'Read beta data.', risk: 'read',
    capabilities: ['web.read'], effects: ['network.read'], execute: async () => ({ ok: true }) });
  const proposal = proposeToolCompositionFromRegistry({
    registry, selectedToolNames: ['read_alpha', 'read_beta'],
    proposedName: 'isolated_candidate', description: 'A read-only candidate composition.',
    rationale: 'Exercise the candidate build boundary.',
    expectedCapabilities: ['data.read'], expectedEffects: ['data.observe'],
    counterHypothesis: 'The composition may not generalize.'
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_gap_recorded', status: 'completed',
    input: { gapDigest: hash('gap') }, output: { gapDigest: hash('gap') }
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_research_recorded', status: 'completed',
    input: { gapDigest: hash('gap'), researchDigest: hash('research') },
    output: { claimsRemainUnverified: true }
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_hypotheses_recorded', status: 'completed',
    input: { gapDigest: hash('gap'), researchDigest: hash('research'), hypothesesDigest: hash('hypotheses') },
    output: { candidates: [{ id: 'compose', strategy: 'compose_existing', candidateDigest: hash('built-candidate') }] }
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_composition_proposed', status: 'completed',
    input: { missionId: null, projectId: null, proposalDigest: proposal.proposal.digest,
      gapDigest: hash('gap'), researchDigest: hash('research'),
      hypothesesDigest: hash('hypotheses'), hypothesisId: 'compose' },
    output: { proposalDigest: proposal.proposal.digest }
  });
  const result = await runtime.buildCapabilityCandidate({
    proposal, gapDigest: hash('gap'), researchDigest: hash('research'),
    hypothesesDigest: hash('hypotheses'), hypothesisId: 'compose'
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.independentlyVerified, true);
  assert.equal(result.candidateDigest, hash('built-candidate'));
  assert.equal(runtime.journal.entries.at(-1).output.productionMutation, false);
});


test('capability development probes the existing Cloudflare repair sandbox and journals its boundary proof', async () => {
  const calls = [];
  const boundaryProbe = { hostHidden: true, workspaceReadOnly: true, networkBlocked: true };
  const runtime = createNyaNinjaRuntime({
    runId: 'capability-sandbox-probe',
    capabilitySandbox: {
      probeIsolation: async () => {
        calls.push('infrastructure');
        return { status: 'verified', boundaryProbe };
      },
      probeCandidateExecution: async () => {
        calls.push('candidate');
        return { status: 'verified', candidateExecution: true, boundaryProbe,
          artifactDigest: hash('sandbox-artifact'), logsDigest: hash('sandbox-logs') };
      },
      evaluateCandidate: async () => { throw new Error('probe-only-test'); }
    }
  });
  const result = await runtime.probeCapabilitySandbox();
  assert.equal(result.status, 'completed');
  assert.equal(result.candidateExecution, true);
  assert.deepEqual(calls, ['infrastructure', 'candidate']);
  const receipt = runtime.journal.entries.at(-1);
  assert.equal(receipt.name, 'cognition.capability_sandbox_probe');
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.output.productionAccess, false);
  assert.equal(receipt.output.productionMutation, false);
  assert.equal(receipt.output.executionAuthority, 'none');
});

test('capability development keeps a missing sandbox as not_run rather than treating it as success', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'capability-sandbox-missing' });
  const result = await runtime.probeCapabilitySandbox();
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'CAPABILITY_SANDBOX_NOT_CONNECTED');
  assert.equal(runtime.journal.entries.at(-1).status, 'not_run');
});


test('capability candidate executes only in the existing sandbox and binds the exact artifact to its hypothesis', async () => {
  const source = 'export function combine(a, b) { return a + b; }\\n';
  const fileDigest = hash(source);
  const files = [{ path: 'src/candidate.mjs', content: source, sha256: fileDigest }];
  const candidateDigest = hash(JSON.stringify(files.map(file => ({
    path: file.path, content: file.content, sha256: file.sha256
  }))));
  const baselineDigest = hash(JSON.stringify(files.map(file => ({
    path: file.path, sha256: file.sha256
  }))));
  const boundaryProbe = { hostHidden: true, workspaceReadOnly: true, networkBlocked: true };
  const sandboxCalls = [];
  const runtime = createNyaNinjaRuntime({
    runId: 'capability-candidate-sandbox',
    capabilitySandbox: {
      probeIsolation: async () => ({ status: 'verified', boundaryProbe }),
      probeCandidateExecution: async () => ({ status: 'verified', candidateExecution: true, boundaryProbe }),
      evaluateCandidate: async input => {
        sandboxCalls.push(input);
        return {
          status: 'completed', exitCode: 0,
          results: [{ ok: true, value: 9 }],
          artifactDigest: candidateDigest, logsDigest: hash('sandbox-logs'),
          sandbox: { networkPolicy: 'deny-public-egress-v1', boundaryProbe, testSuite: { passed: true } }
        };
      }
    }
  });
  const registry = new ToolRegistry();
  registry.register({ name: 'read_alpha', description: 'Read alpha data.', risk: 'read',
    capabilities: ['data.read'], effects: ['data.observe'], execute: async () => ({ ok: true }) });
  registry.register({ name: 'read_beta', description: 'Read beta data.', risk: 'read',
    capabilities: ['web.read'], effects: ['network.read'], execute: async () => ({ ok: true }) });
  const proposal = proposeToolCompositionFromRegistry({
    registry, selectedToolNames: ['read_alpha', 'read_beta'],
    proposedName: 'sandbox_candidate', description: 'Sandbox candidate composition.',
    rationale: 'Bind a concrete candidate artifact to the researched proposal.',
    expectedCapabilities: ['data.read'], expectedEffects: ['data.observe'],
    counterHypothesis: 'The candidate may not generalize.'
  });
  const gapDigest = hash('gap');
  const researchDigest = hash('research');
  const hypothesesDigest = hash('hypotheses');
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_gap_recorded', status: 'completed',
    input: { gapDigest }, output: { gapDigest }
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_research_recorded', status: 'completed',
    input: { gapDigest, researchDigest }, output: { claimsRemainUnverified: true }
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_hypotheses_recorded', status: 'completed',
    input: { gapDigest, researchDigest, hypothesesDigest },
    output: { candidates: [{ id: 'compose', strategy: 'compose_existing', candidateDigest }] }
  });
  await runtime.journal.append({
    kind: 'cognition', name: 'cognition.capability_composition_proposed', status: 'completed',
    input: { proposalDigest: proposal.proposal.digest, gapDigest, researchDigest, hypothesesDigest, hypothesisId: 'compose' },
    output: { proposalDigest: proposal.proposal.digest }
  });
  const result = await runtime.evaluateCapabilityCandidate({
    proposal, gapDigest, researchDigest, hypothesesDigest, hypothesisId: 'compose',
    baseline: { digest: baselineDigest, files },
    candidate: { files },
    contract: { file: 'src/candidate.mjs', exportName: 'combine', testFiles: [] },
    cases: [{ args: [4, 5] }]
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.boundaryVerified, true);
  assert.equal(result.candidateCasesPassed, true);
  assert.equal(result.candidateAccepted, false);
  assert.equal(sandboxCalls.length, 1);
  assert.equal(sandboxCalls[0].candidateId, 'compose');
  const receipt = runtime.journal.entries.at(-1);
  assert.equal(receipt.name, 'cognition.capability_candidate_sandbox_evaluated');
  assert.equal(receipt.output.independentlyVerified, false);
  assert.equal(receipt.output.productionMutation, false);
});

test('capability candidate rejects artifact digests that do not match the selected hypothesis', async () => {
  const boundaryProbe = { hostHidden: true, workspaceReadOnly: true, networkBlocked: true };
  const runtime = createNyaNinjaRuntime({
    runId: 'capability-candidate-digest-mismatch',
    capabilitySandbox: {
      probeIsolation: async () => ({ status: 'verified', boundaryProbe }),
      probeCandidateExecution: async () => ({ status: 'verified', candidateExecution: true, boundaryProbe }),
      evaluateCandidate: async () => { throw new Error('must-not-run'); }
    }
  });
  const registry = new ToolRegistry();
  registry.register({ name: 'read_alpha', description: 'Read alpha data.', risk: 'read',
    capabilities: ['data.read'], effects: ['data.observe'], execute: async () => ({ ok: true }) });
  registry.register({ name: 'read_beta', description: 'Read beta data.', risk: 'read',
    capabilities: ['web.read'], effects: ['network.read'], execute: async () => ({ ok: true }) });
  const proposal = proposeToolCompositionFromRegistry({
    registry, selectedToolNames: ['read_alpha', 'read_beta'],
    proposedName: 'mismatched_candidate', description: 'Mismatched candidate.',
    rationale: 'Verify digest binding.', expectedCapabilities: ['data.read'],
    expectedEffects: ['data.observe'], counterHypothesis: 'Candidate may fail.'
  });
  const gapDigest = hash('gap-mismatch'), researchDigest = hash('research-mismatch');
  const hypothesesDigest = hash('hypotheses-mismatch');
  await runtime.journal.append({ kind: 'cognition', name: 'cognition.capability_gap_recorded',
    status: 'completed', input: { gapDigest }, output: { gapDigest } });
  await runtime.journal.append({ kind: 'cognition', name: 'cognition.capability_research_recorded',
    status: 'completed', input: { gapDigest, researchDigest }, output: {} });
  await runtime.journal.append({ kind: 'cognition', name: 'cognition.capability_hypotheses_recorded',
    status: 'completed', input: { gapDigest, researchDigest, hypothesesDigest },
    output: { candidates: [{ id: 'compose', strategy: 'compose_existing', candidateDigest: hash('not-the-artifact') }] } });
  await runtime.journal.append({ kind: 'cognition', name: 'cognition.capability_composition_proposed',
    status: 'completed', input: { proposalDigest: proposal.proposal.digest, gapDigest, researchDigest, hypothesesDigest, hypothesisId: 'compose' },
    output: { proposalDigest: proposal.proposal.digest } });
  const source = 'export function combine(a, b) { return a + b; }\\n';
  const file = { path: 'src/candidate.mjs', content: source, sha256: hash(source) };
  const baselineDigest = hash(JSON.stringify([{ path: file.path, sha256: file.sha256 }]));
  await assert.rejects(() => runtime.evaluateCapabilityCandidate({
    proposal, gapDigest, researchDigest, hypothesesDigest, hypothesisId: 'compose',
    baseline: { digest: baselineDigest, files: [file] }, candidate: { files: [file] },
    contract: { file: file.path, exportName: 'combine', testFiles: [] }, cases: [{ args: [1, 2] }]
  }), /CAPABILITY_CANDIDATE_DIGEST_DOES_NOT_MATCH_HYPOTHESIS/);
});
