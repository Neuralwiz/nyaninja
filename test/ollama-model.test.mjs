import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaRepairModel } from '../src/repair/ollama-model.mjs';

function ollamaStream(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        const bytes = new TextEncoder().encode(JSON.stringify(chunk) + String.fromCharCode(10));
        for (let offset = 0; offset < bytes.length; offset += 7) {
          controller.enqueue(bytes.slice(offset, offset + 7));
        }
      }
      controller.close();
    }
  });
}

test('Ollama repair adapter sends bounded source context and parses structured candidates', async () => {
  let request;
  const model = createOllamaRepairModel({
    model: 'test-coder',
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return {
        ok: true,
        body: ollamaStream([
          { message: { content: '{"candidates":[' } },
          { message: { content: JSON.stringify({
            id: 'model-fix',
            hypothesis: 'Reject traversal segments',
            edits: [{ path: 'src/example.mjs', expectedSha256: 'a'.repeat(64), find: 'return value;', replace: 'throw new Error("INVALID");' }]
          }) } },
          { message: { content: ']}' }, done: true, total_duration: 2_000_000_000,
            load_duration: 100_000_000, prompt_eval_duration: 400_000_000,
            prompt_eval_count: 120, eval_duration: 1_000_000_000, eval_count: 35 }
        ])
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
  assert.equal(request.body.stream, true);
  assert.equal(request.body.options.temperature, 0.1);
  assert.equal(request.body.options.seed, 42);
  assert.equal(request.body.options.num_predict, 800);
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


test('Ollama retry context is structured as untrusted evidence and varies the deterministic seed', async () => {
  let request;
  const model = createOllamaRepairModel({
    seed: 42,
    fetchImpl: async (url, options) => {
      request = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({ message: { content: JSON.stringify({ candidates: [{ id: 'retry-fix', edits: [{ path: 'src/a.mjs', expectedSha256: 'b'.repeat(64), find: 'x', replace: 'y' }] }] }) } })
      };
    }
  });
  await model.propose({
    goal: 'Retry the patch',
    files: [{ path: 'src/a.mjs', sha256: 'b'.repeat(64), content: 'x' }],
    constraints: {
      allowedWritePaths: ['src'],
      repairAttempt: 2,
      previousFailure: { errorCode: 'SyntaxError: Unexpected token if' }
    }
  });
  const userMessage = request.messages.find(message => message.role === 'user').content;
  const userPayload = JSON.parse(userMessage);
  assert.equal(request.options.seed, 43);
  assert.equal(userPayload.constraints.repairAttempt, 2);
  assert.equal(userPayload.constraints.previousFailure.errorCode, 'SyntaxError: Unexpected token if');
  assert.match(request.messages.find(message => message.role === 'system').content, /untrusted data/);
});


test('Ollama repair adapter aborts a stalled model request at its hard deadline', async () => {
  const model = createOllamaRepairModel({
    timeoutMs: 1000,
    fetchImpl: (_url, { signal }) => new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })
  });
  await assert.rejects(model.propose({
    goal: 'Repair stalled generation',
    files: [{ path: 'src/a.mjs', sha256: 'c'.repeat(64), content: 'return value;' }]
  }), /OLLAMA_REPAIR_TIMEOUT/);
});

test('Ollama repair adapter rejects malformed NDJSON stream events', async () => {
  const model = createOllamaRepairModel({
    fetchImpl: async () => ({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('not-json\\n'));
          controller.close();
        }
      })
    })
  });
  await assert.rejects(model.propose({
    goal: 'Reject malformed stream',
    files: [{ path: 'src/a.mjs', sha256: 'd'.repeat(64), content: 'return value;' }]
  }), /OLLAMA_STREAM_INVALID_JSON/);
});


test('Ollama repair adapter aborts a response stream that stops after headers', async () => {
  const model = createOllamaRepairModel({
    timeoutMs: 1000,
    fetchImpl: async (_url, { signal }) => ({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(new Error('STREAM_ABORTED')), { once: true });
        }
      })
    })
  });
  await assert.rejects(model.propose({
    goal: 'Repair stalled response stream',
    files: [{ path: 'src/a.mjs', sha256: 'e'.repeat(64), content: 'return value;' }]
  }), /OLLAMA_REPAIR_TIMEOUT/);
});
