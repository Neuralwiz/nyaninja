import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, createChangeCapsule, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { runRepairAgentLoop } from '../src/repair/repair-agent.mjs';

test('repair loop explicitly binds immutable attempt capsule A to final capsule B', async () => {
  const baseCapsule = createChangeCapsule({
    runId: 'base-attempt-run',
    baseline: { sourceSha256: sha256('baseline'), status: 'captured', files: [] },
    evaluator: { id: 'test-evaluator', sha256: sha256('evaluator') },
    environment: { execution: 'test-sandbox', hostFallback: false },
    decision: { status: 'candidate_selected_pending_review', candidateId: 'candidate-1' }
  });
  const episode = {
    episodeId: 'repair_base-attempt-run',
    episodeSha256: sha256('episode')
  };

  const result = await runRepairAgentLoop(async () => ({
    status: 'candidate_selected_pending_review',
    selectedCandidateId: 'candidate-1',
    candidates: [],
    capsule: baseCapsule,
    repairEpisode: episode,
    episodeJournal: { status: 'recorded' }
  }), {
    goal: 'test',
    model: { propose: async () => ({ candidates: [] }) }
  }, { maxAttempts: 1 });

  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.equal(result.repairLoop.baseCapsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.repairLoop.attempts[0].capsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.repairLoop.attempts[0].repairEpisodeId, episode.episodeId);
  assert.equal(result.repairLoop.attempts[0].repairEpisodeSha256, episode.episodeSha256);
  assert.equal(result.repairLoop.attempts[0].episodeJournalStatus, 'recorded');

  assert.notEqual(result.capsule.capsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(verifyChangeCapsule(result.capsule), true);
  assert.equal(result.capsule.environment.repairLoop.baseCapsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.capsule.lineage.parentCapsuleSha256, baseCapsule.capsuleSha256);
  assert.equal(result.capsule.lineage.attemptCapsuleSha256, baseCapsule.capsuleSha256);
  assert.match(result.capsule.lineage.repairLoopDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.capsule.lineage.attemptCount, 1);
  assert.equal(result.capsule.lineage.repairLoopDigest, sha256(canonicalJson(result.capsule.environment.repairLoop)));
  assert.equal(
    result.capsule.environment.repairLoop.attempts[0].capsuleSha256,
    baseCapsule.capsuleSha256
  );
});


test('repair loop streams attempt lifecycle and forwards repair engine events', async () => {
  const events = [];
  const result = await runRepairAgentLoop(async input => {
    input.onEvent({ type: 'repair.snapshot_ready', fileCount: 3 });
    return {
      status: 'candidate_selected_pending_review',
      selectedCandidateId: 'candidate-live',
      candidates: [{ id: 'candidate-live', eligible: true, evaluation: { status: 'completed', testsPassed: true } }]
    };
  }, {
    goal: 'repair a game runtime defect',
    model: { propose: async () => ({ candidates: [] }) }
  }, { maxAttempts: 2, onEvent: event => events.push(event) });

  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.deepEqual(events.map(event => event.type), [
    'repair.attempt_started',
    'repair.snapshot_ready',
    'repair.attempt_completed',
    'repair.progress_classified',
    'repair.candidate_selected',
    'repair.loop_completed'
  ]);
  assert.equal(events.at(-1).status, 'candidate_selected_pending_review');
});

test('an already-aborted repair loop is terminally cancelled and never retried', async () => {
  const controller = new AbortController();
  controller.abort();
  const events = [];
  let invoked = 0;
  const result = await runRepairAgentLoop(async () => {
    invoked++;
    throw new Error('must not execute');
  }, {
    goal: 'cancel this repair',
    signal: controller.signal,
    model: { propose: async () => ({ candidates: [] }) }
  }, { maxAttempts: 4, onEvent: event => events.push(event) });

  assert.equal(invoked, 0);
  assert.equal(result.status, 'repair_loop_cancelled');
  assert.equal(result.repairLoop.attempts.length, 0);
  assert.deepEqual(events.map(event => event.type), [
    'repair.cancelled',
    'repair.loop_completed'
  ]);
});


test('trusted diagnostic receipts survive the retry loop and final Change Capsule', async () => {
  const baseCapsule = createChangeCapsule({
    runId: 'diagnostic-loop-run',
    baseline: { sourceSha256: sha256('diagnostic-baseline'), status: 'captured', files: [] },
    evaluator: { id: 'diagnostic-evaluator', sha256: sha256('diagnostic-evaluator-bytes') },
    environment: { execution: 'test-sandbox' },
    decision: { status: 'no_candidate' }
  });
  const diagnosticExecution = {
    schema: 'nyaninja/trusted-diagnostic-execution/v1', status: 'completed',
    executionStatus: 'completed', kind: 'holdout_failure_reproduction',
    hypothesisId: 'candidate_breaks_hidden_scenario', outcome: 'supports_hypothesis',
    evidenceSha256: sha256('diagnostic-evidence')
  };
  const failureIntelligence = {
    fingerprint: sha256('failure-intelligence'),
    evidenceGraph: { fingerprint: sha256('evidence-graph') },
    experimentPlan: { status: 'inconclusive', selected: null },
    rootCause: 'unknown'
  };
  const result = await runRepairAgentLoop(async () => ({
    status: 'no_candidate', candidates: [], capsule: baseCapsule,
    failureIntelligence, diagnosticExecution
  }), {
    goal: 'diagnose a regression', model: { propose: async args => args }
  }, { maxAttempts: 1 });
  assert.equal(result.diagnosticExecution.evidenceSha256, diagnosticExecution.evidenceSha256);
  assert.equal(result.repairLoop.attempts[0].diagnosticExecution.evidenceSha256, diagnosticExecution.evidenceSha256);
  assert.equal(result.capsule.environment.repairLoop.attempts[0].diagnosticExecution.evidenceSha256, diagnosticExecution.evidenceSha256);
  assert.equal(verifyChangeCapsule(result.capsule), true);
});

test('initial cross-surface evidence is bound into the first proposal and retained in the final capsule', async () => {
  const artifactDigest = 'a'.repeat(64);
  const seen = [];
  const baseCapsule = createChangeCapsule({
    runId: 'evidence-graph-loop-run',
    baseline: { sourceSha256: sha256('evidence-baseline'), status: 'captured', files: [] },
    evaluator: { id: 'evidence-graph-evaluator', sha256: sha256('evidence-evaluator') },
    environment: { execution: 'test-sandbox' },
    decision: { status: 'candidate_selected_pending_review', candidateId: 'candidate-evidence' }
  });
  const result = await runRepairAgentLoop(async input => {
    seen.push(input.repairContext.repairEvidenceGraph);
    const proposal = await input.model.propose({ goal: 'repair', constraints: {} });
    assert.equal(proposal.constraints.repairEvidenceGraph.fingerprint, input.repairContext.repairEvidenceGraph.fingerprint);
    assert.equal(proposal.constraints.repairEvidenceTrustBoundary.includes('untrusted'), true);
    return {
      status: 'candidate_selected_pending_review',
      selectedCandidateId: 'candidate-evidence',
      candidates: [],
      capsule: baseCapsule
    };
  }, {
    goal: 'repair browser runtime failure',
    workspaceRevision: 12,
    repairContext: {
      diagnostics: [{
        source: 'browser', kind: 'page_error', status: 'failed',
        code: 'REFERENCE_ERROR', artifactDigest, workspaceRevision: 12
      }],
      failureEvidence: null
    },
    model: { propose: async args => args }
  }, { maxAttempts: 1 });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].counts.failed, 1);
  assert.equal(seen[0].counts.current, 1);
  assert.equal(result.repairEvidenceGraph.fingerprint, seen[0].fingerprint);
  assert.equal(result.repairLoop.attempts[0].evidenceGraph.fingerprint, seen[0].fingerprint);
  assert.equal(result.capsule.environment.repairLoop.attempts[0].evidenceGraph.fingerprint, seen[0].fingerprint);
});


