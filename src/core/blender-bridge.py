"""Typed Blender operations for the existing NyaNinja execution computer.
Run with: blender --background --factory-startup --python-exit-code 1 --python blender-bridge.py -- --request ... --result ...
This is not a second agent, not an MCP server, and not a creature generator.
Operations are explicit. Unknown or unsafe requests fail closed.
"""
import argparse
import bisect
import collections
import functools
import heapq
import itertools
import operator
import random
import statistics
import base64
import hashlib
import json
import math
import struct
import resource
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Vector
from mathutils.bvhtree import BVHTree

try:
    import numpy as numpy_module
except ImportError:
    numpy_module = None

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))
_WORKSPACE_LIB = Path("/workspace/assets/application")
if _WORKSPACE_LIB.is_dir() and str(_WORKSPACE_LIB) not in sys.path:
    sys.path.insert(0, str(_WORKSPACE_LIB))
import blender_geom_lib as geom


def action_fcurves(action):
    """Return animation curves for legacy Actions and Blender 5 layered Actions."""
    if action is None:
        return []
    legacy = getattr(action, "fcurves", None)
    if legacy is not None:
        return list(legacy)
    curves = []
    for layer in list(getattr(action, "layers", []) or []):
        for strip in list(getattr(layer, "strips", []) or []):
            bags = getattr(strip, "channelbags", None)
            if bags is None:
                bag = getattr(strip, "channelbag", None)
                bags = [bag] if bag is not None else []
            for bag in list(bags or []):
                curves.extend(list(getattr(bag, "fcurves", []) or []))
    return curves


MAX_OPS = 64
MAX_OBJECTS = 256
MAX_BONES = 96
MAX_RENDER_VIEWS = 12
MAX_SCRIPT_BYTES = 24000
BLOCKED_SCRIPT = (
    "import os", "import sys", "import subprocess", "import socket", "import urllib",
    "from os", "from sys", "from subprocess", "from socket", "import pathlib", "import shutil", "import ctypes",
    "from pathlib", "from shutil", "from ctypes", "__import__",
    "eval(", "exec(", "open(", "compile(", "breakpoint(",
)
PRIMITIVES = {
    "cube": "primitive_cube_add",
    "uv_sphere": "primitive_uv_sphere_add",
    "ico_sphere": "primitive_ico_sphere_add",
    "cylinder": "primitive_cylinder_add",
    "cone": "primitive_cone_add",
    "plane": "primitive_plane_add",
    "torus": "primitive_torus_add",
}


def digest_bytes(data):
    return hashlib.sha256(data).hexdigest()


def digest_path(path):
    hashed = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            hashed.update(chunk)
    return hashed.hexdigest()


def fail(code):
    raise ValueError(code)


def workspace_path(workspace, value, *, must_exist=False, suffix=None):
    if not isinstance(value, str) or not value or ".." in value or value.startswith("/"):
        fail("BLENDER_PATH_INVALID")
    path = (workspace / value).resolve()
    if not path.is_relative_to(workspace) or path == workspace:
        fail("BLENDER_PATH_INVALID")
    if suffix and path.suffix.lower() != suffix:
        fail("BLENDER_PATH_INVALID")
    if must_exist and not path.is_file():
        fail("BLENDER_FILE_MISSING")
    return path


def application_write_path(workspace, value, *, suffix=None):
    path = workspace_path(workspace, value, suffix=suffix)
    relative = path.relative_to(workspace).as_posix()
    if not relative.startswith("assets/application/"):
        fail("BLENDER_PATH_INVALID")
    return path


def vec3(value, fallback=(0.0, 0.0, 0.0)):
    if value is None:
        return Vector(fallback)
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        fail("BLENDER_VECTOR_INVALID")
    numbers = []
    for item in value:
        if not isinstance(item, (int, float)) or not math.isfinite(item):
            fail("BLENDER_VECTOR_INVALID")
        numbers.append(float(item))
    return Vector(numbers)


def rgb(value, fallback=(0.8, 0.8, 0.8)):
    color = vec3(value, fallback)
    return (max(0.0, min(1.0, color.x)), max(0.0, min(1.0, color.y)), max(0.0, min(1.0, color.z)), 1.0)


def object_by_name(name):
    if not isinstance(name, str) or not name or name not in bpy.data.objects:
        fail("BLENDER_OBJECT_MISSING")
    return bpy.data.objects[name]


def ensure_object_budget():
    if len(bpy.data.objects) > MAX_OBJECTS:
        fail("BLENDER_OBJECT_BUDGET")


