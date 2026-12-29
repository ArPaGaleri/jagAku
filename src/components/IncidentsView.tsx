import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCheck,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type {
  IncidentCounts,
  IncidentItem,
  IncidentSeverity,
  IncidentStatus,
  IncidentsResponse,
  ServerNodeSummary,
} from '../types/system';
import { formatDateTimeInTz } from '../utils/time';

interface IncidentsViewProps {
  clusterNodes: ServerNodeSummary[];
  timezone?: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onCountsChange?: (openCount: number) => void;
}

const EMPTY_COUNTS: IncidentCounts = {
  total: 0,
  open: 0,
  acknowledged: 0,
  resolved: 0,
  critical: 0,
  high: 0,
  medium: 0,
  info: 0,
};

const SEVERITY_TEXT_CLASS: Record<IncidentSeverity, string> = {
  critical: 'text-red-600 dark:text-red-400',
  high: 'text-amber-600 dark:text-amber-400',
  medium: 'text-sky-600 dark:text-sky-400',
  info: 'text-zinc-600 dark:text-zinc-300',
};

const STATUS_BADGE_CLASS: Record<IncidentStatus, string> = {
  open: 'text-zinc-950 dark:text-zinc-100',
  acknowledged: 'text-amber-700 dark:text-amber-300',
  resolved: 'text-emerald-700 dark:text-emerald-400',
};