test('math lab and browser observations flow into the shared repair evidence graph', async () => {
  const digest = 'e'.repeat(64);
  const commit = 'f'.repeat(40);
  let captured;
  await runRepairAgentLoop(async input => {
    captured = input.repairContext.repairEvidenceGraph;
    return { status: 'candidate_selected_pending_review', selectedCandidateId: 'evidence-bound', candidates: [] };
  }, {
    goal: 'repair based on runtime and math evidence',
    sourceCommitSha: commit,
    workspaceRevision: 31,
    repairContext: {
      artifactDigest: digest,
      sourceDigest: '1'.repeat(64),
      evaluatorDigest: '2'.repeat(64),
      planDigest: '3'.repeat(64),
      observations: [
        { source: 'math_lab', kind: 'simulation', status: 'failed', code: 'RTP_VARIANCE_HIGH', artifactDigest: digest, sourceDigest: '1'.repeat(64), evaluatorDigest: '2'.repeat(64), planDigest: '3'.repeat(64), sourceCommitSha: commit, workspaceRevision: 31 },
        { source: 'browser', kind: 'round_replay', status: 'failed', code: 'ROUND_REPLAY_MISMATCH', artifactDigest: digest, sourceDigest: '1'.repeat(64), evaluatorDigest: '2'.repeat(64), planDigest: '3'.repeat(64), sourceCommitSha: commit, workspaceRevision: 31 }
      ]
    },
    model: { propose: async args => args }
  }, { maxAttempts: 1 });
  assert.equal(captured.identity.artifactDigest, digest);
  assert.equal(captured.identity.sourceDigest, '1'.repeat(64));
  assert.equal(captured.identity.evaluatorDigest, '2'.repeat(64));
  assert.equal(captured.identity.planDigest, '3'.repeat(64));
  assert.equal(captured.counts.total, 2);
  assert.equal(captured.counts.failed, 2);
  assert.equal(captured.counts.current, 2);
  assert.equal(captured.counts.stale, 0);
  assert.equal(captured.status, 'failures_observed');
});


