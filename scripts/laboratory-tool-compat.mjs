#!/usr/bin/env node
/**
 * Fail closed when a Laboratory image's observed tools do not match the
 * versions production is pinned to run. Missing Godot is allowed only when
 * the identity file is also absent. A partial install is a mismatch.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const EXPECTED_BLENDER_VERSION = '3.4.1';
export const EXPECTED_GODOT_VERSION = '4.7.stable.official.5b4e0cb0f';
export const EXPECTED_GODOT_BINARY_SHA256 = 'f85bbc6b15e22416c7d797cd60b63286dd67b9cb13498847056c18520ae55a75';
export const EXPECTED_WEB_TEMPLATE_SHA256 = '6e1d01e7d8995a2dfec8b33dc530f02c034906267ec441288c2a3318d49e00b9';

const fail = code => { throw new Error(code); };

export function evaluateLaboratoryToolCompat(observation = {}) {
  const blender = String(observation.blenderVersion ?? '').trim();
  if (!blender.startsWith('Blender ' + EXPECTED_BLENDER_VERSION) && blender !== EXPECTED_BLENDER_VERSION) {
    fail('LABORATORY_BLENDER_VERSION_MISMATCH');
  }
  const godotPresent = observation.godotPresent === true;
  const identityPresent = observation.identity != null;
  if (godotPresent !== identityPresent) fail('LABORATORY_GODOT_IDENTITY_PARTIAL');
  if (!godotPresent) {
    return Object.freeze({
      status: 'compatible',
      blenderVersion: EXPECTED_BLENDER_VERSION,
      godot: 'absent',
      productionGodotRequired: false
    });
  }
  const identity = observation.identity;
  if (identity?.schema !== 'nyaninja/laboratory-godot-identity/v1') fail('LABORATORY_GODOT_IDENTITY_INVALID');
  if (String(observation.godotVersion ?? '').trim() !== EXPECTED_GODOT_VERSION) fail('LABORATORY_GODOT_VERSION_MISMATCH');
  if (identity.versionOutput !== EXPECTED_GODOT_VERSION) fail('LABORATORY_GODOT_VERSION_MISMATCH');
  if (observation.godotBinarySha256 !== EXPECTED_GODOT_BINARY_SHA256 ||
      identity.binarySha256 !== EXPECTED_GODOT_BINARY_SHA256) {
    fail('LABORATORY_GODOT_BINARY_DIGEST_MISMATCH');
  }
  if (observation.webTemplateSha256 !== EXPECTED_WEB_TEMPLATE_SHA256 ||
      identity.webNothreadsReleaseSha256 !== EXPECTED_WEB_TEMPLATE_SHA256) {
    fail('LABORATORY_GODOT_TEMPLATE_DIGEST_MISMATCH');
  }
  return Object.freeze({
    status: 'compatible',
    blenderVersion: EXPECTED_BLENDER_VERSION,
    godot: EXPECTED_GODOT_VERSION,
    godotBinarySha256: EXPECTED_GODOT_BINARY_SHA256,
    webTemplateSha256: EXPECTED_WEB_TEMPLATE_SHA256
  });
}

export async function sha256File(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function main() {
  const observation = JSON.parse(await readFile(process.argv[2] ?? '/dev/stdin', 'utf8'));
  const result = evaluateLaboratoryToolCompat(observation);
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    process.stderr.write(String(error?.message ?? error) + '\n');
    process.exitCode = 1;
  });
}
