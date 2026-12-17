import type { QCPreset, QCRules } from '@/types/qc';

export const DEFAULT_QC_RULES: QCRules = {
  minDurationSec: 2.5,
  minShortSidePx: 1080,
  minFps: 23,
  minBitrateKbps: 1500,
  minSharpness: 55,
  maxBlackRatio: 0.4,
  maxFreezeRatio: 0.55,
  maxLagRatio: 0.16,
  requireAudio: false,
  deepScan: true,
};

export const QC_PRESETS: QCPreset[] = [
  {
    id: 'avh-standard',
    name: 'Chuẩn AVH (Full HD)',
    subtitle: '≥ 1080p • ≥ 2.5s • Lọc mờ, giật lag, đen hình',
    rules: { ...DEFAULT_QC_RULES },
  },
  {
    id: 'avh-4k-master',
    name: 'Source 4K / Master',
    subtitle: '≥ 4K • ≥ 3s • Bitrate ≥ 8 Mbps • Độ nét cao',
    rules: {
      minDurationSec: 3,
      minShortSidePx: 2160,
      minFps: 24,
      minBitrateKbps: 8000,
      minSharpness: 75,
      maxBlackRatio: 0.35,
      maxFreezeRatio: 0.5,
      maxLagRatio: 0.12,
      requireAudio: false,
      deepScan: true,
    },
  },
  {
    id: 'avh-social',
    name: 'Reels / TikTok / Nhanh',
    subtitle: '≥ 720p (ngang/dọc) • ≥ 2s • Nới lỏng ngưỡng mờ',
    rules: {
      minDurationSec: 2,
      minShortSidePx: 720,
      minFps: 23,
      minBitrateKbps: 1000,
      minSharpness: 42,
      maxBlackRatio: 0.45,
      maxFreezeRatio: 0.6,
      maxLagRatio: 0.2,
      requireAudio: false,
      deepScan: true,
    },
  },
  {
    id: 'avh-interview',
    name: 'Phỏng vấn / Có thoại',
    subtitle: '≥ 1080p • Bắt buộc có Audio • Lọc giật & mất nét',
    rules: {
      minDurationSec: 3,
      minShortSidePx: 1080,
      minFps: 23,
      minBitrateKbps: 1500,
      minSharpness: 55,
      maxBlackRatio: 0.35,
      maxFreezeRatio: 0.65,
      maxLagRatio: 0.15,
      requireAudio: true,
      deepScan: true,
    },
  },
];

export const ISSUE_LABELS: Record<string, string> = {
  CORRUPT: 'File hỏng / Lỗi đọc',
  TOO_SHORT: 'Quá ngắn / Không nội dung',
  BLACK_CONTENT: 'Màn hình đen / Tối',
  FROZEN: 'Đứng hình / Tĩnh',
  BLURRY: 'Mờ / Mất nét',
  STUTTER_LAG: 'Giật lag / Rớt frame',
  LOW_RESOLUTION: 'Độ phân giải thấp',
  LOW_BITRATE: 'Bitrate thấp / Vỡ nét',
  LOW_FPS: 'FPS thấp',
  NO_AUDIO: 'Mất âm thanh',
};
