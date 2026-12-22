import { sanitizeBrowserText, sanitizeBrowserUrl } from './web-agent-policy.mjs';
import { redactSensitiveText } from '../../core/secret-redaction.mjs';

export const BROWSER_AUTH_STATE_SCHEMA = 'nyaninja/browser-auth-state/v1';
export const BROWSER_TAKEOVER_CONTEXT_SCHEMA = 'nyaninja/browser-takeover-context/v1';
export const BROWSER_HANDOFF_VERIFICATION_SCHEMA = 'nyaninja/browser-handoff-verification/v1';

export const BROWSER_AUTH_STATES = Object.freeze([
  'signed_in',
  'needs_sign_in',
  'sso_redirect',
  'otp_or_2fa',
  'passkey_or_device_approval',
  'captcha',
  'payment_or_irreversible',
  'session_expired',
  'blank_or_lost_tab',
  'dismissible_notice'
]);

const TAKEOVER_REASONS = new Set(['auth', 'captcha', 'payment', 'manual']);

const KNOWN_IDP_HOST_PATTERNS = [
  /(?:^|\.)accounts\.google\.com$/i,
  /(?:^|\.)login\.microsoftonline\.com$/i,
  /(?:^|\.)login\.live\.com$/i,
  /(?:^|\.)okta\.com$/i,
  /(?:^|\.)oktapreview\.com$/i,
  /(?:^|\.)auth0\.com$/i,
  /(?:^|\.)cloudflareaccess\.com$/i,
  /(?:^|\.)accounts\.spacexsi\.com$/i,
  /(?:^|\.)appleid\.apple\.com$/i,
  /(?:^|\.)onelogin\.com$/i,
  /(?:^|\.)duosecurity\.com$/i,
  /(?:^|\.)amazoncognito\.com$/i,
  /(?:^|\.)clerk\.accounts\.dev$/i,
  /(?:^|\.)id\.atlassian\.com$/i,
  /(?:^|\.)login\.salesforce\.com$/i
];

const GENERIC_IDP_PREFIX = /^(?:accounts|auth|id|idp|login|signin|sso|oauth)\./i;

