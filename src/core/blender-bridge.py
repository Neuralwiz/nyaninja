"""Typed Blender operations for the existing NyaNinja execution computer.
Run with: blender --background --factory-startup --python-exit-code 1 --python blender-bridge.py -- --request ... --result ...
This is not a second agent, not an MCP server, and not a creature generator.
Operations are explicit. Unknown or unsafe requests fail closed.
"""
import argparse
import base64
import hashlib
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Euler, Vector

MAX_OPS = 64
MAX_OBJECTS = 256
MAX_BONES = 96
MAX_RENDER_VIEWS = 6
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


def mesh_bounds():
    points = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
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


def scene_observation():
    objects = []
    for obj in list(bpy.context.scene.objects)[:MAX_OBJECTS]:
        item = {
            "name": obj.name,
            "type": obj.type,
            "location": [round(v, 6) for v in obj.location],
            "rotationEuler": [round(v, 6) for v in obj.rotation_euler],
            "scale": [round(v, 6) for v in obj.scale],
            "parent": obj.parent.name if obj.parent else None,
            "hide": bool(obj.hide_get()),
        }
        if obj.type == "MESH" and obj.data:
            mesh = obj.data
            item["vertices"] = len(mesh.vertices)
            item["polygons"] = len(mesh.polygons)
            item["materials"] = [slot.material.name for slot in obj.material_slots if slot.material]
            item["uvLayers"] = [layer.name for layer in mesh.uv_layers]
            item["vertexGroups"] = [group.name for group in obj.vertex_groups]
            item["modifiers"] = [mod.type for mod in obj.modifiers]
        if obj.type == "ARMATURE" and obj.data:
            item["bones"] = [
                {
                    "name": bone.name,
                    "parent": bone.parent.name if bone.parent else None,
                    "head": [round(v, 6) for v in bone.head_local],
                    "tail": [round(v, 6) for v in bone.tail_local],
                }
                for bone in list(obj.data.bones)[:MAX_BONES]
            ]
        objects.append(item)
    actions = []
    for action in list(bpy.data.actions)[:32]:
        frame_range = [int(action.frame_range[0]), int(action.frame_range[1])]
        actions.append({"name": action.name, "frameRange": frame_range, "fcurves": len(action.fcurves)})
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
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    payload["sceneDigest"] = digest_bytes(encoded)
    payload["contentIdentity"] = payload["sceneDigest"]
    return payload


def op_reset_scene(_args):
    bpy.ops.wm.read_factory_settings(use_empty=True)


BLEND_CHUNK_BYTES = 131072
BLEND_PERSIST_DIR = "assets/application/persist"


def persist_blend_chunks(workspace, blend_path):
    data = blend_path.read_bytes()
    persist = workspace / BLEND_PERSIST_DIR
    persist.mkdir(parents=True, exist_ok=True)
    for stale in persist.glob("chunk-*.txt"):
        stale.unlink()
    chunks = []
    for index, offset in enumerate(range(0, len(data), BLEND_CHUNK_BYTES)):
        encoded = base64.b64encode(data[offset:offset + BLEND_CHUNK_BYTES])
        name = "chunk-%03d.txt" % index
        (persist / name).write_bytes(encoded)
        chunks.append({
            "path": (BLEND_PERSIST_DIR + "/" + name),
            "sha256": digest_bytes(encoded),
        })
    manifest = {
        "schema": "nyaninja/application-blend-persist/v1",
        "blendPath": blend_path.relative_to(workspace).as_posix(),
        "blendSha256": digest_bytes(data),
        "chunks": chunks,
    }
    encoded_manifest = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    (persist / "blend-manifest.json").write_bytes(encoded_manifest)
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
    target.write_bytes(data)
    return target


def op_open_blend(args, workspace):
    rel = args.get("path") or "assets/application/scene.blend"
    path = workspace / rel
    if not path.is_file():
        path = restore_blend_from_chunks(workspace, rel)
    else:
        path = workspace_path(workspace, rel, must_exist=True, suffix=".blend")
    bpy.ops.wm.open_mainfile(filepath=str(path))


