import { createHash } from 'node:crypto';
import {
  runGodotArtifactPlaytest, runGodotBrowserRuntimeProbe, validateGodotWebExport
} from './godot-web-runtime.mjs';
import { canonicalJson } from '../../core/journal.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]{1,240}$/;
const fail = code => { throw new Error(code); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseGodotIni(source, label) {
  if (typeof source !== 'string' || source.length > 1024 * 1024) fail('GODOT_' + label + '_CONFIG_INVALID');
  const sections = new Map([['', new Map()]]);
  let section = '';
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const heading = /^\[([^\]]+)\]$/.exec(line);
    if (heading) {
      section = heading[1].trim();
      if (!section || sections.has(section)) fail('GODOT_' + label + '_SECTION_DUPLICATE');
      sections.set(section, new Map());
      continue;
    }
    const separator = line.indexOf('=');
    if (separator < 1) fail('GODOT_' + label + '_ENTRY_INVALID');
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9_./-]{1,160}$/.test(key) || !value || sections.get(section).has(key)) {
      fail('GODOT_' + label + '_ENTRY_INVALID');
    }
    sections.get(section).set(key, value);
  }
  return sections;
}

function readGodotString(value, code) {
  if (typeof value !== 'string') fail(code);
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  try {
    const decoded = JSON.parse(value);
    if (typeof decoded !== 'string') fail(code);
    return decoded;
  } catch {
    fail(code);
  }
}

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value ?? '');
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compareVersion(left, right) {
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  return 0;
}

function validateToolchain(toolchain, selection) {
  if (!isRecord(toolchain) || toolchain.schema !== 'nyaninja/runtime-toolchain-profile/v1' ||
      typeof toolchain.toolchainId !== 'string' || !/^[a-z][a-z0-9._/-]{1,119}$/.test(toolchain.toolchainId) ||
      toolchain.engine !== 'godot' || !parseVersion(toolchain.version) ||
      !/^\\d+\\.\\d+\\.\\d+$/.test(toolchain.adapterVersion ?? '') ||
      !/^\/[A-Za-z0-9._/-]{1,240}$/.test(toolchain.executable ?? '') ||
      !SHA256.test(toolchain.binarySha256 ?? '') || !SHA256.test(toolchain.exportTemplateSha256 ?? '') ||
      !SHA256.test(toolchain.conformanceReceiptSha256 ?? '') ||
      !Array.isArray(toolchain.platforms) || !toolchain.platforms.includes('Web') ||
      !Array.isArray(toolchain.rendererModes) || !toolchain.rendererModes.includes('gl_compatibility') ||
      !Array.isArray(toolchain.threadModes) || !toolchain.threadModes.includes('single')) {
    fail('GODOT_TOOLCHAIN_PROFILE_INVALID');
  }
  const selected = selection?.selected;
  const integrityEvidence = Array.isArray(selected?.verifiedEvidence)
    ? selected.verifiedEvidence.find(item => item?.status === 'conformance_verified' &&
      SHA256.test(item?.evidenceSha256 ?? '') && isRecord(item?.evidence) &&
      sha256(canonicalJson(item.evidence)) === item.evidenceSha256 &&
      item.evidence.version === toolchain.version &&
      item.evidence.executable === toolchain.executable &&
      item.evidence.binarySha256 === toolchain.binarySha256 &&
      item.evidence.exportTemplateSha256 === toolchain.exportTemplateSha256)
    : null;
  if (selection?.schema !== 'nyaninja/runtime-target-selection/v1' || selection.status !== 'selected' ||
      selected?.adapterId !== toolchain.adapterId ||
      selected?.conformanceReceiptSha256 !== toolchain.conformanceReceiptSha256 ||
      typeof toolchain.adapterId !== 'string' || !/^[a-z][a-z0-9._/-]{1,119}$/.test(toolchain.adapterId) ||
      !integrityEvidence) {
    fail('GODOT_TOOLCHAIN_SELECTION_MISMATCH');
  }
  return Object.freeze({
    toolchainId: toolchain.toolchainId,
    adapterId: toolchain.adapterId,
    version: toolchain.version,
    executable: toolchain.executable,
    binarySha256: toolchain.binarySha256,
    exportTemplateSha256: toolchain.exportTemplateSha256,
    conformanceReceiptSha256: toolchain.conformanceReceiptSha256,
    adapterVersion: toolchain.adapterVersion
  });
}

