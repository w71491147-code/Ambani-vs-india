import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Cloud,
  Download,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  KeyRound,
  Loader2,
  Moon,
  RefreshCw,
  Search,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import {
  createPortalFolder,
  exchangePairCode,
  fetchPortalBrowse,
  getPortalFileContentUrl,
  uploadPortalFileWithProgress,
} from '../lib/api';
import { detectFileCategory, formatBytes, generateSafeId } from '../lib/utils';
import type {
  NetworkPortalBrowseResponse,
  PortalFile,
  PortalFolder,
  UploadTask,
} from '../types';
import { CategoryIcon, categoryTintClass } from './FileCardAndRow';
import { UploadQueueDrawer } from './UploadQueueDrawer';

interface NetworkPortalViewProps {
  initialToken: string | null;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onOpenPortalToken: (token: string) => void;
  onBackToSignIn: () => void;
}

export function NetworkPortalView({
  initialToken,
  darkMode,
  onToggleDarkMode,
  onOpenPortalToken,
  onBackToSignIn,
}: NetworkPortalViewProps) {
  const [token, setToken] = useState<string | null>(initialToken);
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  const [data, setData] = useState<NetworkPortalBrowseResponse | null>(null);
  const [loading, setLoading] = useState(Boolean(initialToken));
  const [error, setError] = useState<string | null>(null);

  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [previewFile, setPreviewFile] = useState<PortalFile | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setToken(initialToken);
  }, [initialToken]);

  const loadBrowse = useCallback(async () => {
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetchPortalBrowse(token);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to network drive.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadBrowse();
  }, [loadBrowse]);

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pairCodeInput.replace(/\D/g, '');
    if (cleaned.length !== 6) {
      setPairError('Enter the 6-digit pair code shown on the host device.');
      return;
    }
    setPairing(true);
    setPairError(null);
    try {
      const res = await exchangePairCode(cleaned);
      setToken(res.token);
      onOpenPortalToken(res.token);
    } catch (err) {
      setPairError(err instanceof Error ? err.message : 'Invalid pair code.');
    } finally {
      setPairing(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !newFolderName.trim()) return;
    setCreatingFolder(true);
    setActionError(null);
    try {
      await createPortalFolder(token, newFolderName.trim(), currentFolderId);
      setNewFolderName('');
      setNewFolderOpen(false);
      await loadBrowse();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!token || !data || data.permission !== 'write') return;
    const selected = Array.from(fileList);
    if (selected.length === 0) return;

    setActionError(null);
    let remaining = data.remainingBytes;

    for (const file of selected) {
      const taskId = generateSafeId('nupl');
      if (file.size > remaining) {
        setUploadTasks((prev) => [
          {
            id: taskId,
            fileId: taskId,
            fileName: file.name,
            sizeBytes: file.size,
            folderId: currentFolderId,
            progress: 0,
            status: 'error',
            errorMessage: `Exceeds host storage limit (${formatBytes(remaining)} left).`,
          },
          ...prev,
        ]);
        setActionError(`Not enough storage space left on host for "${file.name}".`);
        continue;
      }
      remaining -= file.size;

      const { promise, cancel } = uploadPortalFileWithProgress({
        token,
        file,
        folderId: currentFolderId,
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
          fileId: taskId,
          fileName: file.name,
          sizeBytes: file.size,
          folderId: currentFolderId,
          progress: 1,
          status: 'uploading',
          abortFn: cancel,
        },
        ...prev,
      ]);

      try {
        await promise;
        setUploadTasks((prev) =>
          prev.map((t) =>
            t.id === taskId ? { ...t, progress: 100, status: 'completed', abortFn: undefined } : t
          )
        );
        await loadBrowse();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload failed.';
        setUploadTasks((prev) =>
          prev.map((t) =>
            t.id === taskId
              ? {
                  ...t,
                  status: msg === 'UPLOAD_CANCELED' ? 'canceled' : 'error',
                  errorMessage: msg === 'UPLOAD_CANCELED' ? undefined : msg,
                  abortFn: undefined,
                }
              : t
          )
        );
        if (msg !== 'UPLOAD_CANCELED') setActionError(msg);
      }
    }
  };

  const breadcrumbs = useMemo(() => {
    if (!data) return [];
    const chain: PortalFolder[] = [];
    let cursor = currentFolderId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const found = data.folders.find((f) => f.id === cursor);
      if (!found) break;
      chain.unshift(found);
      cursor = found.parentId;
    }
    return chain;
  }, [data, currentFolderId]);

  const q = searchQuery.trim().toLowerCase();
  const visibleFolders = useMemo(() => {
    if (!data) return [];
    return data.folders
      .filter((f) => (q ? f.name.toLowerCase().includes(q) : f.parentId === currentFolderId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data, q, currentFolderId]);

  const visibleFiles = useMemo(() => {
    if (!data) return [];
    return data.files
      .filter((f) => (q ? f.name.toLowerCase().includes(q) : f.folderId === currentFolderId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [data, q, currentFolderId]);

  // Step 1: Pair Code Entry screen if no token
  if (!token) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <button
            type="button"
            onClick={onBackToSignIn}
            className="flex items-center gap-2.5 cursor-pointer"
          >
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-purple-600 flex items-center justify-center text-white">
              <Cloud className="w-4 h-4" />
            </div>
            <span className="font-display text-base font-bold">MyCloud Drive</span>
          </button>

          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label="Toggle theme"
            className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 space-y-6 shadow-xl shadow-slate-200/40 dark:shadow-none">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-600 to-purple-600 text-white flex items-center justify-center">
              <KeyRound className="w-6 h-6" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-bold">Connect to Network Drive</h1>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                Enter the 6-digit pair code from another device&apos;s <strong>Network Storage</strong> tab to open its files immediately.
              </p>
            </div>

            {pairError && (
              <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-xs text-red-700 dark:text-red-300">
                {pairError}
              </div>
            )}

            <form onSubmit={handlePairSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                  6-Digit Pair Code
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={7}
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value)}
                  placeholder="482915"
                  className="w-full min-h-[52px] px-4 py-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-center text-2xl font-mono-tabular font-bold tracking-[0.25em] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <button
                type="submit"
                disabled={pairing}
                className="w-full min-h-[46px] px-5 py-3 rounded-2xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-60 cursor-pointer"
              >
                {pairing ? 'Connecting...' : 'Open Network Drive'}
              </button>
            </form>

            <button
              type="button"
              onClick={onBackToSignIn}
              className="w-full text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              Back to MyCloud Sign In
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) {
            void handleUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      <header className="sticky top-0 z-30 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-purple-600 flex items-center justify-center text-white shrink-0">
            <HardDrive className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="font-display text-sm sm:text-base font-bold truncate">
              {data ? `${data.ownerName}'s Network Drive` : 'Network Drive'}
            </p>
            {data && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {data.label} · {data.permission === 'write' ? 'Read & Write' : 'Read Only'}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadBrowse()}
            aria-label="Refresh files"
            className="min-h-[38px] min-w-[38px] rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label="Toggle theme"
            className="min-h-[38px] min-w-[38px] rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {data?.permission === 'write' && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Upload</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 space-y-6">
        {loading && !data ? (
          <div className="py-24 flex flex-col items-center gap-3 text-slate-500">
            <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
            <p className="text-sm">Connecting to network storage...</p>
          </div>
        ) : error || !data ? (
          <div className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center max-w-md mx-auto mt-12 space-y-4">
            <h1 className="font-display text-xl font-bold">Connection Unavailable</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {error || 'This network link may have expired or been revoked.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setToken(null);
                setError(null);
              }}
              className="min-h-[42px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 cursor-pointer"
            >
              Enter Another Pair Code
            </button>
          </div>
        ) : (
          <>
            {actionError && (
              <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
                <span>{actionError}</span>
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="p-1 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Quota Summary Strip */}
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                Storage Used:{' '}
                <strong className="text-slate-900 dark:text-white">
                  {formatBytes(data.usedBytes)}
                </strong>{' '}
                of {formatBytes(data.storageLimitBytes)} ·{' '}
                <strong className="text-blue-600 dark:text-blue-400">
                  {formatBytes(data.remainingBytes)} free
                </strong>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search network drive..."
                    className="w-full min-h-[38px] pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                {data.permission === 'write' && (
                  <button
                    type="button"
                    onClick={() => setNewFolderOpen(true)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <FolderPlus className="w-4 h-4" />
                    <span>New Folder</span>
                  </button>
                )}
              </div>
            </div>

            {/* Breadcrumbs */}
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              {currentFolderId && (
                <button
                  type="button"
                  onClick={() => {
                    const current = data.folders.find((f) => f.id === currentFolderId);
                    setCurrentFolderId(current?.parentId ?? null);
                  }}
                  className="min-h-[34px] min-w-[34px] rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setCurrentFolderId(null)}
                className={`font-display text-lg font-bold cursor-pointer ${
                  currentFolderId === null ? 'text-slate-900 dark:text-white' : 'text-slate-500'
                }`}
              >
                {data.rootFolderName}
              </button>
              {breadcrumbs.map((folder) => (
                <React.Fragment key={folder.id}>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => setCurrentFolderId(folder.id)}
                    className={`font-display text-base font-bold cursor-pointer ${
                      folder.id === currentFolderId
                        ? 'text-slate-900 dark:text-white'
                        : 'text-slate-500'
                    }`}
                  >
                    {folder.name}
                  </button>
                </React.Fragment>
              ))}
            </div>

            {/* Folders */}
            {visibleFolders.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {visibleFolders.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setCurrentFolderId(folder.id);
                    }}
                    className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex items-center gap-3 hover:border-blue-400 dark:hover:border-blue-600 transition-colors text-left cursor-pointer"
                  >
                    <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                      <Folder className="w-5 h-5" />
                    </div>
                    <span className="font-semibold text-sm truncate">{folder.name}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Files */}
            {visibleFolders.length === 0 && visibleFiles.length === 0 ? (
              <div className="rounded-3xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center space-y-3">
                <Folder className="w-10 h-10 text-slate-400 mx-auto" />
                <p className="font-display text-base font-semibold">This network folder is empty</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {data.permission === 'write'
                    ? 'Upload files from this device to transfer them directly to the host drive.'
                    : 'No files are stored in this folder yet.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {visibleFiles.map((file) => {
                  const category = detectFileCategory(file.mimeType, file.name);
                  const downloadHref = getPortalFileContentUrl(file.id, token, true);
                  return (
                    <div
                      key={file.id}
                      className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex flex-col justify-between gap-4"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewFile(file)}
                        className="flex items-start gap-3 text-left cursor-pointer"
                      >
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${categoryTintClass(
                            category
                          )}`}
                        >
                          <CategoryIcon category={category} className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {file.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                            {formatBytes(file.sizeBytes)}
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => setPreviewFile(file)}
                          className="min-h-[34px] px-3 py-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Preview</span>
                        </button>
                        <a
                          href={downloadHref}
                          download={file.name}
                          className="min-h-[34px] px-3 py-1 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download</span>
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      {/* New Folder Dialog */}
      {newFolderOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">New Network Folder</h2>
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateFolder} className="space-y-4">
              <input
                type="text"
                autoFocus
                maxLength={128}
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Folder name"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewFolderOpen(false)}
                  className="min-h-[40px] px-4 py-2 rounded-xl text-sm text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingFolder || !newFolderName.trim()}
                  className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 disabled:opacity-60 cursor-pointer"
                >
                  {creatingFolder ? 'Creating...' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewFile && token && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-4xl rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold truncate">{previewFile.name}</h2>
                <p className="text-xs text-slate-500 tabular-nums">{formatBytes(previewFile.sizeBytes)}</p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={getPortalFileContentUrl(previewFile.id, token, true)}
                  download={previewFile.name}
                  className="min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  <span>Download</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="min-h-[38px] min-w-[38px] rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-6 bg-slate-100 dark:bg-slate-950 flex items-center justify-center min-h-[340px]">
              {(() => {
                const cat = detectFileCategory(previewFile.mimeType, previewFile.name);
                const inlineHref = getPortalFileContentUrl(previewFile.id, token, false);
                if (cat === 'image') {
                  return (
                    <img
                      src={inlineHref}
                      alt={previewFile.name}
                      className="max-w-full max-h-[70vh] object-contain rounded-xl"
                    />
                  );
                }
                if (cat === 'video') {
                  return (
                    <video
                      src={inlineHref}
                      controls
                      playsInline
                      className="w-full max-h-[70vh] rounded-xl bg-black"
                    />
                  );
                }
                if (cat === 'audio') {
                  return <audio src={inlineHref} controls className="w-full max-w-md" />;
                }
                if (cat === 'pdf') {
                  return (
                    <iframe
                      src={inlineHref}
                      title={previewFile.name}
                      className="w-full h-[70vh] rounded-xl bg-white"
                    />
                  );
                }
                return (
                  <div className="text-center space-y-3">
                    <FileText className="w-10 h-10 text-blue-600 mx-auto" />
                    <p className="text-sm text-slate-600 dark:text-slate-400">
                      Click Download to save this file to your device.
                    </p>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      <UploadQueueDrawer
        tasks={uploadTasks}
        onCancelTask={(taskId) => {
          setUploadTasks((prev) => {
            const found = prev.find((t) => t.id === taskId);
            found?.abortFn?.();
            return prev.map((t) =>
              t.id === taskId ? { ...t, status: 'canceled', abortFn: undefined } : t
            );
          });
        }}
        onClearFinished={() =>
          setUploadTasks((prev) =>
            prev.filter((t) => t.status === 'uploading' || t.status === 'queued')
          )
        }
      />
    </div>
  );
}
