import { useEffect, useState } from 'react';
import { Download, FileText, Loader2, Share2, Trash2, X } from 'lucide-react';
import { issueMediaTicket } from '../lib/api';
import { auth } from '../lib/firebase';
import { formatBytes, formatTimestamp } from '../lib/utils';
import type { FileItem } from '../types';

interface FilePreviewModalProps {
  file: FileItem | null;
  onClose: () => void;
  onDownload: (file: FileItem) => void;
  onShare: (file: FileItem) => void;
  onTrash: (file: FileItem) => void;
}

export function FilePreviewModal({
  file,
  onClose,
  onDownload,
  onShare,
  onTrash,
}: FilePreviewModalProps) {
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) {
      setMediaUrl(null);
      setError(null);
      return;
    }

    let canceled = false;
    const load = async () => {
      const canInlinePreview =
        file.category === 'image' ||
        file.category === 'video' ||
        file.category === 'audio' ||
        file.category === 'pdf';
      if (!canInlinePreview) {
        setMediaUrl(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const token = await auth.currentUser?.getIdToken();
        if (!token) throw new Error('Please sign in again to preview this file.');
        const { url } = await issueMediaTicket(file.id, 'inline', token);
        if (!canceled) {
          setMediaUrl(url);
        }
      } catch (err) {
        if (!canceled) {
          setError(err instanceof Error ? err.message : 'Unable to load preview.');
        }
      } finally {
        if (!canceled) setLoading(false);
      }
    };

    void load();
    return () => {
      canceled = true;
    };
  }, [file]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (!file) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${file.name}`}
    >
      <div className="w-full max-w-5xl max-h-[92vh] rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="font-display text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100 truncate">
              {file.name}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
              {formatBytes(file.sizeBytes)} · {formatTimestamp(file.updatedAt)} · {file.mimeType}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onDownload(file)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Download</span>
            </button>
            {!file.isTrashed && (
              <>
                <button
                  type="button"
                  onClick={() => onShare(file)}
                  aria-label="Share file"
                  className="min-h-[40px] min-w-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                  <span className="hidden sm:inline">Share</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onTrash(file);
                    onClose();
                  }}
                  aria-label="Move file to trash"
                  className="min-h-[40px] min-w-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center justify-center cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              className="min-h-[40px] min-w-[40px] rounded-xl text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Viewport */}
        <div className="flex-1 min-h-[320px] bg-slate-100 dark:bg-slate-950 flex items-center justify-center p-4 overflow-auto">
          {loading ? (
            <div className="flex flex-col items-center gap-3 text-slate-500 dark:text-slate-400">
              <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
              <p className="text-sm">Loading secure preview...</p>
            </div>
          ) : error ? (
            <div className="text-center max-w-sm">
              <p className="text-sm text-red-600 dark:text-red-400 mb-4">{error}</p>
              <button
                type="button"
                onClick={() => onDownload(file)}
                className="px-4 py-2 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 cursor-pointer"
              >
                Download File Instead
              </button>
            </div>
          ) : file.category === 'image' && mediaUrl ? (
            <img
              src={mediaUrl}
              alt={file.name}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[72vh] object-contain rounded-xl"
            />
          ) : file.category === 'video' && mediaUrl ? (
            <video
              src={mediaUrl}
              controls
              playsInline
              className="w-full max-h-[72vh] rounded-xl bg-black"
            />
          ) : file.category === 'audio' && mediaUrl ? (
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center space-y-5">
              <div className="mx-auto w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-600 to-purple-600 text-white flex items-center justify-center">
                <FileText className="w-8 h-8" />
              </div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {file.name}
              </p>
              <audio src={mediaUrl} controls className="w-full" />
            </div>
          ) : file.category === 'pdf' && mediaUrl ? (
            <iframe
              src={mediaUrl}
              title={file.name}
              className="w-full h-[72vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-white"
            />
          ) : (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center max-w-md space-y-4">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <FileText className="w-7 h-7" />
              </div>
              <div>
                <p className="text-base font-semibold text-slate-900 dark:text-slate-100 break-words">
                  {file.name}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  {formatBytes(file.sizeBytes)} · Ready to download on any device
                </p>
              </div>
              <button
                type="button"
                onClick={() => onDownload(file)}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>Download File</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