function normalizeWorkspaceFiles(files, workspaceDigest) {
  if (!Array.isArray(files) || files.length < 2 || files.length > 500 ||
      !SHA256.test(workspaceDigest ?? '')) fail('GODOT_BUILD_WORKSPACE_INVALID');
  const byPath = new Map();
  for (const file of files) {
    if (!isRecord(file) || typeof file.path !== 'string' || !SAFE_FILE.test(file.path) ||
        file.path.includes('\\') || file.path.startsWith('./') ||
        file.path.split('/').some(part => part === '.' || part === '..') ||
        typeof file.content !== 'string' || !SHA256.test(file.sha256 ?? '') ||
        sha256(file.content) !== file.sha256 || byPath.has(file.path)) {
      fail('GODOT_BUILD_WORKSPACE_FILE_INVALID');
    }
    byPath.set(file.path, file);
  }
  const project = byPath.get('project.godot');
  const presets = byPath.get('export_presets.cfg');
  if (!project || !presets) fail('GODOT_PROJECT_CONFIGURATION_MISSING');
  return { project, presets, workspaceDigest };
}

/**
 * Compiles a Godot Web export plan only after trusted Core composition has
 * selected a conformance-verified adapter and supplied its pinned toolchain.
 * This is a planner: it does not execute commands or publish artifacts.
 */
export function createGodotWebBuildPlan({
  files, workspaceDigest, toolchain, runtimeSelection, preferredPresetName = null
} = {}) {
  const workspace = normalizeWorkspaceFiles(files, workspaceDigest);
  const pinnedToolchain = validateToolchain(toolchain, runtimeSelection);
  const projectSections = parseGodotIni(workspace.project.content, 'PROJECT');
  const projectRoot = projectSections.get('');
  const rendering = projectSections.get('rendering');
  const renderer = rendering
    ? readGodotString(rendering.get('renderer/rendering_method'), 'GODOT_PROJECT_RENDERER_UNDECLARED')
    : null;
  if (renderer !== 'gl_compatibility') fail('GODOT_WEB_RENDERER_UNSUPPORTED');

  const featureValue = projectRoot.get('config/features') ?? '';
  const requiredVersion = [...featureValue.matchAll(/"(\d+\.\d+)"/g)]
    .map(match => match[1]).map(value => {
      const [major, minor] = value.split('.').map(Number);
      return { major, minor, patch: 0 };
    }).sort(compareVersion)[0] ?? null;
  const actualVersion = parseVersion(pinnedToolchain.version);
  if (actualVersion.major !== 4 || requiredVersion &&
      compareVersion(actualVersion, requiredVersion) < 0) fail('GODOT_TOOLCHAIN_VERSION_INCOMPATIBLE');

  const presetSections = parseGodotIni(workspace.presets.content, 'EXPORT_PRESETS');
  const webPresets = [...presetSections.entries()]
    .filter(([name]) => /^preset\.\d+$/.test(name))
    .map(([sectionName, values]) => ({
      sectionName,
      name: readGodotString(values.get('name'), 'GODOT_EXPORT_PRESET_NAME_INVALID'),
      platform: readGodotString(values.get('platform'), 'GODOT_EXPORT_PRESET_PLATFORM_INVALID'),
      exportPath: readGodotString(values.get('export_path'), 'GODOT_EXPORT_PRESET_PATH_INVALID'),
      options: presetSections.get(sectionName + '.options') ?? new Map()
    }))
    .filter(preset => preset.platform === 'Web');
  if (!webPresets.length) fail('GODOT_WEB_EXPORT_PRESET_MISSING');
  let preset;
  if (preferredPresetName != null) {
    if (typeof preferredPresetName !== 'string' || !preferredPresetName.trim() || preferredPresetName.length > 80) {
      fail('GODOT_EXPORT_PRESET_SELECTION_INVALID');
    }
    preset = webPresets.find(item => item.name === preferredPresetName);
    if (!preset) fail('GODOT_EXPORT_PRESET_NOT_FOUND');
  } else {
    if (webPresets.length !== 1) fail('GODOT_EXPORT_PRESET_AMBIGUOUS');
    [preset] = webPresets;
  }
  if (!/^(?:dist|build)\/[A-Za-z0-9_@+.-][A-Za-z0-9_@+./-]*\.html$/i.test(preset.exportPath) ||
      preset.exportPath.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    fail('GODOT_EXPORT_PRESET_PATH_UNSAFE');
  }
  const threadPool = preset.options.get('threads/emscripten_pool_size');
  if (threadPool != null && (!/^\d+$/.test(threadPool) || Number(threadPool) > 0)) {
    fail('GODOT_WEB_THREADS_REQUIRE_ISOLATED_RUNTIME');
  }

  const outputRoot = preset.exportPath.slice(0, preset.exportPath.lastIndexOf('/'));
  const commands = [
    Object.freeze({
      id: 'import',
      argv: Object.freeze([pinnedToolchain.executable, '--headless', '--path', '.', '--editor', '--quit']),
      required: true
    }),
    Object.freeze({
      id: 'export',
      argv: Object.freeze([pinnedToolchain.executable, '--headless', '--path', '.', '--export-release', preset.name, preset.exportPath]),
      required: true
    })
  ];
  const body = {
    schema: 'nyaninja/godot-web-build-plan/v1',
    mode: 'godot_web',
    engine: 'godot',
    platform: 'web',
    renderer,
    threaded: false,
    workspaceDigest,
    projectConfigSha256: workspace.project.sha256,
    exportPresetsSha256: workspace.presets.sha256,
    toolchain: pinnedToolchain,
    preset: { name: preset.name, platform: preset.platform, exportPath: preset.exportPath },
    outputRoot,
    commands
  };
  return Object.freeze({
    ...body,
    digest: sha256(JSON.stringify(body)),
    commands: Object.freeze(commands)
  });
}

