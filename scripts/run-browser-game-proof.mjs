import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createRuntimeTriggeredCaptureBuffer } from '../src/reality/runtime-capture.mjs';
import { appendRuntimeCaptureEvidence } from '../src/reality/runtime-capture-ledger.mjs';
import { createEvidencePacket, verifyEvidencePacket, appendEvidencePacket } from '../src/reality/evidence-packet.mjs';
import { createEvidenceLedger, verifyEvidenceJournal } from '../src/core/evidence-ledger.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { createRuntimeStateGate } from '../src/reality/runtime-state-gate.mjs';
import { createPlaywrightCanvasCaptureAdapter } from '../src/adapters/game/playwright-canvas-capture.mjs';
import { createPlaywrightEngineXrayAdapter } from '../src/adapters/game/playwright-engine-xray.mjs';
import {
  runGameSkepticRatchetBridge,
  verifyGameSkepticRatchetBridge
} from '../src/reality/game-skeptic-ratchet-bridge.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = resolve(ROOT, 'fixtures/browser-game');
const OUTPUT_DIR = resolve(ROOT, 'artifacts/browser-game');
const OUTPUT = resolve(ROOT, 'artifacts/browser-game-proof.json');
const sha = value => createHash('sha256').update(value).digest('hex');
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' :
  JSON.stringify(value);
const digest = value => sha(canonical(value));

const FIX_FIND = `// BUG (intentional): the cooldown deadline is written but never enforced.
    state.attacks += 1;`;
const FIX_REPLACE = `// Fixed: reject attacks before the deterministic cooldown deadline.
    if (state.clockMs < state.cooldownUntil) return getState();
    state.attacks += 1;`;

