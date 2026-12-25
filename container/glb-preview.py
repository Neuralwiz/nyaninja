"""Render one stored GLB into a bounded PNG preview.
Run inside the existing isolated execution computer, not on the host.
This imports an already stored model. It does not regenerate geometry.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

# Debian Blender 3.4 still uses the removed NumPy alias np.bool.
if not hasattr(np, "bool"):
    np.bool = bool


MAX_PNG_BYTES = 180_000


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def mesh_bounds():
    points = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH":
            continue
        for corner in obj.bound_box:
            points.append(obj.matrix_world @ Vector(corner))
    if not points:
        raise ValueError("GLB_PREVIEW_MESH_MISSING")
    minimum = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    maximum = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    center = (minimum + maximum) * 0.5
    radius = max((maximum - minimum).length * 0.5, 0.05)
    return center, radius


def look_at(camera, target):
    direction = target - camera.location
    camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def main():
    import sys
    parser = argparse.ArgumentParser()
    parser.add_argument("--glb", required=True, type=Path)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--view", default="three-quarter", choices=["front", "side", "three-quarter"])
    parser.add_argument("--width", type=int, default=384)
    parser.add_argument("--height", type=int, default=384)
    parser.add_argument("--frame", type=int, default=1)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if not 64 <= args.width <= 640 or not 64 <= args.height <= 640:
        raise ValueError("GLB_PREVIEW_RESOLUTION_INVALID")
    source = args.glb.resolve()
    workspace = Path("/workspace").resolve()
    output = args.output.resolve()
    if not source.is_file() or source.suffix.lower() != ".glb":
        raise ValueError("GLB_PREVIEW_SOURCE_MISSING")
    if not source.is_relative_to(workspace) or not output.is_relative_to(workspace) or output == workspace:
        raise ValueError("GLB_PREVIEW_PATH_INVALID")
    source_hash = digest(source)
    if source_hash != args.sha256:
        raise ValueError("GLB_PREVIEW_HASH_MISMATCH")
    output.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(source))
    scene = bpy.context.scene
    if args.frame < scene.frame_start:
        scene.frame_start = args.frame
    if args.frame > scene.frame_end:
        scene.frame_end = args.frame
    scene.frame_set(args.frame)
    center, radius = mesh_bounds()
    camera_data = bpy.data.cameras.new("PreviewCamera")
    camera = bpy.data.objects.new("PreviewCamera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    distance = radius * 2.8
    offsets = {
        "front": Vector((0.0, -distance, radius * 0.35)),
        "side": Vector((distance, 0.0, radius * 0.35)),
        "three-quarter": Vector((distance * 0.72, -distance * 0.72, radius * 0.45)),
    }
    camera.location = center + offsets[args.view]
    look_at(camera, center)
    camera_data.lens = 50
    camera_data.clip_start = max(0.01, radius * 0.01)
    camera_data.clip_end = max(100.0, distance * 8)
    sun = bpy.data.lights.new("PreviewSun", "SUN")
    sun.energy = 3.0
    sun_obj = bpy.data.objects.new("PreviewSun", sun)
    sun_obj.location = center + Vector((distance, -distance, distance))
    scene.collection.objects.link(sun_obj)
    fill = bpy.data.lights.new("PreviewFill", "AREA")
    fill.energy = 250.0
    fill.size = max(1.0, radius * 2)
    fill_obj = bpy.data.objects.new("PreviewFill", fill)
    fill_obj.location = center + Vector((-distance, -distance * 0.4, distance * 0.6))
    scene.collection.objects.link(fill_obj)
    world = bpy.data.worlds.new("PreviewWorld")
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    if background:
        background.inputs[0].default_value = (0.04, 0.05, 0.07, 1.0)
        background.inputs[1].default_value = 0.6
    scene.world = world
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    # Debian's Blender package is built without OpenImageDenoiser.
    scene.cycles.use_denoising = False
    if hasattr(bpy.context.view_layer, "cycles"):
        bpy.context.view_layer.cycles.use_denoising = False
    scene.render.resolution_x = args.width
    scene.render.resolution_y = args.height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(output / "preview.png")
    scene.render.film_transparent = False
    bpy.ops.render.render(write_still=True)
    png = output / "preview.png"
    if not png.is_file() or png.stat().st_size == 0:
        raise RuntimeError("GLB_PREVIEW_RENDER_MISSING")
    if png.stat().st_size > MAX_PNG_BYTES:
        raise RuntimeError("GLB_PREVIEW_IMAGE_TOO_LARGE")
    encoded = base64.b64encode(png.read_bytes()).decode("ascii")
    encoded_path = output / "preview.b64"
    encoded_path.write_text(encoded, encoding="ascii")
    if digest(source) != source_hash:
        raise RuntimeError("GLB_PREVIEW_SOURCE_CHANGED")
    camera_eval = camera.evaluated_get(bpy.context.evaluated_depsgraph_get())
    manifest = {
        "schema": "nyaninja/glb-preview/v1",
        "glbSha256": source_hash,
        "imageSha256": digest(png),
        "sourceSha256": digest(png),
        "sourcePath": png.relative_to(workspace).as_posix(),
        "contentType": "image/png",
        "imageBytes": png.stat().st_size,
        "encodedBytes": encoded_path.stat().st_size,
        "blenderVersion": bpy.app.version_string,
        "width": args.width,
        "height": args.height,
        "frame": args.frame,
        "view": args.view,
        "camera": camera.name,
        "cameraMatrix": [list(row) for row in camera_eval.matrix_world],
        "lensMm": camera_data.lens,
        "renderEngine": "CYCLES",
        "samples": 8,
        "visualQuality": "not_run",
        "renderingProvenance": "blender_glb_import",
    }
    (output / "manifest.json").write_text(json.dumps(manifest, sort_keys=True), encoding="utf-8")
    print(json.dumps(manifest, sort_keys=True))


if __name__ == "__main__":
    main()
