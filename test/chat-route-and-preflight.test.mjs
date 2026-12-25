import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  composeAdaptiveResourcePlan,
  isBrowserExecutionRequest,
  isPublicResearchRequest,
  isPublicUrlReadRequest
} from '../src/runner/chat-policy.mjs';
import {
  chatTurnRequiresSourceRead,
  composeChatRouteAndPreflight,
  composeChatToolCapabilities
} from '../src/runner/chat-route-and-preflight.mjs';
import { chatAnswerPolicy } from '../src/runner/answer-evidence-policy.mjs';

test('URL questions without an action verb get read tools instead of an empty catalog', () => {
  for (const message of [
    'Vad står det på https://example.com?',
    'What does https://example.com say?'
  ]) {
    const route = composeChatRouteAndPreflight({ message });
    assert.equal(isPublicUrlReadRequest(message), true, message);
    assert.equal(isBrowserExecutionRequest(message), false, message);
    assert.equal(route.toolScope, 'research', message);
    assert.equal(route.model, 'grok-4.3', message);
    assert.equal(route.sourceReadRequired, true, message);
    assert.equal(route.directKnowledge, false, message);
    assert.deepEqual(composeChatToolCapabilities({ toolScope: route.toolScope }), ['web.search', 'web.read']);
  }
});

test('simple check/open URL requests stay on economical read tools', () => {
  for (const message of [
    'Kolla https://example.com',
    'Öppna https://example.com',
    'Open https://example.com',
    'Check https://example.com',
    'Läs https://example.com',
    'Summarize https://example.com'
  ]) {
    const plan = composeAdaptiveResourcePlan({ message });
    assert.equal(isBrowserExecutionRequest(message), false, message);
    assert.equal(isPublicUrlReadRequest(message), true, message);
    assert.equal(plan.toolScope, 'research', message);
    assert.equal(plan.model, 'grok-4.3', message);
  }
});

test('Swedish and English research questions share the cheap research route', () => {
  const englishHost = composeChatRouteAndPreflight({
    message: 'Research apple.com and summarize the homepage'
  });
  const swedishHost = composeChatRouteAndPreflight({
    message: 'Undersök apple.com och sammanfatta startsidan'
  });
  const englishCompare = composeChatRouteAndPreflight({
    message: 'Research and compare Cloudflare Workers and Durable Objects'
  });
  const swedishCompare = composeChatRouteAndPreflight({
    message: 'Undersök och jämför Cloudflare Workers och Durable Objects'
  });
  for (const route of [englishHost, swedishHost, englishCompare, swedishCompare]) {
    assert.equal(route.research, true);
    assert.equal(route.browserExecution, false);
    assert.equal(route.toolScope, 'research');
    assert.equal(route.model, 'grok-4.3');
  }
  assert.equal(isPublicResearchRequest('Undersök https://example.com och jämför med https://example.org'), true);
  assert.equal(isPublicResearchRequest('Research and compare https://example.com and https://example.org'), true);
});

test('explicit page interaction still escalates to browser execution', () => {
  for (const message of [
    'Click the login button on https://example.com',
    'Klicka på login på https://example.com',
    'Gå till https://example.com och klicka på login',
    'Can you open my chess website and play a match?',
    'Find my Sovereign Chess service in Railway',
    'gå till github.com/cloudflare/agents, öppna Issues och hämta titel och nummer'
  ]) {
    const route = composeChatRouteAndPreflight({ message });
    assert.equal(isBrowserExecutionRequest(message), true, message);
    assert.equal(route.toolScope, 'full', message);
    assert.equal(route.model, 'grok-4.7', message);
    assert.equal(route.sourceReadRequired, false, message);
  }
});

test('ordinary knowledge questions keep an empty catalog and do not require a source read', () => {
  const route = composeChatRouteAndPreflight({ message: 'Vad är DNS?' });
  assert.equal(route.toolScope, 'none');
  assert.equal(route.model, 'grok-4.3');
  assert.equal(route.sourceReadRequired, false);
  assert.equal(route.directKnowledge, true);
  assert.equal(chatTurnRequiresSourceRead('Vad är DNS?'), false);
});

test('answer evidence does not skip a required URL read just because no tool ran', async () => {
  const unread = chatAnswerPolicy({
    sourceReadRequired: true,
    sourceEvidence: () => ({ applies: true, pages: [], searches: [], userTexts: ['Vad står det på https://example.com?'] })
  });
  const invented = await unread.validate('På sidan står det att Example Domain är till salu för 1999 kr.', []);
  assert.equal(invented.ok, false);
  assert.equal(invented.violations.includes('SOURCE_NOT_READ'), true);
  const admitted = await unread.validate('Källan lästes inte, så resultatet är ofullständigt.', []);
  assert.equal(admitted.ok, true);

  const ordinary = chatAnswerPolicy({
    sourceReadRequired: false,
    sourceEvidence: () => ({ applies: false, pages: [], searches: [], userTexts: ['Vad är DNS?'] })
  });
  const dns = await ordinary.validate('DNS översätter namn till adresser.', []);
  assert.equal(dns.ok, true);
});

test('runNyaNinjaChat decides the route before assembling the Operator catalog', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  const routeAt = source.indexOf('composeChatRouteAndPreflight(');
  const catalogAt = source.indexOf('composeChatToolCapabilities(');
  const modelAt = source.indexOf('const selectedChatModel = resourcePlan.model');
  assert.equal(routeAt > 0, true);
  assert.equal(catalogAt > routeAt, true);
  assert.equal(modelAt > routeAt, true);
  assert.match(source, /sourceReadRequired: chatRoute\.sourceReadRequired/);
  assert.match(source, /resolveChatRemainingUsd\(/);
});
