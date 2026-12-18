import type {
  NetworkLinkRecord,
  NetworkPermission,
  NetworkPortalBrowseResponse,
  PortalFolder,
  StoragePlan,
  WebDavState,
} from '../types';

const DEFAULT_ANDROID_API_BASE =
  'https://ais-pre-ekgprwq6hc6mtrsy7m6daw-908692435717.asia-southeast1.run.app';
const CUSTOM_API_BASE_KEY = 'mycloud_custom_api_base';

export function getCustomApiBaseUrl(): string {
  try {
    const raw = window.localStorage.getItem(CUSTOM_API_BASE_KEY);
    if (!raw) return '';
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // ignore invalid stored URL
  }
  return '';
}

export function setCustomApiBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    try {
      window.localStorage.removeItem(CUSTOM_API_BASE_KEY);
    } catch {
      // ignore
    }
    return '';
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Server URL must start with https:// or http://');
  }
  const normalized = parsed.origin;
  try {
    window.localStorage.setItem(CUSTOM_API_BASE_KEY, normalized);
  } catch {
    // ignore
  }
  return normalized;
}

export function getApiBaseUrl(): string {
  const custom = typeof window !== 'undefined' ? getCustomApiBaseUrl() : '';
  if (custom) return custom;

  const configured = import.meta.env.VITE_API_BASE_URL;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  if (
    typeof window !== 'undefined' &&
    window.location.hostname === 'appassets.androidplatform.net'
  ) {
    return DEFAULT_ANDROID_API_BASE;
  }
  return '';
}

export function getPublicShareOrigin(): string {
  const base = getApiBaseUrl();
  if (base) return base;
  if (typeof window !== 'undefined' && window.location.hostname !== 'appassets.androidplatform.net') {
    return window.location.origin;
  }
  return DEFAULT_ANDROID_API_BASE;
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBaseUrl();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalized}`;
}

export async function testServerHealth(baseUrl?: string): Promise<{ ok: boolean; webdav: boolean; networkPortal: boolean }> {
  const target = baseUrl ? `${new URL(baseUrl).origin}/api/health` : resolveApiUrl('/api/health');
  const res = await fetch(target, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Server responded with status ${res.status}`);
  }
  const data = (await res.json()) as { ok?: boolean; webdav?: boolean; networkPortal?: boolean };
  return {
    ok: data.ok === true,
    webdav: data.webdav === true,
    networkPortal: data.networkPortal === true,
  };
}

export interface StorageSummaryResponse {
  plan: StoragePlan;
  storageLimitBytes: number;
  usedBytes: number;
  remainingBytes: number;
  fileCount: number;
  tokensValidAfter: number;
}

export interface UploadResponse {
  fileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  folderId?: string | null;
  storageKey: string;
  usedBytes: number;
  storageLimitBytes: number;
  remainingBytes: number;
}

export interface SharedFileMeta {
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
}

export interface ExternalFolderSyncRecord {
  id: string;
  name: string;
  parentId: string | null;
  isTrashed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ExternalFileSyncRecord {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  folderId: string | null;
  storageKey: string;
  createdAt: number;
  updatedAt: number;
}

export interface SyncManifestResponse {
  usedBytes: number;
  storageLimitBytes: number;
  remainingBytes: number;
  externalFolders: ExternalFolderSyncRecord[];
  externalFiles: ExternalFileSyncRecord[];
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data.error || fallback;
  } catch {
    return fallback;
  }
}

