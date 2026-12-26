"""Run with blender -b --factory-startup --python-exit-code 1 -P scripts/check-blender-motion.py."""
from pathlib import Path
import runpy

import bpy

sample = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src/core/blender-bridge.py"))["op_sample_motion"]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_set(9, subframe=0.25)
bpy.ops.object.armature_add()
rig = bpy.context.object
bone = rig.pose.bones[0]
bpy.ops.mesh.primitive_plane_add(size=10)
ground = bpy.context.object
args = dict(armature=rig.name, groundObject=ground.name, frameStart=1, frameEnd=120,
            contactPoints=[dict(bone=bone.name, endpoint="head"), dict(bone=bone.name, endpoint="tail")])


def measure(**options):
    result = sample({**args, **options})
    assert (scene.frame_current, scene.frame_subframe) == (9, 0.25)
    frames = result["adaptiveFrames"]
    assert frames == sorted(set(frames)) and len(frames) <= 24
    assert (frames[0], frames[-1]) == (options.get("frameStart", 1), options.get("frameEnd", 120))
    return result


assert measure(groundObject=None)["contactStatus"] == "not_run"
assert measure(groundObject="absent")["contactStatus"] == "not_run"
assert measure(contactPoints=[dict(bone="missing")])["contactStatus"] == "not_run"
assert measure(frameStart=120)["adaptiveFrames"] == [120]
rig.location.z = 10
air = measure()
assert air["contactStatus"] == "measured" and not any(c["contact"] for c in air["contacts"])
rig.location.z = 0
rig.location.x = 8
assert not any(c["contact"] for c in measure()["contacts"])
rig.location.x = 0
standing = measure(frameEnd=8)
assert standing["coverage"]["dense"]
assert all(c["contact"] == (c["endpoint"] == "head") for c in standing["contacts"])
assert not any(c["sliding"] for c in standing["contacts"])

for frame, x, z in [(1, 0, 0), (2, 0.2, 0), (3, 0.3, 1), (4, 0.4, 0), (115, 0.4, 2), (120, 0.4, 0)]:
    rig.location = (x, 0, z)
    rig.keyframe_insert(data_path="location", frame=frame)
steps = measure(frameEnd=4)["contacts"][::2]
assert [s["contact"] for s in steps] == [True, True, False, True]
assert [s["sliding"] for s in steps] == [None, True, None, None]
assert 115 in measure()["adaptiveFrames"]
for frame, x in [(1, 0), (2, 0.2)]:
    ground.location.x = x
    ground.keyframe_insert(data_path="location", frame=frame)
platform = measure(frameEnd=2)["contacts"][2]
assert platform["contact"] and platform["relativeSpeed"] < 1e-5 and platform["sliding"] is False
print("Motion checks passed: unbound, air, edge, stance, slide, jump, platform, late key, range and frame restoration")
