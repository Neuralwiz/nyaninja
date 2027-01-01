/**
 * Creative identity and anatomy projection from owner requirements and observed
 * artifact structure. Does not assume humanoid anatomy or named creature recipes.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const CREATIVE_IDENTITY_SCHEMA = 'nyaninja/creative-identity/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const RECIPE_TERMS = /\b(?:default boss|stock dragon|template robot|factory humanoid|creature recipe)\b/i;
const NUMBER_WORDS = Object.freeze({
  one: 1, single: 1, two: 2, pair: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  en: 1, ett: 1, två: 2, tva: 2, tre: 3, fyra: 4, fem: 5, sex: 6,
  sju: 7, åtta: 8, atta: 8, nio: 9, tio: 10
});
const STOP_WORDS = new Set([
  'the', 'and', 'with', 'from', 'that', 'this', 'must', 'stay', 'remain', 'keep',
  'into', 'onto', 'over', 'under', 'above', 'below', 'left', 'right', 'centered',
  'centre', 'center', 'hanging', 'hang', 'offset', 'angled', 'upward', 'downward',
  'farther', 'further', 'than', 'extend', 'slow', 'gentle', 'motion', 'rotation',
  'scanning', 'scan', 'pulsing', 'pulse', 'moving', 'original', 'construct',
  'build', 'create', 'make', 'model', 'asset', 'scene', 'object', 'request',
  'structure', 'structures', 'part', 'parts',
  'och', 'att', 'som', 'för', 'med', 'den', 'det', 'en', 'ett', 'på', 'av',
  'ska', 'skall', 'inte', 'alla', 'fritt', 'faktiskt', 'nedtill', 'delar',
  'fungerar', 'består', 'bestar', 'hänger', 'hanger', 'sitta', 'ihop',
  'leverera', 'hänga', 'hanga', 'rendera', 'bild', 'resultatet', 'verifiera', 'kraven', 'hårda', 'harda',
  'tak', 'minuter', 'total', 'tid', 'modellkostnad', 'usd', 'bygg', 'gå',
  'gar', 'under', 'över', 'nedtill', 'upp', 'ned', 'marken', 'ground',
  'golvet', 'floor', 'modell', 'modellen', '3d', 'strukturellt',
  'delar', 'fungerar', 'funger', 'står', 'star', 'stand', 'stands', 'split', 'splits',
  'reach', 'consist', 'consists', 'hänger', 'hanger', 'resultat', 'resultatet',
  'krav', 'kraven', 'mark', 'trädet', 'act', 'acts', 'freely', 'connected', 'walking', 'gående', 'gaende',
  'render', 'image', 'result', 'verify', 'requirement', 'requirements', 'all', 'crown',
  'interaktiv', 'interactive', 'gånganimation', 'animation', 'animering', '3d-modell',
  'skapa', 'världsklass', 'rendered', 'preview', 'förhandsbild',
  'inspektera', 'inspect', 'granska', 'sig', 'not', 'inte', 'swaying', 'hollow', 'curved', 'mounting',
  'originaldesignat', 'sammanhängande', 'sammanhangande', 'upphängda', 'upphangda', 'tydlig',
  'fantasysilhuett', 'uppfyll', 'uppfylls', 'naturlig', 'avancerat', 'geometriska', 'that',
  'original', 'designed', 'previously', 'unseen', 'create', 'created', 'suspended',
  'eller', 'ell', 'centrerat', 'centrerad', 'mitten', 'mitt', 'tydliga', 'tydligt',
  'bilder', 'bilderna', 'stadigt', 'fritt', 'ihop', 'smälta', 'smalta', 'gotiskt',
  'gothic', 'firmly', 'freely', 'clearly', 'visible', 'stå', 'sta',
  'for', 'its', 'their', 'then', 'only', 'which', 'when', 'while', 'within', 'carrying', 'holding', 'supporting',
  'mysterious', 'deep', 'sea', 'long', 'different', 'direction', 'directions', 'asymmetric', 'alive', 'curl', 'curls', 'curling'
]);
const MATERIAL_WORDS = /^(?:iron|steel|metal|rusted|rust|wood|wooden|glass|obsidian|hide|chitin|cloth|gold|crystal|stone|bone|copper|bronze|organic|translucent|armor|layered|bark|barkmaterial)$/;
const FORM_WORDS = /^(?:triangular|mechanical|organic|translucent|low|inner|dim|uneven|equal|trailing|hinged|articulated|soft|rigid|hard|angled|thin|tunna|tunn|branching|förgrening|forgrening|tapering|spiral|twisted|ribbed)$/;
const RELATION_NOISE = new Set([
  'hanging', 'hang', 'centered', 'centre', 'center', 'offset', 'angled', 'must',
  'stay', 'remain', 'extend', 'four', 'three', 'two', 'five', 'six'
]);
const SPATIAL_WORDS = new Set(['left', 'right', 'above', 'below', 'under', 'over', 'centered', 'hanging', 'offset']);

function tokens(text) {
  return String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
}

function unique(values, max = 16) {
  return [...new Set(values.filter(Boolean))].slice(0, max);
}

const LIMB_WORDS = Object.freeze({
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
});
const LIMB_NOUN = '(?:limbs?|legs?|arms?|tentacles?|wings?|appendages?|stilts?|ben)';

function stemMatch(word, stems) {
  return stems.some(stem => word === stem || word.startsWith(stem));
}

function swedishText(text) {
  return /[åäö]/i.test(String(text ?? '')) || /\b(?:och|ska|ett|inte|hänger|marken)\b/i.test(String(text ?? ''));
}

function singular(noun, swedish = false) {
  const value = String(noun ?? '').toLowerCase();
  if (value.endsWith('ies') && value.length > 4) return value.slice(0, -3) + 'y';
  if (value.endsWith('ses') && value.length > 4) return value.slice(0, -2);
  if (/(?:ches|shes|xes|zes)$/.test(value) && value.length > 4) return value.slice(0, -2);
  if (value.endsWith('s') && !value.endsWith('ss') && value.length > 3) return value.slice(0, -1);
  if (!swedish) return value;
  if (/ben$/.test(value) && value.length > 4) return value;
  if (/(?:arna|erna|orna)$/.test(value) && value.length > 5) return value.replace(/(?:arna|erna|orna)$/, '');
  if (/(?:aren|eren|oren)$/.test(value) && value.length > 6) {
    const plural = value.slice(0, -2);
    return /(?:ar|er|or)$/.test(plural) && plural.length > 4 ? plural.slice(0, -2) : plural;
  }
  if (/(?:ar|er|or)$/.test(value) && value.length > 4) return value.slice(0, -2);
  if (/(?:en|et)$/.test(value) && value.length > 4) return value.slice(0, -2);
  return value;
}

function identityAliases(raw, name) {
  return [...new Set([String(raw ?? '').toLowerCase(), name, singular(raw)].filter(Boolean))];
}

function parseCount(token) {
  if (token == null) return null;
  if (/^\d+$/.test(token)) {
    const value = Number(token);
    return Number.isSafeInteger(value) && value > 0 && value <= 24 ? value : null;
  }
  return NUMBER_WORDS[token] ?? null;
}

function structuralBody(text) {
  const value = String(text ?? '');
  const colon = value.indexOf(':');
  return colon >= 0 ? value.slice(colon + 1) : value;
}

function clauseTokens(clause) {
  return String(clause ?? '').toLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? [];
}

function isPartNoun(word) {
  return Boolean(word) && word.length >= 3 && parseCount(word) == null &&
    !STOP_WORDS.has(word) && !MATERIAL_WORDS.test(word) && !FORM_WORDS.test(word) &&
    !SPATIAL_WORDS.has(word) && !RELATION_NOISE.has(word) && word !== 'a' && word !== 'an' &&
    !/^(?:dark|fantasy|ancient|sacred|brutal|elegant|ritual|wet|dry|slow|gentle)$/.test(word);
}

function extractPartsFromText(text) {
  const swedish = swedishText(text);
  const tokens = String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*|,|;|\./gu) ?? [];
  const parts = [];
  const seen = new Set();
  let pendingCount = null;
  for (let index = 0; index < tokens.length; index += 1) {
    const rawNoun = tokens[index];
    if (rawNoun === ',' || rawNoun === ';' || rawNoun === '.') continue;
    const name = singular(rawNoun, swedish);
    if (!isPartNoun(rawNoun) || !isPartNoun(name) || seen.has(name)) continue;
    const prefix = [];
    for (let cursor = index - 1; cursor >= 0 && prefix.length < 5; cursor -= 1) {
      const previous = tokens[cursor];
      if (previous === ',' || previous === ';' || previous === '.' || previous === 'and') break;
      if (previous === 'a' || previous === 'an' || previous === 'the') {
        prefix.unshift(previous);
        break;
      }
      if (isPartNoun(previous) || isPartNoun(singular(previous))) break;
      prefix.unshift(previous);
    }
    const suffix = [];
    for (let cursor = index + 1; cursor < tokens.length && suffix.length < 5; cursor += 1) {
      const next = tokens[cursor];
      if (next === ',' || next === ';' || next === '.' || next === 'and') break;
      if (isPartNoun(next) || isPartNoun(singular(next))) break;
      suffix.push(next);
    }
    const clauseNouns = [];
    for (let cursor = index; cursor < tokens.length; cursor += 1) {
      const token = tokens[cursor];
      if (token === ',' || token === ';' || token === '.') break;
      if (isPartNoun(token) || isPartNoun(singular(token))) clauseNouns.push(singular(token));
    }
    const nearby = tokens.slice(Math.max(0, index - 3), index);
    const headed = [...prefix, ...nearby].some(word => word === 'a' || word === 'an' || word === 'the' || word === 'en' || word === 'ett' || parseCount(word) != null);
    const plural = (rawNoun.endsWith('s') && !rawNoun.endsWith('ss')) || /(?:ar|er|or|arna|erna|orna)$/.test(rawNoun);
    const definite = /(?:en|et)$/.test(rawNoun) && rawNoun.length > 4;
    let next = index + 1;
    while (next < tokens.length && (MATERIAL_WORDS.test(tokens[next]) || FORM_WORDS.test(tokens[next]))) next += 1;
    const following = tokens[next];
    const adjectiveChain = Boolean(following) && (isPartNoun(following) || isPartNoun(singular(following)));
    if (adjectiveChain && !plural && parseCount(rawNoun) == null) {
      pendingCount = prefix.map(parseCount).find(value => value != null) ?? pendingCount;
      continue;
    }
    if (!headed && !plural && !definite && clauseNouns.at(-1) !== name) continue;
    const explicitCount = prefix.map(parseCount).find(value => value != null) ?? pendingCount;
    pendingCount = null;
    const count = explicitCount ?? (plural ? null : 1);
    const local = [...prefix, rawNoun, ...suffix];
    seen.add(name);
    parts.push(Object.freeze({
      id: name,
      name,
      aliases: Object.freeze(identityAliases(rawNoun, name)),
      count,
      countMode: explicitCount != null ? 'exact' : 'minimum',
      materials: Object.freeze(unique(prefix.filter(word => MATERIAL_WORDS.test(word)), 6)),
      modifiers: Object.freeze(unique(prefix.filter(word => FORM_WORDS.test(word) || SPATIAL_WORDS.has(word)), 8)),
      laterality: local.includes('left') ? 'left' : local.includes('right') ? 'right' : null,
      elevation: local.includes('above') || local.includes('over') || local.includes('upward')
        ? 'above'
        : local.includes('below') || local.includes('under') || local.includes('hanging')
          ? 'below'
          : local.includes('centered') || local.includes('center') || local.includes('centre')
            ? 'centered'
            : null,
      articulated: local.some(word => /^(?:hinged|articulated|joint|rigged)$/.test(word)),
      source: local.join(' ').slice(0, 160)
    }));
  }
  return parts;
}

function unresolvedClauses(text, parts, constraints) {
  const clauses = String(text ?? '').split(/[.;:\n]+/).map(item => item.trim()).filter(item => item.length >= 8);
  const known = new Set([
    ...parts.map(part => part.name),
    ...constraints.flatMap(item => [item.subject, item.object].filter(Boolean))
  ]);
  return clauses.filter(clause => {
    const words = clause.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
    const content = words.filter(word => isPartNoun(word) || parseCount(word) != null);
    if (!content.length) return false;
    const swedish = swedishText(text);
    return !content.some(word => known.has(singular(word, swedish)) || known.has(word));
  }).slice(0, 12);
}

function extractConstraints(text, parts) {
  const constraints = [];
  const names = parts.map(part => part.name);
  const swedish = swedishText(text);
  const named = name => names.find(item => item === singular(name, swedish) || item === name) ?? singular(name, swedish);
  const patterns = [
    {
      re: /\b(?:the\s+)?([\p{L}][\p{L}-]{2,}s?)\s+(?:must\s+)?(?:stay|remain|hang|be|sit|hänger|hanger|sitta)\s+(?:fritt\s+)?(?:i\s+[\p{L}\s]{0,40})?(above|below|under|over|över|under)\s+(?:the\s+)?([\p{L}][\p{L}-]{2,}s?)\b/giu,
      kind: 'elevation'
    },
    {
      re: /\b([\p{L}][\p{L}-]{2,})\s+(above|below|under|over|över)\s+(?:the\s+)?([\p{L}][\p{L}-]{2,})\b/giu,
      kind: 'elevation'
    },
    {
      re: /\b([\p{L}][\p{L}-]{2,})\s+(?:that\s+|som\s+)?(?:ska|must|skall)?\s*(?:faktiskt\s+)?(?:nå|na|reach|touch)\s+(?:the\s+)?(marken|ground|golvet|floor)\b/giu,
      kind: 'ground_contact'
    },
    {
      re: /\b((?:four|three|two|fyra|tre|två|tva)\s+)?([\p{L}][\p{L}-]{2,})\s+(?:that\s+)?must\s+reach\s+(?:the\s+)?ground\b/giu,
      kind: 'ground_contact'
    },
    {
      re: /\b((?!och\b|and\b)[\p{L}][\p{L}-]{2,})\s+(?:står|star|stand|stands)\s+(?:på|on)\s+(?:the\s+)?(marken|ground|golvet|floor)\b/giu,
      kind: 'ground_contact'
    },
    {
      re: /\b((?:four|three|two|fyra|tre|två|tva)\s+)?([\p{L}][\p{L}-]{2,})\s+(?:ska\s+|must\s+|skall\s+)?(?:stå|sta|stand|stands)\s+(?:stadigt\s+|firmly\s+)?(?:på|on)\s+(?:the\s+)?(marken|ground|golvet|floor)\b/giu,
      kind: 'ground_contact'
    },
    {
      re: /\b([\p{L}][\p{L}-]{2,}s?)\s+(?:hänger|hanger|hang|hanging)\s+(?:fritt\s+|freely\s+)?(?:i|on|from|på)\s+(?:tunna\s+|thin\s+)?([\p{L}][\p{L}-]{2,}s?)\s+(?:under|below|från|from)\s+(?:the\s+)?([\p{L}][\p{L}-]{2,}s?)\b/giu,
      kind: 'suspended'
    },
    {
      re: /\b([\p{L}][\p{L}-]{2,}s?)\s+(?:upphängda|upphangda|suspended|hanging)\s+(?:i|on|from|på)\s+(?:tunna\s+|thin\s+)?([\p{L}][\p{L}-]{2,}s?)\b/giu,
      kind: 'suspended'
    },
    {
      re: /\b(?:(?:two|three|four|två|tva|tre|fyra)\s+)?(?:hängande|hangande|hanging|suspended)\s+([\p{L}][\p{L}-]{2,}s?)\s+(?:i|on|from|på)\s+(?:tunna\s+|thin\s+)?([\p{L}][\p{L}-]{2,}s?)\b/giu,
      kind: 'suspended'
    },
    {
      re: /\b([\p{L}][\p{L}-]{2,})\s+(?:får inte|far inte|must not|ska inte)\s+(?:gå in i|ga in i|skära in i|skara in i|intersect|penetrate|overlap)\s+(?:the\s+)?([\p{L}][\p{L}-]{2,})\b/giu,
      kind: 'non_penetration'
    },
    {
      re: /\b(?:hänga|hanga|hang|hanging)\s+(?:fritt|freely)\s+(?:utan att\s+)?(?:skära in i|skara in i|gå in i|ga in i|intersect(?:ing)?)\s+(?:the\s+)?([\p{L}][\p{L}-]{2,})\b/giu,
      kind: 'non_penetration'
    },
    {
      re: /\b([\p{L}][\p{L}-]{2,})\s+(?:must|should|shall|ska|skall)\s+(?:be\s+|stay\s+|remain\s+|vara\s+)?(?:connected|attached|joined|ansluten|kopplad|fäst|fast)\s+(?:to|with|till|med)\s+(?:the\s+|a\s+|an\s+)?([\p{L}][\p{L}-]{2,})\b/giu,
      kind: 'connected_pair'
    },
    {
      re: /\b(?:alla delar ska sitta ihop|all parts must (?:stay |be )?connected|structurally connected|must stay connected(?: to)?|ska sitta ihop(?: med)?|smälta ihop|smalta ihop|sammanhängande|sammanhangande)\b/giu,
      kind: 'connected'
    },
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+centered\s+(above|below|under|over)\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'elevation'
    },
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+hanging\s+(above|below|under|over)\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'elevation'
    },
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+must\s+extend\s+(?:farther|further)\s+than\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'extent'
    }
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern.re)) {
      if (pattern.kind === 'ground_contact') {
        const subject = singular(match[2] && !/^(?:ground|marken|golvet|floor)$/i.test(match[2]) ? match[2] : match[1], swedishText(text));
        if (!subject || subject === 'that' || subject === 'som' || subject === 'ground' || subject === 'marken') continue;
        constraints.push(Object.freeze({
          kind: 'ground_contact',
          subject,
          relation: 'touches',
          object: 'ground'
        }));
        continue;
      }
      if (pattern.kind === 'suspended') {
        const subject = named(match[1]);
        const via = named(match[2]);
        const object = match[3] ? named(match[3]) : (parts.find(part => part.name !== subject && part.name !== via)?.name ?? 'body');
        if (!isPartNoun(subject) || !isPartNoun(via) || !object) continue;
        constraints.push(Object.freeze({
          kind: 'suspended',
          subject,
          relation: 'hangs_from',
          object,
          via
        }));
        constraints.push(Object.freeze({
          kind: 'connected',
          subject,
          relation: 'connected',
          object: via
        }));
        constraints.push(Object.freeze({
          kind: 'connected',
          subject: via,
          relation: 'connected',
          object
        }));
        constraints.push(Object.freeze({
          kind: 'elevation',
          subject,
          relation: 'below',
          object
        }));
        constraints.push(Object.freeze({
          kind: 'non_penetration',
          subject,
          relation: 'separated_from',
          object
        }));
        continue;
      }
      if (pattern.kind === 'non_penetration') {
        const subject = singular(match[1], swedishText(text));
        const object = match[2] ? singular(match[2], swedishText(text)) : null;
        if (!subject || !object) continue;
        constraints.push(Object.freeze({
          kind: 'non_penetration',
          subject,
          relation: 'separated_from',
          object
        }));
        continue;
      }
      if (pattern.kind === 'connected_pair') {
        const subject = named(match[1]);
        const object = named(match[2]);
        if (!isPartNoun(subject) || !isPartNoun(object) || subject === object) continue;
        constraints.push(Object.freeze({ kind: 'connected', subject, relation: 'connected', object }));
        continue;
      }
      if (pattern.kind === 'connected') {
        constraints.push(Object.freeze({
          kind: 'connected',
          subject: parts[0]?.name ?? 'assembly',
          relation: 'connected',
          object: null
        }));
        continue;
      }
      if (pattern.kind === 'extent') {
        const subject = named(match[1]);
        const object = named(match[2]);
        if (!isPartNoun(subject) || !isPartNoun(object)) continue;
        constraints.push(Object.freeze({
          kind: 'extent',
          subject,
          relation: 'farther_than',
          object
        }));
        continue;
      }
      const subject = named(match[1]);
      const object = named(match[3]);
      if (!isPartNoun(subject) || !isPartNoun(object)) continue;
      const relation = match[2] === 'over' || match[2] === 'över' ? 'above' : match[2] === 'under' ? 'below' : match[2];
      constraints.push(Object.freeze({
        kind: 'elevation',
        subject,
        relation,
        object
      }));
    }
  }
  for (const part of parts) {
    if (part.laterality) {
      constraints.push(Object.freeze({
        kind: 'laterality',
        subject: part.name,
        relation: part.laterality,
        object: null
      }));
    }
  }
  const seen = new Set();
  return constraints.filter(item => {
    const key = [item.kind, item.subject, item.relation, item.object].join(':');
    if (seen.has(key)) return false;
    seen.add(key);
    return Boolean(item.subject);
  }).slice(0, 16);
}

function extractStationary(text) {
  const swedish = swedishText(text);
  const found = [];
  const patterns = [
    /\b(?:the\s+)?([a-z][a-z-]{2,})\s+(?:must\s+)?(?:remain|stays?|remains)\s+(?:stationary|still|fixed)\b/gi,
    /\b(?:keep|keeping)\s+(?:the\s+)?([a-z][a-z-]{2,})\s+(?:stationary|still|fixed)\b/gi,
    /\b([a-zåäö][a-zåäö-]{2,})\s+(?:ska|skall)\s+(?:stå|sta)\s+still\b/gi,
    /\b([a-zåäö][a-zåäö-]{2,})\s+(?:förblir|forblir)\s+stilla\b/gi
  ];
  for (const pattern of patterns) {
    for (const match of String(text ?? '').matchAll(pattern)) {
      const name = singular(match[1], swedish);
      if (name && !STOP_WORDS.has(name)) found.push(name);
    }
  }
  return unique(found, 12);
}

function normalizeStructuredRequirements(input) {
  const sourceText = String(input.sourceText ?? input.requirements ?? '').slice(0, 4000);
  const derived = sourceText ? deriveStructuralRequirements(sourceText) : null;
  const parts = (Array.isArray(input.parts) ? input.parts : []).slice(0, 16).map(part => {
    const name = singular(part?.name ?? part?.id ?? '');
    const count = Number.isSafeInteger(part?.count) ? part.count : null;
    return Object.freeze({
      id: String(part?.id ?? name),
      name,
      aliases: Object.freeze([...(Array.isArray(part?.aliases) ? part.aliases : []), name].map(item => String(item).toLowerCase()).filter(Boolean)),
      count,
      countMode: part?.countMode === 'exact' || count != null ? 'exact' : 'minimum',
      materials: Object.freeze(Array.isArray(part?.materials) ? part.materials.slice(0, 6) : []),
      modifiers: Object.freeze(Array.isArray(part?.modifiers) ? part.modifiers.slice(0, 8) : []),
      laterality: part?.laterality ?? null,
      elevation: part?.elevation ?? null,
      articulated: part?.articulated === true,
      source: String(part?.source ?? 'structured').slice(0, 160)
    });
  }).filter(part => part.name);
  const constraints = (Array.isArray(input.constraints) ? input.constraints : []).slice(0, 16).map(item => Object.freeze({
    kind: String(item?.kind ?? 'unknown'),
    subject: item?.subject ? singular(item.subject) : null,
    relation: item?.relation ?? null,
    ...(item?.via ? { via: singular(item.via) } : {}),
    object: item?.object ? singular(item.object) : null
  }));
  const unresolved = [
    ...(Array.isArray(input.unresolved) ? input.unresolved : []),
    ...(derived?.unresolved ?? [])
  ].map(item => String(item).slice(0, 240)).filter(Boolean).slice(0, 12);
  return Object.freeze({
    schema: 'nyaninja/creative-structural-requirements/v1',
    source: 'structured_requirements',
    assumedHumanoid: false,
    recipeUsed: false,
    parts: Object.freeze(parts.length ? parts : (derived?.parts ?? [])),
    relationships: Object.freeze(constraints.filter(item => item.object)),
    constraints: Object.freeze(constraints.length ? constraints : (derived?.constraints ?? [])),
    unresolved: Object.freeze(unresolved),
    symmetry: derived?.symmetry ?? Object.freeze({ asymmetric: false, symmetric: false, radial: false, equalParts: Object.freeze([]) }),
    articulations: Object.freeze(Array.isArray(input.articulations) ? input.articulations.slice(0, 12) : (derived?.articulations ?? [])),
    motions: Object.freeze(Array.isArray(input.motions) ? input.motions.slice(0, 8) : (derived?.motions ?? [])),
    materials: Object.freeze(unique(parts.flatMap(part => part.materials), 16)),
    stationary: Object.freeze(unique([
      ...(Array.isArray(input.stationary) ? input.stationary : []),
      ...(derived?.stationary ?? [])
    ].map(item => singular(item, swedishText(sourceText))).filter(Boolean), 12))
  });
}

/** Follow-up turns refine the owner's brief; only explicit additions extend its requirements. */
export function composeConstructionRequirements(ownerGoal = '', message = '') {
  const goal = typeof ownerGoal === 'string' ? ownerGoal.trim() : '';
  const turn = typeof message === 'string' ? message.trim() : '';
  if (!goal || goal === turn) return goal || turn;
  const followUp = deriveStructuralRequirements(turn);
  const adds = /\b(?:add|include|also|lägg till|lagg till|även|också)\b/i.test(turn) ||
    followUp.constraints.length > 0 ||
    (followUp.parts.length > 0 && deriveStructuralRequirements(goal).parts.length === 0);
  return adds ? goal + '\n' + turn : goal;
}