test('repair loop carries trusted diagnostic evidence into the next attempt context', async () => {
  const diagnosticExecution = {
    schema: 'nyaninja/trusted-diagnostic-execution/v1',
    status: 'completed', executionStatus: 'completed',
    kind: 'holdout_failure_reproduction',
    hypothesisId: 'candidate_breaks_hidden_scenario',
    outcome: 'supports_hypothesis',
    evidenceSha256: sha256('diagnostic-evidence'),
    identity: { artifactDigest: sha256('artifact'), workspaceRevision: 9 },
    evidence: { operationId: 'holdout_failure_reproduction', outcome: 'supports_hypothesis' },
    observation: {
      source: 'trusted_repair_diagnostic', status: 'unknown',
      executionStatus: 'completed', code: 'DIAGNOSTIC_SUPPORTS_HYPOTHESIS',
      artifactDigest: sha256('artifact'), workspaceRevision: 9
    }
  };
  let secondAttemptHistory = null;
  let call = 0;
  const result = await runRepairAgentLoop(async input => {
    call++;
    if (call === 1) return {
      status: 'no_candidate', candidates: [],
      diagnosticExecution,
      failureIntelligence: { fingerprint: sha256('first-failure'), evidenceGraph: { fingerprint: sha256('graph') } }
    };
    secondAttemptHistory = input.repairContext.diagnosticHistory;
    return { status: 'repair_loop_exhausted', candidates: [] };
  }, {
    goal: 'diagnose a regression',
    model: { propose: async args => args }
  }, { maxAttempts: 2 });
  assert.equal(result.repairLoop.attempts.length, 2);
  assert.equal(secondAttemptHistory.length, 1);
  assert.equal(secondAttemptHistory[0].evidenceSha256, diagnosticExecution.evidenceSha256);
  assert.equal(secondAttemptHistory[0].outcome, 'supports_hypothesis');
});

