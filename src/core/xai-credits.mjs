// What the owner's xAI credits look like, read-only.
//
// Two separate things live here, and neither can start model work:
//  1. Pricing: the cost of one model call from its token usage, so every mission can show what it cost.
//     The provider's own figure (usage.cost_in_usd_ticks) wins when the response carries one.
//  2. The xAI Management API (https://management-api.x.ai): remaining prepaid balance and today's spend.
//     It needs a *management key*, which is a different key from the inference key, kept only in the
//     Worker secret XAI_MANAGEMENT_KEY. The key never leaves the server and never appears in a result.

const MANAGEMENT_ORIGIN = 'https://management-api.x.ai';
const TICKS_PER_USD = 10_000_000_000;

/** Public list prices (USD per 1M tokens) from docs.x.ai/developers/models. Long-context requests cost double. */
export const XAI_TEXT_PRICES = Object.freeze({
  'grok-4.7': { input: 2.0, cached: 0.5, output: 6.0, longAt: 200_000, longMultiplier: 2 },
  'grok-4.6': { input: 2.0, cached: 0.5, output: 6.0, longAt: 200_000, longMultiplier: 2 },
  'grok-4.5': { input: 2.0, cached: 0.3, output: 6.0, longAt: 200_000, longMultiplier: 2 },
  'grok-4.3': { input: 1.25, cached: 0.2, output: 2.5, longAt: 200_000, longMultiplier: 2 }
});

const count = value => Number.isFinite(value) && value >= 0 ? value : 0;
const roundUsd = value => Math.round(value * 1e6) / 1e6;

/**
 * Cost of one model response. `costSource` says how sure it is: "provider" is what xAI billed,
 * "estimate" is computed from tokens and the public price list, null means nothing could be computed.
 */
export function modelCallCost({ model = 'grok-4.7', usage } = {}) {
  if (!usage || typeof usage !== 'object') return { costUsd: null, costSource: null };
  const ticks = usage.cost_in_usd_ticks;
  const providerTicks = typeof ticks === 'string' && /^\d+$/.test(ticks) ? Number(ticks) : ticks;
  if (Number.isSafeInteger(providerTicks) && providerTicks >= 0) return { costUsd: roundUsd(providerTicks / TICKS_PER_USD), costSource: 'provider' };
  const price = XAI_TEXT_PRICES[model];
  const input = count(usage.input_tokens), output = count(usage.output_tokens);
  if (!price || (!input && !output)) return { costUsd: null, costSource: null };
  const cached = Math.min(count(usage.input_tokens_details?.cached_tokens), input);
  const multiplier = input >= price.longAt ? price.longMultiplier : 1;
  const usd = ((input - cached) * price.input + cached * price.cached + output * price.output) * multiplier / 1_000_000;
  return { costUsd: roundUsd(usd), costSource: 'estimate' };
}

const cents = value => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isFinite(n) ? n : null;
};

/** `total.val` is USD cents; a purchase is negative, so what is left to spend is its negation. */
export function parsePrepaidBalance(payload) {
  const total = cents(payload?.total?.val ?? payload?.total ?? payload?.prepaidCredits?.val ?? payload?.balance?.val);
  if (total === null) return null;
  return { remainingUsd: Math.max(0, -total) / 100, overdrawn: total > 0 };
}

/** Pending prepaid spend from the current invoice preview, in USD. */
export function parsePendingPrepaidUsed(payload) {
  const used = cents(payload?.coreInvoice?.prepaidCreditsUsed?.val ?? payload?.prepaidCreditsUsed?.val);
  if (used === null) return null;
  return used >= 0 ? used / 100 : null;
}

/** Sum of every bucket of a usage time series (values requested as `usd`). */
export function parseUsageSum(payload) {
  const series = payload?.timeSeries ?? payload?.analyticsResponse?.timeSeries;
  if (!Array.isArray(series)) return null;
  let sum = 0;
  for (const entry of series) {
    if (!Array.isArray(entry?.dataPoints)) return null;
    for (const point of entry.dataPoints) {
      if (!Array.isArray(point?.values)) return null;
      for (const value of point.values) {
        const parsed = cents(value);
        if (parsed === null || parsed < 0) return null;
        sum += parsed;
      }
    }
  }
  return { usd: roundUsd(sum), incomplete: (payload?.limitReached ?? payload?.analyticsResponse?.limitReached) === true };
}

function dayWindow(now, timeZone) {
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = fmt.format(now);
  const [y, m, d] = today.split('-').map(Number);
  const next = fmt.format(new Date(Date.UTC(y, m - 1, d + 1, 12)));
  return { startTime: today + ' 00:00:00', endTime: next + ' 00:00:00', timezone: timeZone };
}

