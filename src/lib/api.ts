import type { StoragePlan } from '../types';

const DEFAULT_ANDROID_API_BASE =
  'https://ais-pre-ekgprwq6hc6mtrsy7m6daw-908692435717.asia-southeast1.run.app';

export function getApiBaseUrl(): string {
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

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBaseUrl();
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalized}`;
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
  idToken: string;
  onProgress: (percent: number) => void;
}): { promise: Promise<UploadResponse>; cancel: () => void } {
  const xhr = new XMLHttpRequest();

  const promise = new Promise<UploadResponse>((resolve, reject) => {
    xhr.open('POST', resolveApiUrl('/api/files/upload'), true);
    xhr.setRequestHeader('Authorization', `Bearer ${params.idToken}`);
    xhr.setRequestHeader('X-File-Id', params.fileId);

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

export async function fetchSharedFileMeta(shareToken: string): Promise<SharedFileMeta> {
  const res = await fetch(resolveApiUrl(`/api/shared/${encodeURIComponent(shareToken)}/meta`));
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Shared link is invalid or has been revoked.'));
  }
  return (await res.json()) as SharedFileMeta;
}
