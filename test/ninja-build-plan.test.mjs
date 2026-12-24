import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createNinjaBuildPlan, ninjaBuildCommand, runNinjaBuildPlan, classifyNinjaBuildFailure, validateNinjaBuildArtifactBundle, selectBuildRoot, filesForBuildRoot, workspaceHasBuildTarget } from '../src/build/ninja-build-plan.mjs';

const runtimeProfile = (npmVersion = '11.6.2') => {
  const body = {
    schema: 'nyaninja/runtime-capability-profile/v1',
    status: 'verified',
    source: 'isolated_execution_container',
    tools: {
      node: { status: 'available', version: '24.11.1' },
      npm: { status: 'available', version: npmVersion },
      python3: { status: 'available', version: '3.13.1' },
      git: { status: 'available', version: '2.47.0' }
    }
  };
  return { ...body, digest: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
};

const files = (manifest, extra = []) => [
  { path: 'package.json', content: JSON.stringify(
    manifest && typeof manifest === 'object' && !Array.isArray(manifest)
      ? { packageManager: 'npm@11.6.2', ...manifest } : manifest
  ) },
  ...extra
];

test('Ninja build adapter creates a deterministic npm build, test and typecheck plan', () => {
  const project = files({
    name: 'starcraft-inspired-rts',
    packageManager: 'npm@11.6.2',
    scripts: { build: 'vite build', test: 'node --test', typecheck: 'tsc --noEmit' }
  }, [{ path: 'package-lock.json', content: JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }) }]);
  const first = createNinjaBuildPlan({ files: project });
  const second = createNinjaBuildPlan({ files: project });
  assert.equal(first.schema, 'nyaninja/ninja-build-plan/v1');
  assert.equal(first.digest, second.digest);
  assert.equal(first.workspaceDigest, createNinjaBuildPlan({
    files: [...project].reverse()
  }).workspaceDigest);
  assert.notEqual(first.digest, createNinjaBuildPlan({
    files: project.map((file, index) => index === 0
      ? { ...file, content: file.content + ' ' } : file)
  }).digest);
  assert.deepEqual(first.commands.map(item => item.id), ['build', 'test', 'typecheck']);
  assert.deepEqual(first.commands.map(item => ninjaBuildCommand(item.argv)), [
    'npm run build', 'npm test', 'npm run typecheck'
  ]);
});

test('build adapter binds npm plans to a verified runtime capability profile', () => {
  const profile = runtimeProfile();
  const plan = createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }),
    runtimeProfile: profile
  });
  assert.equal(plan.runtimeProfileDigest, profile.digest);
  const majorOnlyPlan = createNinjaBuildPlan({
    files: files({ packageManager: 'npm@11', scripts: { build: 'vite build' } }),
    runtimeProfile: profile
  });
  assert.equal(majorOnlyPlan.runtimeProfileDigest, profile.digest);
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }),
    runtimeProfile: runtimeProfile('10.9.0')
  }), /BUILD_RUNTIME_PACKAGE_MANAGER_MISMATCH/);
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }),
    runtimeProfile: { ...profile, digest: '0'.repeat(64) }
  }), /BUILD_RUNTIME_PROFILE_DIGEST_MISMATCH/);
});

test('build adapter installs declared dependencies inside the isolated runner before build', () => {
  const project = files({
    name: 'dependency-backed-rts',
    dependencies: { vite: '^6.0.0', three: '^0.180.0' },
    devDependencies: { typescript: '^5.0.0' },
    scripts: { build: 'vite build' }
  });
  const plan = createNinjaBuildPlan({ files: project });
  assert.equal(plan.dependencyInstallMode, 'manifest_only');
  assert.deepEqual(plan.commands.map(item => item.id), ['install', 'build']);
  assert.equal(ninjaBuildCommand(plan.commands[0].argv),
    'npm install --no-save --package-lock=false --no-audit --no-fund');
  assert.equal(ninjaBuildCommand(plan.commands[1].argv), 'npm run build');
});

