import type { QCIssue, QCRules, QCStatus, VideoMetrics } from '@/types/qc';

export interface EvaluationOutcome {
  status: QCStatus;
  qualityScore: number;
  issues: QCIssue[];
}

export function evaluateVideoQC(metrics: VideoMetrics | null, rules: QCRules): EvaluationOutcome {
  if (!metrics) {
    return {
      status: 'fail',
      qualityScore: 0,
      issues: [
        {
          code: 'CORRUPT',
          severity: 'error',
          title: 'File hỏng / Không đọc được',
          detail: 'Không thể giải mã cấu trúc video. File có thể bị hỏng khi copy, tải dở hoặc sai định dạng.',
        },
      ],
    };
  }

  const issues: QCIssue[] = [];
  let penalty = 0;

  // 1. Corrupt or zero duration / missing video dimensions
  if (
    metrics.durationSec === null ||
    metrics.durationSec <= 0.05 ||
    !metrics.width ||
    !metrics.height
  ) {
    issues.push({
      code: 'CORRUPT',
      severity: 'error',
      title: 'File lỗi / Thiếu dữ liệu hình ảnh',
      detail: 'Video không có track hình ảnh hợp lệ hoặc thời lượng bằng 0 giây.',
      metric: metrics.durationSec !== null ? `${metrics.durationSec.toFixed(2)}s` : 'N/A',
    });
    return { status: 'fail', qualityScore: 0, issues };
  }

  // 2. Too short (e.g. accidental 1s tap)
  if (metrics.durationSec < rules.minDurationSec) {
    const isUltraShort = metrics.durationSec <= 1.5;
    issues.push({
      code: 'TOO_SHORT',
      severity: 'error',
      title: isUltraShort ? 'Clip cực ngắn (nghi quay nhầm)' : 'Thời lượng quá ngắn',
      detail: isUltraShort
        ? `Clip chỉ dài ${metrics.durationSec.toFixed(2)}s — thường là bấm nhầm máy quay hoặc không đủ nội dung dựng.`
        : `Thời lượng ${metrics.durationSec.toFixed(2)}s thấp hơn ngưỡng yêu cầu (${rules.minDurationSec}s).`,
      metric: `${metrics.durationSec.toFixed(2)}s`,
    });
    penalty += isUltraShort ? 45 : 30;
  }

  // 3. Resolution check (uses short side so both 16:9 and 9:16 work seamlessly)
  const shortSide = Math.min(metrics.width, metrics.height);
  if (shortSide < rules.minShortSidePx) {
    const severe = shortSide < 720;
    issues.push({
      code: 'LOW_RESOLUTION',
      severity: 'error',
      title: severe ? 'Độ phân giải rất thấp' : 'Chưa đạt chuẩn độ phân giải',
      detail: `Kích thước ${metrics.width}×${metrics.height} (cạnh ngắn ${shortSide}px < yêu cầu ${rules.minShortSidePx}px).`,
      metric: `${metrics.width}×${metrics.height}`,
    });
    penalty += severe ? 35 : 22;
  }

  // 4. FPS check
  if (metrics.fps !== null && metrics.fps > 0 && metrics.fps < rules.minFps) {
    const severe = metrics.fps < 18;
    issues.push({
      code: 'LOW_FPS',
      severity: severe ? 'error' : 'warning',
      title: severe ? 'FPS cực thấp (giật khung hình)' : 'FPS thấp hơn tiêu chuẩn',
      detail: `Tốc độ khung hình ${metrics.fps.toFixed(1)} fps (yêu cầu ≥ ${rules.minFps} fps).`,
      metric: `${metrics.fps.toFixed(1)} fps`,
    });
    penalty += severe ? 30 : 12;
  }

  // 5. Bitrate check
  if (metrics.bitrateKbps !== null && metrics.bitrateKbps > 0 && metrics.bitrateKbps < rules.minBitrateKbps) {
    const severe = metrics.bitrateKbps < rules.minBitrateKbps * 0.45;
    issues.push({
      code: 'LOW_BITRATE',
      severity: severe ? 'error' : 'warning',
      title: severe ? 'Bitrate quá thấp (nén vỡ hình)' : 'Bitrate thấp',
      detail: `Bitrate ${Math.round(metrics.bitrateKbps).toLocaleString()} kbps thấp hơn chuẩn ${rules.minBitrateKbps.toLocaleString()} kbps.`,
      metric: `${Math.round(metrics.bitrateKbps)} kbps`,
    });
    penalty += severe ? 25 : 10;
  }

  // 6. Black screen / dark content
  if (metrics.blackRatio !== null) {
    const pct = Math.round(metrics.blackRatio * 100);
    if (metrics.blackRatio >= rules.maxBlackRatio) {
      issues.push({
        code: 'BLACK_CONTENT',
        severity: 'error',
        title: 'Màn hình đen / Không có nội dung',
        detail: `${pct}% thời lượng clip là khung hình đen hoặc tối mù (ngưỡng tối đa ${Math.round(rules.maxBlackRatio * 100)}%).`,
        metric: `${pct}% đen`,
      });
      penalty += 45;
    } else if (metrics.blackRatio >= rules.maxBlackRatio * 0.65 && metrics.blackRatio >= 0.2) {
      issues.push({
        code: 'BLACK_CONTENT',
        severity: 'warning',
        title: 'Có đoạn đen / thiếu sáng kéo dài',
        detail: `${pct}% thời lượng clip bị tối/đen, nên kiểm tra lại đoạn đầu hoặc cuối.`,
        metric: `${pct}% đen`,
      });
      penalty += 14;
    }
  } else if (metrics.meanBrightness !== null && metrics.meanBrightness < 12) {
    issues.push({
      code: 'BLACK_CONTENT',
      severity: 'error',
      title: 'Khung hình tối đen',
      detail: `Độ sáng trung bình chỉ đạt ${metrics.meanBrightness.toFixed(1)}/255.`,
      metric: `Luma ${metrics.meanBrightness.toFixed(0)}`,
    });
    penalty += 40;
  }

  // 7. Frozen / static content
  if (metrics.freezeRatio !== null && metrics.durationSec >= 1.5) {
    const pct = Math.round(metrics.freezeRatio * 100);
    if (metrics.freezeRatio >= rules.maxFreezeRatio) {
      issues.push({
        code: 'FROZEN',
        severity: 'error',
        title: 'Video đứng hình / Không có chuyển động',
        detail: `${pct}% thời lượng bị đứng yên gần như tuyệt đối (nghi treo cam hoặc clip lỗi).`,
        metric: `${pct}% tĩnh`,
      });
      penalty += 35;
    } else if (metrics.freezeRatio >= rules.maxFreezeRatio * 0.72 && metrics.freezeRatio >= 0.35) {
      issues.push({
        code: 'FROZEN',
        severity: 'warning',
        title: 'Có đoạn đứng hình dài',
        detail: `${pct}% thời lượng clip ít hoặc không thay đổi hình ảnh.`,
        metric: `${pct}% tĩnh`,
      });
      penalty += 12;
    }
  }

  // 8. Sharpness / Blur check (skip blur penalty if video is already pitch black)
  const isMostlyBlack = (metrics.blackRatio ?? 0) >= 0.7 || (metrics.meanBrightness ?? 128) < 10;
  if (!isMostlyBlack && metrics.sharpnessScore !== null) {
    if (metrics.sharpnessScore < rules.minSharpness) {
      const severe = metrics.sharpnessScore < rules.minSharpness * 0.65;
      issues.push({
        code: 'BLURRY',
        severity: 'error',
        title: severe ? 'Video rất mờ / Mất nét nặng' : 'Video bị mờ / Out-of-focus',
        detail: `Điểm sắc nét Laplacian đạt ${metrics.sharpnessScore.toFixed(1)} (yêu cầu ≥ ${rules.minSharpness}).`,
        metric: `Nét ${metrics.sharpnessScore.toFixed(0)}/${rules.minSharpness}`,
      });
      penalty += severe ? 40 : 26;
    } else if (metrics.sharpnessScore < rules.minSharpness * 1.2) {
      issues.push({
        code: 'BLURRY',
        severity: 'warning',
        title: 'Độ nét hơi mềm (cần xem lại)',
        detail: `Điểm sắc nét ${metrics.sharpnessScore.toFixed(1)} sát ngưỡng tối thiểu (${rules.minSharpness}).`,
        metric: `Nét ${metrics.sharpnessScore.toFixed(0)}`,
      });
      penalty += 10;
    }
  }

  // 9. Stutter / Lag / Dropped frames
  if (metrics.stutterRatio !== null) {
    const pct = Math.round(metrics.stutterRatio * 100);
    if (metrics.stutterRatio >= rules.maxLagRatio) {
      const dropHint =
        metrics.ptsDropCount && metrics.ptsDropCount > 0
          ? ` (phát hiện ${metrics.ptsDropCount} lần nhảy/rớt timestamp PTS)`
          : '';
      issues.push({
        code: 'STUTTER_LAG',
        severity: 'error',
        title: 'Video giật lag / Rớt hoặc lặp frame',
        detail: `Tỷ lệ khung hình giật/trùng đạt ${pct}%${dropHint} — vượt ngưỡng cho phép ${Math.round(rules.maxLagRatio * 100)}%.`,
        metric: `${pct}% lag`,
      });
      penalty += 38;
    } else if (metrics.stutterRatio >= rules.maxLagRatio * 0.65 && metrics.stutterRatio >= 0.08) {
      issues.push({
        code: 'STUTTER_LAG',
        severity: 'warning',
        title: 'Có dấu hiệu khựng khung hình nhẹ',
        detail: `Phát hiện ${pct}% khung hình có độ trễ hoặc lặp bất thường.`,
        metric: `${pct}% lag`,
      });
      penalty += 12;
    }
  }

  // 10. Audio requirement (optional)
  if (rules.requireAudio && !metrics.hasAudio) {
    issues.push({
      code: 'NO_AUDIO',
      severity: 'error',
      title: 'Không có âm thanh',
      detail: 'Clip không có track audio nào trong khi cấu hình hiện tại yêu cầu bắt buộc có tiếng.',
      metric: 'No Audio',
    });
    penalty += 25;
  }

  const qualityScore = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');

  const status: QCStatus = hasError ? 'fail' : hasWarning ? 'warning' : 'pass';
  return { status, qualityScore, issues };
}
