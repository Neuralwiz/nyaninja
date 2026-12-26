const SHA256 = /^[a-f0-9]{64}$/;

export function observationVerificationStatus({ executed, taskStates } = {}) {
  const state = taskStates?.['observe-revision'] ?? executed?.taskStates?.['observe-revision'] ?? null;
  const verified = state?.status === 'completed' &&
    state?.verification?.status === 'passed' &&
    SHA256.test(state?.resultDigest ?? '') &&
    SHA256.test(state?.verification?.evaluatorDigest ?? '');
  if (verified && executed?.status === 'completed') return 'passed';
  if (state?.verification?.status === 'failed' || executed?.status === 'failed') return 'failed';
  return 'not_run';
}
