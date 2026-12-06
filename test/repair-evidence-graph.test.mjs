import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRepairEvidenceGraph } from '../src/repair/evidence-graph.mjs';
import { analyzeRepairFailure } from '../src/repair/failure-intelligence.mjs';

const artifact = 'a'.repeat(64);
const otherArtifact = 'b'.repeat(64);
const commit = 'c'.repeat(40);

test('evidence graph is deterministic, deduplicates observations and binds exact runtime identity', () => {
  const input = {
    diagnostics: [
      { source: 'browser', kind: 'console', status: 'failed', code: 'TYPE_ERROR', artifactDigest: artifact, sourceCommitSha: commit, workspaceRevision: 7 },
      { source: 'browser', kind: 'console', status: 'failed', code: 'TYPE_ERROR', artifactDigest: artifact, sourceCommitSha: commit, workspaceRevision: 7 }
    ],
    identity: { artifactDigest: artifact, sourceCommitSha: commit, workspaceRevision: 7 }
  };
  const first = buildRepairEvidenceGraph(input);
  const second = buildRepairEvidenceGraph(input);
  assert.equal(first.fingerprint, second.fingerprint);
  assert.equal(first.counts.total, 1);
  assert.equal(first.counts.current, 1);
  assert.equal(first.counts.failed, 1);
  assert.equal(first.status, 'failures_observed');
});

test('stale artifact and missing revision bindings remain explicit and cannot look current', () => {
  const graph = buildRepairEvidenceGraph({
    diagnostics: [
      { source: 'gameplay', status: 'failed', artifactDigest: otherArtifact, sourceCommitSha: commit, workspaceRevision: 7 },
      { source: 'runtime', status: 'passed', artifactDigest: artifact }
    ],
    identity: { artifactDigest: artifact, sourceCommitSha: commit, workspaceRevision: 7 }
  });
  assert.equal(graph.counts.stale, 1);
  assert.equal(graph.counts.unbound, 1);
  assert.equal(graph.status, 'stale_evidence');
});

test('untrusted free text is bounded and does not become an executable instruction', () => {
  const graph = buildRepairEvidenceGraph({
    diagnostics: [{ source: 'browser', status: 'failed', message: 'x'.repeat(1000) }],
    identity: {}
  });
  assert.equal(graph.observations[0].summary.length, 240);
  assert.equal(graph.observations[0].bindingStatus, 'unbound');
});

test('failure intelligence consumes cross-surface evidence without claiming root cause', () => {
  const result = analyzeRepairFailure({
    status: 'no_candidate',
    candidates: [],
    repairEvidence: { diagnostics: [{ source: 'browser', status: 'failed', code: 'PAGE_ERROR', artifactDigest: otherArtifact }] },
    identity: { artifactDigest: artifact }
  });
  assert.ok(result.families.includes('artifact_evidence_binding'));
  assert.ok(result.families.includes('external_runtime_failure'));
  assert.equal(result.rootCause, 'unknown');
  assert.equal(result.evidenceGraph.counts.stale, 1);
  assert.equal(result.evidenceGraph.counts.failed, 1);
  assert.equal(result.nextExperiment.kind, 'rebind_runtime_evidence');
});
