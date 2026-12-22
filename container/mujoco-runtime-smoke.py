"""Headless runtime conformance smoke test; not physical validation."""
import hashlib
import json
import math
import mujoco

XML = '<mujoco><option timestep="0.002"/><worldbody><body pos="0 0 2"><freejoint/><geom type="sphere" size="0.1" mass="1"/></body></worldbody></mujoco>'

def trial():
    model = mujoco.MjModel.from_xml_string(XML)
    data = mujoco.MjData(model)
    start = float(data.qpos[2])
    for _ in range(100):
        mujoco.mj_step(model, data)
    return {"startHeightM": start, "endHeightM": float(data.qpos[2]),
            "timeS": float(data.time), "velocityMps": float(data.qvel[2])}

a, b = trial(), trial()
passed = (a == b and all(math.isfinite(v) for v in a.values())
          and 0.15 < a["startHeightM"] - a["endHeightM"] < 0.25
          and abs(a["timeS"] - 0.2) < 1e-9 and a["velocityMps"] < 0)
receipt = {"schema": "nyaninja/mujoco-runtime-smoke/v1", "engineVersion": mujoco.__version__,
           "modelSha256": hashlib.sha256(XML.encode()).hexdigest(), "observation": a,
           "replayMatches": a == b, "status": "passed" if passed else "failed",
           "physicalValidation": "not_run", "independentVerification": "not_run"}
print(json.dumps(receipt, sort_keys=True, allow_nan=False))
raise SystemExit(0 if passed else 1)
