import { createHash } from 'node:crypto';
import { detectProjectEngine, selectProjectRuntimeTarget } from './project-engine-detection.mjs';
import { runGodotWebPipeline } from './godot-web-pipeline.mjs';
import { inspectGodotResourceGraph } from './godot-resource-graph.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const BUILD_ATTEMPT = /^[a-z][a-z0-9._/-]{1,119}$/;
const SAFE_EXEC = /^\/[A-Za-z0-9._/-]{1,240}$/;
const SAFE_ARG = /^[A-Za-z0-9_./:=+-]{1,240}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');

const GODOT_TOOLCHAIN_PROBE_SCRIPT = [
  'import hashlib,json,os,shutil,subprocess',
  'def digest(path):',
  ' h=hashlib.sha256()',
  ' f=open(path,"rb")',
  ' [h.update(chunk) for chunk in iter(lambda:f.read(1024*1024),b"")]',
  ' f.close()',
  ' return h.hexdigest()',
  'binary=None',
  'for name in ("godot","godot4","godot-headless"):',
  ' path=shutil.which(name)',
  ' if path:',
  '  binary=path; break',
  'templates=[]',
  'for root in (os.environ.get("NYANINJA_GODOT_EXPORT_TEMPLATES"), os.environ.get("GODOT_EXPORT_TEMPLATES"), "/opt/godot/export_templates", os.path.expanduser("~/.local/share/godot/export_templates")):',
  ' if root and os.path.isdir(root): templates.append(root)',
  'observation={"schema":"nyaninja/godot-toolchain-observation/v1","status":"not_run","reason":"GODOT_HEADLESS_NOT_INSTALLED","executable":None,"version":None,"binarySha256":None,"exportTemplatePath":None,"exportTemplateSha256":None}',
  'if not binary:',
  ' print(json.dumps(observation)); raise SystemExit(2)',
  'version=subprocess.run([binary,"--version"],capture_output=True,text=True,timeout=10)',
  'text=((version.stdout or version.stderr or "").strip().splitlines() or [""])[0][:80]',
  'observation.update({"executable":binary,"version":text,"binarySha256":digest(binary)})',
  'if not templates:',
  ' observation["reason"]="GODOT_EXPORT_TEMPLATES_MISSING"; print(json.dumps(observation)); raise SystemExit(3)',
  'template_root=templates[0]',
  'marker=None',
  'for dirpath, _, files in os.walk(template_root):',
  ' for name in files:',
  '  if name.endswith(".zip") or name in ("web_release.zip","web_debug.zip","version.txt"):',
  '   marker=os.path.join(dirpath,name); break',
  ' if marker: break',
  'if not marker:',
  ' observation["reason"]="GODOT_EXPORT_TEMPLATES_MISSING"; print(json.dumps(observation)); raise SystemExit(3)',
  'observation.update({"status":"observed","reason":None,"exportTemplatePath":marker,"exportTemplateSha256":digest(marker)})',
  'print(json.dumps(observation))'
].join('\n');

export const GODOT_TOOLCHAIN_PROBE_COMMAND = "python3 - <<'PY'\n" + GODOT_TOOLCHAIN_PROBE_SCRIPT + "\nPY";

function blockedReceipt({ reason, readiness, runtimeSelection, observation = null, pipeline = null, resourceGraph = null }) {
  return Object.freeze({
    schema: 'nyaninja/project-build-result/v1',
    mode: 'engine_adapter',
    engine: 'godot',
    status: 'blocked',
    reason,
    workspaceIntegrityStatus: 'unknown',
    buildCommandStatus: 'not_run',
    artifactStatus: 'not_captured',
    browserStatus: 'not_run',
    gameplayStatus: 'not_run',
    engineReadiness: readiness,
    runtimeSelection,
    toolchainObservation: observation,
    ...(resourceGraph ? { resourceGraph } : {}),
    ...(pipeline ? { pipeline } : {})
  });
}

export function parseGodotToolchainObservation(stdout) {
  const lines = String(stdout || '').trim().split('\n').map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index]);
      if (parsed?.schema === 'nyaninja/godot-toolchain-observation/v1') return parsed;
    } catch {}
  }
  return null;
}

