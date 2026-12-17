import { evaluateVideoQC } from '@/lib/qc-evaluator';
import type { DriveVideoItem, QCResult, QCRules, VideoMetrics } from '@/types/qc';

const CANVAS_W = 320;
const CANVAS_H = 180;

function rgbaToGrayscale(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2]);
  }
  return gray;
}

function calcSharpnessAndLuma(gray: Uint8Array, width: number, height: number) {
  let lumaSum = 0;
  for (let i = 0; i < gray.length; i++) lumaSum += gray[i];
  const brightness = lumaSum / gray.length;

  const lapVar = (x0: number, x1: number, y0: number, y1: number) => {
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let y = y0; y < y1; y++) {
      const row = y * width;
      for (let x = x0; x < x1; x++) {
        const idx = row + x;
        const lap =
          gray[idx - width] + gray[idx + width] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
    }
    if (count === 0) return 0;
    const mean = sum / count;
    return Math.max(0, sumSq / count - mean * mean);
  };

  const fullVar = lapVar(1, width - 1, 1, height - 1);
  const centerVar = lapVar(
    Math.floor(width * 0.2),
    Math.floor(width * 0.8),
    Math.floor(height * 0.2),
    Math.floor(height * 0.8)
  );
  return { sharpness: Math.max(fullVar, centerVar * 0.92), brightness };
}

function calcMAD(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    diff += Math.abs(a[i] - b[i]);
    count++;
  }
  return count > 0 ? diff / count : 0;
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Không thể tua khung hình video'));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, 3500);

    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };

    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = Math.max(0, timeSec);
  });
}

export async function analyzeLocalVideoInBrowser(
  file: File,
  item: DriveVideoItem,
  rules: QCRules
): Promise<QCResult> {
  const startedAt = performance.now();
  const objectUrl = URL.createObjectURL(file);

  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = objectUrl;

    const loaded = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 12_000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve(true);
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        resolve(false);
      };
    });

    if (!loaded || !Number.isFinite(video.duration) || video.videoWidth === 0 || video.videoHeight === 0) {
      const outcome = evaluateVideoQC(null, rules);
      return { item, ...outcome, metrics: null, previewDataUrl: null };
    }

    const durationSec = Number(video.duration.toFixed(2));
    const width = video.videoWidth;
    const height = video.videoHeight;
    const bitrateKbps = durationSec > 0 ? Math.round((file.size * 8) / durationSec / 1000) : null;

    // Best-effort browser audio detection
    const videoAny = video as HTMLVideoElement & {
      mozHasAudio?: boolean;
      webkitAudioDecodedByteCount?: number;
      audioTracks?: { length: number };
    };
    let hasAudio = true;
    if (typeof videoAny.mozHasAudio === 'boolean') {
      hasAudio = videoAny.mozHasAudio;
    } else if (videoAny.audioTracks && typeof videoAny.audioTracks.length === 'number') {
      hasAudio = videoAny.audioTracks.length > 0;
    }

    let sharpnessScore: number | null = null;
    let minSharpnessScore: number | null = null;
    let meanBrightness: number | null = null;
    let blackRatio: number | null = null;
    let freezeRatio: number | null = null;
    let stutterRatio: number | null = null;
    let previewDataUrl: string | null = null;
    let sampledFrames = 0;

    if (rules.deepScan) {
      const canvas = document.createElement('canvas');
      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      if (ctx) {
        const sampleCount = Math.max(4, Math.min(12, Math.ceil(durationSec * 1.5)));
        const sharpnessList: number[] = [];
        const brightnessList: number[] = [];
        const mads: number[] = [];
        let blackFrames = 0;
        let prevGray: Uint8Array | null = null;

        for (let i = 0; i < sampleCount; i++) {
          const t =
            sampleCount === 1
              ? Math.min(0.2, durationSec * 0.5)
              : Math.min(durationSec - 0.05, (durationSec * (i + 0.5)) / sampleCount);
          await seekVideo(video, Math.max(0, t));
          ctx.drawImage(video, 0, 0, CANVAS_W, CANVAS_H);
          const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H);
          const gray = rgbaToGrayscale(img.data, CANVAS_W, CANVAS_H);
          const { sharpness, brightness } = calcSharpnessAndLuma(gray, CANVAS_W, CANVAS_H);

          sharpnessList.push(sharpness);
          brightnessList.push(brightness);
          if (brightness < 18) blackFrames++;

          if (prevGray) {
            mads.push(calcMAD(prevGray, gray));
          }
          prevGray = gray;

          if (i === Math.floor(sampleCount * 0.3)) {
            previewDataUrl = canvas.toDataURL('image/jpeg', 0.72);
          }
        }

        sampledFrames = sharpnessList.length;
        const sortedSharp = [...sharpnessList].sort((a, b) => a - b);
        sharpnessScore = Number(sortedSharp[Math.floor(sortedSharp.length * 0.6)].toFixed(1));
        minSharpnessScore = Number(sortedSharp[0].toFixed(1));
        meanBrightness = Number(
          (brightnessList.reduce((acc, v) => acc + v, 0) / brightnessList.length).toFixed(1)
        );
        blackRatio = Number((blackFrames / sampledFrames).toFixed(3));

        if (mads.length >= 2) {
          const staticPairs = mads.filter((m) => m < 0.75).length;
          const movingPairs = mads.filter((m) => m > 2.0).length;
          freezeRatio = Number((staticPairs / mads.length).toFixed(3));
          stutterRatio =
            movingPairs >= 2
              ? Number((mads.filter((m) => m < 0.35).length / mads.length).toFixed(3))
              : 0;
        }
      }
    }

    const metrics: VideoMetrics = {
      durationSec,
      width,
      height,
      fps: null,
      bitrateKbps,
      videoCodec: null,
      audioCodec: null,
      hasAudio,
      sharpnessScore,
      minSharpnessScore,
      meanBrightness,
      blackRatio,
      freezeRatio,
      stutterRatio,
      ptsDropCount: null,
      sampledFrames,
      scanMode: 'browser-local',
      elapsedMs: Math.round(performance.now() - startedAt),
    };

    const outcome = evaluateVideoQC(metrics, rules);
    return {
      item,
      ...outcome,
      metrics,
      previewDataUrl,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
