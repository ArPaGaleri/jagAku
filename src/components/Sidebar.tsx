import React from 'react';
import {
  LayoutDashboard,
  Box,
  Cpu,
  FolderOpen,
  Activity,
  FileCode2,
  Globe,
  Terminal,
  Sun,
  Moon,
  HardDrive,
  X,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  KeyRound,
  Network,
  Database,
  Bell,
} from 'lucide-react';
import type { NavTab } from './TopBar';
import { BrandLogo } from './BrandLogo';
import { PWAInstallButton } from './PWAControls';
import { useI18n } from '../i18n';
import { APP_VERSION } from '../version';
import type { SystemMetrics } from '../types/system';
import { formatBytes, formatDuration, getPrimaryLocalIp } from '../utils/format';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  isNginxActive?: boolean;
  onOpenNginx?: () => void;
  isPm2Active?: boolean;
  onOpenPm2?: () => void;
  isClusterDockerActive?: boolean;
  onOpenClusterDocker?: () => void;
  clusterRunningContainers?: number;
  clusterTotalContainers?: number;
  isTerminalActive?: boolean;
  onOpenTerminal?: () => void;
  isUptimeActive?: boolean;
  onOpenUptime?: () => void;
  uptimeUpCount?: number;
  uptimeTotalCount?: number;
  isIncidentsActive?: boolean;
  onOpenIncidents?: () => void;
  openIncidentsCount?: number;
  isAuthAuditActive?: boolean;
  onOpenAuthAudit?: () => void;
  activeSessionsCount?: number;
  isNetworkActive?: boolean;
  onOpenNetwork?: () => void;
  activeSocketsCount?: number;
  isProcessDbActive?: boolean;
  onOpenProcessDb?: () => void;
  watchedProcessCount?: number;
  isAlertsActive?: boolean;
  onOpenAlerts?: () => void;
  alertsEnabled?: boolean;
  metrics: SystemMetrics | null;
  runningContainers: number;
  totalContainers: number;
  onlineNodes: number;
  totalNodes: number;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  authUsername: string;
  onOpenSecurity2FA?: () => void;
  onLogout: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  isNginxActive = false,
  onOpenNginx,
  isPm2Active = false,
  onOpenPm2,
  isClusterDockerActive = false,
  onOpenClusterDocker,
  clusterRunningContainers = 0,
  clusterTotalContainers = 0,
  isTerminalActive = false,
  onOpenTerminal,
  isUptimeActive = false,
  onOpenUptime,
  uptimeUpCount = 0,
  uptimeTotalCount = 0,
  isIncidentsActive = false,
  onOpenIncidents,
  openIncidentsCount = 0,
  isAuthAuditActive = false,
  onOpenAuthAudit,
  activeSessionsCount = 0,
  isNetworkActive = false,
  onOpenNetwork,
  activeSocketsCount = 0,
  isProcessDbActive = false,
  onOpenProcessDb,
  watchedProcessCount = 0,
  isAlertsActive = false,
  onOpenAlerts,
  alertsEnabled = false,
  metrics,
  runningContainers,
  totalContainers,
  onlineNodes,
  totalNodes,
  darkMode,
  onToggleDarkMode,
  mobileOpen,
  onCloseMobile,
  authUsername,
  onOpenSecurity2FA,
  onLogout,
}) => {
  const { pick } = useI18n();

  const storagePercent = metrics?.storage.usagePercent ?? 0;

  const navBtnClass = (active: boolean) =>
    `w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
      active
        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950 shadow-[2px_2px_0px_#18181b]'
        : 'text-zinc-600 dark:text-zinc-300 border border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
    }`;

  const isOverviewActive = activeTab === 'overview';
  const isSystemMonitorActive =
    activeTab === 'monitor' &&
    !(
      isNginxActive ||
      isPm2Active ||
      isClusterDockerActive ||
      isUptimeActive ||
      isIncidentsActive ||
      isAuthAuditActive ||
      isNetworkActive ||
      isProcessDbActive ||
      isAlertsActive ||
      isTerminalActive
    );
  const isDockerMergedActive = isClusterDockerActive || activeTab === 'docker';
  const isFilesActive = activeTab === 'files';

  const content = (
    <div className="flex flex-col h-full bg-white dark:bg-[#111216] border-r border-zinc-200 dark:border-zinc-800/90 w-60">
      <div className="lg:hidden shrink-0 flex items-center justify-between px-4 h-16 border-b border-zinc-200 dark:border-zinc-800">
        <BrandLogo size="sm" />
        <button
          type="button"
          onClick={onCloseMobile}
          className="p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          aria-label={pick('Tutup menu', 'Close menu')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-3 py-4 flex-1 min-h-0 overflow-y-auto space-y-5">
        <div>
          <p className="px-2.5 mb-2 text-[11px] font-bold tracking-wide text-zinc-500 dark:text-zinc-400">
            {pick('Workspace Cloud', 'Cloud Workspace')}
          </p>
          <div className="space-y-1">
            {/* 1. Node Overview */}
            <button
              type="button"
              onClick={() => {
                onSelectTab('overview');
                onCloseMobile();
              }}
              className={navBtnClass(isOverviewActive)}
            >
              <span className="flex items-center gap-2.5 truncate">
                <LayoutDashboard className="w-4 h-4 shrink-0" />
                <span className="truncate">{pick('Ikhtisar Node', 'Node Overview')}</span>
              </span>
            </button>

            {/* 2. System Monitor */}
            <button
              type="button"
              onClick={() => {
                onSelectTab('monitor');
                onCloseMobile();
              }}
              className={navBtnClass(isSystemMonitorActive)}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Activity className="w-4 h-4 shrink-0" />
                <span className="truncate">{pick('Monitor Sistem', 'System Monitor')}</span>
              </span>
              <span
                className={`text-[11px] font-mono tabular-nums ${
                  isSystemMonitorActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                }`}
              >
                {onlineNodes}/{totalNodes}
              </span>
            </button>

            {/* 2b. Threat Incidents Queue */}
            {onOpenIncidents && (
              <button
                type="button"
                onClick={() => {
                  onOpenIncidents();
                  onCloseMobile();
                }}
                className={navBtnClass(isIncidentsActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span className="truncate">{pick('Threat Incidents', 'Threat Incidents')}</span>
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums font-extrabold ${
                    isIncidentsActive
                      ? 'text-zinc-950'
                      : openIncidentsCount > 0
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {openIncidentsCount > 99 ? '99+' : openIncidentsCount}
                </span>
              </button>
            )}

            {/* 2c. Auth & SSH Audit */}
            {onOpenAuthAudit && (
              <button
                type="button"
                onClick={() => {
                  onOpenAuthAudit();
                  onCloseMobile();
                }}
                className={navBtnClass(isAuthAuditActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <KeyRound className="w-4 h-4 shrink-0" />
                  <span className="truncate">Auth &amp; SSH Audit</span>
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    isAuthAuditActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {activeSessionsCount}
                </span>
              </button>
            )}

            {/* 2d. Network & Ports */}
            {onOpenNetwork && (
              <button
                type="button"
                onClick={() => {
                  onOpenNetwork();
                  onCloseMobile();
                }}
                className={navBtnClass(isNetworkActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Network className="w-4 h-4 shrink-0" />
                  <span className="truncate">Network &amp; Ports</span>
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    isNetworkActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {activeSocketsCount}
                </span>
              </button>
            )}

            {/* 3. Domain Monitor */}
            {onOpenUptime && (
              <button
                type="button"
                onClick={() => {
                  onOpenUptime();
                  onCloseMobile();
                }}
                className={navBtnClass(isUptimeActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Globe className="w-4 h-4 shrink-0" />
                  <span className="truncate">{pick('Domain Monitor', 'Domain Monitor')}</span>
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    isUptimeActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {uptimeUpCount}/{uptimeTotalCount}
                </span>
              </button>
            )}

            {/* 4. Docker & Containers (= Docker Servers) */}
            <button
              type="button"
              onClick={() => {
                if (onOpenClusterDocker) {
                  onOpenClusterDocker();
                } else {
                  onSelectTab('docker');
                }
                onCloseMobile();
              }}
              className={navBtnClass(isDockerMergedActive)}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Box className="w-4 h-4 shrink-0" />
                <span className="truncate">{pick('Docker & Containers', 'Docker & Containers')}</span>
              </span>
              <span
                className={`text-[11px] font-mono tabular-nums ${
                  isDockerMergedActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                }`}
              >
                {onOpenClusterDocker
                  ? `${clusterRunningContainers}/${clusterTotalContainers}`
                  : `${runningContainers}/${totalContainers}`}
              </span>
            </button>

            {/* 5. Nginx Server */}
            {onOpenNginx && (
              <button
                type="button"
                onClick={() => {
                  onOpenNginx();
                  onCloseMobile();
                }}
                className={navBtnClass(isNginxActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <FileCode2 className="w-4 h-4 shrink-0" />
                  <span className="truncate">Nginx Server</span>
                </span>
                <span
                  className={`text-[10px] font-mono ${
                    isNginxActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  Config/Log
                </span>
              </button>
            )}

            {/* 6. PM2 Services */}
            {onOpenPm2 && (
              <button
                type="button"
                onClick={() => {
                  onOpenPm2();
                  onCloseMobile();
                }}
                className={navBtnClass(isPm2Active)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Cpu className="w-4 h-4 shrink-0" />
                  <span className="truncate">PM2 Services</span>
                </span>
                <span
                  className={`text-[10px] font-mono ${
                    isPm2Active ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  Process
                </span>
              </button>
            )}

            {/* 6b. Process & DB */}
            {onOpenProcessDb && (
              <button
                type="button"
                onClick={() => {
                  onOpenProcessDb();
                  onCloseMobile();
                }}
                className={navBtnClass(isProcessDbActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Database className="w-4 h-4 shrink-0" />
                  <span className="truncate">Process &amp; DB</span>
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    isProcessDbActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {watchedProcessCount}
                </span>
              </button>
            )}

            {/* 7. Server Terminal */}
            {onOpenTerminal && (
              <button
                type="button"
                onClick={() => {
                  onOpenTerminal();
                  onCloseMobile();
                }}
                className={navBtnClass(isTerminalActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Terminal className="w-4 h-4 shrink-0" />
                  <span className="truncate">{pick('Terminal Server', 'Server Terminal')}</span>
                </span>
                <span
                  className={`text-[10px] font-mono ${
                    isTerminalActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  SSH/PTY
                </span>
              </button>
            )}

            {/* 8. File Manager */}
            <button
              type="button"
              onClick={() => {
                onSelectTab('files');
                onCloseMobile();
              }}
              className={navBtnClass(isFilesActive)}
            >
              <span className="flex items-center gap-2.5 truncate">
                <FolderOpen className="w-4 h-4 shrink-0" />
                <span className="truncate">{pick('File Manager', 'File Manager')}</span>
              </span>
            </button>

            {/* 9. Notifikasi (Last item in Workspace Cloud) */}
            {onOpenAlerts && (
              <button
                type="button"
                onClick={() => {
                  onOpenAlerts();
                  onCloseMobile();
                }}
                className={navBtnClass(isAlertsActive)}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Bell className="w-4 h-4 shrink-0" />
                  <span className="truncate">{pick('Notifikasi', 'Notifications')}</span>
                </span>
                <span
                  className={`text-[10px] font-mono font-extrabold ${
                    isAlertsActive
                      ? 'text-zinc-950'
                      : alertsEnabled
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {alertsEnabled ? 'ON' : 'OFF'}
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800/80 px-1.5">
          <div className="flex items-center justify-between text-[11px] font-bold text-zinc-800 dark:text-zinc-200 mb-2">
            <span className="flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-amber-500 dark:text-[#F5C518]" />
              <span>{pick('Penyimpanan Utama', 'Primary Storage')}</span>
            </span>
            <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
              {storagePercent.toFixed(0)}%
            </span>
          </div>
          <div className="w-full h-2 bg-zinc-200/80 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#F5C518] transition-all duration-200 rounded-full"
              style={{ width: `${Math.min(100, Math.max(4, storagePercent))}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
            {metrics
              ? `${formatBytes(metrics.storage.usedBytes)} / ${formatBytes(
                  metrics.storage.totalBytes
                )}`
              : pick('Memuat kapasitas...', 'Loading capacity...')}
          </p>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-[#16171d] p-3 space-y-2 text-[11px]">
          <p className="font-extrabold text-zinc-800 dark:text-zinc-100">
            {pick('Identitas Node', 'Node Identity')}
          </p>
          <div className="space-y-1.5 text-zinc-500 dark:text-zinc-400">
            <div className="flex items-center justify-between gap-2">
              <span>{pick('Host', 'Host')}</span>
              <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-200 truncate max-w-[120px]">
                {metrics?.hostname ?? '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>{pick('IP Lokal', 'Local IP')}</span>
              <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-200 truncate max-w-[120px]">
                {getPrimaryLocalIp(metrics) ?? '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>{pick('Arsitektur', 'Arch')}</span>
              <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-200">
                {metrics?.arch ?? '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Uptime</span>
              <span className="font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-200">
                {metrics ? formatDuration(metrics.uptimeSeconds) : '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Docker</span>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                {metrics?.dockerMode === 'socket'
                  ? 'Engine Socket'
                  : pick('Mode Lokal', 'Local Mode')}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>{pick('Versi', 'Version')}</span>
              <span className="font-mono font-bold text-zinc-900 dark:text-[#F5C518]">
                {APP_VERSION}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="shrink-0 p-3 border-t border-zinc-200 dark:border-zinc-800/80 space-y-2.5">
        <div className="sm:hidden">
          <PWAInstallButton fullWidth />
        </div>
        <button
          type="button"
          onClick={onToggleDarkMode}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-zinc-300 dark:border-zinc-700/80 bg-zinc-50 dark:bg-[#16171d] hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-bold text-zinc-800 dark:text-zinc-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518]"
        >
          <span>
            {darkMode ? pick('Mode Terang', 'Light Mode') : pick('Mode Gelap', 'Dark Mode')}
          </span>
          {darkMode ? (
            <Sun className="w-3.5 h-3.5 text-amber-500 dark:text-[#F5C518]" />
          ) : (
            <Moon className="w-3.5 h-3.5 text-zinc-600" />
          )}
        </button>

        <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-[#16171d] px-2.5 py-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-lg bg-[#F5C518] border border-zinc-950 text-zinc-950 flex items-center justify-center shrink-0"
              aria-hidden="true"
            >
              <UserCheck className="w-4 h-4 stroke-[2.25]" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-zinc-950 dark:text-zinc-100 truncate">
                {authUsername}
              </p>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400 truncate">
                Administrator
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onOpenSecurity2FA && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenSecurity2FA();
                }}
                title={pick('Keamanan & 2FA (TOTP)', 'Security & 2FA (TOTP)')}
                aria-label={pick('Keamanan & 2FA (TOTP)', 'Security & 2FA (TOTP)')}
                className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700/80 text-zinc-600 dark:text-zinc-300 hover:bg-[#F5C518]/20 hover:text-zinc-950 dark:hover:text-[#F5C518] transition-colors shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              title={pick('Keluar sesi', 'Sign out')}
              aria-label={pick('Keluar sesi', 'Sign out')}
              className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700/80 text-zinc-600 dark:text-zinc-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 transition-colors shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block sticky top-16 h-[calc(100vh-4rem)] shrink-0 z-20">
        {content}
      </aside>
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
};
