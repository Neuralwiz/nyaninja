#!/usr/bin/env python3
"""Bounded CPU post-process for one GLB. No GUI. Missing tools fail closed."""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def blender_process(src, dst):
    blender = shutil.which("blender")
    if not blender:
        return False
    script = (
        "import bpy, sys\n"
        "src, dst = sys.argv[-2:]\n"
        "bpy.ops.wm.read_factory_settings(use_empty=True)\n"
        "bpy.ops.import_scene.gltf(filepath=src)\n"
        "bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB')\n"
    )
    script_path = "/tmp/nyaninja-creative-postprocess.py"
    with open(script_path, "w", encoding="utf-8") as handle:
        handle.write(script)
    completed = subprocess.run(
        [blender, "--background", "--factory-startup", "--python-exit-code", "1", "--python", script_path, "--", src, dst],
        capture_output=True, text=True, timeout=90
    )
    return completed.returncode == 0 and os.path.isfile(dst)


def trimesh_process(src, dst):
    try:
        import trimesh
    except ImportError:
        return False
    mesh = trimesh.load(src, force="mesh")
    mesh.export(dst)
    return os.path.isfile(dst)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    if not os.path.isfile(args.input):
        print(json.dumps({"status": "rejected", "reason": "INPUT_MISSING"}))
        return 1
    os.makedirs(os.path.dirname(args.output) or ".", exist_ok=True)
    method = None
    if blender_process(args.input, args.output):
        method = "blender_reexport"
    elif trimesh_process(args.input, args.output):
        method = "trimesh_export"
    else:
        print(json.dumps({"status": "not_run", "reason": "POSTPROCESS_CAPABILITY_MISSING"}))
        return 2
    print(json.dumps({
        "status": "produced",
        "method": method,
        "inputSha256": sha256_file(args.input),
        "outputSha256": sha256_file(args.output),
        "outputBytes": os.path.getsize(args.output),
        "visualQuality": "not_run",
    }))
    return 0


if __name__ == "__main__":
    sys.exit(main())
