// Fixture-driven /api/chat experiments that carry verified algorithm methods
// into real Blender constructions. The objects here are test subjects only.
import { localAssetBucket, localCoordinator, localExecution, localRepairSandbox, runFixtureChat } from './algorithm-chat-harness.mjs';

export const invoke = (operations, extra = {}) => ({ name: 'application_invoke', args: { applicationId: 'blender', operations, ...extra } });
export const observe = (views = ['front', 'hero']) => ({ name: 'application_visual_observe', args: { views } });
export const opResult = (output, name) => output?.operationResults?.find(item => item.op === name)?.output ?? null;
export const script = (name, methodIdentity, source, extra = {}) => ({
  op: 'run_isolated_script', args: { path: 'assets/application/scripts/' + name + '.py', methodIdentity, source, ...extra }
});
export const deliver = built => ({ name: 'chat_asset_import_engine_manifest', args: {
  manifestPath: built.delivery.manifestPath, manifestSha256: built.delivery.manifestSha256,
  sceneDigest: built.delivery.sceneDigest, blendSha256: built.delivery.blendSha256
} });
export const exportGlb = { op: 'export_glb', args: { path: 'assets/application/export.glb' } };

let ip = 160;
export async function chainContext({ budgetUsd = null } = {}) {
  const bucket = localAssetBucket();
  return { bucket, coordinator: localCoordinator({ bucket, budgetUsd }), execution: await localExecution({ blender: true }), sandbox: localRepairSandbox() };
}

/** Run fixture steps through /api/chat; each step receives the journaled output of the previous call. */
export async function driveChat(context, missionId, message, steps, { onStep = null, usage = null } = {}) {
  const results = [];
  const timings = [];
  const started = Date.now();
  const cpu = process.cpuUsage();
  const evaluationsBefore = context.sandbox.evaluations.length;
  const commandsBefore = context.execution.commands.length;
  let mark = started;
  let pending = null;
  const run = await runFixtureChat({
    ...context, missionId, message, usage, maxSteps: steps.length + 1, connectingIp: '198.51.100.' + (ip = ip >= 250 ? 160 : ip + 1),
    decide: async ({ step }) => {
      if (pending) {
        const rows = await context.coordinator.listJournalEntries({ prefix: 'run:' });
        const tools = rows.filter(row => row.missionId === missionId && row.kind === 'tool' && row.name === pending.name)
          .sort((a, b) => String(a.finishedAt).localeCompare(String(b.finishedAt)));
        const latest = tools.at(-1);
        const output = latest?.output ?? { status: latest?.status ?? 'missing', reason: latest?.reason ?? null };
        results.push(output);
        timings.push({ tool: pending.name, status: output.status ?? latest?.status ?? null, ms: Date.now() - mark });
        await onStep?.(pending, output);
        pending = null;
      }
      const next = steps[step - 1]?.(results.at(-1), results) ?? null;
      if (next) { pending = next; mark = Date.now(); }
      return next;
    }
  });
  const used = process.cpuUsage(cpu);
  return {
    run, results,
    metrics: {
      missionId, wallMs: Date.now() - started, modelRounds: run.modelCalls, toolCalls: timings.length,
      laboratoryEvaluations: context.sandbox.evaluations.length - evaluationsBefore,
      terminalCommands: context.execution.commands.length - commandsBefore,
      hostCpuMs: Math.round((used.user + used.system) / 1000),
      hostRssMb: Math.round(process.memoryUsage().rss / 1048576),
      contextChars: run.inputs.map(input => JSON.stringify(input).length),
      status: run.done?.status ?? null, reason: run.done?.reason ?? null, steps: timings
    }
  };
}

const num = (min, max) => ({ kind: 'number', min, max });
export const suite = (cases, expected, bad) => ({
  fixtures: cases.slice(0, 2).map((input, i) => ({ id: 'f' + i, input, expected: expected(input) })),
  holdout: [{ id: 'h', input: cases[2], expected: expected(cases[2]) }],
  negatives: [{ id: 'n', input: bad }]
});

