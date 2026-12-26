"""Blender integration regression for reversible plant trials. Run with --factory-startup."""
from pathlib import Path
import runpy
import bpy

bridge = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src/core/blender-bridge.py"))
scene = bpy.context.scene
bpy.ops.object.armature_add()
other = bpy.context.object
bpy.ops.object.armature_add()
rig = bpy.context.object
bone = rig.pose.bones[0]
bpy.ops.mesh.primitive_plane_add(size=10)
ground = bpy.context.object
args = dict(armature=rig.name, groundObject=ground.name, plantTrial=True, frameStart=1, frameEnd=8,
            contactPoints=[dict(bone=bone.name, endpoint="head")])


def move(distance):
    for frame, x in [(1, 0), (8, distance)]:
        bone.location.x = x
        bone.keyframe_insert(data_path="location", frame=frame)
    scene.frame_set(4, subframe=0.25)


def check(**options):
    source = bridge["scene_observation"]()["sceneDigest"]
    action = rig.animation_data.action
    count = len(bpy.data.actions)
    result = bridge["op_sample_motion"]({**args, **options})["plantTrial"]
    assert rig.animation_data.action == action and len(bpy.data.actions) == count
    assert (scene.frame_current, scene.frame_subframe) == (4, 0.25)
    assert source == bridge["scene_observation"]()["sceneDigest"]
    assert not result["applied"] and result["independentVerification"] == "not_run"
    return result


move(0.7)
result = check()
print(result)
assert result["armature"] == rig.name and result["driftReduced"]
assert result["after"]["maxDrift"] < 1e-5 and result["after"]["contactFrames"] == 8
assert "FROZEN_POSE" in result["regressions"] and not result["reviewable"]
assert "OUTSIDE_WINDOW_CHANGED" in check(frameEnd=6)["regressions"]
assert check(frameEnd=100)["status"] == "not_run"
assert check(groundObject="missing")["status"] == "not_run"
bone.lock_location[0] = True
assert check()["reason"] == "UNSUPPORTED_CONTROL_OR_SUPPORT"
bone.lock_location[0] = False
rig.location.z = 2
scene.frame_set(4, subframe=0.25)
assert check()["reason"] == "CONTACT_LOST"
rig.location.z = 0
move(0.02)
slow = check()
assert slow["before"]["slidingSteps"] == 0 and slow["driftReduced"]
move(0)
assert check()["reason"] == "ALREADY_PLANTED"
for frame, x in [(1, 0), (8, 0.4)]:
    ground.location.x = x
    ground.keyframe_insert(data_path="location", frame=frame)
scene.frame_set(4, subframe=0.25)
platform = check()
assert platform["after"]["maxDrift"] < 1e-5 and platform["reviewable"]
print("Plant trials passed")