async function runRuntimeCaptureProof({ browser, baseUrl, runId, missionId }) {
  if (typeof missionId !== 'string' || !missionId.startsWith(runId + ':')) throw new Error('RUNTIME_CAPTURE_MISSION_ID_INVALID');
  const context = await browser.newContext({ viewport: { width: 640, height: 480 } });
  const page = await context.newPage();
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 12, preRollMs: 100, postRollMs: 200,
    maxFrameBytes: 4 * 640 * 360,
    maxRetainedBytes: 8 * 4 * 640 * 360
  });
  const gate = createRuntimeStateGate({ antiHitCooldownMs: 500 });
  const pngFrames = new Map();
  const xraySamples = new Map();
  const captureAdapter = createPlaywrightCanvasCaptureAdapter({
    page, selector: '#arena', captureBuffer: buffer
  });
  const xrayAdapter = createPlaywrightEngineXrayAdapter({ page });

  async function sample(tick, inputEvent = null) {
    const state = await page.evaluate(() => window.__NINJA_GAME__.getState());
    if (state.tick !== tick) throw new Error('RUNTIME_CAPTURE_GAME_TICK_MISMATCH');
    const timestampMs = state.clockMs;
    const xray = await xrayAdapter.sample({ tick, timestampMs });
    xraySamples.set(tick, xray);
    const dataUrl = await page.evaluate(() => document.querySelector('#arena')?.toDataURL('image/png'));
    const pngPrefix = 'data:image/png;base64,';
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(pngPrefix)) {
      throw new Error('RUNTIME_CAPTURE_PNG_DATA_URL_INVALID');
    }
    const pngBytes = Buffer.from(dataUrl.slice(pngPrefix.length), 'base64');
    if (pngBytes.length < 64 || pngBytes.length > 8 * 1024 * 1024 ||
        !pngBytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
        pngBytes.readUInt32BE(16) !== 640 || pngBytes.readUInt32BE(20) !== 360) {
      throw new Error('RUNTIME_CAPTURE_PNG_PAYLOAD_INVALID');
    }
    pngFrames.set(tick, pngBytes);
    const frameArtifact = {
      format: 'image/png', tick, timestampMs,
      sha256: sha(pngBytes), byteLength: pngBytes.length
    };
    const telemetry = {
      tick, timestampMs,
      input: { buttons: inputEvent ? [inputEvent.code] : [] },
      player: {
        position: { x: state.player.x, y: state.player.y, z: 0 },
        velocity: { x: state.player.vx, y: state.player.vy, z: 0 },
        hp: 100, maxHp: 100
      },
      renderer: { fps: 60, frameTimeMs: 16.67, drawCalls: 1, activeLights: 0 },
      collisionEvents: state.collisionEvents,
      frameArtifact,
      engineXray: {
        mode: xray.snapshot.mode,
        tick, timestampMs,
        snapshotSha256: xray.snapshot.snapshotSha256,
        overlaySha256: xray.overlay.overlaySha256
      }
    };
    const sampled = await captureAdapter.sample({
      tick, timestampMs, telemetry,
      inputEvents: inputEvent ? [inputEvent] : []
    });
    const gateResult = gate.evaluate({
      tick, timestampMs, state, telemetry, frame: sampled.frame,
      movementHeld: false
    });
    return { state, timestampMs, gateResult, completed: sampled.completed, xray };
  }

  try {
    await page.goto(baseUrl, { waitUntil: 'load' });
    await page.evaluate(() => window.__NINJA_GAME__.reset(17));
    await sample(0);

    await page.keyboard.press('Space');
    const firstInput = gate.recordInputEvent({
      tick: 1, timestampMs: 100, type: 'keydown', code: 'Space', value: true
    });
    const first = await sample(1, firstInput);
    if (first.gateResult.status !== 'clear') throw new Error('RUNTIME_CAPTURE_FIRST_ATTACK_UNEXPECTED_GATE');

    await page.keyboard.press('Space');
    const secondInput = gate.recordInputEvent({
      tick: 2, timestampMs: 200, type: 'keydown', code: 'Space', value: true
    });
    const second = await sample(2, secondInput);
    const antiHit = second.gateResult.events.find(event => event.code === 'ANTI_HIT_FAILURE');
    if (!antiHit) throw new Error('RUNTIME_CAPTURE_ANTI_HIT_GATE_NOT_TRIGGERED');
    if (!second.xray.snapshot.collisionEvents.some(event =>
      event.entityA === 'player-1' && event.entityB === 'wall-1' && event.penetration > 0)) {
      throw new Error('ENGINE_XRAY_KNOWN_COLLISION_NOT_OBSERVED');
    }
    if (!second.xray.overlay.primitives.some(item =>
      item.type === 'collision-normal' && item.entityB === 'wall-1')) {
      throw new Error('ENGINE_XRAY_COLLISION_OVERLAY_MISSING');
    }
    const triggerResult = buffer.trigger(antiHit);
    if (triggerResult.status !== 'capturing') throw new Error('RUNTIME_CAPTURE_TRIGGER_NOT_ACCEPTED');

    await page.evaluate(() => window.__NINJA_GAME__.step({ advanceMs: 100 }));
    const postOne = await sample(3);
    if (postOne.completed.length !== 0) throw new Error('RUNTIME_CAPTURE_POST_ROLL_FLUSHED_EARLY');
    await page.evaluate(() => window.__NINJA_GAME__.step({ advanceMs: 100 }));
    const post = await sample(4);
    if (post.completed.length !== 1) throw new Error('RUNTIME_CAPTURE_POST_ROLL_NOT_FLUSHED');
    const capture = post.completed[0];
    const collisionFrame = capture.frames.find(frame => frame.tick === 2);
    if (!collisionFrame) throw new Error('ENGINE_XRAY_COLLISION_FRAME_MISSING');
    const overlayPixelOffset = (180 * collisionFrame.width + 350) * 4;
    const overlayPixel = collisionFrame.data.subarray(overlayPixelOffset, overlayPixelOffset + 3);
    if (!(overlayPixel[0] > 200 && overlayPixel[1] < 150 && overlayPixel[2] > 100)) {
      throw new Error('ENGINE_XRAY_OVERLAY_NOT_PRESENT_IN_CAPTURE_PIXELS');
    }
    if (capture.frames.length !== 4 || capture.inputEvents.length !== 2 ||
        capture.timeline[1].gateTrigger?.code !== 'ANTI_HIT_FAILURE' ||
        capture.timeline[1].eventSeq !== antiHit.eventSeq ||
        !capture.timeline.every(row => row.engineXray?.tick === row.tick &&
          row.engineXray?.timestampMs === row.timestampMs)) {
      throw new Error('RUNTIME_CAPTURE_EVIDENCE_BINDING_INVALID');
    }

    const imageDirectory = resolve(OUTPUT_DIR, 'runtime-capture');
    await mkdir(imageDirectory, { recursive: true });
    const imageArtifacts = [];
    for (const frame of capture.frames) {
      const pngBytes = pngFrames.get(frame.tick);
      const artifact = capture.timeline.find(row => row.tick === frame.tick)?.frameArtifact;
      if (!pngBytes || !artifact || sha(pngBytes) !== artifact.sha256 ||
          pngBytes.length !== artifact.byteLength) {
        throw new Error('RUNTIME_CAPTURE_PNG_ARTIFACT_BINDING_INVALID');
      }
      const filename = 'frame-' + String(frame.tick).padStart(6, '0') + '.png';
      const filePath = resolve(imageDirectory, filename);
      await writeFile(filePath, pngBytes);
      const persisted = await readFile(filePath);
      if (sha(persisted) !== artifact.sha256) {
        throw new Error('RUNTIME_CAPTURE_PNG_PERSISTENCE_DIGEST_MISMATCH');
      }
      imageArtifacts.push({
        tick: frame.tick, file: 'runtime-capture/' + filename,
        sha256: artifact.sha256, byteLength: artifact.byteLength
      });
    }

    const packet = createEvidencePacket({
      capture,
      missionId,
      imageArtifacts,
      engineXraySamples: capture.frames.map(frame => xraySamples.get(frame.tick))
    });
    if (!verifyEvidencePacket(packet) || packet.missionId !== missionId) throw new Error('EVIDENCE_PACKET_VERIFICATION_FAILED');
    const packetPath = resolve(OUTPUT_DIR, 'runtime-capture/evidence-packet.json');
    await writeFile(packetPath, JSON.stringify(packet, null, 2) + '\n', 'utf8');
    const persistedPacket = JSON.parse(await readFile(packetPath, 'utf8'));
    if (!verifyEvidencePacket(persistedPacket) ||
        persistedPacket.packetSha256 !== packet.packetSha256) {
      throw new Error('EVIDENCE_PACKET_ARTIFACT_INVALID');
    }

    const captureJournal = new RunJournal({
      runId: runId + '-runtime-capture', store: memoryJournalStore()
    });
    const captureLedger = createEvidenceLedger({ journal: captureJournal });
    const ledgerEntry = await appendRuntimeCaptureEvidence({
      ledger: captureLedger,
      runId: runId + '-runtime-capture',
      projectId: 'fixtures/browser-game',
      missionId,
      capture
    });
    const packetEntry = await appendEvidencePacket({
      ledger: captureLedger,
      runId: runId + '-runtime-capture',
      projectId: 'fixtures/browser-game',
      missionId,
      packet
    });
    const ledgerVerification = await verifyEvidenceJournal(captureJournal);
    if (ledgerVerification.integrity !== 'verified' || ledgerVerification.entriesChecked !== 2 ||
        ledgerEntry.evidence.missionId !== missionId || packetEntry.evidence.missionId !== missionId ||
        !ledgerEntry.evidence.references.some(ref => ref.kind === 'engine-xray-snapshot') ||
        !ledgerEntry.evidence.references.some(ref => ref.kind === 'engine-xray-overlay') ||
        !packetEntry.evidence.references.some(ref => ref.kind === 'runtime-frame-png')) {
      throw new Error('RUNTIME_CAPTURE_LEDGER_VERIFICATION_FAILED');
    }

    const summary = {
      schema: 'nyaninja/playwright-runtime-capture-proof/v1',
      status: 'passed',
      missionId,
      trigger: capture.trigger,
      frameCount: capture.frameCount,
      inputEventCount: capture.inputEventCount,
      firstTick: capture.firstTick,
      lastTick: capture.lastTick,
      timeline: capture.timeline,
      frameDigests: capture.frames.map(frame => ({
        tick: frame.tick, timestampMs: frame.timestampMs, sha256: frame.sha256
      })),
      imageArtifacts,
      evidenceSha256: capture.evidenceSha256,
      evidencePacket: {
        packetSha256: packet.packetSha256,
        file: 'runtime-capture/evidence-packet.json',
        filmstripFrames: packet.filmstrip.length,
        criticFindings: packet.criticFindings.map(item => ({ code: item.code, tick: item.tick }))
      },
      gateEventSeq: antiHit.eventSeq,
      engineXray: {
        mode: second.xray.snapshot.mode,
        tick: second.xray.snapshot.tick,
        collisionCount: second.xray.snapshot.collisionEvents.length,
        snapshotSha256: second.xray.snapshot.snapshotSha256,
        overlaySha256: second.xray.overlay.overlaySha256,
        capturedOverlayFrameSha256: capture.frames.find(frame => frame.tick === 2)?.sha256,
        snapshot: second.xray.snapshot,
        overlay: second.xray.overlay
      },
      ledgerEvidenceId: ledgerEntry.evidence.evidenceId,
      ledgerReceiptId: ledgerEntry.receipt.id,
      packetEvidenceId: packetEntry.evidence.evidenceId,
      packetReceiptId: packetEntry.receipt.id,
      ledgerIntegrity: ledgerVerification.integrity,
      ledgerAuthenticity: ledgerVerification.authenticity
    };
    const proofPath = resolve(OUTPUT_DIR, 'runtime-capture-proof.json');
    await writeFile(proofPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
    const persistedProof = JSON.parse(await readFile(proofPath, 'utf8'));
    if (persistedProof.evidenceSha256 !== capture.evidenceSha256 ||
        persistedProof.engineXray?.snapshotSha256 !== second.xray.snapshot.snapshotSha256) {
      throw new Error('RUNTIME_CAPTURE_PROOF_ARTIFACT_INVALID');
    }
    return summary;
  } finally {
    await context.close();
  }
}

