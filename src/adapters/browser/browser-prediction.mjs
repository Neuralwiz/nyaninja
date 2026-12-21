/**
 * Bind one browser action to an expected observation. A mismatch is a signal to
 * investigate, never proof of the cause and never authorization to repair.
 */
export function forecastBrowserAction(action, observation) {
  const type = action?.type ?? null;
  const target = observation?.elements?.find(element => element.ref === action?.ref) ?? null;
  const forecast = {
    schema: 'nyaninja/browser-prediction/v1',
    actionType: type,
    targetRef: target?.ref ?? action?.ref ?? null,
    targetName: target?.name ?? null,
    expect: {
      observableChange: !['hover', 'wait'].includes(type),
      urlIncludes: action?.expect?.urlIncludes ?? null,
      textIncludes: action?.expect?.textIncludes ?? null,
      notBlackFrame: observation?.visual?.blackFrame !== true
    }
  };
  if (type === 'click' && /start|play|begin|öppna|starta/i.test(target?.name ?? '')) {
    forecast.expect.surface = 'application_or_game';
  }
  return forecast;
}

export function compareBrowserPrediction(forecast, observation, verdict = null) {
  if (!forecast || !observation) {
    return { status: 'not_run', reason: 'PREDICTION_OR_OBSERVATION_MISSING', investigate: [] };
  }
  const mismatches = [];
  if (forecast.expect?.urlIncludes && !String(observation.url ?? '').includes(forecast.expect.urlIncludes)) {
    mismatches.push('EXPECTED_URL_NOT_REACHED');
  }
  if (forecast.expect?.notBlackFrame && observation.visual?.blackFrame === true) {
    mismatches.push('VISUAL_BLACK_SCREEN');
  }
  if (observation.diagnostics?.pageErrors?.length || observation.diagnostics?.consoleErrors?.length) {
    mismatches.push('PAGE_ERRORS');
  }
  if (verdict?.status && !['ok', 'needs_approval'].includes(verdict.status) && verdict.status !== 'not_run') {
    mismatches.push('ACTION_' + String(verdict.status).toUpperCase());
  }
  if (!mismatches.length) return { status: 'match', reason: null, mismatches, investigate: [] };
  const investigate = ['browser_snapshot'];
  if (mismatches.includes('VISUAL_BLACK_SCREEN') || mismatches.includes('PAGE_ERRORS')) {
    investigate.push('browser_devtools', 'source');
  }
  return {
    status: 'mismatch',
    reason: mismatches[0],
    mismatches,
    investigate
  };
}
