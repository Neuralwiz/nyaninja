// Blender prints "Blender quit" after a --python script. The preview manifest is
// the last JSON object on stdout, not necessarily the last line.
export function parseGlbPreviewManifest(stdout) {
  const lines = String(stdout || '').split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const manifest = JSON.parse(line);
      if (manifest && manifest.schema === 'nyaninja/glb-preview/v1') return manifest;
    } catch {
      // Keep scanning earlier lines. Blender trailer text is not a manifest.
    }
  }
  return null;
}
