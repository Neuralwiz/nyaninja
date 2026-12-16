import { createGodotWebBuildPlan, createGodotWebArtifactManifest } from './godot-web-build.mjs';

const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const SHA256 = /^[a-f0-9]{64}$/;

/**
 * Execute a previously conformance-checked Godot Web toolchain through injected,
 * trusted runner and artifact-store boundaries. This module never shells out
 * directly and never accepts a model-authored command.
 *
 * The caller must provide an isolated runner implementation, a bounded export
 * reader rooted at the declared output directory, and an immutable publisher.
 */
export async function executeGodotWebExport({
  files,
  workspaceDigest,
  toolchain,
  runtimeSelection,
  projectId,
  sourceRevision,
  buildAttemptId,
  executeCommand,
  readExportFiles,
  publishArtifact,
  preferredPresetName = null,
  maxTotalBytes = 256 * 1024 * 1024,
  timeoutMs = 180_000,
  smokeFrames = 120,
  signal = null
} = {}) {
  let stage = 'plan';
  try {
    if (typeof executeCommand !== 'function' || typeof readExportFiles !== 'function' ||
        typeof publishArtifact !== 'function') fail('GODOT_EXPORT_EXECUTOR_BOUNDARIES_REQUIRED');
    if (!SHA256.test(sourceRevision ?? '') || !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1000 || timeoutMs > 300_000 ||
        !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 ||
        maxTotalBytes > 1024 * 1024 * 1024 || !Number.isSafeInteger(smokeFrames) ||
        smokeFrames < 1 || smokeFrames > 3600) fail('GODOT_EXPORT_EXECUTOR_INPUT_INVALID');
    if (signal?.aborted) fail('GODOT_EXPORT_ABORTED');

    const plan = createGodotWebBuildPlan({
      files, workspaceDigest, toolchain, runtimeSelection, preferredPresetName
    });
    const completedStages = [];
    const commands = [];
    for (const command of plan.commands) {
      commands.push(command);
      if (command.id === 'import') {
        // Ninja Forge's headless smoke is a separate proof stage: import success
        // alone does not establish that the project can start.
        commands.push(Object.freeze({
          id: 'smoke',
          argv: Object.freeze([
            toolchain.executable, '--headless', '--path', '.', '--quit-after', String(smokeFrames)
          ]),
          required: true
        }));
      }
    }
    for (const command of commands) {
      stage = command.id;
      if (signal?.aborted) fail('GODOT_EXPORT_ABORTED');
      const result = await executeCommand({
        commandId: command.id,
        argv: [...command.argv],
        cwd: '/workspace',
        timeoutMs,
        signal
      });
      const executionInvalid = !isRecord(result) || result.status !== 'completed' ||
        result.exitCode !== 0 || result.timedOut === true || result.logTruncated === true ||
        (Number.isInteger(result.runtimeErrors) && result.runtimeErrors > 0);
      if (executionInvalid) {
        return Object.freeze({
          schema: 'nyaninja/godot-web-export-result/v1',
          status: 'failed',
          stage,
          reason: typeof result?.reason === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(result.reason)
            ? result.reason : command.id === 'smoke' ? 'GODOT_HEADLESS_SMOKE_NOT_CLEAN' : 'GODOT_EXPORT_COMMAND_FAILED',
          planDigest: plan.digest,
          completedStages: Object.freeze(completedStages)
        });
      }
      completedStages.push(Object.freeze({
        id: command.id, status: 'passed', exitCode: 0,
        ...(command.id === 'smoke' ? { scope: 'headless-startup-only', frames: smokeFrames } : {})
      }));
    }

    stage = 'capture';
    if (signal?.aborted) fail('GODOT_EXPORT_ABORTED');
    const exported = await readExportFiles({
      root: plan.outputRoot,
      maxFiles: 2000,
      maxTotalBytes,
      signal
    });
    if (!Array.isArray(exported) || exported.length < 1 || exported.length > 2000) {
      fail('GODOT_EXPORT_CAPTURE_INVALID');
    }
    const manifest = createGodotWebArtifactManifest({
      files: exported,
      projectId,
      sourceRevision,
      buildAttemptId,
      toolchain,
      runtimeSelection,
      renderer: plan.renderer,
      threaded: plan.threaded,
      maxTotalBytes
    });
    if (manifest.entrypoint !== 'index.html') fail('GODOT_EXPORT_ENTRYPOINT_INVALID');

    stage = 'publish';
    if (signal?.aborted) fail('GODOT_EXPORT_ABORTED');
    const published = await publishArtifact({
      manifest,
      files: exported,
      immutable: true,
      signal
    });
    if (!isRecord(published) || published.status !== 'published' ||
        published.artifactDigest !== manifest.artifactDigest) {
      fail('GODOT_EXPORT_PUBLICATION_NOT_CONFIRMED');
    }
    // The publisher is an injected trust boundary. Re-hash the exact byte objects
    // after its call so mutation during upload cannot leave a stale manifest claim.
    const afterPublish = createGodotWebArtifactManifest({
      files: exported, projectId, sourceRevision, buildAttemptId, toolchain,
      runtimeSelection, renderer: plan.renderer, threaded: plan.threaded, maxTotalBytes
    });
    if (afterPublish.artifactDigest !== manifest.artifactDigest) fail('GODOT_EXPORT_BYTES_MUTATED_DURING_PUBLISH');
    return Object.freeze({
      schema: 'nyaninja/godot-web-export-result/v1',
      status: 'published',
      engine: 'godot',
      planDigest: plan.digest,
      artifactDigest: manifest.artifactDigest,
      inventoryDigest: manifest.inventoryDigest,
      manifest,
      publication: Object.freeze({
        status: 'published',
        artifactDigest: published.artifactDigest,
        ...(typeof published.artifactId === 'string' && /^[A-Za-z0-9._:-]{1,160}$/.test(published.artifactId)
          ? { artifactId: published.artifactId } : {})
      }),
      completedStages: Object.freeze(completedStages)
    });
  } catch (error) {
    const reason = /^[A-Z0-9_:-]{1,120}$/.test(String(error?.message ?? ''))
      ? String(error.message) : 'GODOT_EXPORT_EXECUTION_FAILED';
    return Object.freeze({
      schema: 'nyaninja/godot-web-export-result/v1',
      status: 'failed',
      stage,
      reason
    });
  }
}
