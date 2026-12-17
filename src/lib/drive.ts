import { getServiceAccountAccessToken } from '@/lib/google-service-account';
import type { DriveScanResponse, DriveVideoItem } from '@/types/qc';

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.webm',
  '.mts',
  '.m2ts',
  '.mxf',
  '.3gp',
  '.flv',
  '.wmv',
  '.ts',
  '.mpg',
  '.mpeg',
  '.vob',
  '.ogv',
]);

const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface ParsedDriveTarget {
  id: string;
  kind: 'folder' | 'file' | 'unknown';
}

export function isVideoFilename(name: string): boolean {
  const lower = name.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return VIDEO_EXTENSIONS.has(lower.slice(dotIdx));
}

export function isVideoMimeOrName(mimeType: string | undefined, name: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith('video/')) {
    return true;
  }
  return isVideoFilename(name);
}

export function parseDriveUrl(input: string): ParsedDriveTarget | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Raw Drive ID
  if (/^[a-zA-Z0-9_-]{18,}$/.test(trimmed)) {
    return { id: trimmed, kind: 'unknown' };
  }

  let url: URL;
  try {
    url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const pathname = url.pathname;

  // /drive/folders/<ID> or /drive/u/0/folders/<ID> or /drive/mobile/folders/<ID>
  const folderMatch = pathname.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) {
    return { id: folderMatch[1], kind: 'folder' };
  }

  // /file/d/<ID>/view
  const fileMatch = pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (fileMatch) {
    return { id: fileMatch[1], kind: 'file' };
  }

  // ?id=<ID>
  const idParam = url.searchParams.get('id');
  if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) {
    return { id: idParam, kind: 'unknown' };
  }

  return null;
}

interface DriveApiFile {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  videoMediaMetadata?: {
    width?: number;
    height?: number;
    durationMillis?: string;
  };
}

interface DriveApiListResponse {
  files?: DriveApiFile[];
  nextPageToken?: string;
  error?: {
    code?: number;
    message?: string;
  };
}

function buildAuthHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (accessToken?.trim()) {
    headers.Authorization = `Bearer ${accessToken.trim()}`;
  }
  return headers;
}

function mapApiFileToVideoItem(file: DriveApiFile, folderPath: string): DriveVideoItem {
  const durMs = file.videoMediaMetadata?.durationMillis
    ? Number(file.videoMediaMetadata.durationMillis)
    : null;
  return {
    id: file.id,
    name: file.name,
    folderPath,
    mimeType: file.mimeType || 'video/mp4',
    sizeBytes: file.size ? Number(file.size) : null,
    webViewLink: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`,
    thumbnailLink: file.thumbnailLink || null,
    driveDurationSec: durMs && Number.isFinite(durMs) ? Number((durMs / 1000).toFixed(2)) : null,
    driveWidth: file.videoMediaMetadata?.width ?? null,
    driveHeight: file.videoMediaMetadata?.height ?? null,
    source: 'drive',
  };
}

async function fetchDriveApiMetadata(
  id: string,
  apiKey?: string,
  accessToken?: string
): Promise<DriveApiFile | null> {
  const params = new URLSearchParams({
    fields: 'id,name,mimeType,size,webViewLink,thumbnailLink,videoMediaMetadata',
    supportsAllDrives: 'true',
  });
  if (!accessToken && apiKey) {
    params.set('key', apiKey);
  }
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?${params.toString()}`, {
    headers: buildAuthHeaders(accessToken),
    cache: 'no-store',
  });
  if (!res.ok) return null;
  return (await res.json()) as DriveApiFile;
}

