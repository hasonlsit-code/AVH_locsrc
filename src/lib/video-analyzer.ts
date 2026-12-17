import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { openDriveDownload } from '@/lib/drive';
import { getFfmpegPath, getFfprobePath } from '@/lib/ffmpeg-bin';
import { evaluateVideoQC } from '@/lib/qc-evaluator';
import type { DriveVideoItem, QCResult, QCRules, VideoMetrics } from '@/types/qc';

const MAX_TMP_DOWNLOAD_BYTES = 160 * 1024 * 1024; // 160 MB safe threshold for Vercel /tmp (512MB)
const SAMPLE_WIDTH = 320;
const SAMPLE_HEIGHT = 180;

interface CommandResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

function runBinary(
  binary: string,
  args: string[],
  timeoutMs = 60_000,
  maxStdoutBytes = 32 * 1024 * 1024
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutSize = 0;
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        reject(new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s while running ${path.basename(binary)}`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutSize + chunk.length <= maxStdoutBytes) {
        stdoutChunks.push(chunk);
        stdoutSize += chunk.length;
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 200_000) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          code,
          stdout: Buffer.concat(stdoutChunks),
          stderr,
        });
      }
    });
  });
}

function parseFraction(frac: string | undefined): number | null {
  if (!frac) return null;
  const parts = frac.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return num / den;
    }
  }
  const val = Number(frac);
  return Number.isFinite(val) && val > 0 ? val : null;
}

interface ProbeSummary {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
}

async function probeMetadata(inputPathOrUrl: string, headers?: Record<string, string>): Promise<ProbeSummary | null> {
  const ffprobe = getFfprobePath();
  const args: string[] = ['-v', 'error'];
  if (headers && inputPathOrUrl.startsWith('http')) {
    const headerLines = Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    if (headerLines) {
      args.push('-headers', `${headerLines}\r\n`);
    }
  }
  args.push('-show_format', '-show_streams', '-of', 'json', inputPathOrUrl);

  const res = await runBinary(ffprobe, args, 30_000);
  if (res.code !== 0 || res.stdout.length === 0) {
    return null;
  }

  let parsed: {
    format?: { duration?: string; bit_rate?: string; size?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
      r_frame_rate?: string;
      duration?: string;
      bit_rate?: string;
      tags?: { rotate?: string };
      side_data_list?: Array<{ rotation?: number }>;
    }>;
  };

  try {
    parsed = JSON.parse(res.stdout.toString('utf8'));
  } catch {
    return null;
  }

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video' && s.codec_name !== 'mjpeg' && s.codec_name !== 'png')
    || streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    return {
      durationSec: parsed.format?.duration ? Number(parsed.format.duration) : 0,
      width: null,
      height: null,
      fps: null,
      bitrateKbps: null,
      videoCodec: null,
      audioCodec: audioStream?.codec_name || null,
      hasAudio: Boolean(audioStream),
    };
  }

  const durationRaw = Number(parsed.format?.duration || videoStream.duration || 0);
  const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;

  let width = videoStream.width ?? null;
  let height = videoStream.height ?? null;

  // Respect 90/270 rotation metadata for vertical phone footage
  const rotateTag = Number(videoStream.tags?.rotate || 0);
  const sideRotation = videoStream.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation || 0;
  const totalRot = Math.abs(rotateTag || sideRotation) % 180;
  if (totalRot === 90 && width && height) {
    const tmp = width;
    width = height;
    height = tmp;
  }

  const avgFps = parseFraction(videoStream.avg_frame_rate);
  const rFps = parseFraction(videoStream.r_frame_rate);
  const fps = avgFps && avgFps > 0 && avgFps < 240 ? avgFps : rFps && rFps < 240 ? rFps : null;

  const formatBitrate = Number(parsed.format?.bit_rate || videoStream.bit_rate || 0);
  let bitrateKbps = Number.isFinite(formatBitrate) && formatBitrate > 0 ? formatBitrate / 1000 : null;
  if (!bitrateKbps && parsed.format?.size && durationSec && durationSec > 0) {
    bitrateKbps = (Number(parsed.format.size) * 8) / durationSec / 1000;
  }

  return {
    durationSec,
    width,
    height,
    fps,
    bitrateKbps,
    videoCodec: videoStream.codec_name || null,
    audioCodec: audioStream?.codec_name || null,
    hasAudio: Boolean(audioStream),
  };
}

interface PacketJitterResult {
  ptsDropRatio: number;
  ptsDropCount: number;
}

async function analyzePacketPtsJitter(
  inputPathOrUrl: string,
  expectedFps: number | null,
  headers?: Record<string, string>
): Promise<PacketJitterResult | null> {
  const ffprobe = getFfprobePath();
  const args: string[] = ['-v', 'error'];
  if (headers && inputPathOrUrl.startsWith('http')) {
    const headerLines = Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    if (headerLines) {
      args.push('-headers', `${headerLines}\r\n`);
    }
  }
  args.push(
    '-select_streams',
    'v:0',
    '-read_intervals',
    '%+20',
    '-show_entries',
    'packet=pts_time',
    '-of',
    'csv=p=0',
    inputPathOrUrl
  );

  try {
    const res = await runBinary(ffprobe, args, 20_000, 4 * 1024 * 1024);
    if (res.code !== 0) return null;

    const ptsValues = res.stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((line) => Number(line.trim().replace(/,.*$/, '')))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);

    if (ptsValues.length < 10) return null;

    const deltas: number[] = [];
    for (let i = 1; i < ptsValues.length; i++) {
      const d = ptsValues[i] - ptsValues[i - 1];
      if (d > 0.0005 && d < 5) {
        deltas.push(d);
      }
    }
    if (deltas.length < 8) return null;

    const sortedDeltas = [...deltas].sort((a, b) => a - b);
    const medianDelta = sortedDeltas[Math.floor(sortedDeltas.length / 2)];
    const expectedDelta = expectedFps && expectedFps >= 12 ? Math.min(medianDelta, 1 / expectedFps) : medianDelta;
    const threshold = Math.max(expectedDelta * 1.9, 0.075);

    let dropCount = 0;
    for (const d of deltas) {
      if (d > threshold) {
        dropCount++;
      }
    }

    return {
      ptsDropCount: dropCount,
      ptsDropRatio: dropCount / deltas.length,
    };
  } catch {
    return null;
  }
}

interface DetectFilterMetrics {
  blackRatio: number;
  freezeRatio: number;
}

async function runBlackAndFreezeDetect(
  inputPathOrUrl: string,
  durationSec: number,
  headers?: Record<string, string>
): Promise<DetectFilterMetrics | null> {
  const ffmpeg = getFfmpegPath();
  const analyzedDuration = Math.min(durationSec, 35);
  const args: string[] = ['-hide_banner', '-nostats'];

  if (headers && inputPathOrUrl.startsWith('http')) {
    const headerLines = Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    if (headerLines) {
      args.push('-headers', `${headerLines}\r\n`);
    }
  }

  args.push(
    '-i',
    inputPathOrUrl,
    '-t',
    String(analyzedDuration),
    '-vf',
    'scale=320:-2,blackdetect=d=0.35:pix_th=0.10,freezedetect=n=-52dB:d=0.9',
    '-an',
    '-f',
    'null',
    '-'
  );

  try {
    const res = await runBinary(ffmpeg, args, 45_000, 1024 * 1024);
    const log = res.stderr;

    let blackTotal = 0;
    const blackRegex = /black_duration:([0-9.]+)/g;
    let m: RegExpExecArray | null;
    while ((m = blackRegex.exec(log)) !== null) {
      const d = Number(m[1]);
      if (Number.isFinite(d)) blackTotal += d;
    }

    // Handle black segment that runs to EOF without black_end (rare)
    const blackStarts = [...log.matchAll(/black_start:([0-9.]+)/g)].map((x) => Number(x[1]));
    const blackEnds = [...log.matchAll(/black_end:([0-9.]+)/g)].map((x) => Number(x[1]));
    if (blackStarts.length > blackEnds.length) {
      const lastStart = blackStarts[blackStarts.length - 1];
      if (Number.isFinite(lastStart) && analyzedDuration > lastStart) {
        blackTotal += analyzedDuration - lastStart;
      }
    }

    let freezeTotal = 0;
    const freezeRegex = /freeze_duration:\s*([0-9.]+)/g;
    while ((m = freezeRegex.exec(log)) !== null) {
      const d = Number(m[1]);
      if (Number.isFinite(d)) freezeTotal += d;
    }
    const freezeStarts = [...log.matchAll(/freeze_start:\s*([0-9.]+)/g)].map((x) => Number(x[1]));
    const freezeEnds = [...log.matchAll(/freeze_end:\s*([0-9.]+)/g)].map((x) => Number(x[1]));
    if (freezeStarts.length > freezeEnds.length) {
      const lastStart = freezeStarts[freezeStarts.length - 1];
      if (Number.isFinite(lastStart) && analyzedDuration > lastStart) {
        freezeTotal += analyzedDuration - lastStart;
      }
    }

    const denom = Math.max(analyzedDuration, 0.2);
    return {
      blackRatio: Math.min(1, blackTotal / denom),
      freezeRatio: Math.min(1, freezeTotal / denom),
    };
  } catch {
    return null;
  }
}

interface FrameVisualStats {
  sharpnessScore: number | null;
  minSharpnessScore: number | null;
  meanBrightness: number | null;
  visualDuplicateRatio: number | null;
  sampledFrames: number;
  worstFrameIndex: number;
}

/**
 * Computes Discrete 3x3 Laplacian variance (equivalent to OpenCV cv2.Laplacian(gray, CV_64F).var())
 * on both full frame and central 60% ROI so artistic shallow depth-of-field bokeh is not penalized unfairly.
 */
function computeFrameSharpnessAndLuma(
  frame: Uint8Array,
  width: number,
  height: number
): { sharpness: number; brightness: number } {
  let lumaSum = 0;
  const totalPixels = width * height;
  for (let i = 0; i < totalPixels; i++) {
    lumaSum += frame[i];
  }
  const brightness = lumaSum / totalPixels;

  const calcLapVar = (x0: number, x1: number, y0: number, y1: number): number => {
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let y = y0; y < y1; y++) {
      const row = y * width;
      for (let x = x0; x < x1; x++) {
        const idx = row + x;
        const lap =
          frame[idx - width] +
          frame[idx + width] +
          frame[idx - 1] +
          frame[idx + 1] -
          4 * frame[idx];
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
    }
    if (count === 0) return 0;
    const mean = sum / count;
    return Math.max(0, sumSq / count - mean * mean);
  };

  const fullVar = calcLapVar(1, width - 1, 1, height - 1);
  const cx0 = Math.floor(width * 0.2);
  const cx1 = Math.floor(width * 0.8);
  const cy0 = Math.floor(height * 0.2);
  const cy1 = Math.floor(height * 0.8);
  const centerVar = calcLapVar(cx0, cx1, cy0, cy1);

  return {
    sharpness: Math.max(fullVar, centerVar * 0.92),
    brightness,
  };
}

function computeFrameMAD(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const step = 4; // Stride 4 for ultra-fast sampling with negligible precision loss
  let count = 0;
  for (let i = 0; i < a.length; i += step) {
    diff += Math.abs(a[i] - b[i]);
    count++;
  }
  return count > 0 ? diff / count : 0;
}

async function sampleVisualFrames(
  inputPathOrUrl: string,
  durationSec: number,
  headers?: Record<string, string>
): Promise<FrameVisualStats | null> {
  const ffmpeg = getFfmpegPath();
  const analyzedDuration = Math.min(durationSec, 24);
  // Sample ~2 fps for short clips, down to ~0.7 fps for longer clips (aim for 10-20 frames)
  const sampleFps = Math.max(0.65, Math.min(3, 18 / Math.max(analyzedDuration, 1)));

  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  if (headers && inputPathOrUrl.startsWith('http')) {
    const headerLines = Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    if (headerLines) {
      args.push('-headers', `${headerLines}\r\n`);
    }
  }

  args.push(
    '-i',
    inputPathOrUrl,
    '-t',
    String(analyzedDuration),
    '-vf',
    `fps=${sampleFps.toFixed(3)},scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT}:flags=bilinear`,
    '-frames:v',
    '24',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    '-an',
    'pipe:1'
  );

  try {
    const res = await runBinary(ffmpeg, args, 45_000, 12 * 1024 * 1024);
    const frameSize = SAMPLE_WIDTH * SAMPLE_HEIGHT;
    const frameCount = Math.floor(res.stdout.length / frameSize);
    if (frameCount === 0) return null;

    const sharpnessList: number[] = [];
    const brightnessList: number[] = [];
    const mads: number[] = [];
    let prevFrame: Uint8Array | null = null;
    let worstIdx = 0;
    let lowestSharpness = Number.POSITIVE_INFINITY;

    for (let i = 0; i < frameCount; i++) {
      const start = i * frameSize;
      const frame = new Uint8Array(res.stdout.buffer, res.stdout.byteOffset + start, frameSize);
      const { sharpness, brightness } = computeFrameSharpnessAndLuma(
        frame,
        SAMPLE_WIDTH,
        SAMPLE_HEIGHT
      );
      sharpnessList.push(sharpness);
      brightnessList.push(brightness);

      if (sharpness < lowestSharpness) {
        lowestSharpness = sharpness;
        worstIdx = i;
      }

      if (prevFrame) {
        mads.push(computeFrameMAD(prevFrame, frame));
      }
      prevFrame = frame;
    }

    const sortedSharp = [...sharpnessList].sort((a, b) => a - b);
    // Use 60th percentile so brief motion-blur transition frames don't falsely fail an otherwise sharp clip
    const representativeSharpness = sortedSharp[Math.floor(sortedSharp.length * 0.6)];
    const minSharpness = sortedSharp[0];
    const meanBrightness =
      brightnessList.reduce((acc, v) => acc + v, 0) / brightnessList.length;

    // Detect visual stutter: near-identical consecutive frames mixed with motion frames
    // (a truly static tripod shot has low motion everywhere -> handled by freezedetect, not stutter)
    let visualDuplicateRatio: number | null = null;
    if (mads.length >= 4) {
      const movingFrames = mads.filter((m) => m > 2.0).length;
      const nearIdenticalFrames = mads.filter((m) => m < 0.35).length;
      if (movingFrames >= 2 && nearIdenticalFrames > 0) {
        visualDuplicateRatio = nearIdenticalFrames / mads.length;
      } else {
        visualDuplicateRatio = 0;
      }
    }

    return {
      sharpnessScore: Number(representativeSharpness.toFixed(1)),
      minSharpnessScore: Number(minSharpness.toFixed(1)),
      meanBrightness: Number(meanBrightness.toFixed(1)),
      visualDuplicateRatio,
      sampledFrames: frameCount,
      worstFrameIndex: worstIdx,
    };
  } catch {
    return null;
  }
}

async function extractThumbnailDataUrl(
  inputPathOrUrl: string,
  seekSec: number,
  headers?: Record<string, string>
): Promise<string | null> {
  const ffmpeg = getFfmpegPath();
  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  if (headers && inputPathOrUrl.startsWith('http')) {
    const headerLines = Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    if (headerLines) {
      args.push('-headers', `${headerLines}\r\n`);
    }
  }
  args.push(
    '-ss',
    String(Math.max(0, seekSec)),
    '-i',
    inputPathOrUrl,
    '-frames:v',
    '1',
    '-vf',
    'scale=360:-2',
    '-q:v',
    '6',
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    'pipe:1'
  );

  try {
    const res = await runBinary(ffmpeg, args, 20_000, 1024 * 1024);
    if (res.stdout.length > 200) {
      return `data:image/jpeg;base64,${res.stdout.toString('base64')}`;
    }
  } catch {
    // ignore thumbnail error
  }
  return null;
}

export async function analyzeVideoFile(
  filePathOrUrl: string,
  item: DriveVideoItem,
  rules: QCRules,
  options?: { headers?: Record<string, string>; scanMode?: 'full' | 'stream-sample' | 'metadata-only' }
): Promise<QCResult> {
  const startedAt = Date.now();
  const headers = options?.headers;
  const probe = await probeMetadata(filePathOrUrl, headers);

  if (!probe) {
    const outcome = evaluateVideoQC(null, rules);
    return {
      item,
      ...outcome,
      metrics: null,
      previewDataUrl: null,
    };
  }

  let blackRatio: number | null = null;
  let freezeRatio: number | null = null;
  let sharpnessScore: number | null = null;
  let minSharpnessScore: number | null = null;
  let meanBrightness: number | null = null;
  let stutterRatio: number | null = null;
  let ptsDropCount: number | null = null;
  let sampledFrames = 0;
  let previewDataUrl: string | null = null;

  const hasValidVideo = Boolean(probe.width && probe.height && probe.durationSec && probe.durationSec > 0.05);

  if (rules.deepScan && hasValidVideo && probe.durationSec) {
    const [ptsStats, detectStats, visualStats] = await Promise.all([
      analyzePacketPtsJitter(filePathOrUrl, probe.fps, headers),
      runBlackAndFreezeDetect(filePathOrUrl, probe.durationSec, headers),
      sampleVisualFrames(filePathOrUrl, probe.durationSec, headers),
    ]);

    if (detectStats) {
      blackRatio = Number(detectStats.blackRatio.toFixed(3));
      freezeRatio = Number(detectStats.freezeRatio.toFixed(3));
    }

    if (visualStats) {
      sharpnessScore = visualStats.sharpnessScore;
      minSharpnessScore = visualStats.minSharpnessScore;
      meanBrightness = visualStats.meanBrightness;
      sampledFrames = visualStats.sampledFrames;
    }

    const ptsRatio = ptsStats?.ptsDropRatio ?? 0;
    const dupRatio = visualStats?.visualDuplicateRatio ?? 0;
    ptsDropCount = ptsStats?.ptsDropCount ?? 0;
    stutterRatio = Number(Math.min(1, Math.max(ptsRatio, dupRatio)).toFixed(3));

    const thumbSeek = Math.min(Math.max(probe.durationSec * 0.3, 0.2), Math.max(0, probe.durationSec - 0.2));
    previewDataUrl = await extractThumbnailDataUrl(filePathOrUrl, thumbSeek, headers);
  } else if (hasValidVideo && probe.durationSec) {
    previewDataUrl = await extractThumbnailDataUrl(filePathOrUrl, Math.min(1, probe.durationSec * 0.25), headers);
  }

  const metrics: VideoMetrics = {
    durationSec: probe.durationSec ? Number(probe.durationSec.toFixed(2)) : null,
    width: probe.width,
    height: probe.height,
    fps: probe.fps ? Number(probe.fps.toFixed(2)) : null,
    bitrateKbps: probe.bitrateKbps ? Math.round(probe.bitrateKbps) : null,
    videoCodec: probe.videoCodec,
    audioCodec: probe.audioCodec,
    hasAudio: probe.hasAudio,
    sharpnessScore,
    minSharpnessScore,
    meanBrightness,
    blackRatio,
    freezeRatio,
    stutterRatio,
    ptsDropCount,
    sampledFrames,
    scanMode: !rules.deepScan ? 'metadata-only' : options?.scanMode || 'full',
    elapsedMs: Date.now() - startedAt,
  };

  const outcome = evaluateVideoQC(metrics, rules);
  return {
    item,
    ...outcome,
    metrics,
    previewDataUrl,
  };
}

export async function analyzeDriveVideo(options: {
  item: DriveVideoItem;
  rules: QCRules;
  apiKey?: string;
  accessToken?: string;
}): Promise<QCResult> {
  const { item, rules, apiKey, accessToken } = options;

  // Fast path: if metadata-only scan and Drive already gave duration/resolution/size
  if (!rules.deepScan && item.driveDurationSec && item.driveWidth && item.driveHeight) {
    const bitrateKbps =
      item.sizeBytes && item.driveDurationSec > 0
        ? Math.round((item.sizeBytes * 8) / item.driveDurationSec / 1000)
        : null;
    const metrics: VideoMetrics = {
      durationSec: item.driveDurationSec,
      width: item.driveWidth,
      height: item.driveHeight,
      fps: null,
      bitrateKbps,
      videoCodec: null,
      audioCodec: null,
      hasAudio: true,
      sharpnessScore: null,
      minSharpnessScore: null,
      meanBrightness: null,
      blackRatio: null,
      freezeRatio: null,
      stutterRatio: null,
      ptsDropCount: null,
      sampledFrames: 0,
      scanMode: 'metadata-only',
      elapsedMs: 10,
    };
    const outcome = evaluateVideoQC(metrics, rules);
    return {
      item,
      ...outcome,
      metrics,
      previewDataUrl: item.thumbnailLink || null,
    };
  }

  const controller = new AbortController();
  const downloadTimeout = setTimeout(() => controller.abort(), 90_000);
  let tmpPath: string | null = null;

  try {
    const dl = await openDriveDownload(item.id, {
      apiKey,
      accessToken,
      signal: controller.signal,
    });

    const knownSize = dl.contentLength ?? item.sizeBytes;

    // Large file (> 160 MB): stream directly via HTTP range into FFprobe/FFmpeg without filling /tmp
    if (knownSize && knownSize > MAX_TMP_DOWNLOAD_BYTES) {
      // Cancel open body stream before FFmpeg fetches via HTTP Range
      try {
        await dl.response.body?.cancel();
      } catch {
        // ignore
      }
      clearTimeout(downloadTimeout);
      return await analyzeVideoFile(dl.url, item, rules, {
        headers: dl.headers,
        scanMode: 'stream-sample',
      });
    }

    // Download to ephemeral /tmp for fastest full-precision inspection
    tmpPath = path.join(os.tmpdir(), `avh-qc-${crypto.randomUUID()}.bin`);
    if (!dl.response.body) {
      throw new Error('Không nhận được luồng dữ liệu video từ Google Drive.');
    }

    let downloadedBytes = 0;
    const writeStream = fs.createWriteStream(tmpPath);
    const reader = Readable.fromWeb(dl.response.body as never);

    reader.on('data', (chunk: Buffer) => {
      downloadedBytes += chunk.length;
      if (downloadedBytes > MAX_TMP_DOWNLOAD_BYTES) {
        reader.destroy(new Error('EXCEEDED_TMP_CAP'));
      }
    });

    try {
      await pipeline(reader, writeStream);
    } catch (err) {
      if (err instanceof Error && err.message === 'EXCEEDED_TMP_CAP') {
        // Fallback cleanly to HTTP streaming mode for oversized files with unknown Content-Length
        try {
          if (tmpPath && fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        tmpPath = null;
        clearTimeout(downloadTimeout);
        return await analyzeVideoFile(dl.url, item, rules, {
          headers: dl.headers,
          scanMode: 'stream-sample',
        });
      }
      throw err;
    }

    clearTimeout(downloadTimeout);

    if (downloadedBytes < 512) {
      // Tiny or empty file -> corrupt
      const outcome = evaluateVideoQC(null, rules);
      return {
        item: { ...item, sizeBytes: downloadedBytes },
        ...outcome,
        metrics: null,
        previewDataUrl: null,
      };
    }

    const enrichedItem: DriveVideoItem = {
      ...item,
      sizeBytes: item.sizeBytes ?? downloadedBytes,
    };
    return await analyzeVideoFile(tmpPath, enrichedItem, rules, { scanMode: 'full' });
  } finally {
    clearTimeout(downloadTimeout);
    if (tmpPath) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // ignore cleanup error
      }
    }
  }
}
