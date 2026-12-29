/**
 * Receipt-derived causal hypotheses for the existing Operator loop.
 * Recomputed from the RunJournal. It is not a memory store, not permission
 * and not proof. A later mutation, revision or commit change invalidates a
 * conclusion that was bound to the previous identity.
 */
import { composeObservationWorkingSet, classifyEngineeringCheck } from './investigation-target.mjs';

export const CAUSAL_HYPOTHESIS_SCHEMA = 'nyaninja/causal-hypothesis-set/v1';
const MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file',
  'product_source_save_patch'
]);
const READ_TOOLS = new Set([
  'workspace_read_file', 'mission_workspace_read',
  'github_inspect_public_source', 'github_inspect_source'
]);
const SEARCH_TOOLS = new Set(['workspace_search', 'github_inspect_public_source', 'github_inspect_source']);
const STATUSES = new Set(['open', 'investigating', 'supported', 'refuted', 'confirmed', 'invalidated']);
const clip = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : null;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function experimentFingerprint(entry) {
  return JSON.stringify({
    operations: entry?.input?.operations ?? null,
    experiment: entry?.input?.experiment ?? null,
    sceneDigest: entry?.output?.sceneDigest ?? entry?.input?.expectedSceneDigest ?? null
  });
}

function geometryExperiments(object, lost, coverage) {
  const experiments = [
    {
      id: 'measure_features:' + object,
      probe: 'application_invoke',
      discriminates: ['undersampled_features', 'lost_cavity_or_volume', 'lost_thin_wall'],
      cost: 1,
      informationValue: 3,
      confirms: 'featureReport.preserved === false',
      refutes: 'featureReport.preserved === true'
    },
    {
      id: 'measure_coverage:' + object,
      probe: 'application_invoke',
      discriminates: ['missing_source_surface'],
      cost: 1,
      informationValue: coverage != null && coverage < 95 ? 3 : 2,
      confirms: 'coverage.percent < 95',
      refutes: 'coverage.percent >= 95'
    }
  ];
  if (lost.includes('small_details_below_sampling') || lost.includes('lost_sharp_edges') || lost.includes('lost_thin_wall')) {
    experiments.push({
      id: 'local_refine:' + object,
      probe: 'application_invoke',
      discriminates: ['undersampled_features'],
      cost: 3,
      informationValue: 4,
      confirms: 'lost features remain after local refinement',
      refutes: 'lost features clear after local refinement'
    });
  }
  if (lost.includes('lost_cavity') || lost.includes('volume_mismatch') || (coverage != null && coverage < 95)) {
    experiments.push({
      id: 'rebuild_or_change_params:' + object,
      probe: 'application_invoke',
      discriminates: ['lost_cavity_or_volume', 'missing_source_surface'],
      cost: 4,
      informationValue: 4,
      confirms: 'coverage or cavity loss remains after a parameter change',
      refutes: 'coverage and cavity measurements recover after a parameter change'
    });
  }
  return experiments.sort((left, right) => (right.informationValue / right.cost) - (left.informationValue / left.cost));
}

const checkFailed = entry => classifyEngineeringCheck(entry) === 'failed';
const checkPassed = entry => classifyEngineeringCheck(entry) === 'passed';

function locatorOf(entry) {
  return clip(entry?.output?.path ?? entry?.input?.path ?? entry?.input?.query ?? entry?.output?.query, 240);
}

function classifyObservationFailure(entry) {
  const text = [entry?.status, entry?.output?.status, entry?.output?.reason, entry?.output?.error, entry?.output?.failureCode]
    .filter(value => typeof value === 'string').join(' ');
  if (entry?.status === 'timed_out' || /timeout|timed_out/i.test(text)) return 'infrastructure';
  if (/permission|denied|unauthorized|forbidden|auth/i.test(text)) return 'authorization';
  if (/PATH_NOT_IN_WORKSPACE|ENOENT|not found|missing|WRONG_PATH/i.test(text)) return 'wrong_path';
  if (/unavailable|econn|network|lease|infra|50[234]/i.test(text)) return 'infrastructure';
  return 'unknown';
}