def op_save_blend(args, workspace):
    path = workspace_path(workspace, args.get("path") or "assets/application/scene.blend", suffix=".blend")
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path))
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
    ensure_object_budget()
    return {"name": obj.name, "type": obj.type}


def op_transform(args):
    obj = object_by_name(args.get("name"))
    if "location" in args:
        obj.location = vec3(args.get("location"))
    if "rotation" in args:
        obj.rotation_euler = Euler(vec3(args.get("rotation")))
    if "scale" in args:
        obj.scale = vec3(args.get("scale"), (1.0, 1.0, 1.0))
    return {"name": obj.name}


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
    material = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    material.use_nodes = True
    principled = material.node_tree.nodes.get("Principled BSDF")
    if principled:
        color = rgb(args.get("color"))
        if "Base Color" in principled.inputs:
            principled.inputs["Base Color"].default_value = color
        metallic = args.get("metallic", 0.0)
        roughness = args.get("roughness", 0.5)
        if isinstance(metallic, (int, float)) and "Metallic" in principled.inputs:
            principled.inputs["Metallic"].default_value = max(0.0, min(1.0, float(metallic)))
        if isinstance(roughness, (int, float)) and "Roughness" in principled.inputs:
            principled.inputs["Roughness"].default_value = max(0.0, min(1.0, float(roughness)))
    target = args.get("object")
    if target:
        obj = object_by_name(target)
        if obj.type != "MESH":
            fail("BLENDER_MESH_REQUIRED")
        if obj.data.materials:
            obj.data.materials[0] = material
        else:
            obj.data.materials.append(material)
    return {"name": material.name}


def op_uv_unwrap(args):
    obj = object_by_name(args.get("name"))
    if obj.type != "MESH":
        fail("BLENDER_MESH_REQUIRED")
    select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=66.0)
    bpy.ops.object.mode_set(mode="OBJECT")
    return {"name": obj.name, "uvLayers": [layer.name for layer in obj.data.uv_layers]}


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
    bpy.ops.object.mode_set(mode="OBJECT")
    scene = bpy.context.scene
    if start is not None:
        scene.frame_start = min(scene.frame_start, start)
        scene.frame_end = max(scene.frame_end, end)
    return {"action": action.name, "frameStart": scene.frame_start, "frameEnd": scene.frame_end}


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


def ensure_preview_stage():
    scene = bpy.context.scene
    center, radius = mesh_bounds()
    if scene.camera is None:
        op_add_camera({"name": "PreviewCamera", "location": [center.x + radius * 2.2, center.y - radius * 2.2, center.z + radius * 1.1], "lookAt": list(center)})
    if not any(obj.type == "LIGHT" for obj in scene.objects):
        op_add_light({"name": "PreviewSun", "kind": "SUN", "location": [center.x + radius * 2, center.y - radius * 2, center.z + radius * 3]})
    if scene.world is None:
        world = bpy.data.worlds.new("PreviewWorld")
        world.use_nodes = True
        background = world.node_tree.nodes.get("Background")
        if background:
            background.inputs[0].default_value = (0.04, 0.05, 0.07, 1.0)
            background.inputs[1].default_value = 0.6
        scene.world = world
    return center, radius


