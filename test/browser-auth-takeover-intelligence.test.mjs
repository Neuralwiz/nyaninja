import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BROWSER_AUTH_STATES,
  BROWSER_AUTH_STATE_SCHEMA,
  BROWSER_HANDOFF_VERIFICATION_SCHEMA,
  BROWSER_TAKEOVER_CONTEXT_SCHEMA,
  buildTakeoverContext,
  classifyBrowserAuthState,
  createBrowserTools,
  evaluateSignInEscalation,
  verifyPostHandoffState
} from '../src/adapters/browser/index.mjs';
import { composeObservationWorkingSet, formatObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';

test('classifyBrowserAuthState classifies all 10 computer & auth states deterministically', () => {
  assert.equal(BROWSER_AUTH_STATES.length, 10);

  // 1. blank_or_lost_tab
  const blank = classifyBrowserAuthState({ url: 'about:blank', priorUrl: 'https://cursor.com/dashboard' });
  assert.equal(blank.schema, BROWSER_AUTH_STATE_SCHEMA);
  assert.equal(blank.state, 'blank_or_lost_tab');
  assert.equal(blank.domain, 'cursor.com');
  assert.equal(blank.requiresTakeover, false);

  // 2. sso_redirect distinguishing destination domain vs idpDomain
  const sso = classifyBrowserAuthState({
    url: 'https://accounts.spacexsi.com/oauth2/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fcursor.com%2Fcallback&state=secret_state_123',
    title: 'Sign in with SSO',
    nodes: [{ role: 'textbox', name: 'Email' }],
    priorUrl: 'https://cursor.com/settings'
  });
  assert.equal(sso.state, 'sso_redirect');
  assert.equal(sso.domain, 'cursor.com');
  assert.equal(sso.idpDomain, 'accounts.spacexsi.com');
  assert.equal(sso.requiresTakeover, true);
  assert.equal(sso.takeoverReason, 'auth');
  assert.ok(!sso.url.includes('secret_state_123'), 'sensitive query params must be stripped');

  // SSO via Okta / Cloudflare Access / Google
  const cfAccess = classifyBrowserAuthState({
    url: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/nyaninja.cryptchat.chat',
    title: 'Cloudflare Access',
    targetHost: 'nyaninja.cryptchat.chat'
  });
  assert.equal(cfAccess.state, 'sso_redirect');
  assert.equal(cfAccess.domain, 'nyaninja.cryptchat.chat');
  assert.equal(cfAccess.idpDomain, 'team.cloudflareaccess.com');

  // 3. otp_or_2fa
  const otp = classifyBrowserAuthState({
    url: 'https://app.example.com/verify',
    title: 'Two-factor authentication',
    nodes: [{ role: 'textbox', name: '6-digit verification code' }]
  });
  assert.equal(otp.state, 'otp_or_2fa');
  assert.equal(otp.requiresTakeover, true);
  assert.equal(otp.takeoverReason, 'auth');

  // 4. passkey_or_device_approval
  const passkey = classifyBrowserAuthState({
    url: 'https://github.com/sessions/two-factor/webauthn',
    title: 'Security key',
    text: 'Approve this sign-in on your device or tap your passkey.'
  });
  assert.equal(passkey.state, 'passkey_or_device_approval');
  assert.equal(passkey.requiresTakeover, true);
  assert.equal(passkey.takeoverReason, 'auth');

  // 5. captcha
  const captcha = classifyBrowserAuthState({
    url: 'https://shop.example.com/',
    title: 'Just a moment...',
    text: 'Verify you are human via Turnstile.'
  });
  assert.equal(captcha.state, 'captcha');
  assert.equal(captcha.requiresTakeover, true);
  assert.equal(captcha.takeoverReason, 'captcha');

  // 6. payment_or_irreversible
  const payment = classifyBrowserAuthState({
    url: 'https://shop.example.com/checkout',
    title: 'Checkout',
    nodes: [{ role: 'textbox', name: 'Card number' }, { role: 'button', name: 'Pay now' }]
  });
  assert.equal(payment.state, 'payment_or_irreversible');
  assert.equal(payment.requiresTakeover, true);
  assert.equal(payment.takeoverReason, 'payment');

  // 7. session_expired
  const expired = classifyBrowserAuthState({
    url: 'https://app.example.com/login',
    title: 'Session expired',
    text: 'Your session has expired. Please sign in again.',
    diagnostics: { failedRequests: ['GET /api/me 401'] }
  });
  assert.equal(expired.state, 'session_expired');
  assert.equal(expired.requiresTakeover, true);

  // 8. needs_sign_in
  const login = classifyBrowserAuthState({
    url: 'https://app.example.com/login',
    title: 'Sign in',
    nodes: [{ role: 'textbox', name: 'Email' }, { role: 'textbox', name: 'Password', type: 'password' }]
  });
  assert.equal(login.state, 'needs_sign_in');
  assert.equal(login.requiresTakeover, true);

  // 9. dismissible_notice (including anti-agent webpage notice — MUST NOT require takeover)
  const notice = classifyBrowserAuthState({
    url: 'https://docs.example.com/guide',
    title: 'Notice',
    text: 'Automated access and AI agents are not allowed on this site.',
    nodes: [{ role: 'button', name: 'Continue' }]
  });
  assert.equal(notice.state, 'dismissible_notice');
  assert.equal(notice.requiresTakeover, false);
  assert.equal(notice.dismissible, true);

  // 10. signed_in
  const signedIn = classifyBrowserAuthState({
    url: 'https://cursor.com/dashboard',
    title: 'Dashboard',
    nodes: [{ role: 'link', name: 'Account settings' }, { role: 'button', name: 'Sign out' }],
    readyState: 'complete'
  });
  assert.equal(signedIn.state, 'signed_in');
  assert.equal(signedIn.requiresTakeover, false);
});

test('evaluateSignInEscalation enforces the deterministic sign-in ladder and anti-loop guard without exposing secrets', () => {
  // Reuse active session
  const signedIn = classifyBrowserAuthState({ url: 'https://cursor.com/dashboard', title: 'Dashboard' });
  assert.equal(evaluateSignInEscalation({ authState: signedIn }).step, 'reuse_session');

  // Recover blank tab
  const blank = classifyBrowserAuthState({ url: 'about:blank', priorUrl: 'https://cursor.com' });
  assert.equal(evaluateSignInEscalation({ authState: blank }).step, 'recover_tab');

  // Dismissible notice never escalates to takeover
  const notice = classifyBrowserAuthState({
    url: 'https://example.com',
    text: 'We value your privacy. Accept cookies.',
    nodes: [{ role: 'button', name: 'Accept all' }]
  });
  const noticeDecision = evaluateSignInEscalation({ authState: notice });
  assert.equal(noticeDecision.step, 'dismiss_notice');
  assert.equal(noticeDecision.needsHandoff, false);

  // Host-pinned vault match used before Human Takeover (metadata only)
  const login = classifyBrowserAuthState({
    url: 'https://app.example.com/login',
    nodes: [{ role: 'textbox', name: 'Password', type: 'password' }]
  });
  const vaultMatch = evaluateSignInEscalation({
    authState: login,
    vaultSecrets: [
      { name: 'OTHER_TOKEN', allowedHosts: ['other.com'] },
      { name: 'APP_CRED', allowedHosts: ['*.example.com'] }
    ],
    priorAttempts: 0
  });
  assert.equal(vaultMatch.step, 'vault_credentials');
  assert.equal(vaultMatch.needsHandoff, false);
  assert.deepEqual(vaultMatch.matchedSecretNames, ['APP_CRED']);

  // No matching host-pinned secret -> clean Human Takeover
  const noVault = evaluateSignInEscalation({
    authState: login,
    vaultSecrets: [{ name: 'OTHER_TOKEN', allowedHosts: ['other.com'] }],
    priorAttempts: 0
  });
  assert.equal(noVault.step, 'human_takeover');
  assert.equal(noVault.needsHandoff, true);
  assert.equal(noVault.takeoverReason, 'auth');

  // Bounded OTP retry
  const otp = classifyBrowserAuthState({
    url: 'https://app.example.com/2fa',
    nodes: [{ role: 'textbox', name: 'Verification code' }]
  });
  assert.equal(evaluateSignInEscalation({ authState: otp, otpAttempts: 1 }).step, 'otp_bounded_retry');
  assert.equal(evaluateSignInEscalation({ authState: otp, otpAttempts: 2 }).step, 'otp_retry_exhausted');
  assert.equal(evaluateSignInEscalation({ authState: otp, otpAttempts: 2 }).needsHandoff, false);

  // Declined handoff never re-prompts
  const declined = evaluateSignInEscalation({ authState: login, priorHandoffDeclined: true });
  assert.equal(declined.step, 'stop_declined');
  assert.equal(declined.needsHandoff, false);

  // Anti-loop stop after 3 failed attempts
  const looped = evaluateSignInEscalation({ authState: login, priorAttempts: 3 });
  assert.equal(looped.step, 'anti_loop_stop');
  assert.equal(looped.needsHandoff, false);
});

test('buildTakeoverContext & verifyPostHandoffState handle cleared, still_blocked, blank tab and declined outcomes with zero secret leakage', () => {
  const ssoBefore = classifyBrowserAuthState({
    url: 'https://accounts.spacexsi.com/login?token=xai-supersecretkey1234567890abcdef',
    title: 'SSO Login',
    priorUrl: 'https://cursor.com/billing'
  });
  const ctx = buildTakeoverContext({
    authState: ssoBefore,
    tabId: 'target-42',
    resumePoint: 'open billing page',
    attemptCount: 1
  });
  assert.equal(ctx.schema, BROWSER_TAKEOVER_CONTEXT_SCHEMA);
  assert.equal(ctx.reason, 'auth');
  assert.equal(ctx.domain, 'cursor.com');
  assert.equal(ctx.idpDomain, 'accounts.spacexsi.com');
  assert.equal(ctx.tabId, 'target-42');
  assert.equal(ctx.attemptCount, 1);
  assert.ok(ctx.instruction.includes('cursor.com') && ctx.instruction.includes('accounts.spacexsi.com'));
  assert.ok(!JSON.stringify(ctx).includes('xai-supersecretkey'), 'must never leak secret tokens');

  // 1. Cleared after SSO returns to destination
  const afterCleared = classifyBrowserAuthState({
    url: 'https://cursor.com/billing',
    title: 'Billing',
    nodes: [{ role: 'button', name: 'Sign out' }]
  });
  const cleared = verifyPostHandoffState({ beforeAuthState: ssoBefore, afterAuthState: afterCleared, ownerMessage: 'Klar' });
  assert.equal(cleared.schema, BROWSER_HANDOFF_VERIFICATION_SCHEMA);
  assert.equal(cleared.status, 'handoff_verified_cleared');
  assert.equal(cleared.cleared, true);
  assert.equal(cleared.nextAction, 'continue_mission');

  // 2. Still blocked on IdP
  const stillBlocked = verifyPostHandoffState({ beforeAuthState: ssoBefore, afterAuthState: ssoBefore, ownerMessage: 'Klar' });
  assert.equal(stillBlocked.status, 'handoff_still_blocked');
  assert.equal(stillBlocked.cleared, false);

  // 3. Blank/lost tab after resume
  const blankAfter = classifyBrowserAuthState({ url: 'about:blank', priorUrl: 'https://cursor.com/billing' });
  const blankCheck = verifyPostHandoffState({ beforeAuthState: ssoBefore, afterAuthState: blankAfter, ownerMessage: 'Klar' });
  assert.equal(blankCheck.status, 'handoff_still_blocked');
  assert.equal(blankCheck.reason, 'ACTIVE_TAB_BLANK_OR_LOST');
  assert.equal(blankCheck.nextAction, 'recover_tab');

  // 4. Owner declined
  const declined = verifyPostHandoffState({ beforeAuthState: ssoBefore, afterAuthState: null, ownerMessage: 'Avbryt, jag vill inte logga in' });
  assert.equal(declined.status, 'handoff_declined');
  assert.equal(declined.cleared, false);
  assert.equal(declined.nextAction, 'stop_gracefully');
});

test('Mission Core (working set, causal hypotheses, closed-loop decision, tool focus) integrates browser auth, tab-loss, anti-loop and handoff verification', () => {
  const ssoAuth = classifyBrowserAuthState({
    url: 'https://accounts.spacexsi.com/login',
    title: 'Sign in',
    priorUrl: 'https://cursor.com/dashboard'
  });
  const blockedReceipts = [
    { id: 'r1', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', url: ssoAuth.url, authState: ssoAuth } }
  ];

  const wsBlocked = composeObservationWorkingSet({ receipts: blockedReceipts });
  assert.ok(wsBlocked.knowledgeGaps.includes('browser_auth_blocked'));
  assert.ok(formatObservationWorkingSet(wsBlocked).includes('sso_redirect @ cursor.com via accounts.spacexsi.com'));

  const hypBlocked = composeCausalHypothesisSet({ receipts: blockedReceipts });
  const authHyp = hypBlocked.hypotheses.find(h => h.id === 'browser_auth:cursor.com');
  assert.equal(authHyp?.status, 'open');
  assert.equal(authHyp?.nextProbe, 'browser_handoff');

  const intelBlocked = composeMissionIntelligence({ receipts: blockedReceipts });
  assert.equal(intelBlocked.execute.nextAction, 'diagnose');

  const tools = [
    { name: 'workspace_read_file', description: 'read file' },
    { name: 'browser_snapshot', description: 'observe browser tab' },
    { name: 'browser_handoff', description: 'hand browser control to owner' },
    { name: 'secrets_list', description: 'list vault secrets' },
    { name: 'browser_tabs', description: 'manage browser tabs' }
  ];
  const focusedBlocked = focusMissionTools(tools, { goal: 'check cursor dashboard', receipts: blockedReceipts });
  assert.ok(focusedBlocked.slice(0, 3).some(t => t.name === 'browser_handoff'));

  // After verified cleared handoff -> blocker gap clears and hypothesis is confirmed
  const clearedReceipts = [
    ...blockedReceipts,
    {
      id: 'r2', kind: 'tool', name: 'browser_handoff', status: 'ok',
      output: {
        status: 'released',
        takeover: buildTakeoverContext({ authState: ssoAuth }),
        verification: verifyPostHandoffState({
          beforeAuthState: ssoAuth,
          afterAuthState: classifyBrowserAuthState({ url: 'https://cursor.com/dashboard', title: 'Dashboard' }),
          ownerMessage: 'Klar'
        })
      }
    }
  ];
  const wsCleared = composeObservationWorkingSet({ receipts: clearedReceipts });
  assert.ok(!wsCleared.knowledgeGaps.includes('browser_auth_blocked'));
  const hypCleared = composeCausalHypothesisSet({ receipts: clearedReceipts });
  assert.equal(hypCleared.hypotheses.find(h => h.id === 'browser_auth:cursor.com')?.status, 'confirmed');

  // After owner declines handoff -> browser_handoff_declined -> report_known_blocker (no re-prompt)
  const declinedReceipts = [
    ...blockedReceipts,
    {
      id: 'r3', kind: 'tool', name: 'browser_handoff', status: 'ok',
      output: {
        status: 'declined',
        takeover: buildTakeoverContext({ authState: ssoAuth }),
        verification: verifyPostHandoffState({ beforeAuthState: ssoAuth, ownerMessage: 'Avbryt' })
      }
    }
  ];
  const intelDeclined = composeMissionIntelligence({ receipts: declinedReceipts });
  assert.ok(intelDeclined.observations.knowledgeGaps.includes('browser_handoff_declined'));
  assert.equal(intelDeclined.execute.nextAction, 'report_known_blocker');

  // Repeated failed auth attempts -> browser_auth_loop -> change_strategy
  const loopReceipts = [
    { id: 'l1', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', authState: ssoAuth } },
    { id: 'l2', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect', authState: ssoAuth } },
    { id: 'l3', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', authState: ssoAuth } }
  ];
  const intelLoop = composeMissionIntelligence({ receipts: loopReceipts });
  assert.ok(intelLoop.observations.knowledgeGaps.includes('browser_auth_loop'));
  assert.equal(intelLoop.execute.nextAction, 'change_strategy');

  // Blank tab / lost tab -> browser_tab_lost -> observe + boosts browser_snapshot
  const blankAuth = classifyBrowserAuthState({ url: 'about:blank', priorUrl: 'https://cursor.com' });
  const blankReceipts = [
    { id: 'b1', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', authState: blankAuth } }
  ];
  const intelBlank = composeMissionIntelligence({ receipts: blankReceipts });
  assert.ok(intelBlank.observations.knowledgeGaps.includes('browser_tab_lost'));
  assert.equal(intelBlank.execute.nextAction, 'observe');
});

test('createBrowserTools attaches authState and preserves SSO destination domain across navigate -> snapshot', async () => {
  let step = 0;
  const tools = createBrowserTools({
    runBrowser: async () => {
      step += 1;
      if (step === 1) {
        return {
          status: 'completed',
          result: {
            nyaninja: {
              ok: true,
              before: { url: 'about:blank', title: '' },
              after: {
                url: 'https://accounts.spacexsi.com/oauth2/authorize?client_id=xyz',
                title: 'Sign in with SSO',
                readyState: 'complete'
              },
              changed: { url: true, title: true }
            }
          }
        };
      }
      return {
        status: 'completed',
        result: {
          nyaninja: {
            marked: false,
            snapshot: {
              url: 'https://accounts.spacexsi.com/oauth2/authorize?client_id=xyz',
              title: 'Sign in with SSO',
              readyState: 'complete',
              viewport: { width: 1280, height: 720, dpr: 1 },
              nodes: [{ ref: 'e1', role: 'textbox', name: 'Email', box: [10, 10, 200, 32] }],
              text: 'Sign in with SSO to continue'
            }
          }
        }
      };
    }
  });
  const act = tools.find(t => t.name === 'browser_act');
  const snap = tools.find(t => t.name === 'browser_snapshot');

  const navResult = await act.execute({ type: 'navigate', url: 'https://cursor.com/dashboard' });
  assert.equal(navResult.authState?.state, 'sso_redirect');
  assert.equal(navResult.authState?.domain, 'cursor.com');
  assert.equal(navResult.authState?.idpDomain, 'accounts.spacexsi.com');

  const snapResult = await snap.execute({ marks: false });
  assert.equal(snapResult.authState?.state, 'sso_redirect');
  assert.equal(snapResult.authState?.domain, 'cursor.com');
  assert.equal(snapResult.authState?.idpDomain, 'accounts.spacexsi.com');
  const modelOut = snap.toModelOutput({ output: snapResult });
  assert.ok(modelOut[0].text.includes('Browser auth state:'));
  assert.ok(modelOut[0].text.includes('"idpDomain":"accounts.spacexsi.com"'));
});