export const CREDITS_SETUP = Object.freeze({
  where: 'console.x.ai → Settings → Management Keys → Create key (behörighet: billing/läsa saldo och användning)',
  secret: 'XAI_MANAGEMENT_KEY',
  optionalTeamSecret: 'XAI_TEAM_ID',
  teamIdWhere: 'console.x.ai/team/default/settings/team (valfritt: hämtas annars från nyckeln)'
});

/**
 * @param {{managementKey?:string, teamId?:string, fetchImpl?:typeof fetch, now?:()=>number, ttlMs?:number, timeZone?:string}} options
 */
export function createXaiCredits({ managementKey, teamId, fetchImpl = globalThis.fetch, now = () => Date.now(), ttlMs = 60_000, timeZone = 'Europe/Stockholm' } = {}) {
  const key = typeof managementKey === 'string' ? managementKey.trim() : '';
  let team = typeof teamId === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(teamId.trim()) ? teamId.trim() : '';
  let cached = null, inflight = null;

  async function call(path, init = {}) {
    let response;
    try {
      response = await fetchImpl(MANAGEMENT_ORIGIN + path, {
        ...init,
        headers: { authorization: 'Bearer ' + key, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(8_000)
      });
    } catch { return { error: 'UNAVAILABLE' }; }
    if (response.status === 401 || response.status === 403) return { error: 'FORBIDDEN' };
    if (!response.ok) return { error: 'UNAVAILABLE' };
    try { return { json: await response.json() }; } catch { return { error: 'UNAVAILABLE' }; }
  }

  async function load() {
    if (!key) return { connected: false, reason: 'MANAGEMENT_KEY_MISSING', setup: CREDITS_SETUP };
    if (!team) {
      const who = await call('/auth/management-keys/validation');
      const found = who.json?.scope === 'SCOPE_TEAM' ? who.json.scopeId : who.json?.teamId;
      if (typeof found === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(found)) team = found;
      else return { connected: false, reason: who.error === 'FORBIDDEN' ? 'MANAGEMENT_KEY_REJECTED' : team ? 'UNAVAILABLE' : 'TEAM_ID_MISSING', setup: CREDITS_SETUP };
    }
    const window = dayWindow(new Date(now()), timeZone);
    const [balance, usage, preview] = await Promise.all([
      call('/v1/billing/teams/' + encodeURIComponent(team) + '/prepaid/balance'),
      call('/v1/billing/teams/' + encodeURIComponent(team) + '/usage', {
        method: 'POST',
        body: JSON.stringify({ analyticsRequest: {
          timeRange: window, timeUnit: 'TIME_UNIT_DAY', values: [{ name: 'usd', aggregation: 'AGGREGATION_SUM' }], groupBy: [], filters: []
        } })
      }),
      call('/v1/billing/teams/' + encodeURIComponent(team) + '/postpaid/invoice/preview')
    ]);
    if (balance.error === 'FORBIDDEN' || usage.error === 'FORBIDDEN') return { connected: false, reason: 'MANAGEMENT_KEY_REJECTED', setup: CREDITS_SETUP };
    const parsedBalance = parsePrepaidBalance(balance.json), parsedUsage = parseUsageSum(usage.json);
    const pendingUsd = parsePendingPrepaidUsed(preview.json);
    if (!parsedBalance && !parsedUsage) return { connected: false, reason: 'UNAVAILABLE' };
    const remainingUsd = parsedBalance ? parsedBalance.remainingUsd : null;
    const availableUsd = remainingUsd != null && pendingUsd != null ? roundUsd(Math.max(0, remainingUsd - pendingUsd)) : null;
    return {
      connected: true,
      remainingUsd,
      pendingUsd,
      availableUsd,
      availability: availableUsd === null ? "unknown" : "estimated",
      overdrawn: parsedBalance?.overdrawn === true,
      spentTodayUsd: parsedUsage ? parsedUsage.usd : null,
      spentTodayIncomplete: parsedUsage?.incomplete === true,
      day: window.startTime.slice(0, 10),
      source: 'xai-management-api'
    };
  }

  return {
    /** A short cache keeps a reload loop from hammering xAI; concurrent callers share one request. */
    async read() {
      const at = now();
      if (cached && at - cached.at < ttlMs) return { ...cached.value, asOf: new Date(cached.at).toISOString(), cached: true };
      inflight ??= load().finally(() => { inflight = null; });
      const value = await inflight;
      // Failures are cached briefly too, so a wrong key does not turn into a request per page load.
      cached = { at: now(), value };
      return { ...value, asOf: new Date(cached.at).toISOString(), cached: false };
    }
  };
}
