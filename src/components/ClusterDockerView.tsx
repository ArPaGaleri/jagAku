import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  Clock,
  FileCode2,
  HardDrive,
  LayoutGrid,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Square,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type { RemoteContainerMetric, ServerNodeSummary } from '../types/system';
import { useI18n } from '../i18n';
import { formatBytes, formatDockerUptime, formatPortBadge } from '../utils/format';

interface ClusterDockerViewProps {
  clusterNodes: ServerNodeSummary[];
  onRefreshCluster: () => Promise<void>;
  onOpenNodeDetail: (nodeId: string) => void;
  onOpenNodeConfigs: (nodeId: string) => void;
  onViewContainerLog?: (nodeId: string, containerName: string) => void;
  nodeFilter?: string;
  onNodeFilterChange?: (nodeId: string) => void;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

type StatusFilter = 'all' | 'running' | 'stopped' | 'issue';
type ViewMode = 'grouped' | 'table';

interface EnrichedContainerRow {
  node: ServerNodeSummary;
  ct: RemoteContainerMetric;
  isRunning: boolean;
  isUnhealthy: boolean;
  isCrashLoop: boolean;
  hasIssue: boolean;
}

function getContainerSortRank(row: EnrichedContainerRow): number {
  if (row.isUnhealthy) return 0;
  if (row.isCrashLoop) return 1;
  if (row.ct.healthStatus === 'starting') return 2;
  if (row.isRunning) return 3;
  if (row.ct.status === 'paused') return 4;
  return 5;
}

function getNodeStatusMeta(
  status: ServerNodeSummary['status'],
  pick: <T>(idText: T, enText: T) => T
): {
  label: string;
  dotCls: string;
  textCls: string;
} {
  switch (status) {
    case 'critical':
      return {
        label: pick('Melebihi Batas', 'Critical'),
        dotCls: 'bg-red-500',
        textCls: 'text-red-600 dark:text-red-400',
      };
    case 'warning':
      return {
        label: pick('Peringatan', 'Warning'),
        dotCls: 'bg-amber-500',
        textCls: 'text-amber-700 dark:text-amber-400',
      };
    case 'disabled':
      return {
        label: pick('Nonaktif', 'Disabled'),
        dotCls: 'bg-zinc-400',
        textCls: 'text-zinc-500 dark:text-zinc-400',
      };
    case 'offline':
      return {
        label: 'Offline',
        dotCls: 'bg-zinc-400',
        textCls: 'text-zinc-500 dark:text-zinc-400',
      };
    default:
      return {
        label: 'Online',
        dotCls: 'bg-emerald-500',
        textCls: 'text-emerald-700 dark:text-emerald-400',
      };
  }
}

function getModeLabel(
  mode: ServerNodeSummary['mode'],
  pick: <T>(idText: T, enText: T) => T
): string {
  if (mode === 'push') return 'Push Agent';
  if (mode === 'pull') return 'Pull HTTPS';
  return pick('Host Lokal', 'Local Host');
}

export const ClusterDockerView: React.FC<ClusterDockerViewProps> = ({
  clusterNodes,
  onRefreshCluster,
  onOpenNodeDetail,
  onOpenNodeConfigs,
  onViewContainerLog,
  nodeFilter: controlledNodeFilter,
  onNodeFilterChange,
  authFetch,
}) => {
  const { pick } = useI18n();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [localNodeFilter, setLocalNodeFilter] = useState<string>('all');
  const nodeFilter = controlledNodeFilter ?? localNodeFilter;
  const setNodeFilter = (next: string) => {
    setLocalNodeFilter(next);
    onNodeFilterChange?.(next);
  };
  const [viewMode, setViewMode] = useState<ViewMode>('grouped');
  const [refreshing, setRefreshing] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pruneBusyNodeId, setPruneBusyNodeId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err' | 'pending';
    text: string;
  } | null>(null);

