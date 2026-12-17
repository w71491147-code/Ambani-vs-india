import {
  Archive,
  Check,
  Download,
  Eye,
  File,
  FileText,
  Folder,
  FolderInput,
  Image as ImageIcon,
  Music,
  Pencil,
  RotateCcw,
  Share2,
  Trash2,
  Video,
} from 'lucide-react';
import { formatBytes, formatTimestamp } from '../lib/utils';
import type { FileCategory, FileItem, FolderItem } from '../types';

export function CategoryIcon({
  category,
  className = 'w-5 h-5',
}: {
  category: FileCategory;
  className?: string;
}) {
  switch (category) {
    case 'image':
      return <ImageIcon className={className} />;
    case 'video':
      return <Video className={className} />;
    case 'audio':
      return <Music className={className} />;
    case 'pdf':
    case 'document':
      return <FileText className={className} />;
    case 'archive':
      return <Archive className={className} />;
    default:
      return <File className={className} />;
  }
}

export function categoryTintClass(category: FileCategory): string {
  switch (category) {
    case 'image':
      return 'bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400';
    case 'video':
      return 'bg-purple-50 text-purple-600 dark:bg-purple-950/60 dark:text-purple-400';
    case 'audio':
      return 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400';
    case 'pdf':
      return 'bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400';
    case 'archive':
      return 'bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400';
    default:
      return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  }
}

export function FolderGridCard({
  folder,
  selected,
  onToggleSelect,
  onOpen,
  onRename,
  onTrash,
  onRestore,
  onDeleteForever,
}: {
  folder: FolderItem;
  selected: boolean;
  onToggleSelect: () => void;
  onOpen: () => void;
  onRename: () => void;
  onTrash: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
}) {
  return (
    <div
      className={`group rounded-2xl bg-white dark:bg-slate-900 border transition-colors p-4 flex flex-col justify-between gap-3 ${
        selected
          ? 'border-blue-500 ring-2 ring-blue-500/20'
          : 'border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={folder.isTrashed ? undefined : onOpen}
          className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500/15 to-purple-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
            <Folder className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {folder.name}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              Folder · {formatTimestamp(folder.updatedAt)}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={onToggleSelect}
          aria-label={`Select folder ${folder.name}`}
          className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
            selected
              ? 'bg-blue-600 border-blue-600 text-white'
              : 'border-slate-300 dark:border-slate-700 text-transparent hover:border-blue-400'
          }`}
        >
          <Check className="w-4 h-4" />
        </button>
      </div>

      <div className="flex items-center justify-end gap-1 pt-2 border-t border-slate-100 dark:border-slate-800/80">
        {folder.isTrashed ? (
          <>
            {onRestore && (
              <button
                type="button"
                onClick={onRestore}
                className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore</span>
              </button>
            )}
            {onDeleteForever && (
              <button
                type="button"
                onClick={onDeleteForever}
                className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onRename}
              aria-label={`Rename ${folder.name}`}
              className="min-h-[34px] min-w-[34px] rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onTrash}
              aria-label={`Move ${folder.name} to trash`}
              className="min-h-[34px] min-w-[34px] rounded-lg text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function FileGridCard({
  file,
  selected,
  onToggleSelect,
  onPreview,
  onDownload,
  onRename,
  onMove,
  onShare,
  onTrash,
  onRestore,
  onDeleteForever,
}: {
  file: FileItem;
  selected: boolean;
  onToggleSelect: () => void;
  onPreview: () => void;
  onDownload: () => void;
  onRename: () => void;
  onMove: () => void;
  onShare: () => void;
  onTrash: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
}) {
  return (
    <div
      className={`group rounded-2xl bg-white dark:bg-slate-900 border transition-colors p-4 flex flex-col justify-between gap-3 ${
        selected
          ? 'border-blue-500 ring-2 ring-blue-500/20'
          : 'border-slate-200 dark:border-slate-800 hover:border-blue-300 dark:hover:border-blue-700'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={onPreview}
          className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
        >
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${categoryTintClass(
              file.category
            )}`}
          >
            <CategoryIcon category={file.category} className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {file.name}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
              {formatBytes(file.sizeBytes)} · {formatTimestamp(file.updatedAt)}
              {file.isShared ? ' · Shared' : ''}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={onToggleSelect}
          aria-label={`Select file ${file.name}`}
          className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
            selected
              ? 'bg-blue-600 border-blue-600 text-white'
              : 'border-slate-300 dark:border-slate-700 text-transparent hover:border-blue-400'
          }`}
        >
          <Check className="w-4 h-4" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-1 pt-2 border-t border-slate-100 dark:border-slate-800/80">
        {file.isTrashed ? (
          <div className="flex items-center justify-end gap-1 w-full">
            {onRestore && (
              <button
                type="button"
                onClick={onRestore}
                className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore</span>
              </button>
            )}
            {onDeleteForever && (
              <button
                type="button"
                onClick={onDeleteForever}
                className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete forever</span>
              </button>
            )}
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={onPreview}
              className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={onDownload}
                aria-label={`Download ${file.name}`}
                className="min-h-[34px] min-w-[34px] rounded-lg text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 flex items-center justify-center cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onShare}
                aria-label={`Share ${file.name}`}
                className={`min-h-[34px] min-w-[34px] rounded-lg hover:bg-purple-50 dark:hover:bg-purple-950/50 flex items-center justify-center cursor-pointer ${
                  file.isShared
                    ? 'text-purple-600 dark:text-purple-400'
                    : 'text-slate-500 hover:text-purple-600 dark:hover:text-purple-400'
                }`}
              >
                <Share2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onMove}
                aria-label={`Move ${file.name}`}
                className="min-h-[34px] min-w-[34px] rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
              >
                <FolderInput className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onRename}
                aria-label={`Rename ${file.name}`}
                className="min-h-[34px] min-w-[34px] rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onTrash}
                aria-label={`Delete ${file.name}`}
                className="min-h-[34px] min-w-[34px] rounded-lg text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 flex items-center justify-center cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
