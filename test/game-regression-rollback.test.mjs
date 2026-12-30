import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { projectStorage } from './support/project-storage.mjs';
import { RunJournal } from '../src/core/journal.mjs';
import {
  confirmedGameRegression,
  rollbackConfirmedGameRegression
} from '../src/runner/game-regression-rollback.mjs';
import './support/cloudflare-stubs.mjs';
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const identity = { projectId: 'a'.repeat(32), missionId: 'mission', runId: 'run' };
const fence = { ...identity, attemptId: 'attempt', generation: 1 };
const digest = value => createHash('sha256').update(value).digest('hex');

async function setupWorkspace() {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  await coordinator.claimMissionRun({ ...fence, now: Date.now() });
  const journal = new RunJournal({ ...identity, store: coordinator.journalStore });
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas>baseline</canvas>', mode: 'create', expectedSha256: null
  });
  const baselineRevision = (await coordinator.getWorkspaceSnapshot()).revision;
  const baselineArtifact = digest('baseline-artifact');
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas>regressed</canvas>', mode: 'replace',
    expectedSha256: digest('<canvas>baseline</canvas>')
  });
  return { coordinator, journal, baselineRevision, baselineArtifact };
}

async function boundRetest(coordinator, { artifactDigest, files, claims = [{ id: 'project:turn', status: 'proven' }] }) {
  const revision = (await coordinator.getWorkspaceSnapshot()).revision;
  return {
    mode: 'standalone_html',
    workspaceRevision: revision,
    artifactManifest: { artifactDigest, workspaceRevision: revision, files },
    claimLedger: { artifactDigest, claims }
  };
}

function confirmedQuality({ baselineArtifact, baselineRevision, candidateDigest }) {
  return {
    recommendation: 'retain_baseline',
    comparisonStatus: 'candidate_regressed',
    regressions: ['project:turn'],
    assetComparison: { status: 'comparable' },
    baselineDigest: baselineArtifact,
    baselineRevision,
    artifactDigest: candidateDigest
  };
}

test('a confirmed regression restores the baseline revision and re-verifies the playtest', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const quality = confirmedQuality({
    baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
  });
  assert.equal(confirmedGameRegression(quality), true);
  const result = await rollbackConfirmedGameRegression({
    quality, coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => boundRetest(coordinator, {
      artifactDigest: baselineArtifact,
      files: [{ path: 'dist/index.html', sha256: digest('<canvas>baseline</canvas>') }]
    })
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.playtestVerified, true);
  assert.equal(result.artifactDigest, baselineArtifact);
  const restored = await coordinator.readWorkspaceFile({ path: 'index.html', offset: 0, maxChars: 200 });
  assert.equal(restored.content, '<canvas>baseline</canvas>');
  const receipt = journal.entries.find(row => row.name === 'game_regression_rollback');
  assert.equal(receipt?.status, 'ok');
  assert.equal(receipt?.output?.status, 'verified');
});

test('unknown comparison evidence does not roll back the workspace', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const result = await rollbackConfirmedGameRegression({
    quality: {
      recommendation: 'collect_evidence',
      comparisonStatus: 'unknown',
      regressions: [],
      assetComparison: { status: 'unknown' },
      baselineDigest: baselineArtifact,
      baselineRevision,
      artifactDigest: digest('candidate-artifact')
    },
    coordinator, journal, fence,
    retest: async () => { throw new Error('RETEST_SHOULD_NOT_RUN'); }
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'REGRESSION_NOT_CONFIRMED');
  const current = await coordinator.readWorkspaceFile({ path: 'index.html', offset: 0, maxChars: 200 });
  assert.equal(current.content, '<canvas>regressed</canvas>');
  assert.equal(journal.entries.some(row => row.name === 'game_regression_rollback'), false);
});

test('a restored rebuild may mint a new artifact digest when the restored files and claims match', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const baselineHtml = '<canvas>baseline</canvas>';
  const result = await rollbackConfirmedGameRegression({
    quality: confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => boundRetest(coordinator, {
      artifactDigest: digest('rebuilt-job-artifact'),
      files: [{ path: 'dist/index.html', sha256: digest(baselineHtml) }]
    })
  });
  assert.equal(result.status, 'verified');
  assert.equal(result.playtestVerified, true);
  assert.equal(result.artifactDigest, digest('rebuilt-job-artifact'));
  const restored = await coordinator.readWorkspaceFile({ path: 'index.html', offset: 0, maxChars: 200 });
  assert.equal(restored.content, baselineHtml);
});

test('a confirmed claim regression still rolls back when no bound assets need comparison', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const quality = {
    ...confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    assetComparison: { status: 'not_applicable' }
  };
  assert.equal(confirmedGameRegression(quality), true);
  const result = await rollbackConfirmedGameRegression({
    quality, coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => boundRetest(coordinator, {
      artifactDigest: digest('rebuilt-job-artifact'),
      files: [{ path: 'dist/index.html', sha256: digest('<canvas>baseline</canvas>') }]
    })
  });
  assert.equal(result.status, 'verified');
});

