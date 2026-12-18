import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowUpDown,
  CheckSquare,
  ChevronRight,
  Clock,
  Cloud,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  LayoutGrid,
  List,
  Loader2,
  Moon,
  Network,
  Search,
  Settings,
  Share2,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AccountSettingsView } from './components/AccountSettingsView';
import { AuthView } from './components/AuthView';
import {
  FILE_NAME_MAX_LEN,
  FOLDER_NAME_MAX_LEN,
  MoveToFolderModal,
  ShareFileModal,
  TextPromptModal,
} from './components/DriveModals';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CategoryIcon, categoryTintClass, FileGridCard, FolderGridCard } from './components/FileCardAndRow';
import { FilePreviewModal } from './components/FilePreviewModal';
import { NetworkPortalView } from './components/NetworkPortalView';
import { NetworkStorageView } from './components/NetworkStorageView';
import { OfflineBanner, PWAInstallButton } from './components/PWAInstallButton';
import { SharedPublicView } from './components/SharedPublicView';
import { UploadQueueDrawer } from './components/UploadQueueDrawer';
import {
  deleteBackendFile,
  deleteBackendFolder,
  fetchStorageSummary,
  issueMediaTicket,
  revokeAllBackendSessions,
  setBackendFileShare,
  syncNetworkManifest,
  updateBackendStoragePlan,
  uploadFileWithProgress,
} from './lib/api';
import { auth, db, handleFirestoreError, OperationType } from './lib/firebase';
import {
  detectFileCategory,
  formatBytes,
  formatTimestamp,
  generateSafeId,
  getOrCreateDeviceId,
  parseDeviceDescriptor,
  timestampToMillis,
} from './lib/utils';
import {
  DISPLAY_NAME_MAX_LEN,
  FREE_LIMIT_BYTES,
  PREMIUM_LIMIT_BYTES,
  type ConnectedDevice,
  type FileItem,
  type FolderItem,
  type NavSection,
  type SortDirection,
  type SortField,
  type StoragePlan,
  type UploadTask,
  type UserProfile,
  type ViewMode,
} from './types';

function MyCloudApp() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigatePath = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
  }, []);

  // Check if current URL is a public share link (/s/:shareToken) or cross-device network portal (/connect or /net/:token)
  const shareMatch = /^\/s\/([a-zA-Z0-9_-]{8,128})$/.exec(pathname);
  const publicShareToken = shareMatch ? shareMatch[1] : null;
  const netMatch = /^\/net\/([a-zA-Z0-9_-]{8,128})$/.exec(pathname);
  const isConnectRoute = pathname === '/connect' || netMatch !== null;
  const networkPortalToken = netMatch ? netMatch[1] : null;

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('mycloud_theme');
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      window.localStorage.setItem('mycloud_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [darkMode]);

  const toggleDarkMode = useCallback(() => setDarkMode((prev) => !prev), []);

  if (publicShareToken) {
    return (
      <SharedPublicView
        shareToken={publicShareToken}
        darkMode={darkMode}
        onToggleDarkMode={toggleDarkMode}
      />
    );
  }

  if (isConnectRoute) {
    return (
      <NetworkPortalView
        initialToken={networkPortalToken}
        darkMode={darkMode}
        onToggleDarkMode={toggleDarkMode}
        onOpenPortalToken={(tok) => navigatePath(`/net/${tok}`)}
        onBackToSignIn={() => navigatePath('/')}
      />
    );
  }

  return (
    <AuthenticatedDrive
      darkMode={darkMode}
      onToggleDarkMode={toggleDarkMode}
      onOpenPairConnect={() => navigatePath('/connect')}
    />
  );
}

