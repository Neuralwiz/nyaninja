import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeAdaptiveResourcePlan,
  isBrowserExecutionRequest,
  isDirectKnowledgeQuestion,
  isPublicResearchRequest,
  isReadOnlyUrlInquiry,
  mentionsPublicUrlOrHost
} from '../src/runner/chat-policy.mjs';
import { chatAnswerPolicy } from '../src/runner/answer-evidence-policy.mjs';
import { sourcesReadFromReceipts } from '../src/runner/chat-policy.mjs';

const URL_FACT_PROMPTS = [
  'Vad står det för huvudrubrik på https://example.com? Svara kort på svenska med exakt rubrik.',
  'What is the main heading on https://example.com?',
  'Vad står det på https://example.com?',
  'Vilken rubrik har example.com?',
  'Check https://example.com and report the heading.',
  'Undersök https://example.com och jämför med https://example.org',
  'Research and compare the pricing on https://example.com'
];

test('URL and hostname questions never route to toolScope none and stay on economical research', () => {
  for (const message of URL_FACT_PROMPTS) {
    assert.equal(mentionsPublicUrlOrHost(message), true, message);
    assert.equal(isDirectKnowledgeQuestion(message), false, message);
    assert.equal(isReadOnlyUrlInquiry(message), true, message);
    assert.equal(isPublicResearchRequest(message), true, message);
    assert.equal(isBrowserExecutionRequest(message), false, message);
    const plan = composeAdaptiveResourcePlan({ message });
    assert.notEqual(plan.toolScope, 'none', message);
    assert.equal(plan.toolScope, 'research', message);
    assert.equal(plan.model, 'grok-4.3', message);
    assert.equal(plan.promptScope === 'simple', false, message);
  }
  assert.equal(composeAdaptiveResourcePlan({ message: 'Say hello in one word.' }).toolScope, 'none');
  const webagent = 'Gå till https://httpbin.org/html med webagenten och öppna sedan https://httpbin.org/status/404';
  assert.equal(isBrowserExecutionRequest(webagent), true);
  assert.equal(composeAdaptiveResourcePlan({ message: webagent }).toolScope, 'full');
  assert.equal(composeAdaptiveResourcePlan({ message: webagent }).model, 'grok-4.7');
});

test('HTTP 404 observations stay verified instead of being rewritten as unread pages', async () => {
  const receipts = [
    {
      kind: 'tool', name: 'browser_act', status: 'ok',
      output: {
        status: 'ok', url: 'https://httpbin.org/html', title: 'Herman Melville - Moby-Dick',
        action: { type: 'navigate', url: 'https://httpbin.org/html' }
      }
    },
    {
      kind: 'tool', name: 'browser_act', status: 'ok',
      output: {
        status: 'http_error', reason: 'HTTP_ERROR_OBSERVED', httpStatus: 404,
        url: 'https://httpbin.org/status/404',
        action: { type: 'navigate', url: 'https://httpbin.org/status/404' },
        textPreview: "This httpbin.org page can't be found HTTP ERROR 404"
      }
    }
  ];
  const policy = chatAnswerPolicy({
    sourceEvidence: () => ({
      applies: true,
      pages: [
        { url: 'https://httpbin.org/html', text: 'Herman Melville Moby-Dick one paragraph' },
        { url: 'https://httpbin.org/status/404', text: 'HTTP 404 This httpbin.org page can\'t be found HTTP ERROR 404' }
      ],
      searches: [],
      userTexts: ['Gå till https://httpbin.org/html med webagenten och öppna sedan https://httpbin.org/status/404'],
      today: '2026-12-25'
    })
  });
  const answer = 'Texten kommer från Moby-Dick av Herman Melville och en stycke syns. https://httpbin.org/status/404 ger HTTP 404.';
  assert.deepEqual(await policy.validate(answer, receipts), { ok: true, violations: [] });
  const stripped = await policy.strip(answer, receipts, ['UNVERIFIED_BROWSER_VISIT_CLAIM']);
  assert.match(stripped, /HTTP 404/);
  assert.doesNotMatch(stripped, /kunde inte läsa/);
  const sources = sourcesReadFromReceipts(receipts);
  assert.equal(sources.some(item => item.url === 'https://httpbin.org/status/404'), true);
});

test('a URL question answered from memory without a read is rejected', async () => {
  const policy = chatAnswerPolicy({
    sourceEvidence: () => ({
      applies: false, pages: [], searches: [],
      userTexts: ['Vad står det för huvudrubrik på https://example.com?'],
      today: '2026-12-25'
    })
  });
  const result = await policy.validate('Huvudrubriken är Example Domain.', []);
  assert.equal(result.ok, false);
  assert.equal(result.violations.includes('URL_SOURCE_NOT_READ'), true);
});
