"""Run with Blender -b <offline master.blend> --python-exit-code 1 -P scripts/check-blender-domains.py."""
from pathlib import Path
import runpy

import bpy

observe = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src/core/blender-bridge.py"))["scene_observation"]
master = bpy.data.filepath
assert master
for case, expected in [
    ("unchanged", None), ("vertex", "geometry"), ("uv", "uv"), ("surface", "materials"),
    ("weight", "rig"), ("key", "animation"), ("transform", "presentation"),
    ("light", "presentation"), ("camera", "presentation"), ("texture", "materials"),
]:
    bpy.ops.wm.open_mainfile(filepath=master)
    bpy.context.scene.frame_set(1)
    obj = bpy.data.objects["Hero"]
    tree = obj.active_material.node_tree
    before = observe()
    if case == "vertex":
        obj.data.vertices[3].co.x += 0.12
    elif case == "uv":
        obj.data.uv_layers.active.data[0].uv.x += 0.12
    elif case == "surface":
        tree.nodes.get("Principled BSDF").inputs["Roughness"].default_value = 0.91
    elif case == "weight":
        obj.vertex_groups[0].add([300], 0.357, "REPLACE")
    elif case == "key":
        bpy.data.actions["Idle"].fcurves[0].keyframe_points[1].co.y += 0.12
    elif case == "transform":
        obj.location.x += 1
    elif case == "light":
        bpy.data.objects["Sun"].data.energy += 2
    elif case == "camera":
        bpy.data.objects["Camera"].data.lens += 5
    elif case == "texture":
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.new("Probe", width=4, height=4)
        assert "materials" in observe()["incompleteDomains"]
        node.image.pack()
        before = observe()
        node.image.pixels[0] = 0.95
        node.image.pack()
    bpy.context.view_layer.update()
    after = observe()
    changes = [k for k, v in before["domainDigests"].items() if v != after["domainDigests"][k]]
    assert changes == ([expected] if expected else []), (case, changes)
    assert (before["sceneDigest"] != after["sceneDigest"]) == bool(expected), case
    print(case, changes)