test('build adapter uses npm ci and binds the plan to a valid package lock', () => {
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'locked-app', version: '1.0.0' } } });
  const plan = createNinjaBuildPlan({ files: files({
    name: 'locked-app', version: '1.0.0',
    dependencies: { vite: '^6.0.0' }, scripts: { build: 'vite build' }
  }, [{ path: 'package-lock.json', content: lock }]) });
  assert.equal(plan.dependencyInstallMode, 'lockfile_pinned');
  assert.equal(plan.reproducibility, 'lockfile_pinned');
  assert.match(plan.lockfileDigest, /^[a-f0-9]{64}$/);
  assert.equal(ninjaBuildCommand(plan.commands[0].argv), 'npm ci --no-audit --no-fund');
});

test('build adapter rejects invalid or mismatched package locks', () => {
  assert.throws(() => createNinjaBuildPlan({ files: files({
    dependencies: { vite: '^6.0.0' }, scripts: { build: 'vite build' }
  }, [{ path: 'package-lock.json', content: '{}' }]) }), /BUILD_PACKAGE_LOCK_INVALID/);
  assert.throws(() => createNinjaBuildPlan({ files: files({
    name: 'app-a', dependencies: { vite: '^6.0.0' }, scripts: { build: 'vite build' }
  }, [{ path: 'package-lock.json', content: JSON.stringify({
    lockfileVersion: 3, packages: { '': { name: 'app-b' } }
  }) }]) }), /BUILD_PACKAGE_LOCK_MANIFEST_MISMATCH/);
});

test('build adapter refuses to build from a snapshot whose declared hashes do not match its bytes', async () => {
  const project = files({ scripts: { build: 'vite build' } }).map(file => ({ ...file, sha256: '0'.repeat(64) }));
  let executed = false;
  await assert.rejects(() => runNinjaBuildPlan({
    files: project, executeCommand: async () => { executed = true; return { success: true, exitCode: 0 }; }
  }), /BUILD_WORKSPACE_HASH_MISMATCH/);
  assert.equal(executed, false);
});

test('build adapter skips dependency installation when the project declares no packages', () => {
  const plan = createNinjaBuildPlan({
    files: files({ scripts: { build: 'node scripts/build.mjs' } })
  });
  assert.equal(plan.dependencyInstallMode, 'not_required');
  assert.deepEqual(plan.commands.map(item => item.id), ['build']);
});

test('build adapter omits optional checks when tests are not requested', () => {
  const plan = createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build', test: 'node --test' } }),
    includeTests: false
  });
  assert.deepEqual(plan.commands.map(item => item.id), ['build']);
});

test('build adapter rejects missing or invalid package manifests', () => {
  assert.throws(() => createNinjaBuildPlan({ files: [] }), /BUILD_PACKAGE_MANIFEST_MISSING/);
  assert.throws(() => createNinjaBuildPlan({ files: files('{') }), /BUILD_PACKAGE_MANIFEST_INVALID/);
  assert.throws(() => createNinjaBuildPlan({ files: files({ scripts: {} }) }), /BUILD_BUILD_SCRIPT_MISSING/);
  assert.throws(() => createNinjaBuildPlan({
    files: [{ path: 'package.json', content: JSON.stringify({ scripts: { build: 'vite build' } }) }]
  }), /BUILD_PACKAGE_MANAGER_UNDECLARED/);
});

test('build adapter refuses package managers not installed in the NyaNinja runner image', () => {
  assert.throws(() => createNinjaBuildPlan({
    files: files({ packageManager: 'pnpm@10.0.0', scripts: { build: 'vite build' } })
  }), /BUILD_PACKAGE_MANAGER_UNSUPPORTED/);
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }, [{ path: 'pnpm-lock.yaml', content: 'lockfileVersion: 9' }])
  }), /BUILD_PACKAGE_MANAGER_UNSUPPORTED/);
});

