#!/usr/bin/env python3
"""Godot headless import/smoke. Missing binary or templates is not_run, never passed."""
import runpy
import sys
from pathlib import Path

VERIFY = Path(__file__).resolve().with_name("godot-laboratory-verify.py")
if not VERIFY.is_file():
    VERIFY = Path("/usr/local/bin/godot-laboratory-verify.py")


def main():
    argv = ["godot-laboratory-verify.py", "smoke"]
    if "--glb" in sys.argv:
        argv.extend(sys.argv[1:])
    sys.argv = argv
    runpy.run_path(str(VERIFY), run_name="__main__")


if __name__ == "__main__":
    main()