const METHOD_TERMS = /\b(?:algorithms?|algorithmic|methods?|parameters?|optimi[sz]e|optimi[sz]ation|simulat(?:e|ion)|algoritm\w*|metod\w*|parametr\w*|optimer\w*|simuler\w*)\b/i;
const CONSTRUCTION_LEAD = /\b(?:build|create|construct|make|generate|model|bygg|skapa|konstruera|modellera)\b/i;
const STRUCTURAL_CLAUSE = /\b(?:must\s+(?:be\s+)?(?:connected|attached|reach|touch|not)|ska\s+(?:vara\s+)?(?:ansluten|kopplad|nå|na)|connected\s+to|attached\s+to|intersect|skära in)\b/i;

/** Separate instructions about computation from the description of the physical construction. */
function splitMethodInstructions(text) {
  const kept = [];
  const method = [];
  for (const sentence of text.split(/(?<=[.!?;\n])/)) {
    if (!METHOD_TERMS.test(sentence)) { kept.push(sentence); continue; }
    const lead = sentence.search(METHOD_TERMS);
    const head = sentence.slice(0, lead);
    if (CONSTRUCTION_LEAD.test(head)) {
      // Keep the construction and drop the trailing clause that names the method.
      const introducers = [...head.matchAll(/\b(?:using|with|via|by|through|from|and|then|använd|med|genom|och)\s+/giu)];
      const last = introducers.at(-1);
      const between = last ? head.slice(last.index + last[0].length).trim().split(/\s+/).filter(Boolean) : [];
      const cut = last && between.length <= 4 && between.every(word => /^[\p{L}-]+$/u.test(word) && parseCount(word.toLowerCase()) == null) ? last.index : -1;
      if (cut > 0) {
        const tail = sentence.slice(cut);
        const structural = tail.search(STRUCTURAL_CLAUSE);
        if (structural >= 0) {
          const before = tail.slice(0, structural);
          const breaks = [...before.matchAll(/(?:,\s*(?:and|but|then|och|men)?\s*|\s(?:and|but|then|och|men)\s+)/giu)];
          const resume = breaks.at(-1);
          if (!resume) { kept.push(sentence); continue; }
          kept.push(head.slice(0, cut).trimEnd() + '. ' + tail.slice(resume.index + resume[0].length));
          method.push(tail.slice(0, resume.index).trim());
          continue;
        }
        kept.push(head.slice(0, cut).trimEnd() + '.');
        method.push(tail.trim());
        continue;
      }
      kept.push(sentence);
      continue;
    }
    if (STRUCTURAL_CLAUSE.test(sentence)) { kept.push(sentence); continue; }
    const later = sentence.slice(lead).search(/\b(?:to|and|then|för att|och)\s+(?:build|create|construct|make|generate|model|bygg|skapa|konstruera|modellera)\b/i);
    if (later >= 0) {
      const tail = sentence.slice(lead + later).replace(/^\S+\s+(?:att\s+)?/, '');
      method.push(sentence.slice(0, lead + later).trim());
      kept.push(tail);
      continue;
    }
    method.push(sentence.trim());
  }
  return { text: method.length ? kept.join('') : text, method: method.filter(Boolean).slice(0, 6).map(item => item.slice(0, 240)) };
}