export function argvToFixedCommand(argv) {
  if (!Array.isArray(argv) || argv.length < 1 || argv.length > 16) {
    throw new Error('GODOT_EXPORT_ARGV_INVALID');
  }
  if (!SAFE_EXEC.test(argv[0]) || argv.slice(1).some(arg => typeof arg !== 'string' || !SAFE_ARG.test(arg))) {
    throw new Error('GODOT_EXPORT_ARGV_INVALID');
  }
  return argv.join(' ');
}

/** Bind Godot artifacts to snapshot.manifestSha256, never the sequence number. */
export function godotSourceRevision(snapshot = {}) {
  return typeof snapshot?.manifestSha256 === 'string' && SHA256.test(snapshot.manifestSha256)
    ? snapshot.manifestSha256
    : null;
}

/** Mission UUIDs are not valid Godot build-attempt ids. Derive a conforming id. */
export function godotBuildAttemptId({
  missionId = null,
  projectId = null,
  sourceRevision = null,
  workspaceRevision = null
} = {}) {
  const digest = sha256([
    typeof missionId === 'string' ? missionId : '',
    typeof projectId === 'string' ? projectId : '',
    typeof sourceRevision === 'string' ? sourceRevision : '',
    workspaceRevision == null ? '' : String(workspaceRevision)
  ].join(':')).slice(0, 24);
  return 'godot-build/' + digest;
}

export function workspaceDigestFromFiles(files) {
  if (!Array.isArray(files)) throw new Error('GODOT_WORKSPACE_INVENTORY_INVALID');
  const seen = new Set();
  const rows = files.map(file => {
    const path = file?.path;
    if (typeof path !== 'string' || !path ||
        path.startsWith('/') || path.includes('\\\\') ||
        path.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('GODOT_WORKSPACE_INVENTORY_INVALID');
    }
    if (seen.has(path)) throw new Error('GODOT_WORKSPACE_DUPLICATE_FILE');
    seen.add(path);
    if (file.sha256 != null && !SHA256.test(file.sha256)) {
      throw new Error('GODOT_WORKSPACE_FILE_DIGEST_INVALID');
    }
    if (file.sha256 == null && typeof file.content !== 'string') {
      // Missing binary bytes are not an empty file. Never fingerprint a
      // partial inventory as if it were the complete source snapshot.
      throw new Error('GODOT_WORKSPACE_FILE_DIGEST_MISSING');
    }
    return {
      path,
      sha256: file.sha256 ?? sha256(file.content)
    };
  }).sort((left, right) => left.path.localeCompare(right.path));
  return sha256(JSON.stringify(rows));
}

function missingBoundaries(boundaries) {
  const missing = [];
  if (typeof boundaries.executeCommand !== 'function') missing.push('executeCommand');
  if (typeof boundaries.readExportFiles !== 'function') missing.push('readExportFiles');
  if (typeof boundaries.publishArtifact !== 'function') missing.push('publishArtifact');
  if (typeof boundaries.resolveArtifactUrl !== 'function') missing.push('resolveArtifactUrl');
  if (typeof boundaries.executeBrowser !== 'function') missing.push('executeBrowser');
  if (typeof boundaries.runtimeOrigin !== 'string' || !boundaries.runtimeOrigin) missing.push('runtimeOrigin');
  return missing;
}

/**
 * Ordinary production Godot path. Missing tools, templates, conformance or
 * publication boundaries stay blocked/not_run. This never falls back to the
 * generic web builder and never reports a pass from a skipped stage.
 */
