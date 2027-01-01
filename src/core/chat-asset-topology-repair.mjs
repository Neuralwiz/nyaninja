/**
 * Drop zero-area and repeated-index triangles from a compiled GLB.
 * A repair never invents vertices. If nothing valid remains, the input is rejected.
 */
import { readGlb, readAccessor, appendAccessor, writeGlb } from '../../demo/studio/asset3d/asset-gltf-core.js';

const DEGENERATE_AREA = 1e-12;

function triangleArea(positions, a, b, c) {
  const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
  const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
  const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
  const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return Math.hypot(nx, ny, nz) * 0.5;
}

export function repairDegenerateGlb(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const parsed = readGlb(input);
  const state = { doc: structuredClone(parsed.doc), bin: parsed.bin.slice() };
  let removed = 0;
  let kept = 0;
  for (const mesh of state.doc.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      if (primitive.attributes?.POSITION === undefined) continue;
      const positions = readAccessor(state.doc, state.bin, primitive.attributes.POSITION);
      const vertexCount = positions.length / 3;
      const source = primitive.indices === undefined
        ? Uint32Array.from({ length: vertexCount }, (_, index) => index)
        : readAccessor(state.doc, state.bin, primitive.indices);
      const next = [];
      for (let i = 0; i + 2 < source.length; i += 3) {
        const a = source[i], b = source[i + 1], c = source[i + 2];
        if (a === b || b === c || a === c || a >= vertexCount || b >= vertexCount || c >= vertexCount ||
            triangleArea(positions, a, b, c) <= DEGENERATE_AREA) {
          removed += 1;
          continue;
        }
        next.push(a, b, c);
        kept += 1;
      }
      if (!next.length) return { repaired: false, reason: 'TOPOLOGY_DEGENERATE', removed, kept: 0, bytes: input };
      if (removed > 0 || primitive.indices === undefined) {
        const typed = vertexCount > 65535 ? Uint32Array.from(next) : Uint16Array.from(next);
        primitive.indices = appendAccessor(state, typed, 'SCALAR', vertexCount > 65535 ? 5125 : 5123, typed.length);
      }
    }
  }
  if (removed === 0) return { repaired: false, reason: null, removed: 0, kept, bytes: input };
  if (kept === 0) return { repaired: false, reason: 'TOPOLOGY_DEGENERATE', removed, kept: 0, bytes: input };
  return { repaired: true, reason: null, removed, kept, bytes: writeGlb(state.doc, state.bin) };
}
