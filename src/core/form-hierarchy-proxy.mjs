/**
 * Cheap form-hierarchy screening from SDF primitives.
 * Volume is the analytic solid of each sweep. Silhouette share is the
 * depth-tested projected occupancy of that sweep. Neither step meshes.
 * Blender measure_form_hierarchy remains the verification measurement.
 */

const VIEWS = Object.freeze([
  Object.freeze([0, -1, 0.25]),
  Object.freeze([1, 0, 0.25]),
  Object.freeze([1, -1, 0.45])
]);

const round4 = value => Math.round(value * 10000) / 10000;
const round5 = value => Math.round(value * 100000) / 100000;

function hypot3(x, y, z) {
  return Math.hypot(x, y, z);
}

function normalize(vector) {
  const length = hypot3(vector[0], vector[1], vector[2]) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function catmullRom(points, t) {
  const n = points.length;
  if (n === 0) return [0, 0, 0];
  if (n === 1) return points[0].slice();
  if (n === 2) {
    const u = Math.max(0, Math.min(1, t));
    return [
      points[0][0] + (points[1][0] - points[0][0]) * u,
      points[0][1] + (points[1][1] - points[0][1]) * u,
      points[0][2] + (points[1][2] - points[0][2]) * u
    ];
  }
  const clamped = Math.max(0, Math.min(1, t));
  const segCount = n - 1;
  const scaled = clamped * segCount;
  const idx = Math.min(Math.floor(scaled), segCount - 1);
  const u = scaled - idx;
  const p0 = points[Math.max(0, idx - 1)];
  const p1 = points[idx];
  const p2 = points[Math.min(n - 1, idx + 1)];
  const p3 = points[Math.min(n - 1, idx + 2)];
  const u2 = u * u;
  const u3 = u2 * u;
  return [0, 1, 2].map(axis => 0.5 * (
    (2 * p1[axis])
    + (-p0[axis] + p2[axis]) * u
    + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * u2
    + (-p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis]) * u3
  ));
}

function scalarSpline(values, t) {
  if (!Array.isArray(values) || values.length === 0) return 0.1;
  if (values.length === 1) return Number(values[0]);
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (values.length - 1);
  const idx = Math.min(Math.floor(scaled), values.length - 2);
  const u = scaled - idx;
  const smooth = u * u * (3 - 2 * u);
  return Number(values[idx]) * (1 - smooth) + Number(values[idx + 1]) * smooth;
}

function series(values, fallback) {
  if (!Array.isArray(values) || values.length === 0) return [fallback];
  return values.map(Number);
}

function transportFrames(positions) {
  const tangents = positions.map((point, index) => {
    const previous = positions[Math.max(0, index - 1)];
    const next = positions[Math.min(positions.length - 1, index + 1)];
    return normalize(sub(next, previous));
  });
  let ref = [0, 0, 1];
  if (Math.abs(dot(tangents[0], ref)) > 0.92) ref = [1, 0, 0];
  const normals = [normalize(cross(tangents[0], ref))];
  const binormals = [normalize(cross(tangents[0], normals[0]))];
  for (let index = 1; index < positions.length; index += 1) {
    const axis = cross(tangents[index - 1], tangents[index]);
    let normal = normals[index - 1].slice();
    if (hypot3(axis[0], axis[1], axis[2]) >= 1e-7) {
      const unit = normalize(axis);
      const angle = Math.acos(Math.max(-1, Math.min(1, dot(tangents[index - 1], tangents[index]))));
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      normal = add(add(scale(normal, cosine), scale(cross(unit, normal), sine)), scale(unit, dot(unit, normal) * (1 - cosine)));
    }
    normal = normalize(sub(normal, scale(tangents[index], dot(normal, tangents[index]))));
    normals.push(normal);
    binormals.push(normalize(cross(tangents[index], normal)));
  }
  return { tangents, normals, binormals };
}