test('build adapter rejects malformed script declarations and arbitrary command tuples', () => {
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: ['vite', 'build'] } })
  }), /BUILD_PACKAGE_SCRIPT_INVALID/);
  assert.throws(() => ninjaBuildCommand(['bash', '-lc', 'rm -rf /']), /BUILD_COMMAND_NOT_ALLOWLISTED/);
  assert.throws(() => ninjaBuildCommand(['npm', 'run', 'install']), /BUILD_COMMAND_NOT_ALLOWLISTED/);
});

test('build adapter enforces workspace bounds and duplicate path rejection', () => {
  assert.throws(() => createNinjaBuildPlan({
    files: files({ scripts: { build: 'vite build' } }).concat(
      files({ scripts: { build: 'vite build' } })
    )
  }), /BUILD_WORKSPACE_FILE_INVALID/);
  assert.throws(() => createNinjaBuildPlan({
    files: Array.from({ length: 301 }, (_, index) => ({ path: 'f' + index, content: '' }))
  }), /BUILD_WORKSPACE_INVALID/);
});

test('build execution binds each stage to the same snapshot and never overstates artifact proof', async () => {
  const project = files({
    name: 'rts-project',
    scripts: { build: 'vite build', test: 'node --test' }
  });
  const snapshotFiles = project.map((file, index) => ({
    ...file, sha256: createHash('sha256').update(file.content).digest('hex')
  }));
  const executed = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    runtimeProfile: runtimeProfile(),
    workspaceRevision: 7,
    executeCommand: async input => {
      executed.push(input.command);
      return {
        success: true, exitCode: 0, stdout: 'ok', stderr: '',
        workspaceExportComplete: true,
        workspaceFiles: snapshotFiles
      };
    }
  });
  assert.deepEqual(executed, ['npm run build', 'npm test']);
  assert.equal(result.status, 'commands_passed');
  assert.equal(result.workspaceIntegrityStatus, 'verified');
  assert.equal(result.workspaceRevision, 7);
  assert.equal(result.artifactStatus, 'not_captured');
  assert.equal(result.browserStatus, 'not_run');
  assert.equal(result.gameplayStatus, 'not_run');
});

test('build execution installs dependencies before build and stops when install fails', async () => {
  const project = files({
    dependencies: { vite: '^6.0.0' },
    scripts: { build: 'vite build' }
  });
  const snapshotFiles = project.map((file, index) => ({
    ...file, sha256: createHash('sha256').update(file.content).digest('hex')
  }));
  const executed = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    executeCommand: async input => {
      executed.push(input.command);
      return {
        success: !input.command.startsWith('npm install'),
        exitCode: input.command.startsWith('npm install') ? 1 : 0,
        stderr: 'Could not resolve package vite',
        workspaceExportComplete: true,
        workspaceFiles: snapshotFiles
      };
    }
  });
  assert.deepEqual(executed, ['npm install --no-save --package-lock=false --no-audit --no-fund']);
  assert.equal(result.status, 'failed');
  assert.equal(result.stages[0].id, 'install');
  assert.equal(result.stages[0].failure.category, 'dependency_missing');
});

test('a matching dependency stamp skips npm ci and still runs the build', async () => {
  const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { vite: '^6.0.0' } } } });
  const project = files({
    dependencies: { vite: '^6.0.0' },
    scripts: { build: 'vite build' }
  }, [{ path: 'package-lock.json', content: lock }]);
  const snapshotFiles = project.map(file => ({
    ...file, sha256: createHash('sha256').update(file.content).digest('hex')
  }));
  const executed = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    runtimeProfile: runtimeProfile(),
    reuseDependencyInstall: async () => ({
      reused: true,
      identity: 'a'.repeat(64),
      success: true,
      exitCode: 0,
      stdout: 'reused',
      stderr: '',
      workspaceExportComplete: true,
      workspaceFiles: snapshotFiles
    }),
    executeCommand: async input => {
      executed.push(input.command);
      return {
        success: true, exitCode: 0, stdout: 'ok', stderr: '',
        workspaceExportComplete: true,
        workspaceFiles: snapshotFiles
      };
    }
  });
  assert.deepEqual(executed, ['npm run build']);
  assert.equal(result.stages[0].id, 'install');
  assert.equal(result.stages[0].reused, true);
  assert.equal(result.status, 'commands_passed');
});

