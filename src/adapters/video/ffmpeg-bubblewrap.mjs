import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { open, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createVideoAdapterCapabilities,
  createVideoFrameManifest
} from '../../reality/video-frame-manifest.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const MAX_INPUT_BYTES = 512 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_FRAMES = 240;
const MAX_DIMENSION = 1280;
const MAX_DURATION_MS = 120_000;

function validateOptions(options) {
  const {
    fps = 2, maxFrames = 120, width = 640, height = 360,
    timeoutMs = 30_000, maxInputBytes = MAX_INPUT_BYTES,
    maxOutputBytes = MAX_OUTPUT_BYTES
  } = options;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 12 ||
      !Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > MAX_FRAMES ||
      !Number.isInteger(width) || width < 16 || width > MAX_DIMENSION ||
      !Number.isInteger(height) || height < 16 || height > MAX_DIMENSION ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000 ||
      !Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1 || maxInputBytes > MAX_INPUT_BYTES ||
      !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > MAX_OUTPUT_BYTES) {
    throw new Error('VIDEO_DECODER_BUDGET_INVALID');
  }
  const frameBytes = width * height * 4;
  if (frameBytes * maxFrames > maxOutputBytes) throw new Error('VIDEO_DECODER_OUTPUT_BUDGET_INVALID');
  return { fps, maxFrames, width, height, timeoutMs, maxInputBytes, maxOutputBytes, frameBytes };
}

/** Fixed argv only: no shell, user-supplied filter, codec, protocol or output path. */
export function buildBubblewrapFfmpegArgs({
  inputPath, fps = 2, maxFrames = 120, width = 640, height = 360,
  startMs = 0, durationMs = MAX_DURATION_MS, ffmpegPath = '/usr/bin/ffmpeg'
} = {}) {
  const limits = validateOptions({ fps, maxFrames, width, height });
  if (typeof inputPath !== 'string' || !inputPath.startsWith('/') ||
      !Number.isFinite(startMs) || startMs < 0 ||
      !Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_DURATION_MS ||
      !['/usr/bin/ffmpeg', '/bin/ffmpeg'].includes(ffmpegPath)) {
    throw new Error('VIDEO_DECODER_ARGUMENT_INVALID');
  }
  const filter = [
    'fps=' + fps,
    'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease',
    'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2',
    'showinfo'
  ].join(',');
  return [
    '--die-with-parent', '--new-session',
    '--unshare-user', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts',
    '--disable-userns', '--uid', '65534', '--gid', '65534', '--cap-drop', 'ALL',
    '--clearenv',
    '--ro-bind', '/usr', '/usr',
    '--ro-bind', '/bin', '/bin',
    '--ro-bind', '/lib', '/lib',
    '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache',
    '--ro-bind-try', '/etc/localtime', '/etc/localtime',
    '--dir', '/etc', '--dir', '/input',
    '--dev', '/dev', '--proc', '/proc',
    '--size', '16777216', '--tmpfs', '/tmp',
    '--ro-bind', inputPath, '/input/source',
    '--setenv', 'PATH', '/usr/bin:/bin',
    '--setenv', 'HOME', '/tmp',
    '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'LANG', 'C',
    '--',
    '/usr/bin/prlimit', '--cpu=20', '--as=4294967296',
    '--fsize=1', '--nproc=32', '--nofile=64',
    '--',
    ffmpegPath,
    '-hide_banner', '-nostdin', '-loglevel', 'info',
    '-copyts',
    ...(startMs > 0 ? ['-ss', String(startMs / 1000)] : []),
    '-i', '/input/source',
    '-t', String(durationMs / 1000),
    '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', filter,
    '-frames:v', String(limits.maxFrames),
    '-fps_mode', 'passthrough',
    '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'
  ];
}