function sampleSweep(spec, samples = 16) {
  const points = (spec.points ?? []).map(point => point.map(Number));
  if (points.length < 2) return [];
  const count = Math.max(8, Math.min(32, samples));
  const positions = Array.from({ length: count }, (_, index) => catmullRom(points, index / (count - 1)));
  const frames = transportFrames(positions);
  const radii = series(spec.radii, 0.08);
  const eccentricities = series(spec.eccentricities, 1);
  const profiles = series(spec.profiles, 2);
  const twists = series(spec.twists, 0);
  const ribs = Number(spec.ribs) || 0;
  const ribAmp = Number(spec.ribAmp) || 0;
  return positions.map((position, index) => {
    const t = index / (count - 1);
    let radius = Math.max(0.004, scalarSpline(radii, t));
    if (ribs > 0 && ribAmp > 0) radius *= 1 + ribAmp * Math.sin(ribs * 2 * Math.PI * t);
    const twist = scalarSpline(twists, t);
    const cosine = Math.cos(twist);
    const sine = Math.sin(twist);
    return {
      position,
      tangent: frames.tangents[index],
      normal: normalize(add(scale(frames.normals[index], cosine), scale(frames.binormals[index], sine))),
      binormal: normalize(add(scale(frames.binormals[index], cosine), scale(frames.normals[index], -sine))),
      radius: Math.max(0.004, radius),
      eccentricity: Math.max(0.35, scalarSpline(eccentricities, t)),
      profile: Math.max(1.4, scalarSpline(profiles, t))
    };
  });
}

function sectionArea(sample) {
  const radius = sample.radius;
  const eccentricity = sample.eccentricity;
  const profile = sample.profile;
  if (Math.abs(profile - 2) < 1e-6) return Math.PI * radius * radius * eccentricity;
  const steps = 32;
  let area = 0;
  for (let index = 0; index < steps; index += 1) {
    const angle = (index / steps) * Math.PI * 2;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const radial = 1 / ((Math.abs(cosine) ** profile + Math.abs(sine) ** profile) ** (1 / profile));
    const rx = radius * eccentricity * radial;
    const ry = radius * radial;
    area += 0.5 * rx * ry * (2 * Math.PI / steps);
  }
  return area;
}

function sweepVolume(spec) {
  const sampled = sampleSweep(spec, spec.ribs ? 24 : 16);
  if (sampled.length < 2) return 0;
  let volume = 0;
  for (let index = 0; index < sampled.length - 1; index += 1) {
    const length = hypot3(...sub(sampled[index + 1].position, sampled[index].position));
    volume += 0.5 * (sectionArea(sampled[index]) + sectionArea(sampled[index + 1])) * length;
  }
  const ends = [sampled[0], sampled[sampled.length - 1]];
  for (const sample of ends) volume += 0.5 * sectionArea(sample) * sample.radius;
  return volume;
}

function surfacePoints(spec) {
  const sampled = sampleSweep(spec, spec.ribs ? 24 : 20);
  const points = [];
  for (const sample of sampled) {
    for (let step = 0; step < 12; step += 1) {
      const angle = (step / 12) * Math.PI * 2;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const radial = 1 / ((Math.abs(cosine) ** sample.profile + Math.abs(sine) ** sample.profile) ** (1 / sample.profile));
      points.push({
        point: add(sample.position, add(
          scale(sample.normal, cosine * sample.radius * sample.eccentricity * radial),
          scale(sample.binormal, sine * sample.radius * radial)
        )),
        radius: sample.radius * Math.max(1, sample.eccentricity)
      });
    }
  }
  return points;
}

function viewBasis(view) {
  const direction = normalize(view);
  let right = cross(direction, [0, 0, 1]);
  if (hypot3(right[0], right[1], right[2]) < 1e-6) right = [1, 0, 0];
  right = normalize(right);
  return { direction, right, up: normalize(cross(right, direction)) };
}

