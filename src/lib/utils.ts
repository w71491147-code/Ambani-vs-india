import type { Timestamp } from 'firebase/firestore';
import type { DeviceType, FileCategory } from '../types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  const decimals = exp === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[exp]}`;
}

export function formatTimestamp(ts?: Timestamp | number | null): string {
  if (!ts) return 'Just now';
  const date =
    typeof ts === 'number'
      ? new Date(ts)
      : typeof ts.toDate === 'function'
        ? ts.toDate()
        : new Date();
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatRelativeTime(ts?: Timestamp | number | null): string {
  if (!ts) return 'Active now';
  const date =
    typeof ts === 'number'
      ? new Date(ts)
      : typeof ts.toDate === 'function'
        ? ts.toDate()
        : new Date();
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return 'Active now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return formatTimestamp(ts);
}

export function timestampToMillis(ts?: Timestamp | null): number {
  if (!ts || typeof ts.toMillis !== 'function') return Date.now();
  return ts.toMillis();
}

export function detectFileCategory(mimeType: string, fileName: string): FileCategory {
  const mime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();

  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|avif|bmp|heic)$/i.test(lowerName)) {
    return 'image';
  }
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|mkv|avi|m4v)$/i.test(lowerName)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(lowerName)) {
    return 'audio';
  }
  if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return 'pdf';
  }
  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('rar') ||
    mime.includes('7z') ||
    mime.includes('gzip') ||
    /\.(zip|rar|7z|tar|gz|bz2)$/i.test(lowerName)
  ) {
    return 'archive';
  }
  if (
    mime.startsWith('text/') ||
    mime.includes('document') ||
    mime.includes('word') ||
    mime.includes('spreadsheet') ||
    mime.includes('presentation') ||
    mime.includes('json') ||
    /\.(txt|md|csv|doc|docx|xls|xlsx|ppt|pptx|rtf|json|ts|tsx|js|py)$/i.test(lowerName)
  ) {
    return 'document';
  }
  return 'other';
}

export function generateSafeId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export function getOrCreateDeviceId(): string {
  try {
    const key = 'mycloud_device_id';
    const existing = window.localStorage.getItem(key);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const created = generateSafeId('dev');
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return generateSafeId('dev');
  }
}

export function parseDeviceDescriptor(): {
  deviceName: string;
  deviceType: DeviceType;
  browser: string;
  os: string;
} {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

  let os = 'Unknown OS';
  if (/iPhone/i.test(ua)) os = 'iOS';
  else if (/iPad/i.test(ua)) os = 'iPadOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Web Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let deviceType: DeviceType = 'desktop';
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    deviceType = 'tablet';
  } else if (/Mobi|iPhone|Android/i.test(ua)) {
    deviceType = 'mobile';
  }

  return {
    deviceName: `${browser} on ${os}`.slice(0, 120),
    deviceType,
    browser: browser.slice(0, 64),
    os: os.slice(0, 64),
  };
}