async function scanViaDriveApi(
  target: ParsedDriveTarget,
  apiKey: string | undefined,
  accessToken: string | undefined,
  recursive: boolean,
  maxVideos = 500
): Promise<DriveScanResponse> {
  const rootMeta = await fetchDriveApiMetadata(target.id, apiKey, accessToken);

  if (rootMeta && rootMeta.mimeType && rootMeta.mimeType !== FOLDER_MIME) {
    const item = mapApiFileToVideoItem(rootMeta, '');
    return {
      folderId: target.id,
      folderName: rootMeta.name || 'Single Video',
      scanMethod: 'single-file',
      totalVideos: 1,
      totalFolders: 0,
      videos: [item],
    };
  }

  const folderName = rootMeta?.name || `Drive Folder (${target.id.slice(0, 8)}...)`;
  const videos: DriveVideoItem[] = [];
  const visitedFolders = new Set<string>();
  const queue: Array<{ id: string; path: string; depth: number }> = [
    { id: target.id, path: '', depth: 0 },
  ];
  let totalFolders = 0;

  while (queue.length > 0 && videos.length < maxVideos) {
    const current = queue.shift()!;
    if (visitedFolders.has(current.id) || current.depth > 5) continue;
    visitedFolders.add(current.id);
    if (current.depth > 0) totalFolders++;

    let pageToken: string | undefined;
    do {
      const q = `'${current.id}' in parents and trashed = false`;
      const params = new URLSearchParams({
        q,
        fields: 'nextPageToken,files(id,name,mimeType,size,webViewLink,thumbnailLink,videoMediaMetadata)',
        pageSize: '200',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        orderBy: 'folder,name',
      });
      if (pageToken) params.set('pageToken', pageToken);
      if (!accessToken && apiKey) params.set('key', apiKey);

      const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
        headers: buildAuthHeaders(accessToken),
        cache: 'no-store',
      });

      const data = (await res.json()) as DriveApiListResponse;
      if (!res.ok) {
        const msg = data.error?.message || `Google Drive API trả về lỗi HTTP ${res.status}`;
        throw new Error(msg);
      }

      for (const file of data.files || []) {
        if (file.mimeType === FOLDER_MIME) {
          if (recursive && current.depth < 5) {
            const subPath = current.path ? `${current.path} / ${file.name}` : file.name;
            queue.push({ id: file.id, path: subPath, depth: current.depth + 1 });
          }
        } else if (isVideoMimeOrName(file.mimeType, file.name)) {
          videos.push(mapApiFileToVideoItem(file, current.path));
          if (videos.length >= maxVideos) break;
        }
      }

      pageToken = data.nextPageToken;
    } while (pageToken && videos.length < maxVideos);
  }

  return {
    folderId: target.id,
    folderName,
    scanMethod: 'api-v3',
    totalVideos: videos.length,
    totalFolders,
    videos,
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)));
}

interface ParsedEmbeddedEntry {
  id: string;
  name: string;
  isFolder: boolean;
}

function parseEmbeddedFolderHtml(html: string): {
  title: string | null;
  entries: ParsedEmbeddedEntry[];
} {
  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s*-\s*Google Drive\s*$/i, '').trim() : null;

  const entries: ParsedEmbeddedEntry[] = [];
  const seen = new Set<string>();

  // Match entry blocks in Google Drive embeddedfolderview#list
  // Typical structure: id="entry-<ID>" ... href="https://drive.google.com/file/d/<ID>/view..." ... class="flip-entry-title">Name</div>
  const blockRegex = /id="entry-([a-zA-Z0-9_-]{10,})"[\s\S]*?<a[^>]+href="([^"]+)"[\s\S]*?class="flip-entry-title"[^>]*>([\s\S]*?)<\/div>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(html)) !== null) {
    const id = match[1];
    const href = match[2];
    const rawName = match[3].replace(/<[^>]+>/g, '').trim();
    const name = decodeHtmlEntities(rawName);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const isFolder = href.includes('/folders/');
    entries.push({ id, name: name || id, isFolder });
  }

  // Secondary fallback regex if Google tweaks markup slightly
  if (entries.length === 0) {
    const linkRegex = /href="https:\/\/drive\.google\.com\/(file\/d|drive\/folders)\/([a-zA-Z0-9_-]{10,})[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((match = linkRegex.exec(html)) !== null) {
      const typePart = match[1];
      const id = match[2];
      const text = decodeHtmlEntities(match[3].replace(/<[^>]+>/g, '').trim());
      if (!id || !text || seen.has(id)) continue;
      seen.add(id);
      entries.push({
        id,
        name: text,
        isFolder: typePart.includes('folders'),
      });
    }
  }

  return { title, entries };
}