export function estimateFormHierarchy(primitives = []) {
  const started = Date.now();
  const sweeps = (Array.isArray(primitives) ? primitives : []).filter(spec => spec?.kind === 'sweep' && spec?.name);
  if (sweeps.length < 2) {
    return { status: 'not_run', reason: 'HIERARCHY_PARTS_MISSING', proxy: true };
  }
  const volumes = sweeps.map(spec => ({
    name: spec.name,
    volume: round5(sweepVolume(spec))
  })).sort((left, right) => right.volume - left.volume);
  const primary = volumes[0];
  if (!(primary.volume > 0)) {
    return { status: 'not_run', reason: 'HIERARCHY_VOLUME_MISSING', parts: volumes, proxy: true };
  }
  const secondary = volumes.slice(1);
  const owned = sweeps.map(spec => ({ name: spec.name, samples: surfacePoints(spec) }));
  const silhouette = VIEWS.map(view => {
    const basis = viewBasis(view);
    const projected = owned.flatMap(item => item.samples.map(sample => {
      const u = dot(sample.point, basis.right);
      const v = dot(sample.point, basis.up);
      return { u, v, depth: dot(sample.point, basis.direction), name: item.name, radius: sample.radius };
    }));
    const umin = Math.min(...projected.map(item => item.u - item.radius));
    const vmin = Math.min(...projected.map(item => item.v - item.radius));
    const umax = Math.max(...projected.map(item => item.u + item.radius));
    const vmax = Math.max(...projected.map(item => item.v + item.radius));
    const width = Math.max(umax - umin, 1e-6);
    const height = Math.max(vmax - vmin, 1e-6);
    const cells = Array.from({ length: 64 * 64 }, () => null);
    for (const item of projected) {
      const radiusCells = Math.max(1, Math.ceil(item.radius / Math.max(width, height) * 63));
      const cu = (item.u - umin) / width * 63;
      const cv = (item.v - vmin) / height * 63;
      for (let iu = Math.max(0, Math.floor(cu - radiusCells)); iu <= Math.min(63, Math.ceil(cu + radiusCells)); iu += 1) {
        for (let iv = Math.max(0, Math.floor(cv - radiusCells)); iv <= Math.min(63, Math.ceil(cv + radiusCells)); iv += 1) {
          if ((iu - cu) ** 2 + (iv - cv) ** 2 > (radiusCells + 0.35) ** 2) continue;
          const index = iu * 64 + iv;
          const current = cells[index];
          if (!current || item.depth > current.depth) cells[index] = { name: item.name, depth: item.depth };
        }
      }
    }
    const counts = {};
    for (const cell of cells) {
      if (!cell) continue;
      counts[cell.name] = (counts[cell.name] ?? 0) + 1;
    }
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0) || 1;
    const shares = Object.fromEntries(Object.entries(counts).map(([name, count]) => [name, round4(count / total)]));
    return {
      primaryShare: shares[primary.name] ?? 0,
      largestSecondaryShare: Math.max(0, ...Object.entries(shares).filter(([name]) => name !== primary.name).map(([, share]) => share)),
      shares
    };
  });
  const minPrimarySilhouette = Math.min(...silhouette.map(item => item.primaryShare));
  const maxSecondarySilhouette = Math.max(...silhouette.map(item => item.largestSecondaryShare));
  const secondaryVolume = secondary.reduce((sum, item) => sum + item.volume, 0);
  const largestSecondaryVolume = secondary[0]?.volume ?? 0;
  return {
    status: 'measured',
    proxy: true,
    primary: primary.name,
    primaryVolume: primary.volume,
    secondaryVolume: round5(secondaryVolume),
    secondaryVolumeRatio: round4(secondaryVolume / primary.volume),
    largestSecondaryVolumeRatio: round4(largestSecondaryVolume / primary.volume),
    minPrimarySilhouette: round4(minPrimarySilhouette),
    maxSecondarySilhouette: round4(maxSecondarySilhouette),
    parts: volumes,
    views: silhouette,
    passed: primary.volume > largestSecondaryVolume && minPrimarySilhouette >= maxSecondarySilhouette,
    elapsedMs: Date.now() - started,
    visualQuality: 'not_run'
  };
}

export function compareHierarchyProxy(proxy, measured) {
  if (proxy?.status !== 'measured' || measured?.status !== 'measured') {
    return { status: 'not_run', reason: 'HIERARCHY_COMPARISON_UNMEASURED' };
  }
  return {
    status: 'measured',
    primaryMatch: proxy.primary === measured.primary,
    passedMatch: proxy.passed === measured.passed,
    secondaryVolumeRatioDelta: round4(proxy.secondaryVolumeRatio - measured.secondaryVolumeRatio),
    minPrimarySilhouetteDelta: round4(proxy.minPrimarySilhouette - measured.minPrimarySilhouette),
    maxSecondarySilhouetteDelta: round4(proxy.maxSecondarySilhouette - measured.maxSecondarySilhouette),
    proxy: {
      primary: proxy.primary,
      secondaryVolumeRatio: proxy.secondaryVolumeRatio,
      minPrimarySilhouette: proxy.minPrimarySilhouette,
      maxSecondarySilhouette: proxy.maxSecondarySilhouette,
      passed: proxy.passed
    },
    measured: {
      primary: measured.primary,
      secondaryVolumeRatio: measured.secondaryVolumeRatio,
      minPrimarySilhouette: measured.minPrimarySilhouette,
      maxSecondarySilhouette: measured.maxSecondarySilhouette,
      passed: measured.passed
    }
  };
}