function upsert(map, hypothesis) {
  const prior = map.get(hypothesis.id);
  map.set(hypothesis.id, Object.freeze({
    ...prior,
    ...hypothesis,
    receiptIds: Object.freeze([...(prior?.receiptIds ?? []), ...(hypothesis.receiptIds ?? [])].slice(-6)),
    status: STATUSES.has(hypothesis.status) ? hypothesis.status : (prior?.status ?? 'open')
  }));
}

function independentPassed(receipts) {
  const rows = Array.isArray(receipts) ? receipts : [];
  let latest = null;
  for (const row of rows) {
    if (row?.historical === true) continue;
    if (row?.kind === 'verification') {
      const status = row.status === 'passed' || row.output?.status === 'passed' ? 'passed'
        : row.status === 'failed' || row.output?.status === 'failed' ? 'failed' : null;
      if (status) latest = status;
    }
    if (row?.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(row.name)) {
      if (['passed', 'failed'].includes(row.output?.verification)) latest = row.output.verification;
    }
  }
  return latest === 'passed';
}

function twinChallenge(receipts) {
  const twin = [...(Array.isArray(receipts) ? receipts : [])].reverse()
    .find(row => row?.name === 'mission.twin_evaluated');
  if (!twin) return null;
  return twin.output?.status === 'candidate_supported_on_holdout' && twin.status === 'completed'
    ? 'candidate_supported_on_holdout' : 'inconclusive';
}

function perspectiveChallenge(receipts) {
  const review = [...(Array.isArray(receipts) ? receipts : [])].reverse()
    .find(row => row?.kind === 'tool' && row.name === 'subninja_review' && row.status === 'ok');
  if (!review) return null;
  return clip(review.output?.status ?? 'advisory', 40);
}

/**
 * Derive competing, revision-bound hypotheses from the same receipts the
 * working set already uses. Model prose never creates or confirms a hypothesis.
 */