/**
 * Builds a byte-verified, immutable export manifest. The caller retains the
 * bytes for upload; this function returns only bounded metadata and digests.
 */
export function createGodotWebArtifactManifest({
  files, projectId, sourceRevision, buildAttemptId, toolchain, renderer = 'gl_compatibility',
  threaded = false, maxTotalBytes = 256 * 1024 * 1024
} = {}) {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(projectId) ||
      !SHA256.test(sourceRevision ?? '') ||
      typeof buildAttemptId !== 'string' || !/^[a-z][a-z0-9._/-]{1,119}$/.test(buildAttemptId) ||
      !isRecord(toolchain) || toolchain.engine !== 'godot' || !parseVersion(toolchain.version) ||
      typeof toolchain.toolchainId !== 'string' || !/^[a-z][a-z0-9._/-]{1,119}$/.test(toolchain.toolchainId) ||
      typeof toolchain.adapterId !== 'string' || !/^[a-z][a-z0-9._/-]{1,119}$/.test(toolchain.adapterId) ||
      !/^\\d+\\.\\d+\\.\\d+$/.test(toolchain.adapterVersion ?? '') ||
      !SHA256.test(toolchain.binarySha256 ?? '') || !SHA256.test(toolchain.exportTemplateSha256 ?? '') ||
      !SHA256.test(toolchain.conformanceReceiptSha256 ?? '') || threaded !== false) {
    fail('GODOT_ARTIFACT_BINDING_INVALID');
  }
  if (!Array.isArray(files) || files.length < 1 || files.length > 2000) fail('GODOT_EXPORT_FILES_INVALID');
  const normalized = files.map(file => {
    if (!isRecord(file) || typeof file.path !== 'string' || !SAFE_FILE.test(file.path) ||
        file.path.includes('\\') || file.path.startsWith('./') ||
        file.path.split('/').some(part => part === '.' || part === '..') ||
        !(file.bytes instanceof Uint8Array) || file.bytes.byteLength > 512 * 1024 * 1024) {
      fail('GODOT_EXPORT_FILE_BYTES_INVALID');
    }
    const extension = /\.[a-z0-9]+$/i.exec(file.path)?.[0].toLowerCase() ?? '';
    const mimeType = ({ '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm',
      '.pck': 'application/octet-stream', '.png': 'image/png', '.json': 'application/json' })[extension] ?? 'application/octet-stream';
    return {
      path: file.path,
      size: file.bytes.byteLength,
      sha256: createHash('sha256').update(file.bytes).digest('hex'),
      mimeType
    };
  }).sort((left, right) => left.path.localeCompare(right.path));
  if (new Set(normalized.map(file => file.path)).size !== normalized.length) fail('GODOT_EXPORT_PATH_DUPLICATE');
  const inventory = validateGodotWebExport({
    files: normalized, renderer, threaded, godotMajor: parseVersion(toolchain.version).major, maxTotalBytes
  });
  const body = {
    schema: 'nyaninja/godot-web-artifact/v1',
    projectId,
    sourceRevision,
    buildAttemptId,
    engine: 'godot',
    engineVersion: toolchain.version,
    toolchain: {
      toolchainId: toolchain.toolchainId,
      adapterId: toolchain.adapterId,
      adapterVersion: toolchain.adapterVersion,
      binarySha256: toolchain.binarySha256,
      exportTemplateSha256: toolchain.exportTemplateSha256,
      conformanceReceiptSha256: toolchain.conformanceReceiptSha256
    },
    renderer,
    threaded,
    entrypoint: inventory.entrypoint,
    inventoryDigest: inventory.inventoryDigest,
    fileCount: inventory.fileCount,
    totalBytes: inventory.totalBytes,
    files: inventory.files
  };
  return Object.freeze({ ...body, artifactDigest: sha256(JSON.stringify(body)) });
}


