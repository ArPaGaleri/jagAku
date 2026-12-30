import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  Network,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { NetworkDefenseResponse } from '../types/system';

interface NetworkDefenseViewProps {
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export const NetworkDefenseView: React.FC<NetworkDefenseViewProps> = ({ authFetch }) => {
  const { pick } = useI18n();
  const [data, setData] = useState<NetworkDefenseResponse | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('all');
  const [ipInput, setIpInput] = useState<string>('');
  const [socketSearch, setSocketSearch] = useState<string>('');
  const [stateFilter, setStateFilter] = useState<'ALL' | 'LISTEN' | 'ESTAB' | 'OTHER'>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [busyWatch, setBusyWatch] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchNetworkDefense = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const qs =
          selectedNodeId !== 'all' ? `?nodeId=${encodeURIComponent(selectedNodeId)}` : '';
        const res = await authFetch(`/api/network-defense${qs}`);
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const json = (await res.json()) as NetworkDefenseResponse;
        setData(json);
      } catch (err) {
        setFeedback({
          type: 'err',
          text:
            (err as Error).message ||
            pick('Gagal memuat data socket & jaringan.', 'Failed to load network & socket data.'),
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [authFetch, pick, selectedNodeId]
  );

  useEffect(() => {
    void fetchNetworkDefense(false);
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchNetworkDefense(false);
    }, 8000);
    return () => clearInterval(timer);
  }, [fetchNetworkDefense]);