export async function fetchStorageSummary(idToken: string): Promise<StorageSummaryResponse> {
  const res = await fetch(resolveApiUrl('/api/storage/summary'), {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to load storage quota.'));
  }
  return (await res.json()) as StorageSummaryResponse;
}

export async function updateBackendStoragePlan(
  plan: StoragePlan,
  idToken: string
): Promise<{ plan: StoragePlan; storageLimitBytes: number; usedBytes: number; remainingBytes: number }> {
  const res = await fetch(resolveApiUrl('/api/storage/plan'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ plan }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Unable to update storage plan.'));
  }
  return (await res.json()) as {
    plan: StoragePlan;
    storageLimitBytes: number;
    usedBytes: number;
    remainingBytes: number;
  };
}

export async function revokeAllBackendSessions(idToken: string): Promise<{ tokensValidAfter: number }> {
  const res = await fetch(resolveApiUrl('/api/sessions/revoke-all'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to sign out from all devices.'));
  }
  return (await res.json()) as { tokensValidAfter: number };
}

export function uploadFileWithProgress(params: {
  file: File;
  fileId: string;
  folderId?: string | null;
  idToken: string;
  onProgress: (percent: number) => void;
}): { promise: Promise<UploadResponse>; cancel: () => void } {
  const xhr = new XMLHttpRequest();

  const promise = new Promise<UploadResponse>((resolve, reject) => {
    xhr.open('POST', resolveApiUrl('/api/files/upload'), true);
    xhr.setRequestHeader('Authorization', `Bearer ${params.idToken}`);
    xhr.setRequestHeader('X-File-Id', params.fileId);
    if (params.folderId) {
      xhr.setRequestHeader('X-Folder-Id', params.folderId);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        params.onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as UploadResponse;
          params.onProgress(100);
          resolve(parsed);
        } catch {
          reject(new Error('Invalid server response after upload.'));
        }
      } else {
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      }
    };

    xhr.onerror = () => reject(new Error('Network connection lost during upload.'));
    xhr.onabort = () => reject(new Error('UPLOAD_CANCELED'));

    const formData = new FormData();
    formData.append('file', params.file, params.file.name);
    xhr.send(formData);
  });

  return {
    promise,
    cancel: () => xhr.abort(),
  };
}

export async function issueMediaTicket(
  fileId: string,
  mode: 'inline' | 'attachment',
  idToken: string
): Promise<{ ticket: string; url: string }> {
  const res = await fetch(resolveApiUrl(`/api/files/${encodeURIComponent(fileId)}/ticket`), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to authorize file access.'));
  }
  const data = (await res.json()) as { ticket: string; url: string };
  return {
    ticket: data.ticket,
    url: resolveApiUrl(data.url),
  };
}

export async function setBackendFileShare(
  fileId: string,
  enabled: boolean,
  idToken: string
): Promise<{ isShared: boolean; shareToken: string | null }> {
  const res = await fetch(resolveApiUrl(`/api/files/${encodeURIComponent(fileId)}/share`), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to update share settings.'));
  }
  return (await res.json()) as { isShared: boolean; shareToken: string | null };
}

export async function deleteBackendFile(
  fileId: string,
  idToken: string
): Promise<{ usedBytes: number; storageLimitBytes: number; remainingBytes: number }> {
  const res = await fetch(resolveApiUrl(`/api/files/${encodeURIComponent(fileId)}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to delete file from cloud storage.'));
  }
  return (await res.json()) as {
    usedBytes: number;
    storageLimitBytes: number;
    remainingBytes: number;
  };
}

export async function deleteBackendFolder(
  folderId: string,
  idToken: string
): Promise<void> {
  const res = await fetch(resolveApiUrl(`/api/folders/${encodeURIComponent(folderId)}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to delete folder from network storage.'));
  }
}

export async function fetchSharedFileMeta(shareToken: string): Promise<SharedFileMeta> {
  const res = await fetch(resolveApiUrl(`/api/shared/${encodeURIComponent(shareToken)}/meta`));
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Shared link is invalid or has been revoked.'));
  }
  return (await res.json()) as SharedFileMeta;
}

// =========================================================================
// REAL NETWORK STORAGE & CROSS-DEVICE PORTAL API HELPERS
// =========================================================================

