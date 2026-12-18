import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Cpu,
  Database,
  LogIn,
  LogOut,
  Mic,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import type {
  AuthUserDTO,
  GroqModelUsageDTO,
  GroqUsageSummaryDTO,
  SystemCapabilities,
} from '../types/session';
import { parseJsonSafe } from '../lib/api';

interface SettingsViewProps {
  user: AuthUserDTO | null;
  capabilities: SystemCapabilities | null;
  onOpenAuthModal: (mode: 'login' | 'register') => void;
  onLogout: () => Promise<void>;
  onShowToast: (toast: {
    title: string;
    description?: string;
    variant?: 'success' | 'info';
  }) => void;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US').format(Math.max(0, Math.round(value)));
}

function formatAudioDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0s';
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  return `${mins}m ${remSec}s`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function computeMeterRatio(used?: number, limit?: number): number {
  if (!limit || limit <= 0 || used === undefined) return 0;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

function meterBarColor(pct: number): string {
  if (pct >= 85) return 'bg-[#DC2626]';
  if (pct >= 65) return 'bg-[#D97706]';
  return 'bg-[#1D4ED8]';
}

const ROLE_DESCRIPTIONS: Record<GroqModelUsageDTO['role'], string> = {
  complex:
    'Powers Minutes of Meeting, chronological timelines, custom styled Word/Excel/PDF filling, and deep explanations.',
  summary:
    'Powers video & lecture summaries, Quick Listen 1-3 line replies, transcript Q&A, and template structure extraction.',
  stt: 'Sole active Speech-to-Text model for live audio streaming, uploaded media files, and Quick Listen capture.',
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  capabilities,
  onOpenAuthModal,
  onLogout,
  onShowToast,
}) => {
  const [usage, setUsage] = useState<GroqUsageSummaryDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadUsage = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setError(null);
    try {
      const res = await fetch('/api/settings/usage', { credentials: 'include' });
      const data = await parseJsonSafe<GroqUsageSummaryDTO & { error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Could not load Groq usage telemetry.');
      }
      setUsage(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadUsage(false);
  }, [loadUsage]);

  const handleResetCounters = async () => {
    setResetting(true);
    try {
      const res = await fetch('/api/settings/usage/reset', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await parseJsonSafe<GroqUsageSummaryDTO & { error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'Could not reset counters.');
      }
      setUsage(data);
      onShowToast({
        title: 'Usage counters reset',
        description: 'Recorded model request, token, and audio usage totals were cleared.',
        variant: 'info',
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setResetting(false);
    }
  };

  const handleSignOutClick = async () => {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const roleIcon = (role: GroqModelUsageDTO['role']) => {
    if (role === 'complex') return <Sparkles className="w-4 h-4 text-[#1D4ED8]" />;
    if (role === 'summary') return <Cpu className="w-4 h-4 text-[#0F172A]" />;
    return <Mic className="w-4 h-4 text-[#16A34A]" />;
  };

  const totalRequestsAll = (usage?.models || []).reduce(
    (sum, m) => sum + (m.requestsCount || 0),
    0
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E8F0] pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Settings</h1>
          <p className="text-xs sm:text-sm text-[#475569]">
            Groq AI model usage meters and account authentication settings
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => loadUsage(true)}
            className="px-4 py-2 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing...' : 'Refresh Meters'}
          </button>

          <button
            type="button"
            disabled={resetting || totalRequestsAll === 0}
            onClick={handleResetCounters}
            className="px-4 py-2 text-xs font-medium bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#DC2626] hover:border-[#FECACA] rounded-full transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {resetting ? 'Resetting...' : 'Reset Counters'}
          </button>
        </div>
      </div>

      {/* Section 1: User Account & Authentication */}
      <section aria-labelledby="account-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 id="account-heading" className="text-base font-semibold text-[#0F172A]">
              Account &amp; Authentication
            </h2>
            <p className="text-xs text-[#475569]">
              User details and login sessions are stored in the Node backend and{' '}
              {capabilities?.mongoConnected ? 'MongoDB' : 'local database fallback'}.
            </p>
          </div>
          <div className="text-xs text-[#475569] flex items-center gap-2 shrink-0">
            <Database className="w-3.5 h-3.5 text-[#64748B]" />
            <span>{capabilities?.mongoConnected ? 'MongoDB Connected' : 'Local Store Active'}</span>
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-[24px] p-5 sm:p-6">
          {user ? (
            <div className="flex flex-wrap items-center justify-between gap-5">
              <div className="flex items-center gap-4 min-w-0">
                {user.avatarUrl ? (
                  <img
                    src={user.avatarUrl}
                    alt={user.name}
                    referrerPolicy="no-referrer"
                    className="w-12 h-12 rounded-full object-cover border border-[#E2E8F0] shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-[#0F172A] text-white font-semibold text-sm flex items-center justify-center shrink-0">
                    {user.name.slice(0, 2).toUpperCase()}
                  </div>
                )}

                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-semibold text-[#0F172A] truncate">
                    {user.name}
                  </div>
                  <div className="text-xs text-[#475569] flex flex-wrap items-center gap-2">
                    <span className="truncate">{user.email}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {user.authProvider === 'google'
                        ? 'Google Sign-In'
                        : user.authProvider === 'both'
                          ? 'Google + Email'
                          : 'Email & Password'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      Last login {new Date(user.lastLoginAt).toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={loggingOut}
                onClick={handleSignOutClick}
                className="px-4 py-2 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] hover:bg-[#FEF2F2] hover:text-[#DC2626] hover:border-[#FECACA] rounded-full transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                {loggingOut ? 'Signing Out...' : 'Sign Out'}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 max-w-xl">
                <div className="text-sm font-semibold text-[#0F172A]">
                  Sign in with Google or Email
                </div>
                <p className="text-xs text-[#475569] leading-relaxed">
                  Create an account or sign in with Google to save your sessions under your profile
                  in MongoDB and Node storage.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('login')}
                  className="px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-full hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuthModal('register')}
                  className="px-4 py-2 text-xs font-medium bg-white border border-[#E2E8F0] text-[#0F172A] rounded-full hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Create Account
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Groq Model Usage Meters */}
      <section aria-labelledby="groq-usage-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="groq-usage-heading" className="text-base font-semibold text-[#0F172A]">
              Groq Model Usage Meters
            </h2>
            <p className="text-xs text-[#475569]">
              Live usage and Groq rate-limit window telemetry for Complex, Normal, and STT models
            </p>
          </div>
          {usage && (
            <div className="text-xs text-[#64748B] flex items-center gap-2">
              <Activity className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span>{usage.groqConfigured ? 'Groq API Active' : 'Unavailable'}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Updated {new Date(usage.updatedAt).toLocaleTimeString()}
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] px-4 py-3 text-xs text-[#991B1B]">
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 animate-pulse">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-72 bg-white border border-[#E2E8F0] rounded-[24px] p-5"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {(usage?.models || []).map((model) => {
              const rl = model.rateLimit || {};
              const reqUsed =
                rl.limitRequests !== undefined && rl.remainingRequests !== undefined
                  ? Math.max(0, rl.limitRequests - rl.remainingRequests)
                  : undefined;
              const reqPct =
                rl.limitRequests && reqUsed !== undefined
                  ? computeMeterRatio(reqUsed, rl.limitRequests)
                  : Math.min(100, model.requestsCount > 0 ? Math.max(8, model.requestsCount * 4) : 0);

              const tokUsed =
                rl.limitTokens !== undefined && rl.remainingTokens !== undefined
                  ? Math.max(0, rl.limitTokens - rl.remainingTokens)
                  : undefined;
              const tokPct =
                rl.limitTokens && tokUsed !== undefined
                  ? computeMeterRatio(tokUsed, rl.limitTokens)
                  : Math.min(
                      100,
                      model.totalTokens > 0
                        ? Math.max(8, Math.round((model.totalTokens / 100000) * 100))
                        : 0
                    );

              const audioUsed =
                rl.limitAudioSeconds !== undefined && rl.remainingAudioSeconds !== undefined
                  ? Math.max(0, rl.limitAudioSeconds - rl.remainingAudioSeconds)
                  : undefined;
              const audioPct =
                rl.limitAudioSeconds && audioUsed !== undefined
                  ? computeMeterRatio(audioUsed, rl.limitAudioSeconds)
                  : Math.min(
                      100,
                      model.audioSeconds > 0
                        ? Math.max(8, Math.round((model.audioSeconds / 7200) * 100))
                        : 0
                    );

              return (
                <article
                  key={model.role}
                  className="bg-white border border-[#E2E8F0] rounded-[24px] p-5 flex flex-col justify-between space-y-5"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2">
                          {roleIcon(model.role)}
                          <h3 className="text-sm font-semibold text-[#0F172A] truncate">
                            {model.label}
                          </h3>
                        </div>
                        <div className="text-xs font-mono text-[#1D4ED8] truncate">
                          {model.modelId}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-[#475569] shrink-0">
                        {formatNumber(model.requestsCount)} req
                      </span>
                    </div>

                    <p className="text-xs text-[#64748B] leading-relaxed">
                      {ROLE_DESCRIPTIONS[model.role]}
                    </p>
                  </div>

                  {/* Usage Meters */}
                  <div className="space-y-4 pt-2 border-t border-[#F1F5F9]">
                    {/* Meter 1: Requests / Window Quota */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-[#334155]">
                          {rl.limitRequests ? 'Request Rate Quota' : 'Recorded Requests'}
                        </span>
                        <span className="font-mono tabular-nums text-[#0F172A]">
                          {rl.limitRequests && rl.remainingRequests !== undefined
                            ? `${formatNumber(rl.remainingRequests)} / ${formatNumber(rl.limitRequests)} left`
                            : `${formatNumber(model.successCount)} ok · ${formatNumber(model.errorCount)} err`}
                        </span>
                      </div>
                      <div className="h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-[width] duration-300 ${meterBarColor(reqPct)}`}
                          style={{ width: `${reqPct}%` }}
                        />
                      </div>
                      {rl.resetRequests && (
                        <div className="text-[11px] text-[#64748B] tabular-nums">
                          Window resets in {rl.resetRequests}
                          {model.rateLimitCount > 0 ? ` · ${model.rateLimitCount} rate-limited` : ''}
                        </div>
                      )}
                    </div>

                    {/* Meter 2: Tokens (LLM) OR Audio Duration (STT) */}
                    {model.role === 'stt' ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[#334155]">
                            {rl.limitAudioSeconds
                              ? 'Audio Quota Window'
                              : 'Transcribed Audio Time'}
                          </span>
                          <span className="font-mono tabular-nums text-[#0F172A]">
                            {rl.limitAudioSeconds && rl.remainingAudioSeconds !== undefined
                              ? `${formatAudioDuration(rl.remainingAudioSeconds)} / ${formatAudioDuration(rl.limitAudioSeconds)} left`
                              : `${formatAudioDuration(model.audioSeconds)} (${formatBytes(model.audioBytes)})`}
                          </span>
                        </div>
                        <div className="h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-[width] duration-300 ${meterBarColor(audioPct)}`}
                            style={{ width: `${audioPct}%` }}
                          />
                        </div>
                        <div className="text-[11px] text-[#64748B] tabular-nums flex items-center justify-between">
                          <span>Audio Processed</span>
                          <span className="font-mono">
                            {formatAudioDuration(model.audioSeconds)} · {formatBytes(model.audioBytes)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[#334155]">
                            {rl.limitTokens ? 'Token Quota Window' : 'Cumulative Tokens'}
                          </span>
                          <span className="font-mono tabular-nums text-[#0F172A]">
                            {rl.limitTokens && rl.remainingTokens !== undefined
                              ? `${formatNumber(rl.remainingTokens)} / ${formatNumber(rl.limitTokens)} left`
                              : `${formatNumber(model.totalTokens)} tokens`}
                          </span>
                        </div>
                        <div className="h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-[width] duration-300 ${meterBarColor(tokPct)}`}
                            style={{ width: `${tokPct}%` }}
                          />
                        </div>
                        <div className="text-[11px] text-[#64748B] tabular-nums flex items-center justify-between">
                          <span>Prompt / Completion</span>
                          <span className="font-mono">
                            {formatNumber(model.promptTokens)} in · {formatNumber(model.completionTokens)} out
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Footer Metadata */}
                  <div className="pt-2 border-t border-[#F1F5F9] flex items-center justify-between text-[11px] text-[#64748B]">
                    <span>
                      {model.role === 'stt'
                        ? 'Always Active STT'
                        : model.role === 'complex'
                          ? 'Deep Synthesis Tier'
                          : 'Fast Summary Tier'}
                    </span>
                    <span className="tabular-nums">
                      {model.lastUsedAt
                        ? `Last used ${new Date(model.lastUsedAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : 'Not used yet'}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {!loading && totalRequestsAll === 0 && (
          <div className="bg-white border border-[#E2E8F0] rounded-2xl px-4 py-3 text-xs text-[#475569] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1D4ED8] shrink-0" />
            <span>
              Meters update automatically after every Groq transcription, Quick Listen clip, or AI
              artifact generation.
            </span>
          </div>
        )}
      </section>
    </div>
  );
};
