"""Package an existing GLB into durable text chunks for NyaNinja import."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

def sha(data):
    return hashlib.sha256(data).hexdigest()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("glb", type=Path)
    parser.add_argument("--workspace", type=Path, default=Path("/workspace"))
    args = parser.parse_args()
    with args.glb.open("rb") as source:
        data = source.read(8 * 1024 * 1024 + 1)
    if len(data) < 12 or len(data) > 8 * 1024 * 1024 or data[:4] != b"glTF":
        raise ValueError("Invalid or oversized GLB")
    digest = sha(data)
    relative = Path("assets/construction") / digest
    target = args.workspace / relative
    if (len(data) + 131071) // 131072 > 64:
        raise ValueError('Chunk budget exceeded')
    target.mkdir(parents=True, exist_ok=True)
    chunks = []
    for index, offset in enumerate(range(0, len(data), 131072)):
        encoded = base64.b64encode(data[offset:offset+131072])
        name = f"chunk-{index:03d}.txt"
        chunks.append({"path": (relative / name).as_posix(), "sha256": sha(encoded)})
        (target / name).write_bytes(encoded)
    if len(chunks) > 64:
        raise ValueError("Chunk budget exceeded")
    manifest = json.dumps({"schema": "nyaninja/engine-glb-export/v1", "chunks": chunks,
                           "glbSha256": digest}, separators=(",", ":")).encode()
    (target / "manifest.json").write_bytes(manifest)
    print(json.dumps({"manifestPath": (relative / "manifest.json").as_posix(),
                      "manifestSha256": sha(manifest), "glbSha256": digest}))

if __name__ == "__main__":
    main()
