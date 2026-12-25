"""Inspect one stored GLB inside the existing CPU laboratory.
Writes a JSON report. Does not regenerate geometry or contact the network.
"""
import argparse
import hashlib
import json
import math
import struct
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_glb(path):
    data = path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        raise ValueError("GLB_INVALID")
    version, length = struct.unpack_from("<II", data, 4)
    if version != 2 or length != len(data):
        raise ValueError("GLB_HEADER_INVALID")
    offset = 12
    document = None
    binary = b""
    while offset + 8 <= len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset:offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:
            document = json.loads(chunk.decode("utf-8").rstrip("\x00").strip())
        elif chunk_type == 0x004E4942:
            binary = chunk
    if document is None:
        raise ValueError("GLB_JSON_MISSING")
    return data, document, binary


def accessor_values(document, binary, index, expected_type):
    accessor = document["accessors"][index]
    view = document["bufferViews"][accessor["bufferView"]]
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    count = accessor["count"]
    component = accessor["componentType"]
    kind = accessor["type"]
    if kind != expected_type:
        raise ValueError("GLB_ACCESSOR_TYPE_INVALID")
    width = {"SCALAR": 1, "VEC3": 3}[kind]
    fmt = {5126: "f", 5125: "I", 5123: "H", 5121: "B"}[component]
    size = struct.calcsize("<" + fmt)
    stride = view.get("byteStride") or (size * width)
    values = []
    for i in range(count):
        base = start + i * stride
        values.extend(struct.unpack_from("<" + fmt * width, binary, base))
    return values, count


def inspect(path):
    data, document, binary = read_glb(path)
    triangles = 0
    degenerate = 0
    invalid_index = False
    non_finite = False
    minimum = [math.inf, math.inf, math.inf]
    maximum = [-math.inf, -math.inf, -math.inf]
    for mesh in document.get("meshes") or []:
        for primitive in mesh.get("primitives") or []:
            position_index = (primitive.get("attributes") or {}).get("POSITION")
            if position_index is None:
                continue
            positions, vertex_count = accessor_values(document, binary, position_index, "VEC3")
            for i in range(0, len(positions), 3):
                x, y, z = positions[i:i + 3]
                if not all(math.isfinite(v) for v in (x, y, z)):
                    non_finite = True
                minimum = [min(minimum[0], x), min(minimum[1], y), min(minimum[2], z)]
                maximum = [max(maximum[0], x), max(maximum[1], y), max(maximum[2], z)]
            if "indices" in primitive:
                indices, index_count = accessor_values(document, binary, primitive["indices"], "SCALAR")
                for index in indices:
                    if not isinstance(index, int) or index < 0 or index >= vertex_count:
                        invalid_index = True
                for i in range(0, index_count - 2, 3):
                    triangles += 1
                    a, b, c = (indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3)
                    ab = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]]
                    ac = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]]
                    nx = ab[1] * ac[2] - ab[2] * ac[1]
                    ny = ab[2] * ac[0] - ab[0] * ac[2]
                    nz = ab[0] * ac[1] - ab[1] * ac[0]
                    if math.hypot(nx, ny, nz) / 2 <= 1e-12:
                        degenerate += 1
            else:
                triangles += vertex_count // 3
    size = None if minimum[0] == math.inf else [maximum[i] - minimum[i] for i in range(3)]
    return {
        "schema": "nyaninja/laboratory-mesh-inspect/v1",
        "sha256": digest(data),
        "bytes": len(data),
        "meshes": len(document.get("meshes") or []),
        "materials": len(document.get("materials") or []),
        "textures": len(document.get("textures") or []),
        "images": len(document.get("images") or []),
        "skins": len(document.get("skins") or []),
        "animations": len(document.get("animations") or []),
        "triangles": triangles,
        "degenerateTriangles": degenerate,
        "invalidIndex": invalid_index,
        "nonFinite": non_finite,
        "bounds": None if size is None else {"min": minimum, "max": maximum, "size": size},
        "status": "failed" if invalid_index or non_finite or triangles < 1 else "passed"
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--glb", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    report = inspect(args.glb)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
