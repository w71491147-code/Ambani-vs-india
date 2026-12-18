import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import Busboy from 'busboy';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const FREE_LIMIT_BYTES = 500 * 1024 * 1024; // 524,288,000 bytes (500 MB)
const PREMIUM_LIMIT_BYTES = 2 * 1024 * 1024 * 1024; // 2,147,483,648 bytes (2 GB)
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

const STORAGE_ROOT = path.resolve(process.cwd(), 'cloud_storage');
const SHARES_INDEX_PATH = path.resolve(STORAGE_ROOT, '_shares.json');
const NETWORK_INDEX_PATH = path.resolve(STORAGE_ROOT, '_network_index.json');
const TICKET_SECRET = process.env.TICKET_SECRET || crypto.randomBytes(32).toString('hex');

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  return JSON.parse(raw) as FirebaseAppletConfig;
}

const firebaseConfig = loadFirebaseConfig();
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

type StoragePlan = 'free' | 'premium';
type NetworkPermission = 'read' | 'write';

interface StoredFolderRecord {
  id: string;
  name: string;
  parentId: string | null;
  isTrashed: boolean;
  origin?: 'app' | 'network';
  createdAt: number;
  updatedAt: number;
}

interface StoredFileRecord {
  sizeBytes: number;
  mimeType: string;
  originalName: string;
  folderId: string | null;
  isTrashed: boolean;
  origin?: 'app' | 'network';
  shareToken: string | null;
  createdAt: number;
  updatedAt: number;
}

interface WebDavConfig {
  enabled: boolean;
  username: string;
  passwordHash: string;
  createdAt: number;
  lastUsedAt: number | null;
}

interface NetworkLinkRecord {
  id: string;
  label: string;
  token: string;
  pairCode: string;
  permission: NetworkPermission;
  folderId: string | null;
  expiresAt: number | null;
  createdAt: number;
  lastAccessedAt: number | null;
  lastDeviceInfo: string | null;
}

interface UserManifest {
  ownerName: string;
  plan: StoragePlan;
  tokensValidAfter: number;
  folders: Record<string, StoredFolderRecord>;
  files: Record<string, StoredFileRecord>;
  webdav: WebDavConfig | null;
  networkLinks: NetworkLinkRecord[];
}

interface ShareTarget {
  uid: string;
  fileId: string;
}

interface NetworkIndex {
  tokens: Record<string, { uid: string; linkId: string }>;
  pairCodes: Record<string, { uid: string; linkId: string }>;
  webdavUsers: Record<string, string>; // username -> uid
}

interface AuthenticatedRequest extends Request {
  user?: DecodedIdToken;
}

// Serialize manifest & index mutations to avoid concurrent write races
let writeQueue: Promise<unknown> = Promise.resolve();
function enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => undefined);
  return next;
}

// Simple sliding-window rate limiter for 6-digit pair code attempts
const pairAttemptBuckets = new Map<string, { count: number; resetAt: number }>();
function checkPairRateLimit(ip: string): boolean {
  const now = Date.now();
  const bucket = pairAttemptBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    pairAttemptBuckets.set(ip, { count: 1, resetAt: now + 10 * 60_000 });
    return true;
  }
  if (bucket.count >= 12) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function getPlanLimitBytes(plan: StoragePlan): number {
  return plan === 'premium' ? PREMIUM_LIMIT_BYTES : FREE_LIMIT_BYTES;
}