  const allRows = useMemo<EnrichedContainerRow[]>(() => {
    const rows: EnrichedContainerRow[] = [];
    for (const node of clusterNodes) {
      const list = node.metrics?.containers ?? [];
      for (const ct of list) {
        const isRunning = ct.status === 'running';
        const isUnhealthy = ct.healthStatus === 'unhealthy' || ct.healthStatus === 'restarting';
        const isCrashLoop = Boolean(ct.crashLoop) && !isUnhealthy;
        rows.push({
          node,
          ct,
          isRunning,
          isUnhealthy,
          isCrashLoop,
          hasIssue: isUnhealthy || isCrashLoop,
        });
      }
    }
    rows.sort((a, b) => {
      const rankDiff = getContainerSortRank(a) - getContainerSortRank(b);
      if (rankDiff !== 0) return rankDiff;
      const cpuDiff = (b.ct.cpuPercent || 0) - (a.ct.cpuPercent || 0);
      if (cpuDiff !== 0) return cpuDiff;
      return a.ct.name.localeCompare(b.ct.name);
    });
    return rows;
  }, [clusterNodes]);

  const kpi = useMemo(() => {
    let total = 0;
    let running = 0;
    let issues = 0;
    let reclaimableBytes = 0;
    let serversWithDocker = 0;

    for (const node of clusterNodes) {
      const list = node.metrics?.containers ?? [];
      if (list.length > 0 || node.metrics?.dockerDiskUsage) {
        serversWithDocker += 1;
      }
      reclaimableBytes += node.metrics?.dockerDiskUsage?.totalReclaimableBytes ?? 0;
    }
    for (const r of allRows) {
      total += 1;
      if (r.isRunning) running += 1;
      if (r.hasIssue) issues += 1;
    }

    return { total, running, issues, reclaimableBytes, serversWithDocker };
  }, [clusterNodes, allRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allRows.filter((row) => {
      if (nodeFilter !== 'all' && row.node.id !== nodeFilter) return false;
      if (statusFilter === 'running' && !row.isRunning) return false;
      if (statusFilter === 'stopped' && row.isRunning) return false;
      if (statusFilter === 'issue' && !row.hasIssue) return false;
      if (!q) return true;
      const portsText = (row.ct.ports ?? []).join(' ');
      return `${row.ct.name} ${row.ct.image} ${row.node.name} ${row.node.region} ${portsText}`
        .toLowerCase()
        .includes(q);
    });
  }, [allRows, search, statusFilter, nodeFilter]);

