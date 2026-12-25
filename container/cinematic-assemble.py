"""Assemble contiguous, hash-verified cinematic preview frames into MP4."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile

def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    manifest = args.manifest.resolve()
    if not manifest.is_relative_to(Path("/workspace").resolve()):
        raise ValueError("Manifest outside workspace")
    if manifest.stat().st_size > 65536:
        raise ValueError("Manifest too large")
    doc = json.loads(manifest.read_text())
    frames = doc["frames"]
    fps = doc["fps"]
    if doc["schema"] != "nyaninja/cinematic-preview/v1" or not 2 <= len(frames) <= 24:
        raise ValueError("Invalid preview manifest")
    if not isinstance(fps, (int, float)) or not math.isfinite(fps) or not 1 <= fps <= 120:
        raise ValueError("Invalid frame rate")
    with tempfile.TemporaryDirectory(dir=manifest.parent) as temp:
        staging = Path(temp)
        for i, row in enumerate(frames):
            frame = row["frame"]
            if type(frame) is not int or frame != frames[0]["frame"] + i:
                raise ValueError("Sparse frames cannot establish continuous motion")
            name = f"frame-{frame:06d}.png"
            path = manifest.parent / name
            if row["file"] != name or path.is_symlink() or not path.is_file():
                raise ValueError("Invalid frame path")
            if path.stat().st_size != row["bytes"] or path.stat().st_size > 8388608:
                raise ValueError("Invalid frame size")
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != row["sha256"]:
                raise ValueError("Frame hash mismatch")
            (staging / f"{i:06d}.png").write_bytes(data)
        video = staging / "preview.mp4"
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-framerate", str(fps),
                        "-i", str(staging / "%06d.png"), "-frames:v", str(len(frames)),
                        "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264",
                        "-threads", "2", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                        str(video)], check=True, timeout=90)
        result = {"schema": "nyaninja/cinematic-video/v1", "sourceManifestSha256": sha(manifest),
                  "videoSha256": sha(video), "bytes": video.stat().st_size,
                  "frames": len(frames), "fps": fps, "durationSeconds": len(frames)/fps,
                  "visualQuality": "not_run", "audio": "none"}
        with (manifest.parent / "preview.mp4").open("xb") as target:
            target.write(video.read_bytes())
        print(json.dumps(result, ensure_ascii=False))

if __name__ == "__main__":
    main()
