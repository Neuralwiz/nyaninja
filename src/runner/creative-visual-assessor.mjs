/**
 * Independent multimodal assessment of bound Blender renders.
 * Uses a separate xAI call from the constructing Operator. Missing credentials,
 * budget or unbound images stay not_run. The generator cannot attest aesthetics.
 */
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { CREATIVE_CRITIC_DIMENSIONS, creativeRenderCoverage } from '../core/creative-visual-critic.mjs';

export const CREATIVE_VISUAL_ASSESSOR_ID = 'xai.visual-critic';
const MAX_IMAGES = 12;
const RESERVE_USD = 0.08;

function extractJson(text) {
  const raw = String(text ?? '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

export function createCreativeVisualAssessor({
  apiKey = '',
  fetchImpl = fetch,
  costBudget = null,
  model = 'grok-4.3'
} = {}) {
  const configured = typeof apiKey === 'string' && apiKey.trim().length > 0;
  return async function assessVisuals({
    renders = [],
    images = [],
    requirements = '',
    sceneDigest = null,
    workspaceRevision = null,
    signal = null
  } = {}) {
    if (!configured) {
      return { assessment: null, assessorId: null, generatorId: 'operator', reason: 'XAI_API_KEY_MISSING' };
    }
    if (typeof costBudget?.reserve !== 'function' || typeof costBudget?.settle !== 'function') {
      return { assessment: null, assessorId: null, generatorId: 'operator', reason: 'MISSION_COST_BUDGET_UNAVAILABLE' };
    }
    if (!creativeRenderCoverage(renders, images) || images.length > MAX_IMAGES ||
        !/^[a-f0-9]{64}$/.test(sceneDigest ?? '')) {
      return { assessment: null, assessorId: null, generatorId: 'operator', reason: 'RENDER_IMAGE_COVERAGE_INCOMPLETE' };
    }
    const bound = [];
    for (const item of images) {
      const match = typeof item.dataUrl === 'string' && /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(item.dataUrl);
      const bytes = match ? Buffer.from(match[1], 'base64') : null;
      if (!bytes?.length || bytes.toString('base64') !== match[1] ||
          createHash('sha256').update(bytes).digest('hex') !== item.sha256) {
        return { assessment: null, assessorId: null, generatorId: 'operator', reason: 'RENDER_IMAGE_UNBOUND' };
      }
      bound.push({ view: item.view, sha256: item.sha256, dataUrl: item.dataUrl });
    }
    if (String(requirements ?? '').length > 4000) {
      return { assessment: null, assessorId: null, generatorId: 'operator', reason: 'ASSESSMENT_REQUIREMENTS_TOO_LONG' };
    }
    const reservationId = randomUUID();
    const reserved = await costBudget.reserve({
      reservationId,
      amountMicroUsd: Math.round(RESERVE_USD * 1_000_000)
    });
    if (reserved?.reserved !== true || reserved?.duplicate === true) {
      return { assessment: null, assessorId: null, generatorId: 'operator', reason: 'MISSION_COST_CEILING_EXCEEDED' };
    }
    try {
      const content = [
        {
          type: 'text',
          text: 'Independently assess these bound Blender renders. Do not invent unseen detail. Return JSON only with keys visualQuality (passed|failed|not_run), dimensions (each passed|failed|not_run) for ' +
            CREATIVE_CRITIC_DIMENSIONS.join(', ') +
            ', and findings [{dimension, renderSha256, view, object, observation}]. Bind every finding to both a supplied view and its matching renderSha256. Requirements: ' +
            String(requirements ?? '') +
            '. Scene ' + String(sceneDigest ?? '') + ' revision ' + String(workspaceRevision ?? '') +
            '. Renders: ' + bound.map(item => item.view + '=' + item.sha256).join(', ')
        },
        ...bound.map(item => ({ type: 'image_url', image_url: { url: item.dataUrl } }))
      ];
      const response = await fetchImpl('https://api.x.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey.trim(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [{ role: 'user', content }]
        }),
        signal
      });
      const payload = await response.json().catch(() => null);
      const text = payload?.choices?.[0]?.message?.content ?? '';
      const parsed = extractJson(text);
      const usage = payload?.usage ?? null;
      const ticks = usage?.cost_in_usd_ticks;
      const actualUsd = typeof ticks === 'number' ? ticks / 10_000_000_000 : RESERVE_USD;
      await costBudget.settle({
        reservationId,
        actualMicroUsd: Math.round(Math.max(0, actualUsd) * 1_000_000),
        costSource: typeof ticks === 'number' ? 'provider' : 'estimate',
        outcome: parsed ? 'completed' : 'failed'
      });
      if (!response.ok || !parsed) {
        return { assessment: null, assessorId: CREATIVE_VISUAL_ASSESSOR_ID, generatorId: 'operator', reason: 'INDEPENDENT_ASSESSOR_FAILED' };
      }
      return {
        assessment: parsed,
        assessedRenders: bound.map(({ view, sha256 }) => ({ view, sha256 })),
        sceneDigest,
        workspaceRevision,
        assessorId: CREATIVE_VISUAL_ASSESSOR_ID,
        generatorId: 'operator',
        reason: null
      };
    } catch (error) {
      await costBudget.settle({
        reservationId,
        actualMicroUsd: Math.round(RESERVE_USD * 1_000_000),
        costSource: 'conservative_estimate',
        outcome: 'unknown'
      }).catch(() => {});
      return {
        assessment: null,
        assessorId: CREATIVE_VISUAL_ASSESSOR_ID,
        generatorId: 'operator',
        reason: error?.name === 'AbortError' ? 'INDEPENDENT_ASSESSOR_CANCELLED' : 'INDEPENDENT_ASSESSOR_FAILED'
      };
    }
  };
}

export function renderDataUrl(bytes, contentType = 'image/png') {
  if (!bytes || !bytes.byteLength) return null;
  return 'data:' + contentType + ';base64,' + Buffer.from(bytes).toString('base64');
}
