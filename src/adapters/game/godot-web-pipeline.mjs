import { executeGodotWebExport } from './godot-web-export-executor.mjs';
import { runGodotArtifactPlaytest } from './godot-web-runtime.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/**
 * Compose the bounded Godot export, immutable publication, engine-startup probe
 * and shared gameplay claim ledger into one artifact-bound pipeline.
 *
 * The resolver is a trusted storage adapter: it must return the URL for the
 * exact published manifest digest. This module never accepts a model-authored
 * artifact URL or silently falls back to another engine.
 */
export async function runGodotWebPipeline({
  exportInput,
  executeCommand,
  readExportFiles,
  publishArtifact,
  resolveArtifactUrl,
  executeBrowser,
  runtimeOrigin,
  claims,
  ownerGoal = '',
  requirementContract = null,
  slotSpec = null,
  emit = () => {},
  maxMs = 150_000,
  now = () => Date.now(),
  startupTimeoutMs = 20_000,
  signal = null,
  runGameplayPlaytest
} = {}) {
  let exportStatus = 'not_run';
  let publicationStatus = 'not_run';
  let runtimeStatus = 'not_run';
  let gameplayStatus = 'not_run';
  let artifactDigest = null;
  let claimVerdict = 'not_run';
  const base = {
    schema: 'nyaninja/godot-web-pipeline-result/v1',
    engine: 'godot',
    exportStatus: 'not_run',
    publicationStatus: 'not_run',
    runtimeStatus: 'not_run',
    gameplayStatus: 'not_run',
    artifactDigest: null,
    claimVerdict: 'not_run'
  };
  try {
    if (!isRecord(exportInput) || typeof resolveArtifactUrl !== 'function' ||
        typeof executeBrowser !== 'function' || typeof runtimeOrigin !== 'string') {
      fail('GODOT_PIPELINE_BOUNDARIES_REQUIRED');
    }
    emit({ type: 'godot.pipeline_export_started' });
    const exported = await executeGodotWebExport({
      ...exportInput, executeCommand, readExportFiles, publishArtifact, signal
    });
    exportStatus = exported.status;
    if (exported.status !== 'published') {
      emit({ type: 'godot.pipeline_export_completed', status: exported.status, reason: exported.reason ?? null });
      return Object.freeze({
        ...base,
        status: exported.status === 'failed' ? 'failed' : 'inconclusive',
        exportStatus: exported.status,
        reason: exported.reason ?? 'GODOT_EXPORT_NOT_PUBLISHED',
        export: exported
      });
    }
    exportStatus = 'published';
    publicationStatus = 'published';
    artifactDigest = exported.artifactDigest;
    emit({ type: 'godot.pipeline_export_completed', status: 'published', artifactDigest });
    // Publication is durable, but cancellation means we must not continue with
    // runtime URL resolution or browser execution. Preserve the published
    // artifact receipt while keeping runtime and gameplay explicitly not_run.
    if (signal?.aborted) fail('GODOT_PIPELINE_ABORTED_AFTER_PUBLICATION');
    const resolved = await resolveArtifactUrl({
      artifactId: exported.publication.artifactId ?? null,
      artifactDigest,
      manifest: exported.manifest
    });
    const artifactUrl = typeof resolved === 'string' ? resolved : resolved?.url;
    let parsed;
    try { parsed = new URL(artifactUrl); } catch { fail('GODOT_ARTIFACT_URL_INVALID'); }
    if (!['https:', 'http:'].includes(parsed.protocol) ||
        (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost') ||
        parsed.username || parsed.password || parsed.origin !== runtimeOrigin || parsed.href.length > 4096) {
      fail('GODOT_ARTIFACT_RUNTIME_BINDING_INVALID');
    }
    if (signal?.aborted) fail('GODOT_PIPELINE_ABORTED_BEFORE_RUNTIME');
    emit({ type: 'godot.pipeline_runtime_started', artifactDigest });
    const playtest = await runGodotArtifactPlaytest({
      executeBrowser,
      artifactUrl: parsed.href,
      manifest: exported.manifest,
      runtimeOrigin,
      claims,
      ownerGoal,
      requirementContract,
      slotSpec,
      emit,
      maxMs,
      now,
      startupTimeoutMs,
      ...(runGameplayPlaytest ? { runGameplayPlaytest } : {})
    });
    runtimeStatus = playtest.runtime?.status ?? 'not_run';
    gameplayStatus = playtest.gameplayStatus ?? playtest.gameplay?.status ?? 'not_run';
    claimVerdict = playtest.gameplay?.ledger?.verdict ?? playtest.gameplay?.verdict ?? 'unknown';
    const status = runtimeStatus !== 'runtime_ready' ? 'not_ready'
      : gameplayStatus === 'completed' || gameplayStatus === 'completed_with_caveat' ? 'playtest_completed'
      : 'inconclusive';
    emit({ type: 'godot.pipeline_completed', status, artifactDigest, runtimeStatus, gameplayStatus });
    return Object.freeze({
      ...base,
      status,
      exportStatus: 'published',
      publicationStatus: 'published',
      runtimeStatus,
      gameplayStatus,
      artifactDigest,
      claimVerdict,
      artifactUrl: parsed.origin + parsed.pathname,
      export: exported,
      playtest
    });
  } catch (error) {
    const reason = /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
      ? String(error.message) : 'GODOT_PIPELINE_FAILED';
    emit({ type: 'godot.pipeline_failed', reason });
    return Object.freeze({ ...base, status: 'failed', exportStatus, publicationStatus, runtimeStatus, gameplayStatus, artifactDigest, claimVerdict, reason });
  }
}