test('repair loop preserves diagnostic history when a Mission is resumed', async () => {
  const prior = {
    status: 'completed', executionStatus: 'completed',
    kind: 'verify_evaluator_binding', hypothesisId: 'evaluator_identity_mismatch',
    outcome: 'refutes_hypothesis', evidenceSha256: sha256('prior-diagnostic'),
    observation: { source: 'trusted_repair_diagnostic', status: 'unknown', executionStatus: 'completed', code: 'DIAGNOSTIC_REFUTES_HYPOTHESIS' }
  };
  let seen = null;
  const result = await runRepairAgentLoop(async input => {
    seen = input.repairContext.diagnosticHistory;
    return { status: 'candidate_selected_pending_review', selectedCandidateId: 'candidate-resume', candidates: [] };
  }, {
    goal: 'resume repair with existing evidence',
    repairContext: { diagnosticHistory: [prior] },
    model: { propose: async args => args }
  }, { maxAttempts: 1 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].evidenceSha256, prior.evidenceSha256);
  assert.equal(result.status, 'candidate_selected_pending_review');
});


test('forensic candidate analysis survives retry summaries, next-attempt context and final capsule', async () => {
  const baseCapsule = createChangeCapsule({
    runId: 'forensic-retry-handoff',
    baseline: { sourceSha256: sha256('forensic-baseline'), status: 'captured', files: [] },
    evaluator: { id: 'forensic-evaluator', sha256: sha256('forensic-evaluator-bytes') },
    environment: { execution: 'test-sandbox', hostFallback: false },
    decision: { status: 'no_candidate' }
  });
  const candidate = {
    id: 'candidate-forensic',
    hypothesis: 'The reset path leaves a stale player coordinate.',
    counterHypothesis: 'The renderer may be showing a stale frame while state is already reset.',
    falsificationPlan: 'Read the state after reset and compare it with a fresh render observation.',
    sourceEvidence: [{
      path: 'src/game.mjs', relation: 'supports', excerpt: 'player.x = 0;',
      lineStart: 12, lineEnd: 12
    }],
    eligible: false,
    reason: 'EVALUATION_FAILED',
    evaluation: { status: 'completed', testsPassed: false }
  };
  let nextAttemptCandidate = null;
  let call = 0;
  const result = await runRepairAgentLoop(async input => {
    call++;
    if (call === 1) return {
      status: 'no_candidate', candidates: [candidate], capsule: baseCapsule
    };
    nextAttemptCandidate = input.repairContext.previousFailure.candidates[0];
    return { status: 'no_candidate', candidates: [], capsule: baseCapsule };
  }, {
    goal: 'Diagnose and repair the stale player reset.',
    model: { propose: async args => args }
  }, { maxAttempts: 2 });

  assert.equal(call, 2);
  assert.equal(nextAttemptCandidate.counterHypothesis, candidate.counterHypothesis);
  assert.equal(nextAttemptCandidate.falsificationPlan, candidate.falsificationPlan);
  assert.deepEqual(nextAttemptCandidate.sourceEvidence, candidate.sourceEvidence);
  assert.equal(result.repairLoop.attempts[0].candidates[0].hypothesis, candidate.hypothesis);
  assert.deepEqual(result.repairLoop.attempts[0].candidates[0].sourceEvidence, candidate.sourceEvidence);
  const capsuleAttempt = result.capsule.environment.repairLoop.attempts[0].candidateOutcomes[0];
  assert.equal(capsuleAttempt.counterHypothesis, candidate.counterHypothesis);
  assert.equal(capsuleAttempt.falsificationPlan, candidate.falsificationPlan);
  assert.deepEqual(capsuleAttempt.sourceEvidence, candidate.sourceEvidence);
  assert.equal(verifyChangeCapsule(result.capsule), true);
});
