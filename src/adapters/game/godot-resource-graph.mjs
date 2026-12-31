/**
 * Read-only Godot resource dependency preflight.
 *
 * Adapted from Ninja's project-owned asset usage / production workspace idea:
 * an asset that appears in a plan is not evidence that the scene loads it.
 *
 * An incomplete workspace snapshot CANNOT prove that a resource is absent;
 * similarly, matching file paths cannot prove a binary decoded or rendered.
 * This module makes both limitations explicit and never authorizes publication.
 */
export const GODOT_RESOURCE_GRAPH_SCHEMA = 'nyaninja/godot-resource-graph/v1';
const MAX_FILES = 4000;
const MAX_SOURCE_CHARS = 2_000_000;
const SOURCE = /\.(?:gd|tscn|tres|godot|gdshader|gdshaderinc)$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_REF = /(["'])res:\/\/([^"'\r\n]*)\1/g;
const UID_REF = /(["'])uid:\/\/([^"'\r\n]*)\1/g;

const safe = path => typeof path === 'string' && path.length > 0 && path.length <= 512 &&
  !path.startsWith('/') && !/[\\\\?#\x00-\x1f]/.test(path) &&
  path.split('/').every(part => part && part !== '.' && part !== '..');

function uniqueSorted(values) { return [...new Set(values)].sort(); }

/**
 * inventoryComplete is a trusted claim from the workspace snapshot provider,
 * never supplied by a generated game or model. Without this claim, unresolved
 * paths are unknown, not missing. Return path-only provenance, never raw source.
 */
export function inspectGodotResourceGraph({ files = [], inventoryComplete = false } = {}) {
  if (!Array.isArray(files) || files.length > MAX_FILES) {
    return { schema: GODOT_RESOURCE_GRAPH_SCHEMA, status: 'failed', reason: 'GODOT_RESOURCE_INVENTORY_INVALID' };
  }
  const inventory = new Map(), findings = [], references = [];
  let uidReferences = 0, dynamicReferences = 0, sourceFiles = 0, sourceChars = 0;
  for (const file of files) {
    if (!file || !safe(file.path)) {
      findings.push({ code: 'GODOT_RESOURCE_INVENTORY_PATH_INVALID', path: null });
      continue;
    }
    const previous = inventory.get(file.path);
    if (previous) {
      // Duplicate entries are ambiguous even if hashes happen to agree.
      findings.push({ code: 'GODOT_RESOURCE_INVENTORY_DUPLICATE', path: file.path });
      continue;
    }
    inventory.set(file.path, file);
    if (!SOURCE.test(file.path) || typeof file.content !== 'string') continue;
    sourceFiles++;
    sourceChars += file.content.length;
    if (sourceChars > MAX_SOURCE_CHARS) {
      return { schema: GODOT_RESOURCE_GRAPH_SCHEMA, status: 'failed', reason: 'GODOT_RESOURCE_SOURCE_BUDGET_EXCEEDED' };
    }
    // Quoted resource paths are a safe bounded subset of Godot's source syntax.
    // Dynamic paths, script-generated asset names and UID lookups are not proved.
    for (const match of file.content.matchAll(SOURCE_REF)) {
      const target = match[2];
      if (target === '') {
        // "res://" + dynamicName is not a known source path and must not
        // turn into either a confirmed missing asset or an invalid static path.
        dynamicReferences++;
      } else if (!safe(target)) {
        findings.push({ code: 'GODOT_RESOURCE_REFERENCE_INVALID', path: file.path });
      } else {
        references.push({ from: file.path, to: target });
      }
      if (references.length + findings.length > 16000) {
        return { schema: GODOT_RESOURCE_GRAPH_SCHEMA, status: 'failed', reason: 'GODOT_RESOURCE_REFERENCE_BUDGET_EXCEEDED' };
      }
    }
    uidReferences += [...file.content.matchAll(UID_REF)].length;
  }
  const deduped = new Map();
  for (const ref of references) deduped.set(ref.from + '\0' + ref.to, ref);
  const edges = [...deduped.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const unresolved = uniqueSorted(edges.filter(ref => !inventory.has(ref.to)).map(ref => ref.to));
  const bound = uniqueSorted(edges.filter(ref => inventory.has(ref.to)).map(ref => ref.to));
  const invalidSha = uniqueSorted(bound.filter(path => inventory.get(path).sha256 != null &&
    !SHA256.test(inventory.get(path).sha256)));
  for (const path of invalidSha) findings.push({ code: 'GODOT_RESOURCE_HASH_INVALID', path });
  const fatal = findings.length > 0;
  const incomplete = unresolved.length > 0 || uidReferences > 0 ||
    dynamicReferences > 0 || sourceFiles === 0;
  const status = fatal ? 'failed' : incomplete ? 'inconclusive' : 'inspected';
  return Object.freeze({
    schema: GODOT_RESOURCE_GRAPH_SCHEMA,
    status,
    reason: fatal ? findings[0].code :
      incomplete ? 'GODOT_RESOURCE_COVERAGE_INCOMPLETE' : null,
    verification: 'source-path-inventory-only',
    sourceFiles,
    referenceCount: edges.length,
    resolvedCount: bound.length,
    unresolvedCount: unresolved.length,
    unresolved: unresolved.slice(0, 40),
    uidReferences,
    dynamicReferences,
    inventoryComplete: inventoryComplete === true,
    // Only the trusted owner of a complete inventory can call missing paths
    // missing. For partial snapshots this is a diagnostic hint only.
    missingConfirmed: inventoryComplete === true ? unresolved.slice(0, 40) : [],
    references: edges.slice(0, 160),
    findings: findings.slice(0, 40),
    limitations: [
      'Resource path presence is not byte or renderer evidence.',
      'Dynamic ResourceLoader paths and UID references are not proven by a static scan.',
      'An incomplete workspace inventory does not prove a referenced file absent.'
    ]
  });
}
