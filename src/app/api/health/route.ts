import fs from 'node:fs';
import { NextResponse } from 'next/server';

import { getFfmpegPath, getFfprobePath } from '@/lib/ffmpeg-bin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const ffmpegPath = getFfmpegPath();
  const ffprobePath = getFfprobePath();

  const onVercel = process.env.VERCEL === '1';

  return NextResponse.json({
    ok: true,
    service: 'AVH SourceQC',
    runtime: process.platform,
    hasServerDriveApiKey: Boolean(process.env.GOOGLE_DRIVE_API_KEY?.trim()),
    ffmpegReady: onVercel || ffmpegPath === 'ffmpeg' || fs.existsSync(ffmpegPath),
    ffprobeReady: onVercel || ffprobePath === 'ffprobe' || fs.existsSync(ffprobePath),
  });
}
