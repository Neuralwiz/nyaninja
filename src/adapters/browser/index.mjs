/** Public integration boundary for the WebAgent browser adapter. Keep worker/runtime imports here. */
export { createBrowserTools, authorizeBrowserAct, authorizeBrowserUpload, validateBrowserDownload, validateBrowserSequence, validateBrowserTabs, readerReceipt } from './browser-tools.mjs';
export { createBrowserStagnationGuard } from './browser-stagnation-guard.mjs';
export { claimsLiveHandoff, claimsLoginSuccess, claimsScreenshot, deliverableScreenshot, fenceUntrusted, hasDeliveredScreenshot, hasLiveHandoff, hasPostHandoffObservation, toolOutcomeTone, toolOutputScreenshot, WEB_AGENT_CREDENTIAL_GUIDANCE } from './web-agent-policy.mjs';
export { normalizeBrowserNavigationUrl } from './browser-url-policy.mjs';
export { buildActProgram, buildDevtoolsProgram, buildDownloadProgram, buildExtractProgram, buildFindProgram, buildReadProgram, buildScopedBrowserProgram, buildSequenceProgram, buildSnapshotProgram, buildTabsProgram, buildTargetProgram, buildUploadProgram } from './page-agent.mjs';
export { assembleBrowserObservation, observationReceipt } from './browser-observation.mjs';
export { evaluateVisualAttention, normalizeVisualSummary } from './browser-visual-attention.mjs';
export { locateClickTarget, revalidateClickTarget } from './browser-target-fusion.mjs';
export { compareBrowserPrediction, forecastBrowserAction } from './browser-prediction.mjs';
export { recallVerifiedBrowserStrategy, verifiedBrowserStrategyRecord } from './browser-strategy-recall.mjs';
export { BROWSER_AUTH_STATES, BROWSER_AUTH_STATE_SCHEMA, BROWSER_HANDOFF_VERIFICATION_SCHEMA, BROWSER_TAKEOVER_CONTEXT_SCHEMA, buildTakeoverContext, classifyBrowserAuthState, evaluateSignInEscalation, isOwnerHandoffDecline, verifyPostHandoffState } from './browser-auth-state.mjs';