async function scanPublicHtmlFolder(
  target: ParsedDriveTarget,
  recursive: boolean,
  maxVideos = 300
): Promise<DriveScanResponse> {
  // Handle single file link directly
  if (target.kind === 'file') {
    let filename = `drive-video-${target.id.slice(0, 8)}.mp4`;
    try {
      const viewRes = await fetch(`https://drive.google.com/file/d/${encodeURIComponent(target.id)}/view`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        cache: 'no-store',
      });
      if (viewRes.ok) {
        const html = await viewRes.text();
        const ogTitle = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
        const titleTag = html.match(/<title>([^<]+)<\/title>/i);
        const extracted = ogTitle?.[1] || titleTag?.[1];
        if (extracted) {
          filename = decodeHtmlEntities(extracted).replace(/\s*-\s*Google Drive\s*$/i, '').trim();
        }
      }
    } catch {
      // Fallback to default filename
    }

    return {
      folderId: target.id,
      folderName: filename,
      scanMethod: 'single-file',
      totalVideos: 1,
      totalFolders: 0,
      videos: [
        {
          id: target.id,
          name: filename,
          folderPath: '',
          mimeType: 'video/mp4',
          sizeBytes: null,
          webViewLink: `https://drive.google.com/file/d/${target.id}/view`,
          thumbnailLink: `https://drive.google.com/thumbnail?id=${target.id}&sz=w400`,
          source: 'drive',
        },
      ],
    };
  }

  const videos: DriveVideoItem[] = [];
  const visited = new Set<string>();
  const queue: Array<{ id: string; path: string; depth: number }> = [
    { id: target.id, path: '', depth: 0 },
  ];
  let rootFolderName = `Drive Folder (${target.id.slice(0, 8)}...)`;
  let totalFolders = 0;

  while (queue.length > 0 && videos.length < maxVideos) {
    const current = queue.shift()!;
    if (visited.has(current.id) || current.depth > 4) continue;
    visited.add(current.id);
    if (current.depth > 0) totalFolders++;

    const embedUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(current.id)}#list`;
    const res = await fetch(embedUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'vi-VN,vi;q=0.9,en;q=0.8',
      },
      redirect: 'follow',
      cache: 'no-store',
    });

    if (res.status === 401 || res.status === 403 || res.url.includes('accounts.google.com')) {
      throw new Error(
        'Thư mục Google Drive đang ở chế độ riêng tư. Hãy bật chia sẻ "Bất kỳ ai có đường liên kết (Người xem)" hoặc nhập Google OAuth Token trong phần Cài đặt kết nối.'
      );
    }

    if (!res.ok) {
      throw new Error(`Không thể truy cập thư mục Google Drive (HTTP ${res.status}). Hãy kiểm tra lại link và quyền chia sẻ.`);
    }

    const html = await res.text();
    if (html.includes('accounts.google.com/ServiceLogin') || html.includes('Sign in - Google Accounts')) {
      throw new Error(
        'Thư mục này yêu cầu đăng nhập Google. Vui lòng bật quyền chia sẻ công khai ("Bất kỳ ai có đường liên kết") hoặc cung cấp OAuth Token.'
      );
    }

    const parsed = parseEmbeddedFolderHtml(html);
    if (current.depth === 0 && parsed.title) {
      rootFolderName = parsed.title;
    }

    for (const entry of parsed.entries) {
      if (entry.isFolder) {
        if (recursive && current.depth < 4) {
          const nextPath = current.path ? `${current.path} / ${entry.name}` : entry.name;
          queue.push({ id: entry.id, path: nextPath, depth: current.depth + 1 });
        }
      } else if (isVideoFilename(entry.name)) {
        videos.push({
          id: entry.id,
          name: entry.name,
          folderPath: current.path,
          mimeType: 'video/mp4',
          sizeBytes: null,
          webViewLink: `https://drive.google.com/file/d/${entry.id}/view`,
          thumbnailLink: `https://drive.google.com/thumbnail?id=${entry.id}&sz=w400`,
          source: 'drive',
        });
        if (videos.length >= maxVideos) break;
      }
    }
  }

  return {
    folderId: target.id,
    folderName: rootFolderName,
    scanMethod: 'public-html',
    totalVideos: videos.length,
    totalFolders,
    videos,
    note:
      videos.length >= 50
        ? 'Đang quét ở chế độ Công khai không API Key (giới hạn ~50 file/thư mục con). Để quét thư mục cực lớn không giới hạn, hãy cấu hình GOOGLE_DRIVE_API_KEY.'
        : undefined,
  };
}

export async function scanGoogleDrive(options: {
  url: string;
  apiKey?: string;
  accessToken?: string;
  recursive?: boolean;
}): Promise<DriveScanResponse> {
  const target = parseDriveUrl(options.url);
  if (!target) {
    throw new Error('Link Google Drive không hợp lệ. Hãy dán link thư mục (/drive/folders/...) hoặc link file video (/file/d/...).');
  }

  const effectiveApiKey = options.apiKey?.trim() || process.env.GOOGLE_DRIVE_API_KEY?.trim() || undefined;
  let effectiveToken = options.accessToken?.trim() || undefined;
  if (!effectiveToken) {
    try {
      effectiveToken = (await getServiceAccountAccessToken()) || undefined;
    } catch {
      // Fallback to API key or public HTML if service account exchange fails
    }
  }
  const recursive = options.recursive ?? true;

  if (effectiveToken || effectiveApiKey) {
    try {
      return await scanViaDriveApi(target, effectiveApiKey, effectiveToken, recursive);
    } catch (err) {
      // If user supplied only an env API key and it failed, fallback to public HTML for public folders
      if (!effectiveToken && !options.apiKey) {
        return await scanPublicHtmlFolder(target, recursive);
      }
      throw err;
    }
  }

  return await scanPublicHtmlFolder(target, recursive);
}

