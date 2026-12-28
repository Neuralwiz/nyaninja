/**
 * Deterministic real-Blender construction acceptance through the existing
 * application tools. Zero paid model calls. Not an autonomous xAI trial.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { compileConstructionOperations, compilePrimitiveConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import { decodeRaster, encodePng } from '../src/core/game-asset-raster-tools.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { compareVisualCandidates } from '../src/core/creative-visual-observation.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/autonomous-construction';
const TREE = 'Bygg ett originaldesignat gående träd med fyra sammanhängande rotben, tre lyktor upphängda i kedjor, naturlig förgrening, avancerat barkmaterial och en tydlig fantasysilhuett. Skapa och rendera modellen och verifiera att alla geometriska krav uppfylls.';
const GANTRY = 'Build an original articulated multi-legged mechanical gantry: a steel deck, four support legs that must reach the ground, two hanging payloads suspended on chains under the arch, the payloads must not intersect the arch, and all parts must stay connected. Render and verify.';
const GOTHIC = 'Bygg en 3D-modell av ett gotiskt fyrbent stensvalv med två hängande rökelsekar i tunna smideskedjor under valvet och ett glödande runaltare centrerat i mitten på marken. Alla fyra stenspelare ska stå stadigt på marken och smälta ihop i ett sammanhängande gotiskt valv. Rökelsekaren och kedjorna ska hänga fritt utan att skära in i stensvalvet eller altaret, och runaltaret ska stå tydligt centrerat under valvet. Skapa modellen, rendera tydliga bilder av resultatet och verifiera att alla geometriska krav uppfylls.';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function copyIfPresent(from, to) {
  try {
    await copyFile(from, to);
    return true;
  } catch {
    return false;
  }
}

async function writeSideBySide(leftPath, rightPath, outPath) {
  const left = await decodeRaster(await readFile(leftPath));
  const right = await decodeRaster(await readFile(rightPath));
  const width = left.width + right.width;
  const height = Math.max(left.height, right.height);
  const data = new Uint8ClampedArray(width * height * 4);
  const blit = (image, offsetX) => {
    for (let y = 0; y < image.height; y += 1) {
      for (let x = 0; x < image.width; x += 1) {
        const src = (y * image.width + x) * 4;
        const dst = (y * width + offsetX + x) * 4;
        data[dst] = image.data[src];
        data[dst + 1] = image.data[src + 1];
        data[dst + 2] = image.data[src + 2];
        data[dst + 3] = image.data[src + 3];
      }
    }
  };
  blit(left, 0);
  blit(right, left.width);
  await writeFile(outPath, await encodePng({ width, height, data }));
}

async function renderPrimitiveBaseline(id, brief) {
  const workspace = path.join(repoRoot, 'artifacts/autonomous-construction', id + '-before');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const compiled = compilePrimitiveConstructionOperations({ requirements: brief });
  const constructed = await localBlender.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      ...compiled.operations.filter(item => item.op !== 'inspect'),
      { op: 'add_camera', args: { name: 'Camera', location: [4.2, -4.2, 2.2], lookAt: [0, 0, 1.05] } },
      { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [3.4, -2.6, 3.8], energy: 1600 } },
      { op: 'render_views', args: { views: ['hero'], width: 384, height: 384, samples: 8 } },
      { op: 'inspect', args: {} }
    ]
  });
  if (constructed.status !== 'ok') throw new Error('BASELINE_RENDER_FAILED:' + id);
  return path.join(workspace, 'assets/application/renders/hero.png');
}

async function runBrief(id, brief) {
  const workspace = path.join(repoRoot, 'artifacts/autonomous-construction', id);
  const out = path.join(artifactDir, id);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  await mkdir(out, { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender,
    projectId: 'autonomous-construction',
    missionRequirements: brief
  }).map(tool => [tool.name, tool]));

  const discovered = await tools.application_discover.execute({});
  if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
    throw new Error('BLENDER_UNAVAILABLE');
  }
  const structure = deriveCreativeGeometryStructure(brief);
  const method = selectCreativeConstructionMethod({ requirements: brief, blenderAvailable: true });
  const compiled = compileConstructionOperations({
    requirements: brief,
    algorithms: method.geometryAlgorithms?.parts ?? []
  });
  if (compiled.recipeUsed !== false) throw new Error('RECIPE_USED');
  if (discovered.blenderOperationCatalog?.operationNames?.includes('add_loft') !== true) {
    throw new Error('BLENDER_CATALOG_INCOMPLETE');
  }
  const compiledOps = (compiled.batches ?? [compiled.operations]).flat();
  if (!compiledOps.some(item => item.op === 'build_skeleton')) throw new Error('SKELETON_OPERATOR_MISSING');

  const constructed = await tools.application_invoke.execute({
    applicationId: 'blender',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      { op: 'add_primitive', args: { kind: 'cylinder', name: 'Body', location: [0, 0, 0.8], scale: [0.28, 0.28, 0.8] } },
      { op: 'add_primitive', args: { kind: 'ico_sphere', name: 'Crown', location: [0, 0, 1.7], scale: [0.62, 0.62, 0.48] } },
      { op: 'add_material', args: { name: 'Surface', object: 'Body', color: [0.4, 0.32, 0.24], roughness: 0.6 } },
      { op: 'add_camera', args: { name: 'Camera', location: [3.4, -3.4, 2.0], lookAt: [0, 0, 0.9] } },
      { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.8, -2.2, 3.2], energy: 1200 } },
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
    ]
  });
  if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 800));

  const observed = await tools.application_observe.execute({});
  const visual = await tools.application_visual_observe.execute({
    views: ['hero', 'three-quarter', 'ground', 'closeup']
  });
  if (visual.status !== 'ok' && visual.status !== 'measured') {
    throw new Error('VISUAL_OBSERVE_FAILED:' + JSON.stringify(visual).slice(0, 500));
  }

  const beforeDefects = visual.visual?.defects ?? [];
  const beforeHero = (visual.renders ?? []).find(item => item.view === 'hero') ?? null;
  const repairOps = (visual.repair?.operations ?? [])
    .filter(item => item?.op && item.op !== 'unify_manifold' && item.op !== 'transform' && item.op !== 'add_curve')
    .slice(0, 4);
  let keptRepair = false;
  let afterVisual = visual;
  if (repairOps.length) {
    const repaired = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: repairOps
    });
    if (repaired.status === 'ok') {
      afterVisual = await tools.application_visual_observe.execute({
        views: ['hero', 'three-quarter', 'ground', 'closeup']
      });
      const comparison = compareVisualCandidates({
        baseline: visual.visual,
        candidate: afterVisual.visual
      });
      const beforeNames = (observed.observation?.objects ?? [])
        .filter(item => item.type === 'MESH')
        .map(item => item.name);
      const afterNames = (afterVisual.observation?.objects ?? [])
        .filter(item => item.type === 'MESH')
        .map(item => item.name);
      const preserved = beforeNames.every(name => afterNames.includes(name));
      const unexpected = afterNames.filter(name => !beforeNames.includes(name));
      keptRepair = comparison.improved === true
        && preserved
        && unexpected.length === 0
        && (comparison.facetScoreDelta ?? 0) <= 0.02;
      if (!keptRepair) {
        await tools.application_invoke.execute({
          applicationId: 'blender',
          resetScene: true,
          operations: compiledOps
        });
        afterVisual = visual;
      }
    }
  }

  const exported = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
      { op: 'verify_structure', args: compiledOps.find(item => item.op === 'verify_structure')?.args ?? { name: 'Body' } },
      { op: 'sample_motion', args: {} },
      { op: 'inspect', args: {} }
    ]
  });
  if (exported.status !== 'ok') throw new Error('EXPORT_FAILED:' + JSON.stringify(exported).slice(0, 500));

  const glbPath = path.join(workspace, 'assets/application/export.glb');
  const blendPath = path.join(workspace, 'assets/application/scene.blend');
  const glbBytes = await readFile(glbPath);
  const blendBytes = await readFile(blendPath);
  const doctor = inspectChatAssetGlb(glbBytes);
  const measured = await tools.application_observe.execute({});
  const motion = exported.receipts?.find(item => item.op === 'sample_motion')?.output
    ?? measured.observation?.motionMeasurement
    ?? null;
  const verification = verifyStructuralRequirements({
    requirements: brief,
    observation: {
      ...exported.observation,
      ...measured.observation,
      geometryMeasurements: measured.observation?.geometryMeasurements
        ?? exported.observation?.geometryMeasurements
        ?? observed.observation?.geometryMeasurements,
      motionMeasurement: measured.observation?.motionMeasurement ?? (motion ? {
        status: motion.status === 'not_run' ? 'not_run' : 'measured',
        displaced: Array.isArray(motion.samples) && motion.samples.length >= 2,
        sampleCount: Array.isArray(motion.samples) ? motion.samples.length : 0,
        samples: motion.samples ?? [],
        sceneDigest: motion.sceneDigest ?? exported.observation?.sceneDigest ?? null
      } : null)
    },
    glbSha256: sha256(glbBytes)
  });
  if (verification.status !== 'passed') {
    throw new Error('STRUCTURE_VERIFICATION_FAILED:' + id + ':' + JSON.stringify({
      status: verification.status,
      missing: verification.missing,
      failedRelations: verification.failedRelations
    }).slice(0, 800));
  }

  await copyIfPresent(blendPath, path.join(out, 'scene.blend'));
  await copyIfPresent(glbPath, path.join(out, 'export.glb'));
  for (const view of ['hero', 'three-quarter', 'ground', 'closeup']) {
    const renderPath = path.join(workspace, 'assets/application/renders', view + '.png');
    const png = await readFile(renderPath);
    if (!png.length) throw new Error('EMPTY_RENDER:' + id + ':' + view);
    await copyIfPresent(renderPath, path.join(out, view + '.png'));
  }
  const comparisonDir = path.join(artifactDir, 'comparison');
  await mkdir(comparisonDir, { recursive: true });
  await copyIfPresent(path.join(out, 'hero.png'), path.join(comparisonDir, id + '-hero.png'));
  const baselineHero = await renderPrimitiveBaseline(id, brief);
  await copyIfPresent(baselineHero, path.join(comparisonDir, id + '-before-hero.png'));
  await writeSideBySide(baselineHero, path.join(out, 'hero.png'), path.join(comparisonDir, id + '-before-after.png'));

  const metrics = {
    id,
    brief,
    blenderVersion: constructed.observation ? constructed : null,
    discoveredOperations: discovered.blenderOperationCatalog?.operationNames ?? [],
    method: method.method,
    recipeUsed: false,
    structure,
    compiledOps: compiledOps.map(item => item.op),
    verification,
    doctor,
    visualDefectsBefore: beforeDefects,
    visualDefectsAfter: afterVisual.visual?.defects ?? [],
    keptRepair,
    blendSha256: sha256(blendBytes),
    glbSha256: sha256(glbBytes),
    renders: (afterVisual.renders ?? visual.renders ?? []).map(item => ({
      view: item.view,
      sha256: item.sha256,
      camera: item.camera ?? null
    })),
    visualQuality: 'not_run',
    autonomousXai: 'not_run'
  };
  await writeFile(path.join(out, 'metrics.json'), JSON.stringify(metrics, null, 2));
  return metrics;
}

await mkdir(artifactDir, { recursive: true });
const results = [];
for (const [id, brief] of [['walking-tree', TREE], ['mechanical-gantry', GANTRY], ['gothic-vault', GOTHIC]]) {
  results.push(await runBrief(id, brief));
}
const summary = {
  schema: 'nyaninja/autonomous-construction-acceptance/v1',
  paidModelCalls: 0,
  autonomousXai: 'not_run',
  visualQuality: 'not_run',
  results: results.map(item => ({
    id: item.id,
    method: item.method,
    verification: item.verification?.status ?? 'not_run',
    glbSha256: item.glbSha256,
    blendSha256: item.blendSha256,
    keptRepair: item.keptRepair
  }))
};
await writeFile(path.join(artifactDir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