export function composeCausalHypothesisSet({
  receipts = [],
  workspaceRevision = null,
  repository = null,
  sourceCommitSha = null
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const observations = composeObservationWorkingSet({
    receipts: rows, workspaceRevision, repository, sourceCommitSha
  });
  const hypotheses = new Map();
  let lastFailedCheck = null;
  let lastWrite = null;
  let lastSuccessfulRead = null;
  let repeatedFailedChecks = 0;
  let lastFailedSignature = null;

  for (const entry of rows) {
    if (entry?.kind !== 'tool') continue;
    const receiptId = clip(entry.id, 40);
    const path = locatorOf(entry);

    if (READ_TOOLS.has(entry.name) && entry.status !== 'ok' && path) {
      const failureClass = classifyObservationFailure(entry);
      upsert(hypotheses, {
        id: 'cause_at:' + path,
        claim: 'The defect is located at ' + path + '.',
        status: 'open',
        nextProbe: 'workspace_search',
        observationFailure: failureClass,
        revision: observations.identity.workspaceRevision,
        commitSha: observations.identity.commitSha,
        receiptIds: receiptId ? [receiptId] : []
      });
      upsert(hypotheses, {
        id: 'implementation_elsewhere',
        claim: 'The guessed path was not observed. Search before treating the cause as known.',
        status: 'open',
        nextProbe: 'workspace_search',
        observationFailure: failureClass,
        revision: observations.identity.workspaceRevision,
        commitSha: observations.identity.commitSha,
        receiptIds: receiptId ? [receiptId] : []
      });
    }

    if (READ_TOOLS.has(entry.name) && entry.status === 'ok' && path) lastSuccessfulRead = path;

    if (SEARCH_TOOLS.has(entry.name) && entry.status === 'ok' && Array.isArray(entry.output?.matches) &&
        entry.output.matches.length) {
      const matchPath = clip(
        entry.output.matches.find(item => item?.path && item.path !== lastSuccessfulRead)?.path ??
        entry.output.matches[0]?.path,
        240
      );
      if (matchPath) {
        upsert(hypotheses, {
          id: 'implementation_at:' + matchPath,
          claim: 'The implementation is at ' + matchPath + '.',
          status: 'supported',
          nextProbe: 'workspace_read_file',
          revision: observations.identity.workspaceRevision,
          commitSha: observations.identity.commitSha,
          receiptIds: receiptId ? [receiptId] : []
        });
        if (lastSuccessfulRead && lastSuccessfulRead !== matchPath) {
          upsert(hypotheses, {
            id: 'cause_at:' + lastSuccessfulRead,
            claim: 'The defect is located at ' + lastSuccessfulRead + '.',
            status: 'investigating',
            nextProbe: 'workspace_read_file',
            revision: observations.identity.workspaceRevision,
            commitSha: observations.identity.commitSha,
            receiptIds: receiptId ? [receiptId] : []
          });
        }
        const elsewhere = hypotheses.get('implementation_elsewhere');
        if (elsewhere) upsert(hypotheses, { ...elsewhere, status: 'supported', nextProbe: 'workspace_read_file' });
      }
    }

    if (checkFailed(entry)) {
      const signature = entry.name + ':' + String(entry.output?.exitCode ?? entry.status) + ':' +
        clip(entry.output?.stderr ?? entry.output?.stdout ?? entry.output?.reason, 80);
      repeatedFailedChecks = lastFailedSignature === signature ? repeatedFailedChecks + 1 : 0;
      lastFailedSignature = signature;
      lastFailedCheck = entry;
      if (![...hypotheses.values()].some(item => item.status === 'supported' && item.id.startsWith('implementation_at:'))) {
        upsert(hypotheses, {
          id: 'failure_cause_unlocalized',
          claim: 'The failing check has an unlocalized cause.',
          status: 'investigating',
          nextProbe: 'workspace_search',
          revision: observations.identity.workspaceRevision,
          commitSha: observations.identity.commitSha,
          receiptIds: receiptId ? [receiptId] : []
        });
        if (lastSuccessfulRead) {
          upsert(hypotheses, {
            id: 'cause_at:' + lastSuccessfulRead,
            claim: 'The defect is located at ' + lastSuccessfulRead + '.',
            status: 'investigating',
            nextProbe: 'workspace_search',
            revision: observations.identity.workspaceRevision,
            commitSha: observations.identity.commitSha,
            receiptIds: receiptId ? [receiptId] : []
          });
        }
      }
      if (lastWrite) {
        upsert(hypotheses, {
          id: 'last_change_fixes_failure',
          claim: 'The last source change fixes the failing check.',
          status: 'refuted',
          nextProbe: 'workspace_search',
          revision: observations.identity.workspaceRevision,
          commitSha: observations.identity.commitSha,
          receiptIds: receiptId ? [receiptId] : []
        });
        upsert(hypotheses, {
          id: 'cause_not_fixed_by_last_change',
          claim: 'The last change did not fix the failing check. Form a different causal hypothesis.',
          status: 'open',
          nextProbe: repeatedFailedChecks >= 1 ? 'workspace_search' : 'workspace_read_file',
          revision: observations.identity.workspaceRevision,
          commitSha: observations.identity.commitSha,
          receiptIds: receiptId ? [receiptId] : []
        });
      }
    } else if (checkPassed(entry) && lastWrite) {
      upsert(hypotheses, {
        id: 'last_change_fixes_failure',
        claim: 'The last source change fixes the failing check.',
        status: independentPassed(rows.slice(rows.indexOf(lastWrite) + 1)) ? 'confirmed' : 'supported',
        nextProbe: independentPassed(rows.slice(rows.indexOf(lastWrite) + 1)) ? 'review' : 'verify',
        revision: Number.isSafeInteger(entry.output?.workspaceRevision)
          ? entry.output.workspaceRevision
          : (Number.isSafeInteger(lastWrite?.output?.workspaceRevision)
            ? lastWrite.output.workspaceRevision
            : null),
        commitSha: observations.identity.commitSha,
        receiptIds: receiptId ? [receiptId] : []
      });
    }

    if (MUTATION_TOOLS.has(entry.name) && entry.status === 'ok') {
      lastWrite = entry;
      if (lastFailedCheck) {
        upsert(hypotheses, {
          id: 'last_change_fixes_failure',
          claim: 'The last source change fixes the failing check.',
          status: 'investigating',
          nextProbe: 'run_tests',
          revision: Number.isSafeInteger(entry.output?.workspaceRevision)
            ? entry.output.workspaceRevision
            : null,
          commitSha: observations.identity.commitSha,
          receiptIds: receiptId ? [receiptId] : []
        });
      }
    }
  }

  const currentRevision = observations.identity.workspaceRevision;
  const currentCommit = observations.identity.commitSha;
  for (const [id, item] of hypotheses) {
    const revisionChanged = Number.isSafeInteger(currentRevision) && Number.isSafeInteger(item.revision) &&
      item.revision !== currentRevision && ['supported', 'confirmed'].includes(item.status);
    const commitChanged = currentCommit && item.commitSha && item.commitSha !== currentCommit;
    if (revisionChanged || commitChanged || observations.knowledgeGaps.includes('stale_observations_need_reread') &&
        ['supported', 'confirmed'].includes(item.status)) {
      hypotheses.set(id, Object.freeze({
        ...item,
        status: 'invalidated',
        nextProbe: 'workspace_read_file'
      }));
    }
  }

  if (independentPassed(rows) === false) {
    const verification = [...rows].reverse().find(row =>
      row?.kind === 'verification' && (row.status === 'failed' || row.output?.status === 'failed'));
    if (verification) {
      upsert(hypotheses, {
        id: 'last_change_fixes_failure',
        claim: 'The last source change fixes the failing check.',
        status: 'refuted',
        nextProbe: 'workspace_search',
        revision: currentRevision,
        commitSha: currentCommit,
        receiptIds: verification.id ? [clip(verification.id, 40)] : []
      });
    }
  }

  // Track operational expected-vs-observed state hypotheses (ops_http & cloudflare_ops)
  for (const entry of rows) {
    if (entry?.kind !== 'tool' || entry.status !== 'ok') continue;
    const output = isRecord(entry.output) ? entry.output : {};
    const obs = isRecord(output.observation) ? output.observation : null;
    if (entry.name === 'ops_http') {
      const host = clip(obs?.host, 120);
      const pathPart = clip(obs?.path, 160) ?? '/';
      const expected = Number.isInteger(output.expectedStatus) ? output.expectedStatus : (Number.isInteger(obs?.expectedStatus) ? obs.expectedStatus : null);
      const observed = Number.isInteger(output.status) ? output.status : (Number.isInteger(obs?.status) ? obs.status : null);
      if (host && expected !== null && observed !== null) {
        const id = 'ops_state:' + host + pathPart;
        const matched = observed === expected;
        upsert(hypotheses, {
          id,
          claim: matched
            ? 'Operational endpoint https://' + host + pathPart + ' matches expected HTTP ' + expected
            : 'Operational endpoint https://' + host + pathPart + ' returned HTTP ' + observed + ' instead of expected ' + expected,
          status: matched ? 'confirmed' : 'investigating',
          receiptIds: entry.id ? [clip(entry.id, 40)] : [],
          nextProbe: matched ? null : 'ops_http'
        });
      }
    } else if (entry.name === 'cloudflare_ops') {
      const action = clip(output.action ?? obs?.action ?? entry.input?.action, 64);
      if (action === 'create_service_token' || action === 'attach_service_auth_policy') {
        upsert(hypotheses, {
          id: 'ops_change:' + action,
          claim: 'Cloudflare ops mutation ' + action + ' requires live ops_http verification',
          status: 'investigating',
          receiptIds: entry.id ? [clip(entry.id, 40)] : [],
          nextProbe: 'ops_http'
        });
      } else if (action) {
        for (const [id, item] of hypotheses.entries()) {
          if (id.startsWith('ops_change:') && item.status === 'investigating') {
            upsert(hypotheses, { ...item, status: 'supported', receiptIds: entry.id ? [clip(entry.id, 40)] : [], nextProbe: 'ops_http' });
          }
        }
      }
    }
    if (entry.name === 'ops_http' && output.matchedExpected === true) {
      for (const [id, item] of hypotheses.entries()) {
        if (id.startsWith('ops_change:') && (item.status === 'investigating' || item.status === 'supported')) {
          upsert(hypotheses, { ...item, status: 'confirmed', receiptIds: entry.id ? [clip(entry.id, 40)] : [], nextProbe: null });
        }
      }
    }
  }


  // Track browser computer, auth & Human Takeover causal hypotheses
  for (const entry of rows) {
    if (entry?.kind !== 'tool') continue;
    const output = isRecord(entry.output) ? entry.output : null;
    if (!output) continue;
    const receiptId = entry.id ? clip(entry.id, 40) : null;
    if (entry.name === 'browser_snapshot' || entry.name === 'browser_act') {
      const auth = isRecord(output.authState) ? output.authState : null;
      const recovered = output.reason === 'BROWSER_SESSION_RECOVERED' || output.reason === 'BROWSER_SESSION_UNAVAILABLE';
      const domain = clip(auth?.domain, 120) ?? 'active';
      const idpDomain = clip(auth?.idpDomain, 120);
      const actionFailed = ['no_effect', 'stale_ref', 'unexpected', 'incomplete', 'blocked', 'failed'].includes(output.status);
      const predictionMismatch = output.prediction?.status === 'mismatch';
      if (auth?.state === 'blank_or_lost_tab' || recovered) {
        upsert(hypotheses, {
          id: 'browser_tab_context',
          claim: 'Active browser tab context was lost or reset to about:blank; restore and re-observe before acting.',
          status: 'open',
          nextProbe: 'browser_snapshot',
          receiptIds: receiptId ? [receiptId] : []
        });
      } else if (auth?.state) {
        if (hypotheses.has('browser_tab_context')) {
          upsert(hypotheses, {
            id: 'browser_tab_context',
            claim: 'Active browser tab context restored on ' + domain + '.',
            status: 'confirmed',
            nextProbe: null,
            receiptIds: receiptId ? [receiptId] : []
          });
        }
        if (auth.requiresTakeover) {
          const probe = (auth.state === 'needs_sign_in' || auth.state === 'session_expired') ? 'secrets_list' : 'browser_handoff';
          upsert(hypotheses, {
            id: 'browser_auth:' + domain,
            claim: 'Browser task on ' + domain + ' is blocked by ' + auth.state + (idpDomain ? ' via ' + idpDomain : '') + '.',
            status: 'open',
            nextProbe: probe,
            receiptIds: receiptId ? [receiptId] : []
          });
        } else if (auth.state === 'signed_in' && hypotheses.has('browser_auth:' + domain)) {
          upsert(hypotheses, {
            id: 'browser_auth:' + domain,
            claim: 'Browser auth blocker on ' + domain + ' is cleared (signed_in).',
            status: 'confirmed',
            nextProbe: null,
            receiptIds: receiptId ? [receiptId] : []
          });
        }
      }
      if (actionFailed || predictionMismatch) {
        upsert(hypotheses, {
          id: 'browser_action_assumption',
          claim: predictionMismatch
            ? 'The last browser action did not produce the expected page change; the prior assumption is unconfirmed.'
            : 'The last browser action failed (' + (clip(output.status, 24) ?? 'failed') + '); the previous target or strategy is not established.',
          status: 'open',
          nextProbe: observations.knowledgeGaps.includes('browser_action_loop') ? 'change_strategy' : 'browser_snapshot',
          receiptIds: receiptId ? [receiptId] : []
        });
      } else if (entry.name === 'browser_snapshot' && output.status === 'ok' && hypotheses.has('browser_action_assumption')) {
        upsert(hypotheses, {
          id: 'browser_action_assumption',
          claim: 'A fresh browser observation replaced the previous failed action assumption.',
          status: 'supported',
          nextProbe: 'browser_act',
          receiptIds: receiptId ? [receiptId] : []
        });
      }
    } else if (entry.name === 'browser_handoff') {
      const verification = isRecord(output.verification) ? output.verification : null;
      const domain = clip(output.takeover?.domain ?? verification?.afterDomain ?? verification?.beforeDomain, 120) ?? 'active';
      if (verification?.status === 'handoff_verified_cleared') {
        upsert(hypotheses, {
          id: 'browser_auth:' + domain,
          claim: 'Human Takeover verified cleared on ' + domain + '; continue mission.',
          status: 'confirmed',
          nextProbe: null,
          receiptIds: receiptId ? [receiptId] : []
        });
      } else if (verification?.status === 'handoff_still_blocked') {
        upsert(hypotheses, {
          id: 'browser_auth:' + domain,
          claim: 'Browser blocker on ' + domain + ' persisted after Human Takeover (' + (clip(verification.reason, 64) ?? 'still_blocked') + ').',
          status: 'refuted',
          nextProbe: 'browser_snapshot',
          receiptIds: receiptId ? [receiptId] : []
        });
      } else if (verification?.status === 'handoff_declined') {
        upsert(hypotheses, {
          id: 'browser_auth:' + domain,
          claim: 'Owner declined Human Takeover on ' + domain + '; stop gracefully without re-prompting.',
          status: 'refuted',
          nextProbe: 'report_known_blocker',
          receiptIds: receiptId ? [receiptId] : []
        });
      }
    }
  }
  if (observations.knowledgeGaps.includes('browser_auth_loop')) {
    upsert(hypotheses, {
      id: 'browser_auth_stall',
      claim: 'Repeated browser/auth attempts did not clear the blocker; change strategy or escalate cleanly.',
      status: 'open',
      nextProbe: 'change_strategy',
      receiptIds: []
    });
  }

  // Geometry measurements from application_invoke must reach the Hypothesis DAG.
  for (const entry of rows) {
    if (entry?.kind !== 'tool' || entry.name !== 'application_invoke' || entry.status !== 'ok') continue;
    if (entry.output?.status && entry.output.status !== 'ok') continue;
    const results = Array.isArray(entry.output?.operationResults) ? entry.output.operationResults : [];
    const receiptId = entry.id ? clip(entry.id, 40) : null;
    for (const item of results) {
      if (!['add_sdf_mesh', 'edit_sdf_mesh', 'measure_coverage', 'measure_features'].includes(item?.op)) continue;
      const output = isRecord(item.output) ? item.output : {};
      const object = clip(output.name, 80);
      if (!object) continue;
      const lost = Array.isArray(output.featureReport?.lostFeatures) ? output.featureReport.lostFeatures.filter(value => typeof value === 'string') : [];
      const coverage = Number.isFinite(output.coverage?.percent) ? output.coverage.percent : null;
      const preserved = output.featureReport?.preserved === true && lost.length === 0 && !(coverage != null && coverage < 95);
      const defectId = 'geometry_feature_loss:' + object;
      if (preserved) {
        if (hypotheses.has(defectId)) {
          upsert(hypotheses, {
            id: defectId,
            claim: object + ' no longer shows the previously measured coverage miss or lost features.',
            status: 'refuted',
            nextProbe: null,
            revision: observations.identity.workspaceRevision,
            commitSha: observations.identity.commitSha,
            receiptIds: receiptId ? [receiptId] : []
          });
          for (const cause of ['undersampled_features', 'missing_source_surface', 'lost_cavity_or_volume', 'lost_thin_wall']) {
            const causeId = 'geometry_cause:' + object + ':' + cause;
            if (hypotheses.has(causeId)) {
              upsert(hypotheses, { id: causeId, claim: hypotheses.get(causeId).claim, status: 'refuted', nextProbe: null, receiptIds: receiptId ? [receiptId] : [] });
            }
          }
        }
        continue;
      }
      if (!lost.length && !(coverage != null && coverage < 95) && output.featureReport?.preserved !== false) continue;
      const reasons = [
        ...(coverage != null && coverage < 95 ? ['coverage ' + coverage + '%'] : []),
        ...lost
      ];
      upsert(hypotheses, {
        id: defectId,
        claim: object + ' has a measured construction defect: ' + reasons.join(', ') + '.',
        status: 'investigating',
        nextProbe: 'application_invoke',
        revision: observations.identity.workspaceRevision,
        commitSha: observations.identity.commitSha,
        receiptIds: receiptId ? [receiptId] : [],
        observation: reasons.join(', '),
        experiments: geometryExperiments(object, lost, coverage)
      });
      const causes = [];
      if (lost.includes('lost_sharp_edges') || lost.includes('small_details_below_sampling')) causes.push(['undersampled_features', 'The defect may come from undersampled or collapsed source features.']);
      if (coverage != null && coverage < 95) causes.push(['missing_source_surface', 'The defect may come from source surface the mesh does not cover.']);
      if (lost.includes('lost_cavity') || lost.includes('volume_mismatch')) causes.push(['lost_cavity_or_volume', 'The defect may come from a lost cavity or unexplained volume mismatch.']);
      if (lost.includes('lost_thin_wall')) causes.push(['lost_thin_wall', 'The defect may come from a lost thin wall.']);
      for (const [cause, claim] of causes) {
        upsert(hypotheses, {
          id: 'geometry_cause:' + object + ':' + cause,
          claim,
          status: 'open',
          nextProbe: 'application_invoke',
          revision: observations.identity.workspaceRevision,
          commitSha: observations.identity.commitSha,
          receiptIds: receiptId ? [receiptId] : []
        });
      }
    }
  }

  const ranked = [...hypotheses.values()].sort((left, right) => {
    const rank = status => ({ investigating: 0, open: 1, supported: 2, confirmed: 3, invalidated: 4, refuted: 5 }[status] ?? 6);
    return rank(left.status) - rank(right.status) || left.id.localeCompare(right.id);
  }).slice(0, 6);
  const active = ranked.find(item => ['investigating', 'open', 'supported'].includes(item.status)) ?? ranked[0] ?? null;
  const refuted = ranked.filter(item => item.status === 'refuted').map(item => item.id);
  const invokeRows = rows.filter(entry => entry?.kind === 'tool' && entry.name === 'application_invoke' && entry.status === 'ok');
  const fingerprints = invokeRows.map(experimentFingerprint);
  const repeatedExperiment = fingerprints.length >= 2 && fingerprints.at(-1) === fingerprints.at(-2);
  const nextExperiment = active?.experiments?.[0]
    ? Object.freeze({ ...active.experiments[0], repeated: repeatedExperiment })
    : (repeatedExperiment ? Object.freeze({ id: 'repeated_application_invoke', repeated: true }) : null);
  const nextProbe = repeatedFailedChecks >= 1 && active?.status !== 'confirmed'
    ? 'change_strategy'
    : repeatedExperiment
      ? 'change_strategy'
      : (active?.nextProbe ?? null);

  return Object.freeze({
    schema: CAUSAL_HYPOTHESIS_SCHEMA,
    identity: observations.identity,
    hypotheses: Object.freeze(ranked),
    activeId: active?.id ?? null,
    refutedIds: Object.freeze(refuted),
    nextProbe,
    nextExperiment,
    repeatedFailedChecks,
    twin: twinChallenge(rows),
    perspective: perspectiveChallenge(rows),
    authority: Object.freeze({ authorizesTools: false, claimsSuccess: false })
  });
}

export function formatCausalHypothesisSet(set) {
  if (!set || set.schema !== CAUSAL_HYPOTHESIS_SCHEMA) return null;
  if (!set.hypotheses.length) return null;
  const rows = set.hypotheses.map(item =>
    item.id + ' [' + item.status + '] ' + item.claim +
    (item.nextProbe ? ' next:' + item.nextProbe : '') +
    (item.receiptIds?.length ? ' receipts:' + item.receiptIds.join(',') : '')
  ).join('\n');
  return [
    'CAUSAL HYPOTHESES (journal-derived; not permission and not proof):',
    'Identity: ' + [
      set.identity.repository ? 'repository ' + set.identity.repository : null,
      set.identity.commitSha ? 'commit ' + set.identity.commitSha : null,
      Number.isSafeInteger(set.identity.workspaceRevision) ? 'workspace revision ' + set.identity.workspaceRevision : null
    ].filter(Boolean).join(', ') + '.',
    rows,
    set.refutedIds.length ? 'Refuted: ' + set.refutedIds.join(', ') + '. Do not reuse a refuted path or patch as the current cause.' : 'Refuted: none.',
    set.nextProbe ? 'Next probe: ' + set.nextProbe + '.' : null,
    set.nextExperiment
      ? 'Next experiment: ' + set.nextExperiment.id + ' cost ' + (set.nextExperiment.cost ?? 'unknown') +
        ' information ' + (set.nextExperiment.informationValue ?? 'unknown') +
        (set.nextExperiment.repeated ? '. The last experiment was repeated under the same conditions; change strategy.' : '.')
      : null,
    set.twin ? 'Mission Twin snapshot: ' + set.twin + '. Twin support is not independent confirmation.' : null,
    set.perspective ? 'Perspective review: ' + set.perspective + '. Advisory only.' : null,
    'A changed revision or commit invalidates supported or confirmed conclusions. Confirmation requires independent verification.'
  ].filter(Boolean).join('\n');
}