function AuthenticatedDrive({
  darkMode,
  onToggleDarkMode,
  onOpenPairConnect,
}: {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onOpenPairConnect: () => void;
}) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [sessionAuthTime, setSessionAuthTime] = useState<number>(0);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(true);

  const [navSection, setNavSection] = useState<NavSection>('home');
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortField, setSortField] = useState<SortField>('date');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');

  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(new Set());

  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Modals state
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<
    { kind: 'file'; item: FileItem } | { kind: 'folder'; item: FolderItem } | null
  >(null);
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null);
  const [shareFile, setShareFile] = useState<FileItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<{
    fileIds: string[];
    currentFolderId: string | null;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const deviceId = useMemo(() => getOrCreateDeviceId(), []);
  const verifiedUid = firebaseUser && firebaseUser.emailVerified ? firebaseUser.uid : null;

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        try {
          const tokenResult = await user.getIdTokenResult();
          const authTimeSec = tokenResult.claims.auth_time
            ? Math.floor(Number(tokenResult.claims.auth_time))
            : Math.floor(Date.now() / 1000);
          setSessionAuthTime(authTimeSec);
        } catch {
          setSessionAuthTime(Math.floor(Date.now() / 1000));
        }
      } else {
        setProfile(null);
        setFolders([]);
        setFiles([]);
        setDevices([]);
        setLoadingDrive(false);
      }
      setAuthReady(true);
    });
    return unsub;
  }, []);

  // Bootstrap user profile & sync backend quota + register device
  const bootstrapUserAndDevice = useCallback(
    async (user: User) => {
      const uid = user.uid;
      const userRef = doc(db, 'users', uid);
      try {
        const token = await user.getIdToken();
        const backendSummary = await fetchStorageSummary(token).catch(() => null);
        const snap = await getDoc(userRef);

        const safeName = (
          user.displayName ||
          user.email?.split('@')[0] ||
          'MyCloud User'
        )
          .trim()
          .slice(0, DISPLAY_NAME_MAX_LEN);
        const safeEmail = (user.email || 'user@example.com').slice(0, 320);
        const safePhoto = (user.photoURL || '').slice(0, 1024);

        if (!snap.exists()) {
          const plan: StoragePlan = backendSummary?.plan || 'free';
          const limitBytes =
            plan === 'premium' ? PREMIUM_LIMIT_BYTES : FREE_LIMIT_BYTES;
          await setDoc(userRef, {
            uid,
            email: safeEmail,
            displayName: safeName,
            photoURL: safePhoto,
            plan,
            storageLimitBytes: limitBytes,
            usedBytes: 0,
            tokensValidAfter: backendSummary?.tokensValidAfter || 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (backendSummary) {
          const existing = snap.data() as UserProfile;
          const clampedUsed = Math.min(
            backendSummary.usedBytes,
            backendSummary.storageLimitBytes
          );
          if (
            existing.usedBytes !== clampedUsed ||
            existing.plan !== backendSummary.plan
          ) {
            if (existing.plan !== backendSummary.plan) {
              await updateDoc(userRef, {
                plan: backendSummary.plan,
                storageLimitBytes: backendSummary.storageLimitBytes,
                updatedAt: serverTimestamp(),
              });
            }
            if (existing.usedBytes !== clampedUsed) {
              await updateDoc(userRef, {
                usedBytes: clampedUsed,
                updatedAt: serverTimestamp(),
              });
            }
          }
        }

        // Register / update this device in Firestore
        const descriptor = parseDeviceDescriptor();
        const devRef = doc(db, 'users', uid, 'devices', deviceId);
        const devSnap = await getDoc(devRef);
        if (!devSnap.exists()) {
          await setDoc(devRef, {
            id: deviceId,
            ownerId: uid,
            deviceName: descriptor.deviceName,
            deviceType: descriptor.deviceType,
            browser: descriptor.browser,
            os: descriptor.os,
            revoked: false,
            lastActiveAt: serverTimestamp(),
            createdAt: serverTimestamp(),
          });
        } else {
          const devData = devSnap.data() as ConnectedDevice;
          if (devData.revoked) {
            await setDoc(devRef, {
              id: deviceId,
              ownerId: uid,
              deviceName: descriptor.deviceName,
              deviceType: descriptor.deviceType,
              browser: descriptor.browser,
              os: descriptor.os,
              revoked: false,
              lastActiveAt: serverTimestamp(),
              createdAt: serverTimestamp(),
            });
          } else {
            await updateDoc(devRef, {
              deviceName: descriptor.deviceName,
              browser: descriptor.browser,
              os: descriptor.os,
              lastActiveAt: serverTimestamp(),
            });
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
      }
    },
    [deviceId]
  );

  useEffect(() => {
    if (!authReady || !firebaseUser || !firebaseUser.emailVerified) return;
    setLoadingDrive(true);
    void bootstrapUserAndDevice(firebaseUser).finally(() => {
      setLoadingDrive(false);
    });
  }, [authReady, firebaseUser, bootstrapUserAndDevice]);

  // Real-time Firestore subscriptions (gated on verifiedUid)
  useEffect(() => {
    if (!authReady || !verifiedUid) return;

    const userPath = `users/${verifiedUid}`;
    const unsubProfile = onSnapshot(
      doc(db, 'users', verifiedUid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          setProfile(data);
          // Cross-device session revocation check
          if (
            data.tokensValidAfter > 0 &&
            sessionAuthTime > 0 &&
            sessionAuthTime < data.tokensValidAfter
          ) {
            void signOut(auth);
          }
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, userPath)
    );

    const foldersPath = `users/${verifiedUid}/folders`;
    const unsubFolders = onSnapshot(
      query(
        collection(db, 'users', verifiedUid, 'folders'),
        where('ownerId', '==', verifiedUid),
        limit(250)
      ),
      (snap) => {
        setFolders(snap.docs.map((d) => d.data() as FolderItem));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, foldersPath)
    );

    const filesPath = `users/${verifiedUid}/files`;
    const unsubFiles = onSnapshot(
      query(
        collection(db, 'users', verifiedUid, 'files'),
        where('ownerId', '==', verifiedUid),
        limit(250)
      ),
      (snap) => {
        setFiles(snap.docs.map((d) => d.data() as FileItem));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, filesPath)
    );

    const devicesPath = `users/${verifiedUid}/devices`;
    const unsubDevices = onSnapshot(
      query(
        collection(db, 'users', verifiedUid, 'devices'),
        where('ownerId', '==', verifiedUid),
        limit(50)
      ),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as ConnectedDevice);
        setDevices(list);
        const me = list.find((d) => d.id === deviceId);
        if (me?.revoked) {
          void signOut(auth);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, devicesPath)
    );

    return () => {
      unsubProfile();
      unsubFolders();
      unsubFiles();
      unsubDevices();
    };
  }, [authReady, verifiedUid, deviceId, sessionAuthTime]);

  // Keep shareFile modal synced with live Firestore updates
  useEffect(() => {
    if (!shareFile) return;
    const latest = files.find((f) => f.id === shareFile.id);
    if (latest) setShareFile(latest);
  }, [files, shareFile]);

  // Clear selection when switching sections or folders
  useEffect(() => {
    setSelectedFileIds(new Set());
    setSelectedFolderIds(new Set());
  }, [navSection, currentFolderId]);

  const syncUsedBytesFromBackend = useCallback(
    async (uid: string) => {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const summary = await fetchStorageSummary(token);
      await updateDoc(doc(db, 'users', uid), {
        usedBytes: Math.min(summary.usedBytes, summary.storageLimitBytes),
        updatedAt: serverTimestamp(),
      });
    },
    []
  );

  // Bidirectional reconciliation between Firestore tree and server disk manifest (WebDAV + Paired Devices)
  const syncingManifestRef = useRef(false);
  const reconcileNetworkStorage = useCallback(async () => {
    if (!verifiedUid || !profile || syncingManifestRef.current) return;
    syncingManifestRef.current = true;
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;

      const res = await syncNetworkManifest(
        {
          ownerName: profile.displayName,
          folders: folders.map((f) => ({
            id: f.id,
            name: f.name,
            parentId: f.parentId,
            isTrashed: f.isTrashed,
            createdAtMs: timestampToMillis(f.createdAt),
            updatedAtMs: timestampToMillis(f.updatedAt),
          })),
          files: files.map((f) => ({
            id: f.id,
            name: f.name,
            folderId: f.folderId,
            isTrashed: f.isTrashed,
            updatedAtMs: timestampToMillis(f.updatedAt),
          })),
          knownFolderIds: folders.map((f) => f.id),
          knownFileIds: files.map((f) => f.id),
        },
        token
      );

      // Import folders created via WebDAV or another paired device (parents before children)
      if (res.externalFolders.length > 0) {
        const remaining = [...res.externalFolders];
        const createdSet = new Set(folders.map((f) => f.id));
        let guard = remaining.length + 2;
        while (remaining.length > 0 && guard > 0) {
          guard -= 1;
          for (let i = remaining.length - 1; i >= 0; i -= 1) {
            const extF = remaining[i];
            if (!extF.parentId || createdSet.has(extF.parentId)) {
              await setDoc(doc(db, 'users', verifiedUid, 'folders', extF.id), {
                id: extF.id,
                ownerId: verifiedUid,
                name: extF.name.slice(0, FOLDER_NAME_MAX_LEN),
                parentId: extF.parentId || null,
                isTrashed: false,
                trashedAt: null,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              createdSet.add(extF.id);
              remaining.splice(i, 1);
            }
          }
        }
      }

      // Import files uploaded from WebDAV or another paired device
      if (res.externalFiles.length > 0) {
        for (const extFile of res.externalFiles) {
          const safeName = (extFile.name || 'untitled').slice(0, FILE_NAME_MAX_LEN);
          const mimeType = (extFile.mimeType || 'application/octet-stream').slice(0, 160);
          await setDoc(doc(db, 'users', verifiedUid, 'files', extFile.id), {
            id: extFile.id,
            ownerId: verifiedUid,
            name: safeName,
            mimeType,
            category: detectFileCategory(mimeType, safeName),
            sizeBytes: extFile.sizeBytes,
            folderId: extFile.folderId || null,
            storageKey: `${verifiedUid}/${extFile.id}`,
            isShared: false,
            shareToken: null,
            sharedAt: null,
            isTrashed: false,
            trashedAt: null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      const clampedUsed = Math.min(res.usedBytes, res.storageLimitBytes);
      if (profile.usedBytes !== clampedUsed) {
        await updateDoc(doc(db, 'users', verifiedUid), {
          usedBytes: clampedUsed,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // ignore background sync transient failures
    } finally {
      syncingManifestRef.current = false;
    }
  }, [verifiedUid, profile, folders, files]);

  useEffect(() => {
    if (!verifiedUid || !profile) return;
    const timer = window.setTimeout(() => {
      void reconcileNetworkStorage();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [verifiedUid, profile, folders, files, reconcileNetworkStorage]);

  useEffect(() => {
    if (!verifiedUid || !profile) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void reconcileNetworkStorage();
      }
    }, 12_000);
    return () => window.clearInterval(interval);
  }, [verifiedUid, profile, reconcileNetworkStorage]);

  // Real multi-file cloud upload with quota check & real cancelation
  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      if (!verifiedUid || !profile) return;
      const selected = Array.from(fileList);
      if (selected.length === 0) return;

      setBannerError(null);
      const targetFolderId = navSection === 'files' ? currentFolderId : null;

      let token: string;
      try {
        token = (await auth.currentUser?.getIdToken()) || '';
      } catch {
        setBannerError('Unable to verify session. Please sign in again.');
        return;
      }

      // Check latest authoritative remaining storage on backend
      let remaining = Math.max(0, profile.storageLimitBytes - profile.usedBytes);
      try {
        const latest = await fetchStorageSummary(token);
        remaining = latest.remainingBytes;
      } catch {
        // fallback to profile remaining
      }

      let projectedUsed = 0;

      for (const file of selected) {
        const taskId = generateSafeId('upl');
        const fileId = generateSafeId('file');

        if (projectedUsed + file.size > remaining) {
          const limitLabel = profile.plan === 'premium' ? '2 GB Premium' : '500 MB Free';
          setUploadTasks((prev) => [
            {
              id: taskId,
              fileId,
              fileName: file.name,
              sizeBytes: file.size,
              folderId: targetFolderId,
              progress: 0,
              status: 'error',
              errorMessage: `Exceeds ${limitLabel} storage limit (${formatBytes(
                remaining - projectedUsed
              )} left).`,
            },
            ...prev,
          ]);
          setBannerError(
            `Storage limit reached: "${file.name}" (${formatBytes(
              file.size
            )}) exceeds your remaining space.`
          );
          continue;
        }

        projectedUsed += file.size;

        const { promise, cancel } = uploadFileWithProgress({
          file,
          fileId,
          folderId: targetFolderId,
          idToken: token,
          onProgress: (pct) => {
            setUploadTasks((prev) =>
              prev.map((t) =>
                t.id === taskId ? { ...t, progress: pct, status: 'uploading' } : t
              )
            );
          },
        });

        setUploadTasks((prev) => [
          {
            id: taskId,
            fileId,
            fileName: file.name,
            sizeBytes: file.size,
            folderId: targetFolderId,
            progress: 1,
            status: 'uploading',
            abortFn: cancel,
          },
          ...prev,
        ]);

        try {
          const uploaded = await promise;
          setUploadTasks((prev) =>
            prev.map((t) =>
              t.id === taskId ? { ...t, progress: 100, status: 'syncing' } : t
            )
          );

          const safeName = (file.name || 'untitled').slice(0, FILE_NAME_MAX_LEN);
          const mimeType = (
            uploaded.mimeType ||
            file.type ||
            'application/octet-stream'
          ).slice(0, 160);
          const category = detectFileCategory(mimeType, safeName);

          try {
            await setDoc(doc(db, 'users', verifiedUid, 'files', fileId), {
              id: fileId,
              ownerId: verifiedUid,
              name: safeName,
              mimeType,
              category,
              sizeBytes: uploaded.sizeBytes,
              folderId: targetFolderId,
              storageKey: uploaded.storageKey,
              isShared: false,
              shareToken: null,
              sharedAt: null,
              isTrashed: false,
              trashedAt: null,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            await updateDoc(doc(db, 'users', verifiedUid), {
              usedBytes: Math.min(uploaded.usedBytes, uploaded.storageLimitBytes),
              updatedAt: serverTimestamp(),
            });
          } catch (fsErr) {
            handleFirestoreError(
              fsErr,
              OperationType.CREATE,
              `users/${verifiedUid}/files/${fileId}`
            );
          }

          setUploadTasks((prev) =>
            prev.map((t) =>
              t.id === taskId ? { ...t, status: 'completed', abortFn: undefined } : t
            )
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Upload failed.';
          if (msg === 'UPLOAD_CANCELED') {
            setUploadTasks((prev) =>
              prev.map((t) =>
                t.id === taskId ? { ...t, status: 'canceled', abortFn: undefined } : t
              )
            );
          } else {
            setUploadTasks((prev) =>
              prev.map((t) =>
                t.id === taskId
                  ? { ...t, status: 'error', errorMessage: msg, abortFn: undefined }
                  : t
              )
            );
            setBannerError(msg);
          }
        }
      }
    },
    [verifiedUid, profile, navSection, currentFolderId]
  );

  const handleCancelUpload = (taskId: string) => {
    setUploadTasks((prev) => {
      const target = prev.find((t) => t.id === taskId);
      target?.abortFn?.();
      return prev.map((t) =>
        t.id === taskId ? { ...t, status: 'canceled', abortFn: undefined } : t
      );
    });
  };

  // Folder & File Operations
  const handleCreateFolder = async (name: string) => {
    if (!verifiedUid) return;
    const folderId = generateSafeId('fld');
    try {
      await setDoc(doc(db, 'users', verifiedUid, 'folders', folderId), {
        id: folderId,
        ownerId: verifiedUid,
        name: name.slice(0, FOLDER_NAME_MAX_LEN),
        parentId: navSection === 'files' ? currentFolderId : null,
        isTrashed: false,
        trashedAt: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.CREATE,
        `users/${verifiedUid}/folders/${folderId}`
      );
    }
  };

  const handleRenameItem = async (newName: string) => {
    if (!verifiedUid || !renameTarget) return;
    if (renameTarget.kind === 'folder') {
      const ref = doc(db, 'users', verifiedUid, 'folders', renameTarget.item.id);
      try {
        await updateDoc(ref, {
          name: newName.slice(0, FOLDER_NAME_MAX_LEN),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, ref.path);
      }
    } else {
      const ref = doc(db, 'users', verifiedUid, 'files', renameTarget.item.id);
      try {
        await updateDoc(ref, {
          name: newName.slice(0, FILE_NAME_MAX_LEN),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, ref.path);
      }
    }
  };

  const handleDownloadFile = async (file: FileItem) => {
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const { url } = await issueMediaTicket(file.id, 'attachment', token);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Download failed.');
    }
  };

  const handleTrashFile = async (file: FileItem) => {
    if (!verifiedUid) return;
    const ref = doc(db, 'users', verifiedUid, 'files', file.id);
    try {
      await updateDoc(ref, {
        isTrashed: true,
        trashedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, ref.path);
    }
  };

  const handleRestoreFile = async (file: FileItem) => {
    if (!verifiedUid) return;
    const parentValid =
      file.folderId !== null &&
      folders.some((f) => f.id === file.folderId && !f.isTrashed);
    const ref = doc(db, 'users', verifiedUid, 'files', file.id);
    try {
      await updateDoc(ref, {
        isTrashed: false,
        trashedAt: null,
        folderId: parentValid ? file.folderId : null,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, ref.path);
    }
  };

  const handleDeleteFileForever = async (file: FileItem) => {
    if (!verifiedUid) return;
    try {
      const token = (await auth.currentUser?.getIdToken()) || '';
      const res = await deleteBackendFile(file.id, token);
      await deleteDoc(doc(db, 'users', verifiedUid, 'files', file.id));
      await updateDoc(doc(db, 'users', verifiedUid), {
        usedBytes: Math.min(res.usedBytes, res.storageLimitBytes),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to permanently delete file.');
    }
  };

  const handleTrashFolder = async (folder: FolderItem) => {
    if (!verifiedUid) return;
    const ref = doc(db, 'users', verifiedUid, 'folders', folder.id);
    try {
      await updateDoc(ref, {
        isTrashed: true,
        trashedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, ref.path);
    }
  };

  const handleRestoreFolder = async (folder: FolderItem) => {
    if (!verifiedUid) return;
    const parentValid =
      folder.parentId !== null &&
      folders.some((f) => f.id === folder.parentId && !f.isTrashed);
    const ref = doc(db, 'users', verifiedUid, 'folders', folder.id);
    try {
      await updateDoc(ref, {
        isTrashed: false,
        trashedAt: null,
        parentId: parentValid ? folder.parentId : null,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, ref.path);
    }
  };

  const handleDeleteFolderForever = async (folder: FolderItem) => {
    if (!verifiedUid) return;
    const token = (await auth.currentUser?.getIdToken()) || '';
    // Move child files to root or delete? Let's delete folder doc & unnest any child items safely to root
    const childFiles = files.filter((f) => f.folderId === folder.id);
    const childFolders = folders.filter((f) => f.parentId === folder.id);
    const batch = writeBatch(db);
    for (const cf of childFiles) {
      batch.update(doc(db, 'users', verifiedUid, 'files', cf.id), {
        folderId: null,
        updatedAt: serverTimestamp(),
      });
    }
    for (const sub of childFolders) {
      batch.update(doc(db, 'users', verifiedUid, 'folders', sub.id), {
        parentId: null,
        updatedAt: serverTimestamp(),
      });
    }
    batch.delete(doc(db, 'users', verifiedUid, 'folders', folder.id));
    await batch.commit();
    if (token) {
      await deleteBackendFolder(folder.id, token).catch(() => undefined);
      await syncUsedBytesFromBackend(verifiedUid);
    }
  };

  const handleBulkTrash = async () => {
    if (!verifiedUid) return;
    const batch = writeBatch(db);
    selectedFileIds.forEach((id) => {
      batch.update(doc(db, 'users', verifiedUid, 'files', id), {
        isTrashed: true,
        trashedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    selectedFolderIds.forEach((id) => {
      batch.update(doc(db, 'users', verifiedUid, 'folders', id), {
        isTrashed: true,
        trashedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
    setSelectedFileIds(new Set());
    setSelectedFolderIds(new Set());
  };

  const handleBulkDeleteForever = async () => {
    if (!verifiedUid) return;
    const token = (await auth.currentUser?.getIdToken()) || '';
    for (const id of selectedFileIds) {
      await deleteBackendFile(id, token);
      await deleteDoc(doc(db, 'users', verifiedUid, 'files', id));
    }
    for (const id of selectedFolderIds) {
      const f = folders.find((item) => item.id === id);
      if (f) await handleDeleteFolderForever(f);
    }
    await syncUsedBytesFromBackend(verifiedUid);
    setSelectedFileIds(new Set());
    setSelectedFolderIds(new Set());
  };

  const handleEmptyTrash = async () => {
    if (!verifiedUid) return;
    const token = (await auth.currentUser?.getIdToken()) || '';
    const trashedFilesList = files.filter((f) => f.isTrashed);
    const trashedFoldersList = folders.filter((f) => f.isTrashed);
    for (const f of trashedFilesList) {
      await deleteBackendFile(f.id, token);
      await deleteDoc(doc(db, 'users', verifiedUid, 'files', f.id));
    }
    for (const fld of trashedFoldersList) {
      await handleDeleteFolderForever(fld);
    }
    await syncUsedBytesFromBackend(verifiedUid);
  };

  const handleMoveFiles = async (targetFolderId: string | null) => {
    if (!verifiedUid || !moveTarget) return;
    const batch = writeBatch(db);
    for (const id of moveTarget.fileIds) {
      batch.update(doc(db, 'users', verifiedUid, 'files', id), {
        folderId: targetFolderId,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    setSelectedFileIds(new Set());
  };

  const handleToggleShare = async (file: FileItem, enabled: boolean) => {
    if (!verifiedUid) return;
    const token = (await auth.currentUser?.getIdToken()) || '';
    const res = await setBackendFileShare(file.id, enabled, token);
    const ref = doc(db, 'users', verifiedUid, 'files', file.id);
    await updateDoc(ref, {
      isShared: res.isShared,
      shareToken: res.shareToken,
      sharedAt: res.isShared ? serverTimestamp() : null,
      updatedAt: serverTimestamp(),
    });
  };

  // Account & Multi-Device Handlers
  const handleUpdateDisplayName = async (displayName: string) => {
    if (!verifiedUid) return;
    await updateDoc(doc(db, 'users', verifiedUid), {
      displayName: displayName.slice(0, DISPLAY_NAME_MAX_LEN),
      updatedAt: serverTimestamp(),
    });
  };

  const handleChangePlan = async (plan: StoragePlan) => {
    if (!verifiedUid) return;
    const token = (await auth.currentUser?.getIdToken()) || '';
    const res = await updateBackendStoragePlan(plan, token);
    await updateDoc(doc(db, 'users', verifiedUid), {
      plan: res.plan,
      storageLimitBytes: res.storageLimitBytes,
      updatedAt: serverTimestamp(),
    });
  };

  const handleRevokeDevice = async (targetDeviceId: string) => {
    if (!verifiedUid) return;
    await updateDoc(doc(db, 'users', verifiedUid, 'devices', targetDeviceId), {
      revoked: true,
      lastActiveAt: serverTimestamp(),
    });
  };

  const handleLogoutAllDevices = async () => {
    if (!verifiedUid) return;
    const token = (await auth.currentUser?.getIdToken()) || '';
    const { tokensValidAfter } = await revokeAllBackendSessions(token);
    await updateDoc(doc(db, 'users', verifiedUid), {
      tokensValidAfter,
      updatedAt: serverTimestamp(),
    });
    const batch = writeBatch(db);
    devices.forEach((d) => {
      batch.update(doc(db, 'users', verifiedUid, 'devices', d.id), {
        revoked: true,
        lastActiveAt: serverTimestamp(),
      });
    });
    await batch.commit();
    await signOut(auth);
  };

  // Derived data & sorting
  const sortFiles = useCallback(
    (list: FileItem[]) => {
      const copy = [...list];
      copy.sort((a, b) => {
        let cmp = 0;
        if (sortField === 'name') {
          cmp = a.name.localeCompare(b.name);
        } else if (sortField === 'size') {
          cmp = a.sizeBytes - b.sizeBytes;
        } else {
          cmp = timestampToMillis(a.updatedAt) - timestampToMillis(b.updatedAt);
        }
        return sortDirection === 'asc' ? cmp : -cmp;
      });
      return copy;
    },
    [sortField, sortDirection]
  );

  const sortFolders = useCallback(
    (list: FolderItem[]) => {
      const copy = [...list];
      copy.sort((a, b) => {
        const cmp =
          sortField === 'name'
            ? a.name.localeCompare(b.name)
            : timestampToMillis(a.updatedAt) - timestampToMillis(b.updatedAt);
        return sortDirection === 'asc' ? cmp : -cmp;
      });
      return copy;
    },
    [sortField, sortDirection]
  );

  const activeFiles = useMemo(() => files.filter((f) => !f.isTrashed), [files]);
  const trashedFiles = useMemo(() => files.filter((f) => f.isTrashed), [files]);
  const activeFolders = useMemo(() => folders.filter((f) => !f.isTrashed), [folders]);
  const trashedFolders = useMemo(() => folders.filter((f) => f.isTrashed), [folders]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const breadcrumbFolders = useMemo(() => {
    const chain: FolderItem[] = [];
    let cursor = currentFolderId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const found = activeFolders.find((f) => f.id === cursor);
      if (!found) break;
      chain.unshift(found);
      cursor = found.parentId;
    }
    return chain;
  }, [currentFolderId, activeFolders]);

  const displayedFolders = useMemo(() => {
    if (navSection === 'trash') {
      return sortFolders(
        trashedFolders.filter((f) =>
          normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : true
        )
      );
    }
    if (navSection === 'files') {
      return sortFolders(
        activeFolders.filter((f) =>
          normalizedQuery
            ? f.name.toLowerCase().includes(normalizedQuery)
            : f.parentId === currentFolderId
        )
      );
    }
    return [];
  }, [navSection, trashedFolders, activeFolders, currentFolderId, normalizedQuery, sortFolders]);

  const displayedFiles = useMemo(() => {
    let base: FileItem[] = [];
    if (navSection === 'files') {
      base = activeFiles.filter((f) =>
        normalizedQuery
          ? f.name.toLowerCase().includes(normalizedQuery)
          : f.folderId === currentFolderId
      );
    } else if (navSection === 'recent') {
      base = activeFiles.filter((f) =>
        normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : true
      );
    } else if (navSection === 'shared') {
      base = activeFiles.filter(
        (f) =>
          f.isShared &&
          (normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : true)
      );
    } else if (navSection === 'trash') {
      base = trashedFiles.filter((f) =>
        normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : true
      );
    } else if (navSection === 'home') {
      base = activeFiles.filter((f) =>
        normalizedQuery ? f.name.toLowerCase().includes(normalizedQuery) : true
      );
    }
    return sortFiles(base);
  }, [
    navSection,
    activeFiles,
    trashedFiles,
    currentFolderId,
    normalizedQuery,
    sortFiles,
  ]);

  const recentTopFiles = useMemo(() => {
    return [...activeFiles]
      .sort((a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt))
      .slice(0, 6);
  }, [activeFiles]);

  const categoryBreakdown = useMemo(() => {
    const groups = {
      photos: { count: 0, bytes: 0 },
      videos: { count: 0, bytes: 0 },
      docs: { count: 0, bytes: 0 },
      other: { count: 0, bytes: 0 },
    };
    for (const f of activeFiles) {
      if (f.category === 'image') {
        groups.photos.count += 1;
        groups.photos.bytes += f.sizeBytes;
      } else if (f.category === 'video') {
        groups.videos.count += 1;
        groups.videos.bytes += f.sizeBytes;
      } else if (f.category === 'pdf' || f.category === 'document') {
        groups.docs.count += 1;
        groups.docs.bytes += f.sizeBytes;
      } else {
        groups.other.count += 1;
        groups.other.bytes += f.sizeBytes;
      }
    }
    return groups;
  }, [activeFiles]);

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
      </div>
    );
  }

  if (!firebaseUser || !firebaseUser.emailVerified) {
    return (
      <AuthView
        unverifiedUser={firebaseUser && !firebaseUser.emailVerified ? firebaseUser : null}
        onEmailVerified={async () => {
          if (auth.currentUser) {
            setFirebaseUser({ ...auth.currentUser } as User);
            await bootstrapUserAndDevice(auth.currentUser);
          }
        }}
        darkMode={darkMode}
        onToggleDarkMode={onToggleDarkMode}
        onOpenPairConnect={onOpenPairConnect}
      />
    );
  }

  const usedBytes = profile?.usedBytes ?? 0;
  const limitBytes = profile?.storageLimitBytes ?? FREE_LIMIT_BYTES;
  const remainingBytes = Math.max(0, limitBytes - usedBytes);
  const usedPercent = Math.min(100, Math.round((usedBytes / Math.max(1, limitBytes)) * 100));

  const navItems: { id: NavSection; label: string; mobileLabel: string; icon: typeof Home; showMobile?: boolean }[] = [
    { id: 'home', label: 'Home', mobileLabel: 'Home', icon: Home, showMobile: true },
    { id: 'files', label: 'My Files', mobileLabel: 'Files', icon: Folder, showMobile: true },
    { id: 'network', label: 'Network Storage', mobileLabel: 'Network', icon: Network, showMobile: true },
    { id: 'recent', label: 'Recent', mobileLabel: 'Recent', icon: Clock, showMobile: false },
    { id: 'shared', label: 'Shared', mobileLabel: 'Shared', icon: Share2, showMobile: true },
    { id: 'trash', label: 'Trash', mobileLabel: 'Trash', icon: Trash2, showMobile: true },
    { id: 'settings', label: 'Account & Settings', mobileLabel: 'Account', icon: Settings, showMobile: true },
  ];

  const totalSelected = selectedFileIds.size + selectedFolderIds.size;

  const toggleSelectFile = (id: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectFolder = (id: string) => {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelectedFileIds(new Set(displayedFiles.map((f) => f.id)));
    setSelectedFolderIds(new Set(displayedFolders.map((f) => f.id)));
  };

  const clearSelection = () => {
    setSelectedFileIds(new Set());
    setSelectedFolderIds(new Set());
  };

  const onDropFiles = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  return (
    <div
      className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={onDropFiles}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) {
            void handleFilesSelected(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 lg:w-72 shrink-0 flex-col justify-between border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sticky top-0 h-screen">
        <div className="space-y-6">
          <div className="flex items-center gap-3 px-2">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-purple-600 text-white flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5" />
            </div>
            <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap">
              MyCloud Drive
            </span>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 transition-all inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            <span>Upload Files</span>
          </button>

          <nav className="space-y-1" aria-label="Primary navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = navSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setNavSection(item.id);
                    if (item.id !== 'files') setCurrentFolderId(null);
                  }}
                  className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-medium flex items-center gap-3 transition-colors cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-blue-600/12 to-purple-600/12 text-blue-700 dark:text-blue-300 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Storage Quota */}
        <div className="rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              {profile?.plan === 'premium' ? '2 GB Premium' : '500 MB Free'}
            </span>
            <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
              {usedPercent}%
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-blue-600 to-purple-600 transition-all duration-300"
              style={{ width: `${usedPercent}%` }}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {formatBytes(usedBytes)} of {formatBytes(limitBytes)} used
          </p>
          {profile?.plan !== 'premium' && (
            <button
              type="button"
              onClick={() => setNavSection('settings')}
              className="w-full min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold text-blue-600 dark:text-blue-400 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-blue-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Upgrade to 2 GB
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col pb-20 md:pb-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-white/85 dark:bg-slate-950/85 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 md:hidden shrink-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-purple-600 text-white flex items-center justify-center">
              <Cloud className="w-4 h-4" />
            </div>
            <span className="font-display text-base font-bold whitespace-nowrap">MyCloud</span>
          </div>

          {/* Search Input */}
          {navSection !== 'settings' && navSection !== 'network' ? (
            <div className="relative flex-1 max-w-xl">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search files and folders..."
                aria-label="Search files by name"
                className="w-full min-h-[40px] pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          ) : (
            <div className="flex-1" />
          )}

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />

            <button
              type="button"
              onClick={onToggleDarkMode}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="md:hidden min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Upload</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
          {bannerError && (
            <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
              <span>{bannerError}</span>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                aria-label="Dismiss alert"
                className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-red-100 dark:hover:bg-red-900/60 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {loadingDrive && !profile ? (
            <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
              <p className="text-sm">Synchronizing your cloud drive...</p>
            </div>
          ) : navSection === 'network' && profile ? (
            <NetworkStorageView
              folders={folders}
              onRefreshSync={reconcileNetworkStorage}
            />
          ) : navSection === 'settings' && profile ? (
            <AccountSettingsView
              profile={profile}
              devices={devices}
              currentDeviceId={deviceId}
              darkMode={darkMode}
              onToggleDarkMode={onToggleDarkMode}
              onUpdateDisplayName={handleUpdateDisplayName}
              onChangePlan={handleChangePlan}
              onRevokeDevice={handleRevokeDevice}
              onLogoutCurrent={() => signOut(auth)}
              onLogoutAllDevices={handleLogoutAllDevices}
            />
          ) : navSection === 'home' ? (
            <div className="space-y-8">
              {/* Hero Storage & Sync Overview */}
              <section className="rounded-3xl bg-gradient-to-br from-blue-600 via-indigo-600 to-purple-700 text-white p-6 sm:p-8 space-y-6">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                  <div className="space-y-2 max-w-xl">
                    <p className="text-xs font-semibold uppercase tracking-wider text-blue-100">
                      {profile?.plan === 'premium' ? '2 GB Premium Plan' : '500 MB Free Plan'}
                    </p>
                    <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
                      Welcome back, {profile?.displayName}
                    </h1>
                    <p className="text-sm text-blue-100/90">
                      Your private cloud vault is synced across{' '}
                      <span className="font-semibold text-white tabular-nums">
                        {devices.filter((d) => !d.revoked).length}
                      </span>{' '}
                      {devices.filter((d) => !d.revoked).length === 1 ? 'device' : 'devices'}.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-semibold bg-white text-slate-900 hover:bg-blue-50 transition-colors inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Upload Files</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNavSection('files');
                        setNewFolderOpen(true);
                      }}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold bg-white/15 hover:bg-white/25 text-white transition-colors inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <FolderPlus className="w-4 h-4" />
                      <span>New Folder</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNavSection('network')}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold bg-white/15 hover:bg-white/25 text-white transition-colors inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <Network className="w-4 h-4" />
                      <span>Use on Another Device</span>
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="space-y-2.5 pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-blue-100 tabular-nums">
                    <span>
                      Used: <strong className="text-white">{formatBytes(usedBytes)}</strong> ·
                      Remaining: <strong className="text-white">{formatBytes(remainingBytes)}</strong>
                    </span>
                    <span className="font-mono-tabular font-semibold text-white">
                      {formatBytes(limitBytes)} Total ({usedPercent}%)
                    </span>
                  </div>
                  <div className="w-full h-3 rounded-full bg-white/20 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-white transition-all duration-300"
                      style={{ width: `${usedPercent}%` }}
                    />
                  </div>
                </div>
              </section>

              {/* Category Breakdown */}
              <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    label: 'Photos',
                    count: categoryBreakdown.photos.count,
                    bytes: categoryBreakdown.photos.bytes,
                  },
                  {
                    label: 'Videos',
                    count: categoryBreakdown.videos.count,
                    bytes: categoryBreakdown.videos.bytes,
                  },
                  {
                    label: 'Docs & PDFs',
                    count: categoryBreakdown.docs.count,
                    bytes: categoryBreakdown.docs.bytes,
                  },
                  {
                    label: 'Audio & Archives',
                    count: categoryBreakdown.other.count,
                    bytes: categoryBreakdown.other.bytes,
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5"
                  >
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {stat.label}
                    </p>
                    <p className="font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">
                      {formatBytes(stat.bytes)}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-1">
                      {stat.count} {stat.count === 1 ? 'file' : 'files'}
                    </p>
                  </div>
                ))}
              </section>

              {/* Recently Uploaded Files */}
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                    {normalizedQuery ? 'Search Results' : 'Recently Uploaded'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setNavSection('files')}
                    className="text-sm font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                  >
                    Browse All Files
                  </button>
                </div>

                {(normalizedQuery ? displayedFiles : recentTopFiles).length === 0 ? (
                  <div className="rounded-3xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center space-y-4">
                    <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                      <HardDrive className="w-7 h-7" />
                    </div>
                    <div>
                      <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                        {normalizedQuery ? 'No matching files' : 'Your cloud drive is ready'}
                      </h3>
                      <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                        {normalizedQuery
                          ? 'Try a different filename or check My Files.'
                          : 'Drag and drop photos, videos, PDFs, ZIPs, or music here — or upload from your device.'}
                      </p>
                    </div>
                    {!normalizedQuery && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 inline-flex items-center gap-2 cursor-pointer"
                      >
                        <Upload className="w-4 h-4" />
                        <span>Upload First File</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {(normalizedQuery ? displayedFiles : recentTopFiles).map((file) => (
                      <FileGridCard
                        key={file.id}
                        file={file}
                        selected={selectedFileIds.has(file.id)}
                        onToggleSelect={() => toggleSelectFile(file.id)}
                        onPreview={() => setPreviewFile(file)}
                        onDownload={() => void handleDownloadFile(file)}
                        onRename={() => setRenameTarget({ kind: 'file', item: file })}
                        onMove={() =>
                          setMoveTarget({
                            fileIds: [file.id],
                            currentFolderId: file.folderId,
                          })
                        }
                        onShare={() => setShareFile(file)}
                        onTrash={() => void handleTrashFile(file)}
                      />
                    ))}
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* My Files / Recent / Shared / Trash View */
            <div className="space-y-5">
              {/* Section Header & Breadcrumbs */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  {navSection === 'files' ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-sm">
                      {currentFolderId && (
                        <button
                          type="button"
                          onClick={() => {
                            const current = activeFolders.find((f) => f.id === currentFolderId);
                            setCurrentFolderId(current?.parentId ?? null);
                          }}
                          aria-label="Go up one folder"
                          className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 flex items-center justify-center mr-1 cursor-pointer"
                        >
                          <ArrowLeft className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setCurrentFolderId(null)}
                        className={`font-display text-xl sm:text-2xl font-bold hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer ${
                          currentFolderId === null
                            ? 'text-slate-900 dark:text-white'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        My Files
                      </button>
                      {breadcrumbFolders.map((folder) => (
                        <React.Fragment key={folder.id}>
                          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                          <button
                            type="button"
                            onClick={() => setCurrentFolderId(folder.id)}
                            className={`font-display text-lg sm:text-xl font-bold truncate max-w-[180px] cursor-pointer ${
                              folder.id === currentFolderId
                                ? 'text-slate-900 dark:text-white'
                                : 'text-slate-500 dark:text-slate-400 hover:text-blue-600'
                            }`}
                          >
                            {folder.name}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                  ) : (
                    <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
                      {navSection === 'recent'
                        ? 'Recent Files'
                        : navSection === 'shared'
                          ? 'Shared Files'
                          : 'Trash'}
                    </h1>
                  )}
                </div>

                {/* Toolbar Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  {navSection === 'files' && (
                    <button
                      type="button"
                      onClick={() => setNewFolderOpen(true)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <FolderPlus className="w-4 h-4" />
                      <span>New Folder</span>
                    </button>
                  )}

                  {navSection === 'trash' &&
                    (displayedFiles.length > 0 || displayedFolders.length > 0) && (
                      <button
                        type="button"
                        onClick={() => void handleEmptyTrash()}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>Empty Trash</span>
                      </button>
                    )}

                  {/* Sort Controls */}
                  <div className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-1">
                    {(['date', 'name', 'size'] as SortField[]).map((field) => (
                      <button
                        key={field}
                        type="button"
                        onClick={() => {
                          if (sortField === field) {
                            setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
                          } else {
                            setSortField(field);
                            setSortDirection(field === 'name' ? 'asc' : 'desc');
                          }
                        }}
                        className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer whitespace-nowrap ${
                          sortField === field
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {field}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'))}
                      aria-label="Toggle sort order"
                      className="min-h-[32px] min-w-[32px] rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white flex items-center justify-center cursor-pointer"
                    >
                      <ArrowUpDown className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Grid / List Toggle */}
                  <div className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-1">
                    <button
                      type="button"
                      onClick={() => setViewMode('grid')}
                      aria-label="Grid view"
                      className={`min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center cursor-pointer ${
                        viewMode === 'grid'
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-500'
                      }`}
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('list')}
                      aria-label="List view"
                      className={`min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center cursor-pointer ${
                        viewMode === 'list'
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-500'
                      }`}
                    >
                      <List className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Multi-Select Bulk Action Bar */}
              {totalSelected > 0 && (
                <div className="rounded-2xl bg-gradient-to-r from-blue-600 to-purple-600 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-sm font-semibold tabular-nums">
                    <CheckSquare className="w-4 h-4" />
                    <span>{totalSelected} selected</span>
                    <button
                      type="button"
                      onClick={selectAllVisible}
                      className="text-xs underline text-blue-100 hover:text-white cursor-pointer"
                    >
                      Select all
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {navSection !== 'trash' && selectedFileIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setMoveTarget({
                            fileIds: Array.from(selectedFileIds),
                            currentFolderId,
                          })
                        }
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Move
                      </button>
                    )}

                    {navSection === 'trash' ? (
                      <button
                        type="button"
                        onClick={() => void handleBulkDeleteForever()}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-red-500 hover:bg-red-600 text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Delete Permanently
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleBulkTrash()}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white text-slate-900 hover:bg-red-50 text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Delete Selected
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={clearSelection}
                      aria-label="Clear selection"
                      className="min-h-[36px] min-w-[36px] rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {/* Empty State */}
              {displayedFolders.length === 0 && displayedFiles.length === 0 ? (
                <div className="rounded-3xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center space-y-3">
                  <div className="mx-auto w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center">
                    <Folder className="w-6 h-6" />
                  </div>
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                    {navSection === 'trash'
                      ? 'Trash is empty'
                      : navSection === 'shared'
                        ? 'No shared files yet'
                        : normalizedQuery
                          ? 'No matching items'
                          : 'This folder is empty'}
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    {navSection === 'trash'
                      ? 'Deleted files and folders stay here until you restore or permanently delete them.'
                      : navSection === 'shared'
                        ? 'Share any file from My Files to create a secure link and manage it here.'
                        : 'Upload files from your device or create a subfolder to stay organized.'}
                  </p>
                </div>
              ) : viewMode === 'grid' ? (
                <div className="space-y-6">
                  {displayedFolders.length > 0 && (
                    <div className="space-y-3">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Folders
                      </h2>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {displayedFolders.map((folder) => (
                          <FolderGridCard
                            key={folder.id}
                            folder={folder}
                            selected={selectedFolderIds.has(folder.id)}
                            onToggleSelect={() => toggleSelectFolder(folder.id)}
                            onOpen={() => {
                              setNavSection('files');
                              setCurrentFolderId(folder.id);
                            }}
                            onRename={() =>
                              setRenameTarget({ kind: 'folder', item: folder })
                            }
                            onTrash={() => void handleTrashFolder(folder)}
                            onRestore={() => void handleRestoreFolder(folder)}
                            onDeleteForever={() => void handleDeleteFolderForever(folder)}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {displayedFiles.length > 0 && (
                    <div className="space-y-3">
                      {displayedFolders.length > 0 && (
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Files
                        </h2>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {displayedFiles.map((file) => (
                          <FileGridCard
                            key={file.id}
                            file={file}
                            selected={selectedFileIds.has(file.id)}
                            onToggleSelect={() => toggleSelectFile(file.id)}
                            onPreview={() => setPreviewFile(file)}
                            onDownload={() => void handleDownloadFile(file)}
                            onRename={() => setRenameTarget({ kind: 'file', item: file })}
                            onMove={() =>
                              setMoveTarget({
                                fileIds: [file.id],
                                currentFolderId: file.folderId,
                              })
                            }
                            onShare={() => setShareFile(file)}
                            onTrash={() => void handleTrashFile(file)}
                            onRestore={() => void handleRestoreFile(file)}
                            onDeleteForever={() => void handleDeleteFileForever(file)}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                /* List Table View */
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-500 dark:text-slate-400">
                        <th className="py-3 pl-4 pr-2 w-10">
                          <button
                            type="button"
                            onClick={
                              totalSelected > 0 ? clearSelection : selectAllVisible
                            }
                            aria-label="Toggle select all"
                            className="w-6 h-6 rounded border border-slate-300 dark:border-slate-700 flex items-center justify-center cursor-pointer"
                          >
                            {totalSelected > 0 && <CheckSquare className="w-4 h-4 text-blue-600" />}
                          </button>
                        </th>
                        <th className="py-3 px-3">Name</th>
                        <th className="py-3 px-3 text-right">Size</th>
                        <th className="py-3 px-3 hidden sm:table-cell text-right">Modified</th>
                        <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                      {displayedFolders.map((folder) => (
                        <tr
                          key={folder.id}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                        >
                          <td className="py-2.5 pl-4 pr-2">
                            <input
                              type="checkbox"
                              checked={selectedFolderIds.has(folder.id)}
                              onChange={() => toggleSelectFolder(folder.id)}
                              aria-label={`Select ${folder.name}`}
                              className="w-4 h-4 rounded accent-blue-600 cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => {
                                if (!folder.isTrashed) {
                                  setNavSection('files');
                                  setCurrentFolderId(folder.id);
                                }
                              }}
                              className="flex items-center gap-2.5 font-medium text-slate-900 dark:text-slate-100 cursor-pointer"
                            >
                              <Folder className="w-4 h-4 text-blue-600 shrink-0" />
                              <span className="truncate max-w-[240px]">{folder.name}</span>
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-right text-xs text-slate-500 tabular-nums">
                            —
                          </td>
                          <td className="py-2.5 px-3 hidden sm:table-cell text-right text-xs text-slate-500 tabular-nums">
                            {formatTimestamp(folder.updatedAt)}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right">
                            <div className="inline-flex items-center gap-2 text-xs">
                              {folder.isTrashed ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleRestoreFolder(folder)}
                                    className="text-blue-600 hover:underline cursor-pointer"
                                  >
                                    Restore
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteFolderForever(folder)}
                                    className="text-red-600 hover:underline cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setRenameTarget({ kind: 'folder', item: folder })
                                    }
                                    className="text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                                  >
                                    Rename
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleTrashFolder(folder)}
                                    className="text-red-600 hover:underline cursor-pointer"
                                  >
                                    Trash
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}

                      {displayedFiles.map((file) => (
                        <tr
                          key={file.id}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                        >
                          <td className="py-2.5 pl-4 pr-2">
                            <input
                              type="checkbox"
                              checked={selectedFileIds.has(file.id)}
                              onChange={() => toggleSelectFile(file.id)}
                              aria-label={`Select ${file.name}`}
                              className="w-4 h-4 rounded accent-blue-600 cursor-pointer"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <button
                              type="button"
                              onClick={() => setPreviewFile(file)}
                              className="flex items-center gap-2.5 font-medium text-slate-900 dark:text-slate-100 cursor-pointer"
                            >
                              <span
                                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${categoryTintClass(
                                  file.category
                                )}`}
                              >
                                <CategoryIcon category={file.category} className="w-3.5 h-3.5" />
                              </span>
                              <span className="truncate max-w-[240px]">{file.name}</span>
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-right text-xs text-slate-500 font-mono-tabular">
                            {formatBytes(file.sizeBytes)}
                          </td>
                          <td className="py-2.5 px-3 hidden sm:table-cell text-right text-xs text-slate-500 tabular-nums">
                            {formatTimestamp(file.updatedAt)}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right">
                            <div className="inline-flex items-center gap-2 text-xs">
                              {file.isTrashed ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleRestoreFile(file)}
                                    className="text-blue-600 hover:underline cursor-pointer"
                                  >
                                    Restore
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteFileForever(file)}
                                    className="text-red-600 hover:underline cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleDownloadFile(file)}
                                    className="text-blue-600 hover:underline cursor-pointer"
                                  >
                                    Download
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setShareFile(file)}
                                    className="text-purple-600 dark:text-purple-400 hover:underline cursor-pointer"
                                  >
                                    {file.isShared ? 'Shared' : 'Share'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleTrashFile(file)}
                                    className="text-red-600 hover:underline cursor-pointer"
                                  >
                                    Trash
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile bottom navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-6 h-16 pb-safe"
      >
        {navItems
          .filter((item) => item.showMobile !== false)
          .map((item) => {
            const Icon = item.icon;
            const active = navSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setNavSection(item.id);
                  if (item.id !== 'files') setCurrentFolderId(null);
                }}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'text-blue-600 dark:text-blue-400 font-semibold'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="truncate max-w-full px-1">{item.mobileLabel}</span>
              </button>
            );
          })}
      </nav>

      {/* Drag & Drop Overlay */}
      {dragActive && (
        <div
          className="fixed inset-0 z-50 bg-blue-600/20 backdrop-blur-xs border-4 border-dashed border-blue-500 flex items-center justify-center p-6 pointer-events-none"
        >
          <div className="rounded-3xl bg-white dark:bg-slate-900 px-8 py-6 text-center shadow-2xl border border-slate-200 dark:border-slate-800">
            <Upload className="w-10 h-10 text-blue-600 mx-auto mb-2" />
            <p className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Drop files to upload to MyCloud Drive
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
              {formatBytes(remainingBytes)} available
            </p>
          </div>
        </div>
      )}

      {/* Upload Queue Drawer */}
      <UploadQueueDrawer
        tasks={uploadTasks}
        onCancelTask={handleCancelUpload}
        onClearFinished={() =>
          setUploadTasks((prev) =>
            prev.filter(
              (t) =>
                t.status === 'queued' || t.status === 'uploading' || t.status === 'syncing'
            )
          )
        }
      />

      {/* Modals */}
      <FilePreviewModal
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onDownload={(f) => void handleDownloadFile(f)}
        onShare={(f) => setShareFile(f)}
        onTrash={(f) => void handleTrashFile(f)}
      />

      <ShareFileModal
        file={shareFile}
        onClose={() => setShareFile(null)}
        onToggleShare={handleToggleShare}
      />

      <TextPromptModal
        open={newFolderOpen}
        title="Create New Folder"
        label="Folder Name"
        initialValue=""
        maxLength={FOLDER_NAME_MAX_LEN}
        submitLabel="Create Folder"
        onClose={() => setNewFolderOpen(false)}
        onSubmit={handleCreateFolder}
      />

      <TextPromptModal
        open={renameTarget !== null}
        title={renameTarget?.kind === 'folder' ? 'Rename Folder' : 'Rename File'}
        label="New Name"
        initialValue={renameTarget?.item.name || ''}
        maxLength={renameTarget?.kind === 'folder' ? FOLDER_NAME_MAX_LEN : FILE_NAME_MAX_LEN}
        submitLabel="Save Name"
        onClose={() => setRenameTarget(null)}
        onSubmit={handleRenameItem}
      />

      <MoveToFolderModal
        open={moveTarget !== null}
        title={`Move ${moveTarget?.fileIds.length || 0} ${
          (moveTarget?.fileIds.length || 0) === 1 ? 'file' : 'files'
        }`}
        folders={folders}
        currentFolderId={moveTarget?.currentFolderId ?? null}
        excludedFolderIds={new Set()}
        onClose={() => setMoveTarget(null)}
        onMove={handleMoveFiles}
      />

      <OfflineBanner />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MyCloudApp />
    </ErrorBoundary>
  );
}
