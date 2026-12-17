import { useEffect, useState } from 'react';
import { Cloud, Download, FileText, Loader2, Moon, Sun } from 'lucide-react';
import { fetchSharedFileMeta, resolveApiUrl, type SharedFileMeta } from '../lib/api';
import { detectFileCategory, formatBytes } from '../lib/utils';

interface SharedPublicViewProps {
  shareToken: string;
  darkMode: boolean;
  onToggleDarkMode: () => void;
}

export function SharedPublicView({
  shareToken,
  darkMode,
  onToggleDarkMode,
}: SharedPublicViewProps) {
  const [meta, setMeta] = useState<SharedFileMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let canceled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchSharedFileMeta(shareToken);
        if (!canceled) setMeta(res);
      } catch (err) {
        if (!canceled) {
          setError(err instanceof Error ? err.message : 'Shared file unavailable.');
        }
      } finally {
        if (!canceled) setLoading(false);
      }
    };
    void load();
    return () => {
      canceled = true;
    };
  }, [shareToken]);

  const inlineUrl = resolveApiUrl(`/api/shared/${encodeURIComponent(shareToken)}/content`);
  const downloadUrl = resolveApiUrl(`/api/shared/${encodeURIComponent(shareToken)}/content?download=1`);
  const category = meta ? detectFileCategory(meta.mimeType, meta.name) : 'other';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="flex items-center justify-between gap-8 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <a href="/" className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-purple-600 flex items-center justify-center text-white">
            <Cloud className="w-4 h-4" />
          </div>
          <span className="font-display text-base font-bold">MyCloud Drive</span>
        </a>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label="Toggle theme"
            className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <a
            href="/"
            className="min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center whitespace-nowrap"
          >
            Open My Drive
          </a>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto p-6 flex items-center justify-center">
        {loading ? (
          <div className="flex flex-col items-center gap-3 text-slate-500">
            <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
            <p className="text-sm">Loading shared file...</p>
          </div>
        ) : error || !meta ? (
          <div className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center max-w-md w-full">
            <h1 className="font-display text-xl font-bold mb-2">Link unavailable</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">{error}</p>
            <a
              href="/"
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600"
            >
              Go to MyCloud Drive
            </a>
          </div>
        ) : (
          <div className="w-full rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="min-w-0">
                <h1 className="font-display text-lg font-bold truncate">{meta.name}</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                  {formatBytes(meta.sizeBytes)} · Shared via MyCloud Drive
                </p>
              </div>
              <a
                href={downloadUrl}
                download={meta.name}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                <span>Download</span>
              </a>
            </div>

            <div className="p-6 bg-slate-100 dark:bg-slate-950 flex items-center justify-center min-h-[340px]">
              {category === 'image' ? (
                <img
                  src={inlineUrl}
                  alt={meta.name}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[70vh] object-contain rounded-xl"
                />
              ) : category === 'video' ? (
                <video src={inlineUrl} controls playsInline className="w-full max-h-[70vh] rounded-xl bg-black" />
              ) : category === 'audio' ? (
                <audio src={inlineUrl} controls className="w-full max-w-md" />
              ) : category === 'pdf' ? (
                <iframe src={inlineUrl} title={meta.name} className="w-full h-[70vh] rounded-xl bg-white" />
              ) : (
                <div className="text-center space-y-4">
                  <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                    <FileText className="w-7 h-7" />
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    Click Download to save this file to your device.
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
