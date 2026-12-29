#!/usr/bin/env node
/**
 * Deterministic construction-quality benchmark for previously unused briefs.
 * Measures geometry, topology, repair locality, materials, simplification and
 * export separately. A technical pass is not visual quality or AAA.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_QUALITY_BENCHMARK_DIR || '/opt/cursor/artifacts/construction-quality';
const digest = value => createHash('sha256').update(value).digest('hex');

async function session(id) {
  const workspace = path.join(artifactDir, id, 'workspace');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const runner = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const started = Date.now();
  let toolCalls = 0;
  const run = async (operations, extra = {}) => {
    toolCalls += 1;
    const resume = extra.resetScene === true ? false : await runner.blendExists();
    return runner.run({
      schema: 'nyaninja/blender-bridge-request/v1',
      ...(resume ? { resumeBlend: 'assets/application/scene.blend' } : { resetScene: true }),
      operations
    });
  };
  return {
    workspace,
    run,
    metrics: () => ({
      elapsedMs: Date.now() - started,
      toolCalls,
      hostRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024)
    })
  };
}

function receipt(ran, op) {
  return ran.result?.receipts?.find(item => item.op === op)?.output ?? null;
}

function meshing(ran) {
  const built = receipt(ran, 'add_sdf_mesh');
  return built ? { requestedResolution: built.resolution, meshingResolution: built.meshingResolution, deviation: built.deviation ?? null, refinementLevels: built.refinementLevels ?? 0, missedPrimitives: built.missedPrimitives ?? [] } : null;
}

async function saveArtifacts(id, workspace, ran) {
  const renders = receipt(ran, 'render_views')?.renders ?? [];
  const saved = [];
  for (const render of renders) {
    const dest = path.join(artifactDir, id + '-' + render.view + '.png');
    await copyFile(path.join(workspace, render.path), dest).catch(() => {});
    saved.push({ view: render.view, sha256: render.sha256, path: dest });
  }
  for (const [src, dest] of [
    ['assets/application/scene.blend', id + '.blend'],
    ['assets/application/export.glb', id + '.glb']
  ]) {
    await copyFile(path.join(workspace, src), path.join(artifactDir, dest)).catch(() => {});
  }
  return saved;
}

async function measureExport(workspace, runner) {
  const glb = await runner.readBytes('assets/application/export.glb');
  const doctor = glb ? inspectChatAssetGlb(glb, { profile: 'generic' }) : { status: 'not_run' };
  return {
    glbSha256: glb ? digest(glb) : null,
    doctor: doctor.status,
    doctorErrors: doctor.errors ?? []
  };
}

await mkdir(artifactDir, { recursive: true });
const blenderAvailable = await createLocalBlenderRunner({
  workspace: artifactDir,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const report = {
  schema: 'nyaninja/construction-quality-benchmark/v1',
  blenderAvailable,
  modelCalls: 0,
  costUsd: 0,
  visualQuality: 'not_run',
  autonomousLiveIntelligence: 'not_run',
  ordinaryChat: 'not_run',
  cases: []
};

if (!blenderAvailable) {
  report.status = 'not_run';
  report.reason = 'BLENDER_UNAVAILABLE';
  await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}

const thin = await session('thin-lattice');
const thinBuilt = await thin.run([
  { op: 'add_sdf_mesh', args: { name: 'Lattice', resolution: 24, smoothK: 0, primitives: [
    { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.42, minorRadius: 0.035 },
    { kind: 'torus', center: [0, 0, 0.35], majorRadius: 0.22, minorRadius: 0.03 }
  ] } },
  { op: 'analyze_topology', args: { name: 'Lattice' } },
  { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -1, 4] } },
  { op: 'render_views', args: { views: ['front', 'three-quarter'], width: 320, height: 240 } },
  { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const thinTopo = receipt(thinBuilt, 'analyze_topology');
report.cases.push({
  id: 'thin_lattice',
  geometry: { closed: thinTopo?.closed === true, components: thinTopo?.components ?? null, vertices: thinTopo?.vertices ?? null },
  meshing: meshing(thinBuilt),
  topology: { nonManifoldEdges: thinTopo?.nonManifoldEdges ?? null, boundaryEdges: thinTopo?.boundaryEdges ?? null },
  renders: await saveArtifacts('thin-lattice', thin.workspace, thinBuilt),
  export: await measureExport(thin.workspace, createLocalBlenderRunner({ workspace: thin.workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') })),
  ...thin.metrics()
});

const mechanical = await session('offset-housing');
const mechanicalBuilt = await mechanical.run([
  { op: 'add_sdf_mesh', args: { name: 'Housing', resolution: 24, smoothK: 0, primitives: [
    { kind: 'box', center: [0, 0, 0.28], halfExtents: [0.38, 0.22, 0.18] },
    { kind: 'cylinder', start: [-0.5, 0.04, 0.28], end: [0.5, 0.04, 0.28], radius: 0.07, mode: 'subtract' }
  ] } },
  { op: 'add_primitive', args: { kind: 'cylinder', name: 'Axle', location: [0.18, 0.04, 0.28], rotation: [0, Math.PI / 2, 0], scale: [0.06, 0.06, 0.42] } },
  { op: 'analyze_topology', args: { name: 'Housing' } },
  { op: 'measure_geometry', args: {} },
  { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -1, 4] } },
  { op: 'render_views', args: { views: ['front', 'side'], width: 320, height: 240 } },
  { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const housingTopo = receipt(mechanicalBuilt, 'analyze_topology');
const pairs = receipt(mechanicalBuilt, 'measure_geometry')?.pairs
  ?? mechanicalBuilt.result?.observation?.geometryMeasurements?.pairs
  ?? [];
report.cases.push({
  id: 'offset_housing',
  geometry: { closed: housingTopo?.closed === true, components: housingTopo?.components ?? null, vertices: housingTopo?.vertices ?? null },
  meshing: meshing(mechanicalBuilt),
  functional: { axleHousing: pairs.find(row => [row.a, row.b].includes('Axle') && [row.a, row.b].includes('Housing')) ?? null },
  topology: { nonManifoldEdges: housingTopo?.nonManifoldEdges ?? null },
  renders: await saveArtifacts('offset-housing', mechanical.workspace, mechanicalBuilt),
  export: await measureExport(mechanical.workspace, createLocalBlenderRunner({ workspace: mechanical.workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') })),
  ...mechanical.metrics()
});

const repair = await session('local-repair');
await repair.run([
  { op: 'add_mesh', args: { name: 'Panel', vertices: [[0, 0, 0], [0.6, 0, 0], [0.6, 0.4, 0], [0, 0.4, 0], [0.1, 0.1, 0.2]], faces: [[0, 1, 2], [0, 2, 3]] } },
  { op: 'add_primitive', args: { kind: 'cube', name: 'Keeper', location: [1.2, 0, 0.2], scale: [0.15, 0.15, 0.15] } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const beforeRepair = await repair.run([{ op: 'analyze_topology', args: { name: 'Panel' } }, { op: 'inspect', args: {} }]);
const repaired = await repair.run([
  { op: 'repair_mesh', args: { name: 'Panel', fillHoles: true } },
  { op: 'analyze_topology', args: { name: 'Panel' } },
  { op: 'analyze_topology', args: { name: 'Keeper' } },
  { op: 'render_views', args: { views: ['front', 'three-quarter'], width: 320, height: 240 } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const keeperBefore = beforeRepair.result?.observation?.objects?.find(item => item.name === 'Keeper');
const keeperAfter = repaired.result?.observation?.objects?.find(item => item.name === 'Keeper');
report.cases.push({
  id: 'local_repair',
  before: receipt(beforeRepair, 'analyze_topology'),
  after: receipt(repaired, 'analyze_topology'),
  unrelatedPreserved: keeperBefore?.meshIdentity && keeperBefore.meshIdentity === keeperAfter?.meshIdentity,
  renders: await saveArtifacts('local-repair', repair.workspace, repaired),
  ...repair.metrics()
});

const material = await session('baked-surface');
const materialBuilt = await material.run([
  { op: 'add_sdf_mesh', args: { name: 'Shell', resolution: 22, smoothK: 0.08, primitives: [
    { kind: 'ellipsoid', center: [0, 0, 0.4], radii: [0.36, 0.28, 0.22] }
  ] } },
  { op: 'apply_surface_material', args: { object: 'Shell', style: 'weathered_metal', color: [0.42, 0.4, 0.38], bake: true } },
  { op: 'render_views', args: { views: ['front', 'material'], width: 320, height: 240 } },
  { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const baked = receipt(materialBuilt, 'apply_surface_material');
const exported = await measureExport(material.workspace, createLocalBlenderRunner({ workspace: material.workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') }));
const reimported = await material.run([
  { op: 'import_mesh', args: { path: 'assets/application/export.glb' } }
]);
report.cases.push({
  id: 'baked_surface',
  material: { baked: baked?.bake?.baked === true, bakeReason: baked?.bake?.reason ?? null },
  export: exported,
  reimport: { status: reimported.status, imported: receipt(reimported, 'import_mesh')?.imported ?? [] },
  renders: await saveArtifacts('baked-surface', material.workspace, materialBuilt),
  ...material.metrics()
});

const simplify = await session('simplify-preserve');
const simplifyBuilt = await simplify.run([
  { op: 'add_sdf_mesh', args: { name: 'Form', resolution: 28, smoothK: 0.05, primitives: [
    { kind: 'sphere', center: [0, 0, 0.4], radius: 0.32 },
    { kind: 'capsule', start: [0.1, 0, 0.4], end: [0.55, 0.08, 0.62], radius: 0.08 }
  ] } },
  { op: 'analyze_topology', args: { name: 'Form' } },
  { op: 'simplify_mesh', args: { name: 'Form', ratio: 0.45, maxDeviation: 0.08 } },
  { op: 'analyze_topology', args: { name: 'Form' } },
  { op: 'render_views', args: { views: ['front', 'three-quarter'], width: 320, height: 240 } },
  { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const simplifyReceipts = (simplifyBuilt.result?.receipts ?? []).filter(item => item.op === 'analyze_topology').map(item => item.output);
report.cases.push({
  id: 'simplify_preserve',
  meshing: meshing(simplifyBuilt),
  before: simplifyReceipts[0] ?? null,
  simplify: receipt(simplifyBuilt, 'simplify_mesh'),
  after: simplifyReceipts[1] ?? null,
  renders: await saveArtifacts('simplify-preserve', simplify.workspace, simplifyBuilt),
  export: await measureExport(simplify.workspace, createLocalBlenderRunner({ workspace: simplify.workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') })),
  ...simplify.metrics()
});

const branching = await session('branching-form');
const branchingBuilt = await branching.run([
  { op: 'add_sdf_mesh', args: { name: 'Branch', resolution: 24, smoothK: 0.04, primitives: [
    { kind: 'ellipsoid', center: [0, 0, 0.45], radii: [0.28, 0.22, 0.2] },
    { kind: 'polyline', points: [[0.15, 0, 0.5], [0.45, 0.12, 0.7], [0.62, 0.05, 0.98]], radii: [0.08, 0.045, 0.02] },
    { kind: 'capsule', start: [-0.15, -0.05, 0.45], end: [-0.6, -0.25, 0.62], radius: 0.018 },
    { kind: 'torus', center: [0, 0, 0.45], majorRadius: 0.34, minorRadius: 0.025 }
  ] } },
  { op: 'edit_sdf_mesh', args: { name: 'Branch', primitives: [
    { kind: 'sphere', center: [0, -0.22, 0.48], radius: 0.09, mode: 'subtract' }
  ] } },
  { op: 'analyze_topology', args: { name: 'Branch' } },
  { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [2, -1, 4] } },
  { op: 'render_views', args: { views: ['front', 'three-quarter'], width: 320, height: 240 } },
  { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
  { op: 'save_blend', args: { path: 'assets/application/scene.blend' } }
]);
const branchTopo = receipt(branchingBuilt, 'analyze_topology');
const branchEdit = receipt(branchingBuilt, 'edit_sdf_mesh');
report.cases.push({
  id: 'branching_form',
  geometry: { closed: branchTopo?.closed === true, components: branchTopo?.components ?? null, vertices: branchTopo?.vertices ?? null },
  topology: { nonManifoldEdges: branchTopo?.nonManifoldEdges ?? null, boundaryEdges: branchTopo?.boundaryEdges ?? null },
  meshing: meshing(branchingBuilt),
  edit: branchEdit ? { primitives: branchEdit.primitives, meshingResolution: branchEdit.meshingResolution, deviation: branchEdit.deviation ?? null } : null,
  renders: await saveArtifacts('branching-form', branching.workspace, branchingBuilt),
  export: await measureExport(branching.workspace, createLocalBlenderRunner({ workspace: branching.workspace, scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py') })),
  ...branching.metrics()
});

report.status = report.cases.length === 6 ? 'measured' : 'failed';
report.receiptSha256 = digest(JSON.stringify(report));
await writeFile(path.join(artifactDir, 'receipt.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.status === 'failed') process.exitCode = 1;