export async function runGodotProductionBuild({
  files,
  workspaceRevision = null,
  requirementContract = null,
  executeProbe = null,
  pipelineBoundaries = {},
  projectId = null,
  sourceRevision = null,
  buildAttemptId = null,
  emit = () => {}
} = {}) {
  const detected = detectProjectEngine(files);
  const resourceGraph = detected.engine === 'godot'
    ? inspectGodotResourceGraph({ files }) : null;
  const block = options => blockedReceipt({ ...options, resourceGraph });
  const observationBase = {
    schema: 'nyaninja/godot-production-readiness/v1',
    engine: 'godot',
    exportStatus: 'not_run',
    publicationStatus: 'not_run',
    runtimeStatus: 'not_run',
    gameplayStatus: 'not_run'
  };

  if (resourceGraph?.status === 'failed') {
    // Definitively unsafe/ambiguous references in the supplied project source
    // must not reach an expensive or externally observable engine command.
    // Unresolved references on partial snapshots stay inconclusive, never
    // asserted missing: the engine import remains the authoritative check.
    const reason = resourceGraph.reason ?? 'GODOT_RESOURCE_GRAPH_INVALID';
    const runtimeSelection = selectProjectRuntimeTarget({ files, requirementContract, candidates: [] });
    return block({
      reason,
      readiness: { ...observationBase, status: 'blocked', reason },
      runtimeSelection
    });
  }
  if (resourceGraph) emit({
    type: 'build.godot_resource_graph_observed',
    status: resourceGraph.status,
    referenceCount: resourceGraph.referenceCount,
    unresolvedCount: resourceGraph.unresolvedCount,
    uidReferences: resourceGraph.uidReferences
  });

  if (detected.engine !== 'godot') {
    const runtimeSelection = selectProjectRuntimeTarget({ files, requirementContract, candidates: [] });
    return block({
      reason: 'GODOT_PROJECT_NOT_DECLARED',
      readiness: { ...observationBase, status: 'blocked', reason: 'GODOT_PROJECT_NOT_DECLARED' },
      runtimeSelection
    });
  }

  if (detected.reason === 'GODOT_EXPORT_PRESETS_MISSING') {
    const runtimeSelection = selectProjectRuntimeTarget({ files, requirementContract, candidates: [] });
    return block({
      reason: 'GODOT_EXPORT_PRESETS_MISSING',
      readiness: { ...observationBase, status: 'blocked', reason: 'GODOT_EXPORT_PRESETS_MISSING' },
      runtimeSelection
    });
  }

  if (typeof executeProbe !== 'function') {
    const runtimeSelection = selectProjectRuntimeTarget({ files, requirementContract, candidates: [] });
    return block({
      reason: 'GODOT_LABORATORY_EXECUTION_UNAVAILABLE',
      readiness: { ...observationBase, status: 'blocked', reason: 'GODOT_LABORATORY_EXECUTION_UNAVAILABLE' },
      runtimeSelection
    });
  }

  emit({ type: 'build.godot_toolchain_probe_started', workspaceRevision });
  const probeResult = await executeProbe({
    command: GODOT_TOOLCHAIN_PROBE_COMMAND,
    cwd: '/workspace',
    timeoutSeconds: 20,
    session: false
  });
  const observation = parseGodotToolchainObservation(probeResult?.stdout);
  emit({
    type: 'build.godot_toolchain_probe_completed',
    workspaceRevision,
    status: observation?.status ?? 'not_run',
    reason: observation?.reason ?? 'GODOT_TOOLCHAIN_OBSERVATION_INVALID',
    executable: observation?.executable ?? null,
    version: observation?.version ?? null
  });

  if (!observation || observation.status !== 'observed' ||
      !SAFE_EXEC.test(observation.executable ?? '') ||
      !SHA256.test(observation.binarySha256 ?? '') ||
      !SHA256.test(observation.exportTemplateSha256 ?? '')) {
    const reason = observation?.reason ||
      (probeResult?.exitCode === 2 ? 'GODOT_HEADLESS_NOT_INSTALLED' : 'GODOT_TOOLCHAIN_OBSERVATION_INVALID');
    const runtimeSelection = selectProjectRuntimeTarget({ files, requirementContract, candidates: [] });
    return block({
      reason,
      readiness: { ...observationBase, status: 'blocked', reason },
      runtimeSelection,
      observation
    });
  }

  // Observation is not conformance. Without a bound receipt the existing
  // selector must stay verification_required and the pipeline must not run.
  const runtimeSelection = selectProjectRuntimeTarget({
    files,
    requirementContract,
    candidates: Array.isArray(pipelineBoundaries.candidates) ? pipelineBoundaries.candidates : []
  });
  if (runtimeSelection.status !== 'selected') {
    const reason = runtimeSelection.reason === 'RUNTIME_CANDIDATES_UNAVAILABLE'
      ? 'GODOT_CONFORMANCE_RECEIPT_MISSING'
      : (runtimeSelection.reason || 'GODOT_RUNTIME_SELECTION_UNVERIFIED');
    return block({
      reason,
      readiness: { ...observationBase, status: 'blocked', reason },
      runtimeSelection,
      observation
    });
  }

  const missing = missingBoundaries(pipelineBoundaries);
  if (missing.length) {
    const reason = 'GODOT_PRODUCTION_BOUNDARIES_UNAVAILABLE';
    return block({
      reason,
      readiness: {
        ...observationBase,
        status: 'blocked',
        reason,
        missingBoundaries: missing
      },
      runtimeSelection,
      observation
    });
  }

  if (!SHA256.test(sourceRevision ?? '') || !BUILD_ATTEMPT.test(buildAttemptId ?? '')) {
    const reason = 'GODOT_ARTIFACT_BINDING_INVALID';
    return block({
      reason,
      readiness: { ...observationBase, status: 'blocked', reason },
      runtimeSelection,
      observation
    });
  }

  const toolchain = pipelineBoundaries.toolchain;
  if (!isRecord(toolchain) || toolchain.executable !== observation.executable ||
      toolchain.binarySha256 !== observation.binarySha256 ||
      toolchain.exportTemplateSha256 !== observation.exportTemplateSha256) {
    const reason = 'GODOT_TOOLCHAIN_OBSERVATION_MISMATCH';
    return block({
      reason,
      readiness: { ...observationBase, status: 'blocked', reason },
      runtimeSelection,
      observation
    });
  }

  let workspaceDigest;
  try {
    workspaceDigest = workspaceDigestFromFiles(files);
  } catch (error) {
    const reason = /^GODOT_WORKSPACE_[A-Z_]+$/.test(String(error?.message ?? ''))
      ? error.message : 'GODOT_WORKSPACE_INVENTORY_INVALID';
    return block({
      reason,
      readiness: { ...observationBase, status: 'blocked', reason },
      runtimeSelection,
      observation
    });
  }
  emit({ type: 'build.godot_pipeline_started', workspaceRevision });
  const pipeline = await runGodotWebPipeline({
    exportInput: {
      files,
      workspaceDigest,
      toolchain,
      runtimeSelection,
      projectId,
      sourceRevision,
      buildAttemptId
    },
    executeCommand: pipelineBoundaries.executeCommand,
    readExportFiles: pipelineBoundaries.readExportFiles,
    publishArtifact: pipelineBoundaries.publishArtifact,
    resolveArtifactUrl: pipelineBoundaries.resolveArtifactUrl,
    executeBrowser: pipelineBoundaries.executeBrowser,
    runtimeOrigin: pipelineBoundaries.runtimeOrigin,
    claims: pipelineBoundaries.claims,
    ownerGoal: pipelineBoundaries.ownerGoal,
    requirementContract,
    emit
  });

  if (pipeline.status !== 'playtest_completed') {
    return block({
      reason: pipeline.reason || 'GODOT_PIPELINE_NOT_PLAYABLE',
      readiness: {
        ...observationBase,
        status: 'blocked',
        reason: pipeline.reason || 'GODOT_PIPELINE_NOT_PLAYABLE',
        exportStatus: pipeline.exportStatus,
        publicationStatus: pipeline.publicationStatus,
        runtimeStatus: pipeline.runtimeStatus,
        gameplayStatus: pipeline.gameplayStatus
      },
      runtimeSelection,
      observation,
      pipeline
    });
  }

  return Object.freeze({
    schema: 'nyaninja/project-build-result/v1',
    mode: 'engine_adapter',
    engine: 'godot',
    status: 'commands_passed',
    reason: null,
    workspaceRevision,
    workspaceIntegrityStatus: 'verified',
    buildCommandStatus: 'passed',
    artifactStatus: 'captured',
    browserStatus: pipeline.runtimeStatus,
    gameplayStatus: pipeline.gameplayStatus,
    artifactDigest: pipeline.artifactDigest,
    engineReadiness: {
      ...observationBase,
      status: 'ready',
      reason: null,
      exportStatus: pipeline.exportStatus,
      publicationStatus: pipeline.publicationStatus,
      runtimeStatus: pipeline.runtimeStatus,
      gameplayStatus: pipeline.gameplayStatus
    },
    runtimeSelection,
    toolchainObservation: observation,
    resourceGraph,
    pipeline
  });
}
