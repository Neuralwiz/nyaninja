/**
 * Structured capability-gap detection.
 * A missing tool name is not itself a missing capability.
 */
import {
  CAPABILITY_NAME, digestValue, fail, isRecord
} from './capability-identity.mjs';
import { selectEvidenceDrivenReuse } from './capability-reuse.mjs';

export const CAPABILITY_REQUIREMENT_SCHEMA = 'nyaninja/capability-requirement/v1';
const GAP_CLASSES = Object.freeze([
  'reusable', 'unavailable', 'incompatible', 'unauthorized', 'insufficient', 'missing'
]);

const text = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value, max = 12) => Array.isArray(value)
  ? value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 120)).slice(0, max)
  : [];

export function createCapabilityRequirement(input = {}) {
  if (!isRecord(input)) fail('CAPABILITY_REQUIREMENT_INVALID');
  const requiredName = typeof input.requiredName === 'string' && CAPABILITY_NAME.test(input.requiredName)
    ? input.requiredName : null;
  const desiredEffects = list(input.desiredEffects ?? input.observableEffects);
  if (!requiredName && desiredEffects.length < 1 && !text(input.requirementId)) {
    fail('CAPABILITY_REQUIREMENT_INVALID');
  }
  const body = {
    schema: CAPABILITY_REQUIREMENT_SCHEMA,
    requirementId: text(input.requirementId, 80) || digestValue({
      requiredName, desiredEffects, domain: input.domain ?? null
    }).slice(0, 24),
    requiredName,
    desiredEffects,
    inputContract: isRecord(input.inputContract) ? input.inputContract : { type: 'object' },
    outputContract: isRecord(input.outputContract) ? input.outputContract : { type: 'object' },
    preconditions: list(input.preconditions),
    domain: text(input.domain, 80) || 'engineering',
    requiredQuality: text(input.requiredQuality, 80) || 'independent_holdout',
    allowedEffects: list(input.allowedEffects).length ? list(input.allowedEffects) : ['workspace.read'],
    resourceConstraints: isRecord(input.resourceConstraints) ? input.resourceConstraints : { timeoutMs: 10_000 },
    currentEvidence: Array.isArray(input.currentEvidence) ? input.currentEvidence.slice(0, 8) : [],
    failedAlternatives: list(input.failedAlternatives, 16)
  };
  return Object.freeze({ ...body, digest: digestValue(body) });
}

function toolEffects(tool) {
  return [...(tool?.effects ?? []), ...(tool?.capabilities ?? [])].map(item => String(item).toLowerCase());
}

function toolMatchesRequirement(tool, requirement) {
  if (!tool || tool.availability === false) return false;
  if (requirement.requiredName && tool.name === requirement.requiredName) return true;
  const haystack = [tool.name, tool.description, ...toolEffects(tool)].join(' ').toLowerCase();
  return requirement.desiredEffects.some(effect => haystack.includes(effect.toLowerCase()));
}

function packageMatchesRequirement(pkg, requirement) {
  if (!pkg || pkg.lifecycle === 'revoked' || pkg.revoked === true) return false;
  if (requirement.requiredName && pkg.name === requirement.requiredName) return true;
  const haystack = [pkg.name, pkg.applicability?.domain, ...(pkg.observableEffects ?? [])].join(' ').toLowerCase();
  if (requirement.domain && pkg.applicability?.domain && pkg.applicability.domain !== requirement.domain &&
      pkg.applicability.domain !== 'engineering') {
    return false;
  }
  return requirement.desiredEffects.some(effect => haystack.includes(effect.toLowerCase())) ||
    (requirement.requiredName && pkg.name === requirement.requiredName);
}

