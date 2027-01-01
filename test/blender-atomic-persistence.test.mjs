import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('Blender persistence preserves committed generation when publication fails', { skip: process.platform !== 'linux' }, () => {
  const script = String.raw`
import ast, base64, hashlib, json, os, tempfile
from pathlib import Path
from unittest.mock import patch

source = ast.parse(Path(os.sys.argv[1]).read_text())
names = {"digest_bytes", "fail", "workspace_path", "_atomic_blend_write",
         "persist_blend_chunks", "restore_blend_from_chunks"}
nodes = [n for n in source.body if isinstance(n, ast.FunctionDef) and n.name in names]
assert {n.name for n in nodes} == names
ns = dict(globals(), BLEND_PERSIST_DIR="assets/application/persist", BLEND_CHUNK_BYTES=8)
exec(compile(ast.Module(body=nodes, type_ignores=[]), "<bridge persistence>", "exec"), ns)
with tempfile.TemporaryDirectory() as root:
    workspace = Path(root).resolve()
    rel = "assets/application/scene.blend"
    target = workspace / rel
    target.parent.mkdir(parents=True)
    old, new = b"old generation payload", b"new generation payload with more bytes"
    target.write_bytes(old)
    ns["persist_blend_chunks"](workspace, target)
    manifest = workspace / ns["BLEND_PERSIST_DIR"] / "blend-manifest.json"
    previous = manifest.read_bytes()
    real_replace = os.replace
    for failure in ("chunk", "manifest"):
        target.write_bytes(new)
        def interrupt(src, dst):
            if (failure == "chunk" and Path(dst).name.startswith("chunk-")) or (
                    failure == "manifest" and Path(dst) == manifest):
                raise OSError("injected interruption")
            return real_replace(src, dst)
        with patch.object(os, "replace", side_effect=interrupt):
            try:
                ns["persist_blend_chunks"](workspace, target)
            except OSError as exc:
                assert str(exc) == "injected interruption"
            else:
                raise AssertionError("fault did not trigger")
        assert manifest.read_bytes() == previous
        target.unlink()
        assert ns["restore_blend_from_chunks"](workspace, rel).read_bytes() == old
    target.write_bytes(new)
    ns["persist_blend_chunks"](workspace, target)
    target.unlink()
    assert ns["restore_blend_from_chunks"](workspace, rel).read_bytes() == new
    wrong = "assets/application/other.blend"
    try:
        ns["restore_blend_from_chunks"](workspace, wrong)
    except Exception as exc:
        assert "BLENDER_BLEND_PATH_MISMATCH" in str(exc), str(exc)
    else:
        raise AssertionError("wrong scene path accepted")
    assert not (workspace / wrong).exists()
    assert not list(manifest.parent.glob(".blend-write-*"))
`;
  const source = fileURLToPath(new URL('../src/core/blender-bridge.py', import.meta.url));
  const result = spawnSync('python3', ['-c', script, source], { encoding: 'utf8', timeout: 30000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
