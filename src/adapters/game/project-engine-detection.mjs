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
