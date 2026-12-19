/**
 * Source check for research answers (adapted from Planka's "faktaspärr", src/claims.ts).
 *
 * After a run that read the web, every concrete fact in the answer must have been seen
 * in this run: prices, amounts and numbers with units, percentages, years, calendar dates
 * and quotations must occur in the text of pages actually read (or, at a lower level, in
 * search results), and every link must be a page that was read or a search result. The
 * check is deterministic code over the run's own evidence, never the model's opinion.
 *
 * Unbacked sentences are first returned to the model as violations (one repair turn);
 * if they remain, they are removed and the answer says so honestly.
 */

const MONTHS = 'jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:s|ch)?|apr(?:il)?|maj|may|jun[ie]?|jul[iy]?|aug(?:usti|ust)?|sep(?:t(?:ember)?)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const NUM = String.raw`\d{1,3}(?:[  .,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
const UNITS = String.raw`kr|kronor|sek|usd|eur|euro|euros|gbp|dollars?|€|\$|%|procent|percent|°c?|grader|degrees|m\/s|km\/h|mm|cm|km|kg|ms|gb|mb|kb|tb|fps|hz|ghz|mhz|px|timmar|hours|minuter|minutes|sekunder|seconds|miljoner|million|miljarder|billion`;
const FACT = new RegExp(
  String.raw`(?:[£$€]\s?(?:${NUM})(?:\s?[-–—]\s?(?:${NUM}))?)` +
  String.raw`|(?:(?:${NUM})(?:\s?[-–—]\s?(?:${NUM}))?\s?(?:${UNITS})(?![\p{L}]))` +
  String.raw`|(?<![\d\p{L}.])(?:19|20)\d{2}(?![\d])` +
  String.raw`|(?<![\d])\d{1,2}(?:\s|:e\s|\.\s)(?:${MONTHS})(?![\p{L}])` +
  String.raw`|(?:${MONTHS})\.?\s\d{1,2}(?![\d])`,
  'giu');
