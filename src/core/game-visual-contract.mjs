/**
 * Genre-aware visual review criteria for actual game screenshots.
 *
 * Adapted from Neuralwiz/Ninja `src/game-visual-quality.mjs` at
 * `74e0d348326542cc99519e1c717c904483ec071c`. Criteria are a review contract,
 * not runtime proof. Reference images stay empty until licensed files exist.
 */
export const GAME_VISUAL_CONTRACT_SCHEMA = 'nyaninja/game-visual-contract/v1';

const PROFILES = Object.freeze({
  'action-rpg': Object.freeze({
    label: 'Action RPG / dark fantasy',
    criteria: Object.freeze([
      ['world-atmosphere', 'World depth, atmosphere and readable separation between foreground and distance'],
      ['hero-silhouette', 'Hero silhouette, equipment readability and separation from the environment'],
      ['enemy-silhouette', 'Enemy and boss silhouettes remain identifiable during combat'],
      ['combat-feedback', 'Attacks, impacts and hit feedback are visually legible'],
      ['hud-readability', 'Health, inventory and important HUD information remain readable']
    ])
  }),
  'general-game': Object.freeze({
    label: 'General game',
    criteria: Object.freeze([
      ['world-atmosphere', 'Visual style and atmosphere are coherent with the game brief'],
      ['character-readability', 'Player and important characters are visually identifiable'],
      ['gameplay-readability', 'Important gameplay events and actions are visually legible'],
      ['hud-readability', 'Essential interface information is readable']
    ])
  })
});

const normalize = value => String(value || '').normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '');

export function gameVisualContract({ goal = '' } = {}) {
  const text = normalize(goal);
  const profile = /\b(?:diablo|action[ -]?rpg|isometric rpg|dark fantasy|loot[ -]?rpg|arpg)\b/.test(text)
    ? 'action-rpg' : 'general-game';
  const selected = PROFILES[profile];
  return Object.freeze({
    schema: GAME_VISUAL_CONTRACT_SCHEMA,
    profile,
    label: selected.label,
    criteria: Object.freeze(selected.criteria.map(([id, description]) => Object.freeze({ id, description }))),
    referenceImages: Object.freeze([]),
    referenceImageStatus: 'not_available',
    assessment: 'not_run',
    assessmentSemantics: 'model_observation_not_runtime_verification',
    caveat: 'Visual criteria do not prove gameplay. Without inspected screenshots the assessment stays not_run.'
  });
}