function sanitizeFilenameForHeader(name: string): string {
  const cleaned = name.replace(/[\r\n"\\]/g, '_').trim();
  return cleaned.length > 0 ? cleaned : 'download';
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function guessMimeTypeFromName(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json',
    '.csv': 'text/csv',
    '.zip': 'application/zip',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  return map[ext] || 'application/octet-stream';
}

function hashSecretScrypt(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifySecretScrypt(secret: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(secret, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function resolveUserDir(uid: string): string {
  if (!isValidId(uid)) {
    throw new Error('Invalid user ID');
  }
  const dir = path.resolve(STORAGE_ROOT, uid);
  if (!dir.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Invalid storage directory path');
  }
  return dir;
}

function resolveUserFilePath(uid: string, fileId: string, ext: '.bin' | '.tmp' | '.json'): string {
  if (!isValidId(fileId)) {
    throw new Error('Invalid file ID');
  }
  const userDir = resolveUserDir(uid);
  const filePath = path.resolve(userDir, `${fileId}${ext}`);
  if (!filePath.startsWith(userDir + path.sep)) {
    throw new Error('Invalid storage file path');
  }
  return filePath;
}

async function ensureStorageRoot(): Promise<void> {
  await fsp.mkdir(STORAGE_ROOT, { recursive: true });
}

async function readUserManifest(uid: string): Promise<UserManifest> {
  await ensureStorageRoot();
  const userDir = resolveUserDir(uid);
  await fsp.mkdir(userDir, { recursive: true });
  const manifestPath = path.resolve(userDir, '_manifest.json');
  if (!manifestPath.startsWith(userDir + path.sep)) {
    throw new Error('Invalid manifest path');
  }
  try {
    const raw = await fsp.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<UserManifest>;
    const normalizedFiles: Record<string, StoredFileRecord> = {};
    if (parsed.files && typeof parsed.files === 'object') {
      for (const [k, v] of Object.entries(parsed.files)) {
        if (!v || typeof v !== 'object') continue;
        normalizedFiles[k] = {
          sizeBytes: typeof v.sizeBytes === 'number' ? v.sizeBytes : 0,
          mimeType: typeof v.mimeType === 'string' ? v.mimeType : 'application/octet-stream',
          originalName: typeof v.originalName === 'string' ? v.originalName : 'untitled',
          folderId: typeof v.folderId === 'string' && isValidId(v.folderId) ? v.folderId : null,
          isTrashed: v.isTrashed === true,
          origin: v.origin === 'network' ? 'network' : 'app',
          shareToken: typeof v.shareToken === 'string' ? v.shareToken : null,
          createdAt: typeof v.createdAt === 'number' ? v.createdAt : Date.now(),
          updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : (typeof v.createdAt === 'number' ? v.createdAt : Date.now()),
        };
      }
    }
    const normalizedFolders: Record<string, StoredFolderRecord> = {};
    if (parsed.folders && typeof parsed.folders === 'object') {
      for (const [k, v] of Object.entries(parsed.folders)) {
        if (!v || typeof v !== 'object' || !isValidId(k)) continue;
        normalizedFolders[k] = {
          id: k,
          name: typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 128) : 'Folder',
          parentId: typeof v.parentId === 'string' && isValidId(v.parentId) && v.parentId !== k ? v.parentId : null,
          isTrashed: v.isTrashed === true,
          origin: v.origin === 'network' ? 'network' : 'app',
          createdAt: typeof v.createdAt === 'number' ? v.createdAt : Date.now(),
          updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : Date.now(),
        };
      }
    }

    return {
      ownerName: typeof parsed.ownerName === 'string' && parsed.ownerName.trim() ? parsed.ownerName : 'MyCloud Drive',
      plan: parsed.plan === 'premium' ? 'premium' : 'free',
      tokensValidAfter: typeof parsed.tokensValidAfter === 'number' ? parsed.tokensValidAfter : 0,
      folders: normalizedFolders,
      files: normalizedFiles,
      webdav: parsed.webdav && typeof parsed.webdav === 'object' ? parsed.webdav : null,
      networkLinks: Array.isArray(parsed.networkLinks) ? parsed.networkLinks : [],
    };
  } catch {
    const initial: UserManifest = {
      ownerName: 'MyCloud Drive',
      plan: 'free',
      tokensValidAfter: 0,
      folders: {},
      files: {},
      webdav: null,
      networkLinks: [],
    };
    await fsp.writeFile(manifestPath, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
}

async function writeUserManifest(uid: string, manifest: UserManifest): Promise<void> {
  const userDir = resolveUserDir(uid);
  await fsp.mkdir(userDir, { recursive: true });
  const manifestPath = path.resolve(userDir, '_manifest.json');
  if (!manifestPath.startsWith(userDir + path.sep)) {
    throw new Error('Invalid manifest path');
  }
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
}

async function readSharesIndex(): Promise<Record<string, ShareTarget>> {
  await ensureStorageRoot();
  try {
    const raw = await fsp.readFile(SHARES_INDEX_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, ShareTarget>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeSharesIndex(shares: Record<string, ShareTarget>): Promise<void> {
  await ensureStorageRoot();
  await fsp.writeFile(SHARES_INDEX_PATH, JSON.stringify(shares, null, 2), 'utf8');
}

async function readNetworkIndex(): Promise<NetworkIndex> {
  await ensureStorageRoot();
  try {
    const raw = await fsp.readFile(NETWORK_INDEX_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<NetworkIndex>;
    return {
      tokens: parsed.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : {},
      pairCodes: parsed.pairCodes && typeof parsed.pairCodes === 'object' ? parsed.pairCodes : {},
      webdavUsers: parsed.webdavUsers && typeof parsed.webdavUsers === 'object' ? parsed.webdavUsers : {},
    };
  } catch {
    return { tokens: {}, pairCodes: {}, webdavUsers: {} };
  }
}

async function writeNetworkIndex(index: NetworkIndex): Promise<void> {
  await ensureStorageRoot();
  await fsp.writeFile(NETWORK_INDEX_PATH, JSON.stringify(index, null, 2), 'utf8');
}

async function computeAuthoritativeStorage(uid: string): Promise<{
  plan: StoragePlan;
  storageLimitBytes: number;
  usedBytes: number;
  remainingBytes: number;
  fileCount: number;
  tokensValidAfter: number;
  manifest: UserManifest;
}> {
  const manifest = await readUserManifest(uid);
  let usedBytes = 0;
  let fileCount = 0;
  let dirty = false;

  for (const [fileId, meta] of Object.entries(manifest.files)) {
    if (!isValidId(fileId)) {
      delete manifest.files[fileId];
      dirty = true;
      continue;
    }
    const binPath = resolveUserFilePath(uid, fileId, '.bin');
    try {
      const stat = await fsp.stat(binPath);
      if (stat.isFile()) {
        usedBytes += stat.size;
        fileCount += 1;
        if (meta.sizeBytes !== stat.size) {
          meta.sizeBytes = stat.size;
          dirty = true;
        }
      }
    } catch {
      delete manifest.files[fileId];
      dirty = true;
    }
  }

  if (dirty) {
    await writeUserManifest(uid, manifest);
  }

  const storageLimitBytes = getPlanLimitBytes(manifest.plan);
  const remainingBytes = Math.max(0, storageLimitBytes - usedBytes);
  return {
    plan: manifest.plan,
    storageLimitBytes,
    usedBytes,
    remainingBytes,
    fileCount,
    tokensValidAfter: manifest.tokensValidAfter,
    manifest,
  };
}

function createMediaTicket(payload: {
  uid: string;
  fileId: string;
  mode: 'inline' | 'attachment';
  exp: number;
}): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TICKET_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyMediaTicket(
  ticket: string
): { uid: string; fileId: string; mode: 'inline' | 'attachment'; exp: number } | null {
  const parts = ticket.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TICKET_SECRET).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      uid?: unknown;
      fileId?: unknown;
      mode?: unknown;
      exp?: unknown;
    };
    if (
      !isValidId(parsed.uid) ||
      !isValidId(parsed.fileId) ||
      (parsed.mode !== 'inline' && parsed.mode !== 'attachment') ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return {
      uid: parsed.uid,
      fileId: parsed.fileId,
      mode: parsed.mode,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

async function verifyBearerToken(authHeader: string | undefined): Promise<DecodedIdToken> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('MISSING_TOKEN');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new Error('MISSING_TOKEN');
  }
  const decoded = await adminAuth.verifyIdToken(token);
  if (!decoded.email_verified) {
    throw new Error('EMAIL_NOT_VERIFIED');
  }
  const manifest = await readUserManifest(decoded.uid);
  if (manifest.tokensValidAfter > 0 && decoded.auth_time < manifest.tokensValidAfter) {
    throw new Error('SESSION_REVOKED');
  }
  return decoded;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    req.user = await verifyBearerToken(req.headers.authorization);
    next();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'UNAUTHORIZED';
    if (msg === 'EMAIL_NOT_VERIFIED') {
      res.status(403).json({ error: 'Please verify your email address to access cloud storage.' });
      return;
    }
    if (msg === 'SESSION_REVOKED') {
      res.status(401).json({ error: 'Session signed out from another device. Please sign in again.', code: 'SESSION_REVOKED' });
      return;
    }
    res.status(401).json({ error: 'Authentication required.' });
  }
}

async function resolveNetworkToken(
  token: string | undefined,
  req?: Request
): Promise<{ uid: string; link: NetworkLinkRecord; manifest: UserManifest } | null> {
  if (!token || !isValidId(token)) return null;
  const index = await readNetworkIndex();
  const target = index.tokens[token];
  if (!target || !isValidId(target.uid)) return null;

  const manifest = await readUserManifest(target.uid);
  const link = manifest.networkLinks.find((l) => l.id === target.linkId && l.token === token);
  if (!link) return null;
  if (link.expiresAt !== null && Date.now() > link.expiresAt) {
    return null;
  }

  // Record non-blocking last access info
  if (req) {
    const ua = String(req.headers['user-agent'] || '').slice(0, 80);
    const now = Date.now();
    if (!link.lastAccessedAt || now - link.lastAccessedAt > 30_000) {
      void enqueueMutation(async () => {
        const latest = await readUserManifest(target.uid);
        const item = latest.networkLinks.find((l) => l.id === link.id);
        if (item) {
          item.lastAccessedAt = now;
          if (ua) item.lastDeviceInfo = ua;
          await writeUserManifest(target.uid, latest);
        }
      });
    }
  }

  return { uid: target.uid, link, manifest };
}

function getDescendantFolderIds(
  folders: Record<string, StoredFolderRecord>,
  rootFolderId: string
): Set<string> {
  const allowed = new Set<string>([rootFolderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of Object.values(folders)) {
      if (!f.isTrashed && f.parentId && allowed.has(f.parentId) && !allowed.has(f.id)) {
        allowed.add(f.id);
        changed = true;
      }
    }
  }
  return allowed;
}

function streamFileWithRange(
  req: Request,
  res: Response,
  filePath: string,
  sizeBytes: number,
  mimeType: string,
  originalName: string,
  disposition: 'inline' | 'attachment',
  headOnly = false
): void {
  const safeName = sanitizeFilenameForHeader(originalName);
  const encodedName = encodeURIComponent(safeName);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', mimeType || 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${safeName}"; filename*=UTF-8''${encodedName}`
  );

  if (sizeBytes === 0) {
    res.status(200).setHeader('Content-Length', '0').end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${sizeBytes}`).end();
      return;
    }
    const start = match[1] ? Number.parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(Number.parseInt(match[2], 10), sizeBytes - 1) : sizeBytes - 1;
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= sizeBytes) {
      res.status(416).setHeader('Content-Range', `bytes */${sizeBytes}`).end();
      return;
    }
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${sizeBytes}`);
    res.setHeader('Content-Length', String(chunkSize));
    if (headOnly) {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(sizeBytes));
  if (headOnly) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
  });
  stream.pipe(res);
}

// Shared Busboy multipart upload handler for both owner & paired-device network upload
async function handleMultipartUpload(params: {
  req: Request;
  res: Response;
  uid: string;
  fileId: string;
  folderId: string | null;
  origin: 'app' | 'network';
}): Promise<void> {
  const { req, res, uid, fileId, folderId, origin } = params;

  let stats;
  try {
    stats = await computeAuthoritativeStorage(uid);
  } catch {
    res.status(500).json({ error: 'Unable to check storage quota.' });
    return;
  }

  if (stats.manifest.files[fileId]) {
    res.status(409).json({ error: 'A file with this ID already exists.' });
    return;
  }

  const { storageLimitBytes, usedBytes, remainingBytes } = stats;
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (declaredLength > 0 && declaredLength > remainingBytes + 131072) {
    res.status(413).json({
      error: 'Upload exceeds your remaining cloud storage limit.',
      code: 'QUOTA_EXCEEDED',
      usedBytes,
      storageLimitBytes,
      remainingBytes,
    });
    return;
  }

  const tmpPath = resolveUserFilePath(uid, fileId, '.tmp');
  const binPath = resolveUserFilePath(uid, fileId, '.bin');

  let writeStream: fs.WriteStream | null = null;
  let receivedFileBytes = 0;
  let originalName = 'untitled';
  let mimeType = 'application/octet-stream';
  let fileProcessed = false;
  let aborted = false;
  let quotaExceeded = false;
  let responded = false;

  const cleanupTemp = async (): Promise<void> => {
    try {
      if (writeStream && !writeStream.destroyed) {
        writeStream.destroy();
      }
      await fsp.unlink(tmpPath);
    } catch {
      // ignore if already deleted
    }
  };

  const busboy = Busboy({
    headers: req.headers,
    limits: {
      files: 1,
      fileSize: remainingBytes + 1,
    },
  });

  req.on('aborted', () => {
    aborted = true;
    void cleanupTemp();
  });

  busboy.on('file', (_fieldname, fileStream, info) => {
    fileProcessed = true;
    originalName = info.filename ? path.basename(info.filename).slice(0, 255) : 'untitled';
    mimeType = (info.mimeType || guessMimeTypeFromName(originalName) || 'application/octet-stream').slice(0, 160);
    writeStream = fs.createWriteStream(tmpPath, { flags: 'w' });

    writeStream.on('error', () => {
      if (!responded) {
        responded = true;
        void cleanupTemp();
        res.status(500).json({ error: 'Failed while writing file to cloud storage.' });
      }
    });

    fileStream.on('data', (chunk: Buffer) => {
      if (aborted || quotaExceeded) return;
      receivedFileBytes += chunk.length;
      if (receivedFileBytes > remainingBytes) {
        quotaExceeded = true;
        fileStream.unpipe();
        fileStream.resume();
        void cleanupTemp().then(() => {
          if (!responded) {
            responded = true;
            res.status(413).json({
              error: 'Storage limit reached. Free up space or upgrade to 2 GB Premium.',
              code: 'QUOTA_EXCEEDED',
              usedBytes,
              storageLimitBytes,
              remainingBytes,
            });
          }
        });
      }
    });

    fileStream.on('limit', () => {
      quotaExceeded = true;
      fileStream.unpipe();
      void cleanupTemp().then(() => {
        if (!responded) {
          responded = true;
          res.status(413).json({
            error: 'Storage limit reached. Free up space or upgrade to 2 GB Premium.',
            code: 'QUOTA_EXCEEDED',
            usedBytes,
            storageLimitBytes,
            remainingBytes,
          });
        }
      });
    });

    fileStream.pipe(writeStream);
  });

  busboy.on('error', () => {
    if (!responded) {
      responded = true;
      void cleanupTemp();
      res.status(400).json({ error: 'Malformed upload stream.' });
    }
  });

  busboy.on('finish', () => {
    if (aborted || quotaExceeded || responded) return;
    if (!fileProcessed || !writeStream) {
      responded = true;
      res.status(400).json({ error: 'No file payload was provided.' });
      return;
    }

    const activeWriteStream = writeStream;
    const finalize = async (): Promise<void> => {
      try {
        const finalStat = await fsp.stat(tmpPath);
        const commitResult = await enqueueMutation(async () => {
          const latest = await computeAuthoritativeStorage(uid);
          if (latest.usedBytes + finalStat.size > latest.storageLimitBytes) {
            await cleanupTemp();
            return { ok: false as const, latest };
          }
          await fsp.rename(tmpPath, binPath);
          const now = Date.now();
          const validFolderId =
            folderId && latest.manifest.folders[folderId] && !latest.manifest.folders[folderId].isTrashed
              ? folderId
              : null;
          latest.manifest.files[fileId] = {
            sizeBytes: finalStat.size,
            mimeType,
            originalName,
            folderId: validFolderId,
            isTrashed: false,
            origin,
            shareToken: null,
            createdAt: now,
            updatedAt: now,
          };
          await writeUserManifest(uid, latest.manifest);
          const newUsed = latest.usedBytes + finalStat.size;
          return {
            ok: true as const,
            folderId: validFolderId,
            usedBytes: newUsed,
            storageLimitBytes: latest.storageLimitBytes,
            remainingBytes: Math.max(0, latest.storageLimitBytes - newUsed),
          };
        });

        if (!commitResult.ok) {
          if (!responded) {
            responded = true;
            res.status(413).json({
              error: 'Storage limit reached. Free up space or upgrade to 2 GB Premium.',
              code: 'QUOTA_EXCEEDED',
              usedBytes: commitResult.latest.usedBytes,
              storageLimitBytes: commitResult.latest.storageLimitBytes,
              remainingBytes: commitResult.latest.remainingBytes,
            });
          }
          return;
        }

        if (!responded) {
          responded = true;
          res.status(201).json({
            fileId,
            originalName,
            mimeType,
            sizeBytes: finalStat.size,
            folderId: commitResult.folderId,
            storageKey: `${uid}/${fileId}`,
            usedBytes: commitResult.usedBytes,
            storageLimitBytes: commitResult.storageLimitBytes,
            remainingBytes: commitResult.remainingBytes,
          });
        }
      } catch {
        await cleanupTemp();
        if (!responded) {
          responded = true;
          res.status(500).json({ error: 'Failed to finalize uploaded file.' });
        }
      }
    };

    if (activeWriteStream.writableFinished) {
      void finalize();
    } else {
      activeWriteStream.once('finish', () => {
        void finalize();
      });
    }
  });

  req.pipe(busboy);
}

// Virtual manifest path resolver for WebDAV (/webdav/FolderA/file.jpg)
function parseWebDavSegments(reqPath: string): string[] {
  const withoutPrefix = reqPath.replace(/^\/webdav\/?/, '');
  if (!withoutPrefix) return [];
  return withoutPrefix
    .split('/')
    .map((s) => {
      try {
        return decodeURIComponent(s).trim();
      } catch {
        return s.trim();
      }
    })
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');
}

type WebDavLookupResult =
  | { kind: 'root' }
  | { kind: 'folder'; folder: StoredFolderRecord }
  | { kind: 'file'; fileId: string; file: StoredFileRecord }
  | { kind: 'missing'; parentFolderId: string | null; leafName: string };

function resolveVirtualPath(manifest: UserManifest, segments: string[]): WebDavLookupResult | null {
  if (segments.length === 0) return { kind: 'root' };

  let currentFolderId: string | null = null;
  const activeFolders = Object.values(manifest.folders).filter((f) => !f.isTrashed);

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;

    const matchedFolder = activeFolders.find(
      (f) => f.parentId === currentFolderId && f.name === seg
    );

    if (!isLast) {
      if (!matchedFolder) {
        return null; // intermediate folder doesn't exist
      }
      currentFolderId = matchedFolder.id;
      continue;
    }

    if (matchedFolder) {
      return { kind: 'folder', folder: matchedFolder };
    }

    const matchedFileEntry = Object.entries(manifest.files).find(
      ([, f]) => !f.isTrashed && f.folderId === currentFolderId && f.originalName === seg
    );
    if (matchedFileEntry) {
      return { kind: 'file', fileId: matchedFileEntry[0], file: matchedFileEntry[1] };
    }

    return { kind: 'missing', parentFolderId: currentFolderId, leafName: seg };
  }

  return { kind: 'root' };
}

function buildWebDavHref(segments: string[], isDir: boolean): string {
  const encoded = segments.map((s) => encodeURIComponent(s)).join('/');
  if (!encoded) return '/webdav/';
  return isDir ? `/webdav/${encoded}/` : `/webdav/${encoded}`;
}

async function startServer(): Promise<void> {
  await ensureStorageRoot();
  const app = express();
  app.set('trust proxy', true);

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin === 'https://appassets.androidplatform.net') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-File-Id, X-Folder-Id, X-Network-Token'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  app.use('/api', express.json({ limit: '2mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'mycloud-drive-storage', webdav: true, networkPortal: true });
  });

  // Authoritative quota & storage summary
  app.get('/api/storage/summary', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const stats = await computeAuthoritativeStorage(uid);
      res.json({
        plan: stats.plan,
        storageLimitBytes: stats.storageLimitBytes,
        usedBytes: stats.usedBytes,
        remainingBytes: stats.remainingBytes,
        fileCount: stats.fileCount,
        tokensValidAfter: stats.tokensValidAfter,
      });
    } catch {
      res.status(500).json({ error: 'Unable to compute storage summary.' });
    }
  });

  // Switch between 500 MB Free and 2 GB Premium plans with backend enforcement
  app.post('/api/storage/plan', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const requestedPlan = req.body?.plan;
    if (requestedPlan !== 'free' && requestedPlan !== 'premium') {
      res.status(400).json({ error: 'Invalid storage plan. Choose "free" or "premium".' });
      return;
    }

    try {
      const result = await enqueueMutation(async () => {
        const stats = await computeAuthoritativeStorage(uid);
        const targetLimit = getPlanLimitBytes(requestedPlan);
        if (stats.usedBytes > targetLimit) {
          return {
            ok: false as const,
            status: 409,
            error: `Cannot switch to 500 MB Free plan while using ${Math.ceil(stats.usedBytes / (1024 * 1024))} MB. Free up space first.`,
            stats,
          };
        }
        stats.manifest.plan = requestedPlan;
        await writeUserManifest(uid, stats.manifest);
        return {
          ok: true as const,
          plan: requestedPlan,
          storageLimitBytes: targetLimit,
          usedBytes: stats.usedBytes,
          remainingBytes: Math.max(0, targetLimit - stats.usedBytes),
        };
      });

      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to update storage plan.' });
    }
  });

  // Invalidate all existing sessions for this account
  app.post('/api/sessions/revoke-all', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    try {
      const tokensValidAfter = await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const cutoff = Math.floor(Date.now() / 1000) + 1;
        manifest.tokensValidAfter = Math.max(manifest.tokensValidAfter, cutoff);
        await writeUserManifest(uid, manifest);
        return manifest.tokensValidAfter;
      });
      res.json({ ok: true, tokensValidAfter });
    } catch {
      res.status(500).json({ error: 'Failed to revoke active sessions.' });
    }
  });

  // Real streaming multipart upload with strict server-side quota & cancellation cleanup
  app.post('/api/files/upload', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const headerFileId = req.headers['x-file-id'];
    const fileId = isValidId(headerFileId)
      ? headerFileId
      : `file_${crypto.randomBytes(12).toString('hex')}`;
    const headerFolderId = req.headers['x-folder-id'];
    const folderId = isValidId(headerFolderId) ? headerFolderId : null;

    await handleMultipartUpload({ req, res, uid, fileId, folderId, origin: 'app' });
  });

  // Issue short-lived HMAC-signed ticket for preview/download without leaking Bearer tokens in URLs
  app.post('/api/files/:fileId/ticket', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const { fileId } = req.params;
    const mode = req.body?.mode === 'attachment' ? 'attachment' : 'inline';

    if (!isValidId(fileId)) {
      res.status(400).json({ error: 'Invalid file ID.' });
      return;
    }

    try {
      const manifest = await readUserManifest(uid);
      const record = manifest.files[fileId];
      if (!record) {
        res.status(404).json({ error: 'File not found in cloud storage.' });
        return;
      }
      const binPath = resolveUserFilePath(uid, fileId, '.bin');
      await fsp.access(binPath);

      const ticket = createMediaTicket({
        uid,
        fileId,
        mode,
        exp: Date.now() + 120_000,
      });

      res.json({
        ticket,
        url: `/api/files/${encodeURIComponent(fileId)}/content?ticket=${encodeURIComponent(ticket)}`,
      });
    } catch {
      res.status(404).json({ error: 'File not found in cloud storage.' });
    }
  });

  // Stream private file content (verified via short-lived ticket OR Authorization header)
  app.get('/api/files/:fileId/content', async (req: Request, res: Response) => {
    const { fileId } = req.params;
    if (!isValidId(fileId)) {
      res.status(400).json({ error: 'Invalid file ID.' });
      return;
    }

    let uid: string;
    let mode: 'inline' | 'attachment' = req.query.download === '1' ? 'attachment' : 'inline';

    const ticketParam = typeof req.query.ticket === 'string' ? req.query.ticket : null;
    if (ticketParam) {
      const verified = verifyMediaTicket(ticketParam);
      if (!verified || verified.fileId !== fileId) {
        res.status(401).json({ error: 'Invalid or expired media ticket.' });
        return;
      }
      uid = verified.uid;
      mode = verified.mode;
    } else {
      try {
        const decoded = await verifyBearerToken(req.headers.authorization);
        uid = decoded.uid;
      } catch {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
    }

    try {
      const manifest = await readUserManifest(uid);
      const record = manifest.files[fileId];
      if (!record) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      const binPath = resolveUserFilePath(uid, fileId, '.bin');
      const stat = await fsp.stat(binPath);
      streamFileWithRange(req, res, binPath, stat.size, record.mimeType, record.originalName, mode);
    } catch {
      res.status(404).json({ error: 'File not found.' });
    }
  });

  // Enable or revoke secure sharing link for a specific owned file
  app.post('/api/files/:fileId/share', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const { fileId } = req.params;
    const enabled = req.body?.enabled !== false;

    if (!isValidId(fileId)) {
      res.status(400).json({ error: 'Invalid file ID.' });
      return;
    }

    try {
      const result = await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const record = manifest.files[fileId];
        if (!record) {
          return { ok: false as const, status: 404, error: 'File not found.' };
        }
        const shares = await readSharesIndex();

        if (enabled) {
          const shareToken = record.shareToken && isValidId(record.shareToken)
            ? record.shareToken
            : `shr_${crypto.randomBytes(16).toString('hex')}`;
          record.shareToken = shareToken;
          shares[shareToken] = { uid, fileId };
          await writeUserManifest(uid, manifest);
          await writeSharesIndex(shares);
          return { ok: true as const, isShared: true, shareToken };
        } else {
          if (record.shareToken && shares[record.shareToken]) {
            delete shares[record.shareToken];
          }
          record.shareToken = null;
          await writeUserManifest(uid, manifest);
          await writeSharesIndex(shares);
          return { ok: true as const, isShared: false, shareToken: null };
        }
      });

      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to update sharing settings.' });
    }
  });

  // Public read-only metadata for an explicitly shared file token
  app.get('/api/shared/:shareToken/meta', async (req: Request, res: Response) => {
    const { shareToken } = req.params;
    if (!isValidId(shareToken)) {
      res.status(400).json({ error: 'Invalid share link.' });
      return;
    }
    try {
      const shares = await readSharesIndex();
      const target = shares[shareToken];
      if (!target || !isValidId(target.uid) || !isValidId(target.fileId)) {
        res.status(404).json({ error: 'Shared file not found or link revoked.' });
        return;
      }
      const manifest = await readUserManifest(target.uid);
      const record = manifest.files[target.fileId];
      if (!record || record.shareToken !== shareToken) {
        res.status(404).json({ error: 'Shared file not found or link revoked.' });
        return;
      }
      const binPath = resolveUserFilePath(target.uid, target.fileId, '.bin');
      const stat = await fsp.stat(binPath);
      res.json({
        name: record.originalName,
        mimeType: record.mimeType,
        sizeBytes: stat.size,
        createdAt: record.createdAt,
      });
    } catch {
      res.status(404).json({ error: 'Shared file not found or link revoked.' });
    }
  });

  // Public read-only content stream for an explicitly shared file token
  app.get('/api/shared/:shareToken/content', async (req: Request, res: Response) => {
    const { shareToken } = req.params;
    if (!isValidId(shareToken)) {
      res.status(400).json({ error: 'Invalid share link.' });
      return;
    }
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    try {
      const shares = await readSharesIndex();
      const target = shares[shareToken];
      if (!target || !isValidId(target.uid) || !isValidId(target.fileId)) {
        res.status(404).json({ error: 'Shared file not found or link revoked.' });
        return;
      }
      const manifest = await readUserManifest(target.uid);
      const record = manifest.files[target.fileId];
      if (!record || record.shareToken !== shareToken) {
        res.status(404).json({ error: 'Shared file not found or link revoked.' });
        return;
      }
      const binPath = resolveUserFilePath(target.uid, target.fileId, '.bin');
      const stat = await fsp.stat(binPath);
      streamFileWithRange(req, res, binPath, stat.size, record.mimeType, record.originalName, disposition);
    } catch {
      res.status(404).json({ error: 'Shared file not found or link revoked.' });
    }
  });

  // Permanently delete a file from server cloud storage and release quota
  app.delete('/api/files/:fileId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const { fileId } = req.params;
    if (!isValidId(fileId)) {
      res.status(400).json({ error: 'Invalid file ID.' });
      return;
    }

    try {
      const result = await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const record = manifest.files[fileId];
        if (record?.shareToken) {
          const shares = await readSharesIndex();
          if (shares[record.shareToken]) {
            delete shares[record.shareToken];
            await writeSharesIndex(shares);
          }
        }
        delete manifest.files[fileId];
        await writeUserManifest(uid, manifest);

        const binPath = resolveUserFilePath(uid, fileId, '.bin');
        try {
          await fsp.unlink(binPath);
        } catch {
          // ignore if already absent
        }

        const latest = await computeAuthoritativeStorage(uid);
        return {
          ok: true,
          usedBytes: latest.usedBytes,
          storageLimitBytes: latest.storageLimitBytes,
          remainingBytes: latest.remainingBytes,
        };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to permanently delete file.' });
    }
  });

  // Permanently delete a folder from server manifest
  app.delete('/api/folders/:folderId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const { folderId } = req.params;
    if (!isValidId(folderId)) {
      res.status(400).json({ error: 'Invalid folder ID.' });
      return;
    }
    try {
      await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        delete manifest.folders[folderId];
        await writeUserManifest(uid, manifest);
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to remove folder from network manifest.' });
    }
  });

  // =========================================================================
  // REAL CROSS-DEVICE NETWORK STORAGE & WEBDAV MANAGEMENT API
  // =========================================================================

  // Bidirectional manifest sync: reconciles primary Firestore tree <-> server disk manifest
  app.post('/api/network/sync-index', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const ownerName = typeof req.body?.ownerName === 'string' ? req.body.ownerName.trim().slice(0, 120) : '';
    const clientFolders = Array.isArray(req.body?.folders) ? req.body.folders : [];
    const clientFiles = Array.isArray(req.body?.files) ? req.body.files : [];
    const knownExternalFolderIds = new Set<string>(
      Array.isArray(req.body?.knownFolderIds) ? req.body.knownFolderIds.filter(isValidId) : []
    );
    const knownExternalFileIds = new Set<string>(
      Array.isArray(req.body?.knownFileIds) ? req.body.knownFileIds.filter(isValidId) : []
    );

    try {
      const result = await enqueueMutation(async () => {
        const stats = await computeAuthoritativeStorage(uid);
        const manifest = stats.manifest;
        let dirty = false;

        if (ownerName && manifest.ownerName !== ownerName) {
          manifest.ownerName = ownerName;
          dirty = true;
        }

        // Update folder metadata from authoritative primary client when newer or missing
        for (const cf of clientFolders) {
          if (!cf || !isValidId(cf.id) || typeof cf.name !== 'string') continue;
          const existing = manifest.folders[cf.id];
          const cUpdatedAt = typeof cf.updatedAtMs === 'number' ? cf.updatedAtMs : Date.now();
          const cCreatedAt = typeof cf.createdAtMs === 'number' ? cf.createdAtMs : cUpdatedAt;
          const cParentId = isValidId(cf.parentId) && cf.parentId !== cf.id ? cf.parentId : null;
          const cTrashed = cf.isTrashed === true;
          if (!existing || cUpdatedAt >= existing.updatedAt || existing.origin === 'network') {
            manifest.folders[cf.id] = {
              id: cf.id,
              name: cf.name.trim().slice(0, 128) || 'Folder',
              parentId: cParentId,
              isTrashed: cTrashed,
              origin: 'app',
              createdAt: existing?.createdAt || cCreatedAt,
              updatedAt: cUpdatedAt,
            };
            dirty = true;
          }
        }

        // Update file metadata (folderId, name, isTrashed) from client
        for (const cFile of clientFiles) {
          if (!cFile || !isValidId(cFile.id)) continue;
          const existing = manifest.files[cFile.id];
          if (!existing) continue;
          const cUpdatedAt = typeof cFile.updatedAtMs === 'number' ? cFile.updatedAtMs : Date.now();
          if (existing.origin === 'network') {
            existing.origin = 'app';
            dirty = true;
          }
          if (cUpdatedAt >= existing.updatedAt) {
            const safeName =
              typeof cFile.name === 'string' && cFile.name.trim()
                ? cFile.name.trim().slice(0, 255)
                : existing.originalName;
            const cFolderId = isValidId(cFile.folderId) ? cFile.folderId : null;
            const cTrashed = cFile.isTrashed === true;
            if (
              existing.originalName !== safeName ||
              existing.folderId !== cFolderId ||
              existing.isTrashed !== cTrashed
            ) {
              existing.originalName = safeName;
              existing.folderId = cFolderId;
              existing.isTrashed = cTrashed;
              existing.updatedAt = cUpdatedAt;
              dirty = true;
            }
          }
        }

        if (dirty) {
          await writeUserManifest(uid, manifest);
        }

        // Return any server-side folders/files created from another device (WebDAV or /net/:token)
        const externalFolders = Object.values(manifest.folders).filter(
          (f) => !f.isTrashed && f.origin === 'network' && !knownExternalFolderIds.has(f.id)
        );
        const externalFiles = Object.entries(manifest.files)
          .filter(([id, f]) => !f.isTrashed && f.origin === 'network' && !knownExternalFileIds.has(id))
          .map(([id, f]) => ({
            id,
            name: f.originalName,
            mimeType: f.mimeType,
            sizeBytes: f.sizeBytes,
            folderId: f.folderId,
            storageKey: `${uid}/${id}`,
            createdAt: f.createdAt,
            updatedAt: f.updatedAt,
          }));

        return {
          usedBytes: stats.usedBytes,
          storageLimitBytes: stats.storageLimitBytes,
          remainingBytes: stats.remainingBytes,
          externalFolders,
          externalFiles,
        };
      });

      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to synchronize network manifest.' });
    }
  });

  // Get Network Storage state (WebDAV credentials metadata + active cross-device links)
  app.get('/api/network/state', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    try {
      const now = Date.now();
      const manifest = await readUserManifest(uid);
      const activeLinks = manifest.networkLinks
        .filter((l) => l.expiresAt === null || l.expiresAt > now)
        .map((l) => ({
          id: l.id,
          label: l.label,
          token: l.token,
          pairCode: l.pairCode,
          permission: l.permission,
          folderId: l.folderId,
          expiresAt: l.expiresAt,
          createdAt: l.createdAt,
          lastAccessedAt: l.lastAccessedAt,
          lastDeviceInfo: l.lastDeviceInfo,
        }));

      res.json({
        webdav: manifest.webdav
          ? {
              enabled: manifest.webdav.enabled,
              username: manifest.webdav.username,
              createdAt: manifest.webdav.createdAt,
              lastUsedAt: manifest.webdav.lastUsedAt,
            }
          : { enabled: false, username: '', createdAt: null, lastUsedAt: null },
        links: activeLinks,
      });
    } catch {
      res.status(500).json({ error: 'Unable to load network storage configuration.' });
    }
  });

  // Enable or rotate WebDAV Network Drive credentials (password returned once)
  app.post('/api/network/webdav/enable', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    try {
      const result = await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const index = await readNetworkIndex();

        // Keep existing unique username or generate clean short username
        const shortUid = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase() || 'user';
        let username = manifest.webdav?.username || `drive_${shortUid}`;
        if (index.webdavUsers[username] && index.webdavUsers[username] !== uid) {
          username = `drive_${shortUid}_${crypto.randomBytes(2).toString('hex')}`;
        }

        const plainPassword = crypto.randomBytes(15).toString('base64url');
        const passwordHash = hashSecretScrypt(plainPassword);
        const now = Date.now();

        manifest.webdav = {
          enabled: true,
          username,
          passwordHash,
          createdAt: now,
          lastUsedAt: manifest.webdav?.lastUsedAt || null,
        };
        index.webdavUsers[username] = uid;

        await writeUserManifest(uid, manifest);
        await writeNetworkIndex(index);

        return { enabled: true, username, password: plainPassword, createdAt: now };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to enable WebDAV network drive.' });
    }
  });

  app.post('/api/network/webdav/disable', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    try {
      await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const index = await readNetworkIndex();
        if (manifest.webdav?.username && index.webdavUsers[manifest.webdav.username] === uid) {
          delete index.webdavUsers[manifest.webdav.username];
        }
        if (manifest.webdav) {
          manifest.webdav.enabled = false;
        }
        await writeUserManifest(uid, manifest);
        await writeNetworkIndex(index);
      });
      res.json({ enabled: false });
    } catch {
      res.status(500).json({ error: 'Failed to disable WebDAV network drive.' });
    }
  });

  // Create a cross-device Network Drive Link + 6-digit Pairing PIN
  app.post('/api/network/links', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const rawLabel = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    const label = rawLabel ? rawLabel.slice(0, 60) : 'Another Device';
    const permission: NetworkPermission = req.body?.permission === 'read' ? 'read' : 'write';
    const folderId = isValidId(req.body?.folderId) ? req.body.folderId : null;
    const expiresInHours =
      typeof req.body?.expiresInHours === 'number' && req.body.expiresInHours > 0
        ? Math.min(24 * 365, req.body.expiresInHours)
        : null;

    try {
      const created = await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const index = await readNetworkIndex();

        // Purge expired links for this user
        const now = Date.now();
        const active: NetworkLinkRecord[] = [];
        for (const existing of manifest.networkLinks) {
          if (existing.expiresAt !== null && existing.expiresAt <= now) {
            delete index.tokens[existing.token];
            delete index.pairCodes[existing.pairCode];
          } else {
            active.push(existing);
          }
        }

        if (active.length >= 15) {
          return { ok: false as const, error: 'Maximum 15 active device links allowed. Revoke an old link first.' };
        }

        const id = `nlink_${crypto.randomBytes(8).toString('hex')}`;
        const token = `net_${crypto.randomBytes(20).toString('hex')}`;
        let pairCode = String(crypto.randomInt(100000, 999999));
        while (index.pairCodes[pairCode]) {
          pairCode = String(crypto.randomInt(100000, 999999));
        }

        const record: NetworkLinkRecord = {
          id,
          label,
          token,
          pairCode,
          permission,
          folderId: folderId && manifest.folders[folderId] ? folderId : null,
          expiresAt: expiresInHours ? now + expiresInHours * 3600_000 : null,
          createdAt: now,
          lastAccessedAt: null,
          lastDeviceInfo: null,
        };

        active.unshift(record);
        manifest.networkLinks = active;
        index.tokens[token] = { uid, linkId: id };
        index.pairCodes[pairCode] = { uid, linkId: id };

        await writeUserManifest(uid, manifest);
        await writeNetworkIndex(index);

        return { ok: true as const, link: record };
      });

      if (!created.ok) {
        res.status(400).json({ error: created.error });
        return;
      }
      res.status(201).json(created.link);
    } catch {
      res.status(500).json({ error: 'Failed to create cross-device network link.' });
    }
  });

  // Revoke a cross-device Network Drive Link
  app.delete('/api/network/links/:linkId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.user!.uid;
    const { linkId } = req.params;
    if (!isValidId(linkId)) {
      res.status(400).json({ error: 'Invalid link ID.' });
      return;
    }

    try {
      await enqueueMutation(async () => {
        const manifest = await readUserManifest(uid);
        const index = await readNetworkIndex();
        const target = manifest.networkLinks.find((l) => l.id === linkId);
        if (target) {
          delete index.tokens[target.token];
          delete index.pairCodes[target.pairCode];
        }
        manifest.networkLinks = manifest.networkLinks.filter((l) => l.id !== linkId);
        await writeUserManifest(uid, manifest);
        await writeNetworkIndex(index);
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to revoke device link.' });
    }
  });

  // =========================================================================
  // PAIRED CROSS-DEVICE PORTAL ROUTES (/connect & /net/:token)
  // =========================================================================

  // Exchange a 6-digit pairing PIN for the active network portal token
  app.post('/api/network/pair/exchange', async (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (!checkPairRateLimit(clientIp)) {
      res.status(429).json({ error: 'Too many pairing attempts. Please wait a few minutes.' });
      return;
    }
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.replace(/\D/g, '') : '';
    if (rawCode.length !== 6) {
      res.status(400).json({ error: 'Enter a valid 6-digit device pair code.' });
      return;
    }

    try {
      const index = await readNetworkIndex();
      const target = index.pairCodes[rawCode];
      if (!target || !isValidId(target.uid)) {
        res.status(404).json({ error: 'Invalid or expired pair code.' });
        return;
      }
      const manifest = await readUserManifest(target.uid);
      const link = manifest.networkLinks.find((l) => l.id === target.linkId && l.pairCode === rawCode);
      if (!link || (link.expiresAt !== null && Date.now() > link.expiresAt)) {
        res.status(404).json({ error: 'Pair code has expired or been revoked.' });
        return;
      }
      res.json({
        token: link.token,
        label: link.label,
        permission: link.permission,
      });
    } catch {
      res.status(500).json({ error: 'Unable to verify pair code.' });
    }
  });

  // Browse folders & files from another paired device
  app.get('/api/network/portal/browse', async (req: Request, res: Response) => {
    const token =
      (typeof req.headers['x-network-token'] === 'string' ? req.headers['x-network-token'] : undefined) ||
      (typeof req.query.token === 'string' ? req.query.token : undefined);

    try {
      const resolved = await resolveNetworkToken(token, req);
      if (!resolved) {
        res.status(401).json({ error: 'Device access link is invalid, expired, or revoked.' });
        return;
      }
      const { uid, link, manifest } = resolved;
      const stats = await computeAuthoritativeStorage(uid);

      const scopeSet = link.folderId
        ? getDescendantFolderIds(manifest.folders, link.folderId)
        : null;

      const folders = Object.values(manifest.folders)
        .filter((f) => {
          if (f.isTrashed) return false;
          if (!scopeSet) return true;
          return f.id !== link.folderId && scopeSet.has(f.id);
        })
        .map((f) => ({
          ...f,
          parentId: link.folderId && f.parentId === link.folderId ? null : f.parentId,
        }));

      const files = Object.entries(manifest.files)
        .filter(([, f]) => {
          if (f.isTrashed) return false;
          if (!scopeSet) return true;
          return f.folderId !== null && scopeSet.has(f.folderId);
        })
        .map(([id, f]) => ({
          id,
          name: f.originalName,
          mimeType: f.mimeType,
          sizeBytes: f.sizeBytes,
          folderId: link.folderId && f.folderId === link.folderId ? null : f.folderId,
          createdAt: f.createdAt,
          updatedAt: f.updatedAt,
        }));

      res.json({
        ownerName: manifest.ownerName,
        label: link.label,
        permission: link.permission,
        rootFolderId: link.folderId,
        rootFolderName: link.folderId ? manifest.folders[link.folderId]?.name || 'Shared Folder' : 'MyCloud Network Drive',
        expiresAt: link.expiresAt,
        plan: stats.plan,
        usedBytes: stats.usedBytes,
        storageLimitBytes: stats.storageLimitBytes,
        remainingBytes: stats.remainingBytes,
        folders,
        files,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load network storage.' });
    }
  });

  // Create folder from another paired device (write links only)
  app.post('/api/network/portal/folders', async (req: Request, res: Response) => {
    const token =
      (typeof req.headers['x-network-token'] === 'string' ? req.headers['x-network-token'] : undefined) ||
      (typeof req.query.token === 'string' ? req.query.token : undefined);

    try {
      const resolved = await resolveNetworkToken(token, req);
      if (!resolved) {
        res.status(401).json({ error: 'Device access link is invalid, expired, or revoked.' });
        return;
      }
      if (resolved.link.permission !== 'write') {
        res.status(403).json({ error: 'This device link is read-only.' });
        return;
      }

      const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 128) : '';
      if (!name) {
        res.status(400).json({ error: 'Folder name is required.' });
        return;
      }

      const requestedParentId = isValidId(req.body?.parentId) ? req.body.parentId : null;
      const effectiveParentId = requestedParentId || resolved.link.folderId || null;

      const folder = await enqueueMutation(async () => {
        const manifest = await readUserManifest(resolved.uid);
        if (resolved.link.folderId && effectiveParentId) {
          const allowed = getDescendantFolderIds(manifest.folders, resolved.link.folderId);
          if (!allowed.has(effectiveParentId)) {
            throw new Error('OUT_OF_SCOPE');
          }
        }
        const folderId = `fld_${crypto.randomBytes(10).toString('hex')}`;
        const now = Date.now();
        const item: StoredFolderRecord = {
          id: folderId,
          name,
          parentId: effectiveParentId,
          isTrashed: false,
          origin: 'network',
          createdAt: now,
          updatedAt: now,
        };
        manifest.folders[folderId] = item;
        await writeUserManifest(resolved.uid, manifest);
        return item;
      });

      res.status(201).json(folder);
    } catch (err) {
      if (err instanceof Error && err.message === 'OUT_OF_SCOPE') {
        res.status(403).json({ error: 'Target folder is outside permitted share scope.' });
        return;
      }
      res.status(500).json({ error: 'Failed to create folder.' });
    }
  });

  // Upload file directly from another paired device (write links only, strict backend quota!)
  app.post('/api/network/portal/upload', async (req: Request, res: Response) => {
    const token =
      (typeof req.headers['x-network-token'] === 'string' ? req.headers['x-network-token'] : undefined) ||
      (typeof req.query.token === 'string' ? req.query.token : undefined);

    const resolved = await resolveNetworkToken(token, req);
    if (!resolved) {
      res.status(401).json({ error: 'Device access link is invalid, expired, or revoked.' });
      return;
    }
    if (resolved.link.permission !== 'write') {
      res.status(403).json({ error: 'This device link is read-only.' });
      return;
    }

    const headerFolderId = req.headers['x-folder-id'];
    const requestedFolderId = isValidId(headerFolderId) ? headerFolderId : null;
    const effectiveFolderId = requestedFolderId || resolved.link.folderId || null;

    if (resolved.link.folderId && effectiveFolderId) {
      const allowed = getDescendantFolderIds(resolved.manifest.folders, resolved.link.folderId);
      if (!allowed.has(effectiveFolderId)) {
        res.status(403).json({ error: 'Target folder is outside permitted share scope.' });
        return;
      }
    }

    const fileId = `file_${crypto.randomBytes(12).toString('hex')}`;
    await handleMultipartUpload({
      req,
      res,
      uid: resolved.uid,
      fileId,
      folderId: effectiveFolderId,
      origin: 'network',
    });
  });

  // Stream or download file from paired device portal
  app.get('/api/network/portal/files/:fileId/content', async (req: Request, res: Response) => {
    const { fileId } = req.params;
    const token =
      (typeof req.headers['x-network-token'] === 'string' ? req.headers['x-network-token'] : undefined) ||
      (typeof req.query.token === 'string' ? req.query.token : undefined);

    if (!isValidId(fileId)) {
      res.status(400).json({ error: 'Invalid file ID.' });
      return;
    }

    try {
      const resolved = await resolveNetworkToken(token, req);
      if (!resolved) {
        res.status(401).json({ error: 'Device access link is invalid, expired, or revoked.' });
        return;
      }

      const record = resolved.manifest.files[fileId];
      if (!record || record.isTrashed) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }

      if (resolved.link.folderId) {
        const allowed = getDescendantFolderIds(resolved.manifest.folders, resolved.link.folderId);
        if (!record.folderId || !allowed.has(record.folderId)) {
          res.status(403).json({ error: 'Access denied for this file.' });
          return;
        }
      }

      const disposition = req.query.download === '1' ? 'attachment' : 'inline';
      const binPath = resolveUserFilePath(resolved.uid, fileId, '.bin');
      const stat = await fsp.stat(binPath);
      streamFileWithRange(req, res, binPath, stat.size, record.mimeType, record.originalName, disposition);
    } catch {
      res.status(404).json({ error: 'File not found.' });
    }
  });

  // =========================================================================
  // REAL RFC-4918 WEBDAV NETWORK DRIVE (/webdav/*)
  // Mountable in Windows Explorer, macOS Finder, Linux, Android File Managers
  // =========================================================================
  app.all(['/webdav', '/webdav/*'], async (req: Request, res: Response) => {
    const method = req.method.toUpperCase();

    if (method === 'OPTIONS') {
      res.status(200);
      res.setHeader('DAV', '1, 2');
      res.setHeader('MS-Author-Via', 'DAV');
      res.setHeader('Allow', 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, MOVE');
      res.end();
      return;
    }

    // Authenticate via HTTP Basic Auth
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Basic ')) {
      res.setHeader('WWW-Authenticate', 'Basic realm="MyCloud Drive Network Storage"');
      res.status(401).send('Authentication required.');
      return;
    }

    let username = '';
    let password = '';
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
      const colonIdx = decoded.indexOf(':');
      if (colonIdx === -1) {
        throw new Error('Malformed credentials');
      }
      username = decoded.slice(0, colonIdx);
      password = decoded.slice(colonIdx + 1);
    } catch {
      res.setHeader('WWW-Authenticate', 'Basic realm="MyCloud Drive Network Storage"');
      res.status(401).send('Invalid credentials.');
      return;
    }

    const index = await readNetworkIndex();
    const uid = index.webdavUsers[username];
    if (!uid || !isValidId(uid)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="MyCloud Drive Network Storage"');
      res.status(401).send('Unauthorized.');
      return;
    }

    const stats = await computeAuthoritativeStorage(uid);
    const manifest = stats.manifest;
    if (!manifest.webdav?.enabled || !verifySecretScrypt(password, manifest.webdav.passwordHash)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="MyCloud Drive Network Storage"');
      res.status(401).send('Unauthorized.');
      return;
    }

    // Update lastUsedAt non-blockingly
    const now = Date.now();
    if (!manifest.webdav.lastUsedAt || now - manifest.webdav.lastUsedAt > 30_000) {
      void enqueueMutation(async () => {
        const latest = await readUserManifest(uid);
        if (latest.webdav) {
          latest.webdav.lastUsedAt = now;
          await writeUserManifest(uid, latest);
        }
      });
    }

    const segments = parseWebDavSegments(req.path);
    const lookup = resolveVirtualPath(manifest, segments);

    if (method === 'PROPFIND') {
      if (!lookup || lookup.kind === 'missing') {
        res.status(404).send('Not found');
        return;
      }
      const depth = req.headers.depth === '0' ? 0 : 1;
      const responsesXml: string[] = [];

      const pushFolderProp = (segList: string[], name: string, updatedAtMs: number) => {
        const href = escapeXml(buildWebDavHref(segList, true));
        const modDate = new Date(updatedAtMs).toUTCString();
        responsesXml.push(`  <D:response>
    <D:href>${href}</D:href>
    <D:propstat>
      <D:prop>
        <D:displayname>${escapeXml(name)}</D:displayname>
        <D:resourcetype><D:collection/></D:resourcetype>
        <D:getlastmodified>${escapeXml(modDate)}</D:getlastmodified>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`);
      };

      const pushFileProp = (segList: string[], file: StoredFileRecord) => {
        const href = escapeXml(buildWebDavHref(segList, false));
        const modDate = new Date(file.updatedAt).toUTCString();
        responsesXml.push(`  <D:response>
    <D:href>${href}</D:href>
    <D:propstat>
      <D:prop>
        <D:displayname>${escapeXml(file.originalName)}</D:displayname>
        <D:resourcetype/>
        <D:getcontentlength>${file.sizeBytes}</D:getcontentlength>
        <D:getcontenttype>${escapeXml(file.mimeType)}</D:getcontenttype>
        <D:getlastmodified>${escapeXml(modDate)}</D:getlastmodified>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`);
      };

      if (lookup.kind === 'root') {
        pushFolderProp([], 'MyCloud Drive', Date.now());
        if (depth >= 1) {
          for (const f of Object.values(manifest.folders)) {
            if (!f.isTrashed && f.parentId === null) {
              pushFolderProp([f.name], f.name, f.updatedAt);
            }
          }
          for (const f of Object.values(manifest.files)) {
            if (!f.isTrashed && f.folderId === null) {
              pushFileProp([f.originalName], f);
            }
          }
        }
      } else if (lookup.kind === 'folder') {
        pushFolderProp(segments, lookup.folder.name, lookup.folder.updatedAt);
        if (depth >= 1) {
          for (const f of Object.values(manifest.folders)) {
            if (!f.isTrashed && f.parentId === lookup.folder.id) {
              pushFolderProp([...segments, f.name], f.name, f.updatedAt);
            }
          }
          for (const f of Object.values(manifest.files)) {
            if (!f.isTrashed && f.folderId === lookup.folder.id) {
              pushFileProp([...segments, f.originalName], f);
            }
          }
        }
      } else if (lookup.kind === 'file') {
        pushFileProp(segments, lookup.file);
      }

      const xml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
${responsesXml.join('\n')}
</D:multistatus>`;
      res.status(207);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(xml);
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      if (!lookup || lookup.kind !== 'file') {
        res.status(lookup?.kind === 'folder' || lookup?.kind === 'root' ? 405 : 404).end();
        return;
      }
      try {
        const binPath = resolveUserFilePath(uid, lookup.fileId, '.bin');
        const stat = await fsp.stat(binPath);
        streamFileWithRange(
          req,
          res,
          binPath,
          stat.size,
          lookup.file.mimeType,
          lookup.file.originalName,
          'attachment',
          method === 'HEAD'
        );
      } catch {
        res.status(404).end();
      }
      return;
    }

    if (method === 'MKCOL') {
      if (!lookup) {
        res.status(409).send('Parent folder missing.');
        return;
      }
      if (lookup.kind !== 'missing') {
        res.status(405).send('Already exists.');
        return;
      }
      await enqueueMutation(async () => {
        const latest = await readUserManifest(uid);
        const folderId = `fld_${crypto.randomBytes(10).toString('hex')}`;
        const ts = Date.now();
        latest.folders[folderId] = {
          id: folderId,
          name: lookup.leafName.slice(0, 128),
          parentId: lookup.parentFolderId,
          isTrashed: false,
          origin: 'network',
          createdAt: ts,
          updatedAt: ts,
        };
        await writeUserManifest(uid, latest);
      });
      res.status(201).end();
      return;
    }

    if (method === 'PUT') {
      if (!lookup || lookup.kind === 'root' || lookup.kind === 'folder') {
        res.status(lookup === null ? 409 : 405).end();
        return;
      }
      const targetFolderId = lookup.kind === 'missing' ? lookup.parentFolderId : lookup.file.folderId;
      const targetName = lookup.kind === 'missing' ? lookup.leafName : lookup.file.originalName;
      const replacingFileId = lookup.kind === 'file' ? lookup.fileId : null;
      const replacingSize = lookup.kind === 'file' ? lookup.file.sizeBytes : 0;
      const allowedBytes = stats.remainingBytes + replacingSize;

      const fileId = replacingFileId || `file_${crypto.randomBytes(12).toString('hex')}`;
      const tmpPath = resolveUserFilePath(uid, fileId, '.tmp');
      const binPath = resolveUserFilePath(uid, fileId, '.bin');

      const ws = fs.createWriteStream(tmpPath, { flags: 'w' });
      let received = 0;
      let aborted = false;
      let overQuota = false;

      req.on('aborted', () => {
        aborted = true;
        ws.destroy();
        void fsp.unlink(tmpPath).catch(() => undefined);
      });

      req.on('data', (chunk: Buffer) => {
        if (aborted || overQuota) return;
        received += chunk.length;
        if (received > allowedBytes) {
          overQuota = true;
          req.unpipe(ws);
          ws.destroy();
          void fsp.unlink(tmpPath).catch(() => undefined);
          if (!res.headersSent) {
            res.status(507).send('Insufficient Cloud Storage Quota.');
          }
        }
      });

      req.pipe(ws);

      ws.on('finish', () => {
        if (aborted || overQuota) return;
        void enqueueMutation(async () => {
          try {
            const st = await fsp.stat(tmpPath);
            const latest = await computeAuthoritativeStorage(uid);
            const curExistingSize = replacingFileId ? latest.manifest.files[replacingFileId]?.sizeBytes || 0 : 0;
            if (latest.usedBytes - curExistingSize + st.size > latest.storageLimitBytes) {
              await fsp.unlink(tmpPath).catch(() => undefined);
              if (!res.headersSent) res.status(507).send('Insufficient Storage.');
              return;
            }
            await fsp.rename(tmpPath, binPath);
            const ts = Date.now();
            latest.manifest.files[fileId] = {
              sizeBytes: st.size,
              mimeType: String(req.headers['content-type'] || guessMimeTypeFromName(targetName)).slice(0, 160),
              originalName: targetName.slice(0, 255),
              folderId: targetFolderId,
              isTrashed: false,
              origin: 'network',
              shareToken: replacingFileId ? latest.manifest.files[replacingFileId]?.shareToken || null : null,
              createdAt: replacingFileId ? latest.manifest.files[replacingFileId]?.createdAt || ts : ts,
              updatedAt: ts,
            };
            await writeUserManifest(uid, latest.manifest);
            if (!res.headersSent) {
              res.status(replacingFileId ? 204 : 201).end();
            }
          } catch {
            await fsp.unlink(tmpPath).catch(() => undefined);
            if (!res.headersSent) res.status(500).end();
          }
        });
      });

      ws.on('error', () => {
        void fsp.unlink(tmpPath).catch(() => undefined);
        if (!res.headersSent) res.status(500).end();
      });
      return;
    }

    if (method === 'DELETE') {
      if (!lookup || lookup.kind === 'missing' || lookup.kind === 'root') {
        res.status(lookup?.kind === 'root' ? 403 : 404).end();
        return;
      }
      await enqueueMutation(async () => {
        const latest = await readUserManifest(uid);
        if (lookup.kind === 'file') {
          const rec = latest.files[lookup.fileId];
          if (rec?.shareToken) {
            const shares = await readSharesIndex();
            delete shares[rec.shareToken];
            await writeSharesIndex(shares);
          }
          delete latest.files[lookup.fileId];
          await writeUserManifest(uid, latest);
          await fsp.unlink(resolveUserFilePath(uid, lookup.fileId, '.bin')).catch(() => undefined);
        } else if (lookup.kind === 'folder') {
          const toDelete = getDescendantFolderIds(latest.folders, lookup.folder.id);
          for (const fid of toDelete) {
            delete latest.folders[fid];
          }
          for (const [fileId, fRec] of Object.entries(latest.files)) {
            if (fRec.folderId && toDelete.has(fRec.folderId)) {
              delete latest.files[fileId];
              await fsp.unlink(resolveUserFilePath(uid, fileId, '.bin')).catch(() => undefined);
            }
          }
          await writeUserManifest(uid, latest);
        }
      });
      res.status(204).end();
      return;
    }

    if (method === 'MOVE') {
      if (!lookup || lookup.kind === 'missing' || lookup.kind === 'root') {
        res.status(404).end();
        return;
      }
      const destHeader = typeof req.headers.destination === 'string' ? req.headers.destination : '';
      let destPath = '';
      try {
        const parsed = new URL(destHeader, `${req.protocol}://${req.get('host')}`);
        destPath = parsed.pathname;
      } catch {
        res.status(400).end();
        return;
      }
      if (!destPath.startsWith('/webdav')) {
        res.status(403).end();
        return;
      }
      const destSegments = parseWebDavSegments(destPath);
      const destLookup = resolveVirtualPath(manifest, destSegments);
      if (!destLookup || destLookup.kind === 'root' || destLookup.kind === 'folder') {
        res.status(409).end();
        return;
      }
      const newParentId = destLookup.kind === 'missing' ? destLookup.parentFolderId : destLookup.file.folderId;
      const newName = destLookup.kind === 'missing' ? destLookup.leafName : destLookup.file.originalName;

      await enqueueMutation(async () => {
        const latest = await readUserManifest(uid);
        if (lookup.kind === 'file' && latest.files[lookup.fileId]) {
          latest.files[lookup.fileId].folderId = newParentId;
          latest.files[lookup.fileId].originalName = newName.slice(0, 255);
          latest.files[lookup.fileId].updatedAt = Date.now();
          await writeUserManifest(uid, latest);
        } else if (lookup.kind === 'folder' && latest.folders[lookup.folder.id]) {
          latest.folders[lookup.folder.id].parentId = newParentId;
          latest.folders[lookup.folder.id].name = newName.slice(0, 128);
          latest.folders[lookup.folder.id].updatedAt = Date.now();
          await writeUserManifest(uid, latest);
        }
      });
      res.status(201).end();
      return;
    }

    res.status(405).end();
  });

  const httpServer = http.createServer(app);

  // Vite middleware in dev, static dist in production
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MyCloud Drive server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
