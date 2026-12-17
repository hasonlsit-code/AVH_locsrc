import fs from 'node:fs';
import path from 'node:path';

let cachedFfmpeg: string | null = null;
let cachedFfprobe: string | null = null;

function ensureExecutable(filePath: string): string {
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o755);
    } catch {
      // Ignore read-only filesystem errors (already executable on Vercel)
    }
  }
  return filePath;
}

export function getFfmpegPath(): string {
  if (cachedFfmpeg) return cachedFfmpeg;

  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    cachedFfmpeg = ensureExecutable(process.env.FFMPEG_PATH);
    return cachedFfmpeg;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const staticPath = require('ffmpeg-static') as string | null;
    if (staticPath && fs.existsSync(staticPath)) {
      cachedFfmpeg = ensureExecutable(staticPath);
      return cachedFfmpeg;
    }
  } catch {
    // Fallback below
  }

  const candidate = path.join(
    process.cwd(),
    'node_modules',
    'ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  );
  if (fs.existsSync(candidate)) {
    cachedFfmpeg = ensureExecutable(candidate);
    return cachedFfmpeg;
  }

  cachedFfmpeg = 'ffmpeg';
  return cachedFfmpeg;
}

export function getFfprobePath(): string {
  if (cachedFfprobe) return cachedFfprobe;

  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    cachedFfprobe = ensureExecutable(process.env.FFPROBE_PATH);
    return cachedFfprobe;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('ffprobe-static') as { path?: string };
    if (mod?.path && fs.existsSync(mod.path)) {
      cachedFfprobe = ensureExecutable(mod.path);
      return cachedFfprobe;
    }
  } catch {
    // Fallback below
  }

  const platform = process.platform;
  const arch = process.arch;
  const binName = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const candidate = path.join(
    process.cwd(),
    'node_modules',
    'ffprobe-static',
    'bin',
    platform,
    arch,
    binName
  );
  if (fs.existsSync(candidate)) {
    cachedFfprobe = ensureExecutable(candidate);
    return cachedFfprobe;
  }

  cachedFfprobe = 'ffprobe';
  return cachedFfprobe;
}
