#!/usr/bin/env python3
"""Inventory CPU Laboratory tools. Missing tools are reported, never invented."""
import json
import os
import shutil
import subprocess
import sys

TOOLS = [
    ("blender", ["blender", "--version"]),
    ("ffmpeg", ["ffmpeg", "-version"]),
    ("python3", ["python3", "--version"]),
    ("godot", ["godot", "--version"]),
    ("godot4", ["godot4", "--version"]),
    ("gltf_validator", ["gltf_validator", "--version"]),
    ("meshopt", ["meshopt", "-h"]),
]

PACKAGES = ["trimesh", "open3d", "numpy", "mujoco"]


def run_version(argv):
    try:
        completed = subprocess.run(argv, capture_output=True, text=True, timeout=8)
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        return None
    text = (completed.stdout or completed.stderr or "").strip().splitlines()
    return text[0][:120] if text else "present"


def package_version(name):
    interpreters = [sys.executable, "/opt/mujoco/bin/python", "/opt/creative-cpu/bin/python"]
    for interpreter in interpreters:
        if not interpreter or not os.path.exists(interpreter):
            continue
        try:
            completed = subprocess.run(
                [interpreter, "-c", "import importlib; m=importlib.import_module(%r); print(getattr(m, '__version__', 'present'))" % name],
                capture_output=True, text=True, timeout=8
            )
        except (subprocess.TimeoutExpired, OSError):
            continue
        if completed.returncode == 0:
            return (completed.stdout or "").strip()[:80] or "present"
    return None


def main():
    tools = []
    for name, argv in TOOLS:
        path = shutil.which(argv[0])
        version = run_version(argv) if path else None
        tools.append({
            "name": name,
            "present": bool(path and version),
            "version": version,
            "path": path,
        })
    packages = []
    for name in PACKAGES:
        version = package_version(name)
        packages.append({"name": name, "present": version is not None, "version": version})
    json.dump({
        "schema": "nyaninja/creative-cpu-probe/v1",
        "cuda": False,
        "gui": False,
        "tools": tools,
        "packages": packages,
        "imageHint": os.environ.get("NYANINJA_IMAGE_HINT"),
    }, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