// Cantilever rod under a tip load. Units: m, N, GPa, kg/m^3; outputs in mm, MPa, kg, N/m.
export const rodSource = [
  'import math',
  'def solve(d):',
  '    L, r, F, E, rho = (d.get(k) for k in ("length", "radius", "load", "modulus", "density"))',
  '    if any(not isinstance(v, (int, float)) or v <= 0 for v in (L, r, F, E, rho)):',
  '        raise ValueError("rod")',
  '    I = math.pi * r ** 4 / 4',
  '    k = 3 * E * 1e9 * I / L ** 3',
  '    return {"deflection": 1000 * F / k, "stress": F * L * r / I / 1e6, "mass": rho * math.pi * r * r * L, "stiffness": k}',
  ''
].join('\n');
export const wrongRodSource = rodSource.replace('math.pi * r ** 4 / 4', 'math.pi * r ** 3 / 4');
export const rodReference = 'export function solve(d) {\n  const I = Math.PI * d.radius ** 4 / 4;\n  const k = 3 * d.modulus * 1e9 * I / d.length ** 3;\n  return { deflection: 1000 * d.load / k, stress: d.load * d.length * d.radius / I / 1e6, mass: d.density * Math.PI * d.radius * d.radius * d.length, stiffness: k };\n}\n';
export function rod(d) {
  const I = Math.PI * d.radius ** 4 / 4;
  const k = 3 * d.modulus * 1e9 * I / d.length ** 3;
  return { deflection: 1000 * d.load / k, stress: d.load * d.length * d.radius / I / 1e6, mass: d.density * Math.PI * d.radius * d.radius * d.length, stiffness: k };
}
const steel = { modulus: 200, density: 7850 };
const aluminium = { modulus: 69, density: 2700 };
export const rodSuite = shift => suite([
  { length: 0.5 + shift, radius: 0.01, load: 20, ...steel },
  { length: 0.8 + shift, radius: 0.015, load: 50, ...aluminium },
  { length: 0.3 + shift, radius: 0.008, load: 10, ...steel }
], rod, { length: 0.5, radius: -0.01 - shift, load: 20, ...steel });
export const rodProperties = {
  generator: { length: num(0.2, 1.2), radius: num(0.005, 0.03), load: num(5, 100), modulus: num(60, 210), density: num(2000, 8000) },
  checks: [{ kind: 'varies', output: 'deflection' }, { kind: 'monotonic', output: 'deflection', fields: ['radius'], direction: 'decreasing' },
    { kind: 'bounded', output: 'stress', min: 0 }, { kind: 'deterministic', output: 'stiffness' }],
  samples: 5, edges: true
};

export const resonanceSource = [
  'import math',
  'def solve(d):',
  '    k, m, tip = d.get("stiffness"), d.get("mass"), d.get("tipMass")',
  '    if any(not isinstance(v, (int, float)) or v <= 0 for v in (k, m, tip)):',
  '        raise ValueError("resonance")',
  '    return {"frequency": math.sqrt(k / (tip + 0.2357 * m)) / (2 * math.pi)}',
  ''
].join('\n');
export const resonance = d => ({ frequency: Math.sqrt(d.stiffness / (d.tipMass + 0.2357 * d.mass)) / (2 * Math.PI) });
export const resonanceSuite = suite([
  { stiffness: 500, mass: 0.4, tipMass: 1 }, { stiffness: 2000, mass: 1.2, tipMass: 0.5 }, { stiffness: 120, mass: 0.2, tipMass: 2 }
], resonance, { stiffness: 0, mass: 1, tipMass: 1 });
export const resonanceProperties = {
  generator: { stiffness: num(50, 5000), mass: num(0.1, 3), tipMass: num(0.1, 5) },
  checks: [{ kind: 'varies', output: 'frequency' }, { kind: 'monotonic', output: 'frequency', fields: ['tipMass'], direction: 'decreasing' }],
  samples: 4
};
export const mast = d => {
  const base = rod(d);
  return { ...resonance({ ...base, tipMass: d.tipMass }), mass: base.mass, stress: base.stress };
};
export const mastSuite = shift => suite([
  { length: 1.0 + shift, radius: 0.02, load: 30, tipMass: 2, ...aluminium },
  { length: 0.7 + shift, radius: 0.012, load: 15, tipMass: 1, ...steel },
  { length: 0.9 + shift, radius: 0.018, load: 25, tipMass: 3, ...aluminium }
], mast, { length: 1, radius: 0.02, load: 30, tipMass: -1 - shift, ...aluminium });
export const mastProperties = {
  generator: { ...rodProperties.generator, tipMass: num(0.5, 4) },
  checks: [{ kind: 'varies', output: 'frequency' }, { kind: 'monotonic', output: 'frequency', fields: ['radius'], direction: 'increasing' },
    { kind: 'bounded', output: 'frequency', min: 0 }],
  samples: 4, edges: true
};