/** Parse FFmpeg showinfo's decoder PTS and time_base; never substitute requested seek times. */
export function parseFfmpegShowInfo(stderr) {
  if (typeof stderr !== 'string') throw new Error('VIDEO_DECODER_DIAGNOSTICS_INVALID');
  const timeBaseMatch = stderr.match(/config in time_base:\s*(\d+)\/(\d+)/);
  if (!timeBaseMatch) throw new Error('VIDEO_DECODER_TIME_BASE_MISSING');
  const numerator = Number(timeBaseMatch[1]), denominator = Number(timeBaseMatch[2]);
  if (!Number.isSafeInteger(numerator) || numerator <= 0 ||
      !Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new Error('VIDEO_DECODER_TIME_BASE_INVALID');
  }
  const rows = [...stderr.matchAll(/\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:[^\s]+/g)];
  if (!rows.length) throw new Error('VIDEO_DECODER_PTS_MISSING');
  return rows.map((match, index) => {
    const frameIndex = Number(match[1]), pts = Number(match[2]);
    if (frameIndex !== index || !Number.isSafeInteger(pts) || pts < 0) {
      throw new Error('VIDEO_DECODER_PTS_INVALID');
    }
    const ptsMs = pts * numerator * 1000 / denominator;
    if (!Number.isFinite(ptsMs) || (index && ptsMs <= 0)) throw new Error('VIDEO_DECODER_PTS_INVALID');
    return { frameIndex, ptsMs };
  });
}

function runDecoder(command, args, { timeoutMs, maxOutputBytes }) {
  return new Promise((resolvePromise, reject) => {
    const stdout = [], stderr = [];
    let stdoutBytes = 0, stderrBytes = 0, settled = false, timedOut = false, overflow = false;
    const child = spawn(command, args, {
      env: { PATH: '/usr/bin:/bin', HOME: '/tmp', LANG: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true
    });
    const kill = () => {
      if (child.pid && process.platform !== 'win32') {
        try { process.kill(-child.pid, 'SIGKILL'); return; } catch {}
      }
      try { child.kill('SIGKILL'); } catch {}
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolvePromise(result);
    };
    child.stdout.on('data', chunk => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxOutputBytes) { overflow = true; kill(); return; }
      stdout.push(chunk);
    });
    child.stderr.on('data', chunk => {
      stderrBytes += chunk.length;
      if (stderrBytes > 1024 * 1024) { overflow = true; kill(); return; }
      stderr.push(chunk);
    });
    child.once('error', error => finish(new Error(
      error.code === 'ENOENT' ? 'VIDEO_DECODER_BWRAP_UNAVAILABLE' : 'VIDEO_DECODER_PROCESS_FAILED'
    )));
    child.once('close', (code, signal) => {
      if (timedOut) return finish(new Error('VIDEO_DECODER_TIMEOUT'));
      if (overflow) return finish(new Error('VIDEO_DECODER_OUTPUT_LIMIT'));
      if (code !== 0) return finish(new Error('VIDEO_DECODER_EXECUTION_FAILED:' + (signal ?? code)));
      finish(null, {
        bytes: Buffer.concat(stdout, stdoutBytes),
        stderr: Buffer.concat(stderr, stderrBytes).toString('utf8')
      });
    });
  });
}

/**
 * Host-side adapter. The Worker never imports this module. The input is copied
 * into a private temp directory, digest-checked, mounted read-only, and decoded
 * by a fixed FFmpeg argv inside Bubblewrap's network/PID/mount namespaces.
 */
