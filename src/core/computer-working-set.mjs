/**
 * Receipt-derived computer observations for the existing Operator working set.
 * This is not a memory store, not permission and not proof.
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const SHA256 = /^[a-f0-9]{64}$/;
const BROWSER_OBSERVE_TOOLS = new Set([
  'browser_snapshot', 'browser_act', 'browser_act_sequence', 'browser_devtools', 'browser_read', 'browser_upload'
]);
const BROWSER_MUTATION_TOOLS = new Set(['browser_act', 'browser_act_sequence', 'browser_upload']);
const FAILED_BROWSER_STATUSES = new Set(['no_effect', 'stale_ref', 'unexpected', 'incomplete', 'blocked', 'failed', 'needs_approval']);
const LINUX_MUTATION_TOOLS = new Set([
  'terminal_exec', 'terminal_job', 'project_build', 'laboratory_wake', 'laboratory_repository',
  'laboratory_verify', 'chat_asset_render_preview', 'product_source_checkout',
  'mission_laboratory_checkout', 'mission_laboratory_construct', 'mission_laboratory_export'
]);
const LINUX_READ_TOOLS = new Set(['computer_observe', 'mission_laboratory_inspect']);
const LABORATORY_WORLD_READ_ACTIONS = new Set(['inspect', 'continuity', 'inspect_candidate']);
const LABORATORY_WORLD_MUTATION_ACTIONS = new Set(['establish', 'expire_snapshot', 'materialize_candidate']);

export function isLinuxComputerMutation(entry) {
  if (entry?.kind !== 'tool') return false;
  if (entry.name === 'laboratory_world') {
    return LABORATORY_WORLD_MUTATION_ACTIONS.has(entry.input?.action);
  }
  if (!LINUX_MUTATION_TOOLS.has(entry.name)) return false;
  if (entry.name === 'terminal_job') return ['start', 'stop'].includes(entry.input?.action ?? entry.input?.op);
  return true;
}

export function isLinuxComputerRead(entry) {
  if (entry?.kind !== 'tool') return false;
  if (entry.name === 'laboratory_world') {
    return LABORATORY_WORLD_READ_ACTIONS.has(entry.input?.action ?? 'inspect');
  }
  return LINUX_READ_TOOLS.has(entry.name);
}

function digestOf(output) {
  const digest = output?.observation?.digest ?? output?.worldState?.digest ?? output?.observationDigest ?? null;
  return SHA256.test(digest ?? '') ? digest : null;
}

function screenshotDigestOf(output) {
  const digest = output?.observation?.screenshotDigest ?? output?.screenshot?.digest ?? null;
  return SHA256.test(digest ?? '') ? digest : null;
}

function browserIdentity(entry, output, domain, url, digest) {
  const sessionGeneration = Number.isSafeInteger(output.sessionGeneration) ? output.sessionGeneration
    : Number.isSafeInteger(entry.input?.sessionGeneration) ? entry.input.sessionGeneration : 0;
  const tabId = clip(output.tabId ?? output.authState?.tabId ?? entry.input?.tabId ?? output.activeTargetId, 80) ?? 'unspecified';
  const navigation = clip(output.navigationState ?? url, 200) ?? 'unobserved';
  return [
    'browser',
    sessionGeneration,
    tabId,
    domain ?? 'active',
    navigation,
    digest ?? 'no-digest'
  ].join(':');
}

export function browserComputerObservation(entry) {
  if (entry?.kind !== 'tool') return null;
  const output = isRecord(entry.output) ? entry.output : {};
  if (BROWSER_OBSERVE_TOOLS.has(entry.name) || (BROWSER_MUTATION_TOOLS.has(entry.name) && FAILED_BROWSER_STATUSES.has(clip(output.status, 32)))) {
    const auth = isRecord(output.authState) ? output.authState : null;
    const reason = clip(output.reason, 80);
    const recovered = reason === 'BROWSER_SESSION_RECOVERED' || reason === 'BROWSER_SESSION_UNAVAILABLE';
    const url = clip(auth?.url ?? output.url ?? output.snapshot?.url ?? output.observation?.url, 200);
    const state = clip(auth?.state, 40) ?? (recovered ? 'blank_or_lost_tab' : null);
    const digest = digestOf(output);
    const screenshotDigest = screenshotDigestOf(output);
    const actionStatus = clip(output.status, 32) ?? clip(entry.status, 32);
    const failedWithoutPayload = BROWSER_MUTATION_TOOLS.has(entry.name) &&
      (FAILED_BROWSER_STATUSES.has(actionStatus) || entry.status === 'failed') &&
      !state && !url && !recovered && !digest;
    if (!state && !url && !recovered && !digest && !failedWithoutPayload && entry.name !== 'browser_upload') return null;
    const domain = clip(auth?.domain, 120);
    const idpDomain = clip(auth?.idpDomain, 120);
    const requiresTakeover = auth?.requiresTakeover === true;
    const prediction = clip(output.prediction?.status, 24);
    const attention = clip(output.attention?.reason ?? output.attention?.level, 40);
    const modalities = isRecord(output.observation?.modalities) ? output.observation.modalities : null;
    const changed = output.changes?.url === true || output.changes?.title === true ||
      (typeof output.changes?.textDigest === 'string' && output.changes.textDigest.length > 0);
    const tabId = clip(output.tabId ?? auth?.tabId ?? entry.input?.tabId ?? output.activeTargetId, 80);
    const sessionGeneration = Number.isSafeInteger(output.sessionGeneration) ? output.sessionGeneration : 0;
    const excerptParts = [
      state ?? actionStatus ?? 'observed',
      domain ? '@ ' + domain : null,
      tabId ? 'tab ' + tabId : null,
      sessionGeneration ? 'gen ' + sessionGeneration : null,
      idpDomain ? 'via ' + idpDomain : null,
      recovered ? '(' + reason + ')' : null,
      digest ? 'obs ' + digest.slice(0, 12) : null,
      screenshotDigest ? 'shot ' + screenshotDigest.slice(0, 12) : null,
      modalities?.dom_accessibility === 'observed' ? 'dom' : null,
      prediction && prediction !== 'not_run' ? 'pred ' + prediction : null,
      attention ? 'attn ' + attention : null,
      failedWithoutPayload ? 'failed_without_observation' : null
    ].filter(Boolean);
    return {
      kind: 'browser_state',
      tool: entry.name,
      path: (tabId ?? domain ?? url ?? 'browser:active'),
      url,
      domain,
      idpDomain,
      tabId,
      sessionGeneration,
      authState: state,
      requiresTakeover,
      dismissible: auth?.dismissible === true,
      recovered,
      reason,
      digest,
      screenshotDigest,
      actionStatus,
      prediction,
      attention,
      changed: changed === true,
      failedWithoutPayload,
      modalities: modalities ? {
        screenshot: modalities.screenshot ?? 'not_run',
        dom_accessibility: modalities.dom_accessibility ?? 'not_run',
        pixels: modalities.pixels ?? 'not_run',
        console: modalities.console ?? 'not_run',
        browser_state: modalities.browser_state ?? 'not_run'
      } : null,
      elementCount: Number.isSafeInteger(output.observation?.elementCount) ? output.observation.elementCount : null,
      receiptId: clip(entry.id, 40),
      excerpt: excerptParts.join(' '),
      identity: browserIdentity(entry, { ...output, tabId, sessionGeneration }, domain, url, digest)
    };
  }
  if (entry.name === 'browser_handoff') {
    const verification = isRecord(output.verification) ? output.verification : null;
    const takeover = isRecord(output.takeover) ? output.takeover : null;
    const status = clip(verification?.status ?? output.status, 48);
    if (!status) return null;
    const domain = clip(takeover?.domain ?? verification?.afterDomain ?? verification?.beforeDomain, 120);
    const idpDomain = clip(takeover?.idpDomain, 120);
    const tabId = clip(takeover?.tabId ?? output.tabId, 80);
    const sessionGeneration = Number.isSafeInteger(output.sessionGeneration ?? takeover?.sessionGeneration)
      ? (output.sessionGeneration ?? takeover.sessionGeneration) : 0;
    return {
      kind: 'browser_handoff',
      tool: 'browser_handoff',
      path: domain ? 'handoff:' + domain : 'handoff:browser',
      domain,
      idpDomain,
      tabId,
      sessionGeneration,
      handoffId: clip(output.handoffId, 40),
      resumePoint: clip(takeover?.resumePoint, 120),
      expectedPostCondition: clip(takeover?.expectedPostCondition, 200),
      handoffStatus: clip(output.status, 32),
      verificationStatus: clip(verification?.status, 40),
      cleared: verification?.cleared === true,
      reason: clip(verification?.reason ?? takeover?.reason ?? output.reason, 80),
      receiptId: clip(entry.id, 40),
      excerpt: 'handoff ' + status + (domain ? ' @ ' + domain : '') + (idpDomain ? ' via ' + idpDomain : ''),
      identity: 'browser:handoff:' + (sessionGeneration || 0) + ':' + (tabId ?? 'unspecified') + ':' + (domain ?? 'active')
    };
  }
  return null;
}

export function linuxComputerObservation(entry) {
  if (entry?.kind !== 'tool' || !['ok', 'failed'].includes(entry.status)) return null;
  const output = isRecord(entry.output) ? entry.output : null;
  if (!output) return null;
  if (entry.name === 'computer_observe' && output.schema === 'nyaninja/linux-computer-observation/v1') {
    const digest = SHA256.test(output.digest ?? '') ? output.digest : null;
    const jobs = Array.isArray(output.jobs) ? output.jobs.slice(0, 12) : [];
    const lostJobs = jobs.filter(job => job?.state === 'lost').length;
    const runningJobs = jobs.filter(job => job?.state === 'running').length;
    const availableTools = Array.isArray(output.toolchain)
      ? output.toolchain.filter(tool => tool?.available === true).map(tool => clip(tool.name, 32)).filter(Boolean)
      : [];
    const imageIdentity = SHA256.test(output.imageIdentity ?? '') ? output.imageIdentity : null;
    const restoredFromSnapshot = output.restoredFromSnapshot === true;
    const processesPreserved = output.processesPreserved === true;
    const toolchainReused = output.toolchainReused === true;
    const snapshot = isRecord(output.capabilitySnapshot) ? output.capabilitySnapshot : null;
    const environmentDigest = SHA256.test(snapshot?.environmentDigest ?? '') ? snapshot.environmentDigest
      : SHA256.test(output.environmentDigest ?? '') ? output.environmentDigest : null;
    const blender = snapshot?.rendering?.blender === true || availableTools.includes('blender');
    const mujoco = snapshot?.physics?.mujoco === true || availableTools.includes('mujoco');
    return {
      kind: 'linux_computer',
      tool: 'computer_observe',
      path: 'linux:computer',
      digest,
      cpuSlots: Number.isInteger(output.cpuSlots) ? output.cpuSlots : null,
      availableMemoryBytes: Number.isSafeInteger(output.availableMemoryBytes) ? output.availableMemoryBytes : null,
      diskFreeBytes: Number.isSafeInteger(output.diskFreeBytes) ? output.diskFreeBytes : null,
      activeRunnerJobs: Number.isInteger(output.activeRunnerJobs) ? output.activeRunnerJobs : runningJobs,
      lostJobs,
      availableTools,
      imageIdentity,
      environmentDigest,
      blender,
      mujoco,
      restoredFromSnapshot,
      processesPreserved,
      toolchainReused,
      receiptId: clip(entry.id, 40),
      excerpt: [
        Number.isInteger(output.cpuSlots) ? output.cpuSlots + ' cpu' : null,
        Number.isSafeInteger(output.availableMemoryBytes) ? Math.round(output.availableMemoryBytes / 1048576) + 'MiB mem' : null,
        Number.isSafeInteger(output.diskFreeBytes) ? Math.round(output.diskFreeBytes / 1048576) + 'MiB disk' : null,
        runningJobs + ' jobs',
        lostJobs ? lostJobs + ' lost' : null,
        availableTools.length ? availableTools.join(',') : null,
        blender ? 'blender' : null,
        mujoco ? 'mujoco' : null,
        restoredFromSnapshot ? 'restored, processes not preserved' : null,
        toolchainReused ? 'toolchain reused' : null,
        imageIdentity ? 'image ' + imageIdentity.slice(0, 12) : null,
        typeof output.workerRevision === 'string' ? 'worker ' + output.workerRevision.slice(0, 12) : null,
        typeof output.containerInstanceId === 'string' ? 'container ' + output.containerInstanceId.slice(0, 12) : null,
        output.executionIdentity?.workerContainerMismatch === true ? 'worker/container mismatch' : null,
        output.compatibility?.reason === 'EXECUTION_CAPABILITY_MISSING' ? 'missing capability' : null,
        environmentDigest ? 'genome ' + environmentDigest.slice(0, 12) : null,
        digest ? 'obs ' + digest.slice(0, 12) : null
      ].filter(Boolean).join(' '),
      identity: 'linux:computer:' + (digest ?? entry.id ?? 'observe')
    };
  }
  if (entry.name === 'engine_runtime_probe') {
    const executable = clip(entry.input?.executable ?? output.executable, 64);
    if (!executable) return null;
    const excerpt = clip(String(output.stdout ?? output.runtimeProbe ?? '').replace(/\s+/g, ' '), 180);
    return {
      kind: 'linux_toolchain',
      tool: 'engine_runtime_probe',
      path: 'linux:toolchain:' + executable,
      executable,
      runtimeProbe: clip(output.runtimeProbe, 40),
      exitCode: Number.isSafeInteger(output.exitCode) ? output.exitCode : null,
      receiptId: clip(entry.id, 40),
      excerpt,
      identity: JSON.stringify(['linux-toolchain', executable, output.exitCode ?? null, excerpt ?? ''])
    };
  }
  if (entry.name === 'terminal_job') {
    const job = isRecord(output.job) ? output.job : null;
    const jobs = Array.isArray(output.jobs) ? output.jobs.slice(0, 12) : job ? [job] : [];
    if (!jobs.length && !clip(output.status, 32)) return null;
    const lostJobs = jobs.filter(item => item?.state === 'lost').length;
    const runningJobs = jobs.filter(item => item?.state === 'running').length;
    const jobId = clip(job?.jobId ?? entry.input?.jobId, 16);
    return {
      kind: 'linux_job',
      tool: 'terminal_job',
      path: jobId ? 'linux:job:' + jobId : 'linux:jobs',
      jobId,
      action: clip(entry.input?.action ?? entry.input?.op, 16),
      state: clip(job?.state, 16),
      runningJobs,
      lostJobs,
      port: Number.isInteger(job?.port) ? job.port : null,
      receiptId: clip(entry.id, 40),
      excerpt: [clip(output.status, 32), jobId, clip(job?.state, 16), lostJobs ? lostJobs + ' lost' : null].filter(Boolean).join(' '),
      identity: JSON.stringify(['linux-job', jobId ?? 'list', job?.state ?? output.status ?? null, runningJobs, lostJobs])
    };
  }
  return null;
}

export function linuxObservationStaleReason(observation, { laterMutation = false, latestDigest = null } = {}) {
  if (!observation || !['linux_computer', 'linux_toolchain', 'linux_job'].includes(observation.kind)) return null;
  if (observation.kind === 'linux_computer' && latestDigest && observation.digest && observation.digest !== latestDigest) {
    return 'linux_observation_changed';
  }
  if (laterMutation) return 'linux_computer_changed';
  return null;
}

function hostMatches(host, pattern) {
  if (!host || typeof pattern !== 'string') return false;
  const clean = pattern.trim().toLowerCase().replace(/^www\./, '');
  if (!clean) return false;
  if (clean.startsWith('*.')) {
    const suffix = clean.slice(2);
    return host === suffix || host.endsWith('.' + suffix);
  }
  return host === clean;
}

function evaluateReceiptEscalation({ authState, vaultSecrets = [], priorAttempts = 0, priorHandoffDeclined = false } = {}) {
  if (!authState) {
    return { step: 'observe_first', action: 'browser_snapshot', needsHandoff: false, reason: 'AUTH_STATE_UNOBSERVED', matchedSecretNames: [] };
  }
  if (authState.state === 'signed_in') {
    return { step: 'reuse_session', action: 'continue', needsHandoff: false, reason: 'ACTIVE_SESSION_VALID', matchedSecretNames: [] };
  }
  if (authState.state === 'blank_or_lost_tab') {
    return { step: 'recover_tab', action: 'recover_tab', needsHandoff: false, reason: 'TAB_SCOPE_OR_URL_LOST', matchedSecretNames: [] };
  }
  if (authState.state === 'dismissible_notice') {
    return { step: 'dismiss_notice', action: 'dismiss_notice', needsHandoff: false, reason: 'DISMISSIBLE_NOTICE_NOT_BLOCKER', matchedSecretNames: [] };
  }
  if (priorHandoffDeclined) {
    return { step: 'stop_declined', action: 'stop_gracefully', needsHandoff: false, reason: 'OWNER_DECLINED_HANDOFF', matchedSecretNames: [] };
  }
  if (priorAttempts >= 3) {
    return { step: 'anti_loop_stop', action: 'stop_and_report', needsHandoff: false, reason: 'REPEATED_AUTH_LOOP_DETECTED', matchedSecretNames: [] };
  }
  if ((authState.state === 'needs_sign_in' || authState.state === 'session_expired') && priorAttempts < 2) {
    const matched = vaultSecrets
      .filter(entry => (entry.allowedHosts ?? []).some(host => hostMatches(authState.domain, host)))
      .map(entry => entry.name)
      .filter(Boolean);
    if (matched.length) {
      return { step: 'vault_credentials', action: 'use_host_pinned_vault', needsHandoff: false, reason: 'HOST_PINNED_VAULT_AVAILABLE', matchedSecretNames: matched };
    }
  }
  if (authState.state === 'otp_or_2fa') {
    return { step: 'otp_bounded_retry', action: 'browser_handoff', needsHandoff: true, reason: 'OTP_VERIFICATION_REQUIRED', matchedSecretNames: [] };
  }
  return { step: 'human_takeover', action: 'browser_handoff', needsHandoff: true, reason: 'HUMAN_TAKEOVER_REQUIRED', matchedSecretNames: [] };
}

function vaultSecretsFromReceipts(rows) {
  const latest = [...rows].reverse().find(entry =>
    entry?.kind === 'tool' && entry.name === 'secrets_list' && entry.status === 'ok' && isRecord(entry.output)
  );
  if (!latest) return [];
  const secrets = Array.isArray(latest.output.secrets) ? latest.output.secrets : [];
  return secrets.slice(0, 32).map(entry => ({
    name: typeof entry?.name === 'string' ? entry.name : null,
    allowedHosts: Array.isArray(entry?.allowedHosts) ? entry.allowedHosts.filter(host => typeof host === 'string').slice(0, 8) : []
  })).filter(entry => entry.name);
}

function sameBrowserScope(left, right) {
  if (!left || !right) return false;
  if ((left.sessionGeneration ?? 0) !== (right.sessionGeneration ?? 0)) return false;
  if ((left.tabId ?? null) && (right.tabId ?? null) && left.tabId !== right.tabId) return false;
  return true;
}

export function composeComputerKnowledge({ receipts = [] } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const knowledgeGaps = [];
  let latestBrowser = null;
  let latestHandoff = null;
  let latestSnapshot = null;
  let latestMutation = null;
  let latestFailedAction = null;
  let latestLinux = null;
  let latestLinuxMutationIndex = -1;
  let consecutiveFailedActions = 0;
  const authAttemptCounts = new Map();
  const actualAuthAttempts = new Map();

  for (let i = 0; i < rows.length; i++) {
    const entry = rows[i];
    if (isLinuxComputerMutation(entry)) {
      latestLinuxMutationIndex = i;
    }
    const linuxObs = linuxComputerObservation(entry);
    if (linuxObs?.kind === 'linux_computer') latestLinux = { ...linuxObs, index: i };
    const bObs = browserComputerObservation(entry);
    if (bObs?.kind === 'browser_state') {
      latestBrowser = { ...bObs, index: i };
      if (bObs.tool === 'browser_snapshot') latestSnapshot = { ...bObs, index: i };
      if (BROWSER_MUTATION_TOOLS.has(bObs.tool) || FAILED_BROWSER_STATUSES.has(bObs.actionStatus)) {
        latestMutation = { ...bObs, index: i };
      }
      if (FAILED_BROWSER_STATUSES.has(bObs.actionStatus) || bObs.prediction === 'mismatch' || bObs.failedWithoutPayload) {
        latestFailedAction = { ...bObs, index: i };
        consecutiveFailedActions += 1;
      } else if (bObs.tool !== 'browser_snapshot' && bObs.actionStatus === 'ok') {
        consecutiveFailedActions = 0;
        latestFailedAction = latestFailedAction && latestFailedAction.index > i ? latestFailedAction : null;
      }
      // A later snapshot does not clear a failed action. Only a successful
      // mutation after a fresh observation can reset the failure history.
      if (bObs.tool === 'browser_act' && bObs.requiresTakeover) {
        const scope = (bObs.sessionGeneration ?? 0) + ':' + (bObs.tabId ?? bObs.domain ?? 'active');
        actualAuthAttempts.set(scope, (actualAuthAttempts.get(scope) ?? 0) + 1);
      }
      if (bObs.requiresTakeover || bObs.authState === 'blank_or_lost_tab' || bObs.recovered) {
        const key = (bObs.sessionGeneration ?? 0) + ':' + (bObs.tabId ?? bObs.domain ?? 'active') + ':' + (bObs.authState ?? 'blocked');
        authAttemptCounts.set(key, (authAttemptCounts.get(key) ?? 0) + 1);
      } else if (bObs.authState === 'signed_in' && bObs.tool === 'browser_snapshot') {
        const scope = (bObs.sessionGeneration ?? 0) + ':' + (bObs.tabId ?? bObs.domain ?? 'active');
        actualAuthAttempts.delete(scope);
        for (const key of [...authAttemptCounts.keys()]) {
          if (key.startsWith(scope + ':') || key.startsWith((bObs.sessionGeneration ?? 0) + ':' + (bObs.domain ?? 'active') + ':')) {
            authAttemptCounts.delete(key);
          }
        }
      }
    } else if (bObs?.kind === 'browser_handoff') {
      latestHandoff = { ...bObs, index: i };
      if (bObs.handoffStatus === 'still_waiting' || bObs.verificationStatus === 'handoff_still_blocked') {
        const scope = (bObs.sessionGeneration ?? 0) + ':' + (bObs.tabId ?? bObs.domain ?? 'active');
        actualAuthAttempts.set(scope, (actualAuthAttempts.get(scope) ?? 0) + 1);
      }
      if (bObs.verificationStatus === 'handoff_verified_cleared') {
        const scope = (bObs.sessionGeneration ?? 0) + ':' + (bObs.tabId ?? bObs.domain ?? 'active');
        actualAuthAttempts.delete(scope);
        for (const key of [...authAttemptCounts.keys()]) {
          if (key.startsWith(scope + ':') || (!bObs.tabId && bObs.domain && key.includes(':' + bObs.domain + ':'))) {
            authAttemptCounts.delete(key);
          }
        }
      }
    }
  }

  const handoffDeclined = latestHandoff?.verificationStatus === 'handoff_declined';
  const handoffMatchesBrowser = !latestHandoff || !latestBrowser || sameBrowserScope(latestHandoff, latestBrowser) ||
    (!latestHandoff.tabId && !latestBrowser.tabId);
  const handoffClearedAfterBrowser = Boolean(
    latestHandoff?.verificationStatus === 'handoff_verified_cleared' &&
    handoffMatchesBrowser &&
    (!latestBrowser || latestHandoff.index >= latestBrowser.index)
  );
  if (handoffDeclined) {
    knowledgeGaps.push('browser_handoff_declined');
  } else {
    if (latestBrowser && (latestBrowser.authState === 'blank_or_lost_tab' || latestBrowser.recovered) && !handoffClearedAfterBrowser) {
      knowledgeGaps.push('browser_tab_lost');
    }
    if (latestHandoff && latestBrowser && !handoffMatchesBrowser) {
      knowledgeGaps.push('browser_handoff_unrelated_session');
    }
    if (latestHandoff?.verificationStatus === 'handoff_still_blocked' &&
        !(latestBrowser?.authState === 'signed_in' && latestBrowser.index > latestHandoff.index && handoffMatchesBrowser)) {
      knowledgeGaps.push('browser_handoff_still_blocked');
    }
    if (latestHandoff?.handoffStatus === 'still_waiting') {
      knowledgeGaps.push('browser_handoff_waiting');
    }
    if ([...authAttemptCounts.values()].some(count => count >= 3)) {
      knowledgeGaps.push('browser_auth_loop');
    }
    if (latestBrowser?.requiresTakeover && !handoffClearedAfterBrowser) {
      knowledgeGaps.push('browser_auth_blocked');
    }
  }

  if (latestMutation && (!latestSnapshot || latestSnapshot.index < latestMutation.index) &&
      latestMutation.tool !== 'browser_snapshot') {
    knowledgeGaps.push('browser_observation_stale_after_act');
  }
  if (latestMutation?.tool === 'browser_upload' &&
      (!latestSnapshot || latestSnapshot.index < latestMutation.index)) {
    knowledgeGaps.push('browser_upload_requires_reobservation');
  }
  if (latestMutation?.prediction === 'mismatch' || latestFailedAction?.prediction === 'mismatch') {
    knowledgeGaps.push('browser_prediction_mismatch');
  }
  if (latestFailedAction && (!latestSnapshot || latestFailedAction.index >= (latestSnapshot.index ?? -1) ||
      (latestSnapshot && latestFailedAction.index < latestSnapshot.index && consecutiveFailedActions > 0))) {
    knowledgeGaps.push('browser_action_failed');
  }
  if (consecutiveFailedActions >= 2) {
    knowledgeGaps.push('browser_action_loop');
  }
  if (latestLinux && latestLinuxMutationIndex > latestLinux.index) {
    knowledgeGaps.push('linux_observation_stale');
  }
  if (latestLinux?.lostJobs > 0) {
    knowledgeGaps.push('linux_job_lost');
  }
  if (latestMutation?.changed && latestSnapshot && latestSnapshot.index < latestMutation.index) {
    knowledgeGaps.push('browser_page_changed');
  }
  if (latestBrowser?.authState === 'signed_in' && latestMutation && latestSnapshot &&
      latestMutation.index > latestSnapshot.index) {
    knowledgeGaps.push('browser_auth_stale');
  }
  if (latestBrowser?.authState === 'signed_in' && !latestBrowser.digest) {
    knowledgeGaps.push('browser_auth_unbound');
  }

  const latestAuth = latestBrowser?.authState ? {
    state: latestBrowser.authState,
    domain: latestBrowser.domain,
    idpDomain: latestBrowser.idpDomain,
    requiresTakeover: latestBrowser.requiresTakeover,
    url: latestBrowser.url,
    tabId: latestBrowser.tabId,
    sessionGeneration: latestBrowser.sessionGeneration
  } : null;
  const priorAuthAttempts = latestAuth
    ? (actualAuthAttempts.get((latestAuth.sessionGeneration ?? 0) + ':' + (latestAuth.tabId ?? latestAuth.domain ?? 'active')) ?? 0)
    : 0;
  const escalation = latestAuth ? evaluateReceiptEscalation({
    authState: latestAuth,
    vaultSecrets: vaultSecretsFromReceipts(rows),
    priorAttempts: priorAuthAttempts,
    priorHandoffDeclined: handoffDeclined
  }) : null;

  return {
    knowledgeGaps,
    latestBrowser,
    latestHandoff,
    latestSnapshot,
    latestMutation,
    latestLinux,
    escalation,
    consecutiveFailedActions
  };
}

export function browserObservationStaleReason(observation, latest) {
  if (!observation || observation.kind !== 'browser_state' || !latest) return null;
  if (observation.receiptId && latest.receiptId && observation.receiptId === latest.receiptId) return null;
  if ((observation.sessionGeneration ?? 0) !== (latest.sessionGeneration ?? 0)) return 'browser_session_changed';
  if (observation.tabId && latest.tabId && observation.tabId !== latest.tabId) return 'browser_tab_changed';
  if (observation.url && latest.url && observation.url !== latest.url) return 'browser_page_changed';
  if (observation.digest && latest.digest && observation.digest !== latest.digest) return 'browser_observation_changed';
  if (observation.authState && latest.authState && observation.authState !== latest.authState) return 'browser_auth_changed';
  return null;
}
