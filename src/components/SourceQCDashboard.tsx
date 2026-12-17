'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  Film,
  FolderOpen,
  HardDrive,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UploadCloud,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';

import { analyzeLocalVideoInBrowser } from '@/lib/browser-analyzer';
import { DEFAULT_QC_RULES, ISSUE_LABELS, QC_PRESETS } from '@/lib/presets';
import { evaluateVideoQC } from '@/lib/qc-evaluator';
import type {
  DriveScanResponse,
  DriveVideoItem,
  QCIssueCode,
  QCResult,
  QCRules,
  QCStatus,
} from '@/types/qc';

type InputTab = 'drive' | 'local';
type StatusFilter = 'all' | 'fail' | 'warning' | 'pass' | 'issues';

interface HealthState {
  ok: boolean;
  ffmpegReady: boolean;
  ffprobeReady: boolean;
  hasServerDriveApiKey: boolean;
  hasServiceAccount?: boolean;
  serviceAccountEmail?: string | null;
  hasGoogleOAuth?: boolean;
  googleClientId?: string | null;
}

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: GoogleTokenResponse) => void;
          }) => GoogleTokenClient;
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatBitrate(kbps: number | null | undefined): string {
  if (!kbps || kbps <= 0) return '—';
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

function scoreColorClass(score: number): string {
  if (score >= 85) return 'text-emerald-400';
  if (score >= 60) return 'text-amber-400';
  return 'text-rose-400';
}

export default function SourceQCDashboard() {
  const [health, setHealth] = useState<HealthState | null>(null);
  const [inputTab, setInputTab] = useState<InputTab>('drive');

  // Drive inputs
  const [driveUrl, setDriveUrl] = useState('');
  const [recursive, setRecursive] = useState(true);
  const [showAuthDrawer, setShowAuthDrawer] = useState(false);
  const [customApiKey, setCustomApiKey] = useState('');
  const [customAccessToken, setCustomAccessToken] = useState('');
  const [googleUserEmail, setGoogleUserEmail] = useState<string | null>(null);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);

  const accessTokenRef = useRef(customAccessToken);
  accessTokenRef.current = customAccessToken;
  const apiKeyRef = useRef(customApiKey);
  apiKeyRef.current = customApiKey;

  const googleClientId =
    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || health?.googleClientId || '';

  const handleGoogleSignIn = useCallback(() => {
    if (!googleClientId) {
      setShowAuthDrawer(true);
      setScanError('Chưa cấu hình Google OAuth Client ID trên hệ thống.');
      return;
    }
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) {
      setScanError('Đang tải thư viện đăng nhập Google, hãy thử bấm lại sau 2 giây.');
      return;
    }

    setIsGoogleSigningIn(true);
    setScanError(null);

    const tokenClient = oauth2.initTokenClient({
      client_id: googleClientId,
      scope:
        'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/userinfo.email',
      callback: async (resp: GoogleTokenResponse) => {
        setIsGoogleSigningIn(false);
        if (resp.error || !resp.access_token) {
          if (resp.error !== 'popup_closed_by_user') {
            setScanError(
              `Đăng nhập Google không thành công: ${resp.error_description || resp.error || 'Đã hủy'}`
            );
          }
          return;
        }
        setCustomAccessToken(resp.access_token);
        accessTokenRef.current = resp.access_token;

        try {
          const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${resp.access_token}` },
          });
          if (infoRes.ok) {
            const info = (await infoRes.json()) as { email?: string };
            setGoogleUserEmail(info.email || 'Đã đăng nhập Google');
          } else {
            setGoogleUserEmail('Đã đăng nhập Google');
          }
        } catch {
          setGoogleUserEmail('Đã đăng nhập Google');
        }
      },
    });

    tokenClient.requestAccessToken({ prompt: customAccessToken ? '' : 'consent' });
  }, [customAccessToken, googleClientId]);

  const handleGoogleSignOut = useCallback(() => {
    const token = accessTokenRef.current;
    if (token && window.google?.accounts?.oauth2?.revoke) {
      try {
        window.google.accounts.oauth2.revoke(token);
      } catch {
        // ignore
      }
    }
    setCustomAccessToken('');
    accessTokenRef.current = '';
    setGoogleUserEmail(null);
  }, []);

  // Local files map
  const localFileMapRef = useRef<Map<string, File>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // QC Rules & Presets
  const [activePresetId, setActivePresetId] = useState<string>('avh-standard');
  const [rules, setRules] = useState<QCRules>({ ...DEFAULT_QC_RULES });
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);
  const [concurrency, setConcurrency] = useState<number>(2);

  // Scan state
  const [isListingDrive, setIsListingDrive] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanMeta, setScanMeta] = useState<{
    folderName: string;
    scanMethod: string;
    note?: string;
  } | null>(null);

  const [results, setResults] = useState<QCResult[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  const pauseRef = useRef(false);
  const cancelRef = useRef(false);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  // Filters & Inspection
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [issueFilter, setIssueFilter] = useState<QCIssueCode | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [inspectedResult, setInspectedResult] = useState<QCResult | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((data) => setHealth(data))
      .catch(() => setHealth(null));
  }, []);

  // Re-evaluate already-scanned videos immediately when rules change
  const applyRulesAndReEvaluate = useCallback((nextRules: QCRules) => {
    setRules(nextRules);
    setResults((prev) =>
      prev.map((row) => {
        if (row.status === 'pending' || row.status === 'scanning' || row.status === 'system_error') {
          return row;
        }
        const outcome = evaluateVideoQC(row.metrics, nextRules);
        return {
          ...row,
          status: outcome.status,
          qualityScore: outcome.qualityScore,
          issues: outcome.issues,
        };
      })
    );
  }, []);

  const handlePresetSelect = (presetId: string) => {
    const preset = QC_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(presetId);
    applyRulesAndReEvaluate({ ...preset.rules, deepScan: rules.deepScan });
  };

  const updateRule = <K extends keyof QCRules>(key: K, value: QCRules[K]) => {
    setActivePresetId('custom');
    applyRulesAndReEvaluate({ ...rules, [key]: value });
  };

  const analyzeSingleItem = useCallback(
    async (item: DriveVideoItem): Promise<QCResult> => {
      if (item.source === 'local') {
        const file = localFileMapRef.current.get(item.id);
        if (!file) {
          return {
            item,
            status: 'system_error',
            qualityScore: 0,
            issues: [],
            metrics: null,
            errorMessage: 'Không tìm thấy file local trong bộ nhớ phiên làm việc.',
          };
        }
        try {
          return await analyzeLocalVideoInBrowser(file, item, rulesRef.current);
        } catch (err) {
          return {
            item,
            status: 'system_error',
            qualityScore: 0,
            issues: [],
            metrics: null,
            errorMessage: err instanceof Error ? err.message : 'Lỗi đọc file trên trình duyệt.',
          };
        }
      }

      // Google Drive item -> server FFprobe/FFmpeg analysis
      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            item,
            rules: rulesRef.current,
            apiKey: apiKeyRef.current.trim() || undefined,
            accessToken: accessTokenRef.current.trim() || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          return {
            item,
            status: 'system_error',
            qualityScore: 0,
            issues: [],
            metrics: null,
            errorMessage: data.error || `HTTP ${res.status}`,
          };
        }
        return data as QCResult;
      } catch (err) {
        return {
          item,
          status: 'system_error',
          qualityScore: 0,
          issues: [],
          metrics: null,
          errorMessage: err instanceof Error ? err.message : 'Lỗi kết nối tới server phân tích.',
        };
      }
    },
    [customAccessToken, customApiKey]
  );

  const runQueue = useCallback(
    async (itemsToScan: DriveVideoItem[]) => {
      if (itemsToScan.length === 0) return;
      cancelRef.current = false;
      pauseRef.current = false;
      setIsPaused(false);
      setIsProcessing(true);

      let cursor = 0;
      const workerCount = Math.max(1, Math.min(3, concurrency));

      const worker = async () => {
        while (cursor < itemsToScan.length && !cancelRef.current) {
          while (pauseRef.current && !cancelRef.current) {
            await new Promise((r) => setTimeout(r, 250));
          }
          if (cancelRef.current) break;

          const idx = cursor++;
          const targetItem = itemsToScan[idx];
          if (!targetItem) break;

          setResults((prev) =>
            prev.map((row) =>
              row.item.id === targetItem.id
                ? { ...row, status: 'scanning', errorMessage: undefined }
                : row
            )
          );

          const analyzed = await analyzeSingleItem(targetItem);
          if (cancelRef.current) break;

          setResults((prev) =>
            prev.map((row) => (row.item.id === targetItem.id ? analyzed : row))
          );
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      setIsProcessing(false);
      setIsPaused(false);
    },
    [analyzeSingleItem, concurrency]
  );

  const handleScanDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!driveUrl.trim()) {
      setScanError('Vui lòng dán link thư mục hoặc link file Google Drive.');
      return;
    }

    cancelRef.current = true;
    setScanError(null);
    setIsListingDrive(true);
    setStatusFilter('all');
    setIssueFilter('all');

    try {
      const res = await fetch('/api/drive/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: driveUrl.trim(),
          recursive,
          apiKey: apiKeyRef.current.trim() || undefined,
          accessToken: accessTokenRef.current.trim() || undefined,
        }),
      });
      const data = (await res.json()) as DriveScanResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Không thể đọc thư mục Google Drive.');
      }

      setScanMeta({
        folderName: data.folderName,
        scanMethod: data.scanMethod,
        note: data.note,
      });

      if (data.videos.length === 0) {
        setResults([]);
        setScanError(
          'Không tìm thấy file video nào trong đường dẫn này. Kiểm tra lại xem thư mục có chứa file .mp4/.mov/.mkv và đã bật chia sẻ công khai chưa.'
        );
        return;
      }

      const initialRows: QCResult[] = data.videos.map((v) => ({
        item: v,
        status: 'pending',
        qualityScore: 0,
        issues: [],
        metrics: null,
      }));
      setResults(initialRows);
      setIsListingDrive(false);

      await runQueue(data.videos);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Lỗi không xác định khi quét Drive.');
    } finally {
      setIsListingDrive(false);
    }
  };

  const handleLocalFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    cancelRef.current = true;
    setScanError(null);
    setStatusFilter('all');
    setIssueFilter('all');

    const videoExts = /\.(mp4|mov|m4v|mkv|avi|webm|mts|m2ts|3gp|wmv|ts|mpg|mpeg)$/i;
    const files = Array.from(fileList).filter(
      (f) => f.type.startsWith('video/') || videoExts.test(f.name)
    );

    if (files.length === 0) {
      setScanError('Không có file video hợp lệ nào trong các file vừa chọn.');
      return;
    }

    localFileMapRef.current.clear();
    const items: DriveVideoItem[] = files.map((file, idx) => {
      const id = `local-${Date.now()}-${idx}`;
      localFileMapRef.current.set(id, file);
      const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
      const folderPath = relPath.includes('/')
        ? relPath.split('/').slice(0, -1).join(' / ')
        : 'Máy cá nhân';
      return {
        id,
        name: file.name,
        folderPath,
        mimeType: file.type || 'video/mp4',
        sizeBytes: file.size,
        webViewLink: '',
        source: 'local',
      };
    });

    setScanMeta({
      folderName: `${items.length} clip trên máy (Chế độ Local)`,
      scanMethod: 'browser-local',
    });

    setResults(
      items.map((item) => ({
        item,
        status: 'pending',
        qualityScore: 0,
        issues: [],
        metrics: null,
      }))
    );

    await runQueue(items);
  };

  const togglePause = () => {
    pauseRef.current = !pauseRef.current;
    setIsPaused(pauseRef.current);
  };

  const handleStopScan = () => {
    cancelRef.current = true;
    pauseRef.current = false;
    setIsPaused(false);
    setIsProcessing(false);
  };

  const handleRetryFailed = async () => {
    const failedItems = results
      .filter((r) => r.status === 'system_error' || r.status === 'pending')
      .map((r) => r.item);
    if (failedItems.length === 0) return;
    await runQueue(failedItems);
  };

  const handleRescanSingle = async (item: DriveVideoItem) => {
    setResults((prev) =>
      prev.map((row) =>
        row.item.id === item.id ? { ...row, status: 'scanning', errorMessage: undefined } : row
      )
    );
    const analyzed = await analyzeSingleItem(item);
    setResults((prev) => prev.map((row) => (row.item.id === item.id ? analyzed : row)));
    if (inspectedResult?.item.id === item.id) {
      setInspectedResult(analyzed);
    }
  };

  // Summary metrics
  const stats = useMemo(() => {
    let pass = 0;
    let warning = 0;
    let fail = 0;
    let systemError = 0;
    let done = 0;
    const issueCounts: Partial<Record<QCIssueCode, number>> = {};

    for (const r of results) {
      if (r.status === 'pass') {
        pass++;
        done++;
      } else if (r.status === 'warning') {
        warning++;
        done++;
      } else if (r.status === 'fail') {
        fail++;
        done++;
      } else if (r.status === 'system_error') {
        systemError++;
        done++;
      }

      for (const issue of r.issues) {
        issueCounts[issue.code] = (issueCounts[issue.code] || 0) + 1;
      }
    }

    const total = results.length;
    const progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
    return { total, done, pass, warning, fail, systemError, progressPct, issueCounts };
  }, [results]);

  const filteredResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return results.filter((r) => {
      if (statusFilter === 'fail' && r.status !== 'fail' && r.status !== 'system_error') return false;
      if (statusFilter === 'warning' && r.status !== 'warning') return false;
      if (statusFilter === 'pass' && r.status !== 'pass') return false;
      if (
        statusFilter === 'issues' &&
        r.status !== 'fail' &&
        r.status !== 'warning' &&
        r.status !== 'system_error'
      ) {
        return false;
      }
      if (issueFilter !== 'all' && !r.issues.some((i) => i.code === issueFilter)) {
        return false;
      }
      if (q) {
        const hay = `${r.item.name} ${r.item.folderPath} ${r.issues.map((i) => i.title).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [results, statusFilter, issueFilter, searchQuery]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedFlag(label);
      setTimeout(() => setCopiedFlag(null), 2200);
    });
  };

  const handleCopyBadList = () => {
    const badRows = results.filter((r) => r.status === 'fail' || r.status === 'warning');
    if (badRows.length === 0) return;
    const lines = badRows.map((r) => {
      const reasons = r.issues.map((i) => `${i.title}${i.metric ? ` (${i.metric})` : ''}`).join('; ');
      const prefix = r.status === 'fail' ? '[LỖI]' : '[CẢNH BÁO]';
      const folder = r.item.folderPath ? `${r.item.folderPath}/` : '';
      const link = r.item.webViewLink ? ` | ${r.item.webViewLink}` : '';
      return `${prefix} ${folder}${r.item.name} — ${reasons}${link}`;
    });
    copyText(lines.join('\n'), 'bad-list');
  };

  const handleExportCsv = () => {
    const header = [
      'TrangThai',
      'DiemChatLuong',
      'ThuMuc',
      'TenFile',
      'DungLuong',
      'ThoiLuong_s',
      'DoPhanGiai',
      'FPS',
      'Bitrate_kbps',
      'DoSacNet',
      'TyLeDen_%',
      'TyLeDungHinh_%',
      'TyLeGiatLag_%',
      'CacLoiPhatHien',
      'LinkDrive',
    ];

    const escapeCsv = (val: string | number | null | undefined) => {
      const s = val === null || val === undefined ? '' : String(val);
      return `"${s.replace(/"/g, '""')}"`;
    };

    const rows = results.map((r) => [
      r.status.toUpperCase(),
      r.qualityScore,
      r.item.folderPath,
      r.item.name,
      formatBytes(r.item.sizeBytes),
      r.metrics?.durationSec ?? '',
      r.metrics?.width && r.metrics?.height ? `${r.metrics.width}x${r.metrics.height}` : '',
      r.metrics?.fps ?? '',
      r.metrics?.bitrateKbps ?? '',
      r.metrics?.sharpnessScore ?? '',
      r.metrics?.blackRatio !== null && r.metrics?.blackRatio !== undefined
        ? Math.round(r.metrics.blackRatio * 100)
        : '',
      r.metrics?.freezeRatio !== null && r.metrics?.freezeRatio !== undefined
        ? Math.round(r.metrics.freezeRatio * 100)
        : '',
      r.metrics?.stutterRatio !== null && r.metrics?.stutterRatio !== undefined
        ? Math.round(r.metrics.stutterRatio * 100)
        : '',
      r.issues.map((i) => `${i.title}${i.metric ? ` (${i.metric})` : ''}`).join(' | ') ||
        r.errorMessage ||
        'Đạt chuẩn',
      r.item.webViewLink,
    ]);

    const csv = '\uFEFF' + [header, ...rows].map((row) => row.map(escapeCsv).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `AVH-SourceQC-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Studio Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-[#09090b]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500 to-indigo-600 shadow-lg shadow-sky-500/20">
              <ShieldCheck className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
                  AVH <span className="text-sky-400">SourceQC</span>
                </h1>
                <span className="hidden rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300 sm:inline-block">
                  Video QC Workstation
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Lọc source tự động: clip hỏng, 1s trống, đen hình, mờ mất nét & giật lag
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {health && (
              <div className="hidden items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-xs text-zinc-300 md:flex">
                <span
                  className={`h-2 w-2 rounded-full ${
                    health.ffmpegReady && health.ffprobeReady
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                      : 'bg-amber-400'
                  }`}
                />
                <span>FFmpeg QC Ready</span>
                {health.hasServiceAccount ? (
                  <span className="ml-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                    Auto Drive Auth
                  </span>
                ) : health.hasServerDriveApiKey ? (
                  <span className="ml-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                    Drive API
                  </span>
                ) : null}
              </div>
            )}

            {!health?.hasServiceAccount &&
              googleClientId &&
              (googleUserEmail ? (
                <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-200">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                  <span className="max-w-[150px] truncate font-medium">{googleUserEmail}</span>
                  <button
                    type="button"
                    onClick={handleGoogleSignOut}
                    title="Đăng xuất Google Drive"
                    className="ml-1 rounded p-0.5 text-emerald-300 hover:bg-emerald-500/20 hover:text-white"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={isGoogleSigningIn}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-zinc-900 shadow-sm transition hover:bg-zinc-200 disabled:opacity-60"
                >
                  {isGoogleSigningIn ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <LogIn className="h-3.5 w-3.5" />
                  )}
                  <span>Đăng nhập Google Drive</span>
                </button>
              ))}

            <button
              type="button"
              onClick={() => setShowAuthDrawer((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                customApiKey || customAccessToken
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700 hover:text-white'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">API / Token</span>
              {(customApiKey || customAccessToken) && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-6 px-4 py-6 sm:px-6">
        {/* Optional Drive Auth Drawer */}
        {showAuthDrawer && (
          <section className="rounded-2xl border border-zinc-800 bg-[#111114] p-4 shadow-xl">
            <div className="mb-3 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Cấu hình kết nối Google Drive nâng cao (Tùy chọn)
                </h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Mặc định web tự đọc được các thư mục Drive bật chia sẻ công khai (&quot;Bất kỳ ai có đường liên kết&quot;).
                  Chỉ cần nhập bên dưới nếu bạn quét thư mục cực lớn (&gt;50 clip/folder) hoặc thư mục riêng tư của công ty.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAuthDrawer(false)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Google Drive API Key (cho thư mục công khai lớn)
                </label>
                <input
                  type="password"
                  value={customApiKey}
                  onChange={(e) => setCustomApiKey(e.target.value)}
                  placeholder="AIzaSy..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Google OAuth Access Token (cho thư mục riêng tư)
                </label>
                <input
                  type="password"
                  value={customAccessToken}
                  onChange={(e) => setCustomAccessToken(e.target.value)}
                  placeholder="ya29.a0..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          </section>
        )}

        {/* Input & Preset Card */}
        <section className="overflow-hidden rounded-2xl border border-zinc-800 bg-[#111114] shadow-2xl shadow-black/40">
          {/* Source Mode Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950/50 px-4 py-2.5 sm:px-6">
            <div className="inline-flex rounded-xl border border-zinc-800 bg-zinc-900/90 p-1">
              <button
                type="button"
                onClick={() => setInputTab('drive')}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
                  inputTab === 'drive'
                    ? 'bg-sky-500 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Cloud className="h-3.5 w-3.5" />
                Link Google Drive
              </button>
              <button
                type="button"
                onClick={() => setInputTab('local')}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
                  inputTab === 'local'
                    ? 'bg-sky-500 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <HardDrive className="h-3.5 w-3.5" />
                File / Ổ cứng Local
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowAdvancedRules((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
              Tinh chỉnh ngưỡng lọc
              {showAdvancedRules ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          <div className="space-y-5 p-4 sm:p-6">
            {/* Drive Input Form */}
            {inputTab === 'drive' ? (
              <form onSubmit={handleScanDrive} className="space-y-3.5">
                <div className="flex flex-col gap-3 sm:flex-row">
                  <div className="relative flex-1">
                    <FolderOpen className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={driveUrl}
                      onChange={(e) => setDriveUrl(e.target.value)}
                      placeholder="Dán link thư mục hoặc file video Google Drive (vd: https://drive.google.com/drive/folders/...)"
                      className="w-full rounded-xl border border-zinc-700/80 bg-zinc-950 py-3 pl-10 pr-4 text-sm text-white placeholder-zinc-500 transition focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isListingDrive || isProcessing}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-sky-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-sky-500/20 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isListingDrive ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Đang đọc Drive...
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        Quét & Lọc Video
                      </>
                    )}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-zinc-400">
                  <label className="inline-flex cursor-pointer items-center gap-2 select-none hover:text-zinc-200">
                    <input
                      type="checkbox"
                      checked={recursive}
                      onChange={(e) => setRecursive(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-sky-500"
                    />
                    Quét cả thư mục con (Subfolders)
                  </label>

                  <label className="inline-flex cursor-pointer items-center gap-2 select-none hover:text-zinc-200">
                    <input
                      type="checkbox"
                      checked={rules.deepScan}
                      onChange={(e) => updateRule('deepScan', e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-sky-500"
                    />
                    Phân tích sâu hình ảnh (bắt mờ, màn hình đen, đứng hình, giật lag)
                  </label>

                  {health?.hasServiceAccount ? (
                    <span className="text-emerald-400/90">
                      • Đã kết nối tự động Google Drive (không cần đăng nhập). Thư mục riêng tư chỉ cần chia sẻ cho{' '}
                      <button
                        type="button"
                        onClick={() =>
                          health.serviceAccountEmail &&
                          copyText(health.serviceAccountEmail, 'sa-email')
                        }
                        className="font-mono underline decoration-emerald-500/50 hover:text-emerald-300"
                        title="Bấm để copy email bot"
                      >
                        {copiedFlag === 'sa-email' ? 'Đã copy email!' : health.serviceAccountEmail}
                      </button>
                    </span>
                  ) : googleClientId && !googleUserEmail ? (
                    <button
                      type="button"
                      onClick={handleGoogleSignIn}
                      className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 hover:underline"
                    >
                      <LogIn className="h-3 w-3" />
                      Đăng nhập Google Drive để tránh giới hạn Quota tải &amp; đọc thư mục riêng tư
                    </button>
                  ) : (
                    <span className="text-zinc-500">
                      • {googleUserEmail
                        ? `Đang dùng tài khoản Google (${googleUserEmail}) — không bị giới hạn tải ẩn danh`
                        : 'Mẹo: Bật quyền chia sẻ Drive ở chế độ "Bất kỳ ai có đường liên kết"'}
                    </span>
                  )}
                </div>
              </form>
            ) : (
              /* Local Drag & Drop Panel */
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  handleLocalFiles(e.dataTransfer.files);
                }}
                className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-zinc-700/80 bg-zinc-950/60 px-6 py-8 text-center transition hover:border-sky-500/60"
              >
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-400">
                  <UploadCloud className="h-6 w-6" />
                </div>
                <p className="text-sm font-semibold text-white">
                  Kéo thả video từ máy tính / thẻ nhớ vào đây để lọc tức thì
                </p>
                <p className="mt-1 max-w-lg text-xs text-zinc-400">
                  Xử lý trực tiếp trên trình duyệt — không cần upload lên mạng, cực nhanh cho source dung lượng hàng chục GB.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-400"
                  >
                    <Film className="h-3.5 w-3.5" />
                    Chọn nhiều file video
                  </button>
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Chọn cả thư mục
                  </button>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => handleLocalFiles(e.target.files)}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                  className="hidden"
                  onChange={(e) => handleLocalFiles(e.target.files)}
                />
              </div>
            )}

            {/* Quick Presets */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                  Bộ tiêu chuẩn lọc nhanh (Presets)
                </span>
                {activePresetId === 'custom' && (
                  <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                    Đang dùng ngưỡng tùy chỉnh
                  </span>
                )}
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {QC_PRESETS.map((preset) => {
                  const active = activePresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handlePresetSelect(preset.id)}
                      className={`rounded-xl border p-3 text-left transition ${
                        active
                          ? 'border-sky-500/80 bg-sky-500/10 shadow-sm shadow-sky-500/10'
                          : 'border-zinc-800 bg-zinc-950/60 hover:border-zinc-700 hover:bg-zinc-900/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-xs font-semibold ${active ? 'text-sky-300' : 'text-zinc-200'}`}>
                          {preset.name}
                        </span>
                        {active && <CheckCircle2 className="h-3.5 w-3.5 text-sky-400 shrink-0" />}
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                        {preset.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Collapsible Detailed Thresholds */}
            {showAdvancedRules && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>Thời lượng tối thiểu</span>
                      <span className="font-mono text-sky-400">{rules.minDurationSec}s</span>
                    </label>
                    <input
                      type="range"
                      min={0.5}
                      max={10}
                      step={0.5}
                      value={rules.minDurationSec}
                      onChange={(e) => updateRule('minDurationSec', Number(e.target.value))}
                      className="mt-2 w-full accent-sky-500"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">Bắt clip bấm nhầm 1s–2s</p>
                  </div>

                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>Chuẩn độ phân giải (cạnh ngắn)</span>
                      <span className="font-mono text-sky-400">{rules.minShortSidePx}p</span>
                    </label>
                    <select
                      value={rules.minShortSidePx}
                      onChange={(e) => updateRule('minShortSidePx', Number(e.target.value))}
                      className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-sky-500 focus:outline-none"
                    >
                      <option value={480}>480p (SD)</option>
                      <option value={720}>720p (HD)</option>
                      <option value={1080}>1080p (Full HD — ngang & dọc)</option>
                      <option value={1440}>1440p (2K)</option>
                      <option value={2160}>2160p (4K UHD)</option>
                    </select>
                  </div>

                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>Ngưỡng sắc nét (chống mờ)</span>
                      <span className="font-mono text-sky-400">{rules.minSharpness}</span>
                    </label>
                    <input
                      type="range"
                      min={20}
                      max={150}
                      step={5}
                      value={rules.minSharpness}
                      onChange={(e) => updateRule('minSharpness', Number(e.target.value))}
                      className="mt-2 w-full accent-sky-500"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">Càng cao lọc mờ càng gắt</p>
                  </div>

                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>Ngưỡng giật lag / rớt frame</span>
                      <span className="font-mono text-sky-400">
                        {Math.round(rules.maxLagRatio * 100)}%
                      </span>
                    </label>
                    <input
                      type="range"
                      min={5}
                      max={40}
                      step={1}
                      value={Math.round(rules.maxLagRatio * 100)}
                      onChange={(e) => updateRule('maxLagRatio', Number(e.target.value) / 100)}
                      className="mt-2 w-full accent-sky-500"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">Tỷ lệ nhảy PTS / lặp frame</p>
                  </div>

                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>FPS tối thiểu</span>
                      <span className="font-mono text-sky-400">{rules.minFps} fps</span>
                    </label>
                    <input
                      type="range"
                      min={15}
                      max={60}
                      step={1}
                      value={rules.minFps}
                      onChange={(e) => updateRule('minFps', Number(e.target.value))}
                      className="mt-2 w-full accent-sky-500"
                    />
                  </div>

                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>Bitrate tối thiểu</span>
                      <span className="font-mono text-sky-400">
                        {(rules.minBitrateKbps / 1000).toFixed(1)} Mbps
                      </span>
                    </label>
                    <input
                      type="range"
                      min={500}
                      max={20000}
                      step={500}
                      value={rules.minBitrateKbps}
                      onChange={(e) => updateRule('minBitrateKbps', Number(e.target.value))}
                      className="mt-2 w-full accent-sky-500"
                    />
                  </div>

                  <div>
                    <label className="flex justify-between text-xs text-zinc-300">
                      <span>Tối đa màn hình đen</span>
                      <span className="font-mono text-sky-400">
                        {Math.round(rules.maxBlackRatio * 100)}%
                      </span>
                    </label>
                    <input
                      type="range"
                      min={10}
                      max={80}
                      step={5}
                      value={Math.round(rules.maxBlackRatio * 100)}
                      onChange={(e) => updateRule('maxBlackRatio', Number(e.target.value) / 100)}
                      className="mt-2 w-full accent-sky-500"
                    />
                  </div>

                  <div className="flex flex-col justify-between gap-2">
                    <label className="flex items-center justify-between text-xs text-zinc-300">
                      <span>Số luồng quét song song</span>
                      <select
                        value={concurrency}
                        onChange={(e) => setConcurrency(Number(e.target.value))}
                        className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-sky-400"
                      >
                        <option value={1}>1 luồng</option>
                        <option value={2}>2 luồng</option>
                        <option value={3}>3 luồng</option>
                      </select>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                      <input
                        type="checkbox"
                        checked={rules.requireAudio}
                        onChange={(e) => updateRule('requireAudio', e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 accent-sky-500"
                      />
                      Bắt buộc phải có âm thanh (Audio)
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* Error Alert */}
            {scanError && (
              <div className="flex items-start gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <div className="flex-1 leading-relaxed">{scanError}</div>
                <button
                  type="button"
                  onClick={() => setScanError(null)}
                  className="text-rose-300 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Results Dashboard */}
        {results.length > 0 && (
          <section className="space-y-4">
            {/* Scan Meta & Progress Bar */}
            <div className="rounded-2xl border border-zinc-800 bg-[#111114] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-white">
                      {scanMeta?.folderName || 'Kết quả kiểm định'}
                    </h2>
                    {isProcessing && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        {isPaused ? 'Đang tạm dừng' : `Đang quét ${stats.done}/${stats.total}`}
                      </span>
                    )}
                    {!isProcessing && stats.done === stats.total && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Hoàn tất
                      </span>
                    )}
                  </div>
                  {scanMeta?.note && (
                    <p className="mt-1 text-xs text-amber-300/90">{scanMeta.note}</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isProcessing ? (
                    <>
                      <button
                        type="button"
                        onClick={togglePause}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                      >
                        {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                        {isPaused ? 'Tiếp tục' : 'Tạm dừng'}
                      </button>
                      <button
                        type="button"
                        onClick={handleStopScan}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                      >
                        <X className="h-3.5 w-3.5" />
                        Dừng
                      </button>
                    </>
                  ) : (
                    <>
                      {(stats.systemError > 0 || stats.done < stats.total) && (
                        <button
                          type="button"
                          onClick={handleRetryFailed}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Quét lại clip chưa xong
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCopyBadList}
                        disabled={stats.fail + stats.warning === 0}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
                      >
                        {copiedFlag === 'bad-list' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <ClipboardCopy className="h-3.5 w-3.5" />
                        )}
                        {copiedFlag === 'bad-list' ? 'Đã copy DS lỗi!' : 'Copy DS clip lỗi'}
                      </button>
                      <button
                        type="button"
                        onClick={handleExportCsv}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Xuất CSV
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResults([]);
                          setScanMeta(null);
                        }}
                        title="Xóa danh sách"
                        className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Progress Track */}
              <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-zinc-900">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-500 transition-all duration-300"
                  style={{ width: `${stats.progressPct}%` }}
                />
              </div>

              {/* KPI Cards */}
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setIssueFilter('all');
                  }}
                  className={`rounded-xl border p-3 text-left transition ${
                    statusFilter === 'all' && issueFilter === 'all'
                      ? 'border-sky-500/60 bg-sky-500/10'
                      : 'border-zinc-800/90 bg-zinc-950/60 hover:border-zinc-700'
                  }`}
                >
                  <div className="text-[11px] font-medium uppercase text-zinc-400">Tổng số clip</div>
                  <div className="mt-1 font-mono text-2xl font-bold text-white">{stats.total}</div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('fail');
                    setIssueFilter('all');
                  }}
                  className={`rounded-xl border p-3 text-left transition ${
                    statusFilter === 'fail'
                      ? 'border-rose-500/70 bg-rose-500/15'
                      : 'border-zinc-800/90 bg-zinc-950/60 hover:border-rose-500/40'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-medium uppercase text-rose-400">
                    <span>Clip lỗi / Hỏng</span>
                    <XCircle className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-rose-400">
                    {stats.fail + stats.systemError}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('warning');
                    setIssueFilter('all');
                  }}
                  className={`rounded-xl border p-3 text-left transition ${
                    statusFilter === 'warning'
                      ? 'border-amber-500/70 bg-amber-500/15'
                      : 'border-zinc-800/90 bg-zinc-950/60 hover:border-amber-500/40'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-medium uppercase text-amber-400">
                    <span>Cảnh báo (Xem lại)</span>
                    <AlertTriangle className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-amber-400">
                    {stats.warning}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('pass');
                    setIssueFilter('all');
                  }}
                  className={`rounded-xl border p-3 text-left transition ${
                    statusFilter === 'pass'
                      ? 'border-emerald-500/70 bg-emerald-500/15'
                      : 'border-zinc-800/90 bg-zinc-950/60 hover:border-emerald-500/40'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-medium uppercase text-emerald-400">
                    <span>Đạt chuẩn QC</span>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 font-mono text-2xl font-bold text-emerald-400">
                    {stats.pass}
                  </div>
                </button>
              </div>

              {/* Defect Category Chips */}
              {Object.keys(stats.issueCounts).length > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-zinc-800/80 pt-3.5">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                    Phân loại lỗi:
                  </span>
                  <button
                    type="button"
                    onClick={() => setIssueFilter('all')}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                      issueFilter === 'all'
                        ? 'bg-zinc-200 text-zinc-950'
                        : 'bg-zinc-900 text-zinc-400 hover:text-white'
                    }`}
                  >
                    Tất cả lỗi
                  </button>
                  {(Object.entries(stats.issueCounts) as Array<[QCIssueCode, number]>).map(
                    ([code, count]) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => {
                          setIssueFilter(issueFilter === code ? 'all' : code);
                          setStatusFilter('all');
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                          issueFilter === code
                            ? 'border-rose-400 bg-rose-500/20 text-rose-200'
                            : 'border-zinc-800 bg-zinc-900/90 text-zinc-300 hover:border-zinc-700'
                        }`}
                      >
                        <span>{ISSUE_LABELS[code] || code}</span>
                        <span className="rounded-full bg-zinc-800 px-1.5 py-0.2 font-mono text-[10px] text-rose-300">
                          {count}
                        </span>
                      </button>
                    )
                  )}
                </div>
              )}
            </div>

            {/* Filter Toolbar + Table */}
            <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-[#111114]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 px-4 py-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', `Tất cả (${stats.total})`],
                      ['issues', `Cần xử lý (${stats.fail + stats.warning + stats.systemError})`],
                      ['fail', `Lỗi nặng (${stats.fail + stats.systemError})`],
                      ['warning', `Cảnh báo (${stats.warning})`],
                      ['pass', `Đạt (${stats.pass})`],
                    ] as Array<[StatusFilter, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setStatusFilter(key)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                        statusFilter === key
                          ? 'bg-sky-500/20 text-sky-300 ring-1 ring-inset ring-sky-500/40'
                          : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm tên clip, thư mục, lỗi..."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-500 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Result Rows */}
              <div className="divide-y divide-zinc-800/70">
                {filteredResults.length === 0 ? (
                  <div className="px-6 py-12 text-center text-sm text-zinc-400">
                    Không có clip nào khớp với bộ lọc hiện tại.
                  </div>
                ) : (
                  filteredResults.map((row) => (
                    <ResultRow
                      key={row.item.id}
                      row={row}
                      onInspect={() => setInspectedResult(row)}
                      onRescan={() => handleRescanSingle(row.item)}
                      onCopyName={() => copyText(row.item.name, row.item.id)}
                      isCopied={copiedFlag === row.item.id}
                    />
                  ))
                )}
              </div>
            </div>
          </section>
        )}

        {/* Empty State Guide */}
        {results.length === 0 && !isListingDrive && (
          <section className="grid gap-4 sm:grid-cols-3">
            <FeatureCard
              title="1. Bắt clip hỏng & 1s rỗng"
              desc="Tự động phát hiện file lỗi không giải mã được, clip bấm nhầm 1–2 giây, màn hình đen hoặc video đứng yên không có nội dung."
            />
            <FeatureCard
              title="2. Chấm độ nét & chống lag"
              desc="Đo độ sắc nét Laplacian từng khung hình (tránh phạt nhầm bokeh) kết hợp kiểm tra rớt timestamp PTS và lặp khung hình."
            />
            <FeatureCard
              title="3. Xuất báo cáo cho Team"
              desc="Xem ảnh chụp frame ngay trên bảng, mở thẳng file lỗi trên Google Drive, copy danh sách clip cần loại hoặc xuất file CSV."
            />
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-900 py-4 text-center text-xs text-zinc-500">
        AVH SourceQC • Tự động hóa kiểm định chất lượng source video cho đội ngũ sản xuất
      </footer>

      {/* Detail Inspection Modal */}
      {inspectedResult && (
        <InspectionModal
          result={inspectedResult}
          onClose={() => setInspectedResult(null)}
          onRescan={() => handleRescanSingle(inspectedResult.item)}
        />
      )}
    </div>
  );
}

function StatusPill({ status, score }: { status: QCStatus; score: number }) {
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-400">
        Chờ quét
      </span>
    );
  }
  if (status === 'scanning') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
        <Loader2 className="h-3 w-3 animate-spin" />
        Đang kiểm tra
      </span>
    );
  }
  if (status === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
        <CheckCircle2 className="h-3 w-3" />
        ĐẠT • {score}
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
        <AlertTriangle className="h-3 w-3" />
        CẢNH BÁO • {score}
      </span>
    );
  }
  if (status === 'system_error') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[11px] font-semibold text-purple-300">
        <AlertCircle className="h-3 w-3" />
        LỖI TẢI
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/50 bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-300">
      <XCircle className="h-3 w-3" />
      LỖI • {score}
    </span>
  );
}

function ResultRow({
  row,
  onInspect,
  onRescan,
  onCopyName,
  isCopied,
}: {
  row: QCResult;
  onInspect: () => void;
  onRescan: () => void;
  onCopyName: () => void;
  isCopied: boolean;
}) {
  const m = row.metrics;
  const thumb = row.previewDataUrl || row.item.thumbnailLink;

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 transition hover:bg-zinc-900/50 lg:flex-row lg:items-center">
      {/* Thumbnail + Name */}
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <button
          type="button"
          onClick={onInspect}
          className="group relative h-16 w-28 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950"
        >
          {thumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={thumb}
              alt={row.item.name}
              className="h-full w-full object-cover transition group-hover:scale-105"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-zinc-600">
              {row.status === 'scanning' ? (
                <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
              ) : (
                <Film className="h-5 w-5" />
              )}
            </div>
          )}
          <div className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 transition group-hover:opacity-100">
            <Eye className="h-4 w-4 text-white" />
          </div>
          {m?.durationSec !== null && m?.durationSec !== undefined && (
            <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-zinc-100">
              {formatDuration(m.durationSec)}
            </span>
          )}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={row.status} score={row.qualityScore} />
            <button
              type="button"
              onClick={onInspect}
              className="truncate text-left text-sm font-semibold text-zinc-100 hover:text-sky-300"
              title={row.item.name}
            >
              {row.item.name}
            </button>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-zinc-400">
            {row.item.folderPath && (
              <span className="truncate font-sans text-zinc-500">{row.item.folderPath}</span>
            )}
            <span>{formatBytes(row.item.sizeBytes)}</span>
            {m?.width && m?.height && (
              <span>
                {m.width}×{m.height}
              </span>
            )}
            {m?.fps && <span>{m.fps.toFixed(1)} fps</span>}
            {m?.bitrateKbps && <span>{formatBitrate(m.bitrateKbps)}</span>}
            {m?.sharpnessScore !== null && m?.sharpnessScore !== undefined && (
              <span>Nét: {m.sharpnessScore.toFixed(0)}</span>
            )}
            {m && (
              <span className="inline-flex items-center gap-1">
                {m.hasAudio ? (
                  <Volume2 className="h-3 w-3 text-zinc-400" />
                ) : (
                  <VolumeX className="h-3 w-3 text-zinc-500" />
                )}
              </span>
            )}
          </div>

          {/* Issue Badges */}
          {row.issues.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {row.issues.map((issue, idx) => (
                <span
                  key={`${issue.code}-${idx}`}
                  title={issue.detail}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                    issue.severity === 'error'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  {issue.title}
                  {issue.metric && (
                    <span className="font-mono text-[10px] opacity-80">({issue.metric})</span>
                  )}
                </span>
              ))}
            </div>
          )}

          {row.errorMessage && (
            <p className="mt-1.5 text-xs text-purple-300">{row.errorMessage}</p>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex shrink-0 items-center gap-1.5 self-end lg:self-center">
        <button
          type="button"
          onClick={onInspect}
          className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white"
        >
          Chi tiết
        </button>
        <button
          type="button"
          onClick={onCopyName}
          title="Copy tên file"
          className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-white"
        >
          {isCopied ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <ClipboardCopy className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={onRescan}
          disabled={row.status === 'scanning'}
          title="Quét lại clip này"
          className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-white disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${row.status === 'scanning' ? 'animate-spin' : ''}`} />
        </button>
        {row.item.webViewLink && (
          <a
            href={row.item.webViewLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-sky-600 hover:text-white"
          >
            Drive
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
    </div>
  );
}

function FeatureCard({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="rounded-2xl border border-zinc-800/80 bg-[#111114]/80 p-5">
      <h3 className="text-sm font-semibold text-white">{title}</h3>
      <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{desc}</p>
    </div>
  );
}

function InspectionModal({
  result,
  onClose,
  onRescan,
}: {
  result: QCResult;
  onClose: () => void;
  onRescan: () => void;
}) {
  const m = result.metrics;
  const thumb = result.previewDataUrl || result.item.thumbnailLink;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-zinc-800 bg-[#111114] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-zinc-800 pb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <StatusPill status={result.status} score={result.qualityScore} />
              <span className={`font-mono text-sm font-bold ${scoreColorClass(result.qualityScore)}`}>
                {result.qualityScore}/100
              </span>
            </div>
            <h3 className="mt-1.5 break-all text-base font-bold text-white">{result.item.name}</h3>
            {result.item.folderPath && (
              <p className="text-xs text-zinc-400">{result.item.folderPath}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Frame Preview */}
        {thumb && (
          <div className="mt-4 overflow-hidden rounded-xl border border-zinc-800 bg-black">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={thumb} alt={result.item.name} className="mx-auto max-h-64 object-contain" />
          </div>
        )}

        {/* Issues List */}
        <div className="mt-4 space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Kết luận kiểm định ({result.issues.length} vấn đề)
          </h4>
          {result.issues.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
              Video đạt tất cả tiêu chuẩn chất lượng đã cấu hình.
            </div>
          ) : (
            result.issues.map((issue, idx) => (
              <div
                key={`${issue.code}-${idx}`}
                className={`rounded-xl border p-3 ${
                  issue.severity === 'error'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-100'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                  <span>{issue.title}</span>
                  {issue.metric && <span className="font-mono">{issue.metric}</span>}
                </div>
                <p className="mt-1 text-xs opacity-90">{issue.detail}</p>
              </div>
            ))
          )}
        </div>

        {/* Technical Telemetry */}
        {m && (
          <div className="mt-4">
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Thông số kỹ thuật đo được
            </h4>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <MetricBox label="Thời lượng" value={formatDuration(m.durationSec)} />
              <MetricBox
                label="Độ phân giải"
                value={m.width && m.height ? `${m.width} × ${m.height}` : '—'}
              />
              <MetricBox label="FPS" value={m.fps ? `${m.fps.toFixed(2)} fps` : '—'} />
              <MetricBox label="Bitrate" value={formatBitrate(m.bitrateKbps)} />
              <MetricBox
                label="Độ sắc nét (Laplacian)"
                value={m.sharpnessScore !== null ? `${m.sharpnessScore.toFixed(1)}` : '—'}
              />
              <MetricBox
                label="Độ sáng trung bình"
                value={m.meanBrightness !== null ? `${m.meanBrightness.toFixed(0)} / 255` : '—'}
              />
              <MetricBox
                label="Tỷ lệ màn hình đen"
                value={m.blackRatio !== null ? `${Math.round(m.blackRatio * 100)}%` : '—'}
              />
              <MetricBox
                label="Tỷ lệ đứng hình"
                value={m.freezeRatio !== null ? `${Math.round(m.freezeRatio * 100)}%` : '—'}
              />
              <MetricBox
                label="Tỷ lệ giật / lặp frame"
                value={m.stutterRatio !== null ? `${Math.round(m.stutterRatio * 100)}%` : '—'}
              />
              <MetricBox label="Codec hình" value={m.videoCodec || '—'} />
              <MetricBox
                label="Âm thanh"
                value={m.hasAudio ? m.audioCodec || 'Có Audio' : 'Không có Audio'}
              />
              <MetricBox
                label="Thời gian phân tích"
                value={`${(m.elapsedMs / 1000).toFixed(1)}s (${m.scanMode})`}
              />
            </div>
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2 border-t border-zinc-800 pt-3">
          <button
            type="button"
            onClick={onRescan}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Quét lại
          </button>
          {result.item.webViewLink && (
            <a
              href={result.item.webViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-400"
            >
              Mở trên Google Drive
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

function MetricBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800/80 bg-zinc-950 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-0.5 font-mono text-xs font-semibold text-zinc-200">{value}</div>
    </div>
  );
}
