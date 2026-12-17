import { NextResponse } from 'next/server';

import { scanGoogleDrive } from '@/lib/drive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

interface ScanRequestBody {
  url?: string;
  apiKey?: string;
  accessToken?: string;
  recursive?: boolean;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as ScanRequestBody;
    const url = body.url?.trim();
    if (!url) {
      return NextResponse.json(
        { error: 'Vui lòng nhập link thư mục hoặc file Google Drive.' },
        { status: 400 }
      );
    }

    const result = await scanGoogleDrive({
      url,
      apiKey: body.apiKey,
      accessToken: body.accessToken,
      recursive: body.recursive ?? true,
    });

    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Lỗi không xác định khi đọc Google Drive.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
