import { createHash } from 'node:crypto';
import { normalizeProjectPath, isSensitiveProjectPath } from '../policy/write-scope.mjs';

const SCHEMA = 'nyaninja/project-intelligence/v1';
const MAX_FILES = 5000;
const MAX_INSPECTED_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const GENERATED = /(^|\/)(?:node_modules|\.git|dist|build|coverage|\.next|\.turbo|\.cache|vendor)(?:\/|$)/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');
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
  const evidence = [], commands = [], manifests = new Map(), dependencies = new Map();
  const toolchains = [];
  const lockfileKinds = new Map([
    ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['cargo.lock', 'cargo'],
    ['poetry.lock', 'poetry'], ['pipfile.lock', 'pipenv'], ['uv.lock', 'uv'],
    ['composer.lock', 'composer'], ['go.sum', 'go'], ['gradle.lockfile', 'gradle']
  ]);
  const lockfiles = inventory.filter(file => lockfileKinds.has(file.path.split('/').at(-1).toLowerCase()))
    .map(file => ({ path: file.path, ecosystem: lockfileKinds.get(file.path.split('/').at(-1).toLowerCase()),
      size: file.size, sha256: file.sha256 }));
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
      name === 'build.gradle.kts' || name === 'global.json' || /\.sln$/i.test(name) ||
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
    let offset = 0, source = '', readDigest = null, readFailed = false;
    try {
      while (offset <= file.size) {
        const result = await readFile({ path: file.path, offset, maxChars: Math.min(24000, file.size - offset + 1) });
        if (typeof result?.content !== 'string') { readFailed = true; break; }
        if (result.sha256 && readDigest && result.sha256 !== readDigest) { readFailed = true; break; }
        readDigest = result.sha256 ?? readDigest;
        source += result.content;
        if (result.nextOffset == null) break;
        if (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset ||
            result.nextOffset > file.size || result.content.length === 0) { readFailed = true; break; }
        offset = result.nextOffset;
      }
    } catch { readFailed = true; }
    if (readFailed) { addEvidence(evidence, 'read-failed', file.path, 'Metadata file could not be read completely'); continue; }
    const bytes = new TextEncoder().encode(source);
    if (bytes.byteLength > MAX_FILE_BYTES || bytes.byteLength !== file.size ||
        readDigest && readDigest !== file.sha256 || sha256(bytes) !== file.sha256) {
      addEvidence(evidence, 'integrity-mismatch', file.path, 'Read content did not match the listed file identity', 'blocking');
      continue;
    }
    contents.set(file.path, source);
    inspectedBytes += bytes.byteLength;
    inspectedFiles++;
  }
  const addCommand = (id, command, source, confidence = 'declared') => {
    const normalized = normalizeCommand(command);
    if (!normalized) return;
    commands.push({ id: String(id).slice(0, 120), command: normalized, source, confidence,
      execution: 'requires_sandbox_and_policy_review' });
  };
  const addManifest = (format, source, detail) => {
    manifests.set(source, { format, path: source, detail });
    addEvidence(evidence, 'manifest', source, detail);
  };
  for (const [path, source] of contents) {
    const name = path.split('/').at(-1).toLowerCase();
    if (name === 'global.json') {
      const parsed = parseJson(source);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        addEvidence(evidence, 'manifest-invalid', path, 'JSON SDK selection file could not be parsed', 'blocking');
        continue;
      }
      addManifest('dotnet-sdk-global', path, '.NET SDK selection metadata');
      if (typeof parsed.sdk?.version === 'string') addEvidence(evidence, 'toolchain-version', path, '.NET SDK version declared: ' + parsed.sdk.version);
    } else if (name.endsWith('.sln')) {
      addManifest('dotnet-solution', path, 'Visual Studio solution file');
      const projects = [...source.matchAll(/^Project\("[^"]+"\)\s*=\s*"([^"]+)"\s*,\s*"([^"]+\.(?:csproj|fsproj|vbproj))"/gmi)];
      for (const match of projects) {
        const projectPath = match[2].split(String.fromCharCode(92)).join('/');
        addEvidence(evidence, 'project-reference', path, 'Solution references ' + match[1] + ' at ' + projectPath +
          (inventory.some(item => item.path.toLowerCase() === projectPath.toLowerCase()) ? ' (present in inventory)' : ' (not present in inventory)'));
      }
      addEvidence(evidence, 'solution-project-count', path, 'Discovered ' + projects.length + ' project reference(s)');
    } else if (name === 'package.json' || name === 'deno.json' || name === 'deno.jsonc') {
      const parsed = parseJson(source);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        addEvidence(evidence, 'manifest-invalid', path, 'JSON manifest could not be parsed', 'blocking');
        continue;
      }
      addManifest(name === 'package.json' ? 'package-json' : 'deno-json', path, 'Structured JSON project manifest');
      if (typeof parsed.packageManager === 'string') {
        toolchains.push({ kind: 'package-manager', value: parsed.packageManager, source: path, confidence: 'declared' });
      }
      if (parsed.engines && typeof parsed.engines === 'object' && !Array.isArray(parsed.engines)) {
        for (const [tool, version] of Object.entries(parsed.engines).sort(([a], [b]) => a.localeCompare(b))) {
          if (typeof version === 'string' && version.length <= 120) {
            toolchains.push({ kind: 'runtime-engine', value: tool + ' ' + version, source: path, confidence: 'declared' });
          }
        }
      }
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const [dependency, version] of Object.entries(parsed[field] ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
          dependencies.set(dependency, { name: dependency, declaredVersion: String(version), source: path, section: field });
        }
      }
      for (const [script, command] of Object.entries(parsed.scripts ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (typeof command === 'string') addCommand('package-script:' + script, command, path);
      }
      addEvidence(evidence, 'manifest-parsed', path, 'JSON project manifest parsed');
    } else if (name === 'pyproject.toml' || name === 'requirements.txt' || name === 'pipfile' || name === 'uv.lock') {
      addManifest(name === 'pyproject.toml' ? 'python-project-metadata' : name, path, 'Python project or dependency metadata');
      const scriptsSection = /^\[project\.scripts\]\s*$/m.test(source);
      if (scriptsSection) addEvidence(evidence, 'entrypoint-metadata', path, 'Python project script entry points declared');
      for (const match of source.matchAll(/^\s*([A-Za-z0-9_.:-]+)\s*=\s*["']([^"'\n]+)["']\s*$/gm)) {
        if (/^(?:test|check|lint|build|verify|format|typecheck)(?::[\w.-]+)?$/i.test(match[1])) {
          addCommand('python-config:' + match[1], match[2], path);
        }
      }
    } else if (name === 'cargo.toml') {
      addManifest('cargo-manifest', path, 'Cargo project manifest');
      for (const match of source.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*["']([^"'\n]+)["']\s*$/gm)) {
        if (/^(?:test|build|check|lint|fmt)$/i.test(match[1])) addCommand('cargo-config:' + match[1], match[2], path);
      }
    } else if (name === 'go.mod') {
      addManifest('go-module', path, 'Go module manifest');
    } else if (name === 'composer.json') {
      addManifest('composer-json', path, 'Composer dependency manifest');
      const parsed = parseJson(source);
      for (const [dependency, version] of Object.entries(parsed?.require ?? {}).sort(([a], [b]) => a.localeCompare(b))) dependencies.set(dependency, { name: dependency, declaredVersion: String(version), source: path, section: 'require' });
      for (const [script, command] of Object.entries(parsed?.scripts ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
        if (typeof command === 'string') addCommand('composer-script:' + script, command, path);
      }
    } else if (name === 'pom.xml' || name === 'build.gradle' || name === 'build.gradle.kts') {
      addManifest(name === 'pom.xml' ? 'maven-xml' : 'gradle-build', path, 'JVM build manifest');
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
  const extensionProfile = [...extensions].sort(([a], [b]) => a.localeCompare(b))
    .map(([extension, count]) => ({ extension, count }));
  const commandProfile = commands.sort((a, b) =>
    a.source.localeCompare(b.source) || a.id.localeCompare(b.id) || a.command.localeCompare(b.command));
  const evidenceProfile = evidence.sort((a, b) =>
    a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind) || a.detail.localeCompare(b.detail));
  const inventoryManifestSha256 = sha256(JSON.stringify(inventory.map(({ path, size, sha256: digest }) => ({ path, size, sha256: digest }))));
  const body = {
    schema: SCHEMA,
    status: evidence.some(item => item.confidence === 'blocking') ? 'incomplete' : truncated ? 'partial' : manifests.size || commandProfile.length ? 'inspected' : 'unknown',
    inventory: { filesSeen: files.length, filesAccepted: inventory.length, manifestSha256: inventoryManifestSha256, metadataFilesInspected: inspectedFiles,
      metadataBytesInspected: inspectedBytes, truncated },
    manifests: [...manifests.values()].sort((a, b) => a.path.localeCompare(b.path)),
    lockfiles: lockfiles.sort((a, b) => a.path.localeCompare(b.path)),
    toolchains: toolchains.sort((a, b) => a.source.localeCompare(b.source) || a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value)),
    dependencies: [...dependencies.values()].sort((a, b) => a.name.localeCompare(b.name) || a.source.localeCompare(b.source)),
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
