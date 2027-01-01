#!/usr/bin/env python3
"""Verify the pinned Laboratory Godot install. Missing tools never pass."""
import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

IDENTITY_PATH = Path("/etc/nyaninja-godot-identity.json")
PINNED_VERSION_PREFIX = "4.7"
REQUIRED_TEMPLATE_FILES = ("version.txt", "web_nothreads_release.zip")


def emit(payload, code):
    print(json.dumps(payload, sort_keys=True))
    return code


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def godot_bin():
    for name in ("godot", "godot4", "godot-headless"):
        path = shutil.which(name)
        if path:
            return path
    for path in ("/usr/local/bin/godot", "/opt/runtime/godot", "/opt/godot/bin/godot"):
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return None


def template_dir():
    candidates = [
        os.environ.get("GODOT_EXPORT_TEMPLATES"),
        "/opt/godot/export_templates/4.7.stable",
        str(Path.home() / ".local/share/godot/export_templates/4.7.stable"),
    ]
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        candidates.append(str(Path(xdg) / "godot/export_templates/4.7.stable"))
    for candidate in candidates:
        if candidate and Path(candidate).is_dir():
            return Path(candidate)
    return None


def missing_templates(directory):
    if directory is None:
        return list(REQUIRED_TEMPLATE_FILES)
    return [name for name in REQUIRED_TEMPLATE_FILES if not (directory / name).is_file()]


def load_identity():
    if not IDENTITY_PATH.is_file():
        return None
    with IDENTITY_PATH.open(encoding="utf-8") as handle:
        return json.load(handle)


def run_godot(binary, args, timeout):
    started = time.perf_counter()
    completed = subprocess.run(
        [binary, *args],
        capture_output=True,
        text=True,
        timeout=timeout
    )
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return completed, elapsed_ms


def write_minimal_glb(path):
    # One triangle, enough for Godot's GLB importer to produce a cache entry.
    json_chunk = json.dumps({
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": 36}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": 36}],
        "accessors": [{
            "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
            "max": [1, 1, 0], "min": [0, 0, 0]
        }],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "nodes": [{"mesh": 0}],
        "scenes": [{"nodes": [0]}],
        "scene": 0
    }, separators=(",", ":")).encode("utf-8")
    json_chunk += b" " * ((4 - (len(json_chunk) % 4)) % 4)
    binary = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0)
    total = 12 + 8 + len(json_chunk) + 8 + len(binary)
    with open(path, "wb") as handle:
        handle.write(struct.pack("<4sII", b"glTF", 2, total))
        handle.write(struct.pack("<I4s", len(json_chunk), b"JSON"))
        handle.write(json_chunk)
        handle.write(struct.pack("<I4s", len(binary), b"BIN\x00"))
        handle.write(binary)


def write_project(project, glb_path):
    project.mkdir(parents=True, exist_ok=True)
    (project / "project.godot").write_text(
        "\n".join([
            "config_version=5",
            "[application]",
            'config/name="NyaNinjaLaboratoryGodot"',
            'run/main_scene="res://main.tscn"',
            'config/features=PackedStringArray("4.7", "GL Compatibility")',
            "[rendering]",
            'renderer/rendering_method="gl_compatibility"',
            ""
        ]),
        encoding="utf-8"
    )
    (project / "main.tscn").write_text(
        '[gd_scene format=3]\n\n[node name="Main" type="Node3D"]\n',
        encoding="utf-8"
    )
    (project / "export_presets.cfg").write_text(
        "\n".join([
            "[preset.0]",
            'name="Browser"',
            'platform="Web"',
            "runnable=true",
            'export_path="dist/index.html"',
            "[preset.0.options]",
            "threads/emscripten_pool_size=0",
            "variant/extensions_support=false",
            ""
        ]),
        encoding="utf-8"
    )
    destination = project / "candidate.glb"
    if Path(glb_path).resolve() != destination.resolve():
        shutil.copy(glb_path, destination)
    (project / "dist").mkdir(exist_ok=True)


def blocked(reason, **extra):
    payload = {
        "schema": "nyaninja/laboratory-godot-verify/v1",
        "status": "not_run",
        "reason": reason,
        "gameplay": "not_run",
        "runtime": "not_run",
        "import": "not_run",
        "export": "not_run",
        **extra
    }
    return emit(payload, 2)


def rejected(reason, **extra):
    payload = {
        "schema": "nyaninja/laboratory-godot-verify/v1",
        "status": "rejected",
        "reason": reason,
        "gameplay": "not_run",
        **extra
    }
    return emit(payload, 1)


def preflight():
    binary = godot_bin()
    if not binary:
        return None, blocked("GODOT_HEADLESS_NOT_INSTALLED")
    templates = template_dir()
    missing = missing_templates(templates)
    if missing:
        return None, blocked("GODOT_EXPORT_TEMPLATES_MISSING", missingTemplates=missing)
    version = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=15)
    version_text = (version.stdout or version.stderr or "").strip().splitlines()
    version_line = version_text[0] if version_text else ""
    if version.returncode != 0 or not version_line.startswith(PINNED_VERSION_PREFIX):
        return None, rejected("GODOT_VERSION_PIN_MISMATCH", version=version_line, binary=binary)
    identity = load_identity()
    binary_sha256 = sha256_file(binary)
    if identity:
        if identity.get("binarySha256") != binary_sha256:
            return None, rejected("GODOT_BINARY_DIGEST_MISMATCH", binarySha256=binary_sha256)
        expected_template = identity.get("webNothreadsReleaseSha256")
        actual_template = sha256_file(templates / "web_nothreads_release.zip")
        if expected_template and expected_template != actual_template:
            return None, rejected("GODOT_EXPORT_TEMPLATE_DIGEST_MISMATCH", exportTemplateSha256=actual_template)
    return {
        "binary": binary,
        "templates": str(templates),
        "version": version_line,
        "binarySha256": binary_sha256,
        "identity": identity
    }, None