const CAPTCHA_RE = /\b(?:captcha|recaptcha|hcaptcha|turnstile|verify you are human|are you human|i am not a robot|i'm not a robot|security check|just a moment|checking your browser|bot verification|human verification|bekräfta att du är människa)\b/i;
const PASSKEY_RE = /\b(?:passkey|webauthn|security key|fido2|hardware key|touch id|face id|windows hello|approve (?:this )?(?:sign-?in|login|request) on your (?:phone|device)|check your (?:phone|authenticator app)|tap yes on your|device approval|godkänn på din enhet|säkerhetsnyckel)\b/i;
const OTP_RE = /\b(?:one-?time (?:code|passcode|password)|verification code|2fa|two-?factor|multi-?factor|mfa|totp|authenticator code|6-?digit code|enter (?:the )?code|sms code|email code|engångskod|verifieringskod|tvåstegsverifiering)\b/i;
const PAYMENT_RE = /\b(?:checkout|credit card|debit card|card number|cvv|cvc|expir(?:y|ation) date|billing address|place (?:your )?order|pay now|complete (?:your )?purchase|confirm (?:your )?payment|betala nu|kortnummer|slutför köp|delete (?:your )?account|permanently delete)\b/i;
const SESSION_EXPIRED_RE = /\b(?:session (?:has )?expired|you have been signed out|signed out|please sign in again|re-?authenticate|token expired|inactivity timeout|sessionen har gått ut|logga in igen)\b/i;
const SIGN_IN_RE = /\b(?:sign in|log in|login|sign-?in|logga in|enter your password|forgot password|glömt lösenord|continue with google|continue with github|continue with sso|sign in with sso|single sign-?on)\b/i;
const SIGN_IN_PATH_RE = /(?:^|\/)(?:login|signin|sign-in|log-in|auth|oauth|sso|authorize|saml)(?:\/|$|\?)/i;
const SIGNED_IN_RE = /\b(?:sign out|log out|logout|logga ut|account settings|my account|dashboard|billing|workspace|profile|inställningar|mitt konto)\b/i;
const ANTI_AGENT_NOTICE_RE = /\b(?:automated access|ai agent|bot access|automated browsers?|unusual traffic notice|not allowed for automated|disable automation)\b/i;
const COOKIE_NOTICE_RE = /\b(?:cookie|cookies|we value your privacy|accept all|accept cookies|manage preferences|godkänn kakor|acceptera alla)\b/i;
const DISMISS_CONTROL_RE = /\b(?:continue|dismiss|accept|accept all|agree|got it|close|ok|proceed|fortsätt|stäng|godkänn|acceptera)\b/i;
const OWNER_DECLINE_RE = /^(?:avbryt|cancel|canceled|cancelled|avböj|declined?|nej|no|stopp?|skip|hoppa över|vill inte|gör inte|don't|do not)\b/i;

function clip(value, max = 160) {
  if (typeof value !== 'string') return '';
  const cleaned = redactSensitiveText(sanitizeBrowserText(value).replace(/\s+/g, ' ').trim());
  return cleaned.slice(0, max);
}

function safeHostname(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim();
  if (/^[a-z0-9.-]+$/i.test(raw) && raw.includes('.')) {
    return raw.toLowerCase().replace(/^www\./, '');
  }
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.hostname.toLowerCase().replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function stripSensitiveUrl(value) {
  const sanitized = sanitizeBrowserUrl(value);
  if (!sanitized) return null;
  try {
    const parsed = new URL(sanitized);
    if (!['http:', 'https:'].includes(parsed.protocol)) return sanitized;
    const SENSITIVE_PARAM = /(?:token|code|secret|pass|pwd|key|auth|jwt|session|state|sig|saml|nonce|assertion|ticket|cookie)/i;
    const kept = new URLSearchParams();
    for (const [k, v] of parsed.searchParams.entries()) {
      if (!SENSITIVE_PARAM.test(k) && v.length <= 80) kept.append(k, v);
    }
    const qs = kept.toString();
    return parsed.origin + parsed.pathname + (qs ? '?' + qs : '');
  } catch {
    return sanitized;
  }
}

function extractRedirectHost(urlStr) {
  if (typeof urlStr !== 'string') return null;
  try {
    const parsed = new URL(urlStr);
    for (const param of ['redirect_uri', 'redirect_url', 'continue', 'return_to', 'returnTo', 'next', 'target', 'app', 'RelayState']) {
      const candidate = parsed.searchParams.get(param);
      const host = safeHostname(candidate);
      if (host) return host;
    }
  } catch {}
  return null;
}

function registrableDomain(host) {
  if (!host) return null;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  return parts.slice(-2).join('.');
}

function isKnownIdpHost(host) {
  if (!host) return false;
  return KNOWN_IDP_HOST_PATTERNS.some(re => re.test(host));
}

function normalizeNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.slice(0, 120).map(node => ({
    role: String(node?.role || node?.tag || '').toLowerCase(),
    name: clip(node?.name ?? node?.label ?? node?.placeholder ?? '', 120),
    type: String(node?.inputType ?? node?.type ?? '').toLowerCase(),
    visible: node?.visible !== false && node?.offscreen !== true,
    enabled: node?.disabled !== true && node?.enabled !== false
  }));
}

function buildExpectedPostCondition(state, domain, idpDomain) {
  const target = domain || 'webbplatsen';
  switch (state) {
    case 'sso_redirect':
      return idpDomain
        ? 'Inloggad på ' + target + ' och tillbaka från ' + idpDomain + '.'
        : 'Inloggad på ' + target + ' utan SSO-blockerare.';
    case 'otp_or_2fa':
      return 'Engångskod/2FA godkänd och aktiv session på ' + target + '.';
    case 'passkey_or_device_approval':
      return 'Enhetsgodkännande/passkey klart och aktiv session på ' + target + '.';
    case 'captcha':
      return 'CAPTCHA/säkerhetskontroll passerad på ' + target + '.';
    case 'payment_or_irreversible':
      return 'Bekräftelse/betalningssteg hanterat av ägaren på ' + target + '.';
    case 'session_expired':
    case 'needs_sign_in':
      return 'Inloggad på ' + target + ' utan inloggningsformulär.';
    case 'blank_or_lost_tab':
      return 'Aktiv flik återställd på ' + target + ' (inte about:blank).';
    default:
      return 'Blockerare borta på ' + target + '.';
  }
}

/**
 * Deterministic, secret-free classifier for browser computer & auth state.
 * Works directly from browser_snapshot / browser_act observations.
 */
export function classifyBrowserAuthState({
  url = '',
  title = '',
  nodes = [],
  text = '',
  diagnostics = null,
  readyState = null,
  priorUrl = null,
  targetHost = null,
  statusCode = null
} = {}) {
  const rawUrl = typeof url === 'string' ? url.trim() : '';
  const cleanTitle = clip(title, 140);
  const cleanText = clip(text, 2400);
  const items = normalizeNodes(nodes);
  const nodeText = items.map(n => n.name).filter(Boolean).join(' ');
  const combined = (cleanTitle + ' ' + nodeText + ' ' + cleanText).trim();
  const signals = [];

  if (!rawUrl || /^about:blank(?:$|[?#])/i.test(rawUrl) || /^chrome(?:-error)?:\/\//i.test(rawUrl) || /^data:/i.test(rawUrl)) {
    const domain = safeHostname(targetHost) ?? safeHostname(priorUrl);
    signals.push(!rawUrl ? 'empty_url' : 'blank_or_error_tab');
    return Object.freeze({
      schema: BROWSER_AUTH_STATE_SCHEMA,
      state: 'blank_or_lost_tab',
      domain,
      idpDomain: null,
      url: rawUrl === 'about:blank' ? 'about:blank' : stripSensitiveUrl(rawUrl),
      title: cleanTitle,
      requiresTakeover: false,
      takeoverReason: null,
      dismissible: false,
      signals: Object.freeze(signals),
      expectedPostCondition: buildExpectedPostCondition('blank_or_lost_tab', domain, null)
    });
  }

  const cleanUrl = stripSensitiveUrl(rawUrl);
  const currentHost = safeHostname(rawUrl);
  const priorHost = safeHostname(priorUrl);
  const redirectTargetHost = extractRedirectHost(rawUrl);
  const explicitTargetHost = safeHostname(targetHost);

  const hasPasswordField = items.some(n =>
    n.type === 'password' || (n.role === 'textbox' && /\b(?:password|lösenord|passcode)\b/i.test(n.name))
  );
  const hasOtpField = items.some(n =>
    (n.role === 'textbox' || n.role === 'spinbutton' || n.type === 'tel' || n.type === 'number') &&
    /\b(?:code|otp|2fa|mfa|totp|verification|engångskod|verifieringskod|6-?digit)\b/i.test(n.name)
  );
  const hasDismissButton = items.some(n =>
    (n.role === 'button' || n.role === 'link') && n.visible && n.enabled && DISMISS_CONTROL_RE.test(n.name)
  );
  const hasPaymentField = items.some(n =>
    (n.role === 'textbox' || n.role === 'button') && PAYMENT_RE.test(n.name)
  );
  const hasFailed401 = statusCode === 401 || (Array.isArray(diagnostics?.failedRequests) &&
    diagnostics.failedRequests.some(req => /\b401\b/.test(String(req))));

  let path = '';
  let hasOauthParams = false;
  try {
    const parsed = new URL(rawUrl);
    path = parsed.pathname;
    hasOauthParams = ['client_id', 'redirect_uri', 'SAMLRequest', 'response_type', 'scope'].some(p => parsed.searchParams.has(p));
  } catch {}

  const knownIdp = isKnownIdpHost(currentHost);
  const genericIdp = Boolean(currentHost && GENERIC_IDP_PREFIX.test(currentHost));
  const candidateDestination =
    (explicitTargetHost && explicitTargetHost !== currentHost ? explicitTargetHost : null) ??
    (redirectTargetHost && redirectTargetHost !== currentHost ? redirectTargetHost : null) ??
    (priorHost && priorHost !== currentHost && !isKnownIdpHost(priorHost) ? priorHost : null);
  const crossDomainIdp = Boolean(
    currentHost &&
    (knownIdp || (genericIdp && candidateDestination) || (hasOauthParams && candidateDestination)) &&
    (!candidateDestination || candidateDestination !== currentHost)
  );
  const domain = crossDomainIdp ? (candidateDestination ?? currentHost) : currentHost;
  const idpDomain = crossDomainIdp && currentHost !== domain
    ? currentHost
    : (knownIdp ? currentHost : null);

  let state = 'signed_in';
  let requiresTakeover = false;
  let takeoverReason = null;
  let dismissible = false;

  if (CAPTCHA_RE.test(combined)) {
    state = 'captcha';
    requiresTakeover = true;
    takeoverReason = 'captcha';
    signals.push('captcha_challenge');
  } else if (PASSKEY_RE.test(combined)) {
    state = 'passkey_or_device_approval';
    requiresTakeover = true;
    takeoverReason = 'auth';
    signals.push('passkey_or_device_prompt');
  } else if (hasOtpField || OTP_RE.test(combined)) {
    state = 'otp_or_2fa';
    requiresTakeover = true;
    takeoverReason = 'auth';
    if (hasOtpField) signals.push('otp_input_field');
    if (OTP_RE.test(combined)) signals.push('otp_text_cue');
  } else if (hasPaymentField || (PAYMENT_RE.test(combined) && !hasPasswordField && !SIGN_IN_PATH_RE.test(path))) {
    state = 'payment_or_irreversible';
    requiresTakeover = true;
    takeoverReason = 'payment';
    signals.push('payment_or_irreversible_cue');
  } else if (crossDomainIdp && (hasPasswordField || SIGN_IN_RE.test(combined) || SIGN_IN_PATH_RE.test(path) || hasOauthParams || knownIdp)) {
    state = 'sso_redirect';
    requiresTakeover = true;
    takeoverReason = 'auth';
    signals.push('sso_idp_redirect');
    if (idpDomain) signals.push('idp:' + idpDomain);
  } else if (SESSION_EXPIRED_RE.test(combined) || (hasFailed401 && (hasPasswordField || SIGN_IN_RE.test(combined)))) {
    state = 'session_expired';
    requiresTakeover = true;
    takeoverReason = 'auth';
    signals.push(hasFailed401 ? 'http_401' : 'session_expired_cue');
  } else if (hasPasswordField || (SIGN_IN_PATH_RE.test(path) && SIGN_IN_RE.test(combined)) ||
      (SIGN_IN_RE.test(cleanTitle) && !SIGNED_IN_RE.test(combined))) {
    state = 'needs_sign_in';
    requiresTakeover = true;
    takeoverReason = 'auth';
    if (hasPasswordField) signals.push('password_input');
    if (SIGN_IN_PATH_RE.test(path)) signals.push('login_path');
  } else if ((ANTI_AGENT_NOTICE_RE.test(combined) || COOKIE_NOTICE_RE.test(combined)) && hasDismissButton && !hasPasswordField) {
    state = 'dismissible_notice';
    requiresTakeover = false;
    takeoverReason = null;
    dismissible = true;
    signals.push(ANTI_AGENT_NOTICE_RE.test(combined) ? 'anti_agent_notice_dismissible' : 'cookie_banner_dismissible');
  } else {
    state = 'signed_in';
    requiresTakeover = false;
    takeoverReason = null;
    if (SIGNED_IN_RE.test(combined)) signals.push('authenticated_controls');
    if (readyState === 'complete') signals.push('document_complete');
  }

  return Object.freeze({
    schema: BROWSER_AUTH_STATE_SCHEMA,
    state,
    domain,
    idpDomain,
    url: cleanUrl,
    title: cleanTitle,
    requiresTakeover,
    takeoverReason,
    dismissible,
    signals: Object.freeze(signals.slice(0, 6)),
    expectedPostCondition: buildExpectedPostCondition(state, domain, idpDomain)
  });
}

function hostMatchesPattern(host, pattern) {
  if (!host || typeof pattern !== 'string') return false;
  const clean = pattern.trim().toLowerCase().replace(/^www\./, '');
  if (!clean) return false;
  if (clean.startsWith('*.')) {
    const suffix = clean.slice(2);
    return host === suffix || host.endsWith('.' + suffix);
  }
  return host === clean || registrableDomain(host) === clean && clean.includes('.');
}

function findHostPinnedVaultSecrets(vaultSecrets, domain) {
  if (!Array.isArray(vaultSecrets) || !domain) return [];
  const matched = [];
  for (const entry of vaultSecrets) {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : null;
    if (!name) continue;
    const hosts = Array.isArray(entry?.allowedHosts) ? entry.allowedHosts : [];
    if (hosts.some(h => hostMatchesPattern(domain, h))) {
      matched.push(name);
    }
  }
  return [...new Set(matched)].slice(0, 8);
}

/**
 * Deterministic sign-in escalation ladder enforced below the model.
 * Never receives or returns raw secret values; vault entries are metadata-only.
 */
export function evaluateSignInEscalation({
  authState,
  vaultSecrets = [],
  priorAttempts = 0,
  otpAttempts = 0,
  priorHandoffDeclined = false
} = {}) {
  if (!authState || typeof authState !== 'object') {
    return Object.freeze({
      step: 'observe_first',
      action: 'browser_snapshot',
      needsHandoff: false,
      takeoverReason: null,
      matchedSecretNames: Object.freeze([]),
      reason: 'AUTH_STATE_UNOBSERVED'
    });
  }

  if (authState.state === 'signed_in') {
    return Object.freeze({
      step: 'reuse_session',
      action: 'continue',
      needsHandoff: false,
      takeoverReason: null,
      matchedSecretNames: Object.freeze([]),
      reason: 'ACTIVE_SESSION_VALID'
    });
  }

  if (authState.state === 'blank_or_lost_tab') {
    return Object.freeze({
      step: 'recover_tab',
      action: 'recover_tab',
      needsHandoff: false,
      takeoverReason: null,
      matchedSecretNames: Object.freeze([]),
      reason: 'TAB_SCOPE_OR_URL_LOST'
    });
  }

  if (authState.state === 'dismissible_notice') {
    return Object.freeze({
      step: 'dismiss_notice',
      action: 'dismiss_notice',
      needsHandoff: false,
      takeoverReason: null,
      matchedSecretNames: Object.freeze([]),
      reason: 'DISMISSIBLE_NOTICE_NOT_BLOCKER'
    });
  }

  if (priorHandoffDeclined) {
    return Object.freeze({
      step: 'stop_declined',
      action: 'stop_gracefully',
      needsHandoff: false,
      takeoverReason: null,
      matchedSecretNames: Object.freeze([]),
      reason: 'OWNER_DECLINED_HANDOFF'
    });
  }

  if (Number.isSafeInteger(priorAttempts) && priorAttempts >= 3) {
    return Object.freeze({
      step: 'anti_loop_stop',
      action: 'stop_and_report',
      needsHandoff: false,
      takeoverReason: null,
      matchedSecretNames: Object.freeze([]),
      reason: 'REPEATED_AUTH_LOOP_DETECTED'
    });
  }

  if ((authState.state === 'needs_sign_in' || authState.state === 'session_expired') && priorAttempts < 2) {
    const matched = findHostPinnedVaultSecrets(vaultSecrets, authState.domain);
    if (matched.length > 0) {
      return Object.freeze({
        step: 'vault_credentials',
        action: 'use_host_pinned_vault',
        needsHandoff: false,
        takeoverReason: null,
        matchedSecretNames: Object.freeze(matched),
        reason: 'HOST_PINNED_VAULT_AVAILABLE'
      });
    }
  }

  if (authState.state === 'otp_or_2fa') {
    const exhausted = Number.isSafeInteger(otpAttempts) && otpAttempts >= 2;
    return Object.freeze({
      step: exhausted ? 'otp_retry_exhausted' : 'otp_bounded_retry',
      action: exhausted ? 'stop_and_report' : 'browser_handoff',
      needsHandoff: !exhausted,
      takeoverReason: exhausted ? null : 'auth',
      matchedSecretNames: Object.freeze([]),
      reason: exhausted ? 'OTP_RETRY_LIMIT_REACHED' : 'OTP_VERIFICATION_REQUIRED'
    });
  }

  const takeoverReason = TAKEOVER_REASONS.has(authState.takeoverReason) ? authState.takeoverReason : 'auth';
  return Object.freeze({
    step: 'human_takeover',
    action: 'browser_handoff',
    needsHandoff: true,
    takeoverReason,
    matchedSecretNames: Object.freeze([]),
    reason: 'HUMAN_TAKEOVER_REQUIRED_' + String(authState.state || 'unknown').toUpperCase()
  });
}

function defaultInstruction(reason, domain, idpDomain, state) {
  const target = domain || 'webbplatsen';
  if (reason === 'captcha') return 'Slutför CAPTCHA-kontrollen på ' + target + ' och lämna sedan tillbaka kontrollen.';
  if (reason === 'payment') return 'Granska och slutför betalnings-/bekräftelsesteget på ' + target + '.';
  if (state === 'sso_redirect' && idpDomain) {
    return 'Logga in på ' + target + ' via ' + idpDomain + ' och lämna sedan tillbaka kontrollen.';
  }
  if (state === 'passkey_or_device_approval') {
    return 'Godkänn inloggningen på ' + target + ' med passkey eller din enhet och lämna sedan tillbaka kontrollen.';
  }
  if (state === 'otp_or_2fa') {
    return 'Ange engångskoden (2FA) på ' + target + ' och lämna sedan tillbaka kontrollen.';
  }
  if (reason === 'auth') return 'Logga in på ' + target + ' och lämna sedan tillbaka kontrollen.';
  return 'Slutför steget på ' + target + ' och lämna sedan tillbaka kontrollen.';
}

/**
 * Build structured, secret-free Human Takeover context for backend, RunJournal & Studio UI.
 */
export function buildTakeoverContext({
  authState = null,
  reason = null,
  instruction = null,
  expectedPostCondition = null,
  pageUrl = null,
  title = null,
  domain = null,
  idpDomain = null,
  tabId = null,
  resumePoint = null,
  attemptCount = 1
} = {}) {
  const resolvedReason = TAKEOVER_REASONS.has(reason)
    ? reason
    : (TAKEOVER_REASONS.has(authState?.takeoverReason) ? authState.takeoverReason : 'manual');
  const resolvedUrl = stripSensitiveUrl(pageUrl ?? authState?.url ?? '');
  const resolvedDomain = safeHostname(domain) ?? authState?.domain ?? safeHostname(resolvedUrl);
  const resolvedIdp = safeHostname(idpDomain) ?? authState?.idpDomain ?? null;
  const resolvedInstruction = clip(instruction, 220) || defaultInstruction(resolvedReason, resolvedDomain, resolvedIdp, authState?.state);
  const resolvedPostCondition = clip(expectedPostCondition, 200) ||
    authState?.expectedPostCondition ||
    buildExpectedPostCondition(authState?.state ?? 'needs_sign_in', resolvedDomain, resolvedIdp);

  return Object.freeze({
    schema: BROWSER_TAKEOVER_CONTEXT_SCHEMA,
    reason: resolvedReason,
    domain: resolvedDomain,
    idpDomain: resolvedIdp && resolvedIdp !== resolvedDomain ? resolvedIdp : (resolvedIdp && isKnownIdpHost(resolvedIdp) ? resolvedIdp : null),
    url: resolvedUrl,
    title: clip(title ?? authState?.title ?? '', 140),
    instruction: resolvedInstruction,
    expectedPostCondition: resolvedPostCondition,
    tabId: typeof tabId === 'string' && tabId.trim() ? tabId.trim().slice(0, 80) : null,
    resumePoint: clip(resumePoint ?? '', 120) || null,
    attemptCount: Number.isSafeInteger(attemptCount) && attemptCount > 0 ? attemptCount : 1
  });
}

export function isOwnerHandoffDecline(ownerMessage, action = null) {
  if (action === 'declined' || action === 'cancelled' || action === 'cancel') return true;
  if (typeof ownerMessage !== 'string') return false;
  return OWNER_DECLINE_RE.test(ownerMessage.trim());
}

/**
 * Deterministic post-handoff verification executed automatically when the user hands control back.
 */
export function verifyPostHandoffState({
  beforeAuthState = null,
  afterAuthState = null,
  ownerMessage = '',
  ownerAction = null,
  expectedPostCondition = null
} = {}) {
  if (isOwnerHandoffDecline(ownerMessage, ownerAction)) {
    return Object.freeze({
      schema: BROWSER_HANDOFF_VERIFICATION_SCHEMA,
      status: 'handoff_declined',
      cleared: false,
      reason: 'OWNER_DECLINED_HANDOFF',
      beforeState: beforeAuthState?.state ?? null,
      afterState: afterAuthState?.state ?? null,
      beforeDomain: beforeAuthState?.domain ?? null,
      afterDomain: afterAuthState?.domain ?? null,
      afterUrl: afterAuthState?.url ?? null,
      expectedPostCondition: clip(expectedPostCondition ?? beforeAuthState?.expectedPostCondition ?? '', 200) || null,
      summary: 'Ägaren avbröt eller avböjde överlämningen. Uppdraget pausar/avslutas utan att fråga igen.',
      nextAction: 'stop_gracefully'
    });
  }

  if (!afterAuthState || typeof afterAuthState !== 'object') {
    return Object.freeze({
      schema: BROWSER_HANDOFF_VERIFICATION_SCHEMA,
      status: 'handoff_still_blocked',
      cleared: false,
      reason: 'POST_HANDOFF_OBSERVATION_MISSING',
      beforeState: beforeAuthState?.state ?? null,
      afterState: null,
      beforeDomain: beforeAuthState?.domain ?? null,
      afterDomain: null,
      afterUrl: null,
      expectedPostCondition: clip(expectedPostCondition ?? beforeAuthState?.expectedPostCondition ?? '', 200) || null,
      summary: 'Kunde inte verifiera fliken efter överlämning. Ta en ny browser_snapshot.',
      nextAction: 'observe_again'
    });
  }

  if (afterAuthState.state === 'blank_or_lost_tab') {
    return Object.freeze({
      schema: BROWSER_HANDOFF_VERIFICATION_SCHEMA,
      status: 'handoff_still_blocked',
      cleared: false,
      reason: 'ACTIVE_TAB_BLANK_OR_LOST',
      beforeState: beforeAuthState?.state ?? null,
      afterState: afterAuthState.state,
      beforeDomain: beforeAuthState?.domain ?? null,
      afterDomain: afterAuthState.domain ?? null,
      afterUrl: afterAuthState.url ?? null,
      expectedPostCondition: clip(expectedPostCondition ?? beforeAuthState?.expectedPostCondition ?? '', 200) || null,
      summary: 'Fliken är tom (about:blank) efter överlämning och behöver återställas.',
      nextAction: 'recover_tab'
    });
  }

  const movedOffIdp = beforeAuthState?.state === 'sso_redirect' &&
    afterAuthState.idpDomain === null &&
    afterAuthState.requiresTakeover === false;
  const clearedBlocker = afterAuthState.state === 'signed_in' ||
    afterAuthState.state === 'dismissible_notice' ||
    movedOffIdp;

  if (clearedBlocker && !afterAuthState.requiresTakeover) {
    return Object.freeze({
      schema: BROWSER_HANDOFF_VERIFICATION_SCHEMA,
      status: 'handoff_verified_cleared',
      cleared: true,
      reason: movedOffIdp ? 'SSO_COMPLETED_RETURNED_TO_DESTINATION' : 'BLOCKER_CLEARED',
      beforeState: beforeAuthState?.state ?? null,
      afterState: afterAuthState.state,
      beforeDomain: beforeAuthState?.domain ?? null,
      afterDomain: afterAuthState.domain ?? null,
      afterUrl: afterAuthState.url ?? null,
      expectedPostCondition: clip(expectedPostCondition ?? beforeAuthState?.expectedPostCondition ?? '', 200) || null,
      summary: 'Verifierat efter överlämning: blockeraren är borta på ' + (afterAuthState.domain || 'aktiv flik') + '.',
      nextAction: 'continue_mission'
    });
  }

  return Object.freeze({
    schema: BROWSER_HANDOFF_VERIFICATION_SCHEMA,
    status: 'handoff_still_blocked',
    cleared: false,
    reason: 'BLOCKER_STILL_PRESENT_' + String(afterAuthState.state || 'unknown').toUpperCase(),
    beforeState: beforeAuthState?.state ?? null,
    afterState: afterAuthState.state,
    beforeDomain: beforeAuthState?.domain ?? null,
    afterDomain: afterAuthState.domain ?? null,
    afterUrl: afterAuthState.url ?? null,
    expectedPostCondition: clip(expectedPostCondition ?? beforeAuthState?.expectedPostCondition ?? '', 200) || null,
    summary: 'Blockerare kvarstår efter överlämning (' + afterAuthState.state + (afterAuthState.idpDomain ? ' via ' + afterAuthState.idpDomain : '') + ').',
    nextAction: 'reassess_or_report'
  });
}
