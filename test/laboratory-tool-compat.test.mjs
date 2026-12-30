import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPECTED_BLENDER_VERSION,
  EXPECTED_GODOT_BINARY_SHA256,
  EXPECTED_GODOT_VERSION,
  EXPECTED_WEB_TEMPLATE_SHA256,
  evaluateLaboratoryToolCompat
} from '../scripts/laboratory-tool-compat.mjs';

const godotIdentity = {
  schema: 'nyaninja/laboratory-godot-identity/v1',
  versionOutput: EXPECTED_GODOT_VERSION,
  binarySha256: EXPECTED_GODOT_BINARY_SHA256,
  webNothreadsReleaseSha256: EXPECTED_WEB_TEMPLATE_SHA256
};

test('missing Godot is incompatible', () => {
  assert.throws(() => evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender ' + EXPECTED_BLENDER_VERSION,
    godotPresent: false,
    identityPresent: false,
    identity: null
  }), /LABORATORY_GODOT_MISSING/);
});

test('Godot binary without the identity file is a partial install', () => {
  assert.throws(() => evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender ' + EXPECTED_BLENDER_VERSION,
    godotPresent: true,
    identityPresent: false,
    godotVersion: EXPECTED_GODOT_VERSION,
    godotBinarySha256: EXPECTED_GODOT_BINARY_SHA256,
    webTemplateSha256: EXPECTED_WEB_TEMPLATE_SHA256,
    identity: null
  }), /LABORATORY_GODOT_PARTIAL_INSTALL/);
});

test('Godot identity without the binary is a partial install', () => {
  assert.throws(() => evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender ' + EXPECTED_BLENDER_VERSION,
    godotPresent: false,
    identityPresent: true,
    identity: godotIdentity
  }), /LABORATORY_GODOT_PARTIAL_INSTALL/);
});

test('published Godot image identity is compatible when binary and template digests match', () => {
  const result = evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender ' + EXPECTED_BLENDER_VERSION,
    godotPresent: true,
    identityPresent: true,
    godotVersion: EXPECTED_GODOT_VERSION,
    godotBinarySha256: EXPECTED_GODOT_BINARY_SHA256,
    webTemplateSha256: EXPECTED_WEB_TEMPLATE_SHA256,
    identity: godotIdentity
  });
  assert.equal(result.status, 'compatible');
  assert.equal(result.godot, EXPECTED_GODOT_VERSION);
});

test('version or digest mismatch fails closed', () => {
  assert.throws(() => evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender 4.0.0',
    godotPresent: true,
    identityPresent: true,
    identity: godotIdentity
  }), /LABORATORY_BLENDER_VERSION_MISMATCH/);
  assert.throws(() => evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender ' + EXPECTED_BLENDER_VERSION,
    godotPresent: true,
    identityPresent: true,
    godotVersion: '4.8.stable.official.deadbeef',
    godotBinarySha256: EXPECTED_GODOT_BINARY_SHA256,
    webTemplateSha256: EXPECTED_WEB_TEMPLATE_SHA256,
    identity: { ...godotIdentity, versionOutput: '4.8.stable.official.deadbeef' }
  }), /LABORATORY_GODOT_VERSION_MISMATCH/);
  assert.throws(() => evaluateLaboratoryToolCompat({
    blenderVersion: 'Blender ' + EXPECTED_BLENDER_VERSION,
    godotPresent: true,
    identityPresent: true,
    godotVersion: EXPECTED_GODOT_VERSION,
    godotBinarySha256: 'a'.repeat(64),
    webTemplateSha256: EXPECTED_WEB_TEMPLATE_SHA256,
    identity: godotIdentity
  }), /LABORATORY_GODOT_BINARY_DIGEST_MISMATCH/);
});
