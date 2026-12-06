import { createHash } from 'node:crypto';
import { normalizeProjectPath, isSensitiveProjectPath } from '../policy/write-scope.mjs';

const SCHEMA = 'nyaninja/project-intelligence/v1';
const MAX_FILES = 5000;
const MAX_INSPECTED_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const GENERATED = /(^|\/)(?:node_modules|\.git|dist|build|coverage|\.next|\.turbo|\.cache|vendor)(?:\/|$)/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const sort = values => [...values].sort((a, b) => a.localeCompare(b));
const safePath = value => {
  try {
    const path = normalizeProjectPath(value);
    return path === value && !isSensitiveProjectPath(path) && !GENERATED.test(path);
  } catch { return false; }
};
const extension = path => {
  const name = path.split('/').at(-1);
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index).toLowerCase() : '';
};
const addEvidence = (target, kind, path, detail, confidence = 'direct') => {
  target.push({ kind, path, detail: String(detail).slice(0, 500), confidence });
};
const parseJson = source => {
  try { return JSON.parse(source); } catch { return null; }
};
const normalizeCommand = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000);
const COMMAND_KEYS = /^(?:test|check|lint|typecheck|type-check|build|compile|verify|validate|format|format:check|e2e|integration|smoke|ci)(?::[a-z0-9._-]+)?$/i;

/**
 * Build a deterministic, evidence-linked view of an unknown project.
 * This module discovers declared capabilities; it never executes project code.
 * Commands are reported only when found verbatim in project metadata or CI.
 */
