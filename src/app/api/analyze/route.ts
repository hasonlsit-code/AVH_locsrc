import { NextResponse } from 'next/server';

import { DEFAULT_QC_RULES } from '@/lib/presets';
import { analyzeDriveVideo } from '@/lib/video-analyzer';
import type { DriveVideoItem, QCRules } from '@/types/qc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

interface AnalyzeRequestBody {
  item?: DriveVideoItem;
  rules?: Partial<QCRules>;
  apiKey?: string;
  accessToken?: string;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as AnalyzeRequestBody;
    if (!body.item?.id || !body.item?.name) {
      return NextResponse.json(
        { error: 'Thiếu thông tin video cần phân tích.' },
        { status: 400 }
      );
    }

    const mergedRules: QCRules = {
      ...DEFAULT_QC_RULES,
      ...(body.rules || {}),
    };

    const result = await analyzeDriveVideo({
      item: body.item,
      rules: mergedRules,
      apiKey: body.apiKey,
      accessToken: body.accessToken,
    });

    return NextResponse.json(result);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Lỗi hệ thống khi tải hoặc phân tích video.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
