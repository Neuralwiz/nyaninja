#!/usr/bin/env node
/**
 * Classify whether a pull request may auto-merge after exact-head checks.
 * High-risk surfaces stay needs_human. This module never merges or deploys.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { classifyVerificationScope } from './verification-scope.mjs';

export const DELIVERY_RISK_SCHEMA = 'nyaninja/delivery-risk/v1';

const HIGH_RISK = Object.freeze([
  { id: 'workflow', pattern: /^\.github\//, reason: 'CI_OR_DELIVERY_WORKFLOW' },
  { id: 'security_policy', pattern: /^(?:SECURITY\.md|src\/policy\/)/, reason: 'SECURITY_OR_WRITE_POLICY' },
  { id: 'production_config', pattern: /^(?:wrangler\.jsonc|container\/)/, reason: 'PRODUCTION_RUNTIME_CONFIG' },
  { id: 'release_gate', pattern: /^scripts\/(?:await-github-ci|deploy|wrangler-deploy|delivery-risk|deliver-change|release-evidence|nyaninja-verify|verification-scope|classify-verification)\.mjs$/, reason: 'RELEASE_OR_MERGE_GATE' },
  { id: 'proof_trust', pattern: /^src\/proof\//, reason: 'PROOF_TRUST_BOUNDARY' },
  { id: 'governance_contract', pattern: /^(?:AGENTS\.md|docs\/architecture\/(?:branch-governance|development-fast-lane)\.md|docs\/operations\/production-worker\.md)$/, reason: 'GOVERNANCE_CONTRACT' },
  { id: 'secrets', pattern: /(?:^|\/)(?:\.env|\.dev\.vars|secrets?)/i, reason: 'SECRET_MATERIAL' }
]);

function unique(files) {
  return [...new Set((Array.isArray(files) ? files : [])
    .map(file => String(file ?? '').trim().replaceAll('\\', '/'))
    .filter(Boolean))];
}

export function classifyDeliveryRisk(files, {
  baseRef = 'main',
  draft = false,
  documentationOnly = null
} = {}) {
  const changedFiles = unique(files);
  const scope = classifyVerificationScope(changedFiles);
  const reasons = [];
  if (baseRef !== 'main') reasons.push('BASE_NOT_MAIN');
  if (draft === true) reasons.push('DRAFT_PULL_REQUEST');
  if (!changedFiles.length) reasons.push('NO_CHANGED_FILES');
  const hits = [];
  for (const file of changedFiles) {
    for (const rule of HIGH_RISK) {
      if (rule.pattern.test(file)) hits.push({ file, reason: rule.reason, id: rule.id });
    }
  }
  if (hits.length) reasons.push('HIGH_RISK_FILES');
  const docsOnly = documentationOnly == null ? scope.documentationOnly : documentationOnly === true;
  const ordinary = reasons.length === 0;
  return Object.freeze({
    schema: DELIVERY_RISK_SCHEMA,
    changedFiles: Object.freeze(changedFiles),
    risk: ordinary ? 'ordinary' : 'high',
    // Classification never authorizes a merge. Auto-merge stays disabled
    // unless the owner explicitly approves enabling it.
    autoMergeEligible: false,
    merge: 'needs_human',
    reasons: Object.freeze(reasons),
    highRiskFiles: Object.freeze(hits),
    requiredChecks: Object.freeze(docsOnly ? [] : [...scope.requiredChecks]),
    documentationOnly: docsOnly,
    forcePush: false,
    bypassProtection: false,
    deploy: 'cloudflare_workers_builds_after_main'
  });
}

export function parseNulPaths(output) {
  return Buffer.from(output).toString('utf8').split('\0').map(file => file.trim()).filter(Boolean);
}

export function listChangedFilesFromGit({ base = 'origin/main', head = 'HEAD', cwd = process.cwd() } = {}) {
  const output = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head], { cwd });
  return parseNulPaths(output);
}

export function classifyDeliveryRiskFromGit({ base = 'origin/main', head = 'HEAD', baseRef = 'main', draft = false, cwd = process.cwd() } = {}) {
  return classifyDeliveryRisk(listChangedFilesFromGit({ base, head, cwd }), { baseRef, draft });
}

export function checkMatchesRequired(need, item) {
  const required = String(need ?? '');
  const workflow = String(item?.workflow ?? '');
  const name = String(item?.name ?? '');
  if (!required) return false;
  if (required.includes(' / ')) return required === workflow + ' / ' + name;
  return required === workflow;
}

export function requiredChecksPassed(required, checks, { headSha = null } = {}) {
  const rows = Array.isArray(checks) ? checks : [];
  for (const need of Array.isArray(required) ? required : []) {
    const match = rows.find(item => checkMatchesRequired(need, item)
      && (!headSha || !item.headSha || item.headSha === headSha));
    if (!match || match.bucket !== 'pass') return false;
    if (headSha && match.headSha && match.headSha !== headSha) return false;
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2).filter(item => !item.startsWith('--'));
  const result = files.length
    ? classifyDeliveryRisk(files)
    : classifyDeliveryRiskFromGit();
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