test('baseline bytes at an unrelated artifact path do not verify rollback', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const baselineHtml = '<canvas>baseline</canvas>';
  const result = await rollbackConfirmedGameRegression({
    quality: confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => ({
      mode: 'standalone_html',
      workspaceRevision: (await coordinator.getWorkspaceSnapshot()).revision,
      artifactManifest: {
        artifactDigest: digest('rebuilt-job-artifact'),
        workspaceRevision: (await coordinator.getWorkspaceSnapshot()).revision,
        files: [
          { path: 'dist/unused.html', sha256: digest(baselineHtml) },
          { path: 'dist/index.html', sha256: digest('<canvas>other</canvas>') }
        ]
      },
      claimLedger: {
        artifactDigest: digest('rebuilt-job-artifact'),
        claims: [{ id: 'project:turn', status: 'proven' }]
      }
    })
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_ARTIFACT_FILES_MISMATCH');
});

test('a retest whose artifact omits the restored file hashes fails closed', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const result = await rollbackConfirmedGameRegression({
    quality: confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => boundRetest(coordinator, {
      artifactDigest: digest('other-artifact'),
      files: [{ path: 'dist/index.html', sha256: digest('<canvas>other</canvas>') }]
    })
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_ARTIFACT_FILES_MISMATCH');
});

async function rollbackAgainst(files, extra = {}) {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  if (extra.gameJs) {
    await coordinator.writeWorkspaceFile({
      path: 'game.js', content: 'baseline-game', mode: 'create', expectedSha256: null
    });
  }
  const result = await rollbackConfirmedGameRegression({
    quality: confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => boundRetest(coordinator, {
      artifactDigest: digest('rebuilt-job-artifact'),
      files: typeof files === 'function' ? files() : files
    })
  });
  return result;
}

test('a moved restored file fails closed', async () => {
  const result = await rollbackAgainst([
    { path: 'dist/game.js', sha256: digest('<canvas>baseline</canvas>') }
  ]);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_ARTIFACT_FILES_MISMATCH');
});

test('an extra mapped artifact file fails closed', async () => {
  const result = await rollbackAgainst([
    { path: 'dist/index.html', sha256: digest('<canvas>baseline</canvas>') },
    { path: 'dist/unused.html', sha256: digest('<canvas>baseline</canvas>') }
  ]);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_ARTIFACT_FILES_MISMATCH');
});

test('a missing mapped artifact file fails closed', async () => {
  const storage = projectStorage();
  const coordinator = new RepairCoordinator({ storage }, { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') });
  await coordinator.claimMissionRun({ ...fence, now: Date.now() });
  const journal = new RunJournal({ ...identity, store: coordinator.journalStore });
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas>baseline</canvas>', mode: 'create', expectedSha256: null
  });
  await coordinator.writeWorkspaceFile({
    path: 'game.js', content: 'let turn = 0;', mode: 'create', expectedSha256: null
  });
  const baselineRevision = (await coordinator.getWorkspaceSnapshot()).revision;
  const baselineArtifact = digest('baseline-artifact');
  await coordinator.writeWorkspaceFile({
    path: 'index.html', content: '<canvas>regressed</canvas>', mode: 'replace',
    expectedSha256: digest('<canvas>baseline</canvas>')
  });
  const result = await rollbackConfirmedGameRegression({
    quality: confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    coordinator, journal, fence,
    baselineClaims: [{ id: 'project:turn', status: 'proven' }],
    retest: async () => boundRetest(coordinator, {
      artifactDigest: digest('rebuilt-job-artifact'),
      files: [{ path: 'dist/index.html', sha256: digest('<canvas>baseline</canvas>') }]
    })
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_ARTIFACT_FILES_MISMATCH');
});

test('a rebuilt entry point whose bytes differ from the baseline fails closed', async () => {
  const result = await rollbackAgainst([
    { path: 'dist/index.html', sha256: digest('<canvas>other</canvas>') }
  ]);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_ARTIFACT_FILES_MISMATCH');
});

test('a restore whose digest does not match the baseline fails closed', async () => {
  const { coordinator, journal, baselineRevision, baselineArtifact } = await setupWorkspace();
  const originalRestore = coordinator.restoreWorkspaceFile.bind(coordinator);
  coordinator.restoreWorkspaceFile = async input => {
    const restored = await originalRestore(input);
    await coordinator.writeWorkspaceFile({
      path: 'index.html', content: '<canvas>wrong</canvas>', mode: 'replace',
      expectedSha256: restored.sha256
    });
    return restored;
  };
  const result = await rollbackConfirmedGameRegression({
    quality: confirmedQuality({
      baselineArtifact, baselineRevision, candidateDigest: digest('candidate-artifact')
    }),
    coordinator, journal, fence,
    retest: async () => { throw new Error('RETEST_SHOULD_NOT_RUN'); }
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'RESTORED_DIGEST_MISMATCH');
  const receipt = journal.entries.find(row => row.name === 'game_regression_rollback');
  assert.equal(receipt?.status, 'failed');
});