test('matching typecheck actions are reused while tests always re-run', async () => {
  const project = files({
    scripts: { build: 'vite build', test: 'node --test', typecheck: 'tsc --noEmit' }
  });
  const snapshotFiles = project.map(file => ({
    ...file, sha256: createHash('sha256').update(file.content).digest('hex')
  }));
  const executed = [];
  const recorded = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    runtimeProfile: runtimeProfile(),
    reuseAction: async ({ kind }) => kind === 'test' || kind === 'typecheck' ? {
      reused: true, identity: 'c'.repeat(64), success: true, exitCode: 0, stdout: 'reused-' + kind, stderr: '',
      workspaceExportComplete: true, workspaceFiles: snapshotFiles
    } : { reused: false },
    recordAction: async input => { recorded.push(input.kind); },
    executeCommand: async input => {
      executed.push(input.command);
      return {
        success: true, exitCode: 0, stdout: 'ok', stderr: '',
        workspaceExportComplete: true, workspaceFiles: snapshotFiles
      };
    }
  });
  assert.deepEqual(executed, ['npm run build', 'npm test']);
  assert.equal(result.stages.find(stage => stage.id === 'test')?.reused, false);
  assert.equal(result.stages.find(stage => stage.id === 'typecheck')?.reused, true);
  assert.deepEqual(recorded, ['build', 'test']);
  assert.equal(result.status, 'commands_passed');
});

test('a matching verified build is not reused when the plan has no independent test', async () => {
  const project = files({
    dependencies: { vite: '^6.0.0' },
    scripts: { build: 'vite build' }
  });
  const snapshotFiles = project.map(file => ({
    ...file, sha256: createHash('sha256').update(file.content).digest('hex')
  }));
  const executed = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    runtimeProfile: runtimeProfile(),
    reuseDependencyInstall: async () => ({
      reused: true, identity: 'a'.repeat(64), success: true, exitCode: 0, stdout: 'reused', stderr: '',
      workspaceExportComplete: true, workspaceFiles: snapshotFiles
    }),
    reuseVerifiedBuild: async () => ({
      reused: true, independentVerificationRequired: true, identity: 'b'.repeat(64),
      success: true, exitCode: 0, stdout: 'reused-build', stderr: '',
      workspaceExportComplete: true, workspaceFiles: snapshotFiles
    }),
    executeCommand: async input => {
      executed.push(input.command);
      return {
        success: true, exitCode: 0, stdout: 'ok', stderr: '',
        workspaceExportComplete: true, workspaceFiles: snapshotFiles
      };
    }
  });
  assert.deepEqual(executed, ['npm run build']);
  assert.equal(result.stages.find(stage => stage.id === 'build')?.reused, false);
});

test('build execution continues to build only after dependency installation succeeds', async () => {
  const project = files({
    dependencies: { vite: '^6.0.0' },
    scripts: { build: 'vite build' }
  });
  const snapshotFiles = project.map((file, index) => ({
    ...file, sha256: createHash('sha256').update(file.content).digest('hex')
  }));
  const executed = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    executeCommand: async input => {
      executed.push(input.command);
      return {
        success: true, exitCode: 0, stdout: 'ok', stderr: '',
        workspaceExportComplete: true,
        workspaceFiles: snapshotFiles
      };
    }
  });
  assert.deepEqual(executed, [
    'npm install --no-save --package-lock=false --no-audit --no-fund',
    'npm run build'
  ]);
  assert.equal(result.status, 'commands_passed');
  assert.deepEqual(result.stages.map(stage => stage.id), ['install', 'build']);
});

