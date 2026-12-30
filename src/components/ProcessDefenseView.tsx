import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  Plus,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { ProcessDefenseResponse } from '../types/system';

interface ProcessDefenseViewProps {
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export const ProcessDefenseView: React.FC<ProcessDefenseViewProps> = ({ authFetch }) => {
  const { pick } = useI18n();
  const [data, setData] = useState<ProcessDefenseResponse | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('all');
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add Process Watch Modal state
  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [watchLabel, setWatchLabel] = useState<string>('');
  const [watchType, setWatchType] = useState<'systemd' | 'keyword'>('systemd');
  const [watchPattern, setWatchPattern] = useState<string>('');
  const [watchNodeId, setWatchNodeId] = useState<string>('local-node');
  const [modalBusy, setModalBusy] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string>('');
  const [deleteBusyId, setDeleteBusyId] = useState<string | null>(null);

  const fetchProcessDefense = useCallback(async () => {
    try {
      const qs =
        selectedNodeId !== 'all' ? `?nodeId=${encodeURIComponent(selectedNodeId)}` : '';
      const res = await authFetch(`/api/process-defense${qs}`);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as ProcessDefenseResponse;
      setData(json);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(
        (err as Error).message ||
          pick(
            'Gagal memuat integritas proses & status database.',
            'Failed to load process integrity & database services.'
          )
      );
    } finally {
      setLoading(false);
    }
  }, [authFetch, pick, selectedNodeId]);

  useEffect(() => {
    void fetchProcessDefense();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchProcessDefense();
    }, 8000);
    return () => clearInterval(timer);
  }, [fetchProcessDefense]);

  const handleAddWatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError('');
    setModalBusy(true);
    try {
      const res = await authFetch('/api/process-defense/watches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: watchLabel.trim() || watchPattern.trim(),
          type: watchType,
          pattern: watchPattern.trim(),
          nodeId: watchNodeId,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setShowAddModal(false);
      setWatchLabel('');
      setWatchPattern('');
      await fetchProcessDefense();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setModalBusy(false);
    }
  };

  const handleDeleteWatch = async (id: string) => {
    setDeleteBusyId(id);
    try {
      const res = await authFetch(`/api/process-defense/watches/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        await fetchProcessDefense();
      }
    } catch {
      // ignore
    } finally {
      setDeleteBusyId(null);
    }
  };

  const allNodes = data?.nodes ?? [];
  const visibleDbNodes =
    selectedNodeId === 'all'
      ? allNodes
      : allNodes.filter((n) => n.id === selectedNodeId);
  const watchStatuses = data?.watchStatuses ?? [];
  const topCpu = data?.topCpu ?? [];
  const topMemory = data?.topMemory ?? [];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50">
            Process Integrity &amp; Database Services
          </h1>
          <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 mt-1">
            {pick(
              'Pemeriksaan service systemd, watchdog kata kunci proses, dan konsumen CPU/RAM tertinggi di seluruh node cluster.',
              'Systemd service checks, process keyword watchdogs, and top CPU/RAM resource consumers across cluster nodes.'
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setWatchNodeId(selectedNodeId === 'all' ? 'local-node' : selectedNodeId);
            setModalError('');
            setShowAddModal(true);
          }}
          className="neo-btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
          <span>{pick('Add Process Watch (Hub)', 'Add Process Watch (Hub)')}</span>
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
            {pick('All Nodes', 'All Nodes')} ({allNodes.length})
          </span>
        </button>

        {allNodes.map((node) => {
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
                {node.watchedCount}
              </span>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="neo-card rounded-xl px-4 py-3 text-xs font-bold bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Database Service Status Cards (2-column grid) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visibleDbNodes.map((node) => (
          <div key={node.id} className="neo-card rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#F5C518] border border-zinc-950 text-zinc-950 flex items-center justify-center shrink-0">
                <Database className="w-4 h-4 stroke-[2.25]" />
              </div>
              <div className="min-w-0">
                <p className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                  {node.name}{' '}
                  {node.isHub && (
                    <span className="text-xs font-mono font-bold text-zinc-500 dark:text-zinc-400">
                      (HUB)
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {pick('Status layanan database', 'Database service status')}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex items-center justify-between px-3 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/60">
                <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200">MySQL</span>
                <span
                  className={`font-mono text-[11px] font-extrabold uppercase tracking-wide ${
                    node.databases.mysql === 'running'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {node.databases.mysql === 'running' ? 'RUNNING' : 'DOWN'}
                </span>
              </div>

              <div className="flex items-center justify-between px-3 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/60">
                <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200">
                  PostgreSQL
                </span>
                <span
                  className={`font-mono text-[11px] font-extrabold uppercase tracking-wide ${
                    node.databases.postgresql === 'running'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {node.databases.postgresql === 'running' ? 'RUNNING' : 'DOWN'}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Watched Services & Processes Card */}
      <div className="neo-card rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-amber-500 dark:text-[#F5C518] shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Watched Services & Processes', 'Watched Services & Processes')} (
              {watchStatuses.length})
            </h2>
          </div>
          {loading && !data && (
            <span className="text-[11px] text-zinc-400">{pick('Memuat...', 'Loading...')}</span>
          )}
        </div>

        {watchStatuses.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {pick(
              'Belum ada proses pantauan khusus untuk cakupan node ini. Klik "Add Process Watch (Hub)" di kanan atas untuk memantau daemon atau service penting.',
              'No custom watched processes reported for the selected node scope. On the Hub, click "Add Process Watch (Hub)" to monitor critical daemons.'
            )}
          </p>
        ) : (
          <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800/80">
            {watchStatuses.map((item) => (
              <div
                key={`${item.ruleId}:${item.nodeId}`}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                    {item.nodeName}
                  </span>
                  <span className="text-xs font-extrabold text-zinc-950 dark:text-zinc-100">
                    {item.label}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-[10px] font-mono text-zinc-600 dark:text-zinc-300">
                    {item.type}: {item.pattern}
                  </span>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {item.detail}
                  </span>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-extrabold border ${
                      item.healthy
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-400/50'
                        : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400 border-red-500/50'
                    }`}
                  >
                    {item.healthy ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : (
                      <XCircle className="w-3 h-3" />
                    )}
                    {item.healthy ? 'RUNNING' : 'DOWN'}
                  </span>
                  <button
                    type="button"
                    disabled={deleteBusyId === item.ruleId}
                    onClick={() => void handleDeleteWatch(item.ruleId)}
                    title={pick('Hapus aturan watch', 'Delete watch rule')}
                    className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-500 hover:text-red-600 hover:border-red-500/60 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom 2-Column Top CPU & Memory Consumers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Top CPU Consumers */}
        <div className="neo-card rounded-2xl overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Top CPU Consumers', 'Top CPU Consumers')}
            </h2>
          </div>

          <div className="overflow-x-auto">
            {topCpu.length === 0 ? (
              <div className="px-5 py-7 text-center text-xs text-zinc-500 dark:text-zinc-400">
                {pick('Belum ada data proses CPU.', 'No CPU process telemetry yet.')}
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                    <th className="py-2.5 px-4">{pick('Node', 'Node')}</th>
                    <th className="py-2.5 px-3">PID</th>
                    <th className="py-2.5 px-3">{pick('Process', 'Process')}</th>
                    <th className="py-2.5 px-4 text-right">CPU %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/80 text-xs">
                  {topCpu.map((p, idx) => (
                    <tr
                      key={`${p.nodeId}:cpu:${p.pid}:${idx}`}
                      className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40 transition-colors"
                    >
                      <td className="py-2.5 px-4">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800/80 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                          {p.nodeName}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {p.pid}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-zinc-950 dark:text-zinc-100 truncate max-w-[160px]">
                        {p.name}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-extrabold text-amber-600 dark:text-amber-400 tabular-nums whitespace-nowrap">
                        {p.cpuPercent.toFixed(2)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* Top Memory Consumers */}
        <div className="neo-card rounded-2xl overflow-hidden">
          <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Top Memory Consumers', 'Top Memory Consumers')}
            </h2>
          </div>

          <div className="overflow-x-auto">
            {topMemory.length === 0 ? (
              <div className="px-5 py-7 text-center text-xs text-zinc-500 dark:text-zinc-400">
                {pick('Belum ada data proses memori.', 'No memory process telemetry yet.')}
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                    <th className="py-2.5 px-4">{pick('Node', 'Node')}</th>
                    <th className="py-2.5 px-3">PID</th>
                    <th className="py-2.5 px-3">{pick('Process', 'Process')}</th>
                    <th className="py-2.5 px-4 text-right">RSS (MB)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/80 text-xs">
                  {topMemory.map((p, idx) => (
                    <tr
                      key={`${p.nodeId}:mem:${p.pid}:${idx}`}
                      className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40 transition-colors"
                    >
                      <td className="py-2.5 px-4">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800/80 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                          {p.nodeName}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                        {p.pid}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-zinc-950 dark:text-zinc-100 truncate max-w-[160px]">
                        {p.name}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                        {p.memoryMb.toFixed(1)} MB
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Add Process Watch Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-md p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                {pick('Tambah Process Watch', 'Add Process Watch')}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleAddWatch(e)} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                  {pick('Nama Label', 'Label')}
                </label>
                <input
                  type="text"
                  value={watchLabel}
                  onChange={(e) => setWatchLabel(e.target.value)}
                  placeholder="e.g. Nginx Web Server"
                  className="w-full h-9 px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    {pick('Tipe Pemeriksaan', 'Match Type')}
                  </label>
                  <select
                    value={watchType}
                    onChange={(e) =>
                      setWatchType(e.target.value === 'systemd' ? 'systemd' : 'keyword')
                    }
                    className="w-full h-9 px-2.5 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-semibold text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  >
                    <option value="systemd">Systemd Service</option>
                    <option value="keyword">Process Keyword</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    {pick('Target Node', 'Target Node')}
                  </label>
                  <select
                    value={watchNodeId}
                    onChange={(e) => setWatchNodeId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-semibold text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  >
                    <option value="all">{pick('Semua Node', 'All Nodes')}</option>
                    {allNodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} {n.isHub ? '(HUB)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                  {watchType === 'systemd'
                    ? pick('Nama Unit Systemd', 'Systemd Unit Name')
                    : pick('Kata Kunci Nama Proses', 'Process Keyword')}
                </label>
                <input
                  type="text"
                  required
                  value={watchPattern}
                  onChange={(e) => setWatchPattern(e.target.value)}
                  placeholder={watchType === 'systemd' ? 'nginx.service' : 'redis-server'}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                />
              </div>

              {modalError && (
                <p className="text-xs font-bold text-red-600 dark:text-red-400">{modalError}</p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="neo-btn-secondary px-4 py-2 rounded-xl text-xs font-bold"
                >
                  {pick('Batal', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={modalBusy || watchPattern.trim().length < 2}
                  className="neo-btn-primary px-4 py-2 rounded-xl text-xs font-extrabold disabled:opacity-50"
                >
                  {modalBusy ? pick('Menyimpan...', 'Saving...') : pick('Simpan Watch', 'Save Watch')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
