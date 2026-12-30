import React from 'react';
import { Bell, BarChart3 } from 'lucide-react';
import type {
  ContainerItem,
  ServerNodeSummary,
  SystemMetrics,
  TelemetryPoint,
} from '../types/system';
import type { NavTab } from './TopBar';
import { RadialRingGauge, SparklineChart } from './Charts';
import { useI18n } from '../i18n';
import { formatBytes, formatDuration, formatSpeedKbps, getPrimaryLocalIp } from '../utils/format';

interface OverviewViewProps {
  metrics: SystemMetrics | null;
  history: TelemetryPoint[];
  containers: ContainerItem[];
  clusterNodes: ServerNodeSummary[];
  alertEnabled: boolean;
  onNavigate: (tab: NavTab, folderPath?: string) => void;
  onOpenMonitorSubTab: (subTab: 'cluster' | 'telemetry' | 'alerts') => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  metrics,
  history,
  containers,
  clusterNodes,
  alertEnabled,
  onNavigate,
  onOpenMonitorSubTab,
}) => {
  const { pick } = useI18n();
  const cpuSeries = history.map((h) => h.cpuPercent);
  const memSeries = history.map((h) => h.memoryPercent);
  const netSeries = history.map((h) => h.rxKbps + h.txKbps);

  const runningCount = containers.filter((c) => c.status === 'running').length;
  const totalContainerRamMb = containers
    .filter((c) => c.status === 'running')
    .reduce((acc, c) => acc + c.memoryMb, 0);

  return (
    <div className="space-y-8">
      {/* Host Hero Summary (no server image, clean full-width header card) */}
      <section className="neo-card rounded-2xl p-6 lg:p-8 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="min-w-0">
          <p className="text-xs font-bold tracking-wide text-[#B88200] dark:text-[#F5C518]">
            {pick('Pusat Kendali Server Rumah', 'Home & Cloud Infrastructure Hub')}
          </p>
          <h1 className="mt-2 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-950 dark:text-zinc-50 leading-snug text-balance">
            {pick('Pantau Semua', 'Monitor All')}{' '}
            <span className="inline-block -rotate-1 bg-[#F5C518] text-zinc-950 px-2.5 py-0.5 border-2 border-zinc-950 shadow-[3px_3px_0px_#18181b]">
              {pick('Node & Server', 'Nodes & Servers')}
            </span>{' '}
            {pick('Dalam Satu Dasbor', 'In One Dashboard')}
          </h1>
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-200">
              {metrics?.hostname ?? 'localhost'}
            </span>
            {getPrimaryLocalIp(metrics) && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-200">
                  IP {getPrimaryLocalIp(metrics)}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{metrics?.platform ?? 'Linux x86_64'}</span>
            {metrics?.cpu.model && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {metrics.cpu.model} ({metrics.cpu.cores} Core)
                </span>
              </>
            )}
            {metrics && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  Uptime {formatDuration(metrics.uptimeSeconds)}
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {pick(
                `${runningCount} dari ${containers.length} container host aktif (${totalContainerRamMb} MB)`,
                `${runningCount} of ${containers.length} host containers active (${totalContainerRamMb} MB)`
              )}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('monitor')}
            className="neo-btn-primary inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>{pick('Detail Metrik', 'Metric Details')}</span>
          </button>
        </div>
      </section>

      {/* 4-Column Real-Time KPI Strip */}
      <section
        aria-label={pick('Ringkasan sumber daya sistem', 'System resource summary')}
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <div className="neo-card rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400">
                {pick('Penggunaan CPU', 'CPU Usage')}
              </span>
              <div className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                {metrics ? `${metrics.cpu.usagePercent.toFixed(1)}%` : '—'}
              </div>
              <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {metrics?.cpu.cores ?? 0} Core · Load {metrics?.cpu.loadAvg[0].toFixed(2) ?? '0.00'}
              </p>
            </div>
            <RadialRingGauge
              percent={metrics?.cpu.usagePercent ?? 0}
              color="#F5C518"
              size={54}
            />
          </div>
          <div className="mt-3">
            <SparklineChart values={cpuSeries} max={100} strokeColor="#D97706" height={34} />
          </div>
        </div>

        <div className="neo-card rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400">
                {pick('Memori (RAM)', 'Memory (RAM)')}
              </span>
              <div className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                {metrics ? `${metrics.memory.usagePercent.toFixed(1)}%` : '—'}
              </div>
              <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {metrics
                  ? `${formatBytes(metrics.memory.usedBytes)} / ${formatBytes(
                      metrics.memory.totalBytes
                    )}`
                  : '—'}
              </p>
            </div>
            <RadialRingGauge
              percent={metrics?.memory.usagePercent ?? 0}
              color="#16A34A"
              size={54}
            />
          </div>
          <div className="mt-3">
            <SparklineChart values={memSeries} max={100} strokeColor="#16A34A" height={34} />
          </div>
        </div>

        <div className="neo-card rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400">
                {pick('Kapasitas Storage', 'Storage Capacity')}
              </span>
              <div className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                {metrics ? `${metrics.storage.usagePercent.toFixed(1)}%` : '—'}
              </div>
              <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                {metrics
                  ? pick(
                      `${formatBytes(metrics.storage.availableBytes)} tersedia`,
                      `${formatBytes(metrics.storage.availableBytes)} free`
                    )
                  : '—'}
                {(() => {
                  const rootPart =
                    metrics?.storage.partitions?.find((p) => p.mount === (metrics?.storage.mount ?? '/')) ??
                    metrics?.storage.partitions?.[0];
                  const inodePct = rootPart?.inodeUsagePercent;
                  const disks = metrics?.storage.diskHealth ?? [];
                  const hasFail = disks.some((d) => d.health === 'FAILED');
                  const hasWarn = disks.some((d) => d.health === 'WARNING');
                  return (
                    <>
                      {typeof inodePct === 'number' && (rootPart?.inodeTotal ?? 0) > 0 && (
                        <>
                          {' · '}
                          <span
                            className={
                              inodePct >= 90
                                ? 'text-red-600 dark:text-red-400 font-bold'
                                : inodePct >= 80
                                ? 'text-amber-600 dark:text-amber-400 font-bold'
                                : ''
                            }
                          >
                            Inode {inodePct.toFixed(1)}%
                          </span>
                        </>
                      )}
                      {disks.length > 0 && (
                        <>
                          {' · '}
                          <span
                            className={
                              hasFail
                                ? 'text-red-600 dark:text-red-400 font-bold'
                                : hasWarn
                                ? 'text-amber-600 dark:text-amber-400 font-bold'
                                : 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            }
                          >
                            S.M.A.R.T {hasFail ? 'FAIL' : hasWarn ? 'WARN' : 'OK'}
                          </span>
                        </>
                      )}
                    </>
                  );
                })()}
              </p>
            </div>
            <RadialRingGauge
              percent={metrics?.storage.usagePercent ?? 0}
              color="#0284C7"
              size={54}
            />
          </div>
          <div className="mt-4">
            <div className="w-full h-2.5 bg-zinc-100 dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-600 rounded-full overflow-hidden flex">
              <div
                className="h-full bg-[#F5C518] transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.max(4, metrics?.storage.usagePercent ?? 0))}%`,
                }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
              <span>
                {pick('Terpakai', 'Used')}: {metrics ? formatBytes(metrics.storage.usedBytes) : '—'}
              </span>
              <span>Total: {metrics ? formatBytes(metrics.storage.totalBytes) : '—'}</span>
            </div>
          </div>
        </div>

        <div className="neo-card rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400">
                {pick('Lalu Lintas Jaringan', 'Network Traffic')}
              </span>
              <div className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                {metrics ? formatSpeedKbps(metrics.network.rxRateKbps) : '—'}
              </div>
              <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                TX {metrics ? formatSpeedKbps(metrics.network.txRateKbps) : '—'} ·{' '}
                {metrics?.network.interfaces.length ?? 0}{' '}
                {pick('Interface', 'Interfaces')}
              </p>
              {metrics?.network.traffic && (
                <p className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  {pick('Hari ini', 'Today')}:{' '}
                  {formatBytes(
                    metrics.network.traffic.todayRxBytes + metrics.network.traffic.todayTxBytes
                  )}{' '}
                  · {pick('Bulan', 'Month')}:{' '}
                  {formatBytes(
                    metrics.network.traffic.monthRxBytes + metrics.network.traffic.monthTxBytes
                  )}
                </p>
              )}
              {metrics?.network.ping && (
                <p className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  Ping ({metrics.network.ping.target}):{' '}
                  {metrics.network.ping.avgMs !== null
                    ? `${metrics.network.ping.avgMs.toFixed(1)} ms`
                    : 'Timeout'}{' '}
                  · Loss {metrics.network.ping.packetLossPercent.toFixed(0)}%
                </p>
              )}
            </div>
          </div>
          <div className="mt-3">
            <SparklineChart values={netSeries} max={50} strokeColor="#7C3AED" height={34} />
          </div>
        </div>
      </section>

      {/* Multi-Server Cluster & Telegram Summary (display ALL servers) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Cluster Multi-Server & Peringatan Telegram', 'Multi-Server Cluster & Telegram Alerts')}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              {pick(
                `Pantau beban semua node (${clusterNodes.length} server) dalam satu jaringan · Notifikasi Telegram:`,
                `Monitor load across all nodes (${clusterNodes.length} servers) in one network · Telegram Alerts:`
              )}{' '}
              <span className="font-bold text-zinc-900 dark:text-zinc-200">
                {alertEnabled ? pick('Aktif', 'Enabled') : pick('Belum diaktifkan', 'Disabled')}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenMonitorSubTab('alerts')}
              className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>{pick('Atur Telegram', 'Telegram Settings')}</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenMonitorSubTab('cluster')}
              className="neo-btn-primary px-3 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
            >
              {pick(`Kelola Server (${clusterNodes.length})`, `Manage Servers (${clusterNodes.length})`)}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[...clusterNodes]
            .sort((a, b) => {
              const aDisabled = Boolean(a.disabled || a.status === 'disabled');
              const bDisabled = Boolean(b.disabled || b.status === 'disabled');
              if (aDisabled !== bDisabled) return aDisabled ? 1 : -1;
              return a.name.localeCompare(b.name, 'id', { numeric: true, sensitivity: 'base' });
            })
            .map((node) => {
            const m = node.metrics;
            const isDisabled = Boolean(node.disabled || node.status === 'disabled');
            const statusText = isDisabled
              ? pick('Nonaktif', 'Disabled')
              : node.status === 'critical'
              ? pick('Melebihi Batas', 'Critical')
              : node.status === 'warning'
              ? pick('Mendekati Limit', 'Warning')
              : node.status === 'offline'
              ? 'Offline'
              : 'Online';
            const statusColor = isDisabled
              ? 'text-zinc-500 dark:text-zinc-400'
              : node.status === 'critical'
              ? 'text-red-600 dark:text-red-400'
              : node.status === 'warning'
              ? 'text-amber-700 dark:text-amber-400'
              : node.status === 'offline'
              ? 'text-zinc-500 dark:text-zinc-400'
              : 'text-emerald-700 dark:text-emerald-400';

            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onOpenMonitorSubTab('cluster')}
                className={`neo-card text-left rounded-2xl p-4 transition-transform hover:-translate-y-0.5 ${
                  isDisabled ? 'opacity-65' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                      {node.name}
                    </p>
                    <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate flex items-center gap-1 flex-wrap">
                      <span>
                        {node.region} · {node.mode === 'local' ? pick('Host Lokal', 'Local Host') : node.mode.toUpperCase()}
                        {getPrimaryLocalIp(m) ? ` · ${getPrimaryLocalIp(m)}` : ''}
                      </span>
                      {node.mode === 'push' && node.agentInfo?.needsUpdate && (
                        <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-400/50">
                          Update Script
                        </span>
                      )}
                    </p>
                  </div>
                  <span className={`text-xs font-bold whitespace-nowrap shrink-0 ${statusColor}`}>
                    {statusText}
                  </span>
                </div>

                {(() => {
                  const cpuPct = m?.cpu.usagePercent ?? 0;
                  const memPct = m?.memory.usagePercent ?? 0;
                  const diskPct = m?.storage.usagePercent ?? 0;

                  const hist = node.history.slice(-24);
                  const cpuHist = hist.map((p) => p.cpuPercent);
                  const memHist = hist.map((p) => p.memoryPercent);

                  const barColor = (pct: number, warnAt = 75, critAt = 90) => {
                    if (pct >= critAt) return { bar: 'bg-red-500', stroke: '#DC2626', text: 'text-red-600 dark:text-red-400' };
                    if (pct >= warnAt) return { bar: 'bg-amber-500', stroke: '#D97706', text: 'text-amber-700 dark:text-amber-400' };
                    return { bar: 'bg-emerald-500', stroke: '#10B981', text: 'text-zinc-950 dark:text-zinc-100' };
                  };

                  const cpuStyle = barColor(cpuPct, 75, 90);
                  const memStyle = barColor(memPct, 75, 90);
                  const diskStyle = barColor(diskPct, 80, 90);

                  return (
                    <div className="mt-3 pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5 text-xs font-mono tabular-nums">
                      {/* CPU */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-sans font-bold text-zinc-500 dark:text-zinc-400">
                            CPU{m?.cpu.cores ? ` (${m.cpu.cores}c)` : ''}
                          </span>
                          <span className={`font-bold ${m ? cpuStyle.text : 'text-zinc-400'}`}>
                            {m ? `${cpuPct.toFixed(1)}%` : '—'}
                          </span>
                        </div>
                        <div className={m && cpuHist.length > 1 ? 'grid grid-cols-2 gap-3 items-center' : 'block'}>
                          <div className="min-w-0 w-full h-2 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${m ? cpuStyle.bar : 'bg-zinc-400'}`}
                              style={{ width: `${m ? Math.min(100, Math.max(2, cpuPct)) : 0}%` }}
                            />
                          </div>
                          {m && cpuHist.length > 1 && (
                            <div className="min-w-0 w-full overflow-hidden rounded-sm">
                              <SparklineChart
                                values={cpuHist}
                                max={100}
                                strokeColor={cpuStyle.stroke}
                                height={20}
                                stretch
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      {/* RAM */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-sans font-bold text-zinc-500 dark:text-zinc-400">
                            RAM
                          </span>
                          <span className="flex items-center gap-1.5 whitespace-nowrap">
                            {m && (
                              <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                {formatBytes(m.memory.usedBytes)} / {formatBytes(m.memory.totalBytes)}
                              </span>
                            )}
                            <span className={`font-bold ${m ? memStyle.text : 'text-zinc-400'}`}>
                              {m ? `${memPct.toFixed(1)}%` : '—'}
                            </span>
                          </span>
                        </div>
                        <div className={m && memHist.length > 1 ? 'grid grid-cols-2 gap-3 items-center' : 'block'}>
                          <div className="min-w-0 w-full h-2 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${m ? memStyle.bar : 'bg-zinc-400'}`}
                              style={{ width: `${m ? Math.min(100, Math.max(2, memPct)) : 0}%` }}
                            />
                          </div>
                          {m && memHist.length > 1 && (
                            <div className="min-w-0 w-full overflow-hidden rounded-sm">
                              <SparklineChart
                                values={memHist}
                                max={100}
                                strokeColor={memStyle.stroke}
                                height={20}
                                stretch
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Disk */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-sans font-bold text-zinc-500 dark:text-zinc-400">
                            Disk
                          </span>
                          <span className="flex items-center gap-1.5 whitespace-nowrap">
                            {m && (
                              <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                {formatBytes(m.storage.usedBytes)} / {formatBytes(m.storage.totalBytes)}
                              </span>
                            )}
                            <span className={`font-bold ${m ? diskStyle.text : 'text-zinc-400'}`}>
                              {m ? `${diskPct.toFixed(1)}%` : '—'}
                            </span>
                          </span>
                        </div>
                        <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${m ? diskStyle.bar : 'bg-zinc-400'}`}
                            style={{ width: `${m ? Math.min(100, Math.max(2, diskPct)) : 0}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })()}
                {m?.network.ping && (
                  <div className="mt-2.5 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70 flex items-center justify-between text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                    <span>Ping ({m.network.ping.target})</span>
                    <span
                      className={`font-bold ${
                        m.network.ping.packetLossPercent > 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-zinc-800 dark:text-zinc-200'
                      }`}
                    >
                      {m.network.ping.avgMs !== null ? `${m.network.ping.avgMs.toFixed(1)} ms` : 'Timeout'} ·{' '}
                      Loss {m.network.ping.packetLossPercent.toFixed(0)}%
                    </span>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