export function deriveStructuralRequirements(requirements = '') {
  if (requirements && typeof requirements === 'object' && !Array.isArray(requirements)) {
    return normalizeStructuredRequirements(requirements);
  }
  // The authoring tool is not a part of the construction.
  const original = String(requirements ?? '').slice(0, 4000).replace(/\b(?:in|with|using|via|i|med)\s+blender\b/gi, ' ');
  const split = splitMethodInstructions(original);
  const text = split.text;
  const body = structuralBody(text);
  const prefix = body === text ? '' : text.slice(0, text.length - body.length);
  const bodyParts = extractPartsFromText(body);
  // A name before the colon is the assembly. When the body already names the
  // meshes, that assembly name is not itself a required part.
  const prefixParts = bodyParts.length > 0
    ? []
    : extractPartsFromText(prefix).filter((part, _index, rows) => part.countMode === 'exact' || (rows.at(-1) === part && /\b(?:a|an|the|en|ett)\b/.test(part.source)));
  const extractedRaw = [
    ...prefixParts,
    ...bodyParts
  ].filter((part, index, rows) => rows.findIndex(item => item.name === part.name) === index);
  const extracted = extractedRaw.filter(part => !extractedRaw.some(other =>
    other.name !== part.name && other.name.length >= part.name.length + 1 &&
    (other.name.endsWith(part.name) || other.name.startsWith(part.name) || part.name.startsWith(other.name))
  ));
  const constraints = extractConstraints(text.toLowerCase(), extracted);
  if (/\b(?:walk|walking|gående|gaende)\b/i.test(text) ||
      /\b(?:marken|ground|golvet|floor)\b/i.test(text)) {
    for (const part of extracted) {
      if (/(?:leg|limb|root|rot|stilt|support|ben|rotben|pelare|pillar|column|post)/i.test(part.name) &&
          !constraints.some(item => item.kind === 'ground_contact' && item.subject === part.name)) {
        constraints.push(Object.freeze({
          kind: 'ground_contact',
          subject: part.name,
          relation: 'touches',
          object: 'ground'
        }));
      }
    }
  }
  if (/\b(?:hängande|hangande|hanging|suspended|upphängda|upphangda)\b/i.test(text)) {
    const connectors = extracted.filter(part => /(?:chain|kedj|cable)/i.test(part.name));
    const payloads = extracted.filter(part => !/(?:chain|kedj|cable|valv|vault|arch|pelare|pillar)/i.test(part.name));
    for (const payload of payloads) {
      if (constraints.some(item => item.kind === 'suspended' && item.subject === payload.name)) continue;
      if (!/(?:kar|censer|lantern|lykt|payload|lampa|lamp)/i.test(payload.name) &&
          !/\b(?:hängande|hangande|hanging)\b/i.test(payload.source ?? '')) continue;
      const via = connectors[0]?.name;
      const object = extracted.find(part => /(?:valv|vault|arch|body|deck|branch|gren)/i.test(part.name))?.name;
      if (!via || !object) continue;
      constraints.push(Object.freeze({
        kind: 'suspended',
        subject: payload.name,
        relation: 'hangs_from',
        object,
        via
      }));
    }
  }
  const canonicalPartName = name => {
    if (!name || name === 'ground') return name;
    const exact = extracted.find(part => part.name === name);
    if (exact) return exact.name;
    const compound = extracted.find(part =>
      part.name.length >= name.length + 1 &&
      (part.name.endsWith(name) || part.name.startsWith(name) || name.startsWith(part.name))
    );
    return compound?.name ?? name;
  };
  for (let index = 0; index < constraints.length; index += 1) {
    const constraint = constraints[index];
    constraints[index] = Object.freeze({
      ...constraint,
      subject: canonicalPartName(constraint.subject),
      object: constraint.object == null ? constraint.object : canonicalPartName(constraint.object),
      ...(constraint.via ? { via: canonicalPartName(constraint.via) } : {})
    });
  }
  const parts = [...extracted];
  const seen = new Set(parts.map(part => part.name));
  const containedByExisting = name => parts.some(part =>
    part.name !== name && part.name.length >= name.length + 1 &&
    (part.name.endsWith(name) || part.name.startsWith(name) || name.startsWith(part.name))
  );
  for (const constraint of constraints) {
    for (const name of [constraint.subject, constraint.object, constraint.via]) {
      if (!name || name === 'ground' || seen.has(name) || !isPartNoun(name) || containedByExisting(name)) continue;
      seen.add(name);
      parts.push(Object.freeze({
        id: name,
        name,
        count: 1,
        countMode: 'minimum',
        aliases: Object.freeze([name]),
        materials: Object.freeze([]),
        modifiers: Object.freeze([]),
        laterality: null,
        elevation: constraint.subject === name ? constraint.relation : null,
        articulated: false,
        source: 'constraint'
      }));
    }
  }
  const asymmetric = /\basymmetr/i.test(text) || parts.some(part => part.modifiers.includes('uneven')) ||
    new Set(parts.map(part => part.laterality).filter(Boolean)).size > 1;
  const radial = /\bradial/i.test(text);
  const symmetric = !asymmetric && (radial || /\bsymmetr/i.test(text) || parts.some(part => part.modifiers.includes('equal')));
  const articulations = unique([
    ...parts.filter(part => part.articulated).map(part => part.name),
    ...(/\bhinged\b/i.test(text) ? parts.filter(part => /\bhinged\b/i.test(part.source)).map(part => part.name) : [])
  ], 12);
  const motions = [];
  const motionMatch = text.match(/\b(?:slow|gentle)?\s*([a-z]+(?:ing)?)\s+(?:motion|rotation)\s+of\s+(?:the\s+)?(?:[a-z][a-z-]{2,}\s+)?([a-z][a-z-]{2,}s?)\b/i)
    || text.match(/\b([a-z]+ing)\s+motion\s+of\s+(?:the\s+)?(?:[a-z][a-z-]{2,}\s+)?([a-z][a-z-]{2,}s?)\b/i);
  if (motionMatch) {
    motions.push(Object.freeze({
      kind: String(motionMatch[1]).toLowerCase(),
      subject: singular(motionMatch[2], swedishText(text))
    }));
  } else if (/\b(?:motion|move|moving|walk|walking|gående|gaende|scan(?:ning)?|puls(?:e|ing)|rotat(?:e|ion)|sway)\b/i.test(original)) {
    motions.push(Object.freeze({
      kind: 'requested_motion',
      subject: articulations[0] ?? parts[0]?.name ?? null
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/creative-structural-requirements/v1',
    source: 'owner_requirements',
    assumedHumanoid: false,
    recipeUsed: false,
    parts: Object.freeze(parts.slice(0, 16)),
    relationships: Object.freeze(constraints.filter(item => item.object).slice(0, 16)),
    constraints: Object.freeze(constraints),
    unresolved: Object.freeze(unresolvedClauses(text, parts, constraints).filter(clause => {
      const colon = text.indexOf(':');
      return colon < 0 || clause !== text.slice(0, colon).trim();
    })),
    subjectLabel: text.includes(':') ? text.slice(0, text.indexOf(':')).trim().slice(0, 160) : null,
    symmetry: Object.freeze({
      asymmetric,
      symmetric,
      radial,
      equalParts: Object.freeze(parts.filter(part => /\bequal\b/.test(part.source) && (part.count == null || part.count > 1)).map(part => part.name))
    }),
    articulations: Object.freeze(articulations),
    motions: Object.freeze(motions.slice(0, 8)),
    materials: Object.freeze(unique(parts.flatMap(part => part.materials), 16)),
    stationary: Object.freeze(extractStationary(text)),
    ...(split.method.length ? { methodInstructions: Object.freeze(split.method) } : {})
  });
}

export function deriveCreativeRequirements(requirements = '') {
  const text = String(requirements ?? '').slice(0, 4000);
  const words = tokens(text);
  const askedLimbs = text.match(new RegExp('\\b(\\d+)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}' + LIMB_NOUN + '\\b', 'iu'))
    || text.match(new RegExp('\\b(two|three|four|five|six|seven|eight|nine|ten)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}' + LIMB_NOUN + '\\b', 'iu'));
  const limbCount = askedLimbs
    ? (Number(askedLimbs[1]) || LIMB_WORDS[String(askedLimbs[1]).toLowerCase()] || null)
    : null;
  const structural = deriveStructuralRequirements(text);
  return Object.freeze({
    schema: 'nyaninja/creative-requirements/v1',
    source: 'owner_requirements',
    original: text.length > 0,
    assumedHumanoid: false,
    recipeRejected: RECIPE_TERMS.test(text),
    requested: Object.freeze({
      silhouette: unique(words.filter(word => stemMatch(word, ['silhouett', 'profile', 'outline', 'shape', 'mass']))),
      mood: unique(words.filter(word => stemMatch(word, ['dark', 'fantasy', 'ancient', 'sacred', 'brutal', 'elegant', 'ritual', 'abyss']))),
      materials: unique([
        ...words.filter(word => stemMatch(word, ['metal', 'bone', 'stone', 'hide', 'chitin', 'cloth', 'obsidian', 'gold', 'rust', 'crystal', 'armor', 'organic', 'layer', 'iron', 'steel', 'wood', 'glass', 'translucent', 'bark'])),
        ...structural.materials
      ]),
      motion: unique(words.filter(word => stemMatch(word, ['walk', 'crawl', 'slither', 'fly', 'hover', 'strike', 'idle', 'attack', 'swim', 'weight', 'scan', 'sway', 'motion', 'move', 'pulse', 'rotation']))),
      anatomy: unique(words.filter(word => stemMatch(word, ['anatom', 'limb', 'appendage', 'nonhuman', 'morpholog', 'joint', 'transition', 'stilt']))),
      articulation: unique(words.filter(word => /^(?:rig|rigged|rigging|articul\w*|joints?|weights?|deform\w*|hinge|hinged)$/i.test(word))),
      production: unique(words.filter(word => stemMatch(word, ['cinematic', 'layer', 'material', 'uv', 'topology', 'studio', 'interactive']))),
      limbCount
    }),
    structural,
    identityHints: Object.freeze(unique(words, 24))
  });
}

export function requiresNeuralCreativeProduction(requirements = '') {
  const text = String(requirements ?? '');
  const originalAsset = /\b(?:original|distinctive|cinematic)\b/i.test(text);
  const organicForm = /\b(?:organic|anatomy|creature|boss|slutboss|organism|morphology|nonhumanoid|character|sculpt)\b/i.test(text);
  const neuralForm = /\b(?:organic|creature|boss|slutboss|organism|morphology|nonhumanoid|sculpt)\b/i.test(text);
  const production = /\b(?:material|armor|animation|attack|rig|silhouette|layered)\b/i.test(text);
  return neuralForm || (originalAsset && organicForm) || (organicForm && production);
}

export function projectCreativeProductionIntent({
  requirements = '',
  dna = null
} = {}) {
  const derived = deriveCreativeRequirements(requirements);
  const prior = isRecord(dna) && dna.schema === 'nyaninja.asset-dna/v1' ? dna : null;
  return Object.freeze({
    schema: 'nyaninja/creative-production-intent/v1',
    source: 'mission_requirements',
    authority: 'mission_requirements',
    assetDnaBound: Boolean(prior),
    assumedHumanoid: false,
    recipeUsed: false,
    neuralRequired: requiresNeuralCreativeProduction(requirements),
    concepts: Object.freeze({
      original: derived.original,
      views: Object.freeze(['front', 'side', 'three-quarter'])
    }),
    anatomy: derived.requested.anatomy,
    silhouette: derived.requested.silhouette,
    materials: derived.requested.materials,
    articulation: derived.requested.articulation,
    motion: derived.requested.motion,
    structural: derived.structural,
    production: derived.requested.production,
    preserve: prior ? Object.freeze({
      assetId: prior.revision?.assetId ?? null,
      glbSha256: prior.revision?.glbSha256 ?? null,
      joints: Object.freeze((prior.joints ?? []).map(item => item.name).slice(0, 32)),
      clips: Object.freeze((prior.clips ?? []).map(item => item.name).slice(0, 16)),
      materials: Object.freeze((prior.materials ?? []).map(item => item.name).slice(0, 16))
    }) : null,
    identityHints: derived.identityHints
  });
}

export function deriveCreativeIdentity({
  requirements = '',
  observation = null,
  artifact = null,
  references = []
} = {}) {
  const derived = deriveCreativeRequirements(requirements);
  const objects = Array.isArray(observation?.objects) ? observation.objects : [];
  const meshes = objects.filter(item => item?.type === 'MESH');
  const armatures = objects.filter(item => item?.type === 'ARMATURE');
  const bones = armatures.flatMap(item => Array.isArray(item.bones) ? item.bones : []);
  const materials = unique(meshes.flatMap(item => Array.isArray(item.materials) ? item.materials : []), 32);
  const bounds = isRecord(observation?.bounds) ? observation.bounds : null;
  const joints = Array.isArray(artifact?.joints) ? artifact.joints : bones.map(bone => bone.name);
  const body = {
    schema: CREATIVE_IDENTITY_SCHEMA,
    requirements: derived,
    silhouette: {
      source: bounds ? 'observed_bounds' : 'unobserved',
      bounds: bounds,
      meshCount: meshes.length,
      occupancyHint: typeof observation?.silhouetteOccupancy === 'number' ? observation.silhouetteOccupancy : null
    },
    proportions: bounds ? {
      width: bounds.width ?? null,
      depth: bounds.depth ?? null,
      height: bounds.height ?? null
    } : null,
    anatomy: {
      assumedHumanoid: false,
      meshRegions: meshes.map(item => item.name).slice(0, 32),
      structuralRelationships: bones.slice(0, 96).map(bone => ({
        name: bone.name,
        parent: bone.parent ?? null
      })),
      observedLimbLikeBones: bones.filter(bone => bone.parent).length
    },
    surfaceHierarchy: {
      modifiers: unique(meshes.flatMap(item => Array.isArray(item.modifiers) ? item.modifiers : []), 24),
      uvLayers: unique(meshes.flatMap(item => Array.isArray(item.uvLayers) ? item.uvLayers : []), 16)
    },
    materialRegions: materials,
    articulation: {
      armatureCount: armatures.length,
      joints: joints.slice(0, 96),
      constraints: Array.isArray(observation?.constraints) ? observation.constraints.slice(0, 32) : []
    },
    movement: {
      clips: Array.isArray(observation?.actions) ? observation.actions.map(item => item.name).slice(0, 16) : [],
      requested: derived.requested.motion
    },
    creativeIdentity: {
      original: derived.original && derived.recipeRejected !== true,
      hints: derived.identityHints,
      recipeUsed: false
    },
    referenceProvenance: (Array.isArray(references) ? references : []).slice(0, 8).map(item => ({
      assetId: typeof item?.assetId === 'string' ? item.assetId : null,
      sha256: typeof item?.sha256 === 'string' ? item.sha256 : null
    })),
    visualQuality: 'not_run'
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function extendAssetDnaWithCreativeIdentity(dna, identity) {
  if (!isRecord(dna) || dna.schema !== 'nyaninja.asset-dna/v1') throw new Error('ASSET_DNA_INVALID');
  if (!isRecord(identity) || identity.schema !== CREATIVE_IDENTITY_SCHEMA) throw new Error('CREATIVE_IDENTITY_INVALID');
  return Object.freeze({
    ...dna,
    creative: identity,
    verification: Object.freeze({
      ...(dna.verification ?? {}),
      runtime: dna.verification?.runtime ?? 'not_run',
      visual: 'not_run'
    })
  });
}
