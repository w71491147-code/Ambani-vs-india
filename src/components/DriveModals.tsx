import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Folder, Link2Off, X } from 'lucide-react';
import { getPublicShareOrigin } from '../lib/api';
import { FILE_NAME_MAX_LEN, FOLDER_NAME_MAX_LEN, type FileItem, type FolderItem } from '../types';

export function TextPromptModal({
  open,
  title,
  label,
  initialValue,
  maxLength,
  submitLabel,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  label: string;
  initialValue: string;
  maxLength: number;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setError(null);
      setBusy(false);
    }
  }, [open, initialValue]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Please enter a name.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(trimmed.slice(0, maxLength));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-h-[36px] min-w-[36px] rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              {label}
            </label>
            <input
              type="text"
              autoFocus
              maxLength={maxLength}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {error && (
            <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-60 cursor-pointer"
            >
              {busy ? 'Saving...' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function ShareFileModal({
  file,
  onClose,
  onToggleShare,
}: {
  file: FileItem | null;
  onClose: () => void;
  onToggleShare: (file: FileItem, enabled: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!file) return null;

  const shareUrl =
    file.isShared && file.shareToken
      ? `${getPublicShareOrigin()}/s/${file.shareToken}`
      : '';

  const handleToggle = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onToggleShare(file, enabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update sharing settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 truncate pr-4">
            Share “{file.name}”
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="min-h-[36px] min-w-[36px] rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-400">
          {file.isShared
            ? 'Anyone with this link can view and download this specific file. Your other files stay completely private.'
            : 'This file is currently private. Create a share link to send it to another device or person.'}
        </p>

        {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

        {file.isShared && shareUrl ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono-tabular text-slate-700 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <div className="flex items-center justify-between pt-2">
              <a
                href={shareUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
              >
                <span>Open shared link</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggle(false)}
                className="min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Link2Off className="w-3.5 h-3.5" />
                <span>Revoke link</span>
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggle(true)}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-60 cursor-pointer"
          >
            {busy ? 'Creating link...' : 'Create Share Link'}
          </button>
        )}
      </div>
    </div>
  );
}

export function MoveToFolderModal({
  open,
  title,
  folders,
  currentFolderId,
  excludedFolderIds,
  onClose,
  onMove,
}: {
  open: boolean;
  title: string;
  folders: FolderItem[];
  currentFolderId: string | null;
  excludedFolderIds: Set<string>;
  onClose: () => void;
  onMove: (targetFolderId: string | null) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(currentFolderId);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSelectedId(currentFolderId);
      setBusy(false);
    }
  }, [open, currentFolderId]);

  if (!open) return null;

  const available = folders.filter((f) => !f.isTrashed && !excludedFolderIds.has(f.id));

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close move modal"
            className="min-h-[36px] min-w-[36px] rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-64 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className={`w-full px-4 py-3 text-left text-sm flex items-center gap-3 cursor-pointer transition-colors ${
              selectedId === null
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            <Folder className="w-4 h-4 shrink-0" />
            <span>My Files (Root)</span>
          </button>
          {available.map((folder) => (
            <button
              key={folder.id}
              type="button"
              onClick={() => setSelectedId(folder.id)}
              className={`w-full px-4 py-3 text-left text-sm flex items-center gap-3 cursor-pointer transition-colors ${
                selectedId === folder.id
                  ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-semibold'
                  : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
            >
              <Folder className="w-4 h-4 shrink-0" />
              <span className="truncate">{folder.name}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onMove(selectedId);
                onClose();
              } finally {
                setBusy(false);
              }
            }}
            className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 disabled:opacity-60 cursor-pointer"
          >
            {busy ? 'Moving...' : 'Move Here'}
          </button>
        </div>
      </div>
    </div>
  );
}

export { FILE_NAME_MAX_LEN, FOLDER_NAME_MAX_LEN };