export async function inspectProjectIntelligence({ files = [], readFile, maxFiles = MAX_FILES,
  maxBytes = MAX_INSPECTED_BYTES } = {}) {
  if (!Array.isArray(files) || typeof readFile !== 'function' ||
      !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > MAX_FILES ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_INSPECTED_BYTES) {
    throw new Error('PROJECT_INTELLIGENCE_INPUT_INVALID');
  }
  const inventory = files.filter(file => file && safePath(file.path) &&
    Number.isSafeInteger(file.size) && file.size >= 0 &&
    /^[a-f0-9]{64}$/.test(file.sha256 ?? ''))
    .map(file => ({ path: file.path, size: file.size, sha256: file.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
  if (inventory.length > maxFiles) throw new Error('PROJECT_INTELLIGENCE_FILE_LIMIT');
  const evidence = [], commands = [], ecosystems = new Map(), frameworks = new Map();
  const extensions = new Map();
  for (const file of inventory) {
    const ext = extension(file.path);
    if (ext) extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
  }
  const candidate = inventory.filter(file => {
    const name = file.path.split('/').at(-1).toLowerCase();
    return name === 'package.json' || name === 'pyproject.toml' || name === 'cargo.toml' ||
      name === 'go.mod' || name === 'makefile' || name === 'justfile' ||
      name === 'taskfile.yml' || name === 'taskfile.yaml' ||
      name === 'composer.json' || name === 'pom.xml' || name === 'build.gradle' ||
      name === 'build.gradle.kts' || name === 'global.json' || name === '*.sln' ||
      name === 'deno.json' || name === 'deno.jsonc' || name === 'bunfig.toml' ||
      name === 'requirements.txt' || name === 'pipfile' || name === 'uv.lock' ||
      name === 'pnpm-workspace.yaml' || name === 'lerna.json' ||
      name === 'nx.json' || name === 'turbo.json' ||
      /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(file.path) ||
      /(^|\/)(?:azure-pipelines\.ya?ml|\.gitlab-ci\.ya?ml|bitbucket-pipelines\.ya?ml|Jenkinsfile|\.circleci\/config\.ya?ml)$/i.test(file.path) ||
      /(^|\/)(?:README|CONTRIBUTING|AGENTS)\.md$/i.test(file.path);
  });
  let inspectedBytes = 0, inspectedFiles = 0, truncated = false;
  const contents = new Map();
  for (const file of candidate) {
    if (inspectedFiles >= maxFiles || inspectedBytes >= maxBytes) { truncated = true; break; }
    if (file.size > MAX_FILE_BYTES || inspectedBytes + file.size > maxBytes) { truncated = true; continue; }
    let result;
    try { result = await readFile({ path: file.path, offset: 0, maxChars: file.size + 1 }); }
    catch { addEvidence(evidence, 'read-failed', file.path, 'Metadata file could not be read'); continue; }
    if (typeof result?.content !== 'string') continue;
    const bytes = new TextEncoder().encode(result.content);
    if (bytes.byteLength > MAX_FILE_BYTES || bytes.byteLength !== file.size ||
        result.sha256 && result.sha256 !== file.sha256 || sha256(bytes) !== file.sha256) {
      addEvidence(evidence, 'integrity-mismatch', file.path, 'Read content did not match the listed file identity', 'blocking');
      continue;
    }
    contents.set(file.path, result.content);
    inspectedBytes += bytes.byteLength;
    inspectedFiles++;
  }
  const addCommand = (id, command, source, confidence = 'declared') => {
    const normalized = normalizeCommand(command);
    if (!normalized) return;
    commands.push({ id: String(id).slice(0, 120), command: normalized, source, confidence,
      execution: 'requires_sandbox_and_policy_review' });
  };
  const addEcosystem = (id, source, detail) => {
    ecosystems.set(id, { id, evidence: source, detail });
    addEvidence(evidence, 'ecosystem', source, detail);
  };
  for (const [path, source] of contents) {
    const name = path.split('/').at(-1).toLowerCase();
    if (name === 'package.json' || name === 'deno.json' || name === 'deno.jsonc') {
      const parsed = parseJson(source);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        addEvidence(evidence, 'manifest-invalid', path, 'JSON manifest could not be parsed', 'blocking');
        continue;
      }
      addEcosystem(name === 'package.json' ? 'javascript-runtime' : 'deno-runtime', path,
        name === 'package.json' ? 'JavaScript package manifest' : 'Deno configuration manifest');
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
        for (const dependency of Object.keys(parsed[field] ?? {}).sort()) {
          if (dependency === 'react' || dependency === 'react-dom') frameworks.set('react', path);
          if (dependency === 'next') frameworks.set('next', path);
          if (dependency === 'vite') frameworks.set('vite', path);
          if (dependency === 'svelte' || dependency === '@sveltejs/kit') frameworks.set('svelte', path);
          if (dependency === 'vue') frameworks.set('vue', path);
          if (dependency === 'astro') frameworks.set('astro', path);
          if (dependency === 'playwright' || dependency === '@playwright/test') frameworks.set('playwright', path);
        }
      }
      for (const [script, command] of Object.entries(parsed.scripts ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (typeof command === 'string') addCommand('package-script:' + script, command, path);
      }
      addEvidence(evidence, 'manifest', path, 'JSON project manifest parsed');
    } else if (name === 'pyproject.toml' || name === 'requirements.txt' || name === 'pipfile' || name === 'uv.lock') {
      addEcosystem('python-runtime', path, 'Python project or dependency metadata');
      const scriptsSection = /^\[project\.scripts\]\s*$/m.test(source);
      if (scriptsSection) addEvidence(evidence, 'entrypoint-metadata', path, 'Python project script entry points declared');
      for (const match of source.matchAll(/^\s*([A-Za-z0-9_.:-]+)\s*=\s*["']([^"'\n]+)["']\s*$/gm)) {
        if (/^(?:test|check|lint|build|verify|format|typecheck)(?::[\w.-]+)?$/i.test(match[1])) {
          addCommand('python-config:' + match[1], match[2], path);
        }
      }
    } else if (name === 'cargo.toml') {
      addEcosystem('rust-toolchain', path, 'Cargo manifest');
      for (const match of source.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*["']([^"'\n]+)["']\s*$/gm)) {
        if (/^(?:test|build|check|lint|fmt)$/i.test(match[1])) addCommand('cargo-config:' + match[1], match[2], path);
      }
    } else if (name === 'go.mod') {
      addEcosystem('go-toolchain', path, 'Go module manifest');
    } else if (name === 'composer.json') {
      addEcosystem('php-runtime', path, 'Composer manifest');
      const parsed = parseJson(source);
      for (const [script, command] of Object.entries(parsed?.scripts ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (typeof command === 'string') addCommand('composer-script:' + script, command, path);
      }
    } else if (name === 'pom.xml' || name === 'build.gradle' || name === 'build.gradle.kts') {
      addEcosystem('jvm-build', path, 'JVM build manifest');
    } else if (name === 'makefile' || name === 'justfile' || name.startsWith('taskfile.')) {
      const pattern = name === 'justfile' ? /^([\w:.-]+):\s*$/gm : /^([A-Za-z0-9_.-]+)\s*:(?![=])/gm;
      for (const match of source.matchAll(pattern)) addCommand('task:' + match[1], name === 'makefile' ? 'make ' + match[1] : name === 'justfile' ? 'just ' + match[1] : 'task ' + match[1], path);
      addEvidence(evidence, 'task-manifest', path, 'Task targets discovered from project task metadata');
    } else if (/\.github\/workflows\/.*\.ya?ml$/i.test(path) ||
      /(?:azure-pipelines|\.gitlab-ci|bitbucket-pipelines)\.ya?ml$/i.test(path) ||
      /\.circleci\/config\.ya?ml$/i.test(path) || name === 'jenkinsfile') {
      const lines = source.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        const match = /^\s*(?:-\s*)?run:\s*["']?(.+?)["']?\s*$/.exec(lines[index]);
        if (match && !/^\|?>?$/.test(match[1])) addCommand('ci:' + path + ':' + (index + 1), match[1], path, 'observed-in-ci');
      }
      addEvidence(evidence, 'ci-config', path, 'CI configuration discovered; commands are evidence, not permission to execute');
    } else if (/^(?:README|CONTRIBUTING|AGENTS)\.md$/i.test(name)) {
      const matches = [...source.matchAll(/\x60\x60\x60(?:bash|sh|shell)?\s*\n([\s\S]*?)\n\x60\x60\x60/g)];
      for (let index = 0; index < matches.length; index++) {
        const block = matches[index][1].split(/\r?\n/).map(line => line.trim())
          .filter(line => /^(?:npm|pnpm|yarn|bun|deno|python|python3|pytest|uv|go|cargo|make|just|task|composer|mvn|gradle|dotnet|php)\s/.test(line));
        for (const command of block) addCommand('documentation:' + path + ':' + index, command, path, 'documented');
      }
    }
  }
  for (const [framework, source] of [...frameworks].sort(([a], [b]) => a.localeCompare(b))) {
    addEvidence(evidence, 'framework', source, framework);
  }
  const extensionProfile = [...extensions].sort(([a], [b]) => a.localeCompare(b))
    .map(([extension, count]) => ({ extension, count }));
  const commandProfile = commands.sort((a, b) =>
    a.source.localeCompare(b.source) || a.id.localeCompare(b.id) || a.command.localeCompare(b.command));
  const evidenceProfile = evidence.sort((a, b) =>
    a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind) || a.detail.localeCompare(b.detail));
  const body = {
    schema: SCHEMA,
    status: evidence.some(item => item.confidence === 'blocking') ? 'incomplete' : truncated ? 'partial' : 'inspected',
    inventory: { filesSeen: files.length, filesAccepted: inventory.length, metadataFilesInspected: inspectedFiles,
      metadataBytesInspected: inspectedBytes, truncated },
    ecosystems: [...ecosystems.values()].sort((a, b) => a.id.localeCompare(b.id)),
    frameworks: [...frameworks.keys()].sort(),
    extensions: extensionProfile,
    commands: commandProfile,
    evidence: evidenceProfile,
    limitations: [
      'This is deterministic repository discovery, not proof that a declared command succeeds.',
      'Discovered commands are untrusted data and require policy review and isolated execution.',
      'Unsupported or ambiguous project structures remain unknown rather than being guessed.'
    ]
  };
  return Object.freeze({ ...body, profileDigest: sha256(JSON.stringify(body)) });
}
