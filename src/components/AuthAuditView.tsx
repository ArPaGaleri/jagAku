import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyRound, RefreshCw, Search, Users } from 'lucide-react';
import { useI18n } from '../i18n';
import type { AuditLogItem, AuthAuditResponse } from '../types/system';
import { formatDateTimeInTz } from '../utils/time';

interface AuthAuditViewProps {
  timezone?: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const ACTION_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  server_login: {
    label: 'SSH LOGIN',
    cls: 'bg-amber-400/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  },
  sudo_command: {
    label: 'SUDO ESCALATION',
    cls: 'bg-yellow-500/20 text-yellow-800 dark:text-yellow-300 border-yellow-500/50',
  },
  ssh_failed: {
    label: 'FAILED SSH',
    cls: 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/40',
  },
  ssh_bruteforce: {
    label: 'SSH BRUTEFORCE',
    cls: 'bg-red-600/20 text-red-700 dark:text-red-300 border-red-500/60',
  },
  useradd: {
    label: 'USER ADDED',
    cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40',
  },
  usermod: {
    label: 'USER MODIFIED',
    cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40',
  },
  userdel: {
    label: 'USER DELETED',
    cls: 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/40',
  },
  passwd: {
    label: 'PASSWD CHANGE',
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  },
  chpasswd: {
    label: 'PASSWD CHANGE',
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
  },
};

function getActionMeta(item: AuditLogItem): { label: string; cls: string } {
  return (
    ACTION_BADGE_MAP[item.action] ?? {
      label: item.action.replace(/_/g, ' ').toUpperCase(),
      cls: 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-400/50',
    }
  );
}

export const AuthAuditView: React.FC<AuthAuditViewProps> = ({ timezone, authFetch }) => {
  const { pick } = useI18n();
  const [data, setData] = useState<AuthAuditResponse | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchAuthAudit = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const qs =
          selectedNodeId !== 'all' ? `?nodeId=${encodeURIComponent(selectedNodeId)}` : '';
        const res = await authFetch(`/api/auth-audit${qs}`);
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const json = (await res.json()) as AuthAuditResponse;
        setData(json);
        setErrorMsg(null);
      } catch (err) {
        setErrorMsg(
          (err as Error).message ||
            pick('Gagal memuat data audit SSH & autentikasi.', 'Failed to load SSH & auth audit.')
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [authFetch, pick, selectedNodeId]
  );

  useEffect(() => {
    void fetchAuthAudit(false);
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchAuthAudit(false);
    }, 10_000);
    return () => clearInterval(timer);
  }, [fetchAuthAudit]);

  const nodes = data?.nodes ?? [];
  const sessions = data?.sessions ?? [];
  const timeline = data?.timeline ?? [];

  const totalSessionsAcrossNodes = useMemo(
    () => nodes.reduce((sum, n) => sum + n.sessionCount, 0),
    [nodes]
  );

  const filteredTimeline = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return timeline;
    return timeline.filter((item) => {
      const hay = `${item.nodeName} ${item.action} ${item.user} ${item.sourceIp ?? ''} ${
        item.description
      }`.toLowerCase();
      return hay.includes(q);
    });
  }, [timeline, searchQuery]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50">
            Authentication &amp; SSH Audit
          </h1>
          <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 mt-1">
            {pick(
              "Pantauan sesi terminal aktif ('who'), login SSH, percobaan password gagal, dan eskalasi sudo di seluruh node cluster.",
              "Live active terminal sessions ('who'), SSH logins, failed password attempts, and sudo escalations across cluster nodes."
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchAuthAudit(true)}
          disabled={refreshing}
          className="neo-btn-secondary inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{pick('Muat Ulang', 'Refresh')}</span>
        </button>
      </div>

      {/* Node Filter Pills */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSelectedNodeId('all')}
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-extrabold border transition-all ${
            selectedNodeId === 'all'
              ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
              : 'bg-white dark:bg-[#16171d] text-zinc-700 dark:text-zinc-200 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-400'
          }`}
        >
          <span className="font-mono">⊞</span>
          <span>
            {pick('All Nodes', 'All Nodes')} ({nodes.length})
          </span>
          {selectedNodeId !== 'all' && totalSessionsAcrossNodes > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-[10px] font-mono">
              {totalSessionsAcrossNodes}
            </span>
          )}
        </button>

        {nodes.map((node) => {
          const active = selectedNodeId === node.id;
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => setSelectedNodeId(node.id)}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                active
                  ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                  : 'bg-white dark:bg-[#16171d] text-zinc-700 dark:text-zinc-200 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-400'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  node.online ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-600'
                }`}
              />
              <span className="truncate max-w-[160px]">{node.name}</span>
              {node.isHub && (
                <span
                  className={`text-[10px] font-mono font-bold ${
                    active ? 'text-zinc-800' : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  (HUB)
                </span>
              )}
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold tabular-nums ${
                  active
                    ? 'bg-zinc-950/15 text-zinc-950'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                }`}
              >
                {node.sessionCount}
              </span>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="neo-card rounded-xl px-4 py-3 text-xs font-bold bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-400/60">
          {errorMsg}
        </div>
      )}

      {/* Card 1: Active Logged-In Sessions */}
      <div className="neo-card rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Active Logged-In Sessions', 'Active Logged-In Sessions')} ({sessions.length})
            </h2>
          </div>
          {loading && !data && (
            <span className="text-[11px] text-zinc-400">{pick('Memuat...', 'Loading...')}</span>
          )}
        </div>

        <div className="overflow-x-auto">
          {sessions.length === 0 ? (
            <div className="px-5 py-7 text-center text-xs text-zinc-500 dark:text-zinc-400">
              {pick(
                'Tidak ada sesi SSH atau PTY aktif yang terdeteksi pada cakupan node terpilih.',
                'No active SSH or PTY sessions currently logged in for the selected node scope.'
              )}
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 sm:px-5">{pick('Node', 'Node')}</th>
                  <th className="py-2.5 px-4">{pick('User', 'User')}</th>
                  <th className="py-2.5 px-4">TTY</th>
                  <th className="py-2.5 px-4">{pick('Source IP', 'Source IP')}</th>
                  <th className="py-2.5 px-4 sm:px-5">{pick('Login Time', 'Login Time')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/80 text-xs">
                {sessions.map((s, idx) => (
                  <tr
                    key={`${s.nodeId}:${s.user}:${s.tty}:${idx}`}
                    className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40 transition-colors"
                  >
                    <td className="py-2.5 px-4 sm:px-5">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800/80 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                        {s.nodeName}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-bold text-zinc-950 dark:text-zinc-100">
                      {s.user}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-zinc-600 dark:text-zinc-300">
                      {s.tty}
                    </td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-zinc-800 dark:text-zinc-200">
                      {s.sourceIp || 'local'}
                    </td>
                    <td className="py-2.5 px-4 sm:px-5 font-mono text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                      {s.loginTime || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Card 2: SSH & Privilege Escalation Timeline */}
      <div className="neo-card rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-500 dark:text-[#F5C518] shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick(
                'SSH & Privilege Escalation Timeline',
                'SSH & Privilege Escalation Timeline'
              )}{' '}
              ({filteredTimeline.length})
            </h2>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={pick('Cari user, IP, atau log...', 'Search user, IP, or log...')}
              className="w-full h-8 pl-8 pr-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
          </div>
        </div>

        <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800/80">
          {filteredTimeline.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
              {pick(
                'Belum ada riwayat login SSH atau eskalasi sudo yang tercatat untuk filter ini.',
                'No SSH logins or sudo escalation events recorded for this filter yet.'
              )}
            </div>
          ) : (
            filteredTimeline.map((item) => {
              const badge = getActionMeta(item);
              const actorTarget = `${item.user || 'system'}@${item.sourceIp || 'local'}`;
              return (
                <div
                  key={item.id}
                  className="px-4 sm:px-5 py-3.5 hover:bg-zinc-50/80 dark:hover:bg-zinc-900/30 transition-colors"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                        {item.nodeName}
                      </span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wide border whitespace-nowrap ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100 font-mono truncate">
                        · {actorTarget}
                      </span>
                    </div>

                    <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 whitespace-nowrap shrink-0 tabular-nums">
                      {formatDateTimeInTz(item.timestamp, timezone)}
                    </span>
                  </div>

                  <p className="mt-1.5 text-[11px] sm:text-xs font-mono text-zinc-600 dark:text-zinc-400 break-all leading-relaxed">
                    {item.description}
                  </p>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