// A damped ripple profile used for a local surface edit.
export const rippleSource = [
  'import math',
  'def solve(d):',
  '    x, a, f, q = d.get("x"), d.get("amplitude"), d.get("frequency"), d.get("damping")',
  '    if any(not isinstance(v, (int, float)) for v in (x, a, f, q)) or x < 0 or f <= 0 or q < 0:',
  '        raise ValueError("ripple")',
  '    return {"offset": a * math.exp(-q * x) * math.cos(2 * math.pi * f * x)}',
  ''
].join('\n');
export const ripple = d => ({ offset: d.amplitude * Math.exp(-d.damping * d.x) * Math.cos(2 * Math.PI * d.frequency * d.x) });
export const rippleSuite = shift => suite([
  { x: 0.1 + shift, amplitude: 0.05, frequency: 4, damping: 1 },
  { x: 0.3 + shift, amplitude: 0.1, frequency: 2, damping: 0.5 },
  { x: 0.05 + shift, amplitude: 0.2, frequency: 3, damping: 2 }
], ripple, { x: -1 - shift, amplitude: 0.1, frequency: 2, damping: 1 });
export const rippleProperties = {
  generator: { x: num(0, 1), amplitude: num(0.01, 0.3), frequency: num(1, 6), damping: num(0, 3) },
  checks: [{ kind: 'varies', output: 'offset' }, { kind: 'bounded', output: 'offset', min: -0.3, max: 0.3 }],
  samples: 4, edges: true
};

export const stage = (target = [0, 0, 0.5]) => [
  { op: 'add_camera', args: { name: 'Camera', location: [target[0] + 2.4, target[1] - 2.4, target[2] + 1.2], lookAt: target } },
  { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [3, -2, 5] } }
];

export const armScript = [
  'm = solve(inputs)',
  'L, r = inputs["length"], inputs["radius"]',
  'obj = geom.build_tube_object("Arm", [(0, 0, 0.5), (L / 2, 0, 0.5), (L, 0, 0.5)], [r, r, r], radial_segments=24)',
  't = geom.analyze_topology(obj)',
  'result = {"metrics": m, "radius": r, "volume": t["signedVolume"], "closed": t["closed"]}',
  ''
].join('\n');

export const mastScript = [
  'import math',
  'm = solve(inputs)',
  'L, r = inputs["length"], inputs["radius"]',
  'obj = geom.build_tube_object("Mast", [(0, 0, 0), (0, 0, L / 2), (0, 0, L)], [r, r, r], radial_segments=24)',
  'arm = bpy.data.armatures.new("Rig")',
  'rig = bpy.data.objects.new("Rig", arm)',
  'bpy.context.scene.collection.objects.link(rig)',
  'bpy.context.view_layer.objects.active = rig',
  'bpy.ops.object.mode_set(mode="EDIT")',
  'bone = arm.edit_bones.new("Shaft")',
  'bone.head = (0, 0, 0)',
  'bone.tail = (0, 0, L)',
  'bpy.ops.object.mode_set(mode="OBJECT")',
  'fps = bpy.context.scene.render.fps',
  'period = fps / m["frequency"]',
  'slowdown = max(1, math.ceil(16 / period))',
  'frames = min(120, round(period * slowdown * 2))',
  'pose = rig.pose.bones["Shaft"]',
  'pose.rotation_mode = "XYZ"',
  'for f in range(0, frames + 1):',
  '    pose.rotation_euler = (0.08 * math.sin(2 * math.pi * m["frequency"] * f / (fps * slowdown)), 0, 0)',
  '    pose.keyframe_insert(data_path="rotation_euler", frame=f + 1)',
  'pose.rotation_euler = (0, 0, 0)',
  'result = {"metrics": m, "radius": r, "fps": fps, "frames": frames, "periodFrames": period, "slowdown": slowdown}',
  ''
].join('\n');

export const shellScript = [
  'import numpy as np',
  'def field(p):',
  '    q = p - np.array([0.0, 0.0, 0.6])',
  '    body = np.linalg.norm(q / np.array([1.0, 0.8, 0.7]), axis=1) - 0.6',
  '    lobe = np.linalg.norm(q - np.array([0.45, 0.1, 0.15]), axis=1) - 0.25',
  '    k = 0.15',
  '    h = np.clip(0.5 + 0.5 * (lobe - body) / k, 0, 1)',
  '    d = lobe * (1 - h) + body * h - k * h * (1 - h)',
  '    ridge = 0.012 * np.sin(18 * q[:, 0]) * np.sin(18 * q[:, 1])',
  '    return d + ridge',
  'obj = geom.build_field_mesh("Shell", field, (-0.8, -0.7, 0.0), (0.9, 0.7, 1.2), 32, tolerance=0.004, vectorized=True)',
  'for poly in obj.data.polygons:',
  '    poly.use_smooth = True',
  't = geom.analyze_topology(obj)',
  'result = {"vertices": t["vertices"], "closed": t["closed"], "components": t["components"]}',
  ''
].join('\n');

export const rippleScript = [
  'import numpy as np',
  'center = np.array([0.0, 0.0, 1.02])',
  'def transform(points, normals, weights):',
  '    dist = np.linalg.norm(points - center, axis=1)',
  '    lift = np.array([solve({**inputs, "x": float(v)})["offset"] for v in dist])',
  '    return points + normals * (lift * weights)[:, None]',
  'result = geom.edit_region(bpy.data.objects["Shell"], tuple(center), 0.35, transform)',
  ''
].join('\n');
