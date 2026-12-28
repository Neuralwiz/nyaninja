import { readFile, writeFile } from 'node:fs/promises';

const bridge = await readFile(new URL('../src/core/blender-bridge.py', import.meta.url), 'utf8');
const geom = await readFile(new URL('../src/core/blender_geom_lib.py', import.meta.url), 'utf8');
await writeFile(
  new URL('../src/core/blender-bridge-source.mjs', import.meta.url),
  '/** Generated from src/core/blender-bridge.py. Do not edit by hand. */\nexport const BLENDER_BRIDGE_SCRIPT = ' + JSON.stringify(bridge) + ';\n'
);
await writeFile(
  new URL('../src/core/blender-geom-lib-source.mjs', import.meta.url),
  '/** Generated from src/core/blender_geom_lib.py. Do not edit by hand. */\nexport const BLENDER_GEOM_LIB_SCRIPT = ' + JSON.stringify(geom) + ';\n'
);
