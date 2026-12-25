/**
 * Deterministic visual measurements of rendered Blender artifacts.
 * Independent multimodal assessment stays not_run unless a separate assessor ran.
 * Triangle count is never treated as visual quality.
 */
import { createHash } from 'node:crypto';
import { decodeRaster } from './game-asset-raster-tools.mjs';

export const CREATIVE_VISUAL_SCHEMA = 'nyaninja/creative-visual-observation/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function luma(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export async function measureRenderedView({
  bytes,
  view,
  sha256 = null,
  sceneDigest = null,
  camera = null,
  background = [10, 12, 16]
} = {}) {
  if (!bytes) {
    return Object.freeze({ view, status: 'not_run', reason: 'RENDER_BYTES_MISSING', visualQuality: 'not_run' });
  }
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = createHash('sha256').update(buffer).digest('hex');
  if (sha256 && sha256 !== digest) {
    return Object.freeze({ view, status: 'failed', reason: 'RENDER_HASH_MISMATCH', visualQuality: 'not_run' });
  }
  const image = await decodeRaster(buffer);
  const { width, height, data } = image;
  let subject = 0;
  let edge = 0;
  let minX = width, minY = height, maxX = 0, maxY = 0;
  let contrastSum = 0;
  const corners = [0, (width - 1) * 4, (height - 1) * width * 4, ((height * width) - 1) * 4];
  const bg = [0, 1, 2].map(channel => Math.round(corners.reduce((sum, index) => sum + data[index + channel], 0) / corners.length));
  if (background && background.length === 3 && bg.every((value, index) => Math.abs(value - background[index]) < 8)) {
    bg[0] = background[0]; bg[1] = background[1]; bg[2] = background[2];
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dr = Math.abs(data[i] - bg[0]);
      const dg = Math.abs(data[i + 1] - bg[1]);
      const db = Math.abs(data[i + 2] - bg[2]);
      const lit = luma(data[i], data[i + 1], data[i + 2]);
      contrastSum += lit;
      if (dr + dg + db > 36) {
        subject++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge++;
      }
    }
  }
  const pixels = width * height;
  const occupancy = subject / pixels;
  const cropped = edge > 0;
  const empty = occupancy < 0.01;
  const bbox = subject ? {
    x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1
  } : null;
  return Object.freeze({
    schema: 'nyaninja/creative-visual-view/v1',
    view: String(view ?? 'unknown').slice(0, 32),
    status: empty ? 'failed' : 'measured',
    sha256: digest,
    sceneDigest: SHA256.test(sceneDigest ?? '') ? sceneDigest : null,
    camera: isRecord(camera) ? camera : null,
    width,
    height,
    occupancy: Number(occupancy.toFixed(4)),
    cropped,
    empty,
    meanLuma: Number((contrastSum / pixels).toFixed(3)),
    subjectBounds: bbox,
    triangleCountUsedAsQuality: false,
    visualQuality: 'not_run',
    independentVisualAssessment: 'not_run'
  });
}

export async function observeCreativeVisuals({
  renders = [],
  sceneDigest = null,
  objects = [],
  readBytes
} = {}) {
  if (typeof readBytes !== 'function') {
    return Object.freeze({
      schema: CREATIVE_VISUAL_SCHEMA,
      status: 'not_run',
      reason: 'RENDER_READER_UNAVAILABLE',
      views: Object.freeze([]),
      visualQuality: 'not_run'
    });
  }
  const views = [];
  for (const render of Array.isArray(renders) ? renders.slice(0, 12) : []) {
    const bytes = await readBytes(render.path);
    views.push(await measureRenderedView({
      bytes,
      view: render.view,
      sha256: render.sha256,
      sceneDigest,
      camera: render.camera ?? null
    }));
  }
  const measured = views.filter(view => view.status === 'measured');
  const meshNames = (Array.isArray(objects) ? objects : []).filter(item => item?.type === 'MESH').map(item => item.name);
  const defects = [];
  const closeViews = new Set(['closeup', 'material']);
  for (const view of views) {
    if (view.empty) defects.push({ kind: 'empty_silhouette', view: view.view, objects: meshNames.slice(0, 8) });
    if (view.cropped && !closeViews.has(view.view)) {
      defects.push({ kind: 'cropped_presentation', view: view.view, objects: meshNames.slice(0, 8) });
    }
    if (view.status === 'measured' && view.occupancy < 0.04) {
      defects.push({ kind: 'weak_silhouette', view: view.view, occupancy: view.occupancy });
    }
    if (view.status === 'measured' && view.meanLuma < 8) {
      defects.push({ kind: 'underexposed_presentation', view: view.view });
    }
  }
  for (const mesh of (Array.isArray(objects) ? objects : []).filter(item => item?.type === 'MESH' && item.hide !== true)) {
    if (mesh.shadeSmooth === false && Number(mesh.polygons) > 0) {
      defects.push({ kind: 'faceted_surface', object: mesh.name, objects: [mesh.name] });
    }
  }
  return Object.freeze({
    schema: CREATIVE_VISUAL_SCHEMA,
    status: views.length ? (measured.length ? 'measured' : 'failed') : 'not_run',
    sceneDigest: SHA256.test(sceneDigest ?? '') ? sceneDigest : null,
    views: Object.freeze(views),
    defects: Object.freeze(defects.slice(0, 16)),
    visualQuality: 'not_run',
    independentVisualAssessment: 'not_run',
    generatorAttestation: false
  });
}

export function compareVisualCandidates({ baseline = null, candidate = null } = {}) {
  if (!baseline || !candidate || baseline.status !== 'measured' || candidate.status !== 'measured') {
    return Object.freeze({ status: 'not_run', reason: 'VISUAL_MEASUREMENT_INCOMPLETE', improved: null });
  }
  const shared = new Set((baseline.views ?? []).map(view => view.view).filter(view => (candidate.views ?? []).some(item => item.view === view)));
  const baseViews = (baseline.views ?? []).filter(view => shared.has(view.view));
  const candViews = (candidate.views ?? []).filter(view => shared.has(view.view));
  const baseOcc = average(baseViews.map(view => view.occupancy).filter(Number.isFinite));
  const candOcc = average(candViews.map(view => view.occupancy).filter(Number.isFinite));
  const baseDefects = (Array.isArray(baseline.defects) ? baseline.defects : []).filter(defect => !defect.view || shared.has(defect.view)).length;
  const candDefects = (Array.isArray(candidate.defects) ? candidate.defects : []).filter(defect => !defect.view || shared.has(defect.view)).length;
  return Object.freeze({
    status: 'measured',
    baselineDefects: baseDefects,
    candidateDefects: candDefects,
    occupancyDelta: Number((candOcc - baseOcc).toFixed(4)),
    improved: candDefects < baseDefects,
    visualQuality: 'not_run',
    independentVisualAssessment: 'not_run'
  });
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