  const groupedByNode = useMemo(() => {
    const rowMap = new Map<string, EnrichedContainerRow[]>();
    for (const row of filteredRows) {
      const list = rowMap.get(row.node.id) ?? [];
      list.push(row);
      rowMap.set(row.node.id, list);
    }

    return clusterNodes
      .filter((node) => nodeFilter === 'all' || node.id === nodeFilter)
      .map((node) => {
        const totalNodeContainers = node.metrics?.containers ?? [];
        const runningCount = totalNodeContainers.filter((c) => c.status === 'running').length;
        const issueCount = totalNodeContainers.filter(
          (c) => c.healthStatus === 'unhealthy' || c.healthStatus === 'restarting' || c.crashLoop
        ).length;
        return {
          node,
          rows: rowMap.get(node.id) ?? [],
          totalCount: totalNodeContainers.length,
          runningCount,
          issueCount,
        };
      })
      .filter((group) => {
        if (search.trim() || statusFilter !== 'all') {
          return group.rows.length > 0;
        }
        return true;
      });
  }, [clusterNodes, filteredRows, nodeFilter, search, statusFilter]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshCluster();
    } finally {
      setRefreshing(false);
    }
  };

  const handleControl = async (
    node: ServerNodeSummary,
    ct: RemoteContainerMetric,
    action: 'start' | 'stop' | 'restart'
  ) => {
    const targetId = ct.id || ct.name;
    const key = `${node.id}:${targetId}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'container', targetId, action }),
      });
      const data = (await res.json()) as {
        command?: { status: string; message?: string };
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menjalankan kontrol container.');
      }
      await onRefreshCluster();
      setFeedback({
        type: data.command?.status === 'pending' ? 'pending' : 'ok',
        text:
          data.command?.message ||
          `Container ${ct.name} di ${node.name} (${action}) sedang diproses.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handlePruneCache = async (node: ServerNodeSummary) => {
    setPruneBusyNodeId(node.id);
    setFeedback(null);
    try {
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(node.id)}/docker-prune`,
        { method: 'POST' }
      );
      const data = (await res.json()) as {
        queued?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal membersihkan cache Docker.');
      }
      await onRefreshCluster();
      setFeedback({
        type: data.queued ? 'pending' : 'ok',
        text: data.message || `Pembersihan cache Docker di ${node.name} diproses.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setPruneBusyNodeId(null);
    }
  };

  const renderContainerRow = (row: EnrichedContainerRow, showServerCol: boolean) => {
    const { node, ct, isRunning, isUnhealthy, isCrashLoop } = row;
    const targetId = ct.id || ct.name;
    const busy = busyKey === `${node.id}:${targetId}`;
    const uptimeLabel = ct.uptime
      ? formatDockerUptime(ct.uptime, undefined, ct.status) ?? ct.uptime
      : null;
    const ports = ct.ports ?? [];

    return (
      <tr
        key={`${node.id}:${ct.id || ct.name}`}
        className={
          isUnhealthy
            ? 'bg-red-50/70 dark:bg-red-950/20 hover:bg-red-50 dark:hover:bg-red-950/30'
            : isCrashLoop
            ? 'bg-amber-50/60 dark:bg-amber-950/15 hover:bg-amber-50 dark:hover:bg-amber-950/25'
            : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
        }
      >
        {showServerCol && (
          <td className="py-2.5 px-4 whitespace-nowrap font-sans">
            <button
              type="button"
              onClick={() => onOpenNodeDetail(node.id)}
              className="text-left group"
            >
              <span className="inline-flex items-center gap-1.5 font-bold text-zinc-950 dark:text-zinc-100 group-hover:underline decoration-[#F5C518] decoration-2">
                <span className={`w-1.5 h-1.5 rounded-full ${getNodeStatusMeta(node.status, pick).dotCls}`} />
                <span>{node.name}</span>
              </span>
              <span className="block text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                {getModeLabel(node.mode, pick)}
              </span>
            </button>
          </td>
        )}
        <td className="py-2.5 px-4 font-sans">
          <p className="font-bold text-zinc-950 dark:text-zinc-100">{ct.name}</p>
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate max-w-[260px]">
            {ct.image}
          </p>
        </td>
        <td className="py-2.5 px-3">
          {ports.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1 max-w-[200px]">
              {ports.slice(0, 3).map((p) => (
                <span
                  key={p}
                  className="inline-flex items-center px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/90 border border-zinc-200 dark:border-zinc-700 text-[10px] font-mono text-zinc-700 dark:text-zinc-300"
                  title={p}
                >
                  {formatPortBadge(p)}
                </span>
              ))}
              {ports.length > 3 && (
                <span
                  className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400"
                  title={ports.join(', ')}
                >
                  +{ports.length - 3}
                </span>
              )}
            </div>
          ) : (
            <span className="text-[11px] font-mono text-zinc-400">-</span>
          )}
        </td>
        <td className="py-2.5 px-3 whitespace-nowrap">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`font-bold ${
                isUnhealthy
                  ? 'text-red-600 dark:text-red-400'
                  : isRunning
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : ct.status === 'paused'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              {ct.status}
            </span>
            {ct.healthStatus === 'unhealthy' && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800">
                Unhealthy
              </span>
            )}
            {ct.healthStatus === 'restarting' && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800">
                Restarting
              </span>
            )}
            {ct.healthStatus === 'starting' && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                Starting
              </span>
            )}
            {ct.healthStatus === 'healthy' && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                Healthy
              </span>
            )}
            {isCrashLoop && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                Crash Loop
              </span>
            )}
          </div>
          {uptimeLabel && (
            <div
              className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400"
              title={ct.rawStatus || uptimeLabel}
            >
              <Clock className="w-3 h-3 shrink-0" />
              <span>{uptimeLabel}</span>
            </div>
          )}
        </td>
        <td className="py-2.5 px-3 text-right whitespace-nowrap font-mono tabular-nums">
          <div className="font-bold text-zinc-900 dark:text-zinc-100">
            {(ct.cpuPercent || 0).toFixed(1)}%
          </div>
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {ct.memoryMb || 0} MB
          </div>
        </td>
        <td className="py-2.5 px-4 text-right whitespace-nowrap">
          <div className="inline-flex items-center gap-1">
            {onViewContainerLog && (
              <button
                type="button"
                onClick={() => onViewContainerLog(node.id, ct.name)}
                className="neo-btn-secondary px-2 py-1 text-[11px] font-sans font-bold rounded-lg"
                title={pick(`Lihat log ${ct.name}`, `View logs for ${ct.name}`)}
              >
                Log
              </button>
            )}
            {isRunning ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleControl(node, ct, 'restart')}
                  className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                  title={`Restart ${ct.name}`}
                  aria-label={`Restart ${ct.name}`}
                >
                  <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleControl(node, ct, 'stop')}
                  className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                  title={`${pick('Matikan', 'Stop')} ${ct.name}`}
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>{pick('Matikan', 'Stop')}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleControl(node, ct, 'start')}
                className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                title={`${pick('Jalankan', 'Start')} ${ct.name}`}
              >
                <Play className="w-3 h-3 fill-current" />
                <span>{pick('Jalankan', 'Start')}</span>
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-5">
      {/* 4-Card KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Total Container', 'Total Containers')}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
            {kpi.total}
          </p>
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
            {pick(
              `${kpi.serversWithDocker}/${clusterNodes.length} server aktif Docker`,
              `${kpi.serversWithDocker}/${clusterNodes.length} servers with Docker`
            )}
          </p>
        </div>
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Container Aktif', 'Running Containers')}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
            {kpi.running}
          </p>
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
            {pick(
              `${kpi.total - kpi.running} berhenti / dijeda`,
              `${kpi.total - kpi.running} stopped / paused`
            )}
          </p>
        </div>
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            Unhealthy / Crash Loop
          </p>
          <p
            className={`mt-1 font-display text-2xl font-extrabold tabular-nums ${
              kpi.issues > 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-zinc-950 dark:text-zinc-50'
            }`}
          >
            {kpi.issues}
          </p>
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
            {kpi.issues > 0
              ? pick('Perlu pengecekan segera', 'Requires attention')
              : pick('Semua terpantau sehat', 'All containers healthy')}
          </p>
        </div>
        <div className="neo-card rounded-2xl p-4">
          <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
            {pick('Sisa Cache Docker', 'Reclaimable Cache')}
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
            {formatBytes(kpi.reclaimableBytes)}
          </p>
          <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
            {pick('Dapat dibersihkan aman', 'Safe to prune')}
          </p>
        </div>
      </div>

      {/* Toolbar: Search, Status Filter, View Switch, Server Filter */}
      <div className="neo-card rounded-2xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={pick(
                  'Cari container, image, port, atau server...',
                  'Search containers, images, ports, or servers...'
                )}
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: pick('Semua', 'All') },
                  { id: 'running', label: pick('Aktif', 'Running') },
                  { id: 'stopped', label: pick('Mati / Dijeda', 'Stopped / Paused') },
                  {
                    id: 'issue',
                    label: `${pick('Bermasalah', 'Issues')}${kpi.issues > 0 ? ` (${kpi.issues})` : ''}`,
                  },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap transition-colors ${
                    statusFilter === f.id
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
                onClick={() => setViewMode('grouped')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                  viewMode === 'grouped'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>{pick('Per Server', 'By Server')}</span>
              </button>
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
                <span>{pick('Semua Tabel', 'All Table')}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
              title={pick(
                'Muat ulang daftar container semua server',
                'Refresh container list across all servers'
              )}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{pick('Segarkan', 'Refresh')}</span>
            </button>
          </div>
        </div>

        {/* Server Quick Filter */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <span className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400 mr-1 inline-flex items-center gap-1">
            <Server className="w-3 h-3" />
            <span>Server:</span>
          </span>
          <button
            type="button"
            onClick={() => setNodeFilter('all')}
            className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border transition-colors ${
              nodeFilter === 'all'
                ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                : 'bg-[#FAF9F6] dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900'
            }`}
          >
            {pick('Semua', 'All')} ({kpi.running}/{kpi.total})
          </button>
          {clusterNodes.map((node) => {
            const list = node.metrics?.containers ?? [];
            const run = list.filter((c) => c.status === 'running').length;
            const st = getNodeStatusMeta(node.status, pick);
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => setNodeFilter(node.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold rounded-lg border transition-colors ${
                  nodeFilter === node.id
                    ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                    : 'bg-[#FAF9F6] dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${st.dotCls}`} />
                <span>{node.name}</span>
                <span className="font-mono text-[10px] opacity-80">
                  {run}/{list.length}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {feedback && (
        <div
          className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : feedback.type === 'pending'
              ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
              : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-1 rounded hover:bg-black/5"
            aria-label="Tutup pesan"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Content */}
      {viewMode === 'grouped' ? (
        groupedByNode.length === 0 ? (
          <div className="neo-card rounded-2xl p-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
            {pick(
              'Tidak ada server atau container yang cocok dengan filter saat ini.',
              'No servers or containers match the current filter.'
            )}
          </div>
        ) : (
          <div className="space-y-5">
            {groupedByNode.map(({ node, rows, totalCount, runningCount, issueCount }) => {
              const st = getNodeStatusMeta(node.status, pick);
              const dockerDf = node.metrics?.dockerDiskUsage;
              const pruneBusy = pruneBusyNodeId === node.id;

              return (
                <section key={node.id} className="neo-card rounded-2xl overflow-hidden">
                  {/* Server Card Header */}
                  <div className="px-5 py-3.5 border-b-2 border-zinc-900 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <span className="p-2 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 shrink-0">
                        <Box className="w-4 h-4 text-zinc-700 dark:text-zinc-200" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                            {node.name}
                          </h2>
                          <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${st.textCls}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${st.dotCls}`} />
                            <span>{st.label}</span>
                          </span>
                          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-bold">
                            {runningCount}/{totalCount} {pick('Aktif', 'Running')}
                          </span>
                          {issueCount > 0 && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded border border-red-400/70 bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300">
                              <AlertTriangle className="w-3 h-3" />
                              <span>{issueCount} {pick('Bermasalah', 'Issues')}</span>
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                          {node.region} · {getModeLabel(node.mode, pick)}
                          {node.metrics?.hostname ? ` · ${node.metrics.hostname}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {dockerDf && node.mode !== 'pull' && (
                        <button
                          type="button"
                          disabled={pruneBusy}
                          onClick={() => void handlePruneCache(node)}
                          className="neo-btn-secondary px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                          title={pick(
                            'Hapus build cache & dangling image Docker yang tidak terpakai',
                            'Prune unused Docker build cache & dangling images'
                          )}
                        >
                          <Trash2 className={`w-3 h-3 ${pruneBusy ? 'animate-pulse text-amber-600' : ''}`} />
                          <span>
                            {pruneBusy
                              ? pick('Membersihkan...', 'Pruning...')
                              : `${pick('Bersihkan Cache', 'Prune Cache')} (${formatBytes(dockerDf.totalReclaimableBytes)})`}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenNodeDetail(node.id)}
                        className="neo-btn-secondary px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1"
                      >
                        <Activity className="w-3 h-3" />
                        <span>{pick('Detail', 'Details')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenNodeConfigs(node.id)}
                        className="neo-btn-secondary px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1"
                      >
                        <FileCode2 className="w-3 h-3" />
                        <span>{pick('Compose & Log', 'Compose & Logs')}</span>
                      </button>
                    </div>
                  </div>

                  {/* Container Table */}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4 font-extrabold">Container &amp; Image</th>
                          <th className="py-2.5 px-3 font-extrabold">Port</th>
                          <th className="py-2.5 px-3 font-extrabold">Status</th>
                          <th className="py-2.5 px-3 text-right font-extrabold">CPU / RAM</th>
                          <th className="py-2.5 px-4 text-right font-extrabold">
                            {pick('Kontrol', 'Actions')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                        {rows.map((row) => renderContainerRow(row, false))}
                        {rows.length === 0 && (
                          <tr>
                            <td
                              colSpan={5}
                              className="py-7 text-center font-sans text-zinc-500 dark:text-zinc-400"
                            >
                              {node.status === 'offline'
                                ? pick(
                                    'Server sedang offline — menunggu heartbeat terbaru.',
                                    'Server is offline — waiting for latest heartbeat.'
                                  )
                                : pick(
                                    'Belum ada container Docker yang dilaporkan oleh server ini.',
                                    'No Docker containers reported by this server yet.'
                                  )}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Optional Docker Disk Usage Footer */}
                  {dockerDf && (
                    <div className="px-5 py-2.5 border-t border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-900/50 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-zinc-600 dark:text-zinc-300">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="inline-flex items-center gap-1 font-sans font-bold text-zinc-700 dark:text-zinc-200">
                          <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
                          <span>{pick('Ruang Docker:', 'Docker Space:')}</span>
                        </span>
                        <span>
                          Images{dockerDf.imagesCount !== undefined ? ` (${dockerDf.imagesCount})` : ''}:{' '}
                          <strong>{formatBytes(dockerDf.imagesSizeBytes)}</strong>
                        </span>
                        <span>
                          Containers{dockerDf.containersCount !== undefined ? ` (${dockerDf.containersCount})` : ''}:{' '}
                          <strong>{formatBytes(dockerDf.containersSizeBytes)}</strong>
                        </span>
                        <span>
                          Volumes{dockerDf.volumesCount !== undefined ? ` (${dockerDf.volumesCount})` : ''}:{' '}
                          <strong>{formatBytes(dockerDf.volumesSizeBytes)}</strong>
                        </span>
                        <span>
                          Build Cache: <strong>{formatBytes(dockerDf.buildCacheSizeBytes)}</strong>
                        </span>
                      </div>
                      <span>
                        {pick('Sisa dapat dibersihkan:', 'Reclaimable:')}{' '}
                        <strong
                          className={
                            dockerDf.totalReclaimableBytes > 0
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-zinc-700 dark:text-zinc-200'
                          }
                        >
                          {formatBytes(dockerDf.totalReclaimableBytes)}
                        </strong>
                      </span>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )
      ) : (
        /* Flat Unified Table Across All Servers */
        <div className="neo-card rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-600 dark:text-zinc-400">
                  <th className="py-3 px-4 font-extrabold">Server</th>
                  <th className="py-3 px-4 font-extrabold">Container &amp; Image</th>
                  <th className="py-3 px-3 font-extrabold">Port</th>
                  <th className="py-3 px-3 font-extrabold">Status</th>
                  <th className="py-3 px-3 text-right font-extrabold">CPU / RAM</th>
                  <th className="py-3 px-4 text-right font-extrabold">
                    {pick('Kontrol', 'Actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                {filteredRows.map((row) => renderContainerRow(row, true))}
                {filteredRows.length === 0 && (
                  <tr>
                    <td
                      colSpan={6}
                      className="py-10 text-center font-sans text-zinc-500 dark:text-zinc-400"
                    >
                      {pick(
                        'Tidak ada container Docker yang cocok dengan filter pencarian saat ini.',
                        'No Docker containers match the current search filter.'
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
