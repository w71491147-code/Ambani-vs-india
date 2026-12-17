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

interface StoredFileRecord {
  sizeBytes: number;
  mimeType: string;
  originalName: string;
  shareToken: string | null;
  createdAt: number;
}

interface UserManifest {
  plan: StoragePlan;
  tokensValidAfter: number;
  files: Record<string, StoredFileRecord>;
}

interface ShareTarget {
  uid: string;
  fileId: string;
}

interface AuthenticatedRequest extends Request {
  user?: DecodedIdToken;
}

// Serialize manifest & share index mutations to avoid concurrent write races
let writeQueue: Promise<unknown> = Promise.resolve();
function enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => undefined);
  return next;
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
    return {
      plan: parsed.plan === 'premium' ? 'premium' : 'free',
      tokensValidAfter: typeof parsed.tokensValidAfter === 'number' ? parsed.tokensValidAfter : 0,
      files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
    };
  } catch {
    const initial: UserManifest = { plan: 'free', tokensValidAfter: 0, files: {} };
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

function streamFileWithRange(
  req: Request,
  res: Response,
  filePath: string,
  sizeBytes: number,
  mimeType: string,
  originalName: string,
  disposition: 'inline' | 'attachment'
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
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
    });
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(sizeBytes));
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
  });
  stream.pipe(res);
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
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-File-Id');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'mycloud-drive-storage' });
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
      mimeType = (info.mimeType || 'application/octet-stream').slice(0, 160);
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
            latest.manifest.files[fileId] = {
              sizeBytes: finalStat.size,
              mimeType,
              originalName,
              shareToken: null,
              createdAt: Date.now(),
            };
            await writeUserManifest(uid, latest.manifest);
            const newUsed = latest.usedBytes + finalStat.size;
            return {
              ok: true as const,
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
        exp: Date.now() + 120_000, // 2-minute single-purpose ticket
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