def select_only(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def is_studio_stage_object(obj):
    name = getattr(obj, "name", "") or ""
    return name.startswith("NinjaStudio") or name in {"PreviewCamera", "PreviewSun"}


def mesh_bounds():
    points = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or is_studio_stage_object(obj):
            continue
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        return Vector((0.0, 0.0, 0.0)), 1.0
    minimum = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    maximum = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    center = (minimum + maximum) * 0.5
    radius = max((maximum - minimum).length * 0.5, 0.05)
    return center, radius


def look_at(camera, target):
    direction = target - camera.location
    camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def bounds_payload():
    center, radius = mesh_bounds()
    points = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or is_studio_stage_object(obj):
            continue
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        return {"center": [0.0, 0.0, 0.0], "width": 0.0, "depth": 0.0, "height": 0.0, "radius": radius}
    minimum = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    maximum = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    size = maximum - minimum
    return {
        "center": [round(center.x, 6), round(center.y, 6), round(center.z, 6)],
        "width": round(size.x, 6),
        "depth": round(size.y, 6),
        "height": round(size.z, 6),
        "radius": round(radius, 6),
    }


def scene_domains(only=None):
    """Fingerprint source data separately from the bounded model-facing summary."""
    hashes = {key: hashlib.sha256() for key in
              ("geometry", "uv", "materials", "rig", "animation", "placement", "presentation")}
    incomplete = set()

    def add(key, *values):
        hashes[key].update(json.dumps(values, separators=(",", ":")).encode() + b"\n")

    def column(key, rows, name, width, dtype="f"):
        from array import array
        data = array(dtype, [0]) * (len(rows) * width)
        if data:
            rows.foreach_get(name, data)
        if sys.byteorder != "little":
            data.byteswap()
        add(key, name, dtype, len(data))
        hashes[key].update(data)

    def value(v):
        if v is None or isinstance(v, (int, float, str)):
            return v
        if hasattr(v, "name"):
            return v.name
        try:
            return [value(x) for x in v]
        except TypeError:
            return type(v).__name__

    def props(item):
        return [(p.identifier, value(getattr(item, p.identifier)))
                for p in item.bl_rna.properties
                if p.type in {"FLOAT", "INT", "BOOLEAN", "ENUM"} and not p.is_readonly]

    seen_images = set()
    seen_trees = set()

    def graph(tree, key):
        if not tree or (key, tree.as_pointer()) in seen_trees:
            return
        seen_trees.add((key, tree.as_pointer()))
        add(key, tree.name)
        for node in sorted(tree.nodes, key=lambda n: n.name):
            child = getattr(node, "node_tree", None)
            add(key, node.name, node.bl_idname, props(node), child.name if child else None)
            for sockets in (node.inputs, node.outputs):
                add(key, [(s.identifier, value(getattr(s, "default_value", None))) for s in sockets])
            image = getattr(node, "image", None)
            if image:
                add(key, image.name, image.colorspace_settings.name)
                if (key, image.name) not in seen_images:
                    seen_images.add((key, image.name))
                    if not image.packed_files or image.is_dirty:
                        incomplete.add(key)
                    for packed in image.packed_files:
                        add(key, digest_bytes(packed.packed_file.data))
            graph(child, key)
        add(key, sorted((link.from_node.name, link.from_socket.identifier,
                         link.to_node.name, link.to_socket.identifier) for link in tree.links))

    scene = bpy.context.scene
    seen_materials = set()
    for obj in sorted(scene.objects if only is None else only, key=lambda o: o.name):
        pose_key = "presentation" if obj.type in {"CAMERA", "LIGHT"} else "placement"
        add(pose_key, obj.name, obj.type, value(obj.matrix_world), obj.hide_render)
        if obj.type in {"CAMERA", "LIGHT"}:
            add("presentation", props(obj.data))
        for mod in obj.modifiers:
            key = "rig" if mod.type == "ARMATURE" else "geometry"
            add(key, obj.name, mod.type, props(mod), value(getattr(mod, "object", None)))
            graph(getattr(mod, "node_group", None), key)
        if obj.type == "ARMATURE":
            for bone in obj.data.bones:
                add("rig", obj.name, bone.name, value(bone.parent), value(bone.matrix_local), bone.length)
            for bone in obj.pose.bones:
                for con in bone.constraints:
                    add("rig", bone.name, con.type, props(con), value(getattr(con, "target", None)),
                        getattr(con, "subtarget", None))
        if obj.type != "MESH":
            continue
        mesh = obj.data
        add("geometry", obj.name)
        column("geometry", mesh.vertices, "co", 3)
        column("geometry", mesh.edges, "vertices", 2, "i")
        column("geometry", mesh.loops, "vertex_index", 1, "i")
        column("geometry", mesh.polygons, "loop_start", 1, "i")
        if mesh.shape_keys:
            for shape in mesh.shape_keys.key_blocks:
                add("geometry", shape.name, shape.value)
                column("geometry", shape.data, "co", 3)
        for layer in mesh.uv_layers:
            add("uv", obj.name, layer.name, layer.active_render)
            column("uv", layer.data, "uv", 2)
        if obj.vertex_groups:
            import struct
            add("rig", obj.name, [g.name for g in obj.vertex_groups])
            for vertex in mesh.vertices:
                for entry in vertex.groups:
                    hashes["rig"].update(struct.pack("<IIf", vertex.index, entry.group, entry.weight))
        add("materials", obj.name, [s.name for s in obj.material_slots])
        column("materials", mesh.polygons, "material_index", 1, "i")
        for slot in obj.material_slots:
            mat = slot.material
            if mat and mat.name not in seen_materials:
                seen_materials.add(mat.name)
                add("materials", mat.name, value(mat.diffuse_color), mat.metallic, mat.roughness, mat.use_nodes)
                graph(mat.node_tree, "materials")
    if only is not None:
        return {key: h.hexdigest() for key, h in hashes.items()}, sorted(incomplete)
    if scene.world:
        add("presentation", value(scene.world.color))
        graph(scene.world.node_tree, "presentation")
    for action in sorted(bpy.data.actions, key=lambda a: a.name):
        add("animation", action.name)
        for curve in action_fcurves(action):
            add("animation", curve.data_path, curve.array_index, curve.extrapolation, curve.mute)
            for point in curve.keyframe_points:
                add("animation", value(point.co), value(point.handle_left), value(point.handle_right),
                    point.interpolation, point.easing)
            for point in curve.sampled_points:
                add("animation", value(point.co))
    return {key: h.hexdigest() for key, h in hashes.items()}, sorted(incomplete)


def measured_mesh_identity(obj):
    """Stable mesh data fingerprint; placement remains separate world-space evidence."""
    from array import array
    mesh = obj.data
    hashed = hashlib.sha256()
    for collection, field, width, dtype in (
        (mesh.vertices, "co", 3, "f"),
        (mesh.edges, "vertices", 2, "i"),
        (mesh.loops, "vertex_index", 1, "i"),
    ):
        data = array(dtype, [0]) * (len(collection) * width)
        if data:
            collection.foreach_get(field, data)
            if sys.byteorder != "little":
                data.byteswap()
        hashed.update(f"{field}:{len(collection)}:".encode("ascii"))
        hashed.update(data.tobytes())
    return hashed.hexdigest()


def scene_observation():
    objects = []
    for obj in list(bpy.context.scene.objects)[:MAX_OBJECTS]:
        item = {
            "name": obj.name,
            "type": obj.type,
            "location": [round(v, 6) for v in obj.location],
            "worldLocation": [round(v, 6) for v in obj.matrix_world.translation],
            "rotationEuler": [round(v, 6) for v in obj.rotation_euler],
            "scale": [round(v, 6) for v in obj.scale],
            "parent": obj.parent.name if obj.parent else None,
            "hide": bool(obj.hide_get()),
            "semanticId": obj.get("semanticId") if isinstance(obj.get("semanticId"), str) else None,
        }
        if obj.type in {"MESH", "CURVE", "META", "SURFACE"}:
            corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
            minimum = Vector((min(p.x for p in corners), min(p.y for p in corners), min(p.z for p in corners)))
            maximum = Vector((max(p.x for p in corners), max(p.y for p in corners), max(p.z for p in corners)))
            size = maximum - minimum
            item["bounds"] = {
                "min": [round(minimum.x, 6), round(minimum.y, 6), round(minimum.z, 6)],
                "max": [round(maximum.x, 6), round(maximum.y, 6), round(maximum.z, 6)],
                "size": [round(size.x, 6), round(size.y, 6), round(size.z, 6)],
            }
            item["worldBounds"] = {
                **item["bounds"],
                "center": [round((minimum[i] + maximum[i]) * 0.5, 6) for i in range(3)],
            }
        if obj.type == "MESH" and obj.data:
            mesh = obj.data
            item["meshIdentity"] = measured_mesh_identity(obj)
            item["vertices"] = len(mesh.vertices)
            item["polygons"] = len(mesh.polygons)
            item["materials"] = [slot.material.name for slot in obj.material_slots if slot.material]
            item["uvLayers"] = [layer.name for layer in mesh.uv_layers]
            item["vertexGroups"] = [group.name for group in obj.vertex_groups]
            item["materialSlots"] = [slot.name for slot in obj.material_slots]
            item["modifiers"] = [mod.type for mod in obj.modifiers]
            item["shadeSmooth"] = any(poly.use_smooth for poly in mesh.polygons) if mesh.polygons else False
            item["shapeKeys"] = [key.name for key in mesh.shape_keys.key_blocks] if mesh.shape_keys else []
            totals = {}
            if obj.vertex_groups:
                for vertex in mesh.vertices:
                    for membership in vertex.groups:
                        if membership.weight > 0.0:
                            count, total = totals.get(membership.group, (0, 0.0))
                            totals[membership.group] = (count + 1, total + float(membership.weight))
            summary = []
            for group in obj.vertex_groups:
                assigned, total = totals.get(group.index, (0, 0.0))
                summary.append({
                    "group": group.name,
                    "sampledVertices": assigned,
                    "meanWeight": round(total / assigned, 4) if assigned else 0.0
                })
            item["weightSummary"] = summary
            item["weightSummaryComplete"] = True
            fused = obj.get("fusedParts")
            if isinstance(fused, str) and fused:
                try:
                    item["fusedParts"] = geom.annotate_fused_presence(obj, json.loads(fused))
                except json.JSONDecodeError:
                    item["fusedParts"] = []
        if obj.type == "ARMATURE" and obj.data:
            item["bones"] = [
                {
                    "name": bone.name,
                    "parent": bone.parent.name if bone.parent else None,
                    "head": [round(v, 6) for v in bone.head_local],
                    "tail": [round(v, 6) for v in bone.tail_local],
                    "worldHead": [round(v, 6) for v in (obj.matrix_world @ bone.head_local)],
                    "worldTail": [round(v, 6) for v in (obj.matrix_world @ bone.tail_local)],
                }
                for bone in list(obj.data.bones)[:MAX_BONES]
            ]
            item["constraints"] = [
                {"bone": bone.name, "type": constraint.type}
                for bone in obj.pose.bones
                for constraint in bone.constraints
            ][:32]
        objects.append(item)
    actions = []
    for action in list(bpy.data.actions)[:32]:
        frame_range = [int(action.frame_range[0]), int(action.frame_range[1])]
        actions.append({
            "name": action.name,
            "frameRange": frame_range,
            "fcurves": len(action_fcurves(action)),
            "channels": [
                {"dataPath": curve.data_path, "arrayIndex": int(curve.array_index)}
                for curve in action_fcurves(action)[:32]
            ]
        })
    cameras = [obj.name for obj in bpy.context.scene.objects if obj.type == "CAMERA"]
    lights = [obj.name for obj in bpy.context.scene.objects if obj.type == "LIGHT"]
    payload = {
        "objectCount": len(bpy.context.scene.objects),
        "objects": objects,
        "actions": actions,
        "cameras": cameras,
        "lights": lights,
        "frameStart": int(bpy.context.scene.frame_start),
        "frameEnd": int(bpy.context.scene.frame_end),
        "activeCamera": bpy.context.scene.camera.name if bpy.context.scene.camera else None,
        "blendFile": bpy.data.filepath or None,
        "bounds": bounds_payload(),
        "constraints": [
            constraint
            for item in objects
            for constraint in item.get("constraints", [])
        ][:32],
    }
    payload["domainDigests"], payload["incompleteDomains"] = scene_domains()
    content_payload = dict(payload)
    content_payload.pop("blendFile", None)
    payload["contentDigest"] = digest_bytes(json.dumps(content_payload, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    digest_payload = dict(payload)
    digest_payload.pop("contentDigest", None)
    encoded = json.dumps(digest_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    payload["sceneDigest"] = digest_bytes(encoded)
    payload["contentIdentity"] = payload["sceneDigest"]
    return payload


def op_reset_scene(_args):
    bpy.ops.wm.read_factory_settings(use_empty=True)


BLEND_CHUNK_BYTES = 131072
BLEND_PERSIST_DIR = "assets/application/persist"


def _atomic_blend_write(path, data):
    """Publish a complete file with a same-directory atomic replacement."""
    import tempfile
    fd, temporary = tempfile.mkstemp(prefix=".blend-write-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory_fd = os.open(str(path.parent), os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def persist_blend_chunks(workspace, blend_path):
    data = blend_path.read_bytes()
    persist = workspace / BLEND_PERSIST_DIR
    persist.mkdir(parents=True, exist_ok=True)
    # Keep the previous manifest and its chunks valid until publication.
    blend_digest = digest_bytes(data)
    chunks = []
    for index, offset in enumerate(range(0, len(data), BLEND_CHUNK_BYTES)):
        encoded = base64.b64encode(data[offset:offset + BLEND_CHUNK_BYTES])
        name = "chunk-%s-%03d.txt" % (blend_digest, index)
        _atomic_blend_write(persist / name, encoded)
        chunks.append({
            "path": (BLEND_PERSIST_DIR + "/" + name),
            "sha256": digest_bytes(encoded),
        })
    manifest = {
        "schema": "nyaninja/application-blend-persist/v1",
        "blendPath": blend_path.relative_to(workspace).as_posix(),
        "blendSha256": blend_digest,
        "chunks": chunks,
    }
    encoded_manifest = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    _atomic_blend_write(persist / "blend-manifest.json", encoded_manifest)
    return {
        "manifestPath": BLEND_PERSIST_DIR + "/blend-manifest.json",
        "manifestSha256": digest_bytes(encoded_manifest),
        "chunkCount": len(chunks),
        "blendSha256": manifest["blendSha256"],
    }


def restore_blend_from_chunks(workspace, blend_rel):
    manifest_path = workspace / BLEND_PERSIST_DIR / "blend-manifest.json"
    if not manifest_path.is_file():
        fail("BLENDER_FILE_MISSING")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("schema") != "nyaninja/application-blend-persist/v1":
        fail("BLENDER_PERSIST_INVALID")
    if manifest.get("blendPath") != blend_rel:
        fail("BLENDER_BLEND_PATH_MISMATCH")
    parts = []
    for chunk in manifest.get("chunks") or []:
        chunk_path = workspace_path(workspace, chunk.get("path"), must_exist=True)
        encoded = chunk_path.read_bytes()
        if digest_bytes(encoded) != chunk.get("sha256"):
            fail("BLENDER_PERSIST_HASH_MISMATCH")
        parts.append(base64.b64decode(encoded, validate=True))
    data = b"".join(parts)
    if digest_bytes(data) != manifest.get("blendSha256"):
        fail("BLENDER_PERSIST_HASH_MISMATCH")
    target = workspace_path(workspace, blend_rel, suffix=".blend")
    target.parent.mkdir(parents=True, exist_ok=True)
    _atomic_blend_write(target, data)
    return target



def persist_glb_chunks(workspace, glb_path):
    data = glb_path.read_bytes()
    persist = workspace / BLEND_PERSIST_DIR
    persist.mkdir(parents=True, exist_ok=True)
    for stale in persist.glob("glb-chunk-*.txt"):
        stale.unlink()
    chunks = []
    for index, offset in enumerate(range(0, len(data), BLEND_CHUNK_BYTES)):
        encoded = base64.b64encode(data[offset:offset + BLEND_CHUNK_BYTES])
        name = "glb-chunk-%03d.txt" % index
        (persist / name).write_bytes(encoded)
        chunks.append({
            "path": (BLEND_PERSIST_DIR + "/" + name),
            "sha256": digest_bytes(encoded),
        })
    manifest = {
        "schema": "nyaninja/application-glb-persist/v1",
        "glbPath": glb_path.relative_to(workspace).as_posix(),
        "glbSha256": digest_bytes(data),
        "chunks": chunks,
    }
    encoded_manifest = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    (persist / "glb-manifest.json").write_bytes(encoded_manifest)
    return {
        "manifestPath": BLEND_PERSIST_DIR + "/glb-manifest.json",
        "manifestSha256": digest_bytes(encoded_manifest),
        "chunkCount": len(chunks),
        "glbSha256": manifest["glbSha256"],
        "glbPath": manifest["glbPath"],
    }


def restore_glb_from_chunks(workspace, glb_rel):
    manifest_path = workspace / BLEND_PERSIST_DIR / "glb-manifest.json"
    if not manifest_path.is_file():
        fail("BLENDER_FILE_MISSING")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("schema") != "nyaninja/application-glb-persist/v1":
        fail("BLENDER_PERSIST_INVALID")
    if manifest.get("glbPath") != glb_rel:
        fail("BLENDER_GLB_PATH_MISMATCH")
    parts = []
    for chunk in manifest.get("chunks") or []:
        chunk_path = workspace_path(workspace, chunk.get("path"), must_exist=True)
        encoded = chunk_path.read_bytes()
        if digest_bytes(encoded) != chunk.get("sha256"):
            fail("BLENDER_PERSIST_HASH_MISMATCH")
        parts.append(base64.b64decode(encoded, validate=True))
    data = b"".join(parts)
    if digest_bytes(data) != manifest.get("glbSha256"):
        fail("BLENDER_PERSIST_HASH_MISMATCH")
    target = workspace_path(workspace, glb_rel, suffix=".glb")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return target


def persist_candidate_blend(path):
    data = path.read_bytes()
    chunk_dir = path.parent / (path.name + ".b64")
    chunk_dir.mkdir(parents=True, exist_ok=True)
    for stale in chunk_dir.glob("chunk-*.txt"):
        stale.unlink()
    chunks = []
    for index, offset in enumerate(range(0, max(len(data), 1), BLEND_CHUNK_BYTES)):
        encoded = base64.b64encode(data[offset:offset + BLEND_CHUNK_BYTES])
        name = "chunk-%03d.txt" % index
        (chunk_dir / name).write_bytes(encoded)
        chunks.append({
            "path": name,
            "sha256": digest_bytes(encoded),
        })
    manifest = {
        "schema": "nyaninja/application-candidate-blend-persist/v1",
        "blendPath": path.name,
        "blendSha256": digest_bytes(data),
        "chunks": chunks,
    }
    manifest_path = path.parent / (path.name + ".manifest.json")
    manifest_path.write_text(json.dumps(manifest, sort_keys=True, separators=(",", ":")), encoding="utf-8")
    return manifest_path


def restore_candidate_blend(path):
    manifest_path = path.parent / (path.name + ".manifest.json")
    if not manifest_path.is_file():
        fail("BLENDER_FILE_MISSING")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("schema") != "nyaninja/application-candidate-blend-persist/v1":
        fail("BLENDER_PERSIST_INVALID")
    if manifest.get("blendPath") != path.name:
        fail("BLENDER_PERSIST_INVALID")
    parts = []
    chunk_dir = path.parent / (path.name + ".b64")
    for chunk in manifest.get("chunks") or []:
        chunk_name = Path(str(chunk.get("path") or "")).name
        chunk_path = chunk_dir / chunk_name
        if not chunk_path.is_file():
            fail("BLENDER_FILE_MISSING")
        encoded = chunk_path.read_bytes()
        if digest_bytes(encoded) != chunk.get("sha256"):
            fail("BLENDER_PERSIST_HASH_MISMATCH")
        parts.append(base64.b64decode(encoded, validate=True))
    data = b"".join(parts)
    if digest_bytes(data) != manifest.get("blendSha256"):
        fail("BLENDER_PERSIST_HASH_MISMATCH")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def op_open_blend(args, workspace):
    rel = args.get("path") or "assets/application/scene.blend"
    path = workspace_path(workspace, rel, suffix=".blend")
    if not path.is_file():
        if rel.startswith(CANDIDATE_DIR + "/"):
            path = restore_candidate_blend(path)
        else:
            path = restore_blend_from_chunks(workspace, rel)
    else:
        manifest_path = workspace / BLEND_PERSIST_DIR / "blend-manifest.json"
        if manifest_path.is_file():
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            except ValueError:
                manifest = None
            # The persisted chunks are authoritative over a binary left in the container.
            if isinstance(manifest, dict) and manifest.get("blendPath") == path.relative_to(workspace).as_posix() \
                    and manifest.get("blendSha256") != digest_path(path):
                path = restore_blend_from_chunks(workspace, rel)
    bpy.ops.wm.open_mainfile(filepath=str(path))


def op_save_blend(args, workspace):
    path = application_write_path(workspace, args.get("path") or "assets/application/scene.blend", suffix=".blend")
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), compress=True)
    persist = persist_blend_chunks(workspace, path)
    return {"path": path.relative_to(workspace).as_posix(), "sha256": digest_path(path), "persist": persist}


def op_add_primitive(args):
    kind = args.get("kind")
    if kind not in PRIMITIVES:
        fail("BLENDER_PRIMITIVE_INVALID")
    name = args.get("name")
    if not isinstance(name, str) or not name or len(name) > 63:
        fail("BLENDER_NAME_INVALID")
    getattr(bpy.ops.mesh, PRIMITIVES[kind])(location=vec3(args.get("location")))
    obj = bpy.context.active_object
    obj.name = name
    if obj.data:
        obj.data.name = name
    obj.rotation_euler = Euler(vec3(args.get("rotation"), (0.0, 0.0, 0.0)))
    obj.scale = vec3(args.get("scale"), (1.0, 1.0, 1.0))
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args.get("semanticId")[:63]
    ensure_object_budget()
    return {"name": obj.name, "type": obj.type, "semanticId": obj.get("semanticId")}


def attach_generated_object(obj, parent_name):
    if obj is None or not isinstance(parent_name, str) or parent_name not in bpy.data.objects:
        return
    parent = object_by_name(parent_name)
    world = obj.matrix_world.copy()
    armature = None
    for modifier in parent.modifiers:
        if modifier.type == "ARMATURE" and modifier.object:
            armature = modifier.object
            break
    if armature is None and parent.type == "ARMATURE":
        armature = parent
    if armature and armature.data and armature.data.bones:
        origin = obj.matrix_world.translation
        bone = min(
            armature.data.bones,
            key=lambda item: ((armature.matrix_world @ item.head_local) - origin).length,
        )
        obj.parent = armature
        obj.parent_type = "BONE"
        obj.parent_bone = bone.name
    else:
        obj.parent = parent
        obj.parent_type = "OBJECT"
    obj.matrix_world = world


def op_transform(args):
    obj = object_by_name(args.get("name"))
    if "location" in args:
        if args.get("space") == "world":
            matrix = obj.matrix_world.copy()
            matrix.translation = vec3(args.get("location"))
            obj.matrix_world = matrix
        else:
            obj.location = vec3(args.get("location"))
    if "rotation" in args:
        obj.rotation_euler = Euler(vec3(args.get("rotation")))
    if "scale" in args:
        obj.scale = vec3(args.get("scale"), (1.0, 1.0, 1.0))
    bpy.context.view_layer.update()
    return {
        "name": obj.name,
        "space": "world" if args.get("space") == "world" else "local",
        "worldLocation": [round(v, 6) for v in obj.matrix_world.translation],
    }


def op_join(args):
    names = args.get("names")
    if not isinstance(names, list) or len(names) < 2 or len(names) > 32:
        fail("BLENDER_JOIN_INVALID")
    objects = [object_by_name(name) for name in names]
    if any(obj.type != "MESH" for obj in objects):
        fail("BLENDER_JOIN_MESH_REQUIRED")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    target = args.get("name") or objects[0].name
    bpy.context.active_object.name = target
    return {"name": bpy.context.active_object.name}


def op_subdivide(args):
    obj = object_by_name(args.get("name"))
    if obj.type != "MESH":
        fail("BLENDER_MESH_REQUIRED")
    cuts = args.get("cuts", 1)
    if not isinstance(cuts, int) or cuts < 1 or cuts > 4:
        fail("BLENDER_SUBDIVIDE_INVALID")
    select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.subdivide(number_cuts=cuts)
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"name": obj.name, "vertices": len(obj.data.vertices)}


def op_extrude(args):
    obj = object_by_name(args.get("name"))
    if obj.type != "MESH":
        fail("BLENDER_MESH_REQUIRED")
    offset = vec3(args.get("offset"), (0.0, 0.0, 0.25))
    select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.extrude_region_move(TRANSFORM_OT_translate={"value": offset})
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"name": obj.name, "vertices": len(obj.data.vertices)}


def op_add_material(args):
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    graph = args.get("graph")
    if graph is not None:
        material = geom.build_shader_graph(name, graph)
    else:
        material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled and graph is None:
        color = rgb(args.get("color"))
        if "Base Color" in principled.inputs:
            principled.inputs["Base Color"].default_value = color
        metallic = args.get("metallic", 0.0)
        roughness = args.get("roughness", 0.5)
        if isinstance(metallic, (int, float)) and "Metallic" in principled.inputs:
            principled.inputs["Metallic"].default_value = max(0.0, min(1.0, float(metallic)))
        if isinstance(roughness, (int, float)) and "Roughness" in principled.inputs:
            principled.inputs["Roughness"].default_value = max(0.0, min(1.0, float(roughness)))
        extras = (
            ("specular", ("Specular IOR Level", "Specular"), 0.0, 1.0),
            ("subsurface", ("Subsurface Weight", "Subsurface"), 0.0, 1.0),
            ("transmission", ("Transmission Weight", "Transmission"), 0.0, 1.0),
            ("coat", ("Coat Weight", "Clearcoat"), 0.0, 1.0),
            ("ior", ("IOR",), 1.0, 3.0),
            ("alpha", ("Alpha",), 0.0, 1.0),
            ("emissionStrength", ("Emission Strength",), 0.0, 64.0),
        )
        for key, names, low, high in extras:
            value = args.get(key)
            if not isinstance(value, (int, float)):
                continue
            clamped = max(low, min(high, float(value)))
            for socket in names:
                if socket in principled.inputs:
                    principled.inputs[socket].default_value = clamped
                    break
        emission = args.get("emission")
        if isinstance(emission, (list, tuple)) and len(emission) >= 3:
            color = rgb(emission)
            for socket in ("Emission Color", "Emission"):
                if socket in principled.inputs:
                    principled.inputs[socket].default_value = color
                    break
    target = args.get("object")
    if target:
        obj = object_by_name(target)
        if obj.type != "MESH":
            fail("BLENDER_MESH_REQUIRED")
        region = args.get("region")
        if region is not None:
            if not isinstance(region, dict) or region.get("center") is None:
                fail("BLENDER_GEOMETRY_ARGS_INVALID")
            radius = region.get("radius")
            radius = [_bounded({"r": v}, "r", 0.001, 100.0) for v in vec3(radius)] if isinstance(radius, list) \
                else _bounded(region, "radius", 0.001, 100.0)
            faces = geom.assign_material_region(obj, material, vec3(region["center"]), radius)
            return {"name": material.name, "regionFaces": faces}
        if obj.data.materials:
            obj.data.materials[0] = material
        else:
            obj.data.materials.append(material)
    result = {"name": material.name}
    if graph is not None:
        result["nodes"] = len(graph.get("nodes", []))
    if args.get("bake") is True:
        if not target:
            fail("BLENDER_MESH_REQUIRED")
        result["bake"] = geom.bake_pbr_for_export(obj, int(_bounded(args, "bakeSize", 64, 1024, 256)))
    return result


def op_uv_unwrap(args):
    obj = object_by_name(args.get("name"))
    if obj.type != "MESH":
        fail("BLENDER_MESH_REQUIRED")
    method = args.get("method", "smart")
    if method not in {"smart", "cube", "sphere", "cylinder", "unwrap"}:
        fail("BLENDER_UV_METHOD_INVALID")
    layers = geom.unwrap_uv(obj, method, _bounded(args, "angle", 1.0, 89.0, 66.0), _bounded(args, "margin", 0.0, 0.5, 0.02))
    return {"name": obj.name, "uvLayers": layers, "method": method}


def op_geometry_nodes(args):
    obj = object_by_name(args.get("name"))
    if obj.type != "MESH":
        fail("BLENDER_MESH_REQUIRED")
    modifier = obj.modifiers.new(args.get("modifier") or "GeometryNodes", "NODES")
    group = bpy.data.node_groups.new(modifier.name, "GeometryNodeTree")
    modifier.node_group = group
    group.nodes.new("NodeGroupInput")
    group.nodes.new("NodeGroupOutput")
    if hasattr(group, "interface"):
        group.interface.new_socket(name="Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
        group.interface.new_socket(name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    else:
        group.inputs.new("NodeSocketGeometry", "Geometry")
        group.outputs.new("NodeSocketGeometry", "Geometry")
    input_node = group.nodes.get("Group Input")
    output_node = group.nodes.get("Group Output")
    if input_node and output_node:
        group.links.new(input_node.outputs[0], output_node.inputs[0])
    return {"name": obj.name, "modifier": modifier.name, "nodeGroup": group.name}


def op_add_armature(args):
    name = args.get("name") or "Armature"
    bpy.ops.object.armature_add(location=vec3(args.get("location")))
    obj = bpy.context.active_object
    obj.name = name
    obj.data.name = name
    bones = args.get("bones")
    if bones is not None:
        if not isinstance(bones, list) or not bones or len(bones) > MAX_BONES:
            fail("BLENDER_BONES_INVALID")
        bpy.ops.object.mode_set(mode="EDIT")
        edit_bones = obj.data.edit_bones
        for bone in list(edit_bones):
            edit_bones.remove(bone)
        created = {}
        for spec in bones:
            if not isinstance(spec, dict) or not isinstance(spec.get("name"), str):
                fail("BLENDER_BONE_INVALID")
            bone = edit_bones.new(spec["name"])
            bone.head = vec3(spec.get("head"), (0.0, 0.0, 0.0))
            bone.tail = vec3(spec.get("tail"), (0.0, 0.0, 0.25))
            created[spec["name"]] = bone
        for spec in bones:
            parent = spec.get("parent")
            if parent:
                if parent not in created:
                    fail("BLENDER_BONE_PARENT_MISSING")
                created[spec["name"]].parent = created[parent]
        bpy.ops.object.mode_set(mode="OBJECT")
    ensure_object_budget()
    return {"name": obj.name, "bones": [bone.name for bone in obj.data.bones]}


def op_bind_mesh(args):
    mesh = object_by_name(args.get("mesh"))
    armature = object_by_name(args.get("armature"))
    if mesh.type != "MESH" or armature.type != "ARMATURE":
        fail("BLENDER_BIND_INVALID")
    bpy.ops.object.select_all(action="DESELECT")
    mesh.select_set(True)
    armature.select_set(True)
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")
    children = [obj for obj in list(bpy.data.objects) if obj.parent == mesh]
    for child in children:
        attach_generated_object(child, mesh.name)
    return {"mesh": mesh.name, "armature": armature.name, "vertexGroups": [group.name for group in mesh.vertex_groups]}


def op_add_action(args):
    armature = object_by_name(args.get("armature"))
    if armature.type != "ARMATURE":
        fail("BLENDER_ARMATURE_REQUIRED")
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    action = bpy.data.actions.get(name) or bpy.data.actions.new(name)
    if armature.animation_data is None:
        armature.animation_data_create()
    armature.animation_data.action = action
    frames = args.get("keyframes")
    if not isinstance(frames, list) or not frames or len(frames) > 64:
        fail("BLENDER_KEYFRAMES_INVALID")
    bpy.context.view_layer.objects.active = armature
    bpy.ops.object.mode_set(mode="POSE")
    start = None
    end = None
    for key in frames:
        if not isinstance(key, dict) or not isinstance(key.get("bone"), str) or not isinstance(key.get("frame"), int):
            fail("BLENDER_KEYFRAME_INVALID")
        bone = armature.pose.bones.get(key["bone"])
        if bone is None:
            fail("BLENDER_BONE_MISSING")
        frame = key["frame"]
        if frame < 0 or frame > 240:
            fail("BLENDER_FRAME_INVALID")
        if "rotation" in key:
            bone.rotation_mode = "XYZ"
            bone.rotation_euler = Euler(vec3(key.get("rotation")))
            bone.keyframe_insert(data_path="rotation_euler", frame=frame)
        if "location" in key:
            bone.location = vec3(key.get("location"))
            bone.keyframe_insert(data_path="location", frame=frame)
        start = frame if start is None else min(start, frame)
        end = frame if end is None else max(end, frame)
    events = args.get("events")
    stored_events = []
    if events is not None:
        if not isinstance(events, list) or len(events) > 32:
            fail("BLENDER_ACTION_EVENTS_INVALID")
        for item in events:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not item["name"]:
                fail("BLENDER_ACTION_EVENTS_INVALID")
            time = item.get("time")
            if not isinstance(time, (int, float)) or time < 0 or time > 12:
                fail("BLENDER_ACTION_EVENTS_INVALID")
            stored_events.append({"name": item["name"][:32], "time": float(time)})
        action["nyaninja_events"] = json.dumps(stored_events, separators=(",", ":"))
        action["nyaninja_loop"] = args.get("loop") is True
    bpy.ops.object.mode_set(mode="OBJECT")
    scene = bpy.context.scene
    if start is not None:
        scene.frame_start = min(scene.frame_start, start)
        scene.frame_end = max(scene.frame_end, end)
    return {"action": action.name, "frameStart": scene.frame_start, "frameEnd": scene.frame_end, "events": stored_events}


def op_add_camera(args):
    name = args.get("name") or "Camera"
    data = bpy.data.cameras.new(name)
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = vec3(args.get("location"), (4.0, -4.0, 2.5))
    look_at(obj, vec3(args.get("lookAt"), (0.0, 0.0, 0.5)))
    data.lens = float(args.get("lens", 50))
    bpy.context.scene.camera = obj
    return {"name": obj.name}


def op_add_light(args):
    name = args.get("name") or "Light"
    kind = args.get("kind") or "SUN"
    if kind not in {"SUN", "POINT", "AREA", "SPOT"}:
        fail("BLENDER_LIGHT_INVALID")
    data = bpy.data.lights.new(name, kind)
    data.energy = float(args.get("energy", 3.0 if kind == "SUN" else 250.0))
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = vec3(args.get("location"), (4.0, -3.0, 5.0))
    return {"name": obj.name, "kind": kind}


def _studio_material(name, color, roughness=0.72):
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled:
        if "Base Color" in principled.inputs:
            principled.inputs["Base Color"].default_value = (*color, 1.0)
        if "Roughness" in principled.inputs:
            principled.inputs["Roughness"].default_value = roughness
        if "Metallic" in principled.inputs:
            principled.inputs["Metallic"].default_value = 0.0
    return material


def _ensure_studio_mesh(name, kind, location, scale, rotation=(0.0, 0.0, 0.0)):
    existing = bpy.data.objects.get(name)
    if existing:
        return existing
    if kind == "plane":
        bpy.ops.mesh.primitive_plane_add(size=1.0, location=location, rotation=rotation)
    else:
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=location, rotation=rotation)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    return obj


def ensure_preview_stage():
    scene = bpy.context.scene
    center, radius = mesh_bounds()
    if scene.camera is None:
        op_add_camera({"name": "PreviewCamera", "location": [center.x + radius * 2.2, center.y - radius * 2.2, center.z + radius * 1.1], "lookAt": list(center)})
    authored_lights = [obj for obj in scene.objects if obj.type == "LIGHT" and not is_studio_stage_object(obj)]
    if not authored_lights:
        span = max(radius, 0.6)
        op_add_light({"name": "NinjaStudioKey", "kind": "AREA", "location": [center.x + span * 2.4, center.y - span * 2.1, center.z + span * 2.8], "energy": 900})
        op_add_light({"name": "NinjaStudioFill", "kind": "AREA", "location": [center.x - span * 2.2, center.y + span * 1.8, center.z + span * 2.1], "energy": 380})
        op_add_light({"name": "NinjaStudioRim", "kind": "SUN", "location": [center.x - span * 1.4, center.y - span * 2.4, center.z + span * 3.0], "energy": 2.4})
        for light_name, size in (("NinjaStudioKey", max(1.6, span * 1.8)), ("NinjaStudioFill", max(2.2, span * 2.4))):
            light = bpy.data.objects.get(light_name)
            if light and light.data and hasattr(light.data, "size"):
                light.data.size = size
    if bpy.data.objects.get("NinjaStudioGround") is None:
        lowest = min(((obj.matrix_world @ Vector(corner)).z for obj in scene.objects
                      if obj.type == "MESH" and not is_studio_stage_object(obj) for corner in obj.bound_box),
                     default=center.z - radius)
        ground = _ensure_studio_mesh(
            "NinjaStudioGround",
            "plane",
            (center.x, center.y, lowest - 0.002),
            (max(8.0, radius * 10.0), max(8.0, radius * 10.0), 1.0)
        )
        material = _studio_material("NinjaStudioGroundMat", (0.62, 0.63, 0.66), 0.86)
        if ground.data.materials:
            ground.data.materials[0] = material
        else:
            ground.data.materials.append(material)
    if bpy.data.objects.get("NinjaStudioBackdrop") is None:
        backdrop = _ensure_studio_mesh(
            "NinjaStudioBackdrop",
            "plane",
            (center.x, center.y + max(3.2, radius * 4.2), center.z + radius * 0.8),
            (max(10.0, radius * 12.0), max(6.0, radius * 8.0), 1.0),
            (1.5708, 0.0, 0.0)
        )
        material = _studio_material("NinjaStudioBackdropMat", (0.74, 0.75, 0.78), 0.92)
        if backdrop.data.materials:
            backdrop.data.materials[0] = material
        else:
            backdrop.data.materials.append(material)
    if scene.world is None:
        world = bpy.data.worlds.new("PreviewWorld")
        world.use_nodes = True
        background = world.node_tree.nodes.get("Background")
        if background:
            background.inputs[0].default_value = (0.78, 0.80, 0.84, 1.0)
            background.inputs[1].default_value = 0.85
        scene.world = world
    try:
        scene.view_settings.view_transform = "AgX"
    except Exception:
        pass
    return center, radius


def capture_inspection_presentation():
    scene = bpy.context.scene
    camera = scene.camera
    return {
        "engine": scene.render.engine,
        "resolution_x": int(scene.render.resolution_x),
        "resolution_y": int(scene.render.resolution_y),
        "resolution_percentage": int(scene.render.resolution_percentage),
        "file_format": scene.render.image_settings.file_format,
        "filepath": scene.render.filepath,
        "film_transparent": bool(scene.render.film_transparent),
        "frame": int(scene.frame_current),
        "samples": int(scene.cycles.samples) if hasattr(scene, "cycles") else None,
        "camera_name": camera.name if camera else None,
        "camera_location": [float(v) for v in camera.location] if camera else None,
        "camera_rotation": [float(v) for v in camera.rotation_euler] if camera else None,
        "camera_lens": float(camera.data.lens) if camera and camera.data else None,
        "object_names": [obj.name for obj in scene.objects],
        "had_world": scene.world is not None,
        "world_name": scene.world.name if scene.world else None,
    }


def restore_inspection_presentation(state):
    if not isinstance(state, dict):
        return
    scene = bpy.context.scene
    scene.render.engine = state.get("engine") or scene.render.engine
    scene.render.resolution_x = int(state.get("resolution_x") or scene.render.resolution_x)
    scene.render.resolution_y = int(state.get("resolution_y") or scene.render.resolution_y)
    scene.render.resolution_percentage = int(state.get("resolution_percentage") or scene.render.resolution_percentage)
    scene.render.image_settings.file_format = state.get("file_format") or scene.render.image_settings.file_format
    if isinstance(state.get("filepath"), str):
        scene.render.filepath = state["filepath"]
    scene.render.film_transparent = bool(state.get("film_transparent"))
    if state.get("samples") is not None and hasattr(scene, "cycles"):
        scene.cycles.samples = int(state["samples"])
    scene.frame_set(int(state.get("frame") or scene.frame_current))
    prior = set(state.get("object_names") or [])
    for obj in list(scene.objects):
        if obj.name not in prior and is_studio_stage_object(obj):
            bpy.data.objects.remove(obj, do_unlink=True)
    camera_name = state.get("camera_name")
    camera = bpy.data.objects.get(camera_name) if isinstance(camera_name, str) else None
    if camera and camera.type == "CAMERA":
        scene.camera = camera
        if isinstance(state.get("camera_location"), list):
            camera.location = Vector(state["camera_location"])
        if isinstance(state.get("camera_rotation"), list):
            camera.rotation_euler = Euler(state["camera_rotation"])
        if state.get("camera_lens") is not None and camera.data:
            camera.data.lens = float(state["camera_lens"])
    elif not state.get("camera_name"):
        scene.camera = None
    if not state.get("had_world") and scene.world and scene.world.name == "PreviewWorld":
        scene.world = None


def projected_subjects(scene, camera):
    """Image-space bounds of each visible mesh, normalized with y down."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    width, height = scene.render.resolution_x, scene.render.resolution_y
    projection = camera.calc_matrix_camera(depsgraph, x=width, y=height,
                                           scale_x=scene.render.pixel_aspect_x, scale_y=scene.render.pixel_aspect_y)
    matrix = projection @ camera.matrix_world.inverted()
    rows = []
    for obj in scene.objects:
        if obj.type != "MESH" or is_studio_stage_object(obj) or obj.hide_render:
            continue
        evaluated = obj.evaluated_get(depsgraph)
        points = []
        for corner in evaluated.bound_box:
            clip = matrix @ (evaluated.matrix_world @ Vector(corner)).to_4d()
            if clip.w <= 1e-6:
                points = []
                break
            points.append(((clip.x / clip.w + 1) / 2, (1 - clip.y / clip.w) / 2))
        if not points:
            return None
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        rows.append({"object": obj.name, "bounds": [round(v, 4) for v in (min(xs), min(ys), max(xs), max(ys))]})
    return rows or None


def subject_projection(scene, camera):
    subjects = projected_subjects(scene, camera)
    if not subjects:
        return {"subjects": None}
    boxes = [row["bounds"] for row in subjects]
    union = [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]
    return {"subjects": subjects[:16], "subjectBounds": union, "subjectCount": len(subjects)}


def fit_overview_camera(scene, camera, target, margin=0.04):
    """Pull an overview camera back until every projected mesh fits the frame."""
    for _ in range(4):
        bpy.context.view_layer.update()
        subjects = projected_subjects(scene, camera)
        if not subjects:
            return
        extent = max(max(abs(v - 0.5) for v in row["bounds"]) for row in subjects)
        limit = 0.5 - margin
        if extent <= limit:
            return
        offset = camera.location - target
        camera.location = target + offset * min(4.0, extent / limit * 1.02)


def op_render_views(args, workspace):
    output = application_write_path(workspace, args.get("output") or "assets/application/renders")
    output.mkdir(parents=True, exist_ok=True)
    views = args.get("views") or ["front", "side", "three-quarter"]
    if not isinstance(views, list) or not views or len(views) > MAX_RENDER_VIEWS:
        fail("BLENDER_VIEWS_INVALID")
    mode = args.get("mode") or "studio"
    quality = args.get("quality") if args.get("quality") in {"preview", "final"} else "preview"
    default_size = 768 if quality == "final" else 512
    default_samples = 32 if quality == "final" else 16
    width = int(args.get("width", default_size))
    height = int(args.get("height", default_size))
    if not 64 <= width <= 1024 or not 64 <= height <= 1024:
        fail("BLENDER_RESOLUTION_INVALID")
    frame = int(args.get("frame", bpy.context.scene.frame_start))
    scene = bpy.context.scene
    presentation = capture_inspection_presentation()
    scene.frame_set(frame)
    center, radius = ensure_preview_stage()
    camera = scene.camera
    distance = radius * 2.65
    offsets = {
        "front": Vector((0.0, -distance, radius * 0.35)),
        "side": Vector((distance, 0.0, radius * 0.35)),
        "three-quarter": Vector((distance * 0.72, -distance * 0.72, radius * 0.45)),
        "back": Vector((0.0, distance, radius * 0.35)),
        "rear": Vector((0.0, distance, radius * 0.35)),
        "closeup": Vector((distance * 0.62, -distance * 0.62, radius * 0.32)),
        "hero": Vector((distance * 0.78, -distance * 0.68, radius * 0.42)),
        "ground": Vector((distance * 0.95, -distance * 0.95, max(0.55, radius * 0.28))),
        "support": Vector((distance * 0.95, -distance * 0.95, max(0.55, radius * 0.28))),
        "material": Vector((distance * 0.66, -distance * 0.42, radius * 0.28)),
        "neutral": Vector((distance * 0.72, -distance * 0.72, radius * 0.45)),
        "inspection": Vector((distance * 0.72, -distance * 0.72, radius * 0.45)),
    }
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    samples = int(args.get("samples", default_samples))
    scene.cycles.samples = max(1, min(128, samples))
    denoise = args.get("denoise") is True
    scene.cycles.use_denoising = denoise
    if hasattr(bpy.context.view_layer, "cycles"):
        bpy.context.view_layer.cycles.use_denoising = denoise
    try:
        scene.view_settings.view_transform = "AgX"
    except Exception:
        pass
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    previous = prepare_render_mode(mode)
    renders = []
    overlays = []
    try:
        for view in views:
            if view == "contact_sheet":
                path = output / "contact_sheet.png"
                sheet = render_contact_sheet(path, camera, center, offsets, width, height)
            else:
                sheet = None
                if view not in offsets and view not in {"silhouette", "wireframe", "skeleton"}:
                    fail("BLENDER_VIEW_INVALID")
                key = view if view in offsets else "three-quarter"
                if view == "silhouette":
                    apply_silhouette_mode()
                    key = "front"
                elif view == "wireframe" or view == "inspection":
                    apply_wireframe_mode()
                    key = "three-quarter"
                elif view == "skeleton":
                    overlays.extend(apply_skeleton_mode())
                    key = "three-quarter"
                elif view == "neutral":
                    apply_neutral_mode()
                    key = "neutral"
                camera.location = center + offsets[key]
                target = Vector((center.x, center.y, 0.18 if view in {"ground", "support"} else center.z))
                look_at(camera, target)
                if view not in {"closeup", "material", "ground", "support"}:
                    fit_overview_camera(scene, camera, target)
                path = output / (view + ".png")
                scene.render.filepath = str(path)
                bpy.ops.render.render(write_still=True)
                if view in {"silhouette", "wireframe", "skeleton", "neutral", "inspection"}:
                    clear_skeleton_overlays(overlays)
                    restore_render_mode(previous)
            if not path.is_file() or path.stat().st_size == 0:
                fail("BLENDER_RENDER_MISSING")
            persist = persist_render_b64(workspace, path)
            renders.append({
                "view": view,
                "path": path.relative_to(workspace).as_posix(),
                "sha256": digest_path(path),
                "bytes": path.stat().st_size,
                "width": sheet["width"] if sheet else width,
                "height": sheet["height"] if sheet else height,
                "frame": frame,
                "mode": mode if view not in {"silhouette", "wireframe", "skeleton", "contact_sheet", "neutral", "inspection"} else view,
                "camera": {
                    "location": [round(v, 6) for v in camera.location],
                    "lens": float(camera.data.lens),
                    **({} if sheet else subject_projection(scene, camera)),
                },
                "persist": persist,
            })
    finally:
        clear_skeleton_overlays(overlays)
        restore_render_mode(previous)
        restore_inspection_presentation(presentation)
    return {"renders": renders, "visualQuality": "not_run"}


RENDER_CHUNK_BYTES = 180000


def persist_render_b64(workspace, path):
    encoded = base64.b64encode(path.read_bytes())
    candidates = workspace / "assets/application/experiment-renders"
    persist = path.parent if path.is_relative_to(candidates) else workspace / "assets/application/renders"
    persist.mkdir(parents=True, exist_ok=True)
    chunk_dir = persist / (path.name + ".b64")
    chunk_dir.mkdir(parents=True, exist_ok=True)
    for stale in chunk_dir.glob("chunk-*.txt"):
        stale.unlink()
    chunks = []
    for index, offset in enumerate(range(0, max(len(encoded), 1), RENDER_CHUNK_BYTES)):
        piece = encoded[offset:offset + RENDER_CHUNK_BYTES]
        name = "chunk-%03d.txt" % index
        (chunk_dir / name).write_bytes(piece)
        chunks.append({
            "path": (chunk_dir / name).relative_to(workspace).as_posix(),
            "sha256": digest_bytes(piece),
        })
    manifest = {
        "schema": "nyaninja/application-render-persist/v1",
        "renderPath": path.relative_to(workspace).as_posix(),
        "renderSha256": digest_path(path),
        "chunks": chunks,
    }
    manifest_path = persist / (path.name + ".b64.manifest.json")
    encoded_manifest = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    manifest_path.write_bytes(encoded_manifest)
    legacy = persist / (path.name + ".b64.txt")
    if legacy.exists():
        legacy.unlink()
    return {
        "path": manifest_path.relative_to(workspace).as_posix(),
        "sha256": digest_bytes(encoded_manifest),
        "chunkCount": len(chunks),
        "renderSha256": manifest["renderSha256"],
    }


def prepare_render_mode(mode):
    state = {
        "film": bpy.context.scene.render.film_transparent,
        "world": None,
        "hide": {obj.name: obj.hide_render for obj in bpy.context.scene.objects},
        "materials": {
            obj.name: [slot.material for slot in obj.material_slots]
            for obj in bpy.context.scene.objects if obj.type == "MESH"
        },
    }
    world = bpy.context.scene.world
    if world and world.use_nodes:
        background = world.node_tree.nodes.get("Background")
        if background:
            state["world"] = list(background.inputs[0].default_value)
    return state


def restore_render_mode(state):
    if not isinstance(state, dict):
        return
    bpy.context.scene.render.film_transparent = bool(state.get("film"))
    world = bpy.context.scene.world
    if world and world.use_nodes and state.get("world"):
        background = world.node_tree.nodes.get("Background")
        if background:
            background.inputs[0].default_value = state["world"]
    for name, hidden in (state.get("hide") or {}).items():
        obj = bpy.data.objects.get(name)
        if obj:
            obj.hide_render = hidden
    for name, materials in (state.get("materials") or {}).items():
        obj = bpy.data.objects.get(name)
        if not obj or obj.type != "MESH":
            continue
        obj.data.materials.clear()
        for material in materials:
            if material:
                obj.data.materials.append(material)
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            obj.show_wire = False
            obj.show_all_edges = False
        if obj.type == "ARMATURE":
            obj.show_in_front = False


def apply_silhouette_mode():
    world = bpy.context.scene.world
    if world and world.use_nodes:
        background = world.node_tree.nodes.get("Background")
        if background:
            background.inputs[0].default_value = (0.0, 0.0, 0.0, 1.0)
            background.inputs[1].default_value = 1.0
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        material = bpy.data.materials.get("SilhouetteWhite") or bpy.data.materials.new("SilhouetteWhite")
        material.use_nodes = True
        principled = material.node_tree.nodes.get("Principled BSDF")
        if principled and "Base Color" in principled.inputs:
            principled.inputs["Base Color"].default_value = (1.0, 1.0, 1.0, 1.0)
            if "Emission" in principled.inputs:
                principled.inputs["Emission"].default_value = (1.0, 1.0, 1.0, 1.0)
            if "Emission Strength" in principled.inputs:
                principled.inputs["Emission Strength"].default_value = 1.0
        if obj.data.materials:
            obj.data.materials[0] = material
        else:
            obj.data.materials.append(material)


def apply_neutral_mode():
    world = bpy.context.scene.world
    if world and world.use_nodes:
        background = world.node_tree.nodes.get("Background")
        if background:
            background.inputs[0].default_value = (0.5, 0.5, 0.5, 1.0)
            background.inputs[1].default_value = 1.0
    for obj in bpy.context.scene.objects:
        if obj.type != "LIGHT":
            continue
        if hasattr(obj.data, "energy"):
            obj.data.energy = 80.0 if obj.data.type == "SUN" else 250.0
        if hasattr(obj.data, "color"):
            obj.data.color = (1.0, 1.0, 1.0)


def apply_wireframe_mode():
    world = bpy.context.scene.world
    if world and world.use_nodes:
        background = world.node_tree.nodes.get("Background")
        if background:
            background.inputs[0].default_value = (0.015, 0.016, 0.02, 1.0)
    material = bpy.data.materials.get("InspectionWire") or bpy.data.materials.new("InspectionWire")
    material.use_nodes = True
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    emission = nodes.new("ShaderNodeEmission")
    wire = nodes.new("ShaderNodeWireframe")
    wire.use_pixel_size = True
    wire.inputs[0].default_value = 1.0
    mix = nodes.new("ShaderNodeMixRGB")
    mix.inputs["Color1"].default_value = (0.008, 0.009, 0.012, 1.0)
    mix.inputs["Color2"].default_value = (0.92, 0.96, 1.0, 1.0)
    links.new(wire.outputs[0], mix.inputs["Fac"])
    links.new(mix.outputs["Color"], emission.inputs["Color"])
    links.new(emission.outputs[0], output.inputs["Surface"])
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        obj.data.materials.clear()
        obj.data.materials.append(material)


def inspection_emission(name, color, strength):
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    nodes.clear()
    output = nodes.new("ShaderNodeOutputMaterial")
    emission = nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = color
    emission.inputs["Strength"].default_value = strength
    links.new(emission.outputs[0], output.inputs["Surface"])
    return material


def apply_skeleton_mode():
    created = []
    glass = bpy.data.materials.get("InspectionSkeletonGlass") or bpy.data.materials.new("InspectionSkeletonGlass")
    glass.use_nodes = True
    principled = glass.node_tree.nodes.get("Principled BSDF")
    if principled:
        if "Base Color" in principled.inputs:
            principled.inputs["Base Color"].default_value = (0.18, 0.2, 0.24, 1.0)
        if "Alpha" in principled.inputs:
            principled.inputs["Alpha"].default_value = 0.22
        if "Roughness" in principled.inputs:
            principled.inputs["Roughness"].default_value = 0.35
    if hasattr(glass, "blend_method"):
        glass.blend_method = "BLEND"
    bone_material = inspection_emission("InspectionSkeletonBone", (1.0, 0.42, 0.12, 1.0), 6.0)
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        obj.data.materials.clear()
        obj.data.materials.append(glass)
    for obj in list(bpy.context.scene.objects):
        if obj.type != "ARMATURE" or not obj.data:
            continue
        matrix = obj.matrix_world
        for bone in list(obj.data.bones)[:MAX_BONES]:
            head = matrix @ bone.head_local
            tail = matrix @ bone.tail_local
            direction = tail - head
            length = direction.length
            if length < 1e-5:
                continue
            radius = max(0.008, min(0.028, length * 0.07))
            bpy.ops.mesh.primitive_cylinder_add(
                vertices=8, radius=radius, depth=length, location=(head + tail) * 0.5
            )
            cylinder = bpy.context.object
            cylinder.name = ("SkelOverlay_" + obj.name + "_" + bone.name)[:63]
            cylinder.rotation_mode = "QUATERNION"
            cylinder.rotation_quaternion = direction.to_track_quat("Z", "Y")
            cylinder.data.materials.clear()
            cylinder.data.materials.append(bone_material)
            created.append(cylinder.name)
    return created


def clear_skeleton_overlays(names):
    for name in list(names or []):
        obj = bpy.data.objects.get(name)
        if obj:
            bpy.data.objects.remove(obj, do_unlink=True)
    if isinstance(names, list):
        names.clear()


def image_pixels(path):
    image = bpy.data.images.load(str(path))
    width, height = int(image.size[0]), int(image.size[1])
    pixels = list(image.pixels)
    bpy.data.images.remove(image)
    return width, height, pixels


def render_contact_sheet(path, camera, center, offsets, width, height):
    scene = bpy.context.scene
    start = int(scene.frame_start)
    end = int(scene.frame_end)
    frames = [start, start + max(1, (end - start) // 2), end]
    camera.location = center + offsets["three-quarter"]
    look_at(camera, center)
    tiles = []
    tmp_paths = []
    try:
        for index, frame in enumerate(frames):
            tmp = path.parent / ("_contact_tile_" + str(index) + ".png")
            scene.frame_set(frame)
            scene.render.filepath = str(tmp)
            bpy.ops.render.render(write_still=True)
            tiles.append(image_pixels(tmp))
            tmp_paths.append(tmp)
        sheet_width = width * len(tiles)
        sheet = bpy.data.images.new("NinjaContactSheet", width=sheet_width, height=height, alpha=True)
        composed = [0.0] * (sheet_width * height * 4)
        for tile_index, (tile_width, tile_height, pixels) in enumerate(tiles):
            copy_width = min(width, tile_width)
            copy_height = min(height, tile_height)
            for y in range(copy_height):
                for x in range(copy_width):
                    src = (y * tile_width + x) * 4
                    dst = (y * sheet_width + tile_index * width + x) * 4
                    composed[dst:dst + 4] = pixels[src:src + 4]
        sheet.pixels = composed
        sheet.filepath_raw = str(path)
        sheet.file_format = "PNG"
        sheet.save()
        bpy.data.images.remove(sheet)
    finally:
        for tmp in tmp_paths:
            if tmp.exists():
                tmp.unlink()
    return {"width": width * max(1, len(frames)), "height": height, "frames": frames}


def attach_action_events_to_glb(path):
    data = path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        fail("BLENDER_GLB_INVALID")
    json_len = struct.unpack_from("<I", data, 12)[0]
    json_start = 20
    json_end = json_start + json_len
    if json_end > len(data):
        fail("BLENDER_GLB_INVALID")
    doc = json.loads(data[json_start:json_end].decode("utf-8"))
    events_by_name = {}
    for action in bpy.data.actions:
        raw = action.get("nyaninja_events")
        if not isinstance(raw, str) or not raw:
            continue
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, list):
            events_by_name[action.name] = {
                "events": parsed,
                "loop": action.get("nyaninja_loop") is True
            }
    changed = False
    for clip in doc.get("animations") or []:
        if not isinstance(clip, dict):
            continue
        bound = events_by_name.get(clip.get("name"))
        if not bound:
            continue
        extras = clip.get("extras") if isinstance(clip.get("extras"), dict) else {}
        extras["events"] = bound["events"]
        extras["loop"] = bound["loop"]
        clip["extras"] = extras
        changed = True
    if not changed:
        return
    encoded = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    encoded += b" " * ((4 - (len(encoded) % 4)) % 4)
    rest = data[json_end:]
    total = 12 + 8 + len(encoded) + len(rest)
    out = bytearray()
    out += struct.pack("<4sII", b"glTF", 2, total)
    out += struct.pack("<I4s", len(encoded), b"JSON")
    out += encoded
    out += rest
    path.write_bytes(bytes(out))


def op_export_glb(args, workspace):
    path = application_write_path(workspace, args.get("path") or "assets/application/export.glb", suffix=".glb")
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_animations=True, export_apply=True, export_extras=True)
    attach_action_events_to_glb(path)
    if not path.is_file() or path.stat().st_size < 12:
        fail("BLENDER_GLB_EXPORT_FAILED")
    data = path.read_bytes()
    if data[:4] != b"glTF":
        fail("BLENDER_GLB_INVALID")
    persist = persist_glb_chunks(workspace, path)
    observation = scene_observation()
    identity = workspace / "assets/application/export.identity.json"
    identity.parent.mkdir(parents=True, exist_ok=True)
    identity.write_text(json.dumps({
        "sha256": digest_bytes(data),
        "sceneDigest": observation["sceneDigest"],
        "contentDigest": observation["contentDigest"],
        "path": path.relative_to(workspace).as_posix(),
    }, sort_keys=True), encoding="utf-8")
    return {
        "path": path.relative_to(workspace).as_posix(),
        "sha256": digest_bytes(data),
        "bytes": len(data),
        "persist": persist,
        "sceneDigest": observation["sceneDigest"],
        "contentDigest": observation["contentDigest"],
    }


def mesh_required(name):
    obj = object_by_name(name)
    if obj.type != "MESH":
        fail("BLENDER_MESH_REQUIRED")
    return obj


def op_shade_smooth(args):
    obj = mesh_required(args.get("name"))
    select_only(obj)
    bpy.ops.object.shade_smooth()
    return {"name": obj.name, "shadeSmooth": True}


def op_shade_flat(args):
    obj = mesh_required(args.get("name"))
    select_only(obj)
    bpy.ops.object.shade_flat()
    return {"name": obj.name, "shadeSmooth": False}


def op_subdivision_surface(args):
    obj = mesh_required(args.get("name"))
    levels = args.get("levels", 1)
    if not isinstance(levels, int) or levels < 1 or levels > 3:
        fail("BLENDER_SUBSURF_INVALID")
    modifier = obj.modifiers.new(args.get("modifier") or "Subdivision", "SUBSURF")
    modifier.levels = levels
    modifier.render_levels = levels
    return {"name": obj.name, "modifier": modifier.name, "levels": levels}


def op_remesh(args):
    obj = mesh_required(args.get("name"))
    modifier = obj.modifiers.new(args.get("modifier") or "Remesh", "REMESH")
    modifier.mode = "VOXEL"
    voxel = float(args.get("voxelSize", 0.08))
    if not 0.01 <= voxel <= 0.5:
        fail("BLENDER_REMESH_INVALID")
    modifier.voxel_size = voxel
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    return {"name": obj.name, "vertices": len(obj.data.vertices)}


def op_boolean(args):
    target = mesh_required(args.get("name"))
    cutter = mesh_required(args.get("cutter"))
    operation = args.get("operation") or "UNION"
    if operation not in {"UNION", "DIFFERENCE", "INTERSECT"}:
        fail("BLENDER_BOOLEAN_INVALID")
    modifier = target.modifiers.new(args.get("modifier") or "Boolean", "BOOLEAN")
    modifier.operation = operation
    modifier.object = cutter
    bpy.context.view_layer.objects.active = target
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    if args.get("keepCutter") is not True:
        cutter.hide_set(True)
        cutter.hide_render = True
    return {"name": target.name, "operation": operation, "cutterHidden": args.get("keepCutter") is not True}


def op_bevel(args):
    obj = mesh_required(args.get("name"))
    modifier = obj.modifiers.new(args.get("modifier") or "Bevel", "BEVEL")
    width = float(args.get("width", 0.02))
    if not 0.001 <= width <= 0.2:
        fail("BLENDER_BEVEL_INVALID")
    modifier.width = width
    modifier.segments = int(args.get("segments", 2))
    return {"name": obj.name, "modifier": modifier.name}


def op_displace(args):
    obj = mesh_required(args.get("name"))
    modifier = obj.modifiers.new(args.get("modifier") or "Displace", "DISPLACE")
    strength = float(args.get("strength", 0.05))
    if not -0.5 <= strength <= 0.5:
        fail("BLENDER_DISPLACE_INVALID")
    modifier.strength = strength
    texture = bpy.data.textures.new(obj.name + "Displace", "CLOUDS")
    modifier.texture = texture
    return {"name": obj.name, "modifier": modifier.name}


def convert_active_to_mesh(name):
    obj = bpy.context.active_object
    select_only(obj)
    bpy.context.view_layer.update()
    bpy.ops.object.convert(target="MESH")
    mesh = bpy.context.active_object
    mesh.name = name
    if mesh.data:
        mesh.data.name = name
    if mesh.type != "MESH" or not mesh.data or len(mesh.data.vertices) < 1:
        fail("BLENDER_MESH_EMPTY")
    return mesh


def op_add_curve(args):
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    bpy.ops.curve.primitive_bezier_curve_add(location=vec3(args.get("location")))
    obj = bpy.context.active_object
    obj.name = name
    points = args.get("points")
    if obj.data:
        bevel = float(args.get("bevelDepth", 0.035))
        obj.data.bevel_depth = max(0.004, min(0.25, bevel))
        obj.data.bevel_resolution = int(args.get("bevelResolution", 3))
        obj.data.resolution_u = int(args.get("resolution", 12))
        if isinstance(points, list) and 2 <= len(points) <= 16:
            spline = obj.data.splines[0]
            spline.bezier_points.add(len(points) - 2)
            for index, point in enumerate(points):
                coord = vec3(point)
                spline.bezier_points[index].co = coord
                spline.bezier_points[index].handle_left_type = "AUTO"
                spline.bezier_points[index].handle_right_type = "AUTO"
            taper = args.get("taper")
            if isinstance(taper, (int, float)):
                radius = max(0.15, min(1.0, float(taper)))
                spline.bezier_points[0].radius = 1.0
                spline.bezier_points[-1].radius = radius
    mesh = convert_active_to_mesh(name)
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        mesh["semanticId"] = args.get("semanticId")[:63]
    ensure_object_budget()
    return {"name": mesh.name, "type": mesh.type, "points": len(points) if isinstance(points, list) else 2}


def op_add_metaball(args):
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    origin = vec3(args.get("location"))
    bpy.ops.object.metaball_add(type="BALL", location=origin)
    obj = bpy.context.active_object
    obj.name = name
    radius = float(args.get("radius", 0.6))
    radius = max(0.05, min(4.0, radius))
    if obj.data.elements:
        obj.data.elements[0].radius = radius
        obj.data.elements[0].co = (0.0, 0.0, 0.0)
    elements = args.get("elements")
    if isinstance(elements, list):
        if len(elements) > 12:
            fail("BLENDER_METABALL_INVALID")
        for spec in elements:
            if not isinstance(spec, dict):
                fail("BLENDER_METABALL_INVALID")
            element = obj.data.elements.new()
            element.co = vec3(spec.get("location"), (0.0, 0.0, 0.0))
            element.radius = max(0.04, min(4.0, float(spec.get("radius", radius * 0.55))))
            kind = spec.get("kind") or "BALL"
            if kind not in {"BALL", "CAPSULE", "ELLIPSOID"}:
                fail("BLENDER_METABALL_INVALID")
            element.type = kind
    # Default metaball resolution is coarser than a small requested radius and
    # converts to an empty mesh. Keep voxel size below the element radius.
    resolution = max(0.01, min(0.2, radius * 0.25))
    obj.data.resolution = resolution
    obj.data.render_resolution = resolution
    mesh = convert_active_to_mesh(name)
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        mesh["semanticId"] = args.get("semanticId")[:63]
    ensure_object_budget()
    return {"name": mesh.name, "type": mesh.type, "elements": 1 + (len(elements) if isinstance(elements, list) else 0)}


def evaluated_bvh(obj):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        mesh.transform(evaluated.matrix_world)
        mesh.calc_loop_triangles()
        verts = [vertex.co.copy() for vertex in mesh.vertices]
        polys = [tuple(triangle.vertices) for triangle in mesh.loop_triangles]
        if not verts or not polys:
            return None, []
        return BVHTree.FromPolygons(verts, polys), verts
    finally:
        evaluated.to_mesh_clear()


def world_bounds_z(obj):
    corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    return min(point.z for point in corners), max(point.z for point in corners)


def mesh_island_groups(obj, merge_distance=0.0001):
    # glTF import often splits vertices per face, so edge islands over-count.
    # Cluster evaluated world vertices that occupy the same solid.
    _tree, verts = evaluated_bvh(obj)
    if not verts:
        return [], []
    parent = list(range(len(verts)))

    def find(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(left, right):
        root_left, root_right = find(left), find(right)
        if root_left != root_right:
            parent[root_right] = root_left

    buckets = {}
    scale = 1.0 / max(merge_distance, 1e-6)
    for index, point in enumerate(verts):
        key = (round(point.x * scale), round(point.y * scale), round(point.z * scale))
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    neighbor = buckets.get((key[0] + dx, key[1] + dy, key[2] + dz))
                    if neighbor is not None:
                        union(index, neighbor)
        buckets[key] = index
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        if len(mesh.vertices) == len(verts):
            for edge in mesh.edges:
                union(edge.vertices[0], edge.vertices[1])
            for poly in mesh.polygons:
                face = list(poly.vertices)
                for offset in range(1, len(face)):
                    union(face[0], face[offset])
    finally:
        evaluated.to_mesh_clear()
    groups = {}
    for index in range(len(verts)):
        groups.setdefault(find(index), []).append(index)
    return verts, list(groups.values())


def mesh_island_count(obj, merge_distance=0.0001):
    verts, groups = mesh_island_groups(obj, merge_distance)
    return len(groups) if verts else 0


def lowest_evaluated_z(verts, obj):
    if verts:
        return min(point.z for point in verts)
    low, _high = world_bounds_z(obj)
    return low


def measure_object_grounding(obj, ground_z, contact):
    verts, groups = mesh_island_groups(obj) if obj.type == "MESH" else (evaluated_bvh(obj)[1], [])
    if obj.type != "MESH":
        low = lowest_evaluated_z(verts, obj)
        gap = low - ground_z
        grounded = abs(gap) <= contact
        island = {
            "index": 0,
            "lowestZ": round(low, 6),
            "gap": round(gap, 6),
            "grounded": grounded,
            "floating": not grounded,
            "vertices": len(verts),
        }
        return {
            "lowestZ": island["lowestZ"],
            "wholeObjectLowestZ": island["lowestZ"],
            "gap": island["gap"],
            "contact": grounded,
            "islands": 1,
            "islandMeasurements": [island],
            "floatingIslands": 0 if grounded else 1,
            "measurement": "evaluated_vertex",
        }
    if not groups:
        low = lowest_evaluated_z(verts, obj)
        gap = low - ground_z
        return {
            "lowestZ": round(low, 6),
            "wholeObjectLowestZ": round(low, 6),
            "gap": round(gap, 6),
            "contact": False,
            "islands": 0,
            "islandMeasurements": [],
            "floatingIslands": 0,
            "measurement": "per_island_evaluated_vertex",
        }
    islands = []
    for index, members in enumerate(groups):
        low = min(verts[member].z for member in members)
        gap = low - ground_z
        grounded = abs(gap) <= contact
        islands.append({
            "index": index,
            "lowestZ": round(low, 6),
            "gap": round(gap, 6),
            "grounded": grounded,
            "floating": not grounded,
            "vertices": len(members),
        })
    floating = [item for item in islands if item["floating"]]
    whole_low = min(item["lowestZ"] for item in islands)
    # Whole-object lowest Z is telemetry only. A grounded base cannot hide a
    # disconnected floating island such as an unattached arch.
    contact_ok = bool(islands) and not floating
    return {
        "lowestZ": round(whole_low, 6),
        "wholeObjectLowestZ": round(whole_low, 6),
        "gap": round(max(item["gap"] for item in islands), 6),
        "contact": contact_ok,
        "islands": len(islands),
        "islandMeasurements": islands,
        "floatingIslands": len(floating),
        "measurement": "per_island_evaluated_vertex",
    }


def op_measure_geometry(args):
    ground_z = float(args.get("groundZ", 0.0))
    contact = float(args.get("contactDistance", 0.02))
    meshes = [obj for obj in bpy.context.scene.objects if obj.type in {"MESH", "CURVE", "META", "SURFACE"} and not obj.hide_get()]
    trees = {}
    samples = {}
    instances = []
    for obj in meshes[:64]:
        tree, verts = evaluated_bvh(obj)
        trees[obj.name] = tree
        samples[obj.name] = verts
        grounding = measure_object_grounding(obj, ground_z, contact)
        instances.append({
            "name": obj.name,
            "semanticId": obj.get("semanticId") if isinstance(obj.get("semanticId"), str) else None,
            "islands": grounding["islands"],
            "lowestZ": grounding["lowestZ"],
            "wholeObjectLowestZ": grounding["wholeObjectLowestZ"],
            "floatingIslands": grounding["floatingIslands"],
            "islandMeasurements": grounding["islandMeasurements"],
            "vertices": len(verts),
        })
    pairs = []
    gaps = []
    for obj in meshes[:64]:
        grounding = measure_object_grounding(obj, ground_z, contact)
        pairs.append({
            "kind": "ground_contact",
            "subject": obj.name,
            "object": "ground",
            "gap": grounding["gap"],
            "contact": grounding["contact"] is True,
            "floatingIslands": grounding["floatingIslands"],
            "islandMeasurements": grounding["islandMeasurements"],
            "wholeObjectLowestZ": grounding["wholeObjectLowestZ"],
            "measurement": grounding["measurement"],
        })
    names = [obj.name for obj in meshes[:32]]
    for index, left in enumerate(names):
        for right in names[index + 1:]:
            tree_a = trees.get(left)
            tree_b = trees.get(right)
            overlap = bool(tree_a and tree_b and tree_a.overlap(tree_b))
            nearest = None
            # Both directions: a sparse mesh may have no vertex near the other surface.
            for tree, sampled in ((tree_a, samples.get(right)), (tree_b, samples.get(left))):
                if not tree or not sampled:
                    continue
                step = max(1, len(sampled) // 768)
                for point in sampled[::step]:
                    hit = tree.find_nearest(point)
                    if hit and hit[3] is not None and (nearest is None or hit[3] < nearest):
                        nearest = hit[3]
            penetrating = overlap
            separated = nearest is None or nearest > contact
            pairs.append({
                "kind": "non_penetration",
                "subject": left,
                "object": right,
                "a": left,
                "b": right,
                "penetrating": penetrating,
                "distance": None if nearest is None else round(nearest, 6),
            })
            if separated and not overlap:
                gaps.append({"a": left, "b": right, "distance": None if nearest is None else round(nearest, 6)})
            elif nearest is not None and nearest <= contact:
                gaps.append({"a": left, "b": right, "distance": round(nearest, 6), "touching": True})
    touching = [item for item in gaps if item.get("touching")]
    connected = len(names) <= 1 or (len(touching) >= max(0, len(names) - 1) and not any(
        item.get("distance") is not None and item.get("distance") > contact and not item.get("touching") for item in gaps
    ) and len(touching) > 0)
    # A construction is connected when every mesh touches at least one other mesh.
    adjacency = {name: set() for name in names}
    for item in touching:
        adjacency[item["a"]].add(item["b"])
        adjacency[item["b"]].add(item["a"])
    seen = set()
    if names:
        stack = [names[0]]
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            stack.extend(adjacency[current] - seen)
    connected = len(names) > 0 and len(seen) == len(names)
    observation = scene_observation()
    transitions = None
    fused = [obj for obj in meshes if isinstance(obj.get("fusedParts"), str) and obj.get("fusedParts")]
    if len(fused) == 1:
        transitions = geom.measure_fused_transitions(fused[0])
    elif fused:
        transitions = {
            "status": "measured",
            "assemblies": [geom.measure_fused_transitions(obj) for obj in fused[:8]],
            "hardTransitions": [item for obj in fused[:8] for item in geom.measure_fused_transitions(obj).get("hardTransitions", [])],
            "minNeckRatio": min((geom.measure_fused_transitions(obj).get("minNeckRatio") for obj in fused[:8] if geom.measure_fused_transitions(obj).get("minNeckRatio") is not None), default=None)
        }
    return {
        "status": "measured",
        "pairs": pairs,
        "connected": {"status": "measured", "connected": connected, "gaps": [item for item in gaps if not item.get("touching")][:24]},
        "instances": instances,
        "transitions": transitions,
        "sceneDigest": observation["sceneDigest"],
        "objectCount": len(names),
    }


def op_import_mesh(args, workspace):
    rel = args.get("path")
    suffix = Path(rel).suffix.lower() if isinstance(rel, str) else ""
    if suffix not in {".glb", ".gltf", ".obj"}:
        fail("BLENDER_IMPORT_INVALID")
    path = workspace_path(workspace, rel, suffix=suffix)
    if not path.is_file():
        if suffix == ".glb":
            path = restore_glb_from_chunks(workspace, rel)
        else:
            fail("BLENDER_FILE_MISSING")
    if suffix == ".obj":
        bpy.ops.wm.obj_import(filepath=str(path))
    else:
        # Debian Blender 3.4's glTF importer still uses the removed NumPy alias np.bool.
        if numpy_module is not None and not hasattr(numpy_module, "bool"):
            numpy_module.bool = bool
        bpy.ops.import_scene.gltf(filepath=str(path))
    imported = [obj.name for obj in bpy.context.selected_objects]
    ensure_object_budget()
    return {"imported": imported, "path": rel, "sha256": digest_path(path)}


def op_add_constraint(args):
    armature = object_by_name(args.get("armature"))
    if armature.type != "ARMATURE":
        fail("BLENDER_ARMATURE_REQUIRED")
    bone = armature.pose.bones.get(args.get("bone"))
    if bone is None:
        fail("BLENDER_BONE_MISSING")
    kind = args.get("kind") or "IK"
    if kind not in {"IK", "COPY_ROTATION", "LIMIT_ROTATION", "TRACK_TO"}:
        fail("BLENDER_CONSTRAINT_INVALID")
    constraint = bone.constraints.new(kind)
    if kind == "IK":
        constraint.chain_count = int(args.get("chainCount", 2))
    return {"armature": armature.name, "bone": bone.name, "kind": kind}


def op_add_shape_key(args):
    obj = mesh_required(args.get("name"))
    key_name = args.get("key") or "Key"
    if obj.data.shape_keys is None:
        obj.shape_key_add(name="Basis")
    block = obj.shape_key_add(name=key_name)
    value = float(args.get("value", 0.0))
    block.value = max(0.0, min(1.0, value))
    return {"name": obj.name, "key": block.name, "value": block.value}


def op_correct_weights(args):
    mesh = mesh_required(args.get("mesh"))
    if not mesh.vertex_groups:
        fail("BLENDER_WEIGHTS_MISSING")
    select_only(mesh)
    bpy.ops.object.mode_set(mode="WEIGHT_PAINT")
    bpy.ops.object.vertex_group_smooth(group_select_mode="ALL", factor=0.5, repeat=2)
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"mesh": mesh.name, "vertexGroups": [group.name for group in mesh.vertex_groups]}


def op_separate_loose(args):
    mesh = mesh_required(args.get("name"))
    select_only(mesh)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    ensure_object_budget()
    separated = [obj.name for obj in bpy.context.selected_objects if obj.type == "MESH"]
    return {"source": mesh.name, "separated": separated, "count": len(separated)}


def op_analyze_curvature(args):
    mesh = mesh_required(args.get("name"))
    data = mesh.data
    if not data.vertices or not data.edges:
        fail("BLENDER_CURVATURE_EMPTY")
    neighbors = {vertex.index: [] for vertex in data.vertices}
    for edge in data.edges:
        a, b = edge.vertices
        neighbors[a].append(b)
        neighbors[b].append(a)
    scores = []
    for vertex in data.vertices:
        linked = neighbors[vertex.index]
        if not linked:
            scores.append(0.0)
            continue
        normal = vertex.normal
        deviation = 0.0
        for index in linked:
            deviation += 1.0 - max(-1.0, min(1.0, normal.dot(data.vertices[index].normal)))
        scores.append(deviation / len(linked))
    ranked = sorted(range(len(scores)), key=lambda index: scores[index], reverse=True)
    high = [index for index in ranked[:32] if scores[index] >= 0.15]
    mean = sum(scores) / len(scores)
    return {
        "name": mesh.name,
        "vertices": len(scores),
        "meanCurvature": round(mean, 6),
        "maxCurvature": round(max(scores), 6),
        "highCurvatureVertices": high,
        "visualQuality": "not_run"
    }


def mesh_bounds_payload():
    bounds = bounds_payload()
    return bounds if isinstance(bounds, dict) else None


def pose_sample(armature, frame):
    bpy.context.scene.frame_set(frame)
    bones = []
    for bone in list(armature.pose.bones)[:MAX_BONES]:
        head = armature.matrix_world @ bone.head
        tail = armature.matrix_world @ bone.tail
        bones.append({
            "name": bone.name,
            "head": [round(head.x, 6), round(head.y, 6), round(head.z, 6)],
            "tail": [round(tail.x, 6), round(tail.y, 6), round(tail.z, 6)]
        })
    root = armature.matrix_world.translation
    return {
        "frame": frame,
        "bones": bones,
        "root": [round(root.x, 6), round(root.y, 6), round(root.z, 6)],
        "meshBounds": mesh_bounds_payload(),
        "objects": [
            {
                "name": obj.name,
                "worldLocation": [round(v, 6) for v in obj.matrix_world.translation],
            }
            for obj in list(bpy.context.scene.objects)[:64]
            if obj.type in {"MESH", "CURVE", "META", "SURFACE"}
        ],
    }


def bone_step(previous, current):
    return max(((Vector(a[end]) - Vector(b[end])).length
                for a, b in zip(previous["bones"], current["bones"])
                for end in ("head", "tail")), default=0.0)


def spread_frames(selected, candidates, budget):
    pending = sorted(set(candidates) - selected)
    count = min(len(pending), budget - len(selected))
    for i in range(count):
        selected.add(pending[round(i * (len(pending) - 1) / max(1, count - 1))])


def measure_contacts(args, armature, frames):
    # Explicit probes only. Cast a short vertical segment in the evaluated support's space.
    name = args.get("groundObject")
    points = args.get("contactPoints")
    if not name or not points:
        return [], "GROUND_OR_PROBES_MISSING"
    ground = bpy.context.scene.objects.get(name) if isinstance(name, str) else None
    if not ground or ground.type != "MESH":
        return [], "GROUND_MESH_MISSING"
    if not isinstance(points, list) or len(points) > 16:
        fail("BLENDER_CONTACT_POINTS_INVALID")
    probes = []
    for item in points:
        bone = item.get("bone") if isinstance(item, dict) else None
        if not isinstance(bone, str) or bone not in armature.pose.bones:
            return [], "CONTACT_BONE_MISSING"
        end = item.get("endpoint", "tail")
        if end not in ("head", "tail") or (bone, end) in probes:
            fail("BLENDER_CONTACT_POINTS_INVALID")
        probes.append((bone, end))
    result, previous = [], {}
    scene = bpy.context.scene
    fps = scene.render.fps / scene.render.fps_base
    offset = Vector((0, 0, 0.03))
    for frame in frames:
        scene.frame_set(frame)
        mesh = ground.evaluated_get(bpy.context.evaluated_depsgraph_get())
        matrix = mesh.matrix_world.copy()
        try:
            inverse = matrix.inverted()
        except ValueError:
            return [], "GROUND_TRANSFORM_INVALID"
        for bone, end in probes:
            point = armature.matrix_world @ getattr(armature.pose.bones[bone], end)
            origin = inverse @ (point + offset)
            ray = (inverse @ (point - offset)) - origin
            hit, local, normal, _ = mesh.ray_cast(origin, ray.normalized(), distance=ray.length)
            contact = hit and (inverse.to_3x3().transposed() @ normal).normalized().z > 0.1
            prior = previous.pop((bone, end), None)
            speed = None
            if contact:
                if prior and frame == prior[0] + 1:
                    speed = (matrix.to_3x3() @ (local - prior[1])).length * fps
                previous[bone, end] = (frame, local)
            result.append({"frame": frame, "bone": bone, "endpoint": end, "contact": contact,
                           "point": list(point), "relativeSpeed": speed,
                           "sliding": speed > 0.36 if speed is not None else None})
    return result, None


def discover_support(args, rig, start, end):
    """Suggest stationary windows only. Discovery never changes the active action."""
    report = {"status": "not_run", "windows": [], "intentVerified": False}
    if not args.get("armature") or not args.get("groundObject"):
        return dict(report, reason="NAMED_RIG_AND_GROUND_REQUIRED")
    if end - start >= 120:
        return dict(report, reason="SELECT_AT_MOST_120_FRAMES")
    probes = args.get("contactPoints")
    if probes is None:
        probes = [{"bone": b.name, "endpoint": "tail"} for b in rig.pose.bones if not b.children]
    if not isinstance(probes, list) or not 1 <= len(probes) <= 16:
        return dict(report, reason="SELECT_ONE_TO_SIXTEEN_PROBES")
    rows, reason = measure_contacts(dict(args, contactPoints=probes), rig, range(start, end + 1))
    if reason:
        return dict(report, reason=reason)
    windows = []
    for i, probe in enumerate(probes):
        run = []
        for row in rows[i::len(probes)] + [None]:
            if not row or not row["contact"] or row["sliding"]:
                if len(run) >= 3:
                    first, last = run[0]["frame"], run[-1]["frame"]
                    windows.append({"bone": probe["bone"], "endpoint": probe.get("endpoint", "tail"),
                                    "frameStart": first, "frameEnd": last,
                                    "peakSpeed": max(r["relativeSpeed"] for r in run[1:]),
                                    "needsShorterTrial": last - first >= 24})
                run = []
            if row and row["contact"]:
                run.append(row)
    windows.sort(key=lambda w: (w["frameStart"], w["bone"], w["endpoint"]))
    return dict(report, status="measured", armature=rig.name, groundObject=args["groundObject"],
                probes=len(probes), frames=end - start + 1, total=len(windows), windows=windows[:32])


def solve_two_bone(rig, lower, target):
    """Solve in armature space, using the original bend plane and no stretch."""
    upper = lower.parent
    root, joint, tip = upper.head.copy(), lower.head.copy(), lower.tail.copy()
    axis = (rig.matrix_world.inverted() @ target) - root
    distance, a, b = axis.length, (joint - root).length, (tip - joint).length
    if distance <= abs(a - b) + 1e-6 or distance >= a + b - 1e-6:
        return None, "IK_UNREACHABLE_OR_SINGULAR"
    axis.normalize()
    source = (tip - root).normalized()
    bend = (joint - root) - source * (joint - root).dot(source)
    if bend.length < 1e-6 or source.dot(axis) < -0.99999:
        return None, "IK_BEND_UNDEFINED"
    bend = source.rotation_difference(axis) @ bend
    along = (a*a + distance*distance - b*b) / (2 * distance)
    elbow = root + axis * along + bend.normalized() * math.sqrt(max(0, a*a - along*along))
    goal = root + axis * distance
    local_keys = []
    parent_pose = upper.parent.matrix.copy() if upper.parent else None
    for part, direction, position in ((upper, elbow-root, root), (lower, goal-elbow, elbow)):
        if any(abs(s - 1) > 1e-5 for s in part.matrix.to_scale()):
            return None, "IK_SCALED_CHAIN"
        delta = (part.tail - part.head).rotation_difference(direction)
        pose = delta.to_matrix().to_4x4() @ part.matrix
        pose.translation = position
        parent = dict(parent_matrix=parent_pose, parent_matrix_local=part.parent.bone.matrix_local) if part.parent else {}
        basis = part.bone.convert_local_to_pose(pose, part.bone.matrix_local, invert=True, **parent)
        rotation = basis.to_quaternion()
        if part.rotation_mode == "QUATERNION":
            if rotation.dot(part.rotation_quaternion) < 0:
                rotation.negate()
            local_keys.append((part, "rotation_quaternion", rotation))
        else:
            local_keys.append((part, "rotation_euler", rotation.to_euler(part.rotation_mode, part.rotation_euler)))
        parent_pose = pose
    return local_keys, None


def plant_trial(args, baseline):
    """Dry-run a single explicitly planted control. Never promote the trial action."""
    report = {"status": "not_run", "applied": False, "independentVerification": "not_run"}
    probes = args.get("contactPoints")
    if not args.get("armature") or not isinstance(probes, list) or len(probes) != 1:
        return dict(report, reason="ONE_EXPLICIT_PROBE_REQUIRED")
    coverage = baseline.get("coverage", {})
    start, end = coverage.get("start"), coverage.get("end")
    if not coverage.get("dense") or start == end or "frameStart" not in args or "frameEnd" not in args:
        return dict(report, reason="DENSE_PLANT_WINDOW_REQUIRED")
    if baseline.get("contactStatus") != "measured":
        return dict(report, reason=baseline.get("contactReason") or "NO_GROUND_EVIDENCE")
    rig = object_by_name(args["armature"])
    ground = object_by_name(args["groundObject"])
    bone = rig.pose.bones[probes[0]["bone"]]
    endpoint = probes[0].get("endpoint", "tail")
    action = rig.animation_data.action if rig.animation_data else None
    report.update(armature=rig.name, bone=bone.name, endpoint=endpoint, groundObject=ground.name,
                  frameStart=start, frameEnd=end, action=action.name if action else None)
    if not action or start < action.frame_range[0] or end > action.frame_range[1]:
        return dict(report, reason="ACTIVE_ACTION_RANGE_REQUIRED")
    ik = args.get("solver") == "two_bone"
    if args.get("solver", "translate") not in ("translate", "two_bone"):
        return dict(report, reason="UNKNOWN_PLANT_SOLVER")
    report["solver"] = "two_bone" if ik else "translate"
    if ik:
        if not bone.parent or endpoint != "tail":
            return dict(report, reason="IK_PARENT_AND_TAIL_REQUIRED")
        report["chain"] = [bone.parent.name, bone.name]
        for part in (bone.parent, bone):
            if (part.constraints or any(part.lock_rotation) or part.lock_rotation_w or
                    part.rotation_mode == "AXIS_ANGLE" or any(getattr(part, "use_ik_limit_" + ax) or
                    getattr(part, "lock_ik_" + ax) for ax in "xyz")):
                return dict(report, reason="IK_UNSUPPORTED_CONTROL")
    if ((not ik and (bone.bone.use_connect or any(bone.lock_location))) or bone.constraints or rig.animation_data.drivers
            or rig.animation_data.nla_tracks or ground.modifiers or ground.data.shape_keys or ground.parent == rig):
        return dict(report, reason="UNSUPPORTED_CONTROL_OR_SUPPORT")
    rows = baseline["contacts"]
    if not all(row["contact"] for row in rows):
        return dict(report, reason="CONTACT_LOST", missingFrames=[row["frame"] for row in rows if not row["contact"]])
    scene = bpy.context.scene
    targets, keys = [], []
    anchor = None
    for row in rows:
        scene.frame_set(row["frame"])
        world = ground.matrix_world.copy()
        point = Vector(row["point"])
        if anchor is None:
            anchor = world.inverted() @ point
        target = world @ anchor
        targets.append(target)
        # Calculate all keys on the original curves, before inserting any candidate keys.
        if ik:
            if (bone.head - bone.parent.tail).length > 1e-5:
                return dict(report, reason="IK_DISCONNECTED_CHAIN")
            solved, reason = solve_two_bone(rig, bone, target)
            if reason:
                return dict(report, reason=reason, failedFrame=row["frame"])
            keys.append((row["frame"], solved))
            continue
        pose = bone.matrix.copy()
        pose.translation += rig.matrix_world.inverted().to_3x3() @ (target - point)
        local = rig.convert_space(pose_bone=bone, matrix=pose, from_space="POSE", to_space="LOCAL")
        keys.append((row["frame"], [(bone, "location", local.translation.copy())]))

    def metrics(contacts):
        errors = [(Vector(row["point"]) - target).length for row, target in zip(contacts, targets)]
        return {"maxDrift": max(errors), "worstFrame": start + errors.index(max(errors)),
                "slidingSteps": sum(r["sliding"] is True for r in contacts),
                "contactFrames": sum(r["contact"] for r in contacts)}

    before = metrics(rows)
    report["before"] = before
    if before["maxDrift"] < 1e-5:
        return dict(report, reason="ALREADY_PLANTED")
    # Compare world-space endpoints independently of the contact metric.
    guard_frames = [f for f in (start - 1, end + 1) if action.frame_range[0] <= f <= action.frame_range[1]]
    def track():
        poses = {}
        for frame in [*range(start, end + 1), *guard_frames]:
            scene.frame_set(frame)
            poses[frame] = {(b.name, part): rig.matrix_world @ getattr(b, part)
                            for b in rig.pose.bones for part in ("head", "tail")}
        return poses

    if len(rig.pose.bones) > MAX_BONES:
        return dict(report, reason="RIG_COMPARISON_LIMIT")
    if ik:
        for frame in guard_frames:
            scene.frame_set(frame)
            keys.append((frame, [(part, attr, getattr(part, attr).copy()) for part, attr, _ in keys[0][1]]))
    original = track()
    saved_channels = [(part, attr, getattr(part, attr).copy()) for part, attr, _ in keys[0][1]]
    candidate = action.copy()
    try:
        rig.animation_data.action = candidate
        for frame, channels in keys:
            for part, attr, value in channels:
                setattr(part, attr, value)
                part.keyframe_insert(data_path=attr, frame=frame, group=part.name)
        trial, reason = measure_contacts(args, rig, range(start, end + 1))
        if reason or len(trial) != len(rows):
            return dict(report, reason=reason or "INCOMPLETE_COMPARISON")
        after = metrics(trial)
        reduced = (after["contactFrames"] == len(rows) and after["maxDrift"] < before["maxDrift"] - 1e-6
                   and after["slidingSteps"] <= before["slidingSteps"])
        changed = track()
        other, outside = 0.0, 0.0
        for frame, pose in original.items():
            for key, position in pose.items():
                distance = (changed[frame][key] - position).length
                if frame in guard_frames:
                    outside = max(outside, distance)
                elif key[0] != bone.name and not (ik and key == (bone.parent.name, "tail")):
                    other = max(other, distance)

        def travel(poses):
            return max((poses[f][key] - poses[start][key]).length
                       for f in range(start + 1, end + 1) for key in poses[start])

        issues = []
        if ik:
            def length(pose, name):
                return (pose[name, "head"] - pose[name, "tail"]).length
            stretch = max(abs(length(original[f], n) - length(changed[f], n))
                          for f in original for n in report["chain"])
            report["maxLengthDelta"] = stretch
            # An accurate tip can hide a knee flip. Compare the joint rotation steps to the source.
            def direction(poses, f, name):
                return (poses[f][name, "tail"] - poses[f][name, "head"]).normalized()
            peak = 0.0
            for f in original:
                if f-1 not in original:
                    continue
                for name in report["chain"]:
                    angles = [direction(poses, f, name).angle(direction(poses, f-1, name), math.pi)
                              for poses in (original, changed)]
                    peak = max(peak, math.degrees(angles[1] - angles[0]))
            report["maxAddedStepDegrees"] = peak
            if peak > 15:
                issues.append("ROTATION_STEP_SPIKE")
            if stretch > 1e-5:
                issues.append("SEGMENT_LENGTH_CHANGED")
            if after["maxDrift"] > 1e-4:
                issues.append("IK_TARGET_MISSED")
        if travel(original) > 1e-5 and travel(changed) <= 1e-5:
            issues.append("FROZEN_POSE")
        if outside > 1e-5:
            issues.append("OUTSIDE_WINDOW_CHANGED")
        if other > 1e-5:
            issues.append("OTHER_JOINTS_CHANGED")
        report.update(regressions=issues, boundaryFrames=guard_frames, maxOtherJointDelta=other,
                      maxOutsideDelta=outside, reviewable=reduced and not issues)
        return dict(report, status="measured", after=after, driftReduced=reduced,
                    reason="TRIAL_REGRESSION" if issues else ("PROBE_DRIFT_REDUCED" if reduced else "NO_MEASURED_IMPROVEMENT"))
    finally:
        rig.animation_data.action = action
        for part, attr, value in saved_channels:
            setattr(part, attr, value)
        bpy.data.actions.remove(candidate)


def op_sample_motion(args):
    scene = bpy.context.scene
    saved = scene.frame_current, scene.frame_subframe
    result = None
    try:
        result = sample_motion(args)
        if args.get("discoverContacts") is True and result.get("coverage"):
            coverage = result["coverage"]
            result["supportDiscovery"] = discover_support(args, object_by_name(result["armature"]), coverage["start"], coverage["end"])
        if args.get("plantTrial") is True:
            result["plantTrial"] = plant_trial(args, result)
    finally:
        scene.frame_set(saved[0], subframe=saved[1])
    if isinstance(result, dict):
        result["sceneDigest"] = scene_observation()["sceneDigest"]
    return result


def sample_motion(args):
    requested = args.get("armature")
    if requested:
        armature = object_by_name(requested)
    else:
        armature = next((obj for obj in bpy.context.scene.objects if obj.type == "ARMATURE"), None)
    if armature is None:
        return {"status": "not_run", "reason": "ARMATURE_MISSING", "samples": [], "contacts": [], "animationQuality": "not_run"}
    if armature.type != "ARMATURE":
        fail("BLENDER_ARMATURE_REQUIRED")
    scene = bpy.context.scene
    action = armature.animation_data.action if armature.animation_data else None
    start = int(args.get("frameStart", math.floor(action.frame_range[0]) if action else scene.frame_start))
    end = int(args.get("frameEnd", math.ceil(action.frame_range[1]) if action else scene.frame_end))
    if not -1048574 <= start <= end <= 1048574:
        fail("BLENDER_MOTION_RANGE_INVALID")
    frames = {start + round((end - start) * i / 6) for i in range(7)}
    if end - start < 24:
        frames.update(range(start, end + 1))
    elif action:
        keys = (round(p.co.x) for curve in action_fcurves(action) for p in curve.keyframe_points)
        spread_frames(frames, (f for f in keys if start <= f <= end), 16)
    samples = [pose_sample(armature, frame) for frame in sorted(frames)]
    suspicious = {s["frame"] for a, b in zip(samples, samples[1:])
                  if bone_step(a, b) > 0.04 for s in (a, b)}
    neighbors = (f + d for f in suspicious | {start, end} for d in (-1, 1) if start <= f + d <= end)
    spread_frames(frames, neighbors, 24)
    known = {s["frame"] for s in samples}
    samples.extend(pose_sample(armature, f) for f in sorted(frames - known))
    samples.sort(key=lambda s: s["frame"])
    contacts, reason = measure_contacts(args, armature, sorted(frames))
    loop_delta = 0.0
    if len(samples) > 1:
        loop_delta = bone_step(samples[0], samples[-1])
    return {
        "status": "measured",
        "armature": armature.name,
        "samples": samples,
        "contacts": contacts,
        "contactStatus": "not_run" if reason else "measured",
        "contactReason": reason,
        "groundObject": args.get("groundObject"),
        "clipPresent": action is not None,
        "fps": scene.render.fps / scene.render.fps_base,
        "coverage": {"start": start, "end": end, "dense": len(samples) == end - start + 1},
        "adaptiveFrames": [sample["frame"] for sample in samples],
        "loopDelta": round(loop_delta, 6),
        "interpenetration": "not_run",
        "assumedHumanoid": False,
        "animationQuality": "not_run"
    }


CANDIDATE_DIR = "assets/application/candidates"
BLEND_WRITE_SUFFIXES = {".blend", ".glb", ".gltf", ".png", ".jpg", ".jpeg", ".obj", ".fbx", ".stl"}
WORKSPACE_INVENTORY_SKIP = {
    "assets/application/request.json",
    "assets/application/result.json",
    "assets/application/blender_geom_lib.py",
    "assets/application/blender-bridge.py",
}


def _hex_digest(value, length=64):
    return isinstance(value, str) and len(value) == length and all(c in "0123456789abcdef" for c in value)


def _candidate_root(workspace, candidate_id):
    if not _hex_digest(candidate_id, 24):
        fail("BLENDER_CANDIDATE_INVALID")
    root = workspace / CANDIDATE_DIR / candidate_id
    if not root.resolve().is_relative_to(workspace.resolve()):
        fail("BLENDER_PATH_INVALID")
    return root


def _save_blend_copy(path, persist=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), copy=True, compress=True)
    if persist:
        persist_candidate_blend(path)


def _open_blend_file(path):
    if not path.is_file():
        if CANDIDATE_DIR in path.as_posix():
            restore_candidate_blend(path)
        else:
            fail("BLENDER_FILE_MISSING")
    bpy.ops.wm.open_mainfile(filepath=str(path))


def _workspace_inventory(workspace):
    found = {}
    for path in workspace.rglob("*"):
        if not path.is_file():
            continue
        relative = path.relative_to(workspace).as_posix()
        if relative in WORKSPACE_INVENTORY_SKIP or relative.startswith(CANDIDATE_DIR + "/"):
            continue
        found[relative] = digest_path(path)
    return found


def _temp_write_snapshot():
    found = {}
    for root in (Path("/tmp"), Path("/var/tmp")):
        if not root.is_dir():
            continue
        for path in root.iterdir():
            if path.is_file() and path.suffix.lower() in BLEND_WRITE_SUFFIXES:
                try:
                    stat = path.stat()
                except OSError:
                    continue
                found[str(path)] = (stat.st_mtime_ns, stat.st_size)
    return found


def _process_open_paths():
    found = set()
    fd_dir = Path("/proc/self/fd")
    if not fd_dir.is_dir():
        return found
    for entry in fd_dir.iterdir():
        try:
            found.add(str(entry.resolve()))
        except OSError:
            continue
    return found


def _external_artifact_opens(workspace):
    found = set()
    root = workspace.resolve()
    for raw in _process_open_paths():
        path = Path(raw)
        suffix = path.suffix.lower()
        raw_lower = str(path).lower()
        if suffix not in BLEND_WRITE_SUFFIXES and not any(raw_lower.endswith(item + "@") for item in BLEND_WRITE_SUFFIXES):
            continue
        try:
            resolved = path.resolve()
        except OSError:
            continue
        if resolved.is_relative_to(root):
            continue
        found.add(str(resolved))
        if str(resolved).endswith("@"):
            found.add(str(resolved)[:-1])
    return found


def _start_external_open_watch(workspace, log_path):
    """Watch this process for short-lived external artifact writes.

    Blender copy-saves keep the destination fd open for well under 2 ms and
    name it with a trailing '@'. The watcher must poll faster than that window
    and must not rewrite the log on every scan.
    """
    script = (
        "import os, sys, time\n"
        "pid, out, workspace = sys.argv[1], sys.argv[2], sys.argv[3]\n"
        "suffixes = {'.blend', '.glb', '.gltf', '.png', '.jpg', '.jpeg', '.obj', '.fbx', '.stl'}\n"
        "seen = set()\n"
        "fd_dir = '/proc/%s/fd' % pid\n"
        "prefix = workspace.rstrip('/') + '/'\n"
        "def dump():\n"
        "    handle = open(out, 'w')\n"
        "    handle.write('\\n'.join(sorted(seen)))\n"
        "    handle.close()\n"
        "dump()\n"
        "while os.path.exists(fd_dir):\n"
        "    try:\n"
        "        names = os.listdir(fd_dir)\n"
        "    except OSError:\n"
        "        break\n"
        "    changed = False\n"
        "    for name in names:\n"
        "        fd_path = os.path.join(fd_dir, name)\n"
        "        try:\n"
        "            target = os.readlink(fd_path)\n"
        "        except OSError:\n"
        "            continue\n"
        "        if not target.startswith('/'):\n"
        "            try:\n"
        "                target = os.path.realpath(fd_path)\n"
        "            except OSError:\n"
        "                continue\n"
        "        lower = target.lower()\n"
        "        matched = None\n"
        "        for suffix in suffixes:\n"
        "            if lower.endswith(suffix) or lower.endswith(suffix + '@'):\n"
        "                matched = target[:-1] if lower.endswith('@') else target\n"
        "                break\n"
        "        if matched is None or target.startswith(prefix) or matched.startswith(prefix):\n"
        "            continue\n"
        "        before = len(seen)\n"
        "        seen.add(target)\n"
        "        seen.add(matched)\n"
        "        if len(seen) != before:\n"
        "            changed = True\n"
        "    if changed:\n"
        "        dump()\n"
        "    time.sleep(0.0002)\n"
    )
    return subprocess.Popen(
        [sys.executable, "-c", script, str(os.getpid()), str(log_path), str(workspace.resolve())],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL
    )


def _stop_external_open_watch(watcher, log_path):
    if watcher.poll() is None:
        watcher.terminate()
        try:
            watcher.wait(timeout=1)
        except subprocess.TimeoutExpired:
            watcher.kill()
    seen = set()
    if log_path.is_file():
        seen.update(line for line in log_path.read_text(encoding="utf-8").splitlines() if line)
    return seen


def _process_wchar():
    try:
        for line in Path("/proc/self/io").read_text(encoding="utf-8").splitlines():
            if line.startswith("wchar:"):
                return int(line.split(":", 1)[1].strip())
    except (OSError, ValueError):
        return None
    return None


def _new_temp_writes(before, wrote=False):
    """Flag a new temp artifact only when this process wrote or opened it.

    Laboratory tests run concurrent Blender processes that share /tmp and
    /var/tmp. A blend created by another process is not a side effect of this
    script. Short raw writes can finish before an fd sample, so a rise in this
    process write count also attributes a new temp artifact to this script.
    """
    created = []
    after = _temp_write_snapshot()
    open_paths = _process_open_paths()
    current = ""
    if bpy.data.filepath:
        try:
            current = str(Path(bpy.data.filepath).resolve())
        except OSError:
            current = bpy.data.filepath
    for path, stamp in after.items():
        if before.get(path) == stamp:
            continue
        try:
            resolved = str(Path(path).resolve())
        except OSError:
            resolved = path
        if wrote or resolved in open_paths or resolved == current or path == current:
            created.append(path)
    return created


def _inventory_delta(before, after):
    changed = []
    for path, digest in after.items():
        if before.get(path) != digest:
            changed.append(path)
    for path in before:
        if path not in after:
            changed.append(path)
    return sorted(set(changed))


def _object_index(observation):
    return {item["name"]: item for item in observation.get("objects", [])}


def _material_fingerprint(name):
    mat = bpy.data.materials.get(name)
    if mat is None:
        return None
    color = tuple(round(float(channel), 6) for channel in mat.diffuse_color)
    nodes = []
    if mat.use_nodes and mat.node_tree:
        for node in mat.node_tree.nodes:
            nodes.append((node.bl_idname, node.name))
    return {
        "name": mat.name,
        "color": color,
        "metallic": round(float(mat.metallic), 6),
        "roughness": round(float(mat.roughness), 6),
        "useNodes": bool(mat.use_nodes),
        "nodes": nodes,
    }


def _scene_effects(before, after, before_fingerprints=None, after_fingerprints=None):
    previous = _object_index(before)
    current = _object_index(after)
    added = sorted(name for name in current if name not in previous)
    removed = sorted(name for name in previous if name not in current)
    changed = []
    unchanged = []
    mesh_regions = []
    materials = {"added": [], "removed": [], "changed": []}
    before_materials = {name for item in previous.values() for name in item.get("materials") or []}
    after_materials = {name for item in current.values() for name in item.get("materials") or []}
    materials["added"] = sorted(after_materials - before_materials)
    materials["removed"] = sorted(before_materials - after_materials)
    if before_fingerprints is None:
        before_fingerprints = {name: _material_fingerprint(name) for name in before_materials}
    if after_fingerprints is None:
        after_fingerprints = {name: _material_fingerprint(name) for name in after_materials}
    content_changed = {
        name for name in before_materials & after_materials
        if before_fingerprints.get(name) != after_fingerprints.get(name)
    }
    for name in sorted(set(previous) & set(current)):
        left, right = previous[name], current[name]
        material_changed = (
            left.get("materials") != right.get("materials")
            or any(item in content_changed for item in (left.get("materials") or []) + (right.get("materials") or []))
        )
        identity_changed = (
            left.get("meshIdentity") != right.get("meshIdentity")
            or left.get("worldBounds") != right.get("worldBounds")
            or material_changed
            or left.get("location") != right.get("location")
            or left.get("rotationEuler") != right.get("rotationEuler")
            or left.get("scale") != right.get("scale")
        )
        if identity_changed:
            changed.append(name)
            if left.get("type") == "MESH" or right.get("type") == "MESH":
                mesh_regions.append({
                    "name": name,
                    "verticesBefore": left.get("vertices"),
                    "verticesAfter": right.get("vertices"),
                    "polygonsBefore": left.get("polygons"),
                    "polygonsAfter": right.get("polygons"),
                    "meshIdentityBefore": left.get("meshIdentity"),
                    "meshIdentityAfter": right.get("meshIdentity"),
                })
            if material_changed:
                materials["changed"].append(name)
        else:
            unchanged.append(name)
    materials["changed"] = sorted(set(materials["changed"]) | {
        item["name"] for item in current.values()
        if any(name in content_changed for name in item.get("materials") or [])
    })
    for name in added:
        item = current[name]
        if item.get("type") == "MESH":
            mesh_regions.append({
                "name": name,
                "verticesBefore": 0,
                "verticesAfter": item.get("vertices"),
                "polygonsBefore": 0,
                "polygonsAfter": item.get("polygons"),
                "meshIdentityBefore": None,
                "meshIdentityAfter": item.get("meshIdentity"),
            })
    return {
        "objects": {"added": added, "removed": removed, "changed": changed},
        "materials": materials,
        "meshRegions": mesh_regions,
        "unchangedObjects": unchanged,
    }


def _preserve_objects(effects, before, after, names):
    previous = _object_index(before)
    current = _object_index(after)
    preserved = []
    for name in names:
        left, right = previous.get(name), current.get(name)
        if left is None or right is None:
            fail("BLENDER_SCRIPT_PRESERVATION_FAILED")
        if (left.get("meshIdentity") != right.get("meshIdentity")
                or left.get("worldBounds") != right.get("worldBounds")):
            fail("BLENDER_SCRIPT_PRESERVATION_FAILED")
        preserved.append(name)
    return {
        "unchangedObjects": effects["unchangedObjects"],
        "preservedObjects": preserved,
    }


def _verify_candidate(after, effects):
    reports = []
    for name in effects["objects"]["added"] + effects["objects"]["changed"]:
        obj = bpy.data.objects.get(name)
        if obj is None or obj.type != "MESH":
            continue
        report = geom.analyze_topology(obj)
        reports.append({
            "name": name,
            "closed": report.get("closed") is True,
            "components": report.get("components"),
            "nonManifoldEdges": report.get("nonManifoldEdges"),
            "boundaryEdges": report.get("boundaryEdges"),
            "vertices": report.get("vertices"),
        })
    return {
        "sceneDigest": after["sceneDigest"],
        "objectCount": after["objectCount"],
        "topology": reports,
        "visualQuality": "not_run",
    }


_ISOLATED_BLOCKED_WM_OPS = {"save_as_mainfile", "save_mainfile", "save_homefile"}


class _IsolatedWriteGuard:
    def __init__(self):
        self.attempted = []


class _IsolatedBpyProxy:
    """Expose Blender to isolated scripts while blocking file-writing operators.

    Direct assignment on bpy.ops.wm.save_as_mainfile does not intercept the
    operator. Isolated scripts receive this proxy instead of the real module.
    """

    def __init__(self, target, guard, kind="bpy"):
        object.__setattr__(self, "_target", target)
        object.__setattr__(self, "_guard", guard)
        object.__setattr__(self, "_kind", kind)

    def __getattr__(self, name):
        target = object.__getattribute__(self, "_target")
        guard = object.__getattribute__(self, "_guard")
        kind = object.__getattribute__(self, "_kind")
        if kind == "wm" and name in _ISOLATED_BLOCKED_WM_OPS:
            def blocked(*_args, **_kwargs):
                guard.attempted.append(name)
                fail("BLENDER_SCRIPT_SIDE_EFFECT")
            return blocked
        if kind == "export":
            def blocked_export(*_args, **_kwargs):
                guard.attempted.append(name)
                fail("BLENDER_SCRIPT_SIDE_EFFECT")
            return blocked_export
        value = getattr(target, name)
        if kind == "bpy" and name == "ops":
            return _IsolatedBpyProxy(value, guard, "ops")
        if kind == "ops" and name == "wm":
            return _IsolatedBpyProxy(value, guard, "wm")
        if kind == "ops" and (name.startswith("export_") or name == "export_scene"):
            return _IsolatedBpyProxy(value, guard, "export")
        return value


class _InProcessFdWatch:
    def __init__(self, workspace):
        self.workspace = str(Path(workspace).resolve())
        self.seen = set()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self._thread.start()

    def stop(self):
        self._stop.set()
        self._thread.join(timeout=1)
        self.seen.update(_external_artifact_opens(Path(self.workspace)))
        return set(self.seen)

    def _run(self):
        prefix = self.workspace.rstrip("/") + "/"
        fd_dir = "/proc/self/fd"
        suffixes = tuple(BLEND_WRITE_SUFFIXES)
        while not self._stop.is_set():
            try:
                names = os.listdir(fd_dir)
            except OSError:
                break
            for name in names:
                fd_path = os.path.join(fd_dir, name)
                try:
                    target = os.readlink(fd_path)
                except OSError:
                    continue
                lower = target.lower()
                matched = None
                for suffix in suffixes:
                    if lower.endswith(suffix) or lower.endswith(suffix + "@"):
                        matched = target[:-1] if lower.endswith("@") else target
                        break
                if matched is None or target.startswith(prefix) or matched.startswith(prefix):
                    continue
                self.seen.add(target)
                self.seen.add(matched)
            time.sleep(0.0002)


def _execute_isolated_source(path, source, inputs):
    guard = _IsolatedWriteGuard()
    allowed = {
        "bpy": _IsolatedBpyProxy(bpy, guard), "bmesh": bmesh, "math": math, "Vector": Vector, "Euler": Euler,
        "geom": geom, "blender_geom_lib": geom, "numpy": numpy_module,
    }
    namespace = {"__builtins__": {
        "range": range, "len": len, "min": min, "max": max, "float": float, "int": int,
        "str": str, "list": list, "dict": dict, "tuple": tuple, "zip": zip,
        "enumerate": enumerate, "abs": abs, "True": True, "False": False, "None": None,
        "bool": bool, "isinstance": isinstance, "getattr": getattr, "hasattr": hasattr,
        "setattr": setattr, "sorted": sorted, "reversed": reversed, "sum": sum,
        "any": any, "all": all, "print": print, "round": round,
    }, **allowed}

    def preloaded_import(name, globals=None, locals=None, fromlist=(), level=0):
        # ndarray reductions such as mean and std import this NumPy helper lazily.
        if not level and name in ("numpy.core._methods", "numpy._core._methods") and name in sys.modules:
            return sys.modules[name] if fromlist else numpy_module
        module = importable.get(name)
        if level or module is None:
            raise ImportError("BLENDER_SCRIPT_IMPORT_FORBIDDEN")
        return module

    importable = {name: allowed[name] for name in ("bpy", "bmesh", "math", "blender_geom_lib", "numpy")}
    importable.update({module.__name__: module for module in (bisect, collections, functools, heapq, itertools, operator, random, statistics)})
    namespace["__builtins__"].update({
        "__import__": preloaded_import, "ValueError": ValueError, "TypeError": TypeError, "KeyError": KeyError,
        "Exception": Exception, "set": set, "map": map, "filter": filter, "pow": pow,
        "IndexError": IndexError, "ZeroDivisionError": ZeroDivisionError, "RuntimeError": RuntimeError,
        "ArithmeticError": ArithmeticError, "AssertionError": AssertionError, "StopIteration": StopIteration,
        "next": next, "iter": iter, "divmod": divmod, "slice": slice, "frozenset": frozenset,
        "callable": callable, "repr": repr, "complex": complex, "issubclass": issubclass, "object": object,
    })
    namespace["__name__"] = "isolated_script"
    namespace["inputs"] = inputs if isinstance(inputs, dict) else {}
    try:
        exec(compile(source, str(path), "exec"), namespace)
    finally:
        if guard.attempted:
            fail("BLENDER_SCRIPT_SIDE_EFFECT")
    ensure_object_budget()
    output = namespace.get("result")
    if output is None:
        return None
    try:
        encoded = json.dumps(output, allow_nan=False, default=lambda value: value.tolist() if hasattr(value, "tolist") else str(value))
    except (TypeError, ValueError):
        fail("BLENDER_SCRIPT_RESULT_INVALID")
    if len(encoded) > 8000:
        fail("BLENDER_SCRIPT_RESULT_TOO_LARGE")
    return json.loads(encoded)


def _load_script_source(args, workspace, *, require_source):
    rel = args.get("path")
    if not isinstance(rel, str) or not rel.startswith("assets/application/scripts/") or not rel.endswith(".py"):
        fail("BLENDER_SCRIPT_PATH_INVALID")
    source_arg = args.get("source")
    if isinstance(source_arg, str) and source_arg:
        if len(source_arg.encode("utf-8")) > MAX_SCRIPT_BYTES:
            fail("BLENDER_SCRIPT_TOO_LARGE")
        path = workspace_path(workspace, rel, must_exist=False, suffix=".py")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source_arg, encoding="utf-8")
    else:
        path = workspace_path(workspace, rel, must_exist=require_source, suffix=".py")
        if not path.is_file() and not require_source:
            return rel, None, None
    source = path.read_text(encoding="utf-8")
    if len(source.encode("utf-8")) > MAX_SCRIPT_BYTES:
        fail("BLENDER_SCRIPT_TOO_LARGE")
    lowered = source.replace(" ", "")
    for token in BLOCKED_SCRIPT:
        if token.replace(" ", "") in lowered:
            fail("BLENDER_SCRIPT_FORBIDDEN")
    return rel, path, source


def _commit_isolated_candidate(args, workspace):
    rel, _, _ = _load_script_source(args, workspace, require_source=False)
    candidate_id = args.get("candidateId")
    expected_sha = args.get("expectedCandidateSha256")
    expected_baseline = args.get("expectedBaselineSceneDigest")
    if not _hex_digest(expected_sha) or not _hex_digest(expected_baseline):
        fail("BLENDER_CANDIDATE_INVALID")
    root = _candidate_root(workspace, candidate_id)
    blend_path = root / "candidate.blend"
    sidecar_path = root / "candidate.json"
    if not blend_path.is_file():
        restore_candidate_blend(blend_path)
    if not blend_path.is_file() or not sidecar_path.is_file():
        fail("BLENDER_FILE_MISSING")
    sidecar = json.loads(sidecar_path.read_text(encoding="utf-8"))
    live = scene_observation()
    if live["sceneDigest"] != expected_baseline or sidecar.get("baselineSceneDigest") != expected_baseline:
        fail("BLENDER_SCENE_DIGEST_MISMATCH")
    actual_sha = digest_path(blend_path)
    if actual_sha != expected_sha or sidecar.get("candidateSha256") != expected_sha:
        fail("BLENDER_CANDIDATE_DIGEST_MISMATCH")
    _open_blend_file(blend_path)
    committed = scene_observation()
    if committed["contentDigest"] != sidecar.get("candidateContentDigest"):
        fail("BLENDER_CANDIDATE_DIGEST_MISMATCH")
    return {
        "path": rel,
        "isolated": True,
        "transaction": "commit",
        "committed": True,
        "reexecuted": False,
        "candidateId": candidate_id,
        "candidateSha256": actual_sha,
        "candidateSceneDigest": committed["sceneDigest"],
        "candidateContentDigest": committed["contentDigest"],
        "baselineSceneDigest": expected_baseline,
        "sourceSha256": sidecar.get("sourceSha256"),
        "effects": sidecar.get("effects"),
        "preservation": sidecar.get("preservation"),
        "verification": sidecar.get("verification"),
        "result": sidecar.get("result"),
    }


def op_run_isolated_script(args, workspace):
    transaction = args.get("transaction") or "apply"
    if transaction not in {"apply", "prepare", "commit"}:
        fail("BLENDER_SCRIPT_TRANSACTION_INVALID")
    if transaction == "commit":
        return _commit_isolated_candidate(args, workspace)

    rel, path, source = _load_script_source(args, workspace, require_source=True)
    preserve = args.get("preserveObjects") if isinstance(args.get("preserveObjects"), list) else []
    if any(not isinstance(name, str) or not name for name in preserve) or len(preserve) > 32:
        fail("BLENDER_SCRIPT_PRESERVATION_FAILED")
    bpy.context.view_layer.update()
    baseline = scene_observation()
    original_filepath = bpy.data.filepath or ""
    if original_filepath and Path(original_filepath).resolve().is_relative_to((workspace / CANDIDATE_DIR).resolve()):
        original_filepath = ""
    expected_baseline = args.get("expectedBaselineSceneDigest")
    if expected_baseline is not None:
        if not _hex_digest(expected_baseline) or baseline["sceneDigest"] != expected_baseline:
            fail("BLENDER_SCENE_DIGEST_MISMATCH")
    source_sha = digest_bytes(source.encode("utf-8"))
    inputs_sha = digest_bytes(json.dumps(args.get("inputs") if isinstance(args.get("inputs"), dict) else {}, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    staging_id = digest_bytes((source_sha + ":" + baseline["sceneDigest"] + ":" + inputs_sha + ":staging").encode("utf-8"))[:24]
    root = _candidate_root(workspace, staging_id)
    root.mkdir(parents=True, exist_ok=True)
    baseline_blend = root / "baseline.blend"
    candidate_blend = root / "candidate.blend"
    _save_blend_copy(baseline_blend)
    baseline_materials = {mat.name: _material_fingerprint(mat.name) for mat in bpy.data.materials}
    files_before = _workspace_inventory(workspace)
    temp_before = _temp_write_snapshot()
    script_result = None
    candidate_id = staging_id

    def restore_baseline():
        if not baseline_blend.is_file():
            return
        _open_blend_file(baseline_blend)
        if original_filepath:
            target = Path(original_filepath)
            target.parent.mkdir(parents=True, exist_ok=True)
            _save_blend_copy(target)
            _open_blend_file(target)

    try:
        _open_blend_file(baseline_blend)
        baseline_digest = digest_path(baseline_blend)
        watch_log = root / "external-opens.txt"
        watcher = _start_external_open_watch(workspace, watch_log)
        deadline = time.time() + 1.0
        while not watch_log.is_file() and time.time() < deadline:
            time.sleep(0.01)
        if not watch_log.is_file() or watcher.poll() is not None:
            if watcher.poll() is None:
                watcher.kill()
            fail("BLENDER_SCRIPT_SIDE_EFFECT")
        in_process = _InProcessFdWatch(workspace)
        in_process.start()
        wchar_before = _process_wchar()
        try:
            script_result = _execute_isolated_source(path, source, args.get("inputs"))
        finally:
            opened_external = _stop_external_open_watch(watcher, watch_log)
            opened_external.update(in_process.stop())
            opened_external.update(_external_artifact_opens(workspace))
        wchar_after = _process_wchar()
        wrote = (
            isinstance(wchar_before, int)
            and isinstance(wchar_after, int)
            and wchar_after > wchar_before
        )
        leaked = _inventory_delta(files_before, _workspace_inventory(workspace))
        leaked.extend(_new_temp_writes(temp_before, wrote))
        leaked.extend(sorted(opened_external))
        if baseline_blend.is_file() and digest_path(baseline_blend) != baseline_digest:
            leaked.append(str(baseline_blend))
        current_file = bpy.data.filepath or ""
        if current_file:
            resolved = Path(current_file).resolve()
            if not resolved.is_relative_to(root.resolve()):
                leaked.append(current_file)
        if leaked:
            for item in leaked:
                leaked_path = Path(item)
                created = str(leaked_path) not in temp_before and item not in files_before
                if created and not leaked_path.resolve().is_relative_to(workspace.resolve()):
                    candidates = [leaked_path]
                    if str(leaked_path).endswith("@"):
                        candidates.append(Path(str(leaked_path)[:-1]))
                    for candidate in candidates:
                        if not candidate.is_file():
                            continue
                        try:
                            candidate.unlink()
                        except OSError:
                            pass
            fail("BLENDER_SCRIPT_SIDE_EFFECT")
        bpy.context.view_layer.update()
        after = scene_observation()
        after_materials = {mat.name: _material_fingerprint(mat.name) for mat in bpy.data.materials}
        effects = _scene_effects(baseline, after, baseline_materials, after_materials)
        preservation = _preserve_objects(effects, baseline, after, preserve)
        verification = _verify_candidate(after, effects)
        _save_blend_copy(candidate_blend)
        candidate_sha = digest_path(candidate_blend)
        _open_blend_file(candidate_blend)
        bpy.context.view_layer.update()
        rebound = scene_observation()
        if rebound["contentDigest"] != after["contentDigest"]:
            fail("BLENDER_CANDIDATE_DIGEST_MISMATCH")
        candidate_id = digest_bytes((
            source_sha + ":" + baseline["sceneDigest"] + ":" + inputs_sha + ":" + rebound["contentDigest"] + ":" + candidate_sha
        ).encode("utf-8"))[:24]
        final_root = _candidate_root(workspace, candidate_id)
        if final_root != root:
            staging_root = root
            final_root.mkdir(parents=True, exist_ok=True)
            for name in ("baseline.blend", "candidate.blend"):
                source_file = root / name
                if source_file.is_file():
                    (final_root / name).write_bytes(source_file.read_bytes())
            root = final_root
            baseline_blend = root / "baseline.blend"
            candidate_blend = root / "candidate.blend"
            shutil.rmtree(staging_root, ignore_errors=True)
            _open_blend_file(candidate_blend)
            bpy.context.view_layer.update()
            rebound = scene_observation()
        sidecar = {
            "schema": "nyaninja/isolated-script-candidate/v1",
            "candidateId": candidate_id,
            "path": rel,
            "sourceSha256": source_sha,
            "baselineSceneDigest": baseline["sceneDigest"],
            "candidateSceneDigest": rebound["sceneDigest"],
            "candidateContentDigest": rebound["contentDigest"],
            "candidateSha256": candidate_sha,
            "effects": effects,
            "preservation": preservation,
            "verification": verification,
            "result": script_result,
        }
        (root / "candidate.json").write_text(json.dumps(sidecar, sort_keys=True), encoding="utf-8")
    except Exception:
        restore_baseline()
        shutil.rmtree(root, ignore_errors=True)
        raise
    receipt = {
        "path": rel,
        "isolated": True,
        "transaction": transaction,
        "committed": transaction == "apply",
        "reexecuted": False,
        "candidateId": candidate_id,
        "candidateSha256": candidate_sha,
        "candidateSceneDigest": rebound["sceneDigest"],
        "candidateContentDigest": rebound["contentDigest"],
        "baselineSceneDigest": baseline["sceneDigest"],
        "sourceSha256": source_sha,
        "effects": effects,
        "preservation": preservation,
        "verification": verification,
        "filesChanged": [],
    }
    if script_result is not None:
        receipt["result"] = script_result
    if transaction == "prepare":
        persist_candidate_blend(candidate_blend)
        restore_baseline()
        restored = scene_observation()
        if restored["contentDigest"] != baseline["contentDigest"]:
            fail("BLENDER_SCENE_DIGEST_MISMATCH")
        receipt["committed"] = False
    elif original_filepath:
        target = Path(original_filepath)
        target.parent.mkdir(parents=True, exist_ok=True)
        _save_blend_copy(target)
        _open_blend_file(target)
        bpy.context.view_layer.update()
        restored = scene_observation()
        if restored["contentDigest"] != rebound["contentDigest"]:
            fail("BLENDER_CANDIDATE_DIGEST_MISMATCH")
    if transaction == "apply":
        # An applied candidate is already the live scene; keeping it would fill the workspace.
        shutil.rmtree(root, ignore_errors=True)
    return receipt


def _points(value, minimum=2, maximum=16):
    if not isinstance(value, list) or not minimum <= len(value) <= maximum:
        fail("BLENDER_POINTS_INVALID")
    return [list(vec3(item)) for item in value]


def _radii(value, count):
    if value is None:
        return [0.12] + [0.06] * max(0, count - 1)
    if not isinstance(value, list) or not value:
        fail("BLENDER_RADII_INVALID")
    numbers = []
    for item in value[:count]:
        if not isinstance(item, (int, float)) or not math.isfinite(item):
            fail("BLENDER_RADII_INVALID")
        numbers.append(max(0.004, min(1.5, float(item))))
    while len(numbers) < count:
        numbers.append(numbers[-1])
    return numbers


def op_add_loft(args):
    name = args.get("name")
    profiles = args.get("profiles")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    if not isinstance(profiles, list) or len(profiles) < 2 or len(profiles) > 24:
        fail("BLENDER_LOFT_INVALID")
    rings = []
    width = None
    for profile in profiles:
        if not isinstance(profile, list) or len(profile) < 3 or len(profile) > 32:
            fail("BLENDER_LOFT_INVALID")
        if width is None:
            width = len(profile)
        if len(profile) != width:
            fail("BLENDER_LOFT_INVALID")
        rings.append([list(vec3(point)) for point in profile])
    obj = geom.build_loft_object(name, rings, close_caps=args.get("closeCaps") is not False)
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args.get("semanticId")[:63]
    ensure_object_budget()
    return {"name": obj.name, "vertices": len(obj.data.vertices), "profiles": len(rings)}


def op_add_tube(args):
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    points = _points(args.get("points"))
    radii = _radii(args.get("radii"), len(points))
    if args.get("role") == "support_limb" or args.get("ground") is True:
        points, _target = geom.solve_ground_contact_points(points, radii, z_plane=float(args.get("groundZ", 0.0)))
    obj = geom.build_tube_object(
        name,
        points,
        radii,
        length_segments=int(args.get("lengthSegments", 16)),
        radial_segments=int(args.get("radialSegments", 12)),
        flute_freq=int(args.get("fluteFreq", 0)),
        flute_amp=float(args.get("fluteAmp", 0.0)),
        noise_amp=float(args.get("noiseAmp", 0.0)),
        start_flare=float(args.get("startFlare", 0.0)),
        end_flare=float(args.get("endFlare", 0.0)),
    )
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args.get("semanticId")[:63]
    ensure_object_budget()
    return {"name": obj.name, "vertices": len(obj.data.vertices), "points": points}


def _bounded(args, key, low, high, default=None):
    value = args.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        fail("BLENDER_GEOMETRY_ARGS_INVALID")
    return float(value)


def _editable_mesh(args, mutate=True):
    obj = mesh_required(args.get("name"))
    bpy.context.view_layer.update()
    if mutate and obj.data.users > 1:
        obj.data = obj.data.copy()
    return obj


def op_analyze_topology(args):
    return geom.analyze_topology(_editable_mesh(args, mutate=False))


def op_measure_features(args):
    obj = _editable_mesh(args, mutate=False)
    if not isinstance(obj.get("nyaninjaSdfSource"), str):
        fail("BLENDER_SDF_SOURCE_MISSING")
    return {
        "name": obj.name,
        "sceneDigest": scene_observation()["sceneDigest"],
        "meshIdentity": measured_mesh_identity(obj),
        "featureReport": geom.measure_feature_report(obj),
        "coverage": geom.measure_surface_coverage(obj),
        "visualQuality": "not_run"
    }


def op_measure_coverage(args):
    obj = _editable_mesh(args, mutate=False)
    if not isinstance(obj.get("nyaninjaSdfSource"), str):
        fail("BLENDER_SDF_SOURCE_MISSING")
    tolerance = args.get("tolerance")
    if tolerance is not None:
        if not isinstance(tolerance, (int, float)) or isinstance(tolerance, bool) or not math.isfinite(tolerance) or not 0.0 < float(tolerance) <= 10.0:
            fail("BLENDER_GEOMETRY_ARGS_INVALID")
        tolerance = float(tolerance)
    coverage = geom.measure_surface_coverage(obj, tolerance=tolerance)
    deviation = geom.measure_mesh_to_field_deviation(obj)
    return {
        "name": obj.name,
        "sceneDigest": scene_observation()["sceneDigest"],
        "meshIdentity": measured_mesh_identity(obj),
        "coverage": coverage,
        "deviation": deviation,
        "visualQuality": "not_run"
    }


def op_simplify_mesh(args):
    obj = _editable_mesh(args)
    ratio = _bounded(args, "ratio", 0.05, 1.0)
    limit = None if args.get("maxDeviation") is None else _bounded(args, "maxDeviation", 0.0, 100.0)
    return geom.simplify_mesh(obj, ratio, limit)


def op_refine_local(args):
    obj = _editable_mesh(args)
    tolerance = args.get("tolerance")
    max_vertices = args.get("maxVertices")
    if not isinstance(tolerance, (int, float)) or isinstance(tolerance, bool) or not math.isfinite(tolerance) or not 0.0 < float(tolerance) <= 10.0:
        fail("BLENDER_GEOMETRY_ARGS_INVALID")
    if not isinstance(max_vertices, int) or isinstance(max_vertices, bool) or not 64 <= max_vertices <= geom.FIELD_MESH_MAX_VERTICES:
        fail("BLENDER_GEOMETRY_ARGS_INVALID")
    preserved = []
    for other in bpy.context.scene.objects:
        if other.type == "MESH" and other.name != obj.name:
            preserved.append({
                "name": other.name,
                "meshIdentity": measured_mesh_identity(other)
            })
    center = args.get("center")
    radius = args.get("radius")
    if (center is None) != (radius is None):
        fail("BLENDER_GEOMETRY_ARGS_INVALID")
    if center is not None:
        center = vec3(center)
        if isinstance(radius, list):
            fail("BLENDER_GEOMETRY_ARGS_INVALID")
        radius = float(radius)
        if not math.isfinite(radius) or radius <= 0:
            fail("BLENDER_GEOMETRY_ARGS_INVALID")
    report = geom.refine_local(obj, float(tolerance), max_vertices, center=center, radius=radius)
    unchanged = []
    for item in preserved:
        other = bpy.data.objects.get(item["name"])
        if other is None or other.type != "MESH":
            fail("BLENDER_REFINEMENT_PRESERVATION_FAILED")
        if measured_mesh_identity(other) != item["meshIdentity"]:
            fail("BLENDER_REFINEMENT_PRESERVATION_FAILED")
        unchanged.append(item["name"])
    report["preservedObjects"] = unchanged
    report["peakMemoryBytes"] = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss) * 1024
    report["visualQuality"] = "not_run"
    report["tradeoff"]["peakMemoryBytes"] = report["peakMemoryBytes"]
    return report


def op_deform_region(args):
    obj = _editable_mesh(args)
    mode = args.get("mode", "offset")
    if args.get("center") is None:
        fail("BLENDER_GEOMETRY_ARGS_INVALID")
    center = vec3(args["center"])
    radius = args.get("radius")
    if isinstance(radius, list) and mode != "offset":
        radius = [_bounded({"r": value}, "r", 0.001, 100.0) for value in vec3(radius)]
    else:
        radius = _bounded(args, "radius", 0.001, 100.0)
    if mode == "offset":
        if args.get("offset") is None:
            fail("BLENDER_GEOMETRY_ARGS_INVALID")
        return geom.deform_region(obj, center, radius, vec3(args["offset"]))
    if mode == "refine":
        return geom.refine_region(obj, center, radius, int(_bounded(args, "cuts", 1, 3, 1)))
    if mode == "scale":
        factor = args.get("factor")
        factor = [_bounded({"f": value}, "f", 0.05, 10.0) for value in vec3(factor)] if isinstance(factor, list) \
            else _bounded(args, "factor", 0.05, 10.0)
        return geom.shape_region(obj, center, radius, mode, factor=factor)
    if mode == "inflate":
        return geom.shape_region(obj, center, radius, mode, amount=_bounded(args, "amount", -10.0, 10.0))
    if mode == "smooth":
        return geom.shape_region(obj, center, radius, mode, amount=_bounded(args, "amount", 0.0, 1.0, 0.5),
                                 iterations=int(_bounded(args, "iterations", 1, 20, 2)))
    if mode == "noise":
        return geom.shape_region(obj, center, radius, mode, amount=_bounded(args, "amount", -1.0, 1.0),
                                 frequency=_bounded(args, "frequency", 0.01, 1000.0, 8.0),
                                 octaves=int(_bounded(args, "octaves", 1, 8, 3)),
                                 seed=int(_bounded(args, "seed", 0, 100000, 0)))
    fail("BLENDER_GEOMETRY_ARGS_INVALID")


def op_repair_mesh(args):
    obj = _editable_mesh(args)
    before = geom.analyze_topology(obj)
    after = geom.repair_mesh(obj, _bounded(args, "mergeDistance", 0.0, 0.1, 0.0001), args.get("fillHoles", True) is not False)
    return {"name": obj.name, "before": before, "after": after}


def op_add_mesh(args):
    name = args.get("name")
    if not isinstance(name, str) or not name or len(name) > 63:
        fail("BLENDER_NAME_INVALID")
    vertices, faces = args.get("vertices"), args.get("faces")
    if not isinstance(vertices, list) or not isinstance(faces, list):
        fail("BLENDER_MESH_INVALID")
    obj = geom.build_mesh(name, vertices, faces)
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args["semanticId"][:63]
    ensure_object_budget()
    return {"name": obj.name, "vertices": len(obj.data.vertices), "faces": len(obj.data.polygons)}


def _sdf_primitives(args, default_k=0.08):
    primitives = args.get("primitives")
    if not isinstance(primitives, list) or not primitives or len(primitives) > 16:
        fail("BLENDER_SDF_INVALID")

    def number(value, low, high):
        if not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
            fail("BLENDER_SDF_INVALID")
        return float(value)

    def point(value):
        if value is None:
            fail("BLENDER_SDF_INVALID")
        return [number(v, -100.0, 100.0) for v in vec3(value)]

    smooth_k = number(args.get("smoothK", default_k), 0.0, 2.0)
    cleaned = []
    for spec in primitives:
        if not isinstance(spec, dict) or spec.get("mode", "union") not in {"union", "subtract", "intersect"}:
            fail("BLENDER_SDF_INVALID")
        kind = spec.get("kind")
        item = {"kind": kind, "mode": spec.get("mode", "union"), "smoothK": number(spec.get("smoothK", smooth_k), 0.0, 2.0)}
        if kind == "sphere":
            item.update(center=point(spec.get("center")), radius=number(spec.get("radius"), 0.001, 50.0))
        elif kind == "box":
            item.update(center=point(spec.get("center")), halfExtents=[number(v, 0.001, 50.0) for v in point(spec.get("halfExtents"))])
        elif kind in ("capsule", "cylinder"):
            item.update(start=point(spec.get("start")), end=point(spec.get("end")), radius=number(spec.get("radius"), 0.001, 50.0))
            if kind == "cylinder" and item["start"] == item["end"]:
                fail("BLENDER_SDF_INVALID")
        elif kind == "torus":
            item.update(center=point(spec.get("center")), majorRadius=number(spec.get("majorRadius"), 0.001, 50.0),
                        minorRadius=number(spec.get("minorRadius"), 0.001, 50.0))
        elif kind == "ellipsoid":
            item.update(center=point(spec.get("center")), radii=[number(v, 0.001, 50.0) for v in point(spec.get("radii"))])
        elif kind == "polyline":
            points = _points(spec.get("points"), 2, 24)
            radii = spec.get("radii")
            if not isinstance(radii, list) or len(radii) != len(points):
                fail("BLENDER_SDF_INVALID")
            item.update(points=[point(v) for v in points], radii=[number(v, 0.001, 50.0) for v in radii])
        elif kind == "sweep":
            points = _points(spec.get("points"), 2, 24)
            radii = spec.get("radii")
            if not isinstance(radii, list) or len(radii) != len(points):
                fail("BLENDER_SDF_INVALID")
            def series(name, low, high, default):
                values = spec.get(name)
                if values is None:
                    return [default] * len(points)
                if not isinstance(values, list) or not values:
                    fail("BLENDER_SDF_INVALID")
                if len(values) == 1:
                    return [number(values[0], low, high)] * len(points)
                if len(values) != len(points):
                    fail("BLENDER_SDF_INVALID")
                return [number(value, low, high) for value in values]
            item.update(
                points=[point(v) for v in points],
                radii=[number(v, 0.001, 50.0) for v in radii],
                eccentricities=series("eccentricities", 0.35, 3.0, 1.0),
                profiles=series("profiles", 1.4, 6.0, 2.0),
                twists=series("twists", -3.2, 3.2, 0.0),
            )
            if isinstance(spec.get("name"), str) and spec.get("name"):
                item["name"] = spec.get("name")[:63]
            if spec.get("ribs") is not None:
                item["ribs"] = int(number(spec.get("ribs"), 0, 16))
            if spec.get("ribAmp") is not None:
                item["ribAmp"] = number(spec.get("ribAmp"), 0.0, 0.25)
        else:
            fail("BLENDER_SDF_INVALID")
        cleaned.append(item)
    return cleaned, smooth_k


def _sdf_resolution(args, default=24):
    resolution = args.get("resolution", default)
    if isinstance(resolution, bool) or not isinstance(resolution, int) or resolution < 8 or resolution > 48:
        fail("BLENDER_SDF_INVALID")
    return resolution


def _sdf_receipt(obj, resolution):
    topology = geom.analyze_topology(obj)
    report = geom.field_mesh_report(obj) or {}
    coverage = None
    if numpy_module is not None and isinstance(obj.get("nyaninjaSdfSource"), str):
        coverage = geom.measure_surface_coverage(obj, reuse=False)
    feature_report = None if coverage is None else geom.measure_feature_report(obj, reuse=False)
    reuse = geom.computation_reuse_stats() if numpy_module is not None else None
    if reuse is not None:
        identity = geom.observation_identity(obj)
        compared = geom.compare_observation_identity(identity, identity, require=["sourceDigest", "meshIdentity", "capabilityVersion"])
        reuse = {**reuse, **identity, "identityState": compared["state"], "requiredIdentities": ["sourceDigest", "meshIdentity", "capabilityVersion"]}
    return {"name": obj.name, "vertices": len(obj.data.vertices), "resolution": resolution,
            "meshingResolution": int(obj.get("nyaninjaMeshingResolution", resolution)),
            "closed": topology.get("closed") is True,
            "components": topology.get("components"),
            "nonManifoldEdges": topology.get("nonManifoldEdges"),
            "deviation": report.get("deviation"),
            "coverage": coverage,
            "featureReport": feature_report,
            "finalVerification": None if coverage is None else "full",
            "computationReuse": reuse,
            "refinementLevels": report.get("refinementLevels", 0),
            "missedPrimitives": report.get("missedPrimitives", []),
            "estimatedExportBytes": len(obj.data.vertices) * 32 + len(obj.data.polygons) * 16}


def op_add_sdf_mesh(args):
    started = time.perf_counter()
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    resolution = _sdf_resolution(args)
    cleaned, smooth_k = _sdf_primitives(args)
    if cleaned[0]["mode"] != "union":
        fail("BLENDER_SDF_INVALID")
    tolerance = args.get("tolerance")
    if tolerance is not None:
        if not isinstance(tolerance, (int, float)) or not math.isfinite(tolerance) or not 0.0 <= tolerance <= 10.0:
            fail("BLENDER_SDF_INVALID")
        tolerance = float(tolerance)
    max_vertices = args.get("maxVertices")
    if max_vertices is not None and (not isinstance(max_vertices, int) or not 64 <= max_vertices <= geom.FIELD_MESH_MAX_VERTICES):
        fail("BLENDER_SDF_INVALID")
    obj = geom.build_sdf_mesh(name, cleaned, resolution=resolution, smooth_k=smooth_k, tolerance=tolerance, max_vertices=max_vertices)
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args.get("semanticId")[:63]
    obj["nyaninjaSdfIdentity"] = measured_mesh_identity(obj)
    ensure_object_budget()
    receipt = _sdf_receipt(obj, resolution)
    receipt["meshingElapsedMs"] = int((time.perf_counter() - started) * 1000)
    receipt["peakMemoryBytes"] = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss) * 1024
    receipt["tradeoff"] = {
        "resolution": resolution,
        "tolerance": tolerance,
        "maxVertices": max_vertices,
        "vertices": receipt["vertices"],
        "deviationP95": None if not isinstance(receipt.get("deviation"), dict) else receipt["deviation"].get("p95"),
        "coveragePercent": None if not isinstance(receipt.get("coverage"), dict) else receipt["coverage"].get("percent"),
        "coverageMissP95": None if not isinstance(receipt.get("coverage"), dict) else receipt["coverage"].get("missP95"),
        "volumeRatio": None if not isinstance(receipt.get("featureReport"), dict) else receipt["featureReport"].get("cavities", {}).get("volumeRatio"),
        "budgetSaturated": bool(max_vertices is not None and receipt["vertices"] >= max_vertices) or (
            max_vertices is None and receipt["vertices"] >= geom.FIELD_MESH_DEFAULT_BUDGET),
        "allocation": geom._vertex_allocation(obj) if numpy_module is not None else None,
        "peakMemoryBytes": receipt["peakMemoryBytes"],
        "meshingElapsedMs": receipt["meshingElapsedMs"],
        "estimatedExportBytes": receipt["estimatedExportBytes"],
        "visualQuality": "not_run"
    }
    return receipt


def op_edit_sdf_mesh(args):
    obj = mesh_required(args.get("name"))
    stored = obj.get("nyaninjaSdfSource")
    if not isinstance(stored, str):
        fail("BLENDER_SDF_SOURCE_MISSING")
    if obj.get("nyaninjaSdfIdentity") != measured_mesh_identity(obj):
        fail("BLENDER_SDF_SOURCE_MODIFIED")
    spec = json.loads(stored)
    resolution = _sdf_resolution(args, spec["resolution"])
    cleaned, _ = _sdf_primitives(args, spec["smoothK"])
    if len(spec["primitives"]) + len(cleaned) > 32:
        fail("BLENDER_SDF_INVALID")
    had_uv = bool(obj.data.uv_layers)
    geom.edit_sdf_mesh(obj, cleaned, resolution=resolution)
    obj["nyaninjaSdfIdentity"] = measured_mesh_identity(obj)
    receipt = _sdf_receipt(obj, resolution)
    receipt["primitives"] = len(spec["primitives"]) + len(cleaned)
    receipt["uvDiscarded"] = had_uv
    return receipt


def op_build_skeleton(args):
    name = args.get("name") or "Body"
    segments = args.get("segments")
    if not isinstance(name, str) or not name or not isinstance(segments, list) or not segments or len(segments) > 24:
        fail("BLENDER_SKELETON_INVALID")
    cleaned = []
    for spec in segments:
        if not isinstance(spec, dict):
            fail("BLENDER_SKELETON_INVALID")
        points = _points(spec.get("points"))
        cleaned.append({
            "name": spec.get("name"),
            "semanticId": spec.get("semanticId") or spec.get("name"),
            "role": spec.get("role") or "structural",
            "points": points,
            "radii": _radii(spec.get("radii"), len(points)),
            "lengthSegments": spec.get("lengthSegments", 16),
            "radialSegments": spec.get("radialSegments", 12),
            "fluteFreq": spec.get("fluteFreq", 0),
            "fluteAmp": spec.get("fluteAmp", 0.0),
            "noiseAmp": spec.get("noiseAmp", 0.0),
            "startFlare": spec.get("startFlare", 0.0),
            "endFlare": spec.get("endFlare", 0.18 if spec.get("role") == "support_limb" else 0.0),
        })
    obj, fused = geom.build_skeleton_object(
        name,
        cleaned,
        voxel_size=float(args.get("voxelSize", 0.045)),
        clamp_ground_z=args.get("groundZ", 0.0),
        surface_displace_strength=float(args.get("displace", 0.012)),
    )
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args.get("semanticId")[:63]
    ensure_object_budget()
    return {
        "name": obj.name,
        "vertices": len(obj.data.vertices),
        "fusedParts": fused,
        "components": geom.count_connected_components(obj),
    }


def op_unify_manifold(args):
    obj = mesh_required(args.get("name"))
    geom.apply_voxel_unify(
        obj,
        voxel_size=float(args.get("voxelSize", 0.045)),
        clamp_ground_z=args.get("groundZ"),
        surface_displace_strength=float(args.get("displace", 0.0)),
        uv_unwrap=args.get("uvUnwrap") is not False,
    )
    return {"name": obj.name, "vertices": len(obj.data.vertices), "components": geom.count_connected_components(obj)}


def op_solve_ground_contact(args):
    obj = mesh_required(args.get("name"))
    ground_z = float(args.get("groundZ", 0.0))
    geom.clamp_mesh_to_ground(obj, ground_z)
    low = min((obj.matrix_world @ vertex.co).z for vertex in obj.data.vertices)
    if low > ground_z + 0.002:
        obj.location.z -= (low - ground_z)
        bpy.context.view_layer.update()
        geom.clamp_mesh_to_ground(obj, ground_z)
    grounding = measure_object_grounding(obj, ground_z, 0.02)
    # Clamping vertices onto the plane is a construction convenience. It does
    # not prove attachment, support, or that disconnected upper parts sit on
    # the ground.
    return {
        "name": obj.name,
        "groundZ": ground_z,
        "lowestZ": grounding["lowestZ"],
        "wholeObjectLowestZ": grounding["wholeObjectLowestZ"],
        "floatingIslands": grounding["floatingIslands"],
        "islandMeasurements": grounding["islandMeasurements"],
        "contact": grounding["contact"] is True,
        "clamped": True,
        "attachmentProven": False,
        "clampIsNotAttachment": True,
        "clampIsNotGroundingProof": True,
    }


def op_add_chain(args):
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    anchor = vec3(args.get("anchor"), (0.0, 0.0, 1.2))
    drop = float(args.get("dropLength", 0.55))
    parent_name = args.get("parent") or "Body"
    if parent_name in bpy.data.objects:
        parent = object_by_name(parent_name)
        solved, drop, _clear = geom.find_clear_suspension_anchor(
            parent, anchor, drop, float(args.get("radius", 0.11)), float(args.get("height", 0.28)), 0.06
        )
        anchor = solved
    obj, bottom, links = geom.build_chain_object(name, anchor, drop)
    obj["chainBottom"] = [float(bottom.x), float(bottom.y), float(bottom.z)]
    if parent_name in bpy.data.objects:
        obj = geom.attach_chain_to_parent(obj, object_by_name(parent_name)) or obj
        obj["chainBottom"] = [float(bottom.x), float(bottom.y), float(bottom.z)]
    select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66.0))
    bpy.ops.object.mode_set(mode="OBJECT")
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        obj["semanticId"] = args.get("semanticId")[:63]
    attach_generated_object(obj, parent_name)
    ensure_object_budget()
    return {
        "name": obj.name,
        "anchor": [round(anchor.x, 6), round(anchor.y, 6), round(anchor.z, 6)],
        "bottom": [round(bottom.x, 6), round(bottom.y, 6), round(bottom.z, 6)],
        "linkCount": links,
        "dropLength": drop,
    }


def op_add_suspended_payload(args):
    name = args.get("name")
    if not isinstance(name, str) or not name:
        fail("BLENDER_NAME_INVALID")
    hook = vec3(args.get("hook"), (0.0, 0.0, 0.8))
    parent_name = args.get("parent")
    clearance = None
    if isinstance(parent_name, str) and parent_name in bpy.data.objects:
        parent = object_by_name(parent_name)
        anchor, drop, clearance = geom.find_clear_suspension_anchor(
            parent,
            vec3(args.get("anchor"), (hook.x, hook.y, hook.z + float(args.get("dropLength", 0.55)))),
            float(args.get("dropLength", 0.55)),
            float(args.get("radius", 0.11)),
            float(args.get("height", 0.28)),
        )
        hook = Vector((anchor.x, anchor.y, anchor.z - drop))
    chain_name = args.get("chain")
    if isinstance(chain_name, str) and chain_name in bpy.data.objects:
        chain = object_by_name(chain_name)
        stored = chain.get("chainBottom")
        if isinstance(stored, (list, tuple)) and len(stored) >= 3:
            hook = Vector((float(stored[0]), float(stored[1]), float(stored[2]) + 0.02))
        else:
            verts = [chain.matrix_world @ vertex.co for vertex in chain.data.vertices]
            lowest = min(point.z for point in verts)
            bottom = [point for point in verts if point.z <= lowest + 0.03]
            hook = Vector((
                sum(point.x for point in bottom) / len(bottom),
                sum(point.y for point in bottom) / len(bottom),
                lowest + 0.03,
            ))
    objs = geom.build_suspended_payload(
        name,
        hook,
        height=float(args.get("height", 0.28)),
        radius=float(args.get("radius", 0.11)),
        sides=int(args.get("sides", 6)),
        style=args.get("style") or "ribbed_enclosure",
    )
    if isinstance(args.get("semanticId"), str) and args.get("semanticId"):
        objs["frame"]["semanticId"] = args.get("semanticId")[:63]
    if isinstance(parent_name, str):
        for mesh_name in (objs["frame"].name, objs["glass"].name, objs["core"].name):
            attach_generated_object(bpy.data.objects.get(mesh_name), parent_name)
    for mesh_name in (objs["frame"].name, objs["glass"].name, objs["core"].name):
        mesh = bpy.data.objects.get(mesh_name)
        if mesh and mesh.type == "MESH":
            select_only(mesh)
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.smart_project(angle_limit=math.radians(66.0))
            bpy.ops.object.mode_set(mode="OBJECT")
    ensure_object_budget()
    return {
        "name": name,
        "frame": objs["frame"].name,
        "glass": objs["glass"].name,
        "core": objs["core"].name,
        "hook": objs["hook"],
        "clearance": None if clearance is None else round(float(clearance), 6),
    }


def op_apply_surface_material(args):
    target = args.get("object") or args.get("name")
    obj = mesh_required(target)
    style = args.get("style") or "organic_fissured"
    if style not in {"organic_fissured", "weathered_metal", "transmissive_enclosure", "emissive_core", "ground"}:
        fail("BLENDER_MATERIAL_STYLE_INVALID")
    color = rgb(args.get("color"), (0.62, 0.62, 0.64))[:3]
    material = geom.make_surface_material(args.get("material") or (obj.name + "Surface"), style=style, base_color=color)
    geom.assign_material(obj, material)
    baked = None
    if args.get("bake") is True:
        baked = geom.bake_pbr_for_export(obj, int(_bounded(args, "bakeSize", 64, 1024, 256)))
    return {"name": obj.name, "material": material.name, "style": style, "bake": baked}


def op_verify_structure(args):
    body = mesh_required(args.get("name") or args.get("body") or "Body")
    supports = args.get("supports") if isinstance(args.get("supports"), list) else []
    assemblies = []
    for item in args.get("suspended") or []:
        if not isinstance(item, dict):
            continue
        chain = bpy.data.objects.get(item.get("chain")) if item.get("chain") else None
        payload = {}
        if item.get("frame"):
            payload["frame"] = bpy.data.objects.get(item.get("frame"))
        if item.get("glass"):
            payload["glass"] = bpy.data.objects.get(item.get("glass"))
        assemblies.append({
            "name": item.get("name"),
            "anchor": item.get("anchor") or [0.0, 0.0, 1.0],
            "chain_obj": chain,
            "payload_objs": payload,
            "link_count": item.get("linkCount"),
        })
    report = geom.verify_structure(body, supports, assemblies, ground_z=float(args.get("groundZ", 0.0)))
    report["status"] = "measured"
    return report


OPS = {
    "reset_scene": lambda args, workspace: op_reset_scene(args),
    "open_blend": op_open_blend,
    "save_blend": op_save_blend,
    "add_primitive": lambda args, workspace: op_add_primitive(args),
    "transform": lambda args, workspace: op_transform(args),
    "join": lambda args, workspace: op_join(args),
    "subdivide": lambda args, workspace: op_subdivide(args),
    "extrude": lambda args, workspace: op_extrude(args),
    "add_material": lambda args, workspace: op_add_material(args),
    "uv_unwrap": lambda args, workspace: op_uv_unwrap(args),
    "geometry_nodes": lambda args, workspace: op_geometry_nodes(args),
    "add_armature": lambda args, workspace: op_add_armature(args),
    "bind_mesh": lambda args, workspace: op_bind_mesh(args),
    "add_action": lambda args, workspace: op_add_action(args),
    "add_camera": lambda args, workspace: op_add_camera(args),
    "add_light": lambda args, workspace: op_add_light(args),
    "render_views": op_render_views,
    "export_glb": op_export_glb,
    "inspect": lambda args, workspace: scene_observation(),
    "shade_smooth": lambda args, workspace: op_shade_smooth(args),
    "shade_flat": lambda args, workspace: op_shade_flat(args),
    "subdivision_surface": lambda args, workspace: op_subdivision_surface(args),
    "remesh": lambda args, workspace: op_remesh(args),
    "boolean": lambda args, workspace: op_boolean(args),
    "bevel": lambda args, workspace: op_bevel(args),
    "displace": lambda args, workspace: op_displace(args),
    "add_curve": lambda args, workspace: op_add_curve(args),
    "add_metaball": lambda args, workspace: op_add_metaball(args),
    "import_mesh": op_import_mesh,
    "add_constraint": lambda args, workspace: op_add_constraint(args),
    "add_shape_key": lambda args, workspace: op_add_shape_key(args),
    "correct_weights": lambda args, workspace: op_correct_weights(args),
    "sample_motion": lambda args, workspace: op_sample_motion(args),
    "run_isolated_script": op_run_isolated_script,
    "separate_loose": lambda args, workspace: op_separate_loose(args),
    "analyze_curvature": lambda args, workspace: op_analyze_curvature(args),
    "measure_geometry": lambda args, workspace: op_measure_geometry(args),
    "add_tube": lambda args, workspace: op_add_tube(args),
    "add_loft": lambda args, workspace: op_add_loft(args),
    "build_skeleton": lambda args, workspace: op_build_skeleton(args),
    "unify_manifold": lambda args, workspace: op_unify_manifold(args),
    "solve_ground_contact": lambda args, workspace: op_solve_ground_contact(args),
    "add_chain": lambda args, workspace: op_add_chain(args),
    "add_suspended_payload": lambda args, workspace: op_add_suspended_payload(args),
    "apply_surface_material": lambda args, workspace: op_apply_surface_material(args),
    "verify_structure": lambda args, workspace: op_verify_structure(args),
    "add_sdf_mesh": lambda args, workspace: op_add_sdf_mesh(args),
    "edit_sdf_mesh": lambda args, workspace: op_edit_sdf_mesh(args),
    "add_mesh": lambda args, workspace: op_add_mesh(args),
    "analyze_topology": lambda args, workspace: op_analyze_topology(args),
    "measure_coverage": lambda args, workspace: op_measure_coverage(args),
    "measure_features": lambda args, workspace: op_measure_features(args),
    "simplify_mesh": lambda args, workspace: op_simplify_mesh(args),
    "deform_region": lambda args, workspace: op_deform_region(args),
    "refine_local": lambda args, workspace: op_refine_local(args),
    "repair_mesh": lambda args, workspace: op_repair_mesh(args),
}


SCOPE_DOMAINS = ("topology", "bounds", "materials", "rig", "uv", "placement", "animation")


def _scope_points(obj):
    return [tuple(round(c, 5) for c in obj.matrix_world @ v.co) for v in obj.data.vertices]


def _scope_bounds(points):
    if not points:
        return None
    return [min(p[i] for p in points) for i in range(3)] + [max(p[i] for p in points) for i in range(3)]


def _scope_material_content(obj):
    rows = []
    for slot in obj.material_slots:
        mat = slot.material
        if mat is None:
            rows.append(None)
            continue
        nodes = []
        if mat.use_nodes and mat.node_tree:
            for node in sorted(mat.node_tree.nodes, key=lambda n: n.name):
                values = []
                for socket in node.inputs:
                    default = getattr(socket, "default_value", None)
                    try:
                        default = [round(float(x), 6) for x in default]
                    except TypeError:
                        default = default if isinstance(default, (int, float, str, bool, type(None))) else str(default)
                    values.append((socket.identifier, default))
                image = getattr(node, "image", None)
                nodes.append((node.name, node.bl_idname, values, image.name if image else None,
                              [digest_bytes(p.packed_file.data) for p in image.packed_files] if image else None))
            links = sorted((l.from_node.name, l.from_socket.identifier, l.to_node.name, l.to_socket.identifier) for l in mat.node_tree.links)
        else:
            links = []
        rows.append((mat.name, [round(c, 6) for c in mat.diffuse_color], mat.metallic, mat.roughness, nodes, links))
    return digest_bytes(json.dumps(rows, default=str).encode())


def _scope_snapshot(scope):
    bpy.context.view_layer.update()
    objects = {}
    for obj in bpy.context.scene.objects:
        domains, incomplete = scene_domains([obj])
        row = {"domains": domains, "incomplete": incomplete,
               "extra": digest_bytes(json.dumps([obj.type, obj.parent.name if obj.parent else None, bool(obj.hide_get()),
                                                 obj.get("semanticId") if isinstance(obj.get("semanticId"), str) else None]).encode())}
        if obj.type == "MESH" and obj.name in scope["objects"]:
            points = _scope_points(obj)
            row.update(points=points, bounds=_scope_bounds(points), topology=geom.analyze_topology(obj),
                       materialContent=_scope_material_content(obj),
                       rigNames=([g.name for g in obj.vertex_groups], [(m.type, m.object.name if getattr(m, "object", None) else None)
                                                                       for m in obj.modifiers if m.type == "ARMATURE"]),
                       uvNames=[layer.name for layer in obj.data.uv_layers])
        objects[obj.name] = row
    domains, incomplete = scene_domains()
    return {"objects": objects, "domains": domains, "incomplete": incomplete}


def parse_change_scope(scope):
    if not isinstance(scope, dict):
        fail("BLENDER_SCOPE_INVALID")
    objects = scope.get("objects", [])
    if not isinstance(objects, list) or len(objects) > 64 or any(not isinstance(n, str) or not n for n in objects):
        fail("BLENDER_SCOPE_INVALID")
    preserve = scope.get("preserve", [])
    if not isinstance(preserve, list) or any(item not in SCOPE_DOMAINS for item in preserve):
        fail("BLENDER_SCOPE_INVALID")
    region = scope.get("region")
    if region is not None:
        if not isinstance(region, dict) or region.get("center") is None:
            fail("BLENDER_SCOPE_INVALID")
        radius = region.get("radius")
        radii = list(vec3(radius)) if isinstance(radius, list) else [_bounded(region, "radius", 0.001, 100.0)] * 3
        if any(r <= 0 for r in radii):
            fail("BLENDER_SCOPE_INVALID")
        region = {"center": list(vec3(region["center"])), "radii": radii}
    return {"objects": list(objects), "preserve": list(preserve), "region": region,
            "allowAdded": scope.get("allowAdded") is True, "allowRemoved": scope.get("allowRemoved") is True,
            "boundsTolerance": _bounded(scope, "boundsTolerance", 0.0, 100.0, 0.0)}


def evaluate_change_scope(scope, before):
    after = _scope_snapshot(scope)
    allowed = set(scope["objects"])
    violations, changed = [], []
    old, new = before["objects"], after["objects"]
    added = sorted(set(new) - set(old))
    removed = sorted(set(old) - set(new))
    if added and not scope["allowAdded"]:
        violations += [{"object": n, "reason": "OBJECT_ADDED"} for n in added]
    for n in removed:
        if n not in allowed or not scope["allowRemoved"]:
            violations.append({"object": n, "reason": "OBJECT_REMOVED"})
    for n in sorted(set(old) & set(new)):
        a, b = old[n], new[n]
        diffs = [k for k in a["domains"] if a["domains"][k] != b["domains"][k]]
        if a["extra"] != b["extra"]:
            diffs.append("object")
        if not diffs:
            continue
        changed.append(n)
        if n not in allowed:
            violations.append({"object": n, "reason": "OUTSIDE_SCOPE", "domains": diffs})
            continue
        for domain in scope["preserve"]:
            if domain in ("topology", "bounds", "animation"):
                continue
            if domain in a["incomplete"] or domain in b["incomplete"]:
                violations.append({"object": n, "reason": "UNMEASURED", "domain": domain})
            elif domain in diffs:
                # Retopology rewrites per-face and per-vertex arrays; compare the bindings themselves.
                retopo = "points" in a and len(a["points"]) != len(b["points"])
                key = {"materials": "materialContent", "rig": "rigNames", "uv": "uvNames"}.get(domain)
                if retopo and key and a[key] == b[key]:
                    continue
                violations.append({"object": n, "reason": "DOMAIN_CHANGED", "domain": domain})
        if "points" not in a or "points" not in b:
            continue
        if "topology" in scope["preserve"]:
            ta, tb = a["topology"], b["topology"]
            worse = [k for k in ("nonManifoldEdges", "boundaryEdges", "inconsistentNormalEdges", "degenerateFaces", "looseVertices", "components")
                     if (tb.get(k) or 0) > (ta.get(k) or 0)]
            if ta.get("normalsOutward") is True and tb.get("normalsOutward") is not True:
                worse.append("normalsOutward")
            if worse:
                violations.append({"object": n, "reason": "TOPOLOGY_REGRESSED", "metrics": worse})
        if "bounds" in scope["preserve"] and a["bounds"] and b["bounds"]:
            shift = max(abs(x - y) for x, y in zip(a["bounds"], b["bounds"]))
            if shift > scope["boundsTolerance"] + 1e-5:
                violations.append({"object": n, "reason": "BOUNDS_CHANGED", "shift": round(shift, 6)})
        region = scope["region"]
        if region:
            def outside(points):
                c, r = region["center"], region["radii"]
                return collections.Counter(p for p in points if sum(((p[i] - c[i]) / r[i]) ** 2 for i in range(3)) >= 1.0)
            prior, current = outside(a["points"]), outside(b["points"])
            lost = sum((prior - current).values())
            if lost:
                violations.append({"object": n, "reason": "OUTSIDE_REGION", "vertices": lost})
    if "animation" in scope["preserve"] and before["domains"]["animation"] != after["domains"]["animation"]:
        violations.append({"object": None, "reason": "DOMAIN_CHANGED", "domain": "animation"})
    return {"status": "violated" if violations else "preserved", "violations": violations[:16],
            "changed": changed[:32], "added": added[:32], "removed": removed[:32],
            "preservedObjects": len(set(old) & set(new)) - len(changed)}


def _application_files(root):
    return {path: path.read_bytes() for path in root.rglob("*") if path.is_file() and not path.is_symlink()}


def _restore_application_files(root, before, keep):
    for path in [p for p in root.rglob("*") if p.is_file() and not p.is_symlink()]:
        if keep(path):
            continue
        if path not in before:
            path.unlink()
        elif path.read_bytes() != before[path]:
            path.write_bytes(before[path])
    for path, data in before.items():
        if not path.exists() and not keep(path):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--result", required=True, type=Path)
    parser.add_argument("--workspace", default="/workspace", type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    workspace = args.workspace.resolve()
    workspace_lib = workspace / "assets/application"
    if workspace_lib.is_dir() and str(workspace_lib) not in sys.path:
        sys.path.insert(0, str(workspace_lib))
    request_path = args.request.resolve()
    result_path = args.result.resolve()
    if not request_path.is_relative_to(workspace) or not result_path.is_relative_to(workspace):
        fail("BLENDER_PATH_INVALID")
    request_bytes = request_path.read_bytes()
    request = json.loads(request_bytes.decode("utf-8"))
    if not isinstance(request, dict) or request.get("schema") != "nyaninja/blender-bridge-request/v1":
        fail("BLENDER_REQUEST_INVALID")
    request_id = request.get("requestId")
    if request_id is not None and (not isinstance(request_id, str) or not request_id or len(request_id) > 80):
        fail("BLENDER_REQUEST_INVALID")
    request_sha256 = hashlib.sha256(request_bytes).hexdigest()
    operations = request.get("operations")
    if not isinstance(operations, list) or not operations or len(operations) > MAX_OPS:
        fail("BLENDER_OPERATIONS_INVALID")
    if request.get("resetScene") is True and request.get("resumeBlend"):
        fail("BLENDER_SCENE_STATE_CONFLICT")
    if not bpy.data.filepath and request.get("resumeBlend"):
        op_open_blend({"path": request["resumeBlend"]}, workspace)
    elif request.get("resetScene") is True:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    baseline = None
    expected_scene_digest = request.get("expectedSceneDigest")
    if expected_scene_digest is not None:
        if (not isinstance(expected_scene_digest, str)
                or len(expected_scene_digest) != 64
                or any(c not in "0123456789abcdef" for c in expected_scene_digest)
                or request.get("resetScene") is True
                or not request.get("resumeBlend")):
            fail("BLENDER_EXPECTED_SCENE_INVALID")
    if request.get("resumeBlend") and not any(op.get("op") == "reset_scene" for op in operations if isinstance(op, dict)):
        prior = scene_observation()
        if expected_scene_digest is not None and prior["sceneDigest"] != expected_scene_digest:
            fail("BLENDER_SCENE_DIGEST_MISMATCH")
        baseline = {k: prior[k] for k in ("sceneDigest", "domainDigests", "incompleteDomains")}
    elif expected_scene_digest is not None:
        fail("BLENDER_EXPECTED_SCENE_INVALID")
    expected_commit = request.get("expectedCommitSceneDigest")
    if expected_commit is not None and (not isinstance(expected_commit, str) or len(expected_commit) != 64):
        fail("BLENDER_EXPECTED_SCENE_INVALID")
    expected_commit_content = request.get("expectedCommitContentDigest")
    if expected_commit_content is not None and (not isinstance(expected_commit_content, str) or len(expected_commit_content) != 64):
        fail("BLENDER_EXPECTED_SCENE_INVALID")
    trial_root = workspace / "assets/application"
    trial = request.get("trial") is True
    trial_files = _application_files(trial_root) if trial or expected_commit is not None or expected_commit_content is not None else None
    finished = False
    try:
        _run_operations(request, operations, workspace, result_path, baseline, expected_commit, expected_commit_content, request_id, request_sha256)
        finished = True
    finally:
        if trial_files is not None and (trial or not finished):
            renders = trial_root / "renders"
            candidates = trial_root / "candidates"
            render_op = next((op for op in operations if isinstance(op, dict) and op.get("op") == "render_views"), None)
            output = (render_op.get("args") or {}).get("output") if render_op else None
            if isinstance(output, str) and output.startswith("assets/application/experiment-renders/"):
                renders = application_write_path(workspace, output)
            _restore_application_files(trial_root, trial_files, lambda path: path == result_path or path.is_relative_to(candidates) or (
                render_op is not None and path.is_relative_to(renders) and not path.is_relative_to(renders / "previous")))


def _run_operations(request, operations, workspace, result_path, baseline, expected_commit, expected_commit_content=None, request_id=None, request_sha256=None):
    scope = scope_before = scope_report = None
    if request.get("changeScope") is not None:
        if baseline is None:
            fail("BLENDER_SCOPE_INVALID")
        scope = parse_change_scope(request["changeScope"])
        scope_before = _scope_snapshot(scope)
    receipts = []
    artifacts = {}
    candidate_saved = False

    def save_measured_candidate():
        nonlocal candidate_saved
        candidate_save = request.get("saveCandidateBlend")
        if candidate_save is None or candidate_saved:
            return
        candidate_path = application_write_path(workspace, candidate_save, suffix=".blend")
        if not candidate_path.relative_to(workspace).as_posix().startswith(CANDIDATE_DIR + "/"):
            fail("BLENDER_PATH_INVALID")
        _save_blend_copy(candidate_path, persist=True)
        candidate_saved = True

    for index, operation in enumerate(operations):
        if not isinstance(operation, dict) or operation.get("op") not in OPS:
            fail("BLENDER_OPERATION_UNKNOWN")
        if operation.get("op") == "render_views":
            save_measured_candidate()
        op_args = operation.get("args") if isinstance(operation.get("args"), dict) else {}
        if scope_report is not None and operation["op"] not in ("save_blend", "render_views", "export_glb", "inspect", "measure_geometry", "sample_motion"):
            fail("BLENDER_SCOPE_INVALID")
        if scope is not None and scope_report is None and operation["op"] in ("save_blend", "render_views", "export_glb"):
            scope_report = evaluate_change_scope(scope, scope_before)
            if operation["op"] == "save_blend" and scope_report["status"] != "preserved":
                fail("BLENDER_SCOPE_VIOLATED")
        if operation["op"] == "save_blend" and (expected_commit is not None or expected_commit_content is not None):
            bpy.context.view_layer.update()
            current = scene_observation()
            if expected_commit is not None and current["sceneDigest"] != expected_commit:
                fail("BLENDER_COMMIT_SCENE_MISMATCH")
            if expected_commit_content is not None and current["contentDigest"] != expected_commit_content:
                fail("BLENDER_COMMIT_SCENE_MISMATCH")
        try:
            output = OPS[operation["op"]](op_args, workspace)
        except Exception:
            print("BLENDER_FAILED_OPERATION %d %s" % (index, operation["op"]), file=sys.stderr, flush=True)
            raise
        receipts.append({"index": index, "op": operation["op"], "status": "ok", "output": output})
        if isinstance(output, dict):
            artifacts.update({key: output[key] for key in ("path", "sha256", "renders") if key in output})
    save_measured_candidate()
    observation = receipts[-1]["output"] if receipts[-1]["op"] == "inspect" else scene_observation()
    if scope is not None and scope_report is None:
        scope_report = evaluate_change_scope(scope, scope_before)
    result = {
        "baseline": baseline,
        **({"changeScope": scope_report} if scope_report is not None else {}),
        "schema": "nyaninja/blender-bridge-result/v1",
        "status": "ok",
        "requestId": request_id,
        "requestSha256": request_sha256,
        "blenderVersion": bpy.app.version_string,
        "background": bool(bpy.app.background),
        "operationCount": len(receipts),
        "receipts": receipts,
        "observation": observation,
        "artifacts": artifacts,
        "visualQuality": "not_run",
        "independentVerification": "not_run",
    }
    if any(receipt["op"] == "render_views" for receipt in receipts):
        # Bind the render to actual export bytes, not a mutable identity sidecar.
        # The existing persistence scheme may restore a missing binary from verified chunks.
        result["exportArtifactSha256"] = None
        try:
            export_path = workspace_path(workspace, "assets/application/export.glb", suffix=".glb")
            if not export_path.is_file():
                export_path = restore_glb_from_chunks(workspace, "assets/application/export.glb")
            if export_path.is_file():
                result["exportArtifactSha256"] = digest_path(export_path)
        except (ValueError, OSError, TypeError, KeyError):
            pass
    result_path.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(result, sort_keys=True).encode("utf-8")
    result_path.write_bytes(encoded)
    print(json.dumps({"status": "ok", "resultSha256": digest_bytes(encoded), "sceneDigest": observation["sceneDigest"]}))


if __name__ == "__main__":
    main()
