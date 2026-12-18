import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Laptop,
  Link2,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Server,
  Shield,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  createNetworkLink,
  disableWebDavAccess,
  enableWebDavAccess,
  fetchNetworkState,
  getCustomApiBaseUrl,
  getPublicShareOrigin,
  revokeNetworkLink,
  setCustomApiBaseUrl,
  testServerHealth,
} from '../lib/api';
import { auth } from '../lib/firebase';
import { formatRelativeTime } from '../lib/utils';
import type {
  FolderItem,
  NetworkLinkRecord,
  NetworkPermission,
  WebDavState,
} from '../types';

interface NetworkStorageViewProps {
  folders: FolderItem[];
  onRefreshSync: () => Promise<void>;
}

export function NetworkStorageView({ folders, onRefreshSync }: NetworkStorageViewProps) {
  const [loading, setLoading] = useState(true);
  const [webdav, setWebdav] = useState<WebDavState>({
    enabled: false,
    username: '',
    createdAt: null,
    lastUsedAt: null,
  });
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const [webdavBusy, setWebdavBusy] = useState(false);

  const [links, setLinks] = useState<NetworkLinkRecord[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [creatingLink, setCreatingLink] = useState(false);
  const [labelInput, setLabelInput] = useState('');
  const [permission, setPermission] = useState<NetworkPermission>('write');
  const [folderScope, setFolderScope] = useState<string>('all');
  const [expiryHours, setExpiryHours] = useState<string>('24');

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Server host & health state
  const [customHostInput, setCustomHostInput] = useState(() => getCustomApiBaseUrl());
  const [serverStatus, setServerStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [savingHost, setSavingHost] = useState(false);

  const publicOrigin = getPublicShareOrigin();
  const webdavEndpoint = `${publicOrigin}/webdav/`;

  const copyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      setFeedback({ type: 'err', text: 'Clipboard permission denied. Please copy manually.' });
    }
  };

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const state = await fetchNetworkState(token);
      setWebdav(state.webdav);
      setLinks(state.links);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load network storage settings.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const checkHealth = useCallback(async () => {
    setServerStatus('checking');
    try {
      const res = await testServerHealth();
      setServerStatus(res.ok ? 'online' : 'offline');
    } catch {
      setServerStatus('offline');
    }
  }, []);

  useEffect(() => {
    void loadState();
    void checkHealth();
  }, [loadState, checkHealth]);

  // Generate local QR data URLs for each active cross-device link
  useEffect(() => {
    let canceled = false;
    const generateQrs = async () => {
      const next: Record<string, string> = {};
      for (const link of links) {
        const url = `${publicOrigin}/net/${link.token}`;
        try {
          next[link.id] = await QRCode.toDataURL(url, {
            width: 180,
            margin: 1,
            color: { dark: '#0f172a', light: '#ffffff' },
          });
        } catch {
          // ignore
        }
      }
      if (!canceled) setQrMap(next);
    };
    void generateQrs();
    return () => {
      canceled = true;
    };
  }, [links, publicOrigin]);

  const handleEnableOrRotateWebDav = async () => {
    setWebdavBusy(true);
    setFeedback(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      await onRefreshSync();
      const res = await enableWebDavAccess(token);
      setWebdav({
        enabled: true,
        username: res.username,
        createdAt: res.createdAt,
        lastUsedAt: null,
      });
      setRevealedPassword(res.password);
      setFeedback({
        type: 'ok',
        text: 'WebDAV Network Drive credentials generated. Copy the password below before leaving this page.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to enable WebDAV access.',
      });
    } finally {
      setWebdavBusy(false);
    }
  };

  const handleDisableWebDav = async () => {
    setWebdavBusy(true);
    setFeedback(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      await disableWebDavAccess(token);
      setWebdav((prev) => ({ ...prev, enabled: false }));
      setRevealedPassword(null);
      setFeedback({ type: 'ok', text: 'WebDAV network drive disabled.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to disable WebDAV access.',
      });
    } finally {
      setWebdavBusy(false);
    }
  };

  const handleCreateLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingLink(true);
    setFeedback(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      await onRefreshSync();
      const hoursNum = expiryHours === 'never' ? null : Number(expiryHours);
      const created = await createNetworkLink(
        {
          label: labelInput.trim() || 'Another Device',
          permission,
          folderId: folderScope === 'all' ? null : folderScope,
          expiresInHours: hoursNum,
        },
        token
      );
      setLinks((prev) => [created, ...prev]);
      setLabelInput('');
      setFeedback({
        type: 'ok',
        text: `Device access created! Enter pair code ${created.pairCode} or scan QR on another device.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to create device access link.',
      });
    } finally {
      setCreatingLink(false);
    }
  };

  const handleRevokeLink = async (linkId: string) => {
    setFeedback(null);
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      await revokeNetworkLink(linkId, token);
      setLinks((prev) => prev.filter((l) => l.id !== linkId));
      setFeedback({ type: 'ok', text: 'Device network access revoked immediately.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to revoke device link.',
      });
    }
  };

  const handleSaveCustomHost = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingHost(true);
    setFeedback(null);
    try {
      const trimmed = customHostInput.trim();
      if (trimmed) {
        await testServerHealth(trimmed);
      }
      const saved = setCustomApiBaseUrl(trimmed);
      setCustomHostInput(saved);
      await checkHealth();
      await loadState();
      setFeedback({
        type: 'ok',
        text: saved
          ? `Connected to network storage server ${saved}`
          : 'Reset to default MyCloud Drive network server.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? `Could not connect to server: ${err.message}`
            : 'Invalid or unreachable server URL.',
      });
    } finally {
      setSavingHost(false);
    }
  };

  const activeFolders = folders.filter((f) => !f.isTrashed);

  return (
    <div className="space-y-8 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
            Network Storage &amp; Cross-Device Mount
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Access, upload, and stream your cloud drive live from any other phone, tablet, or computer.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void onRefreshSync();
            void loadState();
            void checkHealth();
          }}
          className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Sync Network Index</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-4 rounded-2xl border text-sm ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-900/70 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Active Network Server Endpoint */}
      <section className="rounded-3xl bg-gradient-to-br from-blue-600 via-indigo-600 to-purple-700 text-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
              <Server className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-lg font-bold">Live Network Storage Host</h2>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold ${
                    serverStatus === 'online'
                      ? 'bg-emerald-500/25 text-emerald-100'
                      : serverStatus === 'offline'
                        ? 'bg-red-500/30 text-red-100'
                        : 'bg-white/15 text-blue-100'
                  }`}
                >
                  <Wifi className="w-3 h-3" />
                  {serverStatus === 'online'
                    ? 'Online'
                    : serverStatus === 'offline'
                      ? 'Unreachable'
                      : 'Checking'}
                </span>
              </div>
              <p className="text-xs font-mono-tabular text-blue-100 truncate mt-0.5">
                {publicOrigin}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void copyText('origin', `${publicOrigin}/connect`)}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-white text-slate-900 hover:bg-blue-50 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            {copiedId === 'origin' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            <span>{copiedId === 'origin' ? 'Copied /connect URL' : 'Copy Connect Page URL'}</span>
          </button>
        </div>

        <form onSubmit={handleSaveCustomHost} className="pt-2 flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Globe className="w-4 h-4 text-blue-200 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="url"
              value={customHostInput}
              onChange={(e) => setCustomHostInput(e.target.value)}
              placeholder="Optional: Custom server URL (e.g. https://nas.example.com or http://192.168.1.50:3000)"
              className="w-full min-h-[42px] pl-10 pr-4 py-2 rounded-xl bg-white/12 border border-white/25 text-xs text-white placeholder:text-blue-100/70 focus:outline-none focus:ring-2 focus:ring-white/60"
            />
          </div>
          <button
            type="submit"
            disabled={savingHost}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
          >
            {savingHost ? 'Testing...' : customHostInput.trim() ? 'Connect Host' : 'Use Default'}
          </button>
        </form>
      </section>

      {/* 1. Cross-Device Quick Pair (6-digit PIN + QR + Direct Link) */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Use on Another Phone, Tablet, or PC Browser
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Generate a live QR code and 6-digit pair code so another device can upload, stream, and download without signing into your Google/Firebase account.
              </p>
            </div>
          </div>
        </div>

        <form
          onSubmit={handleCreateLink}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800"
        >
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Device / Session Label
            </label>
            <input
              type="text"
              maxLength={60}
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              placeholder="e.g. Office Laptop, Friend's Phone"
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Access Mode
            </label>
            <select
              value={permission}
              onChange={(e) => setPermission(e.target.value as NetworkPermission)}
              className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="write">Read &amp; Write (Upload + Download)</option>
              <option value="read">Read-Only (View + Download)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Scope &amp; Expiry
            </label>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={folderScope}
                onChange={(e) => setFolderScope(e.target.value)}
                aria-label="Folder scope"
                className="min-h-[40px] px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="all">All Drive</option>
                {activeFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <select
                value={expiryHours}
                onChange={(e) => setExpiryHours(e.target.value)}
                aria-label="Expiry duration"
                className="min-h-[40px] px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="1">1 Hour</option>
                <option value="24">24 Hours</option>
                <option value="168">7 Days</option>
                <option value="never">No Expiry</option>
              </select>
            </div>
          </div>

          <div className="flex items-end">
            <button
              type="submit"
              disabled={creatingLink}
              className="w-full min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-60 inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              {creatingLink ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>Create Device Link</span>
            </button>
          </div>
        </form>

        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            <span>Loading active device links...</span>
          </div>
        ) : links.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
            <QrCode className="w-8 h-8 text-slate-400 mx-auto" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No active paired device links yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Create a link above to scan a QR code or enter a 6-digit PIN from another phone or computer.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {links.map((link) => {
              const portalUrl = `${publicOrigin}/net/${link.token}`;
              const scopedFolder = link.folderId
                ? folders.find((f) => f.id === link.folderId)?.name || 'Folder'
                : 'Entire Drive';
              return (
                <div
                  key={link.id}
                  className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row gap-4 bg-slate-50/50 dark:bg-slate-800/30"
                >
                  <div className="shrink-0 flex flex-col items-center gap-1.5">
                    {qrMap[link.id] ? (
                      <img
                        src={qrMap[link.id]}
                        alt={`QR code for ${link.label}`}
                        className="w-28 h-28 rounded-xl border border-slate-200 dark:border-slate-700 bg-white p-1"
                      />
                    ) : (
                      <div className="w-28 h-28 rounded-xl bg-slate-200 dark:bg-slate-800 flex items-center justify-center">
                        <QrCode className="w-8 h-8 text-slate-400" />
                      </div>
                    )}
                    <span className="text-[11px] font-mono-tabular font-bold tracking-widest text-blue-600 dark:text-blue-400">
                      PIN: {link.pairCode.slice(0, 3)}-{link.pairCode.slice(3)}
                    </span>
                  </div>

                  <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                          {link.label}
                        </h3>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                            link.permission === 'write'
                              ? 'bg-blue-100 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {link.permission === 'write' ? 'Read & Write' : 'Read Only'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                        <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{scopedFolder}</span>
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {link.lastAccessedAt
                          ? `Last used ${formatRelativeTime(link.lastAccessedAt)}`
                          : 'Waiting for another device to connect'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void copyText(`url_${link.id}`, portalUrl)}
                        className="min-h-[34px] px-3 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedId === `url_${link.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedId === `url_${link.id}` ? 'Copied' : 'Copy Link'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void copyText(`pin_${link.id}`, link.pairCode)}
                        className="min-h-[34px] px-3 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedId === `pin_${link.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>{copiedId === `pin_${link.id}` ? 'PIN Copied' : 'Copy PIN'}</span>
                      </button>

                      <a
                        href={portalUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Open device portal in new tab"
                        className="min-h-[34px] px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 inline-flex items-center"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>

                      <button
                        type="button"
                        onClick={() => void handleRevokeLink(link.id)}
                        className="min-h-[34px] px-2.5 py-1 rounded-xl text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center gap-1 cursor-pointer ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Revoke</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Real WebDAV Network Drive (Windows / macOS / Linux / Android File Managers) */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-purple-50 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Mount as Network Drive (WebDAV)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Connect directly inside Windows File Explorer, macOS Finder, Linux, or Android file managers (Solid Explorer, CX File Explorer, FX).
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {webdav.enabled && (
              <button
                type="button"
                disabled={webdavBusy}
                onClick={() => void handleDisableWebDav()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-red-200 dark:border-red-900/70 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
              >
                Disable WebDAV
              </button>
            )}
            <button
              type="button"
              disabled={webdavBusy}
              onClick={() => void handleEnableOrRotateWebDav()}
              className="min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-60 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <KeyRound className="w-4 h-4" />
              <span>
                {webdavBusy
                  ? 'Generating...'
                  : webdav.enabled
                    ? 'Rotate Password'
                    : 'Enable Network Drive'}
              </span>
            </button>
          </div>
        </div>

        {webdav.enabled ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    WebDAV Server URL
                  </p>
                  <p className="text-xs font-mono-tabular text-slate-900 dark:text-slate-100 truncate mt-0.5">
                    {webdavEndpoint}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('wd_url', webdavEndpoint)}
                  className="min-h-[34px] px-3 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer shrink-0 inline-flex items-center gap-1"
                >
                  {copiedId === 'wd_url' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>Copy</span>
                </button>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Username
                  </p>
                  <p className="text-xs font-mono-tabular text-slate-900 dark:text-slate-100 truncate mt-0.5">
                    {webdav.username}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('wd_user', webdav.username)}
                  className="min-h-[34px] px-3 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium cursor-pointer shrink-0 inline-flex items-center gap-1"
                >
                  {copiedId === 'wd_user' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>Copy</span>
                </button>
              </div>
            </div>

            {revealedPassword ? (
              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/70 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <Shield className="w-4 h-4" />
                    One-Time Network Drive Password (save this now)
                  </p>
                  <p className="text-sm font-mono-tabular font-bold text-slate-900 dark:text-white mt-1 select-all">
                    {revealedPassword}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('wd_pass', revealedPassword)}
                  className="min-h-[38px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedId === 'wd_pass' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedId === 'wd_pass' ? 'Password Copied' : 'Copy Password'}</span>
                </button>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                WebDAV is active for <strong>{webdav.username}</strong>. If you forgot your password, click <strong>Rotate Password</strong> above to generate a new one.
              </p>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1 text-xs text-slate-600 dark:text-slate-400">
              <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Laptop className="w-3.5 h-3.5 text-blue-600" /> Windows PC
                </p>
                <p>File Explorer → Map network drive → Connect to a Web site → paste WebDAV URL &amp; credentials.</p>
              </div>
              <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Laptop className="w-3.5 h-3.5 text-purple-600" /> macOS Finder
                </p>
                <p>Finder → Go → Connect to Server (⌘K) → paste WebDAV URL → enter Username &amp; Password.</p>
              </div>
              <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-emerald-600" /> Android File Manager
                </p>
                <p>Solid / CX / FX File Explorer → Add Cloud/Network → WebDAV (HTTPS) → paste URL &amp; login.</p>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Click <strong>Enable Network Drive</strong> to create a private WebDAV username &amp; password so any computer or file manager can mount your MyCloud Drive storage directly over HTTPS.
          </p>
        )}
      </section>
    </div>
  );
}