def smoke(glb_path):
    ready, failure = preflight()
    if failure is not None:
        return failure
    with tempfile.TemporaryDirectory(prefix="nyaninja-godot-smoke-") as tmp:
        project = Path(tmp)
        glb = Path(glb_path) if glb_path else project / "candidate.glb"
        if glb_path and not glb.is_file():
            return rejected("GLB_MISSING")
        if not glb_path:
            write_minimal_glb(glb)
        write_project(project, glb)
        imported, import_ms = run_godot(ready["binary"], ["--headless", "--path", str(project), "--import"], 60)
        started, start_ms = run_godot(ready["binary"], ["--headless", "--path", str(project), "--quit"], 30)
        passed = imported.returncode == 0 and started.returncode == 0
        payload = {
            "schema": "nyaninja/laboratory-godot-verify/v1",
            "status": "produced" if passed else "rejected",
            "engine": "godot",
            "binary": ready["binary"],
            "version": ready["version"],
            "binarySha256": ready["binarySha256"],
            "import": "passed" if imported.returncode == 0 else "failed",
            "runtime": "smoke_passed" if started.returncode == 0 else "failed",
            "export": "not_run",
            "gameplay": "not_run",
            "importMs": import_ms,
            "startMs": start_ms,
            "importExit": imported.returncode,
            "smokeExit": started.returncode
        }
        return emit(payload, 0 if passed else 1)


def accept(project_root, keep_project):
    ready, failure = preflight()
    if failure is not None:
        return failure
    project = Path(project_root)
    project.mkdir(parents=True, exist_ok=True)
    glb = project / "candidate.glb"
    write_minimal_glb(glb)
    write_project(project, glb)
    cache_dir = project / ".godot"
    cold, cold_ms = run_godot(ready["binary"], ["--headless", "--quit"], 30)
    warm, warm_ms = run_godot(ready["binary"], ["--headless", "--quit"], 30)
    imported, import_ms = run_godot(ready["binary"], ["--headless", "--path", str(project), "--import"], 90)
    imported_cache = cache_dir.is_dir()
    warm_import, warm_import_ms = run_godot(ready["binary"], ["--headless", "--path", str(project), "--import"], 90)
    cache_preserved = cache_dir.is_dir() and imported_cache
    built, build_ms = run_godot(ready["binary"], ["--headless", "--path", str(project), "--editor", "--quit"], 90)
    exported, export_ms = run_godot(
        ready["binary"],
        ["--headless", "--path", str(project), "--export-release", "Browser", "dist/index.html"],
        180
    )
    export_files = {
        name: (project / "dist" / name).is_file()
        for name in ("index.html", "index.js", "index.wasm", "index.pck")
    }
    passed = (
        cold.returncode == 0 and warm.returncode == 0 and imported.returncode == 0
        and warm_import.returncode == 0 and built.returncode == 0 and exported.returncode == 0
        and all(export_files.values()) and cache_preserved
    )
    payload = {
        "schema": "nyaninja/laboratory-godot-verify/v1",
        "status": "passed" if passed else "rejected",
        "engine": "godot",
        "binary": ready["binary"],
        "version": ready["version"],
        "binarySha256": ready["binarySha256"],
        "templates": ready["templates"],
        "identity": ready["identity"],
        "coldStartMs": cold_ms,
        "warmStartMs": warm_ms,
        "importMs": import_ms,
        "warmImportMs": warm_import_ms,
        "buildMs": build_ms,
        "exportMs": export_ms,
        "cachePreserved": cache_preserved,
        "exportFiles": export_files,
        "import": "passed" if imported.returncode == 0 else "failed",
        "build": "passed" if built.returncode == 0 else "failed",
        "export": "passed" if exported.returncode == 0 and all(export_files.values()) else "failed",
        "runtime": "smoke_passed" if cold.returncode == 0 and warm.returncode == 0 else "failed",
        "gameplay": "not_run",
        "project": str(project)
    }
    if not passed:
        payload["stderrTail"] = {
            "cold": (cold.stderr or "")[-500:],
            "import": (imported.stderr or "")[-500:],
            "build": (built.stderr or "")[-500:],
            "export": (exported.stderr or exported.stdout or "")[-800:]
        }
    if not keep_project:
        shutil.rmtree(project, ignore_errors=True)
    return emit(payload, 0 if passed else 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", nargs="?", default="accept", choices=("accept", "smoke", "preflight"))
    parser.add_argument("--glb")
    parser.add_argument("--project", default="/tmp/nyaninja-godot-laboratory")
    parser.add_argument("--keep-project", action="store_true")
    args = parser.parse_args()
    if args.mode == "preflight":
        ready, failure = preflight()
        if failure is not None:
            return failure
        return emit({
            "schema": "nyaninja/laboratory-godot-verify/v1",
            "status": "ready",
            "reason": None,
            "engine": "godot",
            "binary": ready["binary"],
            "version": ready["version"],
            "binarySha256": ready["binarySha256"],
            "templates": ready["templates"],
            "gameplay": "not_run"
        }, 0)
    if args.mode == "smoke":
        return smoke(args.glb)
    return accept(args.project, args.keep_project)


if __name__ == "__main__":
    sys.exit(main())
