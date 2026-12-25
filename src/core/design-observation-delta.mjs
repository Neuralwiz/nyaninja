/**
 * Preserve valid design observations across a candidate revision by reusing
 * the existing Cognitive Delta. Unaffected source keeps its observations.
 * A candidate never overwrites the baseline before verification.
 */
import { applyCognitiveDelta } from './cognitive-delta.mjs';

export const DESIGN_OBSERVATION_DELTA_SCHEMA = 'nyaninja/design-observation-delta/v1';

export function preserveDesignObservations({ files = [], edits = [], observations = [] } = {}) {
  if (!Array.isArray(files) || !files.length || !Array.isArray(observations) || !observations.length) {
    return Object.freeze({ schema: DESIGN_OBSERVATION_DELTA_SCHEMA, status: 'not_run', reason: 'DESIGN_OBSERVATION_INPUT_INCOMPLETE' });
  }
  const evidence = observations.map((item, index) => ({
    id: typeof item.id === 'string' ? item.id : 'design-obs-' + index,
    kind: 'observation',
    path: item.path,
    contentSha256: item.contentSha256,
    verificationStatus: item.verificationStatus === 'passed' ? 'passed' : 'not_run'
  }));
  try {
    const delta = applyCognitiveDelta({ files, edits, evidence });
    return Object.freeze({
      schema: DESIGN_OBSERVATION_DELTA_SCHEMA,
      status: 'computed',
      preserved: delta.preserved,
      invalidated: delta.invalidated,
      baselinePreserved: true,
      candidateIsolated: true,
      digest: delta.digest
    });
  } catch (error) {
    return Object.freeze({
      schema: DESIGN_OBSERVATION_DELTA_SCHEMA,
      status: 'not_run',
      reason: String(error?.message ?? 'DESIGN_OBSERVATION_DELTA_FAILED').slice(0, 80)
    });
  }
}
