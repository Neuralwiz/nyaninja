import { runPolicy } from '../core/agent-loop.mjs';
import { isGameWorkIntent } from '../core/game-requirement-contract.mjs';

/** Pages actually read by this run, deduplicated and bounded to the newest 40. */
export function sourcesReadFromReceipts(receipts) {
  const seen = new Map();
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    if (receipt?.kind !== 'tool' || receipt.status !== 'ok' || !['web_read', 'browser_read'].includes(receipt.name)) continue;
    const output = receipt.output ?? {};
    if (output.status !== 'ok' || typeof output.url !== 'string' || !/^https?:\/\//.test(output.url)) continue;
    seen.set(output.url, {
      title: String(output.title || new URL(output.url).hostname).slice(0, 180), url: output.url,
      via: receipt.name, receiptId: receipt.id ?? null, chars: Number.isSafeInteger(output.totalChars) ? output.totalChars : null
    });
  }
  return [...seen.values()].slice(-40);
}

function isGameTaskRequest(message = '') {
  return isGameWorkIntent(String(message));
}

export function isQuickBoundedGameRequest(message = '') {
  const value = String(message ?? '').trim();
  const explicitlySmall = /\b(?:simple|tiny|quick|basic|minimal|one[- ]screen|single[- ]file|one[- ]file|enkelt|enkel|snabbt|en enda skärm)\b/i.test(value);
  const scopeExpansion = /\b(?:multiplayer|co[- ]?op|open[- ]world|persistent|campaign|quests?|boss(?:es)?|inventory|progression|procedural|3d|online|networked|multiple levels|save system|berättelse|flerspelar|öppen värld)\b/i.test(value);
  return value.length <= 240 && explicitlySmall && !scopeExpansion && isGameTaskRequest(value);
}
// Retain the old export name for existing callers.
export const isQuickArcadeRequest = isQuickBoundedGameRequest;

/** Paid asset tools are available when configured; the Operator decides whether art is needed. */
export function shouldOfferGameAssetTools(apiKey) {
  return typeof apiKey === 'string' && apiKey.trim().length > 0;
}

export function projectAssetScopeForGoal(goal = '', currentMessage = '') {
  const isProductIntent = value => /\b(?:website|web\s*app|webapp|landing\s*page|dashboard|hemsida|webbsida|webbplats|webbapp|landningssida)\b/i.test(String(value ?? ''));
  if (isProductIntent(currentMessage) || isProductIntent(goal)) return 'product';
  if (isGameTaskRequest(currentMessage) || isGameTaskRequest(goal)) return 'game';
  return 'product';
}

/** Keep bounded arcade requests responsive without weakening the normal mission policy. */
export function chatReasoningEffort({ message = '' } = {}) {
  if (isQuickBoundedGameRequest(message)) return 'low';
  if (isGameTaskRequest(message)) return 'medium';
  return null;
}

export function chatAgentPolicy({ message = '' } = {}) {
  const quickGame = isQuickBoundedGameRequest(message);
  return runPolicy({
    maxSteps: quickGame ? 36 : 100,
    maxToolCalls: quickGame ? 56 : 300,
    maxCallsPerStep: 6,
    maxRunMs: quickGame ? 300_000 : 1_200_000,
    modelTimeoutMs: quickGame ? 240_000 : 300_000,
    modelIdleTimeoutMs: 75_000,
    maxModelRetries: quickGame ? 1 : 2,
    maxModelTimeoutRetries: quickGame ? 0 : 1,
    toolTimeoutMs: quickGame ? 180_000 : 360_000,
    maxToolInputChars: 56_000
  });
}
