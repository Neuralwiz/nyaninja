"""Run with blender -b --factory-startup --python-exit-code 1 -P scripts/check-blender-ik.py."""
from pathlib import Path
import runpy
import bpy

bridge = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src/core/blender-bridge.py"))
scene = bpy.context.scene
bridge["op_add_armature"]({"name": "Crawler", "bones": [
    {"name": "Base", "head": [0, 0, 1.4], "tail": [0, 0, 1.6]},
    {"name": "A", "parent": "Base", "head": [0, 0, 1.6], "tail": [0.6, 0, 0.8]},
    {"name": "B", "parent": "A", "head": [0.6, 0, 0.8], "tail": [0, 0, 0]},
    {"name": "Sensor", "parent": "Base", "head": [0, 0, 1.6], "tail": [0, 0.4, 1.8]},
]})
rig = bpy.data.objects["Crawler"]
bpy.ops.mesh.primitive_plane_add(size=10)
support = bpy.context.object
args = dict(armature=rig.name, groundObject=support.name, frameStart=1, frameEnd=12)
trial = dict(solver="two_bone", contactPoints=[dict(bone="B", endpoint="tail")], plantTrial=True)


def move(x, height=0):
    for frame, amount, z in [(1, 0, 0), (12, x, height)]:
        rig.location = (amount, 0, z)
        rig.keyframe_insert(data_path="location", frame=frame)
    scene.frame_set(5, subframe=0.25)


def check(**options):
    source = bridge["scene_observation"]()["sceneDigest"]
    count = len(bpy.data.actions)
    action = rig.animation_data.action
    result = bridge["op_sample_motion"]({**args, **options})
    assert rig.animation_data.action == action and len(bpy.data.actions) == count
    assert (scene.frame_current, scene.frame_subframe) == (5, 0.25)
    assert source == bridge["scene_observation"]()["sceneDigest"]
    return result


move(0.06)
discovery = check(discoverContacts=True)["supportDiscovery"]
print(discovery)
assert discovery["total"] == 1 and discovery["windows"][0]["bone"] == "B"
assert discovery["windows"][0]["frameEnd"] == 12
assert not discovery["intentVerified"]
result = check(**trial)["plantTrial"]
print(result)
assert result["reviewable"] and result["after"]["maxDrift"] < 1e-5
assert result["maxLengthDelta"] < 1e-5 and result["maxOtherJointDelta"] < 1e-5
assert result["after"]["contactFrames"] == 12 and not result["applied"]
interior = check(**trial, frameStart=3, frameEnd=9)["plantTrial"]
assert interior["boundaryFrames"] == [2, 10] and interior["maxOutsideDelta"] < 1e-5
move(0.9)
abrupt = check(**trial, frameEnd=11)["plantTrial"]
assert "ROTATION_STEP_SPIKE" in abrupt["regressions"] and not abrupt["reviewable"], abrupt
move(0.06)
assert check(discoverContacts=True, frameEnd=121)["supportDiscovery"]["status"] == "not_run"
rig.pose.bones["A"].lock_rotation[0] = True
assert check(**trial)["plantTrial"]["reason"] == "IK_UNSUPPORTED_CONTROL"
rig.pose.bones["A"].lock_rotation[0] = False
move(1.5)
assert check(**trial)["plantTrial"]["reason"] == "IK_UNREACHABLE_OR_SINGULAR"
move(0.06, 1)
assert check(**trial)["plantTrial"]["reason"] == "CONTACT_LOST"
move(0.06)
rig.pose.bones["A"].rotation_mode = "XYZ"
rig.pose.bones["B"].rotation_mode = "XYZ"
assert check(**trial)["plantTrial"]["reviewable"]
print("Two-bone IK checks passed")
