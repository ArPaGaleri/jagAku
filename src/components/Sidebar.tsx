import React, { useState } from 'react';
import {
  LayoutDashboard,
  Box,
  Cpu,
  FolderOpen,
  Store,
  Activity,
  FileCode2,
  Globe,
  Terminal,
  Sun,
  Moon,
  HardDrive,
  X,
  LogOut,
  ShieldCheck,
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
  const [avatarFailed, setAvatarFailed] = useState(false);

  const storagePercent = metrics?.storage.usagePercent ?? 0;

  const sidebarItems: {
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'overview', label: pick('Ikhtisar Node', 'Node Overview'), icon: LayoutDashboard },
    { id: 'docker', label: pick('Docker & Container', 'Docker & Containers'), icon: Box },
    { id: 'files', label: pick('File Manager', 'File Manager'), icon: FolderOpen },
    { id: 'appstore', label: 'App Store', icon: Store },
    { id: 'monitor', label: pick('Monitor Sistem', 'System Monitor'), icon: Activity },
  ];

  const content = (
    <div className="flex flex-col h-full bg-white dark:bg-[#18191e] border-r-2 border-zinc-900 dark:border-zinc-800 w-64">
      <div className="lg:hidden shrink-0 flex items-center justify-between px-5 h-16 border-b-2 border-zinc-900 dark:border-zinc-800">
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

      <div className="px-4 py-5 flex-1 min-h-0 overflow-y-auto space-y-6">
        <div>
          <p className="px-3 mb-2.5 text-[11px] font-bold tracking-wide text-zinc-500 dark:text-zinc-400">
            {pick('Workspace Cloud', 'Cloud Workspace')}
          </p>
          <div className="space-y-1.5">
            {sidebarItems.map((item) => {
              const Icon = item.icon;
              const active =
                activeTab === item.id &&
                !(
                  item.id === 'monitor' &&
                  (isNginxActive ||
                    isPm2Active ||
                    isClusterDockerActive ||
                    isUptimeActive ||
                    isTerminalActive)
                );
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectTab(item.id);
                    onCloseMobile();
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                    active
                      ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                      : 'text-zinc-600 dark:text-zinc-400 border-2 border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'docker' && (
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        active ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                      }`}
                    >
                      {runningContainers}/{totalContainers}
                    </span>
                  )}
                  {item.id === 'monitor' && (
                    <span
                      className={`text-[11px] font-mono tabular-nums ${
                        active ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                      }`}
                    >
                      {onlineNodes}/{totalNodes}
                    </span>
                  )}
                </button>
              );
            })}
            {onOpenTerminal && (
              <button
                type="button"
                onClick={() => {
                  onOpenTerminal();
                  onCloseMobile();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                  isTerminalActive
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'text-zinc-600 dark:text-zinc-400 border-2 border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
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
            {onOpenUptime && (
              <button
                type="button"
                onClick={() => {
                  onOpenUptime();
                  onCloseMobile();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                  isUptimeActive
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'text-zinc-600 dark:text-zinc-400 border-2 border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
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
            {onOpenClusterDocker && (
              <button
                type="button"
                onClick={() => {
                  onOpenClusterDocker();
                  onCloseMobile();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                  isClusterDockerActive
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'text-zinc-600 dark:text-zinc-400 border-2 border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Box className="w-4 h-4 shrink-0" />
                  <span className="truncate">{pick('Docker Server', 'Docker Servers')}</span>
                </span>
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    isClusterDockerActive ? 'text-zinc-900' : 'text-zinc-400 dark:text-zinc-500'
                  }`}
                >
                  {clusterRunningContainers}/{clusterTotalContainers}
                </span>
              </button>
            )}
            {onOpenNginx && (
              <button
                type="button"
                onClick={() => {
                  onOpenNginx();
                  onCloseMobile();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                  isNginxActive
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'text-zinc-600 dark:text-zinc-400 border-2 border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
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
            {onOpenPm2 && (
              <button
                type="button"
                onClick={() => {
                  onOpenPm2();
                  onCloseMobile();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                  isPm2Active
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'text-zinc-600 dark:text-zinc-400 border-2 border-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Cpu className="w-4 h-4 shrink-0" />
                  <span className="truncate">PM2 Service</span>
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
          </div>
        </div>

        <div className="pt-5 border-t border-zinc-200 dark:border-zinc-800 px-3">
          <div className="flex items-center justify-between text-xs font-bold text-zinc-800 dark:text-zinc-200 mb-2">
            <span className="flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
              <span>{pick('Penyimpanan Utama', 'Primary Storage')}</span>
            </span>
            <span className="font-mono tabular-nums">{storagePercent.toFixed(0)}%</span>
          </div>
          <div className="w-full h-2.5 bg-zinc-100 dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-600 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#F5C518] transition-all duration-200"
              style={{ width: `${Math.min(100, Math.max(4, storagePercent))}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400 font-mono tabular-nums">
            {metrics
              ? `${formatBytes(metrics.storage.usedBytes)} / ${formatBytes(
                  metrics.storage.totalBytes
                )}`
              : pick('Memuat kapasitas...', 'Loading capacity...')}
          </p>
        </div>

        <div className="pt-5 border-t border-zinc-200 dark:border-zinc-800 px-3 space-y-2 text-xs">
          <p className="font-bold text-zinc-800 dark:text-zinc-200">
            {pick('Identitas Node', 'Node Identity')}
          </p>
          <div className="space-y-1.5 text-zinc-500 dark:text-zinc-400">
            <div className="flex items-center justify-between gap-2">
              <span>{pick('Host', 'Host')}</span>
              <span className="font-mono font-medium text-zinc-900 dark:text-zinc-200 truncate max-w-[130px]">
                {metrics?.hostname ?? '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>{pick('IP Lokal', 'Local IP')}</span>
              <span className="font-mono font-medium text-zinc-900 dark:text-zinc-200 truncate max-w-[130px]">
                {getPrimaryLocalIp(metrics) ?? '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>{pick('Arsitektur', 'Arch')}</span>
              <span className="font-mono font-medium text-zinc-900 dark:text-zinc-200">
                {metrics?.arch ?? '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Uptime</span>
              <span className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-200">
                {metrics ? formatDuration(metrics.uptimeSeconds) : '-'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Docker</span>
              <span className="font-mono font-medium text-zinc-900 dark:text-zinc-200">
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

      <div className="shrink-0 p-4 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
        <PWAInstallButton fullWidth />
        <button
          type="button"
          onClick={onToggleDarkMode}
          className="neo-btn-secondary w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518]"
        >
          <span>
            {darkMode ? pick('Mode Terang', 'Light Mode') : pick('Mode Gelap', 'Dark Mode')}
          </span>
          {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-3 min-w-0">
            {!avatarFailed ? (
              <img
                src="/src/assets/images/admin_profile_avatar_1797241570951.jpg"
                alt="Administrator jagAku"
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-8 h-8 rounded-full object-cover border-2 border-zinc-900 dark:border-zinc-600 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-[#F5C518] border-2 border-zinc-900 text-zinc-950 text-xs font-bold flex items-center justify-center shrink-0">
                {authUsername.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold text-zinc-950 dark:text-zinc-100 truncate">
                {authUsername}
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                Administrator
              </p>
            </div>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {onOpenSecurity2FA && (
              <button
                type="button"
                onClick={() => {
                  onCloseMobile();
                  onOpenSecurity2FA();
                }}
                title={pick('Keamanan & 2FA (TOTP)', 'Security & 2FA (TOTP)')}
                aria-label={pick('Keamanan & 2FA (TOTP)', 'Security & 2FA (TOTP)')}
                className="p-2 rounded-lg text-zinc-600 dark:text-zinc-400 hover:bg-[#F5C518]/20 hover:text-zinc-950 dark:hover:text-[#F5C518] transition-colors shrink-0"
              >
                <ShieldCheck className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onLogout}
              title={pick('Keluar sesi', 'Sign out')}
              aria-label={pick('Keluar sesi', 'Sign out')}
              className="p-2 rounded-lg text-zinc-600 dark:text-zinc-400 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600 dark:hover:text-red-400 transition-colors shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block sticky top-0 h-screen shrink-0 z-20">{content}</aside>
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