const QUOTE = /["“”„»«]([^"“”„»«\n]{8,300})["“”»«]/g;
const URL_RE = /https?:\/\/[^\s"'<>|)\]]+/g;

const squash = value => String(value ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const numberNorm = value => String(value ?? '').replace(/(\d)[  .,](?=\d{3}(?!\d))/g, '$1').replace(/,/g, '.');
const numbersIn = value => [...numberNorm(value).matchAll(/\d+(?:\.\d+)?/g)].map(match => match[0].replace(/\.0+$/, ''));
export const normalizeUrl = value => String(value ?? '').replace(/[).,;:!?]+$/, '').replace(/#.*$/, '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '').toLowerCase();

/** Sentences of an answer, keeping list items and table rows as separate units. */
function sentencesOf(text) {
  return String(text ?? '').split(/(?<=[.!?])\s+(?=[\p{Lu}\d"»“„(])|\n+/u).map(item => item.trim()).filter(Boolean);
}

export function factsIn(text) { return [...String(text ?? '').matchAll(FACT)].map(match => match[0]); }
export function quotesIn(text) { return [...String(text ?? '').matchAll(QUOTE)].map(match => match[1]); }
export function linksIn(text) { return [...new Set([...String(text ?? '').matchAll(URL_RE)].map(match => match[0].replace(/[).,;:!?]+$/, '')))]; }

/** Corpus helpers: base64 blobs and long tokens contain digit runs that would "back" anything. */
function corpusOf(texts) {
  return numberNorm(texts.join('\n').replace(/data:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/g, ' ').replace(/[A-Za-z0-9+/=_-]{40,}/g, ' ')).toLowerCase();
}
const hasNumber = (corpus, number) => new RegExp('(?<![\\d.])' + number.replace(/\./g, '\\.') + '(?![\\d]|\\.\\d)').test(corpus);

const UNIT_ALIASES = Object.freeze({
  kr: ['kr', 'kronor', 'sek'],
  usd: ['usd', 'dollar', 'dollars'],
  eur: ['eur', 'euro', 'euros'],
  gbp: ['gbp', 'pound', 'pounds'],
  '%': ['%', 'procent', 'percent'],
  '°c': ['°c', 'celsius'],
  km: ['km', 'kilometer', 'kilometers'],
  kg: ['kg', 'kilogram', 'kilograms'],
  mb: ['mb', 'megabyte', 'megabytes'],
  gb: ['gb', 'gigabyte', 'gigabytes'],
  ms: ['ms', 'milliseconds'],
  hours: ['hours', 'hour', 'timmar', 'timme'],
  minutes: ['minutes', 'minute', 'minuter', 'minut'],
  seconds: ['seconds', 'second', 'sekunder', 'sekund']
});
const SYMBOL_UNITS = Object.freeze({
  [String.fromCharCode(36)]: [String.fromCharCode(36), ...UNIT_ALIASES.usd],
  [String.fromCharCode(8364)]: [String.fromCharCode(8364), ...UNIT_ALIASES.eur],
  [String.fromCharCode(163)]: [String.fromCharCode(163), ...UNIT_ALIASES.gbp]
});
function hasNearbyToken(corpus, number, tokens) {
  const pattern = new RegExp('(?<![\\d.])' + number.replace(/\./g, '\\.') + '(?![\\d]|\\.\\d)', 'g');
  for (const match of corpus.matchAll(pattern)) {
    const nearby = corpus.slice(Math.max(0, match.index - 48), Math.min(corpus.length, match.index + match[0].length + 48));
    const words = new Set(nearby.match(/[\p{L}\p{N}]+/gu) ?? []);
    if (tokens.some(token => {
      const normalized = squash(token);
      return /^[\p{L}\p{N}]+$/u.test(normalized) ? words.has(normalized) : nearby.includes(normalized);
    })) return true;
  }
  return false;
}
function factBacked(corpus, fact) {
  const numbers = numbersIn(fact);
  if (!numbers.length || !numbers.every(number => hasNumber(corpus, number))) return false;
  const symbol = /^\s*([£$€])/.exec(fact)?.[1];
  const unit = new RegExp('(' + UNITS + ')\\s*$', 'iu').exec(fact)?.[1];
  const month = new RegExp('(' + MONTHS + ')', 'iu').exec(fact)?.[1];
  const unitKey = unit?.toLocaleLowerCase('en');
  const unitAliases = unitKey
    ? (Object.values(UNIT_ALIASES).find(aliases => aliases.includes(unitKey)) ?? [unitKey])
    : null;
  const marker = symbol ? SYMBOL_UNITS[symbol] : unitAliases ?? (month ? [month] : null);
  if (!marker) return true;
  return hasNearbyToken(corpus, symbol ? numbers[0] : numbers[numbers.length - 1], marker);
}

/**
 * Evaluate an answer against the run's evidence.
 * evidence = { pages: [{url, text}], searches: [{text, urls}], userTexts: [string], today: 'YYYY-MM-DD' }
 */
export function checkAnswerSources(answer, evidence = {}) {
  const pages = Array.isArray(evidence.pages) ? evidence.pages : [];
  const searches = Array.isArray(evidence.searches) ? evidence.searches : [];
  const userTexts = Array.isArray(evidence.userTexts) ? evidence.userTexts : [];
  const today = String(evidence.today ?? '');
  const base = [...userTexts, today, today.slice(0, 4)];
  const pageCorpus = corpusOf([...base, ...pages.map(page => page.text ?? '')]);
  const searchCorpus = corpusOf([...base, ...pages.map(page => page.text ?? ''), ...searches.map(item => item.text ?? '')]);
  const pageText = squash(pages.map(page => page.text ?? '').join('\n'));
  const searchText = squash(searches.map(item => item.text ?? '').join('\n'));
  const readUrls = new Set(pages.map(page => normalizeUrl(page.url)));
  const searchUrls = new Set(searches.flatMap(item => item.urls ?? []).map(normalizeUrl));
  const askedUrls = new Set(userTexts.flatMap(linksIn).map(normalizeUrl));

  const unbacked = [], quoteProblems = [];
  const unreadLinks = linksIn(answer).filter(link => {
    const key = normalizeUrl(link);
    return !readUrls.has(key) && !searchUrls.has(key) && !askedUrls.has(key);
  });
  let facts = 0, onPages = 0, onSearchOnly = 0, quotesVerified = 0;
  for (const sentence of sentencesOf(answer)) {
    let sentenceUnbacked = unreadLinks.some(link => sentence.includes(link));
    for (const fact of factsIn(sentence)) {
      const numbers = numbersIn(fact);
      if (!numbers.length) continue;
      facts++;
      if (factBacked(pageCorpus, fact)) onPages++;
      else if (factBacked(searchCorpus, fact)) onSearchOnly++;
      else sentenceUnbacked = true;
    }
    for (const quote of quotesIn(sentence)) {
      const needle = squash(quote);
      if (pageText.includes(needle)) quotesVerified++;
      else if (!searchText.includes(needle) && !userTexts.some(text => squash(text).includes(needle))) { sentenceUnbacked = true; quoteProblems.push(quote.slice(0, 160)); }
    }
    if (sentenceUnbacked) unbacked.push(sentence);
  }
  return {
    facts, onPages, onSearchOnly, quotesVerified,
    unbacked: [...new Set(unbacked)], quoteProblems: [...new Set(quoteProblems)], unreadLinks,
    ok: !unbacked.length && !unreadLinks.length
  };
}

/** Violation codes in the answer-policy format. */
export function sourceViolations(check) {
  return [
    ...check.unbacked.map(sentence => 'UNBACKED_FACT:' + sentence.slice(0, 200)),
    ...check.quoteProblems.map(quote => 'QUOTE_NOT_ON_READ_PAGE:' + quote),
    ...check.unreadLinks.map(link => 'LINK_NOT_READ:' + link.slice(0, 200))
  ];
}

export const UNBACKED_NOTE = '(Uppgifter som inte kunde styrkas på sidorna som lästes i uppdraget är borttagna.)';

/** Remove unbacked sentences and unread links, and say so. Idempotent. */
export function withoutUnbacked(answer, check) {
  let text = String(answer ?? '');
  for (const sentence of check.unbacked) text = text.split(sentence).join('');
  for (const link of check.unreadLinks) text = text.split(link).join('');
  text = text.replace(/\(\s*\)/g, '').replace(/^[ \t]*[-*•][ \t]*$/gm, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim();
  if ((check.unbacked.length || check.unreadLinks.length) && !text.includes(UNBACKED_NOTE)) text = (text ? text + '\n\n' : '') + UNBACKED_NOTE;
  return text;
}

/** Owner-facing summary for the done event and Studio. */
export function sourceCheckSummary(check, { pages = 0, searches = 0, corrected = false } = {}) {
  return {
    status: check.ok ? (corrected ? 'corrected' : 'verified') : 'unbacked_removed',
    facts: check.facts, onPages: check.onPages, onSearchOnly: check.onSearchOnly,
    quotesVerified: check.quotesVerified, removed: check.unbacked.length, unreadLinksRemoved: check.unreadLinks.length,
    pagesRead: pages, searches
  };
}
: ['
function hasNearbyToken(corpus, number, tokens) {
  const pattern = new RegExp('(?<![\\d.])' + number.replace(/\./g, '\\.') + '(?![\\d]|\\.\\d)', 'g');
  for (const match of corpus.matchAll(pattern)) {
    const nearby = corpus.slice(Math.max(0, match.index - 48), Math.min(corpus.length, match.index + match[0].length + 48));
    const words = new Set(nearby.match(/[\p{L}\p{N}]+/gu) ?? []);
    if (tokens.some(token => {
      const normalized = squash(token);
      return /^[\p{L}\p{N}]+$/u.test(normalized) ? words.has(normalized) : nearby.includes(normalized);
    })) return true;
  }
  return false;
}
function factBacked(corpus, fact) {
  const numbers = numbersIn(fact);
  if (!numbers.length || !numbers.every(number => hasNumber(corpus, number))) return false;
  const symbol = /^\s*([£$€])/.exec(fact)?.[1];
  const unit = new RegExp('(' + UNITS + ')\\s*$', 'iu').exec(fact)?.[1];
  const month = new RegExp('(' + MONTHS + ')', 'iu').exec(fact)?.[1];
  const marker = symbol ? SYMBOL_UNITS[symbol] : unit
    ? (UNIT_ALIASES[unit.toLocaleLowerCase('en')] ?? [unit])
    : month ? [month] : null;
  if (!marker) return true;
  return hasNearbyToken(corpus, symbol ? numbers[0] : numbers[numbers.length - 1], marker);
}

/**
 * Evaluate an answer against the run's evidence.
 * evidence = { pages: [{url, text}], searches: [{text, urls}], userTexts: [string], today: 'YYYY-MM-DD' }
 */
export function checkAnswerSources(answer, evidence = {}) {
  const pages = Array.isArray(evidence.pages) ? evidence.pages : [];
  const searches = Array.isArray(evidence.searches) ? evidence.searches : [];
  const userTexts = Array.isArray(evidence.userTexts) ? evidence.userTexts : [];
  const today = String(evidence.today ?? '');
  const base = [...userTexts, today, today.slice(0, 4)];
  const pageCorpus = corpusOf([...base, ...pages.map(page => page.text ?? '')]);
  const searchCorpus = corpusOf([...base, ...pages.map(page => page.text ?? ''), ...searches.map(item => item.text ?? '')]);
  const pageText = squash(pages.map(page => page.text ?? '').join('\n'));
  const searchText = squash(searches.map(item => item.text ?? '').join('\n'));
  const readUrls = new Set(pages.map(page => normalizeUrl(page.url)));
  const searchUrls = new Set(searches.flatMap(item => item.urls ?? []).map(normalizeUrl));
  const askedUrls = new Set(userTexts.flatMap(linksIn).map(normalizeUrl));

  const unbacked = [], quoteProblems = [];
  const unreadLinks = linksIn(answer).filter(link => {
    const key = normalizeUrl(link);
    return !readUrls.has(key) && !searchUrls.has(key) && !askedUrls.has(key);
  });
  let facts = 0, onPages = 0, onSearchOnly = 0, quotesVerified = 0;
  for (const sentence of sentencesOf(answer)) {
    let sentenceUnbacked = unreadLinks.some(link => sentence.includes(link));
    for (const fact of factsIn(sentence)) {
      const numbers = numbersIn(fact);
      if (!numbers.length) continue;
      facts++;
      if (factBacked(pageCorpus, fact)) onPages++;
      else if (factBacked(searchCorpus, fact)) onSearchOnly++;
      else sentenceUnbacked = true;
    }
    for (const quote of quotesIn(sentence)) {
      const needle = squash(quote);
      if (pageText.includes(needle)) quotesVerified++;
      else if (!searchText.includes(needle) && !userTexts.some(text => squash(text).includes(needle))) { sentenceUnbacked = true; quoteProblems.push(quote.slice(0, 160)); }
    }
    if (sentenceUnbacked) unbacked.push(sentence);
  }
  return {
    facts, onPages, onSearchOnly, quotesVerified,
    unbacked: [...new Set(unbacked)], quoteProblems: [...new Set(quoteProblems)], unreadLinks,
    ok: !unbacked.length && !unreadLinks.length
  };
}

/** Violation codes in the answer-policy format. */
export function sourceViolations(check) {
  return [
    ...check.unbacked.map(sentence => 'UNBACKED_FACT:' + sentence.slice(0, 200)),
    ...check.quoteProblems.map(quote => 'QUOTE_NOT_ON_READ_PAGE:' + quote),
    ...check.unreadLinks.map(link => 'LINK_NOT_READ:' + link.slice(0, 200))
  ];
}

export const UNBACKED_NOTE = '(Uppgifter som inte kunde styrkas på sidorna som lästes i uppdraget är borttagna.)';

/** Remove unbacked sentences and unread links, and say so. Idempotent. */
export function withoutUnbacked(answer, check) {
  let text = String(answer ?? '');
  for (const sentence of check.unbacked) text = text.split(sentence).join('');
  for (const link of check.unreadLinks) text = text.split(link).join('');
  text = text.replace(/\(\s*\)/g, '').replace(/^[ \t]*[-*•][ \t]*$/gm, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim();
  if ((check.unbacked.length || check.unreadLinks.length) && !text.includes(UNBACKED_NOTE)) text = (text ? text + '\n\n' : '') + UNBACKED_NOTE;
  return text;
}

/** Owner-facing summary for the done event and Studio. */
export function sourceCheckSummary(check, { pages = 0, searches = 0, corrected = false } = {}) {
  return {
    status: check.ok ? (corrected ? 'corrected' : 'verified') : 'unbacked_removed',
    facts: check.facts, onPages: check.onPages, onSearchOnly: check.onSearchOnly,
    quotesVerified: check.quotesVerified, removed: check.unbacked.length, unreadLinksRemoved: check.unreadLinks.length,
    pagesRead: pages, searches
  };
}
 , ...UNIT_ALIASES.usd],
  '€': ['€', ...UNIT_ALIASES.eur],
  '£': ['£', ...UNIT_ALIASES.gbp]
});
function hasNearbyToken(corpus, number, tokens) {
  const pattern = new RegExp('(?<![\\d.])' + number.replace(/\./g, '\\.') + '(?![\\d]|\\.\\d)', 'g');
  for (const match of corpus.matchAll(pattern)) {
    const nearby = corpus.slice(Math.max(0, match.index - 48), Math.min(corpus.length, match.index + match[0].length + 48));
    const words = new Set(nearby.match(/[\p{L}\p{N}]+/gu) ?? []);
    if (tokens.some(token => {
      const normalized = squash(token);
      return /^[\p{L}\p{N}]+$/u.test(normalized) ? words.has(normalized) : nearby.includes(normalized);
    })) return true;
  }
  return false;
}
function factBacked(corpus, fact) {
  const numbers = numbersIn(fact);
  if (!numbers.length || !numbers.every(number => hasNumber(corpus, number))) return false;
  const symbol = /^\s*([£$€])/.exec(fact)?.[1];
  const unit = new RegExp('(' + UNITS + ')\\s*$', 'iu').exec(fact)?.[1];
  const month = new RegExp('(' + MONTHS + ')', 'iu').exec(fact)?.[1];
  const marker = symbol ? SYMBOL_UNITS[symbol] : unit
    ? (UNIT_ALIASES[unit.toLocaleLowerCase('en')] ?? [unit])
    : month ? [month] : null;
  if (!marker) return true;
  return hasNearbyToken(corpus, symbol ? numbers[0] : numbers[numbers.length - 1], marker);
}

/**
 * Evaluate an answer against the run's evidence.
 * evidence = { pages: [{url, text}], searches: [{text, urls}], userTexts: [string], today: 'YYYY-MM-DD' }
 */
export function checkAnswerSources(answer, evidence = {}) {
  const pages = Array.isArray(evidence.pages) ? evidence.pages : [];
  const searches = Array.isArray(evidence.searches) ? evidence.searches : [];
  const userTexts = Array.isArray(evidence.userTexts) ? evidence.userTexts : [];
  const today = String(evidence.today ?? '');
  const base = [...userTexts, today, today.slice(0, 4)];
  const pageCorpus = corpusOf([...base, ...pages.map(page => page.text ?? '')]);
  const searchCorpus = corpusOf([...base, ...pages.map(page => page.text ?? ''), ...searches.map(item => item.text ?? '')]);
  const pageText = squash(pages.map(page => page.text ?? '').join('\n'));
  const searchText = squash(searches.map(item => item.text ?? '').join('\n'));
  const readUrls = new Set(pages.map(page => normalizeUrl(page.url)));
  const searchUrls = new Set(searches.flatMap(item => item.urls ?? []).map(normalizeUrl));
  const askedUrls = new Set(userTexts.flatMap(linksIn).map(normalizeUrl));

  const unbacked = [], quoteProblems = [];
  const unreadLinks = linksIn(answer).filter(link => {
    const key = normalizeUrl(link);
    return !readUrls.has(key) && !searchUrls.has(key) && !askedUrls.has(key);
  });
  let facts = 0, onPages = 0, onSearchOnly = 0, quotesVerified = 0;
  for (const sentence of sentencesOf(answer)) {
    let sentenceUnbacked = unreadLinks.some(link => sentence.includes(link));
    for (const fact of factsIn(sentence)) {
      const numbers = numbersIn(fact);
      if (!numbers.length) continue;
      facts++;
      if (factBacked(pageCorpus, fact)) onPages++;
      else if (factBacked(searchCorpus, fact)) onSearchOnly++;
      else sentenceUnbacked = true;
    }
    for (const quote of quotesIn(sentence)) {
      const needle = squash(quote);
      if (pageText.includes(needle)) quotesVerified++;
      else if (!searchText.includes(needle) && !userTexts.some(text => squash(text).includes(needle))) { sentenceUnbacked = true; quoteProblems.push(quote.slice(0, 160)); }
    }
    if (sentenceUnbacked) unbacked.push(sentence);
  }
  return {
    facts, onPages, onSearchOnly, quotesVerified,
    unbacked: [...new Set(unbacked)], quoteProblems: [...new Set(quoteProblems)], unreadLinks,
    ok: !unbacked.length && !unreadLinks.length
  };
}

/** Violation codes in the answer-policy format. */
export function sourceViolations(check) {
  return [
    ...check.unbacked.map(sentence => 'UNBACKED_FACT:' + sentence.slice(0, 200)),
    ...check.quoteProblems.map(quote => 'QUOTE_NOT_ON_READ_PAGE:' + quote),
    ...check.unreadLinks.map(link => 'LINK_NOT_READ:' + link.slice(0, 200))
  ];
}

export const UNBACKED_NOTE = '(Uppgifter som inte kunde styrkas på sidorna som lästes i uppdraget är borttagna.)';

/** Remove unbacked sentences and unread links, and say so. Idempotent. */
export function withoutUnbacked(answer, check) {
  let text = String(answer ?? '');
  for (const sentence of check.unbacked) text = text.split(sentence).join('');
  for (const link of check.unreadLinks) text = text.split(link).join('');
  text = text.replace(/\(\s*\)/g, '').replace(/^[ \t]*[-*•][ \t]*$/gm, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/ {2,}/g, ' ').trim();
  if ((check.unbacked.length || check.unreadLinks.length) && !text.includes(UNBACKED_NOTE)) text = (text ? text + '\n\n' : '') + UNBACKED_NOTE;
  return text;
}

/** Owner-facing summary for the done event and Studio. */
export function sourceCheckSummary(check, { pages = 0, searches = 0, corrected = false } = {}) {
  return {
    status: check.ok ? (corrected ? 'corrected' : 'verified') : 'unbacked_removed',
    facts: check.facts, onPages: check.onPages, onSearchOnly: check.onSearchOnly,
    quotesVerified: check.quotesVerified, removed: check.unbacked.length, unreadLinksRemoved: check.unreadLinks.length,
    pagesRead: pages, searches
  };
}
