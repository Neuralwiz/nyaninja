import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaRepairModel } from '../src/repair/ollama-model.mjs';

test('Ollama repair adapter sends bounded source context and parses structured candidates', async () => {
  let request;
  const model = createOllamaRepairModel({
    model: 'test-coder',
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({ message: { content: JSON.stringify({ candidates: [{
          id: 'model-fix',
          hypothesis: 'Reject traversal segments',
          edits: [{ path: 'src/example.mjs', expectedSha256: 'a'.repeat(64), find: 'return value;', replace: 'throw new Error("INVALID");' }]
        }] }) } })
      };
    }
  });
  const result = await model.propose({
    goal: 'Reject traversal',
    files: [{ path: 'src/example.mjs', sha256: 'a'.repeat(64), content: 'return value;' }],
    constraints: { allowedWritePaths: ['src'], protectedPaths: ['test'] }
  });
  assert.equal(request.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(request.body.model, 'test-coder');
  assert.equal(request.body.format, 'json');
  assert.equal(result.candidates[0].id, 'model-fix');
  assert.equal(result.candidates[0].edits[0].expectedSha256, 'a'.repeat(64));
});

test('Ollama repair adapter fails closed on malformed model output', async () => {
  const model = createOllamaRepairModel({
    fetchImpl: async () => ({ ok: true, json: async () => ({ message: { content: 'not json' } }) })
  });
  await assert.rejects(model.propose({
    goal: 'repair', files: [{ path: 'src/a.mjs', sha256: 'a'.repeat(64), content: 'x' }]
  }), /OLLAMA_REPAIR_RESPONSE_INVALID_JSON/);
});
