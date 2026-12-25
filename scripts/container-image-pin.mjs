#!/usr/bin/env node
/**
 * Bind Laboratory container images to an immutable Cloudflare registry digest.
 * Worker-only deploys reuse the pin. A container source change fails closed
 * until the pin is updated to a newly verified digest.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CONTAINER_IMAGE_PIN_SCHEMA = 'nyaninja/container-image-pin/v1';
export const CONTAINER_IMAGE_PIN_PATH = 'container/image-pin.json';
export const PINNED_IMAGE_PATTERN =
  /^registry\.cloudflare\.com\/[a-f0-9]{32}\/[a-z0-9._-]+@sha256:[a-f0-9]{64}$/;

const sha256 = value => createHash('sha256').update(value).digest('hex');

async function collectContainerFiles(root) {
  const files = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name !== 'image-pin.json') files.push(path);
    }
  }
  await walk(root);
  return files.sort();
}

export async function computeContainerSourceDigest(repoRoot = process.cwd()) {
  const containerRoot = resolve(repoRoot, 'container');
  const files = await collectContainerFiles(containerRoot);
  if (!files.length) throw new Error('CONTAINER_SOURCE_EMPTY');
  const hash = createHash('sha256');
  for (const file of files) {
    const rel = relative(repoRoot, file).replaceAll('\\', '/');
    const digest = sha256(await readFile(file));
    hash.update(rel);
    hash.update('\0');
    hash.update(digest);
    hash.update('\n');
  }
  return hash.digest('hex');
}

export function parseContainerImagePin(raw) {
  const pin = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!pin || typeof pin !== 'object' || Array.isArray(pin)) {
    throw new Error('CONTAINER_IMAGE_PIN_INVALID');
  }
  if (pin.schema !== CONTAINER_IMAGE_PIN_SCHEMA) throw new Error('CONTAINER_IMAGE_PIN_SCHEMA_INVALID');
  if (typeof pin.sourceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(pin.sourceDigest)) {
    throw new Error('CONTAINER_IMAGE_PIN_SOURCE_DIGEST_INVALID');
  }
  if (typeof pin.image !== 'string' || !PINNED_IMAGE_PATTERN.test(pin.image)) {
    throw new Error('CONTAINER_IMAGE_PIN_IMAGE_INVALID');
  }
  return pin;
}

export function readWranglerContainerImages(configText) {
  const config = JSON.parse(configText);
  const containers = Array.isArray(config.containers) ? config.containers : [];
  return containers.map(container => ({
    className: container.class_name,
    image: container.images?.base?.image ?? null,
    dockerfile: container.images?.base?.dockerfile ?? null
  }));
}

export async function verifyContainerImagePin({
  repoRoot = process.cwd(),
  pinPath = CONTAINER_IMAGE_PIN_PATH,
  wranglerPath = 'wrangler.jsonc'
} = {}) {
  const pin = parseContainerImagePin(await readFile(resolve(repoRoot, pinPath), 'utf8'));
  const sourceDigest = await computeContainerSourceDigest(repoRoot);
  if (sourceDigest !== pin.sourceDigest) {
    throw new Error('CONTAINER_IMAGE_PIN_STALE');
  }
  const images = readWranglerContainerImages(await readFile(resolve(repoRoot, wranglerPath), 'utf8'));
  if (images.length < 2) throw new Error('CONTAINER_IMAGE_BINDINGS_MISSING');
  for (const binding of images) {
    if (binding.dockerfile) throw new Error('CONTAINER_IMAGE_DOCKERFILE_STILL_BOUND');
    if (binding.image !== pin.image) throw new Error('CONTAINER_IMAGE_PIN_MISMATCH');
  }
  return { pin, sourceDigest, images };
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const command = process.argv[2] ?? 'verify';
  try {
    if (command === 'digest') {
      process.stdout.write(await computeContainerSourceDigest() + '\n');
    } else if (command === 'verify') {
      const result = await verifyContainerImagePin();
      process.stdout.write(JSON.stringify({
        ok: true,
        sourceDigest: result.sourceDigest,
        image: result.pin.image
      }) + '\n');
    } else {
      throw new Error('CONTAINER_IMAGE_PIN_COMMAND_INVALID');
    }
  } catch (error) {
    process.stderr.write(String(error?.message ?? error) + '\n');
    process.exitCode = 1;
  }
}
