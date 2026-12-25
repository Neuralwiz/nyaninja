#!/usr/bin/env python3
"""Godot headless import/smoke. Missing binary is not_run, never passed."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile


def godot_bin():
    for name in ("godot", "godot4", "godot-headless"):
        path = shutil.which(name)
        if path:
            return path
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--glb", required=True)
    args = parser.parse_args()
    binary = godot_bin()
    if not binary:
        print("GODOT_HEADLESS_NOT_INSTALLED")
        print(json.dumps({"status": "not_run", "reason": "GODOT_HEADLESS_NOT_INSTALLED", "gameplay": "not_run"}))
        return 2
    version = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=10)
    if not os.path.isfile(args.glb):
        print(json.dumps({"status": "rejected", "reason": "GLB_MISSING", "gameplay": "not_run"}))
        return 1
    with tempfile.TemporaryDirectory(prefix="nyaninja-godot-") as project:
        with open(os.path.join(project, "project.godot"), "w", encoding="utf-8") as handle:
            handle.write("config_version=5\n[application]\nconfig/name=\"NyaNinjaCreativeSmoke\"\n")
        shutil.copy(args.glb, os.path.join(project, "candidate.glb"))
        imported = subprocess.run(
            [binary, "--headless", "--path", project, "--import"],
            capture_output=True, text=True, timeout=45
        )
        smoke = subprocess.run(
            [binary, "--headless", "--path", project, "--quit"],
            capture_output=True, text=True, timeout=30
        )
        payload = {
            "status": "produced" if imported.returncode == 0 and smoke.returncode == 0 else "rejected",
            "engine": "godot",
            "binary": binary,
            "version": (version.stdout or version.stderr or "").strip().splitlines()[:1],
            "import": "passed" if imported.returncode == 0 else "failed",
            "runtime": "smoke_passed" if smoke.returncode == 0 else "failed",
            "gameplay": "not_run",
            "importExit": imported.returncode,
            "smokeExit": smoke.returncode,
        }
        print(json.dumps(payload))
        return 0 if payload["status"] == "produced" else 1


if __name__ == "__main__":
    sys.exit(main())
