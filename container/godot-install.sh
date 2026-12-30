#!/bin/bash
# Install checksum-pinned Godot 4.7-stable and matching export templates.
# A missing download, checksum mismatch, or incomplete template tree fails the image build.
set -euo pipefail

VERSION_TAG="4.7-stable"
VERSION_DIR="4.7.stable"
BASE_URL="https://github.com/godotengine/godot-builds/releases/download/${VERSION_TAG}"
EDITOR_ZIP="Godot_v4.7-stable_linux.x86_64.zip"
TEMPLATES_TPZ="Godot_v4.7-stable_export_templates.tpz"
EDITOR_SHA512="b639ca9c1ddea39bb3df89bd5283a51ca6047467abe6b25e9436566f2b2082ede633025073989ecf39c7d5d3c2493d80ea13e3af6dd5e261bbf89e462d6d2214"
TEMPLATES_SHA512="1035dfde4edcc2472bb0c0b9610ce3ee9302642c2b9957e9066372f9f6bb759ab250c8887551a66f0bc5f51bbd9a58bb45e33a0f29844e97615a9b1138c1120e"

workdir="$(mktemp -d)"
cleanup() { rm -rf "$workdir"; }
trap cleanup EXIT

curl -fsSL --retry 3 --retry-delay 2 -o "$workdir/$EDITOR_ZIP" "$BASE_URL/$EDITOR_ZIP"
curl -fsSL --retry 3 --retry-delay 2 -o "$workdir/$TEMPLATES_TPZ" "$BASE_URL/$TEMPLATES_TPZ"
printf '%s  %s\n' "$EDITOR_SHA512" "$workdir/$EDITOR_ZIP" | sha512sum -c -
printf '%s  %s\n' "$TEMPLATES_SHA512" "$workdir/$TEMPLATES_TPZ" | sha512sum -c -

unzip -q "$workdir/$EDITOR_ZIP" -d "$workdir/editor"
install -d /opt/godot/bin /opt/godot/export_templates /opt/runtime
install -m 0755 "$workdir/editor/Godot_v4.7-stable_linux.x86_64" /opt/godot/bin/godot
install -m 0755 /opt/godot/bin/godot /usr/local/bin/godot

unzip -q "$workdir/$TEMPLATES_TPZ" -d "$workdir/templates"
if [ ! -f "$workdir/templates/templates/version.txt" ] || [ ! -f "$workdir/templates/templates/web_nothreads_release.zip" ]; then
  echo "GODOT_EXPORT_TEMPLATES_INCOMPLETE" >&2
  exit 1
fi
template_version="$(tr -d '[:space:]' < "$workdir/templates/templates/version.txt")"
if [ "$template_version" != "$VERSION_DIR" ]; then
  echo "GODOT_EXPORT_TEMPLATES_VERSION_MISMATCH:$template_version" >&2
  exit 1
fi
rm -rf "/opt/godot/export_templates/${VERSION_DIR}"
mv "$workdir/templates/templates" "/opt/godot/export_templates/${VERSION_DIR}"

ln -sfn /usr/local/bin/godot /opt/runtime/godot
ln -sfn /usr/local/bin/godot /usr/local/bin/godot4
ln -sfn /usr/local/bin/godot /usr/local/bin/godot-headless

mkdir -p /root/.local/share/godot/export_templates
ln -sfn "/opt/godot/export_templates/${VERSION_DIR}" /root/.local/share/godot/export_templates/${VERSION_DIR}

binary_sha256="$(sha256sum /usr/local/bin/godot | awk '{print $1}')"
templates_sha256="$(sha256sum "/opt/godot/export_templates/${VERSION_DIR}/web_nothreads_release.zip" | awk '{print $1}')"
version_output="$(/usr/local/bin/godot --headless --version)"
python3 - "$binary_sha256" "$templates_sha256" "$version_output" "$EDITOR_SHA512" "$TEMPLATES_SHA512" <<'PY'
import json, sys
binary_sha256, templates_sha256, version_output, editor_sha512, templates_sha512 = sys.argv[1:]
identity = {
    "schema": "nyaninja/laboratory-godot-identity/v1",
    "engine": "godot",
    "version": "4.7.0",
    "versionTag": "4.7-stable",
    "versionDir": "4.7.stable",
    "versionOutput": version_output.strip().splitlines()[0] if version_output.strip() else "",
    "executable": "/usr/local/bin/godot",
    "binary": "/opt/godot/bin/godot",
    "binarySha256": binary_sha256,
    "exportTemplateDir": "/opt/godot/export_templates/4.7.stable",
    "exportTemplateArchiveSha512": templates_sha512,
    "editorArchiveSha512": editor_sha512,
    "webNothreadsReleaseSha256": templates_sha256,
    "plannerExecutable": "/opt/runtime/godot"
}
if not identity["versionOutput"].startswith("4.7"):
    raise SystemExit("GODOT_VERSION_PIN_MISMATCH")
with open("/etc/nyaninja-godot-identity.json", "w", encoding="utf-8") as handle:
    json.dump(identity, handle, indent=2, sort_keys=True)
    handle.write("\n")
print(json.dumps(identity, sort_keys=True))
PY
