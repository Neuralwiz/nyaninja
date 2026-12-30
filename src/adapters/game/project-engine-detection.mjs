import { selectRuntimeTarget } from '../../core/runtime-target-selection.mjs';

/** Detect a declared root project engine from the immutable workspace snapshot.
 * This is routing metadata only; it never proves that an engine toolchain is installed.
 */
export function detectProjectEngine(files) {
  if (!Array.isArray(files)) return Object.freeze({ engine: 'unknown', status: 'inconclusive', reason: 'PROJECT_ENGINE_SNAPSHOT_INVALID' });
  const paths = new Set(files.filter(file => file && typeof file.path === 'string').map(file => file.path));
  if (paths.has('project.godot')) {
    return Object.freeze({
      engine: 'godot',
      status: 'declared',
      projectFile: 'project.godot',
      exportPresets: paths.has('export_presets.cfg'),
      reason: paths.has('export_presets.cfg') ? null : 'GODOT_EXPORT_PRESETS_MISSING'
    });
  }
  if (paths.has('package.json')) return Object.freeze({ engine: 'node', status: 'declared', reason: null });
  if (paths.has('index.html')) return Object.freeze({ engine: 'web', status: 'declared', reason: null });
  return Object.freeze({ engine: 'unknown', status: 'not_detected', reason: 'PROJECT_ENGINE_NOT_DETECTED' });
}

export function deriveProjectRuntimeRequirements(files, requirementContract = null) {
  const detected = detectProjectEngine(files);
  const required = ['runtime.web_export'];
  if (detected.engine === 'godot') required.push('runtime.scene_graph');
  const text = [
    requirementContract?.intent,
    requirementContract?.gameDesign?.coreLoop,
    ...(Array.isArray(requirementContract?.objectives) ? requirementContract.objectives.map(item => item?.outcome) : [])
  ].filter(value => typeof value === 'string').join(' ');
  if (/\b(input|control|keyboard|touch|styr|kontroll)\b/i.test(text)) required.push('runtime.input');
  return Object.freeze({
    declaredEngine: detected,
    requiredCapabilities: Object.freeze([...new Set(required)])
  });
}

export function selectProjectRuntimeTarget({ files, requirementContract = null, candidates = [] } = {}) {
  const requirements = deriveProjectRuntimeRequirements(files, requirementContract);
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return Object.freeze({
      schema: 'nyaninja/runtime-target-selection/v1',
      status: 'verification_required',
      reason: 'RUNTIME_CANDIDATES_UNAVAILABLE',
      selected: null,
      declaredEngine: requirements.declaredEngine,
      requiredCapabilities: requirements.requiredCapabilities,
      candidates: Object.freeze([])
    });
  }
  const selection = selectRuntimeTarget({
    candidates,
    requirements: { requiredCapabilities: [...requirements.requiredCapabilities] }
  });
  return Object.freeze({
    ...selection,
    declaredEngine: requirements.declaredEngine,
    requiredCapabilities: requirements.requiredCapabilities
  });
}
