import type { Timestamp } from 'firebase/firestore';

export const FREE_LIMIT_BYTES = 500 * 1024 * 1024; // 524,288,000 bytes (500 MB)
export const PREMIUM_LIMIT_BYTES = 2 * 1024 * 1024 * 1024; // 2,147,483,648 bytes (2 GB)

export const DISPLAY_NAME_MAX_LEN = 120;
export const FOLDER_NAME_MAX_LEN = 128;
export const FILE_NAME_MAX_LEN = 255;

export type StoragePlan = 'free' | 'premium';
export type FileCategory = 'image' | 'video' | 'audio' | 'pdf' | 'document' | 'archive' | 'other';
export type NavSection = 'home' | 'files' | 'recent' | 'shared' | 'trash' | 'settings';
export type SortField = 'name' | 'size' | 'date';
export type SortDirection = 'asc' | 'desc';
export type ViewMode = 'grid' | 'list';
export type DeviceType = 'desktop' | 'tablet' | 'mobile';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  plan: StoragePlan;
  storageLimitBytes: number;
  usedBytes: number;
  tokensValidAfter: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ConnectedDevice {
  id: string;
  ownerId: string;
  deviceName: string;
  deviceType: DeviceType;
  browser: string;
  os: string;
  revoked: boolean;
  lastActiveAt?: Timestamp;
  createdAt?: Timestamp;
}

export interface FolderItem {
  id: string;
  ownerId: string;
  name: string;
  parentId: string | null;
  isTrashed: boolean;
  trashedAt?: Timestamp | null;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface FileItem {
  id: string;
  ownerId: string;
  name: string;
  mimeType: string;
  category: FileCategory;
  sizeBytes: number;
  folderId: string | null;
  storageKey: string;
  isShared: boolean;
  shareToken: string | null;
  sharedAt?: Timestamp | null;
  isTrashed: boolean;
  trashedAt?: Timestamp | null;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export type UploadStatus = 'queued' | 'uploading' | 'syncing' | 'completed' | 'canceled' | 'error';

export interface UploadTask {
  id: string;
  fileId: string;
  fileName: string;
  sizeBytes: number;
  folderId: string | null;
  progress: number;
  status: UploadStatus;
  errorMessage?: string;
  abortFn?: () => void;
}
