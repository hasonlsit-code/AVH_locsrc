export type QCSeverity = 'error' | 'warning';

export type QCIssueCode =
  | 'CORRUPT'
  | 'TOO_SHORT'
  | 'BLACK_CONTENT'
  | 'FROZEN'
  | 'BLURRY'
  | 'STUTTER_LAG'
  | 'LOW_RESOLUTION'
  | 'LOW_BITRATE'
  | 'LOW_FPS'
  | 'NO_AUDIO';

export interface QCIssue {
  code: QCIssueCode;
  severity: QCSeverity;
  title: string;
  detail: string;
  metric?: string;
}

export interface QCRules {
  minDurationSec: number;
  minShortSidePx: number;
  minFps: number;
  minBitrateKbps: number;
  minSharpness: number;
  maxBlackRatio: number;
  maxFreezeRatio: number;
  maxLagRatio: number;
  requireAudio: boolean;
  deepScan: boolean;
}

export interface QCPreset {
  id: string;
  name: string;
  subtitle: string;
  rules: QCRules;
}

export interface DriveVideoItem {
  id: string;
  name: string;
  folderPath: string;
  mimeType: string;
  sizeBytes: number | null;
  webViewLink: string;
  thumbnailLink?: string | null;
  driveDurationSec?: number | null;
  driveWidth?: number | null;
  driveHeight?: number | null;
  source: 'drive' | 'local';
}

export interface VideoMetrics {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
  sharpnessScore: number | null;
  minSharpnessScore: number | null;
  meanBrightness: number | null;
  blackRatio: number | null;
  freezeRatio: number | null;
  stutterRatio: number | null;
  ptsDropCount: number | null;
  sampledFrames: number;
  scanMode: 'full' | 'stream-sample' | 'metadata-only' | 'browser-local';
  elapsedMs: number;
}

export type QCStatus =
  | 'pending'
  | 'scanning'
  | 'pass'
  | 'warning'
  | 'fail'
  | 'system_error';

export interface QCResult {
  item: DriveVideoItem;
  status: QCStatus;
  qualityScore: number;
  issues: QCIssue[];
  metrics: VideoMetrics | null;
  previewDataUrl?: string | null;
  errorMessage?: string;
}

export interface DriveScanResponse {
  folderId: string;
  folderName: string;
  scanMethod: 'api-v3' | 'public-html' | 'single-file';
  totalVideos: number;
  totalFolders: number;
  videos: DriveVideoItem[];
  note?: string;
}
