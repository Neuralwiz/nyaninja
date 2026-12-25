import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatConversationGuidance } from '../src/core/chat-experience.mjs';

test('conversation guidance asks for senior-level analysis and editorial answer structure', () => {
  const guidance = chatConversationGuidance({ webSearchEnabled: true });
  assert.match(guidance, /senior analyst/);
  assert.match(guidance, /observed facts from interpretation/);
  assert.match(guidance, /Visual storytelling/);
  assert.match(guidance, /search_images/);
  assert.match(guidance, /license and credit/);
  assert.match(guidance, /Images are illustrations, never proof/);
});

test('image discovery is registered inside the existing web research capability boundary', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ createWebImageSearchTool \} from '\.\.\/core\/web-image-search-tool\.mjs'/);
  assert.match(source, /registry\.register\(createWebImageSearchTool\(\)\)/);
  assert.match(source, /capabilities: \[\s*["']web\.search["']\s*\]/);
});
