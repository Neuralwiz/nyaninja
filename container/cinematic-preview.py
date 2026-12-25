"""Render bounded, revision-bound previews of an authored Blender scene.
Run inside the existing isolated execution computer, not on the host.
"""
import argparse
import hashlib
import json
from pathlib import Path
import bpy

def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def main():
    import sys
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--frames", required=True, nargs="+", type=int)
    parser.add_argument("--width", type=int, default=640)
    parser.add_argument("--height", type=int, default=360)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if not 1 <= len(args.frames) <= 24 or len(set(args.frames)) != len(args.frames):
        raise ValueError("Invalid preview frame budget")
    if not 64 <= args.width <= 1280 or not 64 <= args.height <= 720:
        raise ValueError("Invalid preview resolution")
    scene = bpy.context.scene
    if not bpy.data.filepath or not scene.camera:
        raise ValueError("Saved scene and active camera required")
    if any(f < scene.frame_start or f > scene.frame_end for f in args.frames):
        raise ValueError("Frame outside authored timeline")
    source = Path(bpy.data.filepath)
    source_hash = digest(source)
    output = args.output.resolve()
    workspace = Path("/workspace").resolve()
    if not output.is_relative_to(workspace) or output == workspace:
        raise ValueError("Output must be inside workspace")
    output.mkdir(parents=True, exist_ok=False)
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 8
    scene.render.resolution_x = args.width
    scene.render.resolution_y = args.height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.use_file_extension = True
    scene.render.use_compositing = False
    scene.render.use_sequencer = False
    scene.render.use_multiview = False
    scene.render.use_border = False
    frames = []
    for frame in sorted(args.frames):
        scene.frame_set(frame)
        path = output / f"frame-{frame:06d}.png"
        scene.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        if not path.is_file() or path.stat().st_size == 0:
            raise RuntimeError("Missing rendered frame")
        camera = scene.camera.evaluated_get(bpy.context.evaluated_depsgraph_get())
        frames.append({"frame": frame, "file": path.name, "sha256": digest(path), "bytes": path.stat().st_size,
                       "camera": camera.name, "cameraMatrix": [list(row) for row in camera.matrix_world],
                       "lensMm": camera.data.lens, "cameraType": camera.data.type,
                       "orthoScale": camera.data.ortho_scale, "shiftX": camera.data.shift_x, "shiftY": camera.data.shift_y})
    if digest(source) != source_hash:
        raise RuntimeError("Scene changed during render")
    manifest = {"schema": "nyaninja/cinematic-preview/v1", "sceneSha256": source_hash,
                "blenderVersion": bpy.app.version_string, "width": args.width, "height": args.height,
                "fps": scene.render.fps / scene.render.fps_base, "frames": frames,
                "visualQuality": "not_run", "motionContinuity": "not_run", "compositing": "disabled_for_preview",
                "renderEngine": "CYCLES", "samples": 8,
                "comparisonContext": {"viewTransform": scene.view_settings.view_transform,
                    "look": scene.view_settings.look, "exposure": scene.view_settings.exposure,
                    "gamma": scene.view_settings.gamma, "pixelAspect": [scene.render.pixel_aspect_x, scene.render.pixel_aspect_y]},
                "externalDependenciesVerified": False}
    (output / "manifest.json").write_text(json.dumps(manifest, sort_keys=True, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(manifest, sort_keys=True, ensure_ascii=False))

if __name__ == "__main__":
    main()
