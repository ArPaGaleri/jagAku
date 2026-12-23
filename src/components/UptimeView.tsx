import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ExternalLink,
  Globe,
  LayoutGrid,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type { UptimeMonitorSummary, UptimeMonitorType } from '../types/system';
import { SparklineChart, TelemetryAreaChart } from './Charts';
import { useI18n } from '../i18n';
import { formatDateInTz, formatTimeInTz } from '../utils/time';

interface UptimeViewProps {
  monitors: UptimeMonitorSummary[];
  onRefreshMonitors: () => Promise<void>;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  focusMonitorId?: string;
  focusTrigger?: number;
}

const INTERVAL_OPTIONS = [
  { value: 20, label: '20 detik' },
  { value: 30, label: '30 detik' },
  { value: 60, label: '1 menit' },
  { value: 300, label: '5 menit' },
  { value: 900, label: '15 menit' },
];

function statusLabelMeta(status: UptimeMonitorSummary['status']): {
  label: string;
  cls: string;
} {
  switch (status) {
    case 'up':
      return { label: 'Online', cls: 'text-emerald-700 dark:text-emerald-400 font-bold' };
    case 'degraded':
      return { label: 'Peringatan', cls: 'text-amber-700 dark:text-amber-400 font-bold' };
    case 'paused':
      return { label: 'Dijeda', cls: 'text-zinc-500 dark:text-zinc-400 font-bold' };
    default:
      return { label: 'Gangguan', cls: 'text-red-600 dark:text-red-400 font-bold' };
  }
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export const UptimeView: React.FC<UptimeViewProps> = ({
  monitors,
  onRefreshMonitors,
  authFetch,
  focusMonitorId = '',
  focusTrigger = 0,
}) => {
  const { pick } = useI18n();
  const [selectedId, setSelectedId] = useState<string>(focusMonitorId || '');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'up' | 'down' | 'paused'>('all');

  useEffect(() => {
    if (focusMonitorId) {
      setSelectedId(focusMonitorId);
      setFilter('all');
      setSearch('');
    }
  }, [focusMonitorId, focusTrigger]);
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Add/Edit Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<UptimeMonitorSummary | null>(null);
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState<UptimeMonitorType>('http');
  const [formTarget, setFormTarget] = useState('');
  const [formInterval, setFormInterval] = useState(60);
  const [formTimeout, setFormTimeout] = useState(8000);
  const [formKeyword, setFormKeyword] = useState('');
  const [formExpectedStatus, setFormExpectedStatus] = useState(0);
  const [formSslDays, setFormSslDays] = useState(14);
  const [formDomainDays, setFormDomainDays] = useState(30);
  const [formManualDomainExpiresAt, setFormManualDomainExpiresAt] = useState('');
  const [formTelegram, setFormTelegram] = useState(true);
  const [formError, setFormError] = useState('');

  const filteredMonitors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return monitors.filter((m) => {
      if (filter === 'up' && m.status !== 'up' && m.status !== 'degraded') return false;
      if (filter === 'down' && m.status !== 'down') return false;
      if (filter === 'paused' && m.status !== 'paused') return false;
      if (!q) return true;
      return `${m.name} ${m.target} ${m.type}`.toLowerCase().includes(q);
    });
  }, [monitors, search, filter]);

  const activeMonitor =
    monitors.find((m) => m.id === selectedId) ?? filteredMonitors[0] ?? monitors[0] ?? null;

  const upCount = monitors.filter((m) => m.status === 'up' || m.status === 'degraded').length;
  const downCount = monitors.filter((m) => m.status === 'down').length;
  const expiryWarnCount = monitors.filter((m) => {
    const sslNear =
      m.certDaysRemaining !== null && m.sslAlertDays > 0 && m.certDaysRemaining <= m.sslAlertDays;
    const domLimit = m.domainAlertDays ?? 30;
    const domNear =
      m.domainDaysRemaining !== null && domLimit > 0 && m.domainDaysRemaining <= domLimit;
    return sslNear || domNear;
  }).length;
  const avgUptime =
    monitors.length > 0
      ? (monitors.reduce((acc, m) => acc + m.uptime24hPercent, 0) / monitors.length).toFixed(1)
      : '—';

  const openCreateModal = () => {
    setEditingMonitor(null);
    setFormName('');
    setFormType('http');
    setFormTarget('');
    setFormInterval(60);
    setFormTimeout(8000);
    setFormKeyword('');
    setFormExpectedStatus(0);
    setFormSslDays(14);
    setFormDomainDays(30);
    setFormManualDomainExpiresAt('');
    setFormTelegram(true);
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (m: UptimeMonitorSummary) => {
    setEditingMonitor(m);
    setFormName(m.name);
    setFormType(m.type);
    setFormTarget(m.target);
    setFormInterval(m.intervalSeconds);
    setFormTimeout(m.timeoutMs);
    setFormKeyword(m.keyword ?? '');
    setFormExpectedStatus(m.expectedStatus ?? 0);
    setFormSslDays(m.sslAlertDays);
    setFormDomainDays(m.domainAlertDays ?? 30);
    setFormManualDomainExpiresAt(
      m.manualDomainExpiresAt ? m.manualDomainExpiresAt.slice(0, 10) : ''
    );
    setFormTelegram(m.notifyTelegram);
    setFormError('');
    setModalOpen(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setBusyKey('save-form');
    try {
      const url = editingMonitor
        ? `/api/uptime/monitors/${encodeURIComponent(editingMonitor.id)}`
        : '/api/uptime/monitors';
      const method = editingMonitor ? 'PATCH' : 'POST';

      const res = await authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: formName,
          type: formType,
          target: formTarget,
          intervalSeconds: formInterval,
          timeoutMs: formTimeout,
          keyword: formType === 'keyword' ? formKeyword : undefined,
          expectedStatus: formExpectedStatus,
          sslAlertDays: formSslDays,
          domainAlertDays: formDomainDays,
          manualDomainExpiresAt: formManualDomainExpiresAt.trim(),
          notifyTelegram: formTelegram,
        }),
      });
      const data = (await res.json()) as { monitor?: UptimeMonitorSummary; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan monitor domain.');
      }
      setModalOpen(false);
      if (data.monitor) {
        setSelectedId(data.monitor.id);
      }
      await onRefreshMonitors();
      setFeedback({
        type: 'ok',
        text: editingMonitor
          ? `Monitor "${formName}" diperbarui.`
          : `Monitor domain "${formName}" ditambahkan dan langsung diperiksa.`,
      });
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCheckNow = async (m: UptimeMonitorSummary) => {
    setBusyKey(`check:${m.id}`);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/uptime/monitors/${encodeURIComponent(m.id)}/check`, {
        method: 'POST',
      });
      const data = (await res.json()) as { monitor?: UptimeMonitorSummary; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal memeriksa domain.');
      }
      await onRefreshMonitors();
      if (data.monitor) {
        setFeedback({
          type: data.monitor.status === 'down' ? 'err' : 'ok',
          text:
            data.monitor.status === 'down'
              ? `${m.name}: ${data.monitor.lastError ?? 'Tidak merespons'}`
              : `${m.name}: Online (${data.monitor.latencyMs ?? 0} ms)`,
        });
      }
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePause = async (m: UptimeMonitorSummary) => {
    setBusyKey(`pause:${m.id}`);
    try {
      const res = await authFetch(`/api/uptime/monitors/${encodeURIComponent(m.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: !m.paused }),
      });
      if (res.ok) {
        await onRefreshMonitors();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyKey(`delete:${id}`);
    try {
      const res = await authFetch(`/api/uptime/monitors/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setConfirmDeleteId(null);
        if (selectedId === id) setSelectedId('');
        await onRefreshMonitors();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const activeHeartbeats = activeMonitor?.heartbeats ?? [];
  const latencyValues = activeHeartbeats.map((b) => (b.status === 'down' ? 0 : b.latencyMs));
  const latencyTimestamps = activeHeartbeats.map((b) => new Date(b.timestamp).getTime());

  return (
    <div className="space-y-5">
      {/* 4-Card KPI Strip (Matched to MonitorView Cluster Hub) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Total Domain', 'Total Domains')}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
            {monitors.length}
          </p>
        </div>
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Domain Online', 'Domains Online')}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
            {upCount}
          </p>
        </div>
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick(
              'Gangguan / SSL & Domain Dekat Limit',
              'Issues / SSL & Domain Expiring'
            )}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
            {downCount + expiryWarnCount}
          </p>
        </div>
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Rata-rata Uptime', 'Average Uptime')}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
            {avgUptime === '—' ? '—' : `${avgUptime}%`}
          </p>
        </div>
      </div>

      {/* Toolbar: Search, Filter, View Mode, & Add Domain */}
      <div className="neo-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={pick('Cari domain, URL, atau host...', 'Search domain, URL, or host...')}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                { id: 'all', label: pick('Semua', 'All') },
                { id: 'up', label: 'Online' },
                { id: 'down', label: pick('Gangguan', 'Down') },
                { id: 'paused', label: pick('Dijeda', 'Paused') },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={`px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap transition-colors ${
                  filter === f.id
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-0.5 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                viewMode === 'table'
                  ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                  : 'text-zinc-600 dark:text-zinc-400'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>{pick('Tabel Hub', 'Hub Table')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                viewMode === 'grid'
                  ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                  : 'text-zinc-600 dark:text-zinc-400'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>{pick('Kartu Grid', 'Grid Cards')}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="neo-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>{pick('Tambah Domain', 'Add Domain')}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-1 rounded hover:bg-black/5"
            aria-label={pick('Tutup pesan', 'Dismiss message')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {monitors.length === 0 ? (
        <div className="neo-card rounded-2xl p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-[#F5C518] border-2 border-zinc-950 shadow-[3px_3px_0px_#18181b] flex items-center justify-center mx-auto">
            <Globe className="w-6 h-6 text-zinc-950" />
          </div>
          <div className="max-w-md mx-auto space-y-1.5">
            <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Belum Ada Domain yang Dipantau', 'No Monitored Domains Yet')}
            </h2>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              {pick(
                'Tambahkan domain website, endpoint API, port TCP, atau DNS Anda untuk memantau ketersediaan real-time, masa aktif sertifikat SSL, dan menerima peringatan Telegram otomatis.',
                'Add a website domain, API endpoint, TCP port, or DNS target to track real-time uptime, SSL & domain expiry, and receive automated Telegram alerts.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="neo-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            <span>Tambah Domain Pertama</span>
          </button>
        </div>
      ) : (
        <>
          {/* Domain Hub: Table or Grid (Matched to jagAku MonitorView Cluster Hub) */}
          {filteredMonitors.length === 0 ? (
            <div className="neo-card rounded-2xl p-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
              Tidak ada domain yang cocok dengan filter pencarian saat ini.
            </div>
          ) : viewMode === 'table' ? (
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-600 dark:text-zinc-400">
                      <th className="py-3 px-4 font-extrabold">Domain &amp; Target</th>
                      <th className="py-3 px-3 font-extrabold">Tipe</th>
                      <th className="py-3 px-3 font-extrabold">Uptime 24j</th>
                      <th className="py-3 px-3 font-extrabold">Respon</th>
                      <th className="py-3 px-3 font-extrabold">Sertifikat SSL</th>
                      <th className="py-3 px-3 font-extrabold">Masa Domain</th>
                      <th className="py-3 px-3 font-extrabold">Status</th>
                      <th className="py-3 px-4 font-extrabold text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {filteredMonitors.map((m) => {
                      const st = statusLabelMeta(m.status);
                      const isSelected = activeMonitor?.id === m.id;
                      return (
                        <tr
                          key={m.id}
                          className={`transition-colors ${
                            isSelected
                              ? 'bg-[#FAF9F6] dark:bg-zinc-900/70'
                              : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
                          }`}
                        >
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => setSelectedId(m.id)}
                              className="text-left group"
                            >
                              <p className="font-display font-extrabold text-zinc-950 dark:text-zinc-50 group-hover:underline decoration-[#F5C518] decoration-2 underline-offset-4">
                                {m.name}
                              </p>
                              <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[260px]">
                                {m.target}
                              </p>
                            </button>
                          </td>
                          <td className="py-3 px-3 font-mono font-bold text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                            {m.type.toUpperCase()} · {m.intervalSeconds}s
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span className="font-bold text-zinc-900 dark:text-zinc-100">
                              {m.uptime24hPercent.toFixed(1)}%
                            </span>
                            <div className="w-20 h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden mt-1">
                              <div
                                className={`h-full ${
                                  m.status === 'down'
                                    ? 'bg-red-500'
                                    : m.status === 'paused'
                                    ? 'bg-zinc-400'
                                    : 'bg-[#F5C518]'
                                }`}
                                style={{
                                  width: `${Math.min(100, Math.max(4, m.uptime24hPercent))}%`,
                                }}
                              />
                            </div>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                            <span className="font-bold text-zinc-900 dark:text-zinc-100">
                              {m.latencyMs !== null ? `${m.latencyMs} ms` : '—'}
                            </span>
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              Avg {m.avgLatencyMs !== null ? `${m.avgLatencyMs} ms` : '—'}
                            </p>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                            {m.certDaysRemaining !== null ? (
                              <>
                                <span
                                  className={`font-bold ${
                                    m.sslAlertDays > 0 && m.certDaysRemaining <= m.sslAlertDays
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-zinc-900 dark:text-zinc-100'
                                  }`}
                                >
                                  {m.certDaysRemaining} hari
                                </span>
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[140px]">
                                  {m.sslInfo?.issuer ?? 'TLS Aktif'}
                                </p>
                              </>
                            ) : (
                              <span className="text-zinc-400">Non-HTTPS</span>
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                            {m.domainDaysRemaining !== null ? (
                              <>
                                <span
                                  className={`font-bold ${
                                    (m.domainAlertDays ?? 30) > 0 &&
                                    m.domainDaysRemaining <= (m.domainAlertDays ?? 30)
                                      ? m.domainDaysRemaining <= 7
                                        ? 'text-red-600 dark:text-red-400'
                                        : 'text-amber-700 dark:text-amber-400'
                                      : 'text-zinc-900 dark:text-zinc-100'
                                  }`}
                                >
                                  {m.domainDaysRemaining < 0
                                    ? 'Kedaluwarsa'
                                    : `${m.domainDaysRemaining} hari`}
                                </span>
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[140px]">
                                  {m.domainInfo?.expiresAt
                                    ? formatDateInTz(m.domainInfo.expiresAt)
                                    : m.domainInfo?.domain ?? 'RDAP'}
                                </p>
                              </>
                            ) : (
                              <span
                                className="text-zinc-400"
                                title={m.domainInfo?.error || 'Belum tersedia atau target IP'}
                              >
                                —
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span className={`text-xs ${st.cls}`}>{st.label}</span>
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedId(m.id)}
                                className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border transition-colors ${
                                  isSelected
                                    ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                                    : 'border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                }`}
                              >
                                Detail
                              </button>
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => void handleCheckNow(m)}
                                className="p-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                                title="Cek Sekarang"
                                aria-label="Cek Sekarang"
                              >
                                <RefreshCw
                                  className={`w-3.5 h-3.5 ${
                                    busyKey === `check:${m.id}` ? 'animate-spin' : ''
                                  }`}
                                />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(m)}
                                className="p-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                title="Edit monitor"
                                aria-label="Edit monitor"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredMonitors.map((m) => {
                const st = statusLabelMeta(m.status);
                const isSelected = activeMonitor?.id === m.id;
                const sparkValues = m.heartbeats.slice(-20).map((b) => (b.status === 'down' ? 0 : b.latencyMs));
                return (
                  <div
                    key={m.id}
                    className={`neo-card rounded-2xl p-4 space-y-3 transition-all ${
                      isSelected ? 'ring-2 ring-[#F5C518]' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedId(m.id)}
                        className="text-left min-w-0 group"
                      >
                        <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50 truncate group-hover:underline decoration-[#F5C518] decoration-2">
                          {m.name}
                        </h3>
                        <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                          {m.type.toUpperCase()} · {m.target}
                        </p>
                      </button>
                      <span className={`text-xs shrink-0 ${st.cls}`}>{st.label}</span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                      <div className="p-2 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <p className="text-[10px] text-zinc-500">Uptime</p>
                        <p className="font-extrabold text-zinc-950 dark:text-zinc-50">
                          {m.uptime24hPercent.toFixed(1)}%
                        </p>
                      </div>
                      <div className="p-2 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <p className="text-[10px] text-zinc-500">Respon</p>
                        <p className="font-extrabold text-zinc-950 dark:text-zinc-50">
                          {m.latencyMs !== null ? `${m.latencyMs} ms` : '—'}
                        </p>
                      </div>
                      <div className="p-2 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <p className="text-[10px] text-zinc-500">SSL</p>
                        <p
                          className={`font-extrabold ${
                            m.certDaysRemaining !== null &&
                            m.sslAlertDays > 0 &&
                            m.certDaysRemaining <= m.sslAlertDays
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-zinc-950 dark:text-zinc-50'
                          }`}
                        >
                          {m.certDaysRemaining !== null ? `${m.certDaysRemaining}h` : '—'}
                        </p>
                      </div>
                      <div className="p-2 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <p className="text-[10px] text-zinc-500">Domain</p>
                        <p
                          className={`font-extrabold ${
                            m.domainDaysRemaining !== null &&
                            (m.domainAlertDays ?? 30) > 0 &&
                            m.domainDaysRemaining <= (m.domainAlertDays ?? 30)
                              ? m.domainDaysRemaining <= 7
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                              : 'text-zinc-950 dark:text-zinc-50'
                          }`}
                        >
                          {m.domainDaysRemaining !== null ? `${m.domainDaysRemaining}h` : '—'}
                        </p>
                      </div>
                    </div>

                    <div>
                      <SparklineChart
                        values={sparkValues.length > 0 ? sparkValues : [0, 0]}
                        strokeColor={m.status === 'down' ? '#DC2626' : '#D97706'}
                        height={36}
                      />
                    </div>

                    <div className="flex items-center justify-between pt-1 border-t border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-mono text-zinc-500">
                        Interval {m.intervalSeconds}s
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedId(m.id)}
                          className="neo-btn-secondary px-2.5 py-1 text-[11px] font-bold rounded-lg"
                        >
                          Detail
                        </button>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleCheckNow(m)}
                          className="neo-btn-primary px-2.5 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                        >
                          Cek
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Selected Domain Telemetry & SSL Inspector (Matched to Detail Sistem / ServerConfigView) */}
          {activeMonitor && (
            <div className="space-y-5">
              {/* Domain Header & Controls */}
              <div className="neo-card rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      {activeMonitor.status === 'down' ? (
                        <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" />
                      ) : activeMonitor.status === 'paused' ? (
                        <Pause className="w-5 h-5 text-zinc-500 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                      <h2 className="font-display text-xl font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                        {activeMonitor.name}
                      </h2>
                      <span className={`text-xs font-mono ${statusLabelMeta(activeMonitor.status).cls}`}>
                        · {statusLabelMeta(activeMonitor.status).label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono">
                      {isSafeHttpUrl(activeMonitor.target) ? (
                        <a
                          href={activeMonitor.target}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-300 hover:underline decoration-[#F5C518] decoration-2 truncate max-w-md"
                        >
                          <span className="truncate">{activeMonitor.target}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="text-zinc-700 dark:text-zinc-300">
                          {activeMonitor.target}
                        </span>
                      )}
                      <span className="text-zinc-400">·</span>
                      <span className="text-zinc-500 dark:text-zinc-400">
                        Tipe {activeMonitor.type.toUpperCase()} · Interval {activeMonitor.intervalSeconds}s
                      </span>
                      {activeMonitor.lastCheckedAt && (
                        <>
                          <span className="text-zinc-400">·</span>
                          <span className="text-zinc-500 dark:text-zinc-400">
                            Cek terakhir{' '}
                            {formatTimeInTz(activeMonitor.lastCheckedAt)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleCheckNow(activeMonitor)}
                      className="neo-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          busyKey === `check:${activeMonitor.id}` ? 'animate-spin' : ''
                        }`}
                      />
                      <span>Cek Sekarang</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleTogglePause(activeMonitor)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg"
                    >
                      {activeMonitor.paused ? (
                        <>
                          <Play className="w-3.5 h-3.5" />
                          <span>Lanjutkan</span>
                        </>
                      ) : (
                        <>
                          <Pause className="w-3.5 h-3.5" />
                          <span>Jeda</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(activeMonitor)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-lg"
                      title="Edit monitor"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    {confirmDeleteId === activeMonitor.id ? (
                      <button
                        type="button"
                        onClick={() => void handleDelete(activeMonitor.id)}
                        className="px-3.5 py-2 text-xs font-bold rounded-lg bg-red-600 text-white border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]"
                      >
                        Konfirmasi Hapus
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(activeMonitor.id)}
                        className="neo-btn-secondary p-2 rounded-lg text-red-600 dark:text-red-400"
                        title="Hapus monitor"
                        aria-label="Hapus monitor"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Metric Summary Row (Matched to jagAku recessed neo tiles) */}
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-800">
                    <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                      Respon Terakhir
                    </p>
                    <p className="mt-1 font-mono text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                      {activeMonitor.latencyMs !== null ? `${activeMonitor.latencyMs} ms` : '—'}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-800">
                    <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                      Rata-rata Latency
                    </p>
                    <p className="mt-1 font-mono text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                      {activeMonitor.avgLatencyMs !== null
                        ? `${activeMonitor.avgLatencyMs} ms`
                        : '—'}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                      <span>Uptime 24 Jam</span>
                      <Activity className="w-3.5 h-3.5 text-zinc-400" />
                    </div>
                    <p className="mt-1 font-mono text-lg font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {activeMonitor.uptime24hPercent.toFixed(1)}%
                    </p>
                    <div className="mt-1.5 w-full h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${
                          activeMonitor.status === 'down' ? 'bg-red-500' : 'bg-[#F5C518]'
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(4, activeMonitor.uptime24hPercent))}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                      <span>Sertifikat SSL</span>
                      <Lock className="w-3.5 h-3.5 text-zinc-400" />
                    </div>
                    <p
                      className={`mt-1 font-mono text-lg font-extrabold tabular-nums ${
                        activeMonitor.certDaysRemaining === null
                          ? 'text-zinc-500'
                          : activeMonitor.sslAlertDays > 0 &&
                            activeMonitor.certDaysRemaining <= activeMonitor.sslAlertDays
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {activeMonitor.certDaysRemaining !== null
                        ? `${activeMonitor.certDaysRemaining} hari`
                        : 'Non-HTTPS'}
                    </p>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                      <span>Masa Domain</span>
                      <Calendar className="w-3.5 h-3.5 text-zinc-400" />
                    </div>
                    <p
                      className={`mt-1 font-mono text-lg font-extrabold tabular-nums ${
                        activeMonitor.domainDaysRemaining === null
                          ? 'text-zinc-500'
                          : (activeMonitor.domainAlertDays ?? 30) > 0 &&
                            activeMonitor.domainDaysRemaining <=
                              (activeMonitor.domainAlertDays ?? 30)
                          ? activeMonitor.domainDaysRemaining <= 7
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {activeMonitor.domainDaysRemaining !== null
                        ? activeMonitor.domainDaysRemaining < 0
                          ? 'Kedaluwarsa'
                          : `${activeMonitor.domainDaysRemaining} hari`
                        : 'Belum Ada'}
                    </p>
                  </div>
                </div>

                {activeMonitor.sslInfo && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-600 dark:text-zinc-400 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        Issuer SSL:{' '}
                        <strong className="text-zinc-900 dark:text-zinc-100">
                          {activeMonitor.sslInfo.issuer ?? '—'}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        Berlaku s/d:{' '}
                        <strong className="text-zinc-900 dark:text-zinc-100">
                          {activeMonitor.sslInfo.validTo
                            ? formatDateInTz(activeMonitor.sslInfo.validTo)
                            : '—'}
                        </strong>
                      </span>
                    </div>
                    <span
                      className={
                        activeMonitor.sslInfo.valid
                          ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                          : 'text-red-600 dark:text-red-400 font-bold'
                      }
                    >
                      {activeMonitor.sslInfo.valid
                        ? 'TLS Terverifikasi'
                        : activeMonitor.sslInfo.error || 'Sertifikat tidak valid'}
                    </span>
                  </div>
                )}

                {activeMonitor.domainInfo && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-600 dark:text-zinc-400 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>
                        Domain Root:{' '}
                        <strong className="text-zinc-900 dark:text-zinc-100">
                          {activeMonitor.domainInfo.domain}
                        </strong>
                      </span>
                      {activeMonitor.domainInfo.registrar && (
                        <>
                          <span>·</span>
                          <span>
                            Registrar:{' '}
                            <strong className="text-zinc-900 dark:text-zinc-100">
                              {activeMonitor.domainInfo.registrar}
                            </strong>
                          </span>
                        </>
                      )}
                      <span>·</span>
                      <span>
                        Expired:{' '}
                        <strong className="text-zinc-900 dark:text-zinc-100">
                          {activeMonitor.domainInfo.expiresAt
                            ? formatDateInTz(activeMonitor.domainInfo.expiresAt)
                            : '—'}
                        </strong>
                      </span>
                    </div>
                    <span className="font-bold text-zinc-700 dark:text-zinc-300">
                      {activeMonitor.domainInfo.source === 'manual'
                        ? 'Tanggal Manual'
                        : activeMonitor.domainInfo.expiresAt
                        ? 'RDAP Otomatis (Cache 12j)'
                        : activeMonitor.domainInfo.error || 'RDAP Tidak Tersedia'}
                    </span>
                  </div>
                )}
              </div>

              {/* Response Time Area Chart + Recent Probe Log */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <div className="lg:col-span-7">
                  <TelemetryAreaChart
                    title="Grafik Waktu Respon (ms)"
                    subtitle={`${activeMonitor.name} · ${activeHeartbeats.length} sampel`}
                    series={[{ label: 'Latency', color: '#D97706', values: latencyValues }]}
                    timestamps={latencyTimestamps}
                    rangeStartLabel="Awal sampel"
                    unit="ms"
                    height={215}
                  />
                </div>

                <div className="lg:col-span-5 neo-card rounded-2xl overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                    <h3 className="text-sm font-extrabold text-zinc-950 dark:text-zinc-50">
                      Log Pemeriksaan Terbaru
                    </h3>
                    <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                      {activeHeartbeats.length} riwayat
                    </span>
                  </div>
                  <div className="overflow-x-auto max-h-[250px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-600 dark:text-zinc-400">
                          <th className="py-2.5 px-4 font-extrabold">Waktu</th>
                          <th className="py-2.5 px-3 font-extrabold">Status</th>
                          <th className="py-2.5 px-3 font-extrabold text-right">Respon</th>
                          <th className="py-2.5 px-4 font-extrabold">Info</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                        {[...activeHeartbeats]
                          .reverse()
                          .slice(0, 15)
                          .map((b, i) => (
                            <tr key={`${b.timestamp}-${i}`}>
                              <td className="py-2 px-4 text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                                {formatTimeInTz(b.timestamp)}
                              </td>
                              <td className="py-2 px-3 font-bold">
                                <span
                                  className={
                                    b.status === 'up'
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : b.status === 'degraded'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }
                                >
                                  {b.status === 'up'
                                    ? 'Online'
                                    : b.status === 'degraded'
                                    ? 'Peringatan'
                                    : 'Gangguan'}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right font-bold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                                {b.latencyMs} ms
                              </td>
                              <td className="py-2 px-4 text-zinc-600 dark:text-zinc-300 truncate max-w-[140px]">
                                {b.message ?? '—'}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal Tambah / Edit Monitor Domain */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                {editingMonitor ? 'Edit Monitor Domain' : 'Tambah Monitor Domain'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="space-y-4 text-xs">
              {formError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-900 text-red-700 dark:text-red-300 font-bold">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama Monitor
                  </label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Contoh: Website Utama"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Tipe Pengecekan
                  </label>
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as UptimeMonitorType)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  >
                    <option value="http">HTTP(s) Status &amp; SSL</option>
                    <option value="keyword">HTTP(s) + Kata Kunci</option>
                    <option value="tcp">TCP Port</option>
                    <option value="dns">DNS Resolve</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                  {formType === 'tcp'
                    ? 'Host & Port (host:port)'
                    : formType === 'dns'
                    ? 'Nama Domain'
                    : 'URL Domain Target'}
                </label>
                <input
                  type="text"
                  required
                  value={formTarget}
                  onChange={(e) => setFormTarget(e.target.value)}
                  placeholder={
                    formType === 'tcp'
                      ? 'contoh: db.domainanda.com:5432'
                      : formType === 'dns'
                      ? 'contoh: domainanda.com'
                      : 'https://domainanda.com'
                  }
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                />
              </div>

              {formType === 'keyword' && (
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Kata Kunci Wajib di Halaman
                  </label>
                  <input
                    type="text"
                    required
                    value={formKeyword}
                    onChange={(e) => setFormKeyword(e.target.value)}
                    placeholder="Contoh: Selamat Datang atau status: ok"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Interval Cek
                  </label>
                  <select
                    value={formInterval}
                    onChange={(e) => setFormInterval(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  >
                    {INTERVAL_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Alert SSL (Hari)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={90}
                    value={formSslDays}
                    onChange={(e) => setFormSslDays(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Status HTTP (0=2xx/3xx)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={599}
                    value={formExpectedStatus}
                    onChange={(e) => setFormExpectedStatus(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Alert Domain (Hari · 0=off)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={formDomainDays}
                    onChange={(e) => setFormDomainDays(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Tgl Expired Manual (Opsional RDAP)
                  </label>
                  <input
                    type="date"
                    value={formManualDomainExpiresAt}
                    onChange={(e) => setFormManualDomainExpiresAt(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={formTelegram}
                  onChange={(e) => setFormTelegram(e.target.checked)}
                  className="w-4 h-4 accent-[#F5C518]"
                />
                <span className="font-bold text-zinc-800 dark:text-zinc-200">
                  Kirim notifikasi Telegram &amp; PWA jika domain Down, Pulih, atau SSL/Domain hampir habis
                </span>
              </label>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="neo-btn-secondary px-4 py-2 font-bold rounded-lg"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={busyKey === 'save-form'}
                  className="neo-btn-primary px-4 py-2 font-bold rounded-lg disabled:opacity-50"
                >
                  {busyKey === 'save-form'
                    ? 'Memeriksa & Menyimpan...'
                    : editingMonitor
                    ? 'Simpan Perubahan'
                    : 'Simpan & Cek Sekarang'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
