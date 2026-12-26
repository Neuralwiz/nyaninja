import test from 'node:test';
import assert from 'node:assert/strict';
import { creatureGraphFromBrief, validateCreatureGraph } from '../src/core/creature-graph.mjs';
import { buildAsset, exportGlb } from '../src/assets/factory/asset-factory-core.js';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';
import { readGlb, readAccessor, writeGlb } from '../demo/studio/asset3d/asset-gltf-core.js';

const BOSS = 'Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.';

function factoryBytes() {
  const graph = validateCreatureGraph(creatureGraphFromBrief(BOSS));
  return exportGlb(buildAsset(graph.recipe));
}

function mutate(bytes, edit) {
  const parsed = readGlb(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const doc = structuredClone(parsed.doc);
  const bin = parsed.bin.slice();
  edit(doc, bin);
  return writeGlb(doc, bin);
}

function accessorView(doc, bin, index) {
  const accessor = doc.accessors[index];
  const view = doc.bufferViews[accessor.bufferView];
  return { accessor, offset: (view.byteOffset || 0) + (accessor.byteOffset || 0) };
}

test('healthy factory GLB still passes Asset Doctor with quality warnings only', () => {
  const doctor = inspectChatAssetGlb(factoryBytes(), { category: 'boss' });
  assert.equal(doctor.status, 'passed');
  assert.equal(doctor.errors.length, 0);
  assert.equal(doctor.checks.normals, 'passed');
  assert.equal(doctor.checks.boneWeights, 'passed');
  assert.equal(doctor.checks.frozenAnimation, 'passed');
  assert.notEqual(doctor.checks.meshDeformation, 'failed');
});

test('injected topology, normal, UV, material, weight, animation and export defects are detected', () => {
  const healthy = factoryBytes();

  const degenerate = mutate(healthy, (doc, bin) => {
    const primitive = doc.meshes[0].primitives[0];
    const { offset } = accessorView(doc, bin, primitive.attributes.POSITION);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < 9; i++) view.setFloat32(offset + i * 4, 0, true);
  });
  assert.equal(inspectChatAssetGlb(degenerate, { profile: 'generic' }).errors.includes('TOPOLOGY_DEGENERATE'), true);

  const normals = mutate(healthy, (doc, bin) => {
    const primitive = doc.meshes[0].primitives[0];
    const { accessor, offset } = accessorView(doc, bin, primitive.attributes.NORMAL);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < accessor.count * 3; i++) view.setFloat32(offset + i * 4, 0, true);
  });
  assert.equal(inspectChatAssetGlb(normals, { profile: 'generic' }).errors.includes('NORMAL_INVALID'), true);

  const uvBroken = (() => {
    const parsed = readGlb(healthy);
    const doc = structuredClone(parsed.doc);
    let bin = parsed.bin.slice();
    const primitive = doc.meshes[0].primitives[0];
    const count = doc.accessors[primitive.attributes.POSITION].count;
    const values = new Float32Array(count * 2);
    values[0] = Number.NaN;
    const raw = new Uint8Array(values.buffer);
    const pad = (4 - (bin.byteLength % 4)) % 4;
    const next = new Uint8Array(bin.byteLength + pad + raw.byteLength);
    next.set(bin);
    next.set(raw, bin.byteLength + pad);
    bin = next;
    doc.bufferViews.push({ buffer: 0, byteOffset: parsed.bin.byteLength + pad, byteLength: raw.byteLength });
    doc.accessors.push({ bufferView: doc.bufferViews.length - 1, componentType: 5126, count, type: 'VEC2' });
    primitive.attributes.TEXCOORD_0 = doc.accessors.length - 1;
    return writeGlb(doc, bin);
  })();
  assert.equal(inspectChatAssetGlb(uvBroken, { profile: 'generic' }).errors.includes('UV_INVALID'), true);

  const material = mutate(healthy, doc => {
    doc.meshes[0].primitives[0].material = 99;
  });
  const materialDoctor = inspectChatAssetGlb(material, { profile: 'generic' });
  assert.equal(materialDoctor.errors.includes('MATERIAL_INDEX_INVALID') || materialDoctor.errors.includes('MATERIAL_EXPORT_INVALID'), true);

  const weights = mutate(healthy, (doc, bin) => {
    const primitive = doc.meshes[0].primitives[0];
    const { accessor, offset } = accessorView(doc, bin, primitive.attributes.WEIGHTS_0);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    for (let i = 0; i < accessor.count * 4; i++) view.setFloat32(offset + i * 4, 0, true);
  });
  assert.equal(inspectChatAssetGlb(weights, { profile: 'generic' }).errors.includes('WEIGHT_UNASSIGNED'), true);

  const frozen = mutate(healthy, (doc, bin) => {
    for (const animation of doc.animations) {
      for (const sampler of animation.samplers) {
        const output = readAccessor(doc, bin, sampler.output);
        const accessor = doc.accessors[sampler.output];
        const stride = output.length / accessor.count;
        const { offset } = accessorView(doc, bin, sampler.output);
        const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
        for (let key = 1; key < accessor.count; key++) {
          for (let k = 0; k < stride; k++) {
            view.setFloat32(offset + (key * stride + k) * 4, output[k], true);
          }
        }
      }
    }
  });
  assert.equal(inspectChatAssetGlb(frozen, { profile: 'generic' }).errors.includes('ANIMATION_FROZEN'), true);

  const undeformed = mutate(healthy, (doc, bin) => {
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const root = doc.skins[0].joints[0];
    for (const mesh of doc.meshes) {
      for (const primitive of mesh.primitives) {
        if (primitive.attributes.WEIGHTS_0 === undefined || primitive.attributes.JOINTS_0 === undefined) continue;
        const weightsAcc = doc.accessors[primitive.attributes.WEIGHTS_0];
        const weightView = accessorView(doc, bin, primitive.attributes.WEIGHTS_0);
        const jointView = accessorView(doc, bin, primitive.attributes.JOINTS_0);
        for (let v = 0; v < weightsAcc.count; v++) {
          view.setFloat32(weightView.offset + v * 16, 1, true);
          view.setFloat32(weightView.offset + v * 16 + 4, 0, true);
          view.setFloat32(weightView.offset + v * 16 + 8, 0, true);
          view.setFloat32(weightView.offset + v * 16 + 12, 0, true);
          view.setUint16(jointView.offset + v * 8, 0, true);
          view.setUint16(jointView.offset + v * 8 + 2, 0, true);
          view.setUint16(jointView.offset + v * 8 + 4, 0, true);
          view.setUint16(jointView.offset + v * 8 + 6, 0, true);
        }
      }
    }
    for (const animation of doc.animations) {
      for (const channel of animation.channels) {
        if (channel.target.node !== root) continue;
        const sampler = animation.samplers[channel.sampler];
        const output = readAccessor(doc, bin, sampler.output);
        const accessor = doc.accessors[sampler.output];
        const stride = output.length / accessor.count;
        const { offset } = accessorView(doc, bin, sampler.output);
        for (let key = 1; key < accessor.count; key++) {
          for (let k = 0; k < stride; k++) view.setFloat32(offset + (key * stride + k) * 4, output[k], true);
        }
      }
    }
  });
  assert.equal(inspectChatAssetGlb(undeformed, { profile: 'generic' }).errors.includes('MESH_DEFORMATION_FROZEN'), true);

  assert.equal(inspectChatAssetGlb(new Uint8Array([1, 2, 3, 4]), { profile: 'generic' }).status, 'failed');
});