export async function syncNetworkManifest(
  payload: {
    ownerName: string;
    folders: {
      id: string;
      name: string;
      parentId: string | null;
      isTrashed: boolean;
      createdAtMs: number;
      updatedAtMs: number;
    }[];
    files: {
      id: string;
      name: string;
      folderId: string | null;
      isTrashed: boolean;
      updatedAtMs: number;
    }[];
    knownFolderIds: string[];
    knownFileIds: string[];
  },
  idToken: string
): Promise<SyncManifestResponse> {
  const res = await fetch(resolveApiUrl('/api/network/sync-index'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to synchronize network manifest.'));
  }
  return (await res.json()) as SyncManifestResponse;
}

export async function fetchNetworkState(
  idToken: string
): Promise<{ webdav: WebDavState; links: NetworkLinkRecord[] }> {
  const res = await fetch(resolveApiUrl('/api/network/state'), {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Unable to load network storage settings.'));
  }
  return (await res.json()) as { webdav: WebDavState; links: NetworkLinkRecord[] };
}

export async function enableWebDavAccess(
  idToken: string
): Promise<{ enabled: true; username: string; password: string; createdAt: number }> {
  const res = await fetch(resolveApiUrl('/api/network/webdav/enable'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to generate WebDAV credentials.'));
  }
  return (await res.json()) as {
    enabled: true;
    username: string;
    password: string;
    createdAt: number;
  };
}

export async function disableWebDavAccess(idToken: string): Promise<{ enabled: false }> {
  const res = await fetch(resolveApiUrl('/api/network/webdav/disable'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to disable WebDAV access.'));
  }
  return (await res.json()) as { enabled: false };
}

export async function createNetworkLink(
  payload: {
    label: string;
    permission: NetworkPermission;
    folderId: string | null;
    expiresInHours: number | null;
  },
  idToken: string
): Promise<NetworkLinkRecord> {
  const res = await fetch(resolveApiUrl('/api/network/links'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to create device access link.'));
  }
  return (await res.json()) as NetworkLinkRecord;
}

export async function revokeNetworkLink(linkId: string, idToken: string): Promise<void> {
  const res = await fetch(resolveApiUrl(`/api/network/links/${encodeURIComponent(linkId)}`), {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to revoke device access link.'));
  }
}

export async function exchangePairCode(
  code: string
): Promise<{ token: string; label: string; permission: NetworkPermission }> {
  const res = await fetch(resolveApiUrl('/api/network/pair/exchange'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Invalid or expired 6-digit pair code.'));
  }
  return (await res.json()) as { token: string; label: string; permission: NetworkPermission };
}

export async function fetchPortalBrowse(token: string): Promise<NetworkPortalBrowseResponse> {
  const res = await fetch(resolveApiUrl('/api/network/portal/browse'), {
    headers: { 'X-Network-Token': token },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Network drive session expired or revoked.'));
  }
  return (await res.json()) as NetworkPortalBrowseResponse;
}

export async function createPortalFolder(
  token: string,
  name: string,
  parentId: string | null
): Promise<PortalFolder> {
  const res = await fetch(resolveApiUrl('/api/network/portal/folders'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Network-Token': token,
    },
    body: JSON.stringify({ name, parentId }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Unable to create folder on network drive.'));
  }
  return (await res.json()) as PortalFolder;
}

export function uploadPortalFileWithProgress(params: {
  token: string;
  file: File;
  folderId: string | null;
  onProgress: (percent: number) => void;
}): { promise: Promise<UploadResponse>; cancel: () => void } {
  const xhr = new XMLHttpRequest();

  const promise = new Promise<UploadResponse>((resolve, reject) => {
    xhr.open('POST', resolveApiUrl('/api/network/portal/upload'), true);
    xhr.setRequestHeader('X-Network-Token', params.token);
    if (params.folderId) {
      xhr.setRequestHeader('X-Folder-Id', params.folderId);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        params.onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as UploadResponse;
          params.onProgress(100);
          resolve(parsed);
        } catch {
          reject(new Error('Invalid server response after upload.'));
        }
      } else {
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          reject(new Error(parsed.error || `Upload failed (${xhr.status})`));
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      }
    };

    xhr.onerror = () => reject(new Error('Network connection lost during upload.'));
    xhr.onabort = () => reject(new Error('UPLOAD_CANCELED'));

    const formData = new FormData();
    formData.append('file', params.file, params.file.name);
    xhr.send(formData);
  });

  return {
    promise,
    cancel: () => xhr.abort(),
  };
}

export function getPortalFileContentUrl(
  fileId: string,
  token: string,
  download = false
): string {
  const dl = download ? '&download=1' : '';
  return resolveApiUrl(
    `/api/network/portal/files/${encodeURIComponent(fileId)}/content?token=${encodeURIComponent(token)}${dl}`
  );
}