export interface ResolvedDownload {
  url: string;
  headers: Record<string, string>;
  contentLength: number | null;
  response: Response;
}

export async function openDriveDownload(
  fileId: string,
  options?: { apiKey?: string; accessToken?: string; signal?: AbortSignal }
): Promise<ResolvedDownload> {
  const effectiveApiKey = options?.apiKey?.trim() || process.env.GOOGLE_DRIVE_API_KEY?.trim() || undefined;
  let effectiveToken = options?.accessToken?.trim() || undefined;
  if (!effectiveToken) {
    try {
      effectiveToken = (await getServiceAccountAccessToken()) || undefined;
    } catch {
      // Fallback to API key or public download
    }
  }

  const userAgent =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  if (effectiveToken) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${effectiveToken}`,
      'User-Agent': userAgent,
    };
    const response = await fetch(url, { headers, redirect: 'follow', signal: options?.signal });
    if (!response.ok) {
      throw new Error(`Không thể tải file từ Drive API (HTTP ${response.status}).`);
    }
    const len = response.headers.get('content-length');
    return { url: response.url || url, headers, contentLength: len ? Number(len) : null, response };
  }

  if (effectiveApiKey) {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(effectiveApiKey)}`;
    const headers: Record<string, string> = { 'User-Agent': userAgent };
    const response = await fetch(url, { headers, redirect: 'follow', signal: options?.signal });
    if (response.ok && !(response.headers.get('content-type') || '').includes('text/html')) {
      const len = response.headers.get('content-length');
      return { url: response.url || url, headers, contentLength: len ? Number(len) : null, response };
    }
    if (response.status === 403) {
      let apiMsg = '';
      try {
        const errJson = (await response.json()) as { error?: { message?: string } };
        apiMsg = errJson.error?.message || '';
      } catch {
        // ignore
      }
      if (apiMsg.toLowerCase().includes('quota') || apiMsg.toLowerCase().includes('download')) {
        throw new Error(
          'Google Drive giới hạn lượt tải ẩn danh cho file này. Hãy bấm nút "Đăng nhập Google Drive" ở góc trên bên phải để tải bằng tài khoản Google của bạn (không bị giới hạn quota).'
        );
      }
    }
  }

  // Public direct download via drive.usercontent.google.com
  const directUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
  const headers: Record<string, string> = { 'User-Agent': userAgent };
  const res1 = await fetch(directUrl, { headers, redirect: 'follow', signal: options?.signal });

  if (!res1.ok) {
    throw new Error(`Không thể tải video từ Google Drive (HTTP ${res1.status}). Hãy đảm bảo file đã bật chia sẻ công khai.`);
  }

  const contentType = (res1.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html')) {
    const len = res1.headers.get('content-length');
    return {
      url: res1.url || directUrl,
      headers,
      contentLength: len ? Number(len) : null,
      response: res1,
    };
  }

  // Handle Google Drive large-file virus scan confirmation HTML form
  const html = await res1.text();
  if (html.includes('accounts.google.com') || html.includes('Sign in')) {
    throw new Error('File không ở chế độ công khai ("Bất kỳ ai có đường liên kết").');
  }
  if (html.includes('Quota exceeded') || html.includes('too many users have viewed or downloaded')) {
    throw new Error('Google Drive tạm giới hạn lượt tải cho file này (Quota exceeded). Hãy thử lại sau hoặc dùng OAuth Token.');
  }

  const actionMatch = html.match(/action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"/i);
  const confirmMatch = html.match(/name="confirm"\s+value="([^"]+)"/i);
  const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);

  const confirmParams = new URLSearchParams({
    id: fileId,
    export: 'download',
    confirm: confirmMatch?.[1] || 't',
  });
  if (uuidMatch?.[1]) {
    confirmParams.set('uuid', uuidMatch[1]);
  }
  const confirmedUrl = `${actionMatch?.[1]?.split('?')[0] || 'https://drive.usercontent.google.com/download'}?${confirmParams.toString()}`;

  const res2 = await fetch(confirmedUrl, { headers, redirect: 'follow', signal: options?.signal });
  const ct2 = (res2.headers.get('content-type') || '').toLowerCase();
  if (!res2.ok || ct2.includes('text/html')) {
    throw new Error('Google Drive chặn tải trực tiếp file này (có thể do quyền truy cập hoặc vượt giới hạn tải).');
  }

  const len2 = res2.headers.get('content-length');
  return {
    url: res2.url || confirmedUrl,
    headers,
    contentLength: len2 ? Number(len2) : null,
    response: res2,
  };
}
