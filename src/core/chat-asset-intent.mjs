/**
 * Chat → standalone 3D asset intent.
 * Adapted from Neuralwiz/Ninja@74e0d348326542cc99519e1c717c904483ec071c src/chat-asset-intent.mjs.
 * Pure: it classifies the owner's words and never claims that a model was generated.
 * Game, app and image requests stay on their existing routes.
 */

const W = source => new RegExp('(?<![\\p{L}\\p{N}])(?:' + source + ')(?![\\p{L}\\p{N}])', 'iu');
const CREATE = W('skapa|gör|göra|generera|designa|modellera|ta fram|bygg|tillverka|create|make|generate|design|model|craft|build|give me|i want|i need|jag vill ha|jag behöver|ge mig');
const GAME_OBJECT = W('spel(?:et)?|game|app(?:en)?|webbplats|hemsida|sajt|site|website|application|applikation');
const IMAGE_OBJECT = W('bild(?:en|er)?|image|picture|illustration(?:en)?|konceptbild(?:en)?|foto|photo|poster|affisch');
const STOP = W('för|for|till|to|i|in|inside|som|that|which|där|where');
const ASSET_CONTEXT = W('3d|3d-modell\\p{L}*|modell(?:en)?|model|asset(?:s)?|glb|gltf|riggad|rigged|animerad|animated|spelasset\\p{L}*|game asset');
const BOSS = W('boss(?:en|ar)?|slutboss(?:en)?|final boss|end boss|raid boss');
const CREATURE = W('boss(?:en)?|slutboss(?:en)?|monster(?:et)?|varelse(?:n)?|creature|demon(?:en)?|odjur(?:et)?|best(?:en)?|beast|tentakel\\p{L}*|tentacle\\p{L}*|kraken|riddare(?:n)?|knight|skelett(?:et)?|skeleton|vålnad(?:en)?|wraith|spöke(?:t)?|karaktär(?:en)?|character|hjälte(?:n)?|hero|fiende(?:n)?|enemy');
const UNSUPPORTED = [
  ['rymdskepp', W('rymdskepp\\p{L}*|spaceships?|starship|fordon|vehicle|bil(?:en)?|car')],
  ['tileset', W('tileset\\p{L}*|tilemap\\p{L}*|sprite\\p{L}*|pixel ?art')],
  ['effekt', W('explosion(?:en)?|partik\\p{L}*|particles?|vfx')],
  ['vapen', W('vapen(?:et)?|weapon|svärd(?:et)?|sword')],
  ['byggnad', W('byggnad(?:en)?|building|hus(?:et)?|house|slott(?:et)?|castle')]
];

const text = value => String(value || '').normalize('NFC').trim();

function createdObject(value) {
  const match = CREATE.exec(value);
  if (!match) return null;
  const words = value.slice(match.index + match[0].length).split(/\s+/).filter(Boolean);
  const out = [];
  for (const word of words) {
    if (STOP.test(word) && out.length) break;
    out.push(word);
    if (out.length >= 12) break;
  }
  return out.join(' ');
}

export function chatAssetIntent(value, { focus = false } = {}) {
  const v = text(value);
  if (!v || v.length > 1200) return null;
  const object = createdObject(v);
  const asksGame = (object != null && GAME_OBJECT.test(object))
    || (W('bygg\\p{L}*|build\\p{L}*').test(v) && GAME_OBJECT.test(v))
    || W('\\p{L}*spel(?:et)?|\\p{L}*-?game|äventyr\\p{L}*|adventure|plattformsspel').test(object || '');
  if (asksGame) return null;
  if (object != null && IMAGE_OBJECT.test(object.split(/\s+/).slice(0, 4).join(' ')) && !ASSET_CONTEXT.test(v)) return null;

  if (W('spara|save').test(v) && W('bibliotek|library|version|den|modellen|asset').test(v) && focus) return { action: 'save' };
  // A stored model can be used in any named project. Do not require a hardcoded game title.
  const MODEL_REF = W('den|det|modellen|model|asset(?:en)?|glb|bossen|boss|fienden|enemy|honom|henne|it|him|her|the model|the boss');
  if (focus && W('använd(?:a)?|use|lägg in|bind|sätt in|placera|put').test(v) && (MODEL_REF.test(v) || ASSET_CONTEXT.test(v))) {
    return { action: 'use', project: (v.match(/\b(?:i|in|till|into)\s+([A-Za-zÅÄÖåäö0-9][A-Za-zÅÄÖåäö0-9_-]{1,39})/u) || [])[1] || null };
  }
  if (W('jämför|compare').test(v) && focus) return { action: 'compare' };

  const change = W('gör|make|ändra|change|byt|ge|give|lägg till|add|ta bort|remove|större|mindre|bigger|smaller|tyngre|heavier|hotfull|fas|phase|armar|arms|dubbelt|twice');
  const pronoun = W('den|det|honom|henne|bossen|monstret|modellen|varelsen|it|him|her|the boss|the model|the creature');
  const wantsNew = W('ny|nytt|nya|new|another').test(v);
  // An edit of the model already in focus must not become a second create just because the sentence says "modellen".
  if (focus && !asksGame && !wantsNew && change.test(v) && (pronoun.test(v) || /^(?:gör|make|ändra|change|ge|give|lägg|add)\b/iu.test(v))) {
    return { action: 'modify' };
  }

  if (object != null && (CREATURE.test(object) || BOSS.test(object) || ASSET_CONTEXT.test(object))) {
    const unsupported = UNSUPPORTED.find(([, re]) => re.test(object));
    if (unsupported && !CREATURE.test(object) && !BOSS.test(object)) return { action: 'unsupported', subject: unsupported[0] };
    // "i spelet" asks the game builder to place a creature. A named model or GLB stays an asset request.
    const intoGame = W('i spelet|till spelet|i mitt spel|för spelet|in the game|into the game').test(v);
    if (intoGame && !ASSET_CONTEXT.test(v)) return null;
    if (CREATURE.test(v) || BOSS.test(v) || ASSET_CONTEXT.test(v)) return { action: 'create' };
  }
  return null;
}

const FURTHER_WORK = /\b(?:fortsätt(?:a)?|continue|utveckla|develop|förbättra|improve|reparera|repair|fixa|vidare|bygg vidare)\b/i;

/** A pure asset turn can finish locally. Extra development work still belongs to the Operator. */
export function chatAssetMessageContinuesMission(message) {
  return FURTHER_WORK.test(String(message || ''));
}
