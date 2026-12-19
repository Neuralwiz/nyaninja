import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebImageSearchTool } from '../src/core/web-image-search-tool.mjs';

const page = {
  title: 'File:Saturn in natural color.jpg',
  imageinfo: [{
    thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/saturn.jpg/1280px-saturn.jpg',
    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Saturn_in_natural_color.jpg',
    extmetadata: {
      ImageDescription: { value: '<p>Saturn and its rings photographed by a space probe.</p>' },
      LicenseShortName: { value: 'CC BY 2.0' },
      Artist: { value: '<a href="https://example.org">NASA/JPL</a>' }
    }
  }]
};

test('image search returns only HTTPS Commons images with source, license and credit', async () => {
  let requested;
  const tool = createWebImageSearchTool({
    fetchImpl: async (url, options) => {
      requested = { url: new URL(url), options };
      return { ok: true, json: async () => ({ query: { pages: { 1: page } } }) };
    }
  });
  const result = await tool.execute({ query: '  Saturn rings  ' }, { signal: 'signal' });
  assert.equal(result.status, 'ok');
  assert.equal(result.query, 'Saturn rings');
  assert.equal(result.results.length, 1);
  assert.match(result.results[0].imageUrl, /^https:\/\/upload\.wikimedia\.org\//);
  assert.match(result.results[0].pageUrl, /^https:\/\/commons\.wikimedia\.org\//);
  assert.equal(result.results[0].license, 'CC BY 2.0');
  assert.equal(result.results[0].credit, 'NASA/JPL');
  assert.equal(requested.url.searchParams.get('gsrsearch'), 'filetype:bitmap Saturn rings');
  assert.equal(requested.options.signal, 'signal');
  const modelOutput = tool.toModelOutput({ output: result })[0].text;
  assert.match(modelOutput, /!\[Saturn and its rings/);
  assert.match(modelOutput, /CC BY 2\.0/);
});

test('image search rejects unlicensed and non-Commons image URLs', async () => {
  const unsafe = structuredClone(page);
  unsafe.imageinfo[0].thumburl = 'https://attacker.example/image.jpg';
  unsafe.imageinfo[0].descriptionurl = 'https://attacker.example/file';
  const noLicense = structuredClone(page);
  noLicense.imageinfo[0].extmetadata.LicenseShortName = { value: '' };
  const tool = createWebImageSearchTool({
    fetchImpl: async () => ({ ok: true, json: async () => ({ query: { pages: { 1: unsafe, 2: noLicense } } }) })
  });
  const result = await tool.execute({ query: 'space image' });
  assert.equal(result.status, 'no_results');
  assert.deepEqual(result.results, []);
});

test('image search validates query and handles unavailable upstream', async () => {
  const invalid = createWebImageSearchTool();
  await assert.rejects(() => invalid.execute({ query: ' ' }), /WEB_IMAGE_QUERY_INVALID/);
  const unavailable = createWebImageSearchTool({ fetchImpl: async () => ({ ok: false }) });
  await assert.rejects(() => unavailable.execute({ query: 'moon' }), /WEB_IMAGE_SEARCH_UNAVAILABLE/);
});
