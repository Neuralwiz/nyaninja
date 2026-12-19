import test from 'node:test';
import assert from 'node:assert/strict';
import { UNBACKED_NOTE, checkAnswerSources, factsIn, quotesIn, sourceCheckSummary, sourceViolations, withoutUnbacked } from '../src/core/source-check.mjs';

const evidence = {
  pages: [
    { url: 'https://godotengine.org/releases/4.5/', text: 'Godot 4.5 was released on 15 September 2025. Physics runs 30% faster. "A huge step forward for 2D games" said the team.' },
    { url: 'https://store.example/deck', text: 'Steam Deck OLED\n{"type":"Product","price":"5995","currency":"SEK"}' }
  ],
  searches: [{ text: 'Godot 4.5 had about 2,500 commits.', urls: ['https://news.example/godot'] }],
  userTexts: ['Jämför Godot och Steam Deck, se https://asked.example/page'],
  today: '2026-12-06'
};

test('concrete facts are found in Swedish and English answers', () => {
  assert.deepEqual(factsIn('Pris 5 995 kr, 30 % snabbare, släppt 15 september 2025, $19.99 och 2 GB RAM, March 3.'),
    ['5 995 kr', '30 %', '15 september', '2025', '$19.99', '2 GB', 'March 3']);
  assert.deepEqual(factsIn('Godot 4.5 har 400 bidragsgivare.'), [], 'plain version numbers and counts are not checked');
  assert.deepEqual(quotesIn('Teamet skrev ”A huge step forward for 2D games” och »kort«.'), ['A huge step forward for 2D games']);
});

test('quantitative claims require the value and its unit to be supported together', () => {
  const sources = {
    pages: [{ url: 'https://shop.example/item', text: 'The product costs 5,995 USD.' }],
    searches: [], userTexts: [], today: '2026-12-19'
  };
  assert.equal(checkAnswerSources('Produkten kostar 5 995 kr.', sources).ok, false,
    'a matching number elsewhere must not validate a different currency');
  assert.equal(checkAnswerSources('Produkten kostar 5 995 USD.', sources).ok, true);
  const adjacent = { pages: [{ url: 'https://shop.example/adjacent', text: 'Product A costs 5 USD; Product B costs 6 kr.' }], searches: [], userTexts: [], today: '2026-12-19' };
  assert.equal(checkAnswerSources('Product A costs 5 kr.', adjacent).ok, false,
    'the nearest unit must belong to the same numeric value');
  assert.equal(checkAnswerSources('Product B costs 6 kr.', adjacent).ok, true);
  const mixed = { pages: [{ url: 'https://shop.example/mixed', text: 'Product A costs 5,995 USD; delivery is 300 kr.' }], searches: [], userTexts: [], today: '2026-12-19' };
  assert.equal(checkAnswerSources('Product A costs 5,995 kr.', mixed).ok, false,
    'a nearby unit belonging to a different amount must not validate this amount');
});

test('facts on read pages pass, search-only facts are counted separately, invented facts and unread links fail', () => {
  const answer = [
    'Godot 4.5 släpptes 15 september 2025 och fysiken är 30 % snabbare (https://godotengine.org/releases/4.5/).',
    'Teamet kallade det "A huge step forward for 2D games".',
    'Steam Deck OLED kostar 5 995 kr.',
    'Släppet innehöll ungefär 2 500 commits enligt https://news.example/godot.',
    'Unity Pro kostar 2 200 USD per år.',
    'Läs mer på https://unread.example/blog.',
    'Frågan gällde https://asked.example/page och idag är det 2026.'
  ].join(' ');
  const check = checkAnswerSources(answer, evidence);
  assert.equal(check.quotesVerified, 1);
  assert.equal(check.onSearchOnly, 0, '"2 500 commits" has no unit, so it is not a checked fact');
  assert.deepEqual(check.unbacked, ['Unity Pro kostar 2 200 USD per år.', 'Läs mer på https://unread.example/blog.']);
  assert.deepEqual(check.unreadLinks, ['https://unread.example/blog']);
  assert.equal(check.ok, false);
  assert.deepEqual(sourceViolations(check).map(item => item.split(':')[0]), ['UNBACKED_FACT', 'UNBACKED_FACT', 'LINK_NOT_READ']);
  const searchOnly = checkAnswerSources('Det blev 2 500 MB data.', { ...evidence, searches: [{ text: '2,500 MB transferred', urls: [] }] });
  assert.deepEqual([searchOnly.ok, searchOnly.onPages, searchOnly.onSearchOnly], [true, 0, 1]);
  assert.equal(checkAnswerSources('Citatet "a sentence nobody ever wrote" är påhittat.', evidence).quoteProblems[0], 'a sentence nobody ever wrote');
});

test('unbacked sentences are removed honestly, idempotently, and the summary reports what happened', () => {
  const answer = 'Fysiken är 30 % snabbare.\n\nUnity kostar 2 200 USD per år.\n- Se https://unread.example/x';
  const check = checkAnswerSources(answer, evidence);
  const cleaned = withoutUnbacked(answer, check);
  assert.equal(cleaned, 'Fysiken är 30 % snabbare.\n\n' + UNBACKED_NOTE);
  assert.equal(withoutUnbacked(cleaned, checkAnswerSources(cleaned, evidence)), cleaned);
  assert.deepEqual(sourceCheckSummary(checkAnswerSources(cleaned, evidence), { pages: 2, searches: 1, corrected: true }),
    { status: 'corrected', facts: 1, onPages: 1, onSearchOnly: 0, quotesVerified: 0, removed: 0, unreadLinksRemoved: 0, pagesRead: 2, searches: 1 });
  assert.equal(sourceCheckSummary(check).status, 'unbacked_removed');
});

test('long base64 blobs and tokens in evidence never back a number', () => {
  const noisy = { pages: [{ url: 'https://a.example/', text: 'data:image/png;base64,' + 'A1999B'.repeat(20) + ' token ' + 'x1999y'.repeat(10) }], searches: [], userTexts: [], today: '2026-12-06' };
  assert.equal(checkAnswerSources('Priset är 1999 kr.', noisy).ok, false);
});
