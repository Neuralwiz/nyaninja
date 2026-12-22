"""Bounded self-contained MJCF experiment runner. Run in isolated execution sandbox."""
import hashlib
import json
import sys
import xml.etree.ElementTree as ET
import numpy as np
import mujoco

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()

def run(spec):
    xml = spec["xml"]
    steps = spec["steps"]
    stride = spec.get("sampleEvery", 20)
    if not isinstance(xml, str) or len(xml.encode()) > 128000:
        raise ValueError("MODEL_SIZE_INVALID")
    if "<!" in xml:
        raise ValueError("XML_DECLARATION_UNSUPPORTED")
    root = ET.fromstring(xml)
    if root.tag != "mujoco":
        raise ValueError("MJCF_REQUIRED")
    for node in root.iter():
        if node.tag in {"include", "plugin", "extension", "compiler", "asset"} or any("file" in key.lower() or "dir" in key.lower() for key in node.attrib):
            raise ValueError("EXTERNAL_RESOURCE_UNSUPPORTED")
    if type(steps) is not int or not 1 <= steps <= 5000 or type(stride) is not int or not 1 <= stride <= 5000 or steps // stride > 250:
        raise ValueError("EXPERIMENT_BUDGET_INVALID")
    model = mujoco.MjModel.from_xml_string(xml)
    if model.nbody > 128 or model.nv > 256 or model.ngeom > 512 or model.nu > 128 or not 0.0001 <= model.opt.timestep <= 0.02:
        raise ValueError("MODEL_COMPLEXITY_INVALID")
    controls = np.asarray(spec.get("controls", [0.0] * model.nu), dtype=float)
    if controls.shape != (model.nu,) or not np.isfinite(controls).all() or np.any(np.abs(controls) > 10000):
        raise ValueError("CONTROLS_INVALID")
    def trial():
        data = mujoco.MjData(model)
        data.ctrl[:] = controls
        mujoco.mj_forward(model, data)
        frames = []
        def sample():
            mujoco.mj_forward(model, data)
            if not all(np.isfinite(v).all() for v in (data.qpos, data.qvel, data.xpos, data.xquat)):
                raise ValueError("NONFINITE_STATE")
            frames.append({"timeS": float(data.time), "qpos": data.qpos.tolist(), "qvel": data.qvel.tolist(), "bodyPositionsM": data.xpos.tolist(), "bodyQuaternionsWxyz": data.xquat.tolist()})
        sample()
        for i in range(1, steps + 1):
            mujoco.mj_step(model, data)
            if not np.isfinite(data.qpos).all() or not np.isfinite(data.qvel).all() or abs(data.time - i * model.opt.timestep) > 1e-8 or any(w.number for w in data.warning):
                raise ValueError("SIMULATION_UNSTABLE")
            if i % stride == 0 or i == steps:
                sample()
        return frames
    frames = trial()
    replay = trial()
    body = {"schema": "nyaninja/mujoco-experiment/v1", "engineVersion": mujoco.__version__, "modelSha256": hashlib.sha256(xml.encode()).hexdigest(), "protocolSha256": digest(spec), "steps": steps, "timestepS": float(model.opt.timestep), "bodyNames": [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_BODY, i) for i in range(model.nbody)], "frames": frames, "replayMatches": digest(frames) == digest(replay), "physicalValidation": "not_run", "independentVerification": "not_run"}
    body["status"] = "passed" if body["replayMatches"] else "failed"
    return {**body, "evidenceSha256": digest(body)}

if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(256001)
        if len(raw) > 256000:
            raise ValueError("INPUT_TOO_LARGE")
        result = run(json.loads(raw))
        print(json.dumps(result, allow_nan=False))
        sys.exit(0 if result["status"] == "passed" else 1)
    except Exception as exc:
        print(json.dumps({"status": "failed", "reason": type(exc).__name__}))
        sys.exit(1)
