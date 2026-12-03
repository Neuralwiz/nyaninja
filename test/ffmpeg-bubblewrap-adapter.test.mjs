import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import {
  buildBubblewrapFfmpegArgs, parseFfmpegShowInfo,
  createBubblewrapFfmpegDecoder
} from '../../src/adapters/video/ffmpeg-bubblewrap.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('FFmpeg adapter argv is fixed, isolated, bounded and contains no shell', () => {
  const args = buildBubblewrapFfmpegArgs({
    inputPath: '/tmp/private/source.media', fps: 2, maxFrames: 12,
    width: 320, height: 180, durationMs: 5000
  });
  assert.ok(args.includes('--unshare-net'));
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--unshare-user'));
  assert.ok(args.includes('--ro-bind'));
  assert.ok(args.includes('/tmp/private/source.media'));
  assert.ok(args.includes('-nostdin'));
  assert.ok(args.includes('-frames:v'));
  assert.ok(args.includes('12'));
  assert.ok(args.includes('-t'));
  assert.ok(args.includes('5'));
  assert.ok(args.includes('pipe:1'));
  assert.equal(args.includes('sh'), false);
  assert.throws(() => buildBubblewrapFfmpegArgs({ inputPath: '/tmp/x', ffmpegPath: '/tmp/evil' }), /VIDEO_DECODER_ARGUMENT_INVALID/);
  assert.throws(() => buildBubblewrapFfmpegArgs({ inputPath: '/tmp/x', maxFrames: 241 }), /VIDEO_DECODER_BUDGET_INVALID/);
});

test('FFmpeg PTS parser uses decoder time_base and rejects missing or invalid clocks', () => {
  const stderr = [
    'config in time_base: 1/1000, frame_rate: 2/1',
    '[Parsed_showinfo_3] n:   0 pts:    125 pts_time:0.125',
    '[Parsed_showinfo_3] n:   1 pts:    625 pts_time:0.625'
  ].join('\n');
  assert.deepEqual(parseFfmpegShowInfo(stderr), [
    { frameIndex: 0, ptsMs: 125 },
    { frameIndex: 1, ptsMs: 625 }
  ]);
  assert.throws(() => parseFfmpegShowInfo('n: 0 pts: 1 pts_time:1'), /VIDEO_DECODER_TIME_BASE_MISSING/);
  assert.throws(() => parseFfmpegShowInfo('config in time_base: 1/1000\nn: 1 pts: 5 pts_time:0.005'), /VIDEO_DECODER_PTS_INVALID/);
});

test('decoder hashes local input, returns manifest-bound RGBA frames and never upgrades sandbox trust from a fake runner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-ffmpeg-adapter-'));
  try {
    const sourcePath = join(root, 'clip.mp4');
    const source = Buffer.from('local-video-fixture');
    await writeFile(sourcePath, source);
    const fakeBwrap = join(root, 'fake-bwrap');
    const fakeRunner = [
      '#!' + process.execPath,
      "process.stdout.write(Buffer.alloc(16 * 16 * 4 * 2, 127));",
      "process.stderr.write('config in time_base: 1/1000, frame_rate: 2/1\\n' +",
      "  '[showinfo] n: 0 pts: 100 pts_time:0.1\\n' +",
      "  '[showinfo] n: 1 pts: 600 pts_time:0.6\\n');"
    ].join('\n') + '\n';
    await writeFile(fakeBwrap, fakeRunner);
    await chmod(fakeBwrap, 0o755);
    const decoder = createBubblewrapFfmpegDecoder({
      bwrapPath: fakeBwrap, decoderVersion: 'fixture-only'
    });
    const result = await decoder.decode({
      sourcePath, sourceDigest: sha(source),
      width: 16, height: 16, maxFrames: 2, fps: 2,
      maxOutputBytes: 2048, durationMs: 1000
    });
    assert.equal(result.frames.length, 2);
    assert.deepEqual(result.frames.map(frame => frame.ptsMs), [100, 600]);
    assert.equal(result.frames[0].data.byteLength, 1024);
    assert.equal(result.manifest.frames[1].sha256, result.frames[1].sha256);
    assert.equal(result.manifest.manifestSha256.length, 64);
    assert.equal(result.isolation.trust, 'unverified_until_core_boundary_probe');
    assert.equal(result.capabilities.trust, 'unverified_self_declaration');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('decoder rejects source digest mismatch and symbolic-link input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-ffmpeg-input-'));
  try {
    const sourcePath = join(root, 'clip.mp4');
    await writeFile(sourcePath, 'video');
    const decoder = createBubblewrapFfmpegDecoder({ bwrapPath: 'unused' });
    await assert.rejects(decoder.decode({
      sourcePath, sourceDigest: '0'.repeat(64), width: 16, height: 16,
      maxFrames: 2, maxOutputBytes: 2048
    }), /VIDEO_DECODER_SOURCE_DIGEST_MISMATCH/);
    const linkPath = join(root, 'link.mp4');
    await symlink(sourcePath, linkPath);
    await assert.rejects(decoder.decode({
      sourcePath: linkPath, sourceDigest: sha('video'), width: 16, height: 16,
      maxFrames: 2, maxOutputBytes: 2048
    }), /VIDEO_DECODER_SOURCE_LIMIT_INVALID/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const realDecoderRequired = process.env.NYANINJA_REQUIRE_FFMPEG_BWRAP === '1';

test('real FFmpeg decode executes through Bubblewrap with decoder PTS and manifest digests', {
  skip: !realDecoderRequired
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-real-ffmpeg-'));
  try {
    const sourcePath = join(root, 'generated.mp4');
    const generated = spawnSync('/usr/bin/ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'color=c=red:s=64x64:r=10', '-t', '1',
      '-c:v', 'mpeg4', '-y', sourcePath
    ], { encoding: 'utf8', timeout: 15000 });
    assert.equal(generated.status, 0, generated.stderr || generated.error?.message);
    const bytes = await readFile(sourcePath);
    const decoder = createBubblewrapFfmpegDecoder({ decoderVersion: 'system-ffmpeg' });
    const result = await decoder.decode({
      sourcePath, sourceDigest: sha(bytes), fps: 2, maxFrames: 4,
      width: 32, height: 32, durationMs: 1000, timeoutMs: 15000,
      maxOutputBytes: 16384
    });
    assert.ok(result.frames.length >= 1);
    assert.ok(result.frames.every((frame, index) =>
      index === 0 || frame.ptsMs > result.frames[index - 1].ptsMs));
    assert.ok(result.frames.every(frame => frame.sha256.length === 64));
    assert.equal(result.manifest.frames.length, result.frames.length);
    assert.equal(result.isolation.hostFallback, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
