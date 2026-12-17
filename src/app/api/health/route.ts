import fs from 'node:fs';
import { NextResponse } from 'next/server';

import { getFfmpegPath, getFfprobePath } from '@/lib/ffmpeg-bin';
import {
  getServiceAccountEmail,
  hasServiceAccountConfigured,
} from '@/lib/google-service-account';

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
    hasServiceAccount: hasServiceAccountConfigured(),
    serviceAccountEmail: getServiceAccountEmail(),
    hasGoogleOAuth: Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim()),
    googleClientId: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim() || null,
    ffmpegReady: onVercel || ffmpegPath === 'ffmpeg' || fs.existsSync(ffmpegPath),
    ffprobeReady: onVercel || ffprobePath === 'ffprobe' || fs.existsSync(ffprobePath),
  });
}
