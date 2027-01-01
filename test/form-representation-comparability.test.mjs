import test from 'node:test';
import assert from 'node:assert/strict';
import { compareFormRepresentations } from '../src/core/creative-structural-verification.mjs';

const fused = {
  status: 'measured',
  silhouetteInformation: 1.0,
  curvatureContrast: 0.1,
  silhouetteContrast: 0.1,
  meanConcavity: 0.2
};
const swept = {
  status: 'measured',
  silhouetteInformation: 1.5,
  curvatureContrast: 0.3,
  silhouetteContrast: 0.2,
  meanConcavity: 0.23
};

test('swept representation improves only with comparable measured form metrics', () => {
  const compared = compareFormRepresentations({ fused, swept });
  assert.equal(compared.status, 'swept_better', JSON.stringify(compared));
  assert.equal(compared.formDefinitionPreserved, true);
});

test('missing baseline and candidate form metrics cannot fabricate a method win', () => {
  for (const key of ['silhouetteInformation', 'curvatureContrast', 'silhouetteContrast', 'meanConcavity']) {
    const noBaseline = { ...fused };
    delete noBaseline[key];
    const verdictA = compareFormRepresentations({ fused: noBaseline, swept });
    assert.equal(verdictA.status, 'not_run', key);
    assert.equal(verdictA.reason, 'FORM_METRICS_NOT_COMPARABLE');
    assert.ok(verdictA.missing.includes(key));

    const noCandidate = { ...swept, [key]: null };
    const verdictB = compareFormRepresentations({ fused, swept: noCandidate });
    assert.equal(verdictB.status, 'not_run', key);
    assert.ok(verdictB.missing.includes(key));
  }
});

test('one-sided eccentricity evidence is not credited as improvement', () => {
  const missingSection = compareFormRepresentations({
    fused,
    swept: { ...swept, sectionFidelity: 0.8 }
  });
  assert.equal(missingSection.status, 'not_run');
  assert.ok(missingSection.missing.includes('sectionFidelity'));

  const missingAppendages = compareFormRepresentations({
    fused,
    swept: { ...swept, sectionEccentricities: [{ name: 'arm', eccentricity: 1.7 }] }
  });
  assert.equal(missingAppendages.status, 'not_run');
  assert.ok(missingAppendages.missing.includes('sectionEccentricities'));
});
