#!/usr/bin/env node
/**
 * Observe a built Laboratory image and fail if Blender/Godot versions or
 * digests do not match the production pin contract.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { evaluateLaboratoryToolCompat } from './laboratory-tool-compat.mjs';

const image = process.argv[2];
if (!image) {
  process.stderr.write('LABORATORY_IMAGE_REQUIRED\n');
  process.exit(1);
}

const probe = `
set -e
blender_version=$(blender --background --factory-startup --version | head -1)
godot_present=false
identity_present=false
godot_version=
godot_binary_sha256=
web_template_sha256=
identity=null
if command -v godot >/dev/null 2>&1; then
  godot_present=true
  godot_version=$(godot --version | head -1)
  if [ -f /usr/local/bin/godot ]; then
    godot_binary_sha256=$(sha256sum /usr/local/bin/godot | awk '{print $1}')
  fi
  if [ -f /opt/godot/export_templates/4.7.stable/web_nothreads_release.zip ]; then
    web_template_sha256=$(sha256sum /opt/godot/export_templates/4.7.stable/web_nothreads_release.zip | awk '{print $1}')
  fi
fi
if [ -f /etc/nyaninja-godot-identity.json ]; then
  identity_present=true
  identity=$(cat /etc/nyaninja-godot-identity.json)
fi
node -e 'const observation={blenderVersion:process.argv[1], godotPresent:process.argv[2]==="true", identityPresent:process.argv[3]==="true", godotVersion:process.argv[4]||null, godotBinarySha256:process.argv[5]||null, webTemplateSha256:process.argv[6]||null, identity:process.argv[7]==="null"?null:JSON.parse(process.argv[7])}; process.stdout.write(JSON.stringify(observation));' "$blender_version" "$godot_present" "$identity_present" "$godot_version" "$godot_binary_sha256" "$web_template_sha256" "$identity"
`;

const observed = spawnSync('docker', ['run', '--rm', '--network', 'none', image, 'bash', '-lc', probe], {
  encoding: 'utf8'
});
if (observed.status !== 0) {
  process.stderr.write(observed.stderr || observed.stdout || 'LABORATORY_TOOL_OBSERVATION_FAILED\n');
  process.exit(observed.status ?? 1);
}
const observation = JSON.parse(observed.stdout);
const result = evaluateLaboratoryToolCompat(observation);
process.stdout.write(JSON.stringify({ observation, result }) + '\n');

if (process.argv[1] && pathToFileURL(process.argv[1]).href !== import.meta.url) {
  // Imported by tests; CLI runs above.
}