def op_render_views(args, workspace):
    output = workspace_path(workspace, args.get("output") or "assets/application/renders")
    output.mkdir(parents=True, exist_ok=True)
    views = args.get("views") or ["front", "side", "three-quarter"]
    if not isinstance(views, list) or not views or len(views) > MAX_RENDER_VIEWS:
        fail("BLENDER_VIEWS_INVALID")
    width = int(args.get("width", 384))
    height = int(args.get("height", 384))
    if not 64 <= width <= 640 or not 64 <= height <= 640:
        fail("BLENDER_RESOLUTION_INVALID")
    frame = int(args.get("frame", bpy.context.scene.frame_start))
    scene = bpy.context.scene
    scene.frame_set(frame)
    center, radius = ensure_preview_stage()
    camera = scene.camera
    distance = radius * 2.8
    offsets = {
        "front": Vector((0.0, -distance, radius * 0.35)),
        "side": Vector((distance, 0.0, radius * 0.35)),
        "three-quarter": Vector((distance * 0.72, -distance * 0.72, radius * 0.45)),
        "back": Vector((0.0, distance, radius * 0.35)),
    }
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = int(args.get("samples", 8))
    scene.cycles.use_denoising = False
    if hasattr(bpy.context.view_layer, "cycles"):
        bpy.context.view_layer.cycles.use_denoising = False
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    renders = []
    for view in views:
        if view not in offsets:
            fail("BLENDER_VIEW_INVALID")
        camera.location = center + offsets[view]
        look_at(camera, center)
        path = output / (view + ".png")
        scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        if not path.is_file() or path.stat().st_size == 0:
            fail("BLENDER_RENDER_MISSING")
        renders.append({
            "view": view,
            "path": path.relative_to(workspace).as_posix(),
            "sha256": digest_path(path),
            "bytes": path.stat().st_size,
            "width": width,
            "height": height,
            "frame": frame,
        })
    return {"renders": renders, "visualQuality": "not_run"}


def op_export_glb(args, workspace):
    path = workspace_path(workspace, args.get("path") or "assets/application/export.glb", suffix=".glb")
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_animations=True)
    if not path.is_file() or path.stat().st_size < 12:
        fail("BLENDER_GLB_EXPORT_FAILED")
    data = path.read_bytes()
    if data[:4] != b"glTF":
        fail("BLENDER_GLB_INVALID")
    return {"path": path.relative_to(workspace).as_posix(), "sha256": digest_bytes(data), "bytes": len(data)}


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
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    parser.add_argument("--result", required=True, type=Path)
    parser.add_argument("--workspace", default="/workspace", type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    workspace = args.workspace.resolve()
    request_path = args.request.resolve()
    result_path = args.result.resolve()
    if not request_path.is_relative_to(workspace) or not result_path.is_relative_to(workspace):
        fail("BLENDER_PATH_INVALID")
    request = json.loads(request_path.read_text(encoding="utf-8"))
    if not isinstance(request, dict) or request.get("schema") != "nyaninja/blender-bridge-request/v1":
        fail("BLENDER_REQUEST_INVALID")
    operations = request.get("operations")
    if not isinstance(operations, list) or not operations or len(operations) > MAX_OPS:
        fail("BLENDER_OPERATIONS_INVALID")
    if not bpy.data.filepath and request.get("resumeBlend"):
        op_open_blend({"path": request["resumeBlend"]}, workspace)
    elif request.get("resetScene") is True:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    receipts = []
    artifacts = {}
    for index, operation in enumerate(operations):
        if not isinstance(operation, dict) or operation.get("op") not in OPS:
            fail("BLENDER_OPERATION_UNKNOWN")
        op_args = operation.get("args") if isinstance(operation.get("args"), dict) else {}
        output = OPS[operation["op"]](op_args, workspace)
        receipts.append({"index": index, "op": operation["op"], "status": "ok", "output": output})
        if isinstance(output, dict):
            artifacts.update({key: output[key] for key in ("path", "sha256", "renders") if key in output})
    observation = scene_observation()
    result = {
        "schema": "nyaninja/blender-bridge-result/v1",
        "status": "ok",
        "blenderVersion": bpy.app.version_string,
        "background": bool(bpy.app.background),
        "operationCount": len(receipts),
        "receipts": receipts,
        "observation": observation,
        "artifacts": artifacts,
        "visualQuality": "not_run",
        "independentVerification": "not_run",
    }
    result_path.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(result, sort_keys=True).encode("utf-8")
    result_path.write_bytes(encoded)
    print(json.dumps({"status": "ok", "resultSha256": digest_bytes(encoded), "sceneDigest": observation["sceneDigest"]}))


if __name__ == "__main__":
    main()