test('build execution stops on source mutation instead of silently accepting it', async () => {
  const snapshotFiles = files({ scripts: { build: 'vite build', test: 'node --test' } })
    .map((file, index) => ({ ...file, sha256: createHash('sha256').update(file.content).digest('hex') }));
  let calls = 0;
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    executeCommand: async () => {
      calls++;
      return {
        success: true, exitCode: 0, workspaceExportComplete: true,
        workspaceFiles: snapshotFiles.map(file => file.path === 'package.json'
          ? { ...file, sha256: 'f'.repeat(64) } : file)
      };
    }
  });
  assert.equal(calls, 1);
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.workspaceIntegrityStatus, 'failed');
  assert.equal(result.buildCommandStatus, 'inconclusive');
  assert.deepEqual(result.stages[0].sourceMutations, ['package.json']);
});

test('build execution preserves unknown when the runner cannot fully export the workspace', async () => {
  const snapshotFiles = files({ scripts: { build: 'vite build' } })
    .map((file, index) => ({ ...file, sha256: createHash('sha256').update(file.content).digest('hex') }));
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    executeCommand: async () => ({
      success: true, exitCode: 0, workspaceExportComplete: false,
      workspaceFiles: snapshotFiles
    })
  });
  assert.equal(result.status, 'inconclusive');
  assert.equal(result.workspaceIntegrityStatus, 'unknown');
  assert.equal(result.buildCommandStatus, 'unknown');
  assert.equal(result.stages[0].commandStatus, 'passed');
  assert.equal(result.stages[0].workspaceIntegrityStatus, 'unknown');
  assert.equal(result.stages[0].status, 'inconclusive');
});


test('build failure classification gives bounded actionable guidance without guessing', () => {
  assert.equal(classifyNinjaBuildFailure({ stderr: 'TS2322: Type string is not assignable', exitCode: 2 }).category, 'type_error');
  assert.equal(classifyNinjaBuildFailure({ stderr: 'Cannot find module react', exitCode: 1 }).category, 'dependency_missing');
  assert.equal(classifyNinjaBuildFailure({ stderr: 'SyntaxError: Unexpected token', exitCode: 1 }).category, 'syntax_error');
  assert.equal(classifyNinjaBuildFailure({ stdout: 'not ok 3 - combat damage', exitCode: 1 }).category, 'test_failure');
  assert.equal(classifyNinjaBuildFailure({ stderr: 'opaque failure', exitCode: 1 }).category, 'command_failed');
});

test('failed command remains failed even when workspace export is incomplete', async () => {
  const snapshotFiles = files({ scripts: { build: 'vite build' } })
    .map((file, index) => ({ ...file, sha256: createHash('sha256').update(file.content).digest('hex') }));
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    executeCommand: async () => ({
      success: false, exitCode: 1, stderr: 'TS2322: Type mismatch',
      workspaceExportComplete: false, workspaceFiles: []
    })
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.stages[0].status, 'failed');
  assert.equal(result.stages[0].commandStatus, 'failed');
  assert.equal(result.stages[0].workspaceIntegrityStatus, 'unknown');
  assert.equal(result.stages[0].failure.category, 'type_error');
});


test('build artifact validator accepts exact bounded dist bytes and derives a deterministic media type', () => {
  const bundle = validateNinjaBuildArtifactBundle({
    complete: true,
    files: [{
      path: 'dist/index.html',
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
      size: 5,
      contentBase64: 'aGVsbG8='
    }]
  });
  assert.equal(bundle.status, 'captured');
  assert.equal(bundle.totalBytes, 5);
  assert.equal(bundle.files[0].mediaType, 'text/html; charset=utf-8');
  assert.equal(Buffer.from(bundle.files[0].bytes).toString('utf8'), 'hello');
});