/** Create an explicit adapter instance for trusted Core composition. */
export function createGodotWebAdapter({ toolchainProfile } = {}) {
  if (!isRecord(toolchainProfile) || typeof toolchainProfile.adapterId !== 'string' ||
      !/^[a-z][a-z0-9._/-]{1,119}$/.test(toolchainProfile.adapterId) ||
      !/^\\d+\\.\\d+\\.\\d+$/.test(toolchainProfile.adapterVersion ?? '')) {
    fail('GODOT_ADAPTER_PROFILE_INVALID');
  }
  const limitations = [
    'The production Godot exporter is not connected to the isolated project execution container.',
    'Immutable artifact publication and a dedicated isolated runtime origin are not yet wired.'
  ];
  return Object.freeze({
    contract: Object.freeze({
      schema: 'nyaninja/adapter-contract/v1',
      adapterId: toolchainProfile.adapterId,
      version: toolchainProfile.adapterVersion,
      operations: Object.freeze([
        Object.freeze({ id: 'runtime.plan_web_export', method: 'planWebExport' }),
        Object.freeze({ id: 'runtime.validate_web_export', method: 'validateWebExport' }),
        Object.freeze({ id: 'runtime.probe_startup', method: 'probeStartup' }),
        Object.freeze({ id: 'runtime.playtest', method: 'playtest' })
      ]),
      capabilities: Object.freeze([
        Object.freeze({ id: 'runtime.web_export_planning', status: 'supported' }),
        Object.freeze({ id: 'runtime.web_export_inventory_validation', status: 'supported' }),
        Object.freeze({ id: 'runtime.browser_startup_probe', status: 'best_effort' }),
        Object.freeze({ id: 'runtime.gameplay_playtest', status: 'best_effort' }),
        Object.freeze({ id: 'runtime.web_export_execution', status: 'unsupported', reason: 'No production Godot export executor is connected to the isolated project container.' }),
        Object.freeze({ id: 'runtime.immutable_artifact_publish', status: 'unsupported', reason: 'The immutable Godot artifact publisher is not implemented.' }),
        Object.freeze({ id: 'runtime.isolated_preview_host', status: 'unsupported', reason: 'A dedicated isolated game origin and iframe host are not yet wired.' })
      ]),
      limitations: Object.freeze(limitations)
    }),
    planWebExport(input = {}) {
      return createGodotWebBuildPlan({
        ...input,
        toolchain: toolchainProfile
      });
    },
    validateWebExport(input = {}) {
      return validateGodotWebExport(input);
    },
    probeStartup(input = {}) {
      return runGodotBrowserRuntimeProbe(input);
    },
    playtest(input = {}) {
      return runGodotArtifactPlaytest(input);
    }
  });
}