export function classifyCapabilityGap({
  requirement,
  registry,
  skills = [],
  packages = [],
  permissions = ['workspace.read'],
  authorizeResult = { allowed: true },
  reuseOutcomes = []
} = {}) {
  const req = requirement?.schema === CAPABILITY_REQUIREMENT_SCHEMA
    ? requirement : createCapabilityRequirement(requirement ?? {});
  if (authorizeResult?.allowed !== true) {
    return Object.freeze({
      class: 'unauthorized', missing: false, requirement: req, reason: authorizeResult?.reason ?? 'PERMISSION_DENIED'
    });
  }
  if (req.allowedEffects.some(effect => !permissions.includes(effect) && effect !== 'workspace.read' && effect !== 'evidence.read')) {
    return Object.freeze({
      class: 'unauthorized', missing: false, requirement: req, reason: 'PERMISSION_EXPANSION_DENIED'
    });
  }

  const registered = req.requiredName ? registry?.get?.(req.requiredName) ?? null : null;
  if (registered && registered.availability === false) {
    return Object.freeze({
      class: 'unavailable', missing: false, requirement: req, name: registered.name,
      reason: registered.availabilityReason ?? 'TOOL_RUNTIME_UNAVAILABLE'
    });
  }
  if (registered && registered.availability !== false) {
    const compatible = toolMatchesRequirement(registered, { ...req, requiredName: registered.name, desiredEffects: req.desiredEffects.length ? req.desiredEffects : [registered.name] });
    if (!compatible && req.desiredEffects.length) {
      return Object.freeze({
        class: 'insufficient', missing: true, requirement: req, name: registered.name,
        reason: 'REGISTERED_TOOL_CONTRACT_INSUFFICIENT'
      });
    }
    const boundPackage = (Array.isArray(packages) ? packages : []).find(pkg => pkg?.name === registered.name);
    if (boundPackage) {
      const selection = selectEvidenceDrivenReuse({
        problem: req, packages: [boundPackage], receipts: reuseOutcomes
      });
      if (selection.decision !== 'reuse') {
        return Object.freeze({
          class: selection.rejected[0]?.reason === 'ENVIRONMENT_INCOMPATIBLE' ? 'incompatible' : 'missing',
          missing: true, requirement: req, name: registered.name,
          reason: selection.reason ?? 'NO_WORTHWHILE_REUSE',
          packageIdentity: boundPackage.identity, reuse: null
        });
      }
    }
    return Object.freeze({
      class: 'reusable', missing: false, requirement: req, name: registered.name,
      reuse: 'verified_tool', version: registered.version
    });
  }

  const matchingTools = (registry?.listDescriptors?.() ?? [])
    .map(descriptor => registry.get(descriptor.name))
    .filter(tool => toolMatchesRequirement(tool, req));
  if (matchingTools.length && !req.requiredName) {
    const tool = matchingTools[0];
    return Object.freeze({
      class: 'reusable', missing: false, requirement: req, name: tool.name,
      reuse: 'verified_tool', version: tool.version
    });
  }

  const matchingPackages = (Array.isArray(packages) ? packages : []).filter(pkg => packageMatchesRequirement(pkg, req));
  if (matchingPackages.length) {
    const selection = selectEvidenceDrivenReuse({
      problem: req, packages: matchingPackages, receipts: reuseOutcomes
    });
    if (selection.decision === 'reuse' && selection.package) {
      return Object.freeze({
        class: 'reusable', missing: false, requirement: req, name: selection.package.name,
        reuse: 'verified_package', packageIdentity: selection.package.identity, version: selection.package.version
      });
    }
    const environmentMiss = matchingPackages.find(pkg =>
      pkg.environmentDigest && req.resourceConstraints?.environmentDigest &&
      pkg.environmentDigest !== req.resourceConstraints.environmentDigest);
    if (environmentMiss && selection.rejected.every(item => item.reason === 'ENVIRONMENT_INCOMPATIBLE')) {
      return Object.freeze({
        class: 'incompatible', missing: true, requirement: req, name: environmentMiss.name,
        reason: 'ENVIRONMENT_INCOMPATIBLE', packageIdentity: environmentMiss.identity
      });
    }
    return Object.freeze({
      class: 'missing', missing: true, requirement: req, name: matchingPackages[0].name,
      reason: selection.reason ?? 'NO_WORTHWHILE_REUSE', reuse: null
    });
  }

  const skillHits = (Array.isArray(skills) ? skills : []).filter(item =>
    item?.name === req.requiredName || item?.skillId === req.requiredName ||
    (req.desiredEffects ?? []).some(effect => String(item?.title ?? item?.name ?? '').toLowerCase().includes(effect.toLowerCase()))
  );
  const combinations = matchingTools.map(tool => ({
    tools: [tool.name], sufficient: false, reason: 'PARTIAL_TOOL_MATCH'
  }));

  return Object.freeze({
    class: skillHits.length ? 'insufficient' : 'missing',
    missing: true,
    requirement: req,
    reason: skillHits.length ? 'SKILL_REFERENCE_NOT_EXECUTABLE' : 'NO_COMPATIBLE_CAPABILITY',
    skillReferences: skillHits.map(item => item.skillId ?? item.name).slice(0, 8),
    combinations,
    reuse: null
  });
}

export function isGapClass(value) {
  return GAP_CLASSES.includes(value);
}
