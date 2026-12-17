import React, { useState } from 'react';
import {
  Check,
  Laptop,
  LogOut,
  Moon,
  Shield,
  Smartphone,
  Sun,
  Tablet,
  User as UserIcon,
} from 'lucide-react';
import { formatBytes, formatRelativeTime } from '../lib/utils';
import {
  DISPLAY_NAME_MAX_LEN,
  FREE_LIMIT_BYTES,
  PREMIUM_LIMIT_BYTES,
  type ConnectedDevice,
  type StoragePlan,
  type UserProfile,
} from '../types';

interface AccountSettingsViewProps {
  profile: UserProfile;
  devices: ConnectedDevice[];
  currentDeviceId: string;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onUpdateDisplayName: (name: string) => Promise<void>;
  onChangePlan: (plan: StoragePlan) => Promise<void>;
  onRevokeDevice: (deviceId: string) => Promise<void>;
  onLogoutCurrent: () => Promise<void>;
  onLogoutAllDevices: () => Promise<void>;
}

export function AccountSettingsView({
  profile,
  devices,
  currentDeviceId,
  darkMode,
  onToggleDarkMode,
  onUpdateDisplayName,
  onChangePlan,
  onRevokeDevice,
  onLogoutCurrent,
  onLogoutAllDevices,
}: AccountSettingsViewProps) {
  const [nameInput, setNameInput] = useState(profile.displayName);
  const [savingName, setSavingName] = useState(false);
  const [switchingPlan, setSwitchingPlan] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const usedPercent = Math.min(
    100,
    Math.round((profile.usedBytes / Math.max(1, profile.storageLimitBytes)) * 100)
  );
  const remainingBytes = Math.max(0, profile.storageLimitBytes - profile.usedBytes);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) return;
    setSavingName(true);
    setFeedback(null);
    try {
      await onUpdateDisplayName(trimmed);
      setFeedback({ type: 'ok', text: 'Profile name updated and synced across devices.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update profile name.',
      });
    } finally {
      setSavingName(false);
    }
  };

  const handleSelectPlan = async (plan: StoragePlan) => {
    if (plan === profile.plan) return;
    setSwitchingPlan(true);
    setFeedback(null);
    try {
      await onChangePlan(plan);
      setFeedback({
        type: 'ok',
        text:
          plan === 'premium'
            ? 'Upgraded to 2 GB Premium Storage.'
            : 'Switched to 500 MB Free Storage.',
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to change storage plan.',
      });
    } finally {
      setSwitchingPlan(false);
    }
  };

  const handleRevokeAll = async () => {
    setRevokingAll(true);
    setFeedback(null);
    try {
      await onLogoutAllDevices();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to log out from all devices.',
      });
      setRevokingAll(false);
    }
  };

  const activeDevices = devices.filter((d) => !d.revoked);

  return (
    <div className="space-y-8 max-w-4xl">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
          Account and Settings
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Manage your profile, cloud storage plan, theme, and connected devices.
        </p>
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

      {/* Profile Card */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-blue-600 to-purple-600 text-white flex items-center justify-center font-display text-lg font-bold">
              {profile.displayName.charAt(0).toUpperCase()}
            </div>
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                {profile.displayName}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">{profile.email}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void onLogoutCurrent()}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>

        <form onSubmit={handleSaveName} className="flex flex-col sm:flex-row gap-3 pt-2">
          <div className="flex-1">
            <label htmlFor="profile-display-name" className="sr-only">
              Display Name
            </label>
            <div className="relative">
              <UserIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="profile-display-name"
                type="text"
                maxLength={DISPLAY_NAME_MAX_LEN}
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={savingName || nameInput.trim() === profile.displayName}
            className="min-h-[44px] px-5 py-2 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {savingName ? 'Saving...' : 'Save Name'}
          </button>
        </form>
      </section>

      {/* Storage Plans */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Cloud Storage Plan
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
              Used {formatBytes(profile.usedBytes)} of {formatBytes(profile.storageLimitBytes)} ·{' '}
              {formatBytes(remainingBytes)} remaining
            </p>
          </div>
          <span className="text-sm font-semibold font-mono-tabular text-blue-600 dark:text-blue-400">
            {usedPercent}% used
          </span>
        </div>

        <div className="w-full h-3 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 transition-all duration-300"
            style={{ width: `${usedPercent}%` }}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* 500 MB Free */}
          <div
            className={`rounded-2xl border p-5 flex flex-col justify-between gap-5 ${
              profile.plan === 'free'
                ? 'border-blue-500 bg-blue-50/40 dark:bg-blue-950/20'
                : 'border-slate-200 dark:border-slate-800'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  500 MB Free Storage
                </h3>
                {profile.plan === 'free' && (
                  <span className="text-xs font-semibold text-blue-600 dark:text-blue-400 inline-flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" /> Active
                  </span>
                )}
              </div>
              <p className="font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                500 MB
              </p>
              <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                <li>Private encrypted cloud drive</li>
                <li>Multi-device synchronization</li>
                <li>Photos, videos, PDFs, ZIPs, and audio</li>
              </ul>
            </div>

            <button
              type="button"
              disabled={profile.plan === 'free' || switchingPlan}
              onClick={() => void handleSelectPlan('free')}
              className={`w-full min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                profile.plan === 'free'
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-default'
                  : 'border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-900 dark:text-white'
              }`}
            >
              {profile.plan === 'free'
                ? 'Current Plan'
                : profile.usedBytes > FREE_LIMIT_BYTES
                  ? 'Free space to switch (< 500 MB)'
                  : 'Switch to 500 MB Free'}
            </button>
          </div>

          {/* 2 GB Premium */}
          <div
            className={`rounded-2xl border p-5 flex flex-col justify-between gap-5 ${
              profile.plan === 'premium'
                ? 'border-purple-500 bg-purple-50/40 dark:bg-purple-950/20'
                : 'border-slate-200 dark:border-slate-800'
            }`}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  2 GB Premium Storage
                </h3>
                {profile.plan === 'premium' && (
                  <span className="text-xs font-semibold text-purple-600 dark:text-purple-400 inline-flex items-center gap-1">
                    <Check className="w-3.5 h-3.5" /> Active
                  </span>
                )}
              </div>
              <p className="font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                2 GB
              </p>
              <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                <li>{formatBytes(PREMIUM_LIMIT_BYTES)} total high-speed storage</li>
                <li>Large video & archive streaming</li>
                <li>Priority cross-device sync & sharing</li>
              </ul>
            </div>

            <button
              type="button"
              disabled={profile.plan === 'premium' || switchingPlan}
              onClick={() => void handleSelectPlan('premium')}
              className={`w-full min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold transition-all cursor-pointer ${
                profile.plan === 'premium'
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-default'
                  : 'text-white bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500'
              }`}
            >
              {profile.plan === 'premium'
                ? 'Current Plan'
                : switchingPlan
                  ? 'Upgrading...'
                  : 'Upgrade to 2 GB Premium'}
            </button>
          </div>
        </div>
      </section>

      {/* Appearance */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 flex items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Appearance
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Switch between light and dark interface themes.
          </p>
        </div>

        <button
          type="button"
          onClick={onToggleDarkMode}
          className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-700 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          <span>{darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
        </button>
      </section>

      {/* Connected Devices & Multi-Device Security */}
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Connected Devices
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Devices currently signed in and synchronized with your account.
            </p>
          </div>

          <button
            type="button"
            disabled={revokingAll}
            onClick={() => void handleRevokeAll()}
            className="min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <Shield className="w-4 h-4" />
            <span>{revokingAll ? 'Signing out all...' : 'Log out from all devices'}</span>
          </button>
        </div>

        {activeDevices.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            No active device sessions found.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            {activeDevices.map((device) => {
              const isCurrent = device.id === currentDeviceId;
              const Icon =
                device.deviceType === 'mobile'
                  ? Smartphone
                  : device.deviceType === 'tablet'
                    ? Tablet
                    : Laptop;
              return (
                <div
                  key={device.id}
                  className="px-4 py-3.5 flex items-center justify-between gap-4 bg-white dark:bg-slate-900"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
                      <Icon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {device.deviceName}
                        {isCurrent ? ' (This device)' : ''}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {device.browser} · {device.os} · {formatRelativeTime(device.lastActiveAt)}
                      </p>
                    </div>
                  </div>

                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => void onRevokeDevice(device.id)}
                      className="min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
