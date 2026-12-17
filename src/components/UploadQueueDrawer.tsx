import { CheckCircle2, ChevronDown, ChevronUp, Loader2, X, XCircle } from 'lucide-react';
import { useState } from 'react';
import { formatBytes } from '../lib/utils';
import type { UploadTask } from '../types';

interface UploadQueueDrawerProps {
  tasks: UploadTask[];
  onCancelTask: (taskId: string) => void;
  onClearFinished: () => void;
}

export function UploadQueueDrawer({
  tasks,
  onCancelTask,
  onClearFinished,
}: UploadQueueDrawerProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (tasks.length === 0) return null;

  const activeCount = tasks.filter(
    (t) => t.status === 'queued' || t.status === 'uploading' || t.status === 'syncing'
  ).length;
  const hasFinished = tasks.some(
    (t) => t.status === 'completed' || t.status === 'canceled' || t.status === 'error'
  );

  return (
    <div className="fixed bottom-20 md:bottom-6 right-4 left-4 md:left-auto md:w-96 z-40 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            {activeCount > 0
              ? `Uploading ${activeCount} ${activeCount === 1 ? 'file' : 'files'}`
              : 'Upload queue'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {tasks.length} {tasks.length === 1 ? 'item' : 'items'}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {hasFinished && (
            <button
              type="button"
              onClick={onClearFinished}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer whitespace-nowrap"
            >
              Clear done
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapsed ? 'Expand upload queue' : 'Collapse upload queue'}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer"
          >
            {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {tasks.map((task) => {
            const isActive =
              task.status === 'queued' || task.status === 'uploading' || task.status === 'syncing';
            return (
              <div key={task.id} className="px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {task.fileName}
                    </p>
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      <span>{formatBytes(task.sizeBytes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {task.status === 'uploading'
                          ? `Uploading ${task.progress}%`
                          : task.status === 'syncing'
                            ? 'Syncing across devices...'
                            : task.status === 'queued'
                              ? 'Queued'
                              : task.status === 'completed'
                                ? 'Uploaded'
                                : task.status === 'canceled'
                                  ? 'Canceled'
                                  : task.errorMessage || 'Failed'}
                      </span>
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center">
                    {isActive ? (
                      <button
                        type="button"
                        onClick={() => onCancelTask(task.id)}
                        aria-label={`Cancel upload for ${task.fileName}`}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>Cancel</span>
                      </button>
                    ) : task.status === 'completed' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    ) : task.status === 'error' ? (
                      <XCircle className="w-4 h-4 text-red-600 dark:text-red-400" />
                    ) : (
                      <Loader2 className="w-4 h-4 text-slate-400" />
                    )}
                  </div>
                </div>

                {isActive && (
                  <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-blue-600 to-purple-600 transition-all duration-150"
                      style={{ width: `${Math.max(4, task.progress)}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
