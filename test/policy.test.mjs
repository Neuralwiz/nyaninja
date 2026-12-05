import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizeWrite,authorizeWriteSet,isSensitiveProjectPath,WRITE_POLICY_SCHEMA} from '../src/policy/write-scope.mjs';
const policy={schema:WRITE_POLICY_SCHEMA,allowedWritePaths:['src/agent','src/ui']};
test('only declared write areas are allowed',()=>{
 assert.equal(authorizeWrite('src/agent/planner.mjs',policy).allowed,true);
 assert.equal(authorizeWrite('src/server.mjs',policy).reason,'OUTSIDE_ALLOWED_WRITE_PATHS');
});
test('tests, contracts, workflows and security files are protected',()=>{
 for(const file of ['src/agent/planner.test.mjs','src/agent/tests/case.mjs','.github/workflows/ci.yml','.github/workflows','src/contracts/task.schema.json','src/contracts','SECURITY.md','security','policy'])
  assert.equal(authorizeWrite(file,{...policy,allowedWritePaths:['src','.github','SECURITY.md']}).allowed,false,file);
});
test('traversal is rejected and the whole write set is checked',()=>{
 assert.equal(authorizeWrite('../outside.mjs',policy).allowed,false);
 const result=authorizeWriteSet(['src/agent/a.mjs','src/server.mjs'],policy);
 assert.equal(result.allowed,false); assert.deepEqual(result.denied.map(x=>x.path),['src/server.mjs']);
});

test('repair execution and self-repair proof components cannot be overwritten by candidates',()=>{
 for(const file of [
  'src/repair/repair-agent.mjs',
  'src/repair/bubblewrap-executor.mjs',
  'src/repair/route-segment-evaluator.mjs',
  'src/repair/ollama-model.mjs',
  'scripts/run-self-repair-proof.mjs',
  'scripts/verify-self-repair-proof.mjs',
  'scripts/promote-rollback-self-repair-proof.mjs',
  'src/core/runtime.mjs', 'src/core/agent-loop.mjs', 'src/core/journal.mjs',
  'src/patterns/pattern-engine.mjs', 'src/patterns/subninja-bridge.mjs'
 ]) assert.equal(authorizeWrite(file,{...policy,allowedWritePaths:['src','scripts']}).allowed,false,file);
});


test('secret-bearing project paths cannot be added to an agent write allowlist', () => {
  const paths = [
    '.env',
    '.env.production',
    'config/credentials.json',
    'config/secrets.yaml',
    '.ssh/id_ed25519',
    '.aws/credentials',
    '.azure/profile',
    '.config/gcloud/application_default_credentials.json',
    'certs/private.pem',
    'certs/signing.key',
    'keys/service-account.json'
  ];
  for (const file of paths) {
    const parent = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : file;
    const result = authorizeWrite(file, {
      schema: WRITE_POLICY_SCHEMA,
      allowedWritePaths: [parent]
    });
    assert.equal(result.allowed, false, file);
    assert.equal(result.reason, 'PROTECTED_PATH', file);
  }
  assert.equal(authorizeWrite('src/config-loader.mjs', {
    schema: WRITE_POLICY_SCHEMA,
    allowedWritePaths: ['src']
  }).allowed, true);
  assert.equal(isSensitiveProjectPath('config/credentials.json'), true);
  assert.equal(isSensitiveProjectPath('src/config-loader.mjs'), false);
});