export const IncidentsView: React.FC<IncidentsViewProps> = ({
  clusterNodes,
  timezone,
  authFetch,
  onCountsChange,
}) => {
  const { pick } = useI18n();
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [counts, setCounts] = useState<IncidentCounts>(EMPTY_COUNTS);
  const [incidentNodes, setIncidentNodes] = useState<
    Array<{ id: string; name: string; role: 'hub' | 'agent' | 'domain' }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [ackAllBusy, setAckAllBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [severityFilter, setSeverityFilter] = useState<'all' | IncidentSeverity>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | IncidentStatus>('all');
  const [nodeFilter, setNodeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const fetchIncidents = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (severityFilter !== 'all') params.set('severity', severityFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (nodeFilter !== 'all') params.set('nodeId', nodeFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await authFetch(`/api/incidents?${params.toString()}`);
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as IncidentsResponse;
      setIncidents(Array.isArray(data.incidents) ? data.incidents : []);
      const nextCounts = data.counts ?? EMPTY_COUNTS;
      setCounts(nextCounts);
      setIncidentNodes(Array.isArray(data.nodes) ? data.nodes : []);
      onCountsChange?.(nextCounts.open);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg((err as Error).message || pick('Gagal memuat insiden', 'Failed to load incidents'));
    } finally {
      setLoading(false);
    }
  }, [authFetch, nodeFilter, onCountsChange, pick, searchQuery, severityFilter, statusFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchIncidents();
    }, searchQuery.trim() ? 180 : 0);
    return () => clearTimeout(timer);
  }, [fetchIncidents, searchQuery]);

  // Periodic refresh while viewing this tab
  useEffect(() => {
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchIncidents();
    }, 10_000);
    return () => clearInterval(interval);
  }, [fetchIncidents]);

  const serverOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; role: string }>();
    for (const node of clusterNodes) {
      map.set(node.id, {
        id: node.id,
        name: node.name,
        role: node.isLocal ? 'Hub' : 'Agent',
      });
    }
    for (const node of incidentNodes) {
      if (!map.has(node.id)) {
        map.set(node.id, {
          id: node.id,
          name: node.name,
          role: node.role === 'hub' ? 'Hub' : node.role === 'agent' ? 'Agent' : 'Domain',
        });
      }
    }
    return Array.from(map.values());
  }, [clusterNodes, incidentNodes]);

  const handleUpdateStatus = async (id: string, nextStatus: IncidentStatus) => {
    setBusyId(id);
    setErrorMsg(null);
    try {
      const res = await authFetch(`/api/incidents/${encodeURIComponent(id)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      await fetchIncidents();
    } catch (err) {
      setErrorMsg(
        (err as Error).message || pick('Gagal memperbarui status insiden', 'Failed to update incident status')
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleAckAllOpen = async () => {
    if (counts.open === 0 || ackAllBusy) return;
    setAckAllBusy(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/incidents/ack-all-open', { method: 'POST' });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      await fetchIncidents();
    } catch (err) {
      setErrorMsg(
        (err as Error).message ||
          pick('Gagal acknowledge semua insiden', 'Failed to acknowledge all open incidents')
      );
    } finally {
      setAckAllBusy(false);
    }
  };

  const severityButtons: Array<{ id: 'all' | IncidentSeverity; label: string }> = [
    { id: 'all', label: pick('All', 'All') },
    { id: 'critical', label: 'Critical' },
    { id: 'high', label: 'High' },
    { id: 'medium', label: 'Medium' },
    { id: 'info', label: 'Info' },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50">
            Threat &amp; Incident Queue
          </h1>
          <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 mt-1">
            {pick(
              'Jejak akses & insiden server hub maupun agent. Status OPEN hanya dapat diubah manual di halaman ini — menghapus notifikasi tidak memengaruhi status insiden.',
              'Hub & agent access and incident queue. OPEN status can only be changed manually on this page — clearing notifications never affects incident statuses.'
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleAckAllOpen()}
          disabled={ackAllBusy || counts.open === 0}
          className="neo-btn-primary inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-extrabold whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <CheckCheck className="w-4 h-4 stroke-[2.5]" />
          <span>
            {ackAllBusy
              ? pick('Memproses...', 'Processing...')
              : `Acknowledge All Open${counts.open > 0 ? ` (${counts.open})` : ''}`}
          </span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="neo-card rounded-2xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {severityButtons.map((btn) => {
            const active = severityFilter === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => setSeverityFilter(btn.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all border ${
                  active
                    ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'bg-white dark:bg-zinc-900/70 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-400'
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={nodeFilter}
            onChange={(e) => setNodeFilter(e.target.value)}
            aria-label={pick('Filter server', 'Filter server')}
            className="h-9 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
          >
            <option value="all">{pick('All Servers (Hub & Agent)', 'All Servers (Hub & Agent)')}</option>
            {serverOptions.map((srv) => (
              <option key={srv.id} value={srv.id}>
                {srv.name} ({srv.role})
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | IncidentStatus)}
            aria-label={pick('Filter status', 'Filter status')}
            className="h-9 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
          >
            <option value="all">All Statuses</option>
            <option value="open">Open ({counts.open})</option>
            <option value="acknowledged">Acknowledged ({counts.acknowledged})</option>
            <option value="resolved">Resolved ({counts.resolved})</option>
          </select>

          <div className="relative flex-1 min-w-[200px] sm:w-56">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={pick('Search IP, host, user, event...', 'Search IP, host, user, event...')}
              className="w-full h-9 pl-8 pr-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
          </div>

          <button
            type="button"
            onClick={() => void fetchIncidents()}
            title={pick('Muat ulang antrean', 'Refresh queue')}
            aria-label={pick('Muat ulang antrean', 'Refresh queue')}
            className="neo-btn-secondary h-9 w-9 inline-flex items-center justify-center rounded-lg shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border-2 border-red-500/70 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs font-bold text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Incident List */}
      <div className="space-y-3">
        {loading && incidents.length === 0 ? (
          <div className="neo-card rounded-2xl p-10 text-center text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Memuat antrean insiden...', 'Loading incident queue...')}
          </div>
        ) : incidents.length === 0 ? (
          <div className="neo-card rounded-2xl p-10 flex flex-col items-center justify-center text-center gap-2">
            <span className="p-3 rounded-2xl bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">
              <ShieldAlert className="w-6 h-6" />
            </span>
            <p className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100">
              {pick('Belum ada insiden yang cocok', 'No matching incidents')}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md">
              {pick(
                'Akses login hub/agent, percobaan brute-force SSH, restart/shutdown, serta peringatan resource akan tercatat otomatis di sini.',
                'Hub/agent logins, SSH brute-force attempts, power events, and resource alerts are recorded here automatically.'
              )}
            </p>
          </div>
        ) : (
          incidents.map((item) => {
            const isBusy = busyId === item.id;
            const roleLabel =
              item.nodeRole === 'hub' ? 'Hub' : item.nodeRole === 'agent' ? 'Agent' : 'Domain';

            return (
              <div
                key={item.id}
                className="neo-card rounded-2xl px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <span
                      className={`font-extrabold uppercase tracking-wider ${SEVERITY_TEXT_CLASS[item.severity]}`}
                    >
                      {item.severity}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span className="font-mono text-zinc-500 dark:text-zinc-400 lowercase">
                      {item.category}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span className="font-extrabold text-zinc-950 dark:text-zinc-50 break-words">
                      {item.title}
                    </span>
                  </div>

                  <p className="text-xs text-zinc-700 dark:text-zinc-300 leading-relaxed break-words">
                    {item.detail}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 pt-0.5">
                    <span>
                      Node: <strong className="text-zinc-800 dark:text-zinc-200">{item.nodeName}</strong> ({roleLabel})
                    </span>
                    <span>·</span>
                    <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                      {item.sourceTag}
                    </span>
                    {item.telegramDelivered && (
                      <>
                        <span>·</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-400">
                          Telegram Delivered
                        </span>
                      </>
                    )}
                    <span>·</span>
                    <span className="tabular-nums">
                      {formatDateTimeInTz(item.createdAt, timezone)}
                    </span>
                    {item.acknowledgedBy && item.status === 'acknowledged' && (
                      <>
                        <span>·</span>
                        <span className="text-amber-700 dark:text-amber-400">
                          Ack by {item.acknowledgedBy}
                        </span>
                      </>
                    )}
                    {item.resolvedBy && item.status === 'resolved' && (
                      <>
                        <span>·</span>
                        <span className="text-emerald-700 dark:text-emerald-400">
                          Resolved by {item.resolvedBy}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* Manual Status Controls */}
                <div className="flex flex-wrap items-center gap-2 shrink-0 lg:justify-end">
                  <span
                    className={`text-[11px] font-mono font-extrabold uppercase tracking-wider mr-1 ${STATUS_BADGE_CLASS[item.status]}`}
                  >
                    {item.status}
                  </span>

                  {item.status === 'open' && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUpdateStatus(item.id, 'acknowledged')}
                        className="neo-btn-secondary px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap disabled:opacity-50"
                      >
                        Acknowledge
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUpdateStatus(item.id, 'resolved')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap bg-emerald-500 hover:bg-emerald-600 text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b] transition-colors disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                        <span>Resolve</span>
                      </button>
                    </>
                  )}

                  {item.status === 'acknowledged' && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUpdateStatus(item.id, 'open')}
                        className="neo-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap disabled:opacity-50"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reopen</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleUpdateStatus(item.id, 'resolved')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap bg-emerald-500 hover:bg-emerald-600 text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b] transition-colors disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                        <span>Resolve</span>
                      </button>
                    </>
                  )}

                  {item.status === 'resolved' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleUpdateStatus(item.id, 'open')}
                      className="neo-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reopen</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
