/**
 * Classify the verification a change needs from the files it actually touches.
 * Required release gates stay fail-closed. Expensive browser, game and container
 * proofs run only when their contract changed.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const VERIFICATION_SCOPE_SCHEMA = 'nyaninja/verification-scope/v1';

const DOCUMENTATION = file =>
  file === 'README.md' || file === 'AGENTS.md' || file.startsWith('docs/') || file.endsWith('.md');

const matches = (file, patterns) => patterns.some(pattern => pattern.test(file));

const CONTAINER = [
  /^container\//,
  /^scripts\/container-image-pin\.mjs$/,
  /^\.github\/workflows\/ci\.yml$/
];

const WRANGLER = [
  /^src\//,
  /^demo\/studio\//,
  /^scripts\//,
  /^wrangler\.jsonc$/,
  /^package(-lock)?\.json$/,
  /^\.github\/workflows\/ci\.yml$/
];

const STUDIO = [
  /^demo\/studio\//,
  /^src\/core\/web-design-audit\.mjs$/,
  /^src\/core\/xai-credits\.mjs$/,
  /^src\/runner\/chat-run-host\.mjs$/,
  /^src\/runner\/chat-activity-projection\.mjs$/,
  /^src\/runner\/chat-runtime\.mjs$/,
  /^src\/core\/chat-live-run\.mjs$/,
  /^src\/core\/chat-mission-recovery\.mjs$/,
  /^src\/core\/mission-replay-projection\.mjs$/,
  /^scripts\/run-studio-/,
  /^\.github\/workflows\/studio-reliability-proof\.yml$/
];

const WEB_AGENT = [
  /^src\/adapters\/browser\//,
  /^src\/runner\/browser-handoff-target\.mjs$/,
  /^src\/runner\/nyaninja-execution-agent\.mjs$/,
  /^src\/core\/chat-experience\.mjs$/,
  /^scripts\/run-web-agent-proof\.mjs$/,
  /^scripts\/run-web-observe-repair-proof\.mjs$/,
  /^scripts\/run-computer-intelligence-proof\.mjs$/,
  /^scripts\/run-product-reality-loop-proof\.mjs$/,
  /^scripts\/run-adaptive-product-intelligence-proof\.mjs$/,
  /^src\/reality\/product-reality-loop\.mjs$/,
  /^src\/reality\/adaptive-product-intelligence\.mjs$/,
  /^fixtures\/web-agent\//,
  /^fixtures\/web-observe-repair\//,
  /^fixtures\/computer-intelligence\//,
  /^fixtures\/product-reality-loop\//,
  /^fixtures\/adaptive-product-intelligence\//,
  /^test\/product-reality-loop\.test\.mjs$/,
  /^test\/adaptive-product-intelligence\.test\.mjs$/,
  /^test\/web-agent\.test\.mjs$/,
  /^test\/browser-observation-chain\.test\.mjs$/,
  /^test\/computer-intelligence-core\.test\.mjs$/,
  /^src\/core\/computer-working-set\.mjs$/,
  /^src\/core\/investigation-target\.mjs$/,
  /^src\/core\/causal-hypothesis\.mjs$/,
  /^src\/core\/closed-loop-decision\.mjs$/,
  /^src\/runner\/browser-resume-url-store\.mjs$/,
  /^test\/browser-resume-chromium\.test\.mjs$/,
  /^test\/browser-handoff-target\.test\.mjs$/,
  /^test\/chat-experience\.test\.mjs$/,
  /^\.github\/workflows\/web-agent-proof\.yml$/
];

const BROWSER_GAME = [
  /^src\/verification\/wallet-/,
  /^src\/adapters\/slots\//,
  /^scripts\/run-slot-/,
  /^fixtures\/slot-floor\//,
  /^scripts\/run-browser-game-proof\.mjs$/,
  /^src\/core\/gameplay-contract\.mjs$/,
  /^src\/adapters\/game\/artifact-gameplay-probe\.mjs$/,
  /^src\/adapters\/game\/playwright-canvas-capture\.mjs$/,
  /^src\/adapters\/game\/playwright-engine-xray\.mjs$/,
  /^src\/adapters\/game\/artifact-playtest\.mjs$/,
  /^src\/runner\/project-preview-http\.mjs$/,
  /^test\/artifact-egress-chromium\.test\.mjs$/,
  /^test\/gameplay-contract\.test\.mjs$/,
  /^src\/reality\/runtime-/,
  /^src\/reality\/engine-xray\.mjs$/,
  /^src\/reality\/evidence-packet\.mjs$/,
  /^src\/reality\/runtime-capture/,
  /^test\/playwright-engine-xray\.test\.mjs$/,
  /^test\/evidence-packet\.test\.mjs$/,
  /^test\/runtime-capture-ledger\.test\.mjs$/,
  /^fixtures\/browser-game\//,
  /^src\/runner\/artifact-browser-contract\.mjs$/,
  /^scripts\/run-asset-readability-proof\.mjs$/,
  /^scripts\/run-moments-proof\.mjs$/,
  /^scripts\/run-web-design-proof\.mjs$/,
  /^src\/core\/web-design-system\.mjs$/,
  /^src\/core\/web-design-audit\.mjs$/,
  /^src\/core\/game-slot-/,
  /^fixtures\/nyaslot\//,
  /^src\/core\/game-moments\.mjs$/,
  /^src\/core\/game-runtime-kit\.mjs$/,
  /^src\/core\/game-claim-ledger\.mjs$/,
  /^\.github\/workflows\/browser-game-proof\.yml$/
];

const ASSET_READABILITY = [
  /^src\/core\/game-runtime-kit\.mjs$/,
  /^src\/core\/project-asset-audit\.mjs$/,
  /^src\/core\/game-asset-set\.mjs$/,
  /^src\/core\/game-production-guidance\.mjs$/,
  /^src\/adapters\/game\/artifact-playtest\.mjs$/,
  /^src\/adapters\/slots\/slot-asset-plan\.mjs$/,
  /^scripts\/run-asset-readability-proof\.mjs$/,
  /^test\/game-runtime-kit\.test\.mjs$/,
  /^test\/project-asset-audit\.test\.mjs$/,
  /^test\/game-asset-set\.test\.mjs$/,
  /^test\/game-production-guidance\.test\.mjs$/,
  /^test\/slot-asset-plan\.test\.mjs$/,
  /^\.github\/workflows\/game-asset-readability\.yml$/
];

const VIDEO = [
  /^src\/adapters\/video\//,
  /^src\/reality\/video-/,
  /^test\/ffmpeg-bubblewrap-adapter\.test\.mjs$/,
  /^test\/two-stage-video-analysis\.test\.mjs$/,
  /^\.github\/workflows\/video-adapter-ci\.yml$/
];

const REPAIR = [
  /^src\/repair\//,
  /^src\/core\/journal\.mjs$/,
  /^scripts\/run-closed-repair-loop\.mjs$/,
  /^scripts\/run-exp001-to-chg001\.mjs$/,
  /^scripts\/run-self-repair-proof\.mjs$/,
  /^test\/closed-repair-loop\.test\.mjs$/,
  /^test\/bubblewrap-executor\.test\.mjs$/,
  /^container\//
];

const MISSION = [
  /^src\/core\/mission-/,
  /^src\/runner\/runner-/,
  /^scripts\/run-adaptive-mission-acceptance\.mjs$/,
  /^scripts\/preflight-core-loop\.mjs$/,
  /^scripts\/run-live-autonomous-assignment\.mjs$/,
  /^test\/core-loop-.*\.test\.mjs$/,
  /^test\/live-autonomous-assignment\.test\.mjs$/,
  /^test\/.*mission.*\.test\.mjs$/
];

export const REQUIRED_WORKFLOWS = Object.freeze([
  Object.freeze({ key: 'verify', path: '.github/workflows/ci.yml', name: 'NyaNinja CI', check: 'NyaNinja CI / verify' }),
  Object.freeze({ key: 'studioReliability', path: '.github/workflows/studio-reliability-proof.yml', name: 'Studio real-browser reliability proof', check: 'Studio real-browser reliability proof' }),
  Object.freeze({ key: 'webAgent', path: '.github/workflows/web-agent-proof.yml', name: 'Web agent real Chromium proof', check: 'Web agent real Chromium proof' }),
  Object.freeze({ key: 'browserGame', path: '.github/workflows/browser-game-proof.yml', name: 'Browser game exploit and repair proof', check: 'Browser game exploit and repair proof' }),
  Object.freeze({ key: 'assetReadability', path: '.github/workflows/game-asset-readability.yml', name: 'Game asset readability', check: 'Game asset readability' }),
  Object.freeze({ key: 'videoAdapter', path: '.github/workflows/video-adapter-ci.yml', name: 'Video adapter integration', check: 'Video adapter integration' })
]);

function unique(files) {
  return [...new Set((Array.isArray(files) ? files : [])
    .map(file => String(file ?? '').trim().replaceAll('\\', '/'))
    .filter(Boolean))];
}

export function isDocumentationOnlyPath(file) {
  return DOCUMENTATION(String(file ?? ''));
}

export function targetedTestsForFiles(files, { root = process.cwd() } = {}) {
  const tests = new Set();
  for (const file of unique(files)) {
    if (/^test\/.+\.test\.mjs$/.test(file) && existsSync(join(root, file))) tests.add(file);
    const stem = file.split('/').pop()?.replace(/\.(mjs|js)$/, '');
    if (!stem) continue;
    const candidate = 'test/' + stem + '.test.mjs';
    if (existsSync(join(root, candidate))) tests.add(candidate);
  }
  return [...tests].sort();
}

export function requiredWorkflowsForScope(scope) {
  if (!scope || scope.documentationOnly) return [];
  return REQUIRED_WORKFLOWS.filter(workflow => scope[workflow.key] === true || (workflow.key === 'verify' && scope.verify === true));
}

export function classifyVerificationScope(files, { unknownDiff = false } = {}) {
  const changedFiles = unique(files);
  const documentationOnly = !unknownDiff && changedFiles.length > 0 && changedFiles.every(isDocumentationOnlyPath);
  const any = patterns => unknownDiff || changedFiles.some(file => matches(file, patterns));
  const runtime = unknownDiff || (!documentationOnly && changedFiles.length > 0);

  const scope = {
    schema: VERIFICATION_SCOPE_SCHEMA,
    changedFiles,
    documentationOnly,
    unknownDiff: unknownDiff === true,
    verify: runtime,
    unitTests: runtime,
    container: runtime && any(CONTAINER),
    wrangler: runtime && any(WRANGLER),
    studioReliability: runtime && any(STUDIO),
    webAgent: runtime && any(WEB_AGENT),
    browserGame: runtime && any(BROWSER_GAME),
    assetReadability: runtime && any(ASSET_READABILITY),
    videoAdapter: runtime && any(VIDEO),
    repairAcceptance: runtime && any(REPAIR),
    missionAcceptance: runtime && any(MISSION),
    fastTests: targetedTestsForFiles(changedFiles)
  };

  const requiredChecks = [];
  const skippedChecks = [];
  const localCommands = [];
  if (documentationOnly) {
    skippedChecks.push('NyaNinja CI', 'Studio reliability', 'Web agent Chromium', 'Browser game proof', 'Asset readability', 'Video adapter');
    localCommands.push('Review the documentation diff; no test or deploy run is required.');
  } else if (runtime) {
    requiredChecks.push('NyaNinja CI / fast', 'NyaNinja CI / verify');
    localCommands.push('node scripts/run-fast-check.mjs', 'npm test');
    if (scope.container) localCommands.push('node scripts/container-image-pin.mjs verify');
    else skippedChecks.push('Laboratory Dockerfile build');
    if (scope.wrangler) localCommands.push('npx wrangler deploy --dry-run');
    if (scope.studioReliability) {
      requiredChecks.push('Studio real-browser reliability proof');
      localCommands.push('npm run studio:browser-smoke');
    } else skippedChecks.push('Studio real-browser reliability proof');
    if (scope.webAgent) {
      requiredChecks.push('Web agent real Chromium proof');
      localCommands.push('npm run web:agent-proof');
    } else skippedChecks.push('Web agent real Chromium proof');
    if (scope.browserGame) {
      requiredChecks.push('Browser game exploit and repair proof');
      localCommands.push('npm run game:browser-proof');
    } else skippedChecks.push('Browser game exploit and repair proof');
    if (scope.assetReadability) {
      requiredChecks.push('Game asset readability');
      localCommands.push('npm run game:readability-proof');
    } else skippedChecks.push('Game asset readability');
    if (scope.videoAdapter) requiredChecks.push('Video adapter integration');
    else skippedChecks.push('Video adapter integration');
  }

  return Object.freeze({
    ...scope,
    requiredChecks: Object.freeze(requiredChecks),
    skippedChecks: Object.freeze(skippedChecks),
    localCommands: Object.freeze(localCommands)
  });
}

export function githubOutputLines(scope) {
  return [
    'documentation_only=' + (scope.documentationOnly ? 'true' : 'false'),
    'verify=' + (scope.verify ? 'true' : 'false'),
    'container=' + (scope.container ? 'true' : 'false'),
    'wrangler=' + (scope.wrangler ? 'true' : 'false'),
    'studio=' + (scope.studioReliability ? 'true' : 'false'),
    'web_agent=' + (scope.webAgent ? 'true' : 'false'),
    'browser_game=' + (scope.browserGame ? 'true' : 'false'),
    'asset_readability=' + (scope.assetReadability ? 'true' : 'false'),
    'video=' + (scope.videoAdapter ? 'true' : 'false'),
    'repair=' + (scope.repairAcceptance ? 'true' : 'false'),
    'mission=' + (scope.missionAcceptance ? 'true' : 'false')
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  process.stdout.write(JSON.stringify(classifyVerificationScope(files), null, 2) + '\n');
}