test('build artifact validator preserves binary media types for AVIF and GLB outputs', () => {
  const sha256 = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
  const bundle = validateNinjaBuildArtifactBundle({
    complete: true,
    files: [
      { path: 'dist/hero.avif', sha256, size: 5, contentBase64: 'aGVsbG8=' },
      { path: 'dist/creature.glb', sha256, size: 5, contentBase64: 'aGVsbG8=' }
    ]
  });
  assert.deepEqual(bundle.files.map(file => file.mediaType), ['model/gltf-binary', 'image/avif']);
});

test('build artifact validator never promotes incomplete, path-traversing or tampered output', () => {
  assert.deepEqual(validateNinjaBuildArtifactBundle({ complete: false, files: [] }), {
    status: 'inconclusive', reason: 'BUILD_ARTIFACT_EXPORT_INCOMPLETE'
  });
  assert.deepEqual(validateNinjaBuildArtifactBundle({ complete: true, files: [] }), {
    status: 'not_captured', reason: 'BUILD_OUTPUT_NOT_FOUND'
  });
  assert.throws(() => validateNinjaBuildArtifactBundle({
    complete: true,
    files: [{ path: 'dist/../secret.txt', sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', size: 5, contentBase64: 'aGVsbG8=' }]
  }), /BUILD_ARTIFACT_FILE_INVALID/);
  assert.throws(() => validateNinjaBuildArtifactBundle({
    complete: true,
    files: [{ path: 'dist/index.html', sha256: '0'.repeat(64), size: 5, contentBase64: 'aGVsbG8=' }]
  }), /BUILD_ARTIFACT_HASH_MISMATCH/);
});


test('dependency-free standalone HTML games get a deterministic build plan without npm', () => {
  const html = '<!doctype html><html><head><title>Snake</title><style>body{margin:0}</style></head><body><canvas id="game"></canvas><script>document.title="Snake";</script></body></html>';
  const plan = createNinjaBuildPlan({ files: [{ path: 'index.html', content: html }] });
  assert.equal(plan.mode, 'standalone_html');
  assert.equal(plan.packageManager, 'standalone_html');
  assert.equal(plan.dependencyInstallMode, 'not_required');
  assert.deepEqual(plan.commands, []);
  assert.equal(plan.digest, createNinjaBuildPlan({ files: [{ path: 'index.html', content: html }] }).digest);
});

test('standalone HTML fallback refuses external scripts, stylesheets and runtime network dependencies', () => {
  const cases = [
    '<html><body><script src="/game.js"></script></body></html>',
    '<html><head><link rel="stylesheet" href="style.css"></head><body></body></html>',
    '<html><body><script>fetch("/state.json")</script></body></html>',
    '<html><body><script>import("./game.js")</script></body></html>'
  ];
  for (const html of cases) {
    assert.throws(() => createNinjaBuildPlan({ files: [{ path: 'index.html', content: html }] }),
      /BUILD_STANDALONE_HTML_EXTERNAL_DEPENDENCY/);
  }
  assert.throws(() => createNinjaBuildPlan({ files: [{ path: 'index.html', content: '<html><body>incomplete' }] }),
    /BUILD_STANDALONE_HTML_INVALID/);
});

test('standalone HTML build verifies snapshot hashes without starting npm or a shell command', async () => {
  const html = '<!doctype html><html><head><title>Snake</title></head><body><canvas id="game"></canvas><script>document.title="Snake";</script></body></html>';
  const snapshotFiles = [{ path: 'index.html', content: html,
    sha256: createHash('sha256').update(html).digest('hex') }];
  const events = [];
  const result = await runNinjaBuildPlan({
    files: snapshotFiles,
    workspaceRevision: 12,
    emit: event => events.push(event)
  });
  assert.equal(result.mode, 'standalone_html');
  assert.equal(result.status, 'commands_passed');
  assert.equal(result.buildCommandStatus, 'passed');
  assert.equal(result.workspaceIntegrityStatus, 'verified');
  assert.equal(result.workspaceRevision, 12);
  assert.deepEqual(result.stages.map(stage => stage.id), ['standalone_html']);
  assert.ok(events.some(event => event.type === 'build.command_completed' &&
    event.command === 'standalone_html' && event.status === 'passed'));
});

test('standalone HTML projects are served as-is: static files become the artifact without a container', async () => {
  const { standaloneArtifactBundle, validateNinjaBuildArtifactBundle } = await import('../src/build/ninja-build-plan.mjs');
  const bundle = standaloneArtifactBundle({ files: [
    { path: 'index.html', content: '<!doctype html><title>Snake</title><link rel="stylesheet" href="style.css"><script src="game.js"></script>' },
    { path: 'style.css', content: 'body{margin:0}' }, { path: 'game.js', content: 'let score = 0;' },
    { path: 'tests/game.test.js', content: 'x' }, { path: 'package.json', content: '{}' }, { path: 'README.md', content: '# x' }
  ], binaryAssets: [{ path: 'public/assets/head.png', contentBase64: Buffer.from([137, 80, 78, 71]).toString('base64') }] });
  assert.deepEqual(bundle.files.map(file => file.path).sort(), ['dist/game.js', 'dist/index.html', 'dist/public/assets/head.png', 'dist/style.css']);
  const validated = validateNinjaBuildArtifactBundle(bundle);
  assert.equal(validated.status, 'captured');
  assert.equal(Buffer.from(bundle.files.find(file => file.path === 'dist/index.html').contentBase64, 'base64').toString(), '<!doctype html><title>Snake</title><link rel="stylesheet" href="style.css"><script src="game.js"></script>');
});

test('standalone HTML may load its own project scripts by relative path, never missing or remote ones', () => {
  const html = '<!doctype html><html><head><title>Ash</title></head><body><canvas></canvas><script src="nyaninja-kit.js"></script><script src="./game.js?v=2"></script></body></html>';
  const files = [{ path: 'index.html', content: html }, { path: 'nyaninja-kit.js', content: 'window.NyaKit={};' }, { path: 'game.js', content: 'void 0;' }];
  assert.equal(createNinjaBuildPlan({ files }).mode, 'standalone_html');
  assert.equal(createNinjaBuildPlan({ files: [{ path: 'index.html', content: '<!doctype html><html><head><script src="https://cdn.tailwindcss.com/"></script></head><body></body></html>' }] }).mode, 'standalone_html');
  assert.equal(workspaceHasBuildTarget([{ path: 'math.js' }, { path: 'math.test.mjs' }]), false);
  assert.equal(workspaceHasBuildTarget([{ path: 'index.html' }]), true);
  for (const bad of ['<script src="missing.js"></script>', '<script src="https://cdn.example/x.js"></script>', '<script src="//cdn.example/x.js"></script>', '<script src="../secret.js"></script>']) {
    const page = '<html><body>' + bad + '</body></html>';
    assert.throws(() => createNinjaBuildPlan({ files: [{ path: 'index.html', content: page }, ...files.slice(1)] }), /BUILD_STANDALONE_HTML_EXTERNAL_DEPENDENCY/);
  }
});

test('a product turn builds the nested app instead of a leftover root game', () => {
  const files = [
    { path: 'index.html', content: '<html><body>Askvakt</body></html>' },
    { path: 'flowly-app/package.json', content: '{"name":"flowly"}' },
    { path: 'flowly-app/src/App.tsx', content: 'export default function App(){return null}' }
  ];
  assert.equal(selectBuildRoot(files, { productTask: true, taskText: 'Bygg en komplett webbapp som heter Flowly' }), 'flowly-app');
  assert.equal(selectBuildRoot(files, { productTask: false, taskText: 'Fortsätt spelet' }), '');
  assert.deepEqual(filesForBuildRoot(files, 'flowly-app').map(file => file.path), ['package.json', 'src/App.tsx']);
});