  const handleAddWatchlistIp = async (targetIp: string) => {
    const clean = targetIp.trim();
    if (!clean || busyWatch) return;
    setBusyWatch(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/network-defense/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: clean }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      if (targetIp === ipInput) {
        setIpInput('');
      }
      await fetchNetworkDefense(true);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: (err as Error).message || pick('Gagal menambahkan IP ke watchlist.', 'Failed to add IP.'),
      });
    } finally {
      setBusyWatch(false);
    }
  };

  const handleRemoveWatchlistIp = async (ip: string) => {
    if (busyWatch) return;
    setBusyWatch(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/network-defense/watchlist/${encodeURIComponent(ip)}`, {
        method: 'DELETE',
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      await fetchNetworkDefense(true);
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          (err as Error).message || pick('Gagal menghapus IP dari watchlist.', 'Failed to remove IP.'),
      });
    } finally {
      setBusyWatch(false);
    }
  };

  const nodes = data?.nodes ?? [];
  const watchlist = data?.watchlist ?? [];
  const highVolumeIps = data?.highVolumeIps ?? [];
  const sockets = data?.sockets ?? [];

  const filteredSockets = useMemo(() => {
    const q = socketSearch.trim().toLowerCase();
    return sockets.filter((s) => {
      const upper = s.state.toUpperCase();
      if (stateFilter === 'LISTEN' && upper !== 'LISTEN' && upper !== 'UNCONN') return false;
      if (stateFilter === 'ESTAB' && upper !== 'ESTAB') return false;
      if (
        stateFilter === 'OTHER' &&
        (upper === 'LISTEN' || upper === 'UNCONN' || upper === 'ESTAB')
      ) {
        return false;
      }
      if (!q) return true;
      const hay = `${s.nodeName} ${s.proto} ${s.state} ${s.localAddress} ${s.remoteAddress} ${s.process}`.toLowerCase();
      return hay.includes(q);
    });
  }, [sockets, socketSearch, stateFilter]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50">
            Network &amp; Socket Defense
          </h1>
          <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 mt-1">
            {pick(
              "Inspeksi socket 'ss -tunap' secara real-time, deteksi IP volume tinggi, dan pantau watchlist di seluruh node cluster.",
              "Real-time 'ss -tunap' socket inspection, brute-force IP detection, and IP watchlist across cluster nodes."
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchNetworkDefense(true)}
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
                {node.socketCount}
              </span>
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-2 ${
            feedback.type === 'err'
              ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="p-1">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="neo-card rounded-2xl p-4 sm:p-5">
          <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Active Sockets', 'Active Sockets')}
          </p>
          <p className="mt-2 font-mono text-2xl sm:text-3xl font-extrabold text-zinc-950 dark:text-zinc-50 tabular-nums">
            {data?.totalSockets ?? 0}
          </p>
        </div>

        <div className="neo-card rounded-2xl p-4 sm:p-5">
          <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Inbound (RX)', 'Inbound (RX)')}
          </p>
          <p className="mt-2 font-mono text-2xl sm:text-3xl font-extrabold text-violet-600 dark:text-violet-400 tabular-nums">
            {(data?.totalRxKbps ?? 0).toFixed(2)} KB/s
          </p>
        </div>

        <div className="neo-card rounded-2xl p-4 sm:p-5">
          <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Outbound (TX)', 'Outbound (TX)')}
          </p>
          <p className="mt-2 font-mono text-2xl sm:text-3xl font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums">
            {(data?.totalTxKbps ?? 0).toFixed(2)} KB/s
          </p>
        </div>

        <div className="neo-card rounded-2xl p-4 sm:p-5">
          <p className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Watched IP Blocklist', 'Watched IP Blocklist')}
          </p>
          <p className="mt-2 font-mono text-2xl sm:text-3xl font-extrabold text-red-600 dark:text-red-400 tabular-nums">
            {watchlist.length}
          </p>
        </div>
      </div>

      {/* Watchlist & High-Volume Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Left: IP Watchlist / Blocklist */}
        <div className="neo-card rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center gap-2">
            <Ban className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              IP Watchlist / Blocklist (Cluster Watchdog)
            </h2>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAddWatchlistIp(ipInput);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={ipInput}
              onChange={(e) => setIpInput(e.target.value)}
              placeholder="e.g. 203.0.113.45"
              className="flex-1 h-9 px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
            />
            <button
              type="submit"
              disabled={busyWatch || !ipInput.trim()}
              className="neo-btn-primary h-9 px-4 rounded-xl text-xs font-extrabold whitespace-nowrap disabled:opacity-50"
            >
              {pick('Add IP', 'Add IP')}
            </button>
          </form>

          {watchlist.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {pick(
                'Belum ada IP dalam watchlist. Tambahkan IP untuk memicu peringatan kritis saat aktivitas socket-nya terdeteksi.',
                'No IPs on watchlist. Add an IP to trigger critical alerts on matching socket activity.'
              )}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {watchlist.map((entry) => (
                <span
                  key={entry.ip}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-red-400/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 text-xs font-mono font-bold"
                >
                  <span>{entry.ip}</span>
                  <button
                    type="button"
                    disabled={busyWatch}
                    onClick={() => void handleRemoveWatchlistIp(entry.ip)}
                    aria-label={`Remove ${entry.ip}`}
                    className="p-0.5 rounded hover:bg-red-600 hover:text-white transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Right: High-Volume / Suspicious IPs (>= 20 sockets) */}
        <div className="neo-card rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-amber-500 dark:text-[#F5C518] shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick(
                'High-Volume / Suspicious IPs (≥ 20 sockets)',
                'High-Volume / Suspicious IPs (≥ 20 sockets)'
              )}
            </h2>
          </div>

          {highVolumeIps.length === 0 ? (
            <div className="rounded-xl border border-emerald-400/40 bg-emerald-50/70 dark:bg-emerald-950/20 px-3.5 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              {pick(
                'Tidak ada IP jarak jauh yang membuka ≥ 20 koneksi socket secara bersamaan.',
                'No remote IPs currently exceeding 20 concurrent socket connections.'
              )}
            </div>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
              {highVolumeIps.map((item) => (
                <div
                  key={`${item.nodeId}:${item.ip}`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-red-500/70 bg-red-50/70 dark:bg-red-950/30 px-3 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                      {item.nodeName}
                    </span>
                    <span className="font-mono text-xs font-extrabold text-zinc-950 dark:text-zinc-100 truncate">
                      {item.ip}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="font-mono text-xs font-bold text-red-700 dark:text-red-400 tabular-nums">
                      {item.connections} {pick('koneksi', 'connections')}
                    </span>
                    {item.watched ? (
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-600/20 text-red-700 dark:text-red-300 border border-red-500/40 text-[11px] font-extrabold">
                        <ShieldAlert className="w-3 h-3" />
                        Watched
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busyWatch}
                        onClick={() => void handleAddWatchlistIp(item.ip)}
                        className="neo-btn-primary inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold whitespace-nowrap"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Watchlist</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Live Socket Connections Table */}
      <div className="neo-card rounded-2xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-2">
            <Network className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <h2 className="font-display text-sm sm:text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Live Socket Connections', 'Live Socket Connections')} ({filteredSockets.length})
            </h2>
            {loading && !data && (
              <span className="text-[11px] text-zinc-400">{pick('Memuat...', 'Loading...')}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900">
              {(['ALL', 'LISTEN', 'ESTAB', 'OTHER'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStateFilter(st)}
                  className={`px-2 py-1 rounded-md text-[11px] font-extrabold transition-colors ${
                    stateFilter === st
                      ? 'bg-[#F5C518] text-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={socketSearch}
                onChange={(e) => setSocketSearch(e.target.value)}
                placeholder={pick('Filter IP, port, proses...', 'Filter IP, port, process...')}
                className="w-full h-8 pl-8 pr-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredSockets.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
              {pick(
                'Tidak ada koneksi socket yang cocok dengan filter saat ini.',
                'No live socket connections match the current filter.'
              )}
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                  <th className="py-2.5 px-4 sm:px-5">{pick('Node', 'Node')}</th>
                  <th className="py-2.5 px-4">Proto</th>
                  <th className="py-2.5 px-4">State</th>
                  <th className="py-2.5 px-4">Local Address</th>
                  <th className="py-2.5 px-4">Remote Address</th>
                  <th className="py-2.5 px-4 sm:px-5">Process</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/80 text-xs">
                {filteredSockets.map((sock, idx) => {
                  const stUpper = sock.state.toUpperCase();
                  const stateCls =
                    stUpper === 'LISTEN' || stUpper === 'UNCONN'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : stUpper === 'ESTAB'
                      ? 'text-amber-600 dark:text-[#F5C518]'
                      : 'text-zinc-600 dark:text-zinc-300';
                  return (
                    <tr
                      key={`${sock.nodeId}:${sock.proto}:${sock.localAddress}:${sock.remoteAddress}:${idx}`}
                      className="hover:bg-zinc-50 dark:hover:bg-zinc-900/40 transition-colors"
                    >
                      <td className="py-2.5 px-4 sm:px-5">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800/80 text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                          {sock.nodeName}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono font-extrabold text-zinc-900 dark:text-zinc-100">
                        {sock.proto}
                      </td>
                      <td className={`py-2.5 px-4 font-mono font-extrabold ${stateCls}`}>
                        {sock.state}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-zinc-800 dark:text-zinc-200 whitespace-nowrap">
                        {sock.localAddress}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-zinc-600 dark:text-zinc-300 whitespace-nowrap">
                        {sock.remoteAddress}
                      </td>
                      <td className="py-2.5 px-4 sm:px-5 font-mono text-zinc-500 dark:text-zinc-400">
                        {sock.process || '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