export function createBubblewrapFfmpegDecoder({
  bwrapPath = 'bwrap', decoderVersion = 'unknown',
  adapterId = 'decoder/ffmpeg-bubblewrap-v1'
} = {}) {
  if (typeof bwrapPath !== 'string' || !bwrapPath.trim() ||
      typeof decoderVersion !== 'string' || !decoderVersion.trim()) {
    throw new Error('VIDEO_DECODER_CONFIG_INVALID');
  }
  return Object.freeze({
    id: adapterId,
    async decode({
      sourcePath, sourceDigest, fps = 2, maxFrames = 120,
      width = 640, height = 360, startMs = 0, durationMs = MAX_DURATION_MS,
      timeoutMs = 30_000, maxInputBytes = MAX_INPUT_BYTES,
      maxOutputBytes = MAX_OUTPUT_BYTES
    } = {}) {
      if (process.platform !== 'linux') throw new Error('VIDEO_DECODER_LINUX_REQUIRED');
      if (!digestPattern.test(sourceDigest ?? '') || typeof sourcePath !== 'string' || !sourcePath.trim()) {
        throw new Error('VIDEO_DECODER_SOURCE_INVALID');
      }
      const limits = validateOptions({ fps, maxFrames, width, height, timeoutMs, maxInputBytes, maxOutputBytes });
      if (!Number.isFinite(startMs) || startMs < 0 || !Number.isFinite(durationMs) ||
          durationMs <= 0 || durationMs > MAX_DURATION_MS) throw new Error('VIDEO_DECODER_WINDOW_INVALID');
      const absoluteSource = resolve(sourcePath);
      let sourceHandle;
      try {
        // Inspect and read the same opened inode; O_NOFOLLOW prevents a
        // regular-file-to-symlink swap between validation and content read.
        sourceHandle = await open(absoluteSource, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      } catch (error) {
        if (error?.code === 'ELOOP') throw new Error('VIDEO_DECODER_SOURCE_LIMIT_INVALID');
        throw error;
      }
      try {
        const sourceStat = await sourceHandle.stat();
        if (!sourceStat.isFile() || sourceStat.size < 1 ||
            sourceStat.size > limits.maxInputBytes) throw new Error('VIDEO_DECODER_SOURCE_LIMIT_INVALID');
        const sourceBytes = await sourceHandle.readFile();
        if (sourceBytes.length !== sourceStat.size || sha256(sourceBytes) !== sourceDigest) {
          throw new Error('VIDEO_DECODER_SOURCE_DIGEST_MISMATCH');
        }

        const directory = await mkdtemp(join(tmpdir(), 'nyaninja-video-'));
        try {
          const inputPath = join(directory, 'source.media');
        await writeFile(inputPath, sourceBytes, { flag: 'wx', mode: 0o400 });
        const args = buildBubblewrapFfmpegArgs({
          inputPath, fps, maxFrames, width, height, startMs, durationMs
        });
        // FFmpeg duration is bounded by an output frame cap and a wall-clock timeout.
        const execution = await runDecoder(bwrapPath, args, {
          timeoutMs, maxOutputBytes: limits.maxOutputBytes
        });
        const pts = parseFfmpegShowInfo(execution.stderr);
        const frameCount = execution.bytes.length / limits.frameBytes;
        if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > maxFrames || pts.length !== frameCount) {
          throw new Error('VIDEO_DECODER_FRAME_COUNT_MISMATCH');
        }
        const frames = [];
        for (let index = 0; index < frameCount; index++) {
          const data = execution.bytes.subarray(index * limits.frameBytes, (index + 1) * limits.frameBytes);
          frames.push({
            frameIndex: index, ptsMs: pts[index].ptsMs,
            sha256: sha256(data), byteLength: data.length,
            width, height, data: new Uint8Array(data)
          });
        }
        const capabilities = createVideoAdapterCapabilities({
          adapterId: this.id, decoder: 'ffmpeg', decoderVersion,
          canDecodeVideo: true, maxFps: 12, supportsKeyframeExtract: true,
          sandboxing: 'declared'
        });
        const manifest = createVideoFrameManifest({
          sourceDigest, decoder: 'ffmpeg', decoderVersion,
          frames: frames.map(({ frameIndex, ptsMs, data }) => ({
            frameIndex, ptsMs, data
          })),
          maxFrames, maxTotalBytes: limits.maxOutputBytes
        });
        return Object.freeze({
          frames: Object.freeze(frames.map(frame => Object.freeze(frame))),
          manifest, capabilities,
          isolation: Object.freeze({
            requested: 'bubblewrap-user-pid-network-mount-namespaces',
            trust: 'unverified_until_core_boundary_probe',
            network: 'unshared',
            hostFallback: false
          })
        });
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      } finally {
        await sourceHandle.close();
      }
    }
  });
}
