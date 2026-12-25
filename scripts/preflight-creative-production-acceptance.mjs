/**
 * Owner preflight for ordinary-chat creative production acceptance.
 * Reports missing configuration only. Does not spend, deploy or claim visual quality.
 */
const required = [
  ['XAI_API_KEY', 'Ordinary chat, concept images and independent visual assessment'],
  ['FAL_KEY|VOYAGER_API_KEY', 'Hosted neural geometry through Creative Compute Fabric'],
  ['GAME_ASSETS', 'Project asset store for concept images, neural GLBs and Studio delivery']
];

function present(name) {
  if (name.includes('|')) return name.split('|').some(part => present(part));
  const value = process.env[name];
  return typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
}

const missing = required.filter(([name]) => !present(name)).map(([name, purpose]) => ({ name, purpose, status: 'missing' }));
const report = {
  schema: 'nyaninja/creative-production-preflight/v1',
  status: missing.length ? 'needs_human' : 'ready_for_owner_authorization',
  ownerAuthorizationRequired: true,
  unauthorizedSpend: false,
  liveOrdinaryChat: 'not_run',
  neuralGeometry: present('FAL_KEY') || present('VOYAGER_API_KEY') ? 'configured' : 'not_run',
  conceptImages: present('XAI_API_KEY') ? 'configured' : 'not_run',
  independentVisualAssessment: present('XAI_API_KEY') ? 'configured' : 'not_run',
  studioDelivery: 'not_run',
  visualQuality: 'not_run',
  animationQuality: 'not_run',
  missing,
  missions: [
    'Create an original ancient abyssal final boss with a distinctive nonhumanoid anatomy, intricate organic armor, layered cinematic materials and a powerful attack animation.',
    'Preserve its identity, but improve its silhouette, anatomical transitions, material richness and the weight of its attack animation.',
    'Create a second original asset with a fundamentally different morphology, then deliver it through Studio.'
  ],
  notes: [
    'Production Worker secret inventory currently lists XAI_API_KEY. FAL_KEY and VOYAGER_API_KEY remain optional and unlisted until an owner decision.',
    'This candidate is undeployed. Live production chat would exercise main, not this branch.',
    'Do not treat a deterministic Blender fixture as visual-quality evidence.'
  ]
};

console.log(JSON.stringify(report, null, 2));
if (missing.length) process.exitCode = 2;
