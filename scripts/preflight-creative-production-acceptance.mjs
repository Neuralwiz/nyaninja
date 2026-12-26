/**
 * Owner-facing creative production preflight.
 * Observes configuration presence, Blender, declared bindings and the deployed health tag.
 * Does not print secret values, spend budget or claim visual quality.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { composeCreativeProductionPreflight } from '../src/core/creative-production-preflight.mjs';

function present(name) {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
}

function observedOrLocal(productionObserved, productionValue, localPresent) {
  if (productionObserved) return productionValue === true;
  if (localPresent) return true;
  return null;
}

function blenderObservation() {
  const ran = spawnSync('blender', ['--version'], { encoding: 'utf8' });
  const line = String(ran.stdout ?? '').split('\n')[0] ?? '';
  return {
    available: ran.status === 0 && /Blender\s+\d/.test(line),
    version: line.replace(/^Blender\s+/, '').trim() || null
  };
}

function gitHead() {
  const ran = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  const sha = String(ran.stdout ?? '').trim();
  return /^[a-f0-9]{40}$/.test(sha) ? sha : null;
}

function gameAssetsDeclared() {
  try {
    const raw = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
    return /"binding"\s*:\s*"GAME_ASSETS"/.test(raw) && /"bucket_name"\s*:\s*"nyaninja-game-assets"/.test(raw);
  } catch {
    return false;
  }
}

async function deployedRevision() {
  try {
    const response = await fetch('https://nyaninja.cryptchat.chat/health', { signal: AbortSignal.timeout(15000) });
    const payload = await response.json();
    return typeof payload?.version?.tag === 'string' ? payload.version.tag : null;
  } catch {
    return null;
  }
}

async function falPricingVerified() {
  try {
    const response = await fetch('https://fal.ai/models/fal-ai/trellis-2', { signal: AbortSignal.timeout(15000) });
    const text = await response.text();
    return /\$0\.25/.test(text) && /\$0\.30/.test(text) && /\$0\.35/.test(text);
  } catch {
    return false;
  }
}

async function trellisLicenseVerified() {
  try {
    const response = await fetch('https://raw.githubusercontent.com/microsoft/TRELLIS.2/main/LICENSE', { signal: AbortSignal.timeout(15000) });
    const text = await response.text();
    return /MIT License/.test(text);
  } catch {
    return false;
  }
}

async function productionWorkerObservation() {
  const token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
  if (typeof token !== 'string' || !token.trim()) {
    return { observed: false, xai: null, fal: null, voyager: null, gameAssets: null };
  }
  try {
    const account = await fetch('https://api.cloudflare.com/client/v4/accounts', {
      headers: { Authorization: 'Bearer ' + token.trim() },
      signal: AbortSignal.timeout(15000)
    }).then(response => response.json());
    const accountId = account?.result?.[0]?.id;
    if (!accountId) return { observed: false, xai: null, fal: null, voyager: null, gameAssets: null };
    const headers = { Authorization: 'Bearer ' + token.trim() };
    const [settings, secrets] = await Promise.all([
      fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/nyaninja-repair-control/settings', {
        headers, signal: AbortSignal.timeout(15000)
      }).then(response => response.json()),
      fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/nyaninja-repair-control/secrets', {
        headers, signal: AbortSignal.timeout(15000)
      }).then(response => response.json())
    ]);
    const names = new Set((secrets?.result ?? []).map(item => item?.name).filter(Boolean));
    const bindings = settings?.result?.bindings ?? [];
    return {
      observed: settings?.success === true && secrets?.success === true,
      xai: names.has('XAI_API_KEY'),
      fal: names.has('FAL_KEY'),
      voyager: names.has('VOYAGER_API_KEY'),
      gameAssets: bindings.some(item => item?.name === 'GAME_ASSETS' && item?.type === 'r2_bucket')
    };
  } catch {
    return { observed: false, xai: null, fal: null, voyager: null, gameAssets: null };
  }
}

const blender = blenderObservation();
const production = await productionWorkerObservation();
const remainingUsd = process.env.CREATIVE_MISSION_BUDGET_USD ? Number(process.env.CREATIVE_MISSION_BUDGET_USD) : null;
const report = composeCreativeProductionPreflight({
  xaiConfigured: observedOrLocal(production.observed, production.xai, present('XAI_API_KEY')),
  falConfigured: observedOrLocal(production.observed, production.fal, present('FAL_KEY')),
  voyagerConfigured: observedOrLocal(production.observed, production.voyager, present('VOYAGER_API_KEY')),
  gameAssetsBound: production.observed ? production.gameAssets === true : false,
  gameAssetsDeclared: gameAssetsDeclared(),
  blenderAvailable: blender.available,
  blenderVersion: blender.version,
  criticConfigured: observedOrLocal(production.observed, production.xai, present('XAI_API_KEY')),
  remainingUsd: Number.isFinite(remainingUsd) ? remainingUsd : null,
  maxMissionUsd: 2,
  ownerAuthorized: process.env.CREATIVE_PRODUCTION_AUTHORIZED === 'true',
  paidBudgetAuthorized: Number.isFinite(remainingUsd) && remainingUsd > 0,
  candidateSha: process.env.NYANINJA_CANDIDATE_SHA || gitHead(),
  deployedSha: await deployedRevision(),
  falPricingVerified: await falPricingVerified(),
  trellisLicenseVerified: await trellisLicenseVerified(),
  requirements: 'Create an original nonhumanoid dark-fantasy final boss.'
});

console.log(JSON.stringify({
  ...report,
  observation: {
    productionWorkerSecretsObserved: production.observed,
    localEnv: {
      xai: present('XAI_API_KEY'),
      fal: present('FAL_KEY'),
      voyager: present('VOYAGER_API_KEY'),
      gameAssets: present('GAME_ASSETS')
    }
  }
}, null, 2));
if (report.status !== 'ready') process.exitCode = 2;