async function main() {
  const runId = 'browser-game-' + randomUUID();
  const missionId = runId + ':browser-game-proof';
  const html = await readFile(resolve(TARGET, 'index.html'), 'utf8');
  const vulnerableSource = await readFile(resolve(TARGET, 'game.js'), 'utf8');
  const candidateInput = process.env.NYANINJA_BROWSER_GAME_CANDIDATE_FILE ?? null;
  let fixedSource;
  let candidateOrigin = 'deterministic-fixture-adapter';
  let candidateInputSha256 = null;
  let candidateInputPath = null;
  if (candidateInput) {
    const candidatePath = await realpath(resolve(ROOT, candidateInput));
    const candidateRelativePath = relative(ROOT, candidatePath);
    if (!candidateRelativePath || candidateRelativePath === '..' || candidateRelativePath.startsWith('../') || candidateRelativePath.startsWith('..\\')) {
      throw new Error('BROWSER_GAME_CANDIDATE_PATH_OUTSIDE_REPOSITORY');
    }
    candidateInputPath = candidateRelativePath.split(String.fromCharCode(92)).join('/');
    const candidateBytes = await readFile(candidatePath);
    candidateInputSha256 = sha(candidateBytes);
    const expectedCandidateSha256 = process.env.NYANINJA_BROWSER_GAME_CANDIDATE_SHA256;
    if (!/^[a-f0-9]{64}$/.test(expectedCandidateSha256 ?? '') || candidateInputSha256 !== expectedCandidateSha256) {
      throw new Error('BROWSER_GAME_CANDIDATE_INPUT_DIGEST_MISMATCH');
    }
    fixedSource = candidateBytes.toString('utf8');
    candidateOrigin = 'externally-supplied-file';
  } else {
    if (vulnerableSource.split(FIX_FIND).length !== 2) throw new Error('BROWSER_GAME_FIX_ANCHOR_NOT_UNIQUE');
    fixedSource = vulnerableSource.replace(FIX_FIND, FIX_REPLACE);
  }
  if (!fixedSource.trim() || fixedSource.includes(String.fromCharCode(0))) throw new Error('BROWSER_GAME_CANDIDATE_SOURCE_INVALID');
  const sourceDigest = sha(vulnerableSource);
  const fixedSourceDigest = sha(fixedSource);
  const artifactHash = source => sha(Buffer.concat([
    Buffer.from('index.html\0'), Buffer.from(html),
    Buffer.from('\0game.js\0'), Buffer.from(source)
  ]));
  const vulnerableArtifactSha256 = artifactHash(vulnerableSource);
  const fixedArtifactSha256 = artifactHash(fixedSource);

  await rm(OUTPUT_DIR, { recursive: true, force: true });
  await mkdir(OUTPUT_DIR, { recursive: true });
  await mkdir(dirname(OUTPUT), { recursive: true });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    response.setHeader('cache-control', 'no-store');
    // Full Chromium requests a favicon even for this two-file fixture.
    if (url.pathname === '/favicon.ico') {
      response.writeHead(204).end();
      return;
    }
    if (url.pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(url.searchParams.get('candidate') === 'fixed' ? html.replace('/game.js', '/game.js?candidate=fixed') : html);
      return;
    }
    if (url.pathname === '/game.js') {
      const source = url.searchParams.get('candidate') === 'fixed' ? fixedSource : vulnerableSource;
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      response.end(source);
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  const baseUrl = 'http://127.0.0.1:' + address.port;
  const browser = await chromium.launch({
    headless: true, executablePath: process.env.STUDIO_SMOKE_CHROME || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });

  async function runCase({ id, device, candidate = false, intervention = 'none' }) {
    const viewport = device === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 720 };
    const context = await browser.newContext({ viewport, isMobile: device === 'mobile', hasTouch: device === 'mobile' });
    const page = await context.newPage();
    const consoleErrors = [];
    let servedGameSource = null;
    page.on('pageerror', error => consoleErrors.push(String(error.message).slice(0, 300)));
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300));
    });
    const gameResponsePromise = page.waitForResponse(response => new URL(response.url()).pathname === '/game.js');
    await page.addInitScript(mode => {
      window.__NINJA_MUTANT_INPUTS__ = 0;
      if (mode === 'effective-block') {
        window.addEventListener('keydown', event => {
          if (event.code === 'Space') {
            window.__NINJA_MUTANT_INPUTS__ += 1;
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }, true);
      }
    }, intervention);
    await page.goto(baseUrl + (candidate ? '/?candidate=fixed' : '/'), { waitUntil: 'load' });
    const gameResponse = await gameResponsePromise;
    servedGameSource = await gameResponse.body();
    if (intervention === 'ineffective-block') {
      await page.evaluate(() => {
        // Deliberately late negative control: the game's earlier window listener
        // has already handled the key before this mutation attempts to block it.
        window.addEventListener('keydown', event => {
          if (event.code === 'Space') {
            window.__NINJA_MUTANT_INPUTS__ += 1;
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        });
      });
    }
    const contract = await page.evaluate(() => ({
      present: Boolean(window.__NINJA_GAME__),
      methods: ['reset', 'step', 'getState'].every(name => typeof window.__NINJA_GAME__?.[name] === 'function')
    }));
    if (!contract.present || !contract.methods) throw new Error('BROWSER_GAME_RUNTIME_CONTRACT_MISSING');
    await page.evaluate(() => window.__NINJA_GAME__.reset(17));
    await page.evaluate(() => {
      window.__NINJA_TRACE__ = [];
      window.addEventListener('ninja:game-state', event => window.__NINJA_TRACE__.push(event.detail));
    });
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    const observed = await page.evaluate(() => ({ state: window.__NINJA_GAME__.getState(), trace: window.__NINJA_TRACE__ }));
    const state = observed.state;
    const trace = observed.trace;
    const interceptedInputs = await page.evaluate(() => window.__NINJA_MUTANT_INPUTS__ ?? 0);
    const replay = {
      seed: 17,
      actions: [{ key: 'Space', advanceMs: 100 }, { key: 'Space', advanceMs: 100 }],
      state,
      trace
    };
    const replayDigest = digest(replay);
    const screenshotPath = resolve(OUTPUT_DIR, id + '.png');
    await page.screenshot({ path: screenshotPath, fullPage: true });
    const screenshotSha256 = sha(await readFile(screenshotPath));
    const actualSource = servedGameSource?.toString('utf8');
    const expectedSource = candidate ? fixedSource : vulnerableSource;
    if (actualSource !== expectedSource) throw new Error('BROWSER_GAME_SERVED_SOURCE_MISMATCH');
    const result = {
      id, device, candidate, intervention,
      sourceDigest: sha(actualSource),
      artifactSha256: candidate ? fixedArtifactSha256 : vulnerableArtifactSha256,
      contract,
      sentInputs: 2,
      interceptedInputs,
      inputEffect: state.attacks,
      state, replayDigest, screenshotPath: 'artifacts/browser-game/' + id + '.png',
      screenshotSha256, consoleErrors
    };
    await context.close();
    return result;
  }

  try {
    const red = [];
    const blue = [];
    const goodMutants = [];
    const historicalChecks = [];
    const historicalMutants = [];
    const blindspotMutants = [];

    for (const device of ['desktop', 'mobile']) {
      red.push(
        await runCase({ id: 'red-' + device + '-1', device }),
        await runCase({ id: 'red-' + device + '-2', device })
      );
      blue.push(
        await runCase({ id: 'blue-' + device + '-1', device, candidate: true }),
        await runCase({ id: 'blue-' + device + '-2', device, candidate: true })
      );
      goodMutants.push(await runCase({
        id: 'blue-' + device + '-effective-mutant', device, candidate: true, intervention: 'effective-block'
      }));
      historicalChecks.push(await runCase({
        id: 'historical-' + device + '-input-blocked', device, intervention: 'effective-block'
      }));
      historicalMutants.push(await runCase({
        id: 'historical-' + device + '-mutant', device, intervention: 'effective-block'
      }));
      blindspotMutants.push(await runCase({
        id: 'blindspot-' + device + '-ineffective-mutant', device, candidate: true, intervention: 'ineffective-block'
      }));
    }

    for (const row of red) {
      if (row.inputEffect !== 2 || row.state.clockMs !== 200 || row.consoleErrors.length) {
        throw new Error('BROWSER_GAME_COOLDOWN_EXPLOIT_NOT_REPRODUCED');
      }
    }
    for (const device of ['desktop', 'mobile']) {
      const pair = red.filter(row => row.device === device);
      if (pair[0].replayDigest !== pair[1].replayDigest) throw new Error('BROWSER_GAME_RED_REPLAY_NONDETERMINISTIC');
      const fixedPair = blue.filter(row => row.device === device);
      if (fixedPair.some(row => row.inputEffect !== 1 || row.state.clockMs !== 200 || row.consoleErrors.length) ||
          fixedPair[0].replayDigest !== fixedPair[1].replayDigest) {
        throw new Error('BROWSER_GAME_BLUE_REPAIR_NOT_STABLE');
      }
      const effective = goodMutants.find(row => row.device === device);
      if (effective.inputEffect !== 0 || effective.interceptedInputs !== 2) {
        throw new Error('BROWSER_GAME_NEGATIVE_CONTROL_DID_NOT_BLOCK_INPUT');
      }
      const historical = historicalChecks.find(row => row.device === device);
      if (historical.inputEffect !== 0) throw new Error('BROWSER_GAME_HISTORICAL_CONTROL_INVALID');
      const blindspot = blindspotMutants.find(row => row.device === device);
      if (blindspot.inputEffect !== 1 || blindspot.interceptedInputs !== 2) {
        throw new Error('BROWSER_GAME_RATCHET_BLINDSPOT_NOT_REPRODUCED');
      }
    }

    const runtimeCapture = await runRuntimeCaptureProof({ browser, baseUrl, runId, missionId });

    const packet = ({ id, checks, mutants }) => {
      const first = checks[0];
      return {
        schema: 'nyaninja/game-skeptic-proof/v1',
        runId: id,
        sourceDigest: first.sourceDigest,
        artifactSha256: first.artifactSha256,
        checks: checks.map(row => ({
          device: row.device,
          status: row.inputEffect >= 0.05 ? 'passed' : 'failed',
          sourceDigest: row.sourceDigest,
          artifactSha256: row.artifactSha256,
          replayDigest: row.replayDigest,
          inputEffect: row.inputEffect,
          loaded: row.contract.present && row.contract.methods,
          consoleErrors: row.consoleErrors
        })),
        mutants: mutants.map(row => ({
          device: row.device,
          mutation: 'input_capture_block',
          sourceDigest: row.sourceDigest,
          artifactSha256: row.artifactSha256,
          loaded: row.contract.present && row.contract.methods,
          interceptedInputs: row.interceptedInputs,
          status: row.inputEffect === 0 && row.interceptedInputs >= 1 ? 'failed' : 'passed',
          reason: row.inputEffect === 0 && row.interceptedInputs >= 1 ? 'GAME_INPUT_IGNORED' : null,
          mutantReplayDigest: row.replayDigest
        }))
      };
    };

    const goodArtifact = packet({
      id: 'browser-good-fixed-game',
      checks: blue.filter(row => row.id.endsWith('-1')),
      mutants: goodMutants
    });
    const historicalArtifact = packet({
      id: 'browser-historical-input-regression',
      checks: historicalChecks,
      mutants: historicalMutants
    });
    const newExploitArtifact = packet({
      id: 'browser-new-verifier-blindspot',
      checks: blue.filter(row => row.id.endsWith('-1')),
      mutants: blindspotMutants
    });
    const ratchet = await runGameSkepticRatchetBridge({
      goodCorpus: [{ id: 'browser-good-fixed-game', artifact: goodArtifact }],
      exploitCorpus: [{ id: 'browser-historical-input-regression', artifact: historicalArtifact }],
      newExploit: { id: 'browser-new-verifier-blindspot', artifact: newExploitArtifact },
      epoch: 1,
      maxRunMs: 1000
    });
    if (ratchet.status !== 'eligible_for_tcb_review' ||
        !verifyGameSkepticRatchetBridge(ratchet)) {
      throw new Error('BROWSER_GAME_SKEPTIC_RATCHET_REJECTED:' + ratchet.reason);
    }

    const exploitBody = {
      schema: 'nyaninja/browser-game-exploit-capsule/v1',
      runId,
      missionId,
      target: 'fixtures/browser-game',
      sourceDigest,
      artifactSha256: vulnerableArtifactSha256,
      seed: 17,
      actions: [{ key: 'Space', advanceMs: 100 }, { key: 'Space', advanceMs: 100 }],
      invariant: 'at most one attack during a 500ms cooldown window',
      observedAttacks: 2,
      replayDigests: red.map(row => row.replayDigest),
      screenshots: red.map(row => ({ path: row.screenshotPath, sha256: row.screenshotSha256 }))
    };
    const exploitCapsule = { ...exploitBody, capsuleSha256: digest(exploitBody) };
    const changeBody = {
      schema: 'nyaninja/browser-game-change-receipt/v1',
      runId,
      missionId,
      exploitCapsuleSha256: exploitCapsule.capsuleSha256,
      baseline: { sourceDigest, artifactSha256: vulnerableArtifactSha256 },
      candidate: { sourceDigest: fixedSourceDigest, artifactSha256: fixedArtifactSha256 },
      candidateOrigin,
      candidateInputPath,
      candidateInputSha256,
      patchStatus: candidateOrigin === 'deterministic-fixture-adapter' ? 'fixture-exact-match-recorded' : 'not-included-candidate-file-only',
      patch: candidateOrigin === 'deterministic-fixture-adapter' ? [{
        path: 'fixtures/browser-game/game.js',
        expectedSha256: sourceDigest,
        find: FIX_FIND,
        replace: FIX_REPLACE
      }] : [],
      independentBrowserReplay: {
        status: 'passed',
        requiredRuns: 2,
        completedRuns: blue.length,
        replayDigests: blue.map(row => row.replayDigest),
        sourceDigest: fixedSourceDigest,
        artifactSha256: fixedArtifactSha256
      },
      verifierRatchet: {
        status: ratchet.status,
        acceptedForReview: ratchet.acceptedForReview,
        capsuleSha256: ratchet.ratchet.capsuleSha256
      }
    };
    const changeReceipt = { ...changeBody, receiptSha256: digest(changeBody) };
    const body = {
      schema: 'nyaninja/browser-game-proof/v1',
      status: 'passed_pending_human_review',
      runId,
      missionId,
      modelMode: candidateOrigin === 'deterministic-fixture-adapter' ? 'deterministic-fixture-repair-not-live-llm' : 'externally-supplied-candidate-independently-browser-verified',
      candidateOrigin,
      candidateInputSha256,
      target: 'fixtures/browser-game',
      browser: { name: 'chromium', version: browser.version() },
      red: { status: 'exploit_reproduced', runs: red.length, devices: ['desktop', 'mobile'] },
      blue: { status: 'candidate_repaired', runs: blue.length, stable: true },
      negativeControl: { status: 'blocked_as_expected', runs: goodMutants.length },
      verifierRatchet: ratchet,
      runtimeCapture,
      exploitCapsule,
      changeReceipt,
      rawRuns: { red, blue, goodMutants, historicalChecks, historicalMutants, blindspotMutants }
    };
    const proof = { ...body, proofSha256: digest(body) };
    await writeFile(OUTPUT, JSON.stringify(proof, null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify({
      status: proof.status,
      candidateOrigin,
      candidateInputPath,
      candidateInputSha256,
      runId,
      browser: proof.browser,
      redExploitRuns: red.length,
      blueRepairRuns: blue.length,
      stableReplayPairs: 4,
      negativeControlRuns: goodMutants.length,
      ratchet: ratchet.status,
      runtimeCaptureStatus: runtimeCapture.status,
      runtimeCaptureSha256: runtimeCapture.evidenceSha256,
      exploitCapsuleSha256: exploitCapsule.capsuleSha256,
      changeReceiptSha256: changeReceipt.receiptSha256,
      proofSha256: proof.proofSha256,
      output: 'artifacts/browser-game-proof.json'
    }, null, 2) + '\n');
  } finally {
    await browser.close();
    await new Promise(resolveClose => server.close(resolveClose));
  }
}

main().catch(error => {
  process.stderr.write('BROWSER_GAME_PROOF_FAILED: ' + String(error?.stack ?? error) + '\n');
  process.exitCode = 1;
});
