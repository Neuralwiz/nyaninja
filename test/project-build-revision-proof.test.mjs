import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeProjectOutcome } from '../src/runner/project-outcome.mjs';

const digest = 'a'.repeat(64);
function receipt(revision) {
  return {kind:'tool',name:'project_build',status:'ok',output:{
    schema:'nyaninja/project-build-result/v1',status:'commands_passed',
    workspaceIntegrityStatus:'verified',artifactStatus:'captured',
    artifactPreview:{status:'available',url:'https://example.test/preview'},
    browserStatus:'inspected',assetAudit:{status:'verified'},
    artifactManifest:{artifactDigest:digest,workspaceRevision:revision},
    browserEvidence:{status:'inspected',artifactDigest:digest}
  }};
}
test('delivery requires a valid build revision even without a current revision argument',()=>{
  for(const revision of [undefined,null,-1,1.5,'1']) {
    const outcome=summarizeProjectOutcome([receipt(revision)]);
    assert.equal(outcome.status,'incomplete');
    assert.equal(outcome.artifactPreviewUrl,null);
  }
  assert.equal(summarizeProjectOutcome([receipt(1)]).status,'passed');
});
