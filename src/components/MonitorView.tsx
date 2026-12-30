import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownUp,
  Battery,
  Bell,
  BellOff,
  Ban,
  Box,
  CalendarClock,
  Check,
  Clock,
  Cog,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  FileCode2,
  Globe,
  HardDrive,
  KeyRound,
  LayoutGrid,
  Network,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Server,
  Settings2,
  Shield,
  ShieldCheck,
  Smartphone,
  Square,
  Table2,
  Thermometer,
  Terminal,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { AlertSoundKind } from '../utils/audioAlert';
import { useI18n } from '../i18n';
import type {
  AlertEvent,
  AuditLogItem,
  FirewallStatusSnapshot,
  NodeThresholds,
  ProcessItem,
  PwaPushStatusDTO,
  ServerNodeSummary,
  SystemMetrics,
  SystemUpdateInfo,
  TelegramAlertConfigDTO,
  TelemetryPoint,
  TelemetryRange,
  UptimeMonitorSummary,
} from '../types/system';
import {
  fetchPwaPushStatus,
  getDeviceLabel,
  getPushPermission,
  isPushSupported,
  subscribeToPwaPush,
  unsubscribeFromPwaPush,
} from '../utils/pwaPush';
import { TelemetryAreaChart } from './Charts';
import { AuthAuditView } from './AuthAuditView';
import { ClusterDockerView } from './ClusterDockerView';
import { IncidentsView } from './IncidentsView';
import { NetworkDefenseView } from './NetworkDefenseView';
import { ProcessDefenseView } from './ProcessDefenseView';
import { SecurityControlsPanel } from './SecurityControlsPanel';
import { ServerConfigView } from './ServerConfigView';
import { TerminalView } from './TerminalView';
import { UptimeView } from './UptimeView';
import {
  formatBytes,
  formatCompactCount,
  formatDockerUptime,
  formatDuration,
  formatPortBadge,
  formatSpeedKbps,
  getLocalIpsFromMetrics,
} from '../utils/format';
import {
  DEFAULT_TIMEZONE,
  TIMEZONE_OPTIONS,
  formatDateTimeInTz,
  formatTimeInTz,
  isValidTimeZone,
  setConfiguredTimeZone,
} from '../utils/time';

export type MonitorSubTab =
  | 'cluster'
  | 'docker'
  | 'telemetry'
  | 'terminal'
  | 'uptime'
  | 'nginx'
  | 'pm2'
  | 'incidents'
  | 'auth-audit'
  | 'network-ports'
  | 'process-db'
  | 'alerts';
type HubViewMode = 'table' | 'grid';
type SortKey = 'name' | 'cpu' | 'memory' | 'disk' | 'network' | 'load' | 'status';

interface MonitorViewProps {
  metrics: SystemMetrics | null;
  history: TelemetryPoint[];
  clusterNodes: ServerNodeSummary[];
  alertConfig: TelegramAlertConfigDTO | null;
  alertHistory: AlertEvent[];
  initialSubTab?: MonitorSubTab;
  onSubTabChange?: (sub: MonitorSubTab) => void;
  openAddServerTrigger?: number;
  focusNodeId?: string;
  focusMonitorId?: string;
  focusTrigger?: number;
  telemetryRange: TelemetryRange;
  onChangeTelemetryRange: (range: TelemetryRange) => void;
  onRefreshCluster: () => Promise<void>;
  uptimeMonitors: UptimeMonitorSummary[];
  onRefreshUptime: () => Promise<void>;
  authToken: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onTestSound?: (kind?: AlertSoundKind) => void;
  onOpenIncidentsCountChange?: (count: number) => void;
}

const DEFAULT_CUSTOM_THRESHOLDS: NodeThresholds = {
  useCustom: false,
  notificationsEnabled: true,
  cpuPercent: 85,
  memoryPercent: 85,
  storagePercent: 90,
  tempCelsius: 80,
  bandwidthMbps: 0,
  loadAvg1m: 0,
  batteryPercent: 25,
  monthlyQuotaGb: 0,
  pingTarget: '',
  latencyMs: 0,
  packetLossPercent: 0,
  offlineAlert: true,
  terminalEnabled: true,
};

const RANGE_OPTIONS: { id: TelemetryRange; label: string; startLabel: string }[] = [
  { id: '1m', label: '1m', startLabel: '-1 mnt' },
  { id: '5m', label: '5m', startLabel: '-5 mnt' },
  { id: '15m', label: '15m', startLabel: '-15 mnt' },
  { id: '1h', label: '1j', startLabel: '-1 jam' },
];

function statusTextLabel(status: ServerNodeSummary['status']): {
  label: string;
  cls: string;
  rank: number;
} {
  switch (status) {
    case 'critical':
      return {
        label: 'Melebihi Batas',
        cls: 'text-red-600 dark:text-red-400 font-bold',
        rank: 3,
      };
    case 'warning':
      return {
        label: 'Mendekati Limit',
        cls: 'text-amber-700 dark:text-amber-400 font-bold',
        rank: 2,
      };
    case 'offline':
      return {
        label: 'Offline',
        cls: 'text-zinc-500 dark:text-zinc-400 font-bold',
        rank: 4,
      };
    case 'disabled':
      return {
        label: 'Nonaktif',
        cls: 'text-zinc-500 dark:text-zinc-400 font-bold',
        rank: 5,
      };
    default:
      return {
        label: 'Online',
        cls: 'text-emerald-700 dark:text-emerald-400 font-bold',
        rank: 1,
      };
  }
}

const AUDIT_CATEGORY_META: Record<
  AuditLogItem['category'],
  { label: string; cls: string }
> = {
  auth: {
    label: 'Login & Akses',
    cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-400/60',
  },
  system: {
    label: 'Shell & Sistem',
    cls: 'bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 border-sky-400/60',
  },
  container: {
    label: 'Docker',
    cls: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-300 border-indigo-400/60',
  },
  service: {
    label: 'Service',
    cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-300 border-emerald-400/60',
  },
  nginx: {
    label: 'Nginx',
    cls: 'bg-teal-100 dark:bg-teal-950/60 text-teal-900 dark:text-teal-300 border-teal-400/60',
  },
  pm2: {
    label: 'PM2',
    cls: 'bg-violet-100 dark:bg-violet-950/60 text-violet-900 dark:text-violet-300 border-violet-400/60',
  },
  config: {
    label: 'Konfigurasi',
    cls: 'bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border-zinc-400/60',
  },
};

type AgentInstallMode = 'root' | 'non-root';

function buildAgentInstallCommand(
  baseUrl: string,
  nodeId: string,
  token: string,
  mode: AgentInstallMode
): string {
  const cleanHub = baseUrl.replace(/\/+$/, '');
  const installUrl = `${cleanHub}/api/agent/install`;
  if (mode === 'non-root') {
    return [
      `curl -sSL ${installUrl} | bash -s -- \\`,
      `  --non-root \\`,
      `  --hub ${cleanHub} \\`,
      `  --node-id ${nodeId} \\`,
      `  --token ${token}`,
    ].join('\n');
  }
  return [
    `curl -sSL ${installUrl} | sudo bash -s -- \\`,
    `  --hub ${cleanHub} \\`,
    `  --node-id ${nodeId} \\`,
    `  --token ${token}`,
  ].join('\n');
}

function buildAgentUninstallCommand(baseUrl: string, mode: AgentInstallMode): string {
  const cleanHub = baseUrl.replace(/\/+$/, '');
  const installUrl = `${cleanHub}/api/agent/install`;
  return mode === 'non-root'
    ? `curl -sSL ${installUrl} | bash -s -- --non-root --uninstall`
    : `curl -sSL ${installUrl} | sudo bash -s -- --uninstall`;
}

function maskAgentToken(token: string): string {
  if (!token) return '••••••••';
  if (token.length <= 10) return '••••••••';
  return `${token.slice(0, 6)}••••••${token.slice(-4)}`;
}

export const MonitorView: React.FC<MonitorViewProps> = ({
  metrics,
  history,
  clusterNodes,
  alertConfig,
  alertHistory,
  initialSubTab = 'cluster',
  onSubTabChange,
  openAddServerTrigger = 0,
  focusNodeId = '',
  focusMonitorId = '',
  focusTrigger = 0,
  telemetryRange,
  onChangeTelemetryRange,
  onRefreshCluster,
  uptimeMonitors,
  onRefreshUptime,
  authToken,
  authFetch,
  soundEnabled = true,
  onToggleSound,
  onTestSound,
  onOpenIncidentsCountChange,
}) => {
  const { pick } = useI18n();
  const [subTab, setSubTab] = useState<MonitorSubTab>(initialSubTab);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('local-node');
  const [dockerNodeFilter, setDockerNodeFilter] = useState<string>('all');
  const [selectedDockerContainerName, setSelectedDockerContainerName] = useState<string>('');
  const composeSectionRef = useRef<HTMLDivElement | null>(null);
  const dockerLogsSectionRef = useRef<HTMLDivElement | null>(null);

  const selectSubTab = (next: MonitorSubTab) => {
    setSubTab(next);
    onSubTabChange?.(next);
  };
  const [processes, setProcesses] = useState<ProcessItem[]>([]);
  const [loadingProcs, setLoadingProcs] = useState(true);

  // Beszel Hub search, filter, sort, & layout state
  const [hubSearch, setHubSearch] = useState('');
  const [hubFilter, setHubFilter] = useState<'all' | 'online' | 'alert' | 'offline' | 'disabled'>('all');
  const [alertHistoryFilter, setAlertHistoryFilter] = useState<'all' | 'login' | 'resource'>('all');
  const [serviceIpFilter, setServiceIpFilter] = useState<'all' | 'nginx' | 'pm2'>('all');
  const [hubView, setHubView] = useState<HubViewMode>(() => {
    try {
      const saved = localStorage.getItem('jagaku_hub_view');
      if (saved === 'grid' || saved === 'table') return saved;
    } catch {
      // ignore
    }
    return 'table';
  });

  const handleSetHubView = (mode: HubViewMode) => {
    setHubView(mode);
    try {
      localStorage.setItem('jagaku_hub_view', mode);
    } catch {
      // ignore
    }
  };
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);

  // Add Server Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRegion, setNewRegion] = useState('VPS Jakarta');
  const [newMode, setNewMode] = useState<'push' | 'pull'>('push');
  const [newEndpointUrl, setNewEndpointUrl] = useState('');
  const [newPullToken, setNewPullToken] = useState('');
  const [newUseCustom, setNewUseCustom] = useState(false);
  const [newNotificationsEnabled, setNewNotificationsEnabled] = useState(true);
  const [newCpuLimit, setNewCpuLimit] = useState(85);
  const [newRamLimit, setNewRamLimit] = useState(85);
  const [newDiskLimit, setNewDiskLimit] = useState(90);
  const [newTempLimit, setNewTempLimit] = useState(80);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [notifToggleBusyId, setNotifToggleBusyId] = useState<string | null>(null);
  const [disableToggleBusyId, setDisableToggleBusyId] = useState<string | null>(null);

  // Revealed Push Token Modal state
  const [agentCredential, setAgentCredential] = useState<{
    nodeId: string;
    nodeName: string;
    token: string;
  } | null>(null);
  const [agentInstallMode, setAgentInstallMode] = useState<AgentInstallMode>('root');
  const [hideAgentToken, setHideAgentToken] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<'install' | 'uninstall' | null>(null);

  // Edit Node Thresholds / Config Modal
  const [editingNode, setEditingNode] = useState<ServerNodeSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editRegion, setEditRegion] = useState('');
  const [editEndpoint, setEditEndpoint] = useState('');
  const [editDisabled, setEditDisabled] = useState(false);
  const [editThresholds, setEditThresholds] = useState<NodeThresholds>(DEFAULT_CUSTOM_THRESHOLDS);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [terminalUnlock, setTerminalUnlock] = useState<{ token: string; expiresAt: number } | null>(
    null
  );
  const handleTerminalUnlock = useCallback((token: string, expiresAt: number) => {
    setTerminalUnlock({ token, expiresAt });
  }, []);
  const handleTerminalLock = useCallback(() => {
    setTerminalUnlock(null);
  }, []);

  // Telegram Settings Form state
  const tgFormDirtyRef = useRef(false);
  const tgInitializedRef = useRef(false);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [tgTopicId, setTgTopicId] = useState('');
  const [tgTimezone, setTgTimezone] = useState(DEFAULT_TIMEZONE);
  const [tgCpu, setTgCpu] = useState(85);
  const [tgRam, setTgRam] = useState(85);
  const [tgDisk, setTgDisk] = useState(90);
  const [tgTemp, setTgTemp] = useState(80);
  const [tgBandwidth, setTgBandwidth] = useState(0);
  const [tgLoad, setTgLoad] = useState(0);
  const [tgBattery, setTgBattery] = useState(25);
  const [tgCooldown, setTgCooldown] = useState(10);
  const [tgChecks, setTgChecks] = useState(2);
  const [tgOffline, setTgOffline] = useState(true);
  const [tgRecovery, setTgRecovery] = useState(true);
  const [tgPower, setTgPower] = useState(true);
  const [tgLogin, setTgLogin] = useState(true);
  const [tgBusy, setTgBusy] = useState(false);
  const [tgFeedback, setTgFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [simBusyId, setSimBusyId] = useState<string | null>(null);

  // PWA Web Push state
  const [pwaPushStatus, setPwaPushStatus] = useState<PwaPushStatusDTO | null>(null);
  const [pwaPushBusy, setPwaPushBusy] = useState(false);
  const [pwaPushFeedback, setPwaPushFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchPushConfig = useCallback(async () => {
    try {
      const data = await fetchPwaPushStatus(authFetch);
      if (data) setPwaPushStatus(data);
    } catch {
      // ignore network errors
    }
  }, [authFetch]);

  // Per-Node System Updates state
  const [localSystemUpdates, setLocalSystemUpdates] = useState<SystemUpdateInfo | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [upgradingSystem, setUpgradingSystem] = useState(false);
  const [upgradeOutputByNode, setUpgradeOutputByNode] = useState<
    Record<string, { ok: boolean; output: string }>
  >({});

  const fetchSystemUpdates = async (targetNodeId = 'local-node', refreshRemote = false) => {
    setCheckingUpdates(true);
    try {
      const url =
        targetNodeId === 'local-node'
          ? '/api/cluster/nodes/local-node/updates'
          : `/api/cluster/nodes/${encodeURIComponent(targetNodeId)}/updates${
              refreshRemote ? '?refresh=1' : ''
            }`;
      const res = await authFetch(url);
      if (res.ok) {
        const data = (await res.json()) as {
          mode: string;
          updates: SystemUpdateInfo | null;
          queued?: boolean;
          message?: string;
        };
        if (targetNodeId === 'local-node') {
          if (data.updates) setLocalSystemUpdates(data.updates);
        } else {
          if (data.queued && data.message) {
            setUpgradeOutputByNode((prev) => ({
              ...prev,
              [targetNodeId]: { ok: true, output: data.message! },
            }));
          }
          await onRefreshCluster();
        }
      }
    } catch {
      // ignore
    } finally {
      setCheckingUpdates(false);
    }
  };

  useEffect(() => {
    void fetchSystemUpdates('local-node', false);
  }, []);

  const handleRunSystemUpgrade = async (targetNodeId: string, nodeName: string) => {
    if (
      !confirm(
        `Apakah Anda yakin ingin melakukan update sistem dan paket library pada "${nodeName}" sekarang?`
      )
    ) {
      return;
    }
    setUpgradingSystem(true);
    setUpgradeOutputByNode((prev) => {
      const next = { ...prev };
      delete next[targetNodeId];
      return next;
    });
    try {
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(targetNodeId)}/updates/upgrade`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { ok?: boolean; output?: string; error?: string };
      setUpgradeOutputByNode((prev) => ({
        ...prev,
        [targetNodeId]: {
          ok: res.ok && data.ok !== false,
          output: data.output || data.error || 'Selesai memproses permintaan update.',
        },
      }));
      if (targetNodeId === 'local-node') {
        void fetchSystemUpdates('local-node', false);
      } else {
        await onRefreshCluster();
      }
    } catch (err) {
      setUpgradeOutputByNode((prev) => ({
        ...prev,
        [targetNodeId]: { ok: false, output: (err as Error).message },
      }));
    } finally {
      setUpgradingSystem(false);
    }
  };

  // Remote / Multi-server Docker & Service Control state
  const [serviceSearch, setServiceSearch] = useState('');
  const [controlBusyKey, setControlBusyKey] = useState<string | null>(null);
  const [pruneDockerBusy, setPruneDockerBusy] = useState(false);
  const [controlFeedback, setControlFeedback] = useState<{
    type: 'ok' | 'err' | 'pending';
    text: string;
  } | null>(null);

  // Firewall (UFW) & Fail2ban state (local node only)
  const [fwStatus, setFwStatus] = useState<FirewallStatusSnapshot | null>(null);
  const [fwLoading, setFwLoading] = useState(false);
  const [fwBusyKey, setFwBusyKey] = useState<string | null>(null);
  const [fwFeedback, setFwFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchFirewallStatus = useCallback(async () => {
    setFwLoading(true);
    try {
      const res = await authFetch('/api/security/firewall');
      if (res.ok) {
        const data = (await res.json()) as FirewallStatusSnapshot;
        setFwStatus(data);
      }
    } catch {
      // ignore transient network error
    } finally {
      setFwLoading(false);
    }
  }, [authFetch]);

  const handleBlockIp = useCallback(
    async (ip: string, method: 'auto' | 'ufw' | 'fail2ban' = 'auto', jail?: string) => {
      setFwBusyKey(`block:${ip}`);
      setFwFeedback(null);
      try {
        const res = await authFetch('/api/security/firewall/block', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip, method, jail }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          message?: string;
          error?: string;
          status?: FirewallStatusSnapshot;
        };
        if (!res.ok) {
          setFwFeedback({ type: 'err', text: data.error || 'Gagal memblokir IP.' });
          return;
        }
        if (data.status) setFwStatus(data.status);
        else void fetchFirewallStatus();
        setFwFeedback({
          type: 'ok',
          text: data.message || `IP ${ip} berhasil diblokir.`,
        });
      } catch (err) {
        setFwFeedback({ type: 'err', text: (err as Error).message });
      } finally {
        setFwBusyKey(null);
      }
    },
    [authFetch, fetchFirewallStatus]
  );

  const handleUnblockIp = useCallback(
    async (opts: { ip: string; method: 'ufw' | 'fail2ban'; jail?: string; ruleNum?: number }) => {
      setFwBusyKey(`unblock:${opts.method}:${opts.ruleNum ?? opts.ip}`);
      setFwFeedback(null);
      try {
        const res = await authFetch('/api/security/firewall/unblock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          message?: string;
          error?: string;
          status?: FirewallStatusSnapshot;
        };
        if (!res.ok) {
          setFwFeedback({ type: 'err', text: data.error || 'Gagal membuka blokir IP.' });
          return;
        }
        if (data.status) setFwStatus(data.status);
        else void fetchFirewallStatus();
        setFwFeedback({
          type: 'ok',
          text: data.message || `Blokir IP ${opts.ip} berhasil dibuka.`,
        });
      } catch (err) {
        setFwFeedback({ type: 'err', text: (err as Error).message });
      } finally {
        setFwBusyKey(null);
      }
    },
    [authFetch, fetchFirewallStatus]
  );

  // Maintenance Mode & Telegram Digest state
  const [maintReason, setMaintReason] = useState('');
  const [maintBusy, setMaintBusy] = useState(false);
  const [maintFeedback, setMaintFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const digestDirtyRef = useRef(false);
  const [digestEnabled, setDigestEnabled] = useState(false);
  const [digestFreq, setDigestFreq] = useState<'daily' | 'weekly'>('daily');
  const [digestTime, setDigestTime] = useState('08:00');
  const [digestDay, setDigestDay] = useState(1);
  const [digestBusy, setDigestBusy] = useState(false);
  const [digestSending, setDigestSending] = useState(false);
  const [digestFeedback, setDigestFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const handleSetMaintenance = async (durationMinutes: number) => {
    setMaintBusy(true);
    setMaintFeedback(null);
    try {
      const res = await authFetch('/api/alerts/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          durationMinutes,
          reason: durationMinutes > 0 ? maintReason.trim() || undefined : undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setMaintFeedback({ type: 'err', text: data.error || 'Gagal mengubah Mode Maintenance.' });
        return;
      }
      if (durationMinutes <= 0) {
        setMaintReason('');
        setMaintFeedback({
          type: 'ok',
          text: 'Mode Maintenance dimatikan. Notifikasi kembali aktif.',
        });
      } else {
        setMaintFeedback({
          type: 'ok',
          text: `Notifikasi dibisukan selama ${
            durationMinutes >= 60 ? `${durationMinutes / 60} jam` : `${durationMinutes} menit`
          }.`,
        });
      }
      await onRefreshCluster();
    } catch (err) {
      setMaintFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setMaintBusy(false);
    }
  };

  const handleSaveDigest = async () => {
    setDigestBusy(true);
    setDigestFeedback(null);
    try {
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          digest: {
            enabled: digestEnabled,
            frequency: digestFreq,
            timeHHMM: digestTime,
            dayOfWeek: digestDay,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setDigestFeedback({ type: 'err', text: data.error || 'Gagal menyimpan jadwal digest.' });
        return;
      }
      digestDirtyRef.current = false;
      setDigestFeedback({ type: 'ok', text: 'Jadwal laporan ringkas Telegram tersimpan.' });
      await onRefreshCluster();
    } catch (err) {
      setDigestFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setDigestBusy(false);
    }
  };

  const handleSendDigestNow = async () => {
    setDigestSending(true);
    setDigestFeedback(null);
    try {
      const res = await authFetch('/api/alerts/digest/send', { method: 'POST' });
      const data = (await res.json()) as { error?: string; event?: AlertEvent };
      if (!res.ok) {
        setDigestFeedback({ type: 'err', text: data.error || 'Gagal mengirim digest sekarang.' });
        return;
      }
      setDigestFeedback({
        type: data.event?.telegramSent ? 'ok' : 'err',
        text: data.event?.telegramStatus || 'Digest Telegram diproses.',
      });
      await onRefreshCluster();
    } catch (err) {
      setDigestFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setDigestSending(false);
    }
  };

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (openAddServerTrigger > 0) {
      setSubTab('cluster');
      setShowAddModal(true);
    }
  }, [openAddServerTrigger]);

  useEffect(() => {
    if (focusNodeId) {
      setSelectedNodeId(focusNodeId);
    }
  }, [focusNodeId, focusTrigger]);

  useEffect(() => {
    if (alertConfig && (!tgInitializedRef.current || !tgFormDirtyRef.current)) {
      tgInitializedRef.current = true;
      setTgEnabled(alertConfig.enabled);
      setTgChatId(alertConfig.chatId);
      setTgTopicId(alertConfig.messageThreadId ?? '');
      const resolvedTz = alertConfig.timezone || DEFAULT_TIMEZONE;
      setTgTimezone(resolvedTz);
      setConfiguredTimeZone(resolvedTz);
      setTgCpu(alertConfig.globalThresholds.cpuPercent);
      setTgRam(alertConfig.globalThresholds.memoryPercent);
      setTgDisk(alertConfig.globalThresholds.storagePercent);
      setTgTemp(alertConfig.globalThresholds.tempCelsius ?? 80);
      setTgBandwidth(alertConfig.globalThresholds.bandwidthMbps ?? 0);
      setTgLoad(alertConfig.globalThresholds.loadAvg1m ?? 0);
      setTgBattery(alertConfig.globalThresholds.batteryPercent ?? 25);
      setTgCooldown(alertConfig.globalThresholds.cooldownMinutes);
      setTgChecks(alertConfig.globalThresholds.consecutiveChecks);
      setTgOffline(alertConfig.globalThresholds.offlineAlert);
      setTgRecovery(alertConfig.globalThresholds.recoveryAlert);
      setTgPower(alertConfig.globalThresholds.powerAlert ?? true);
      setTgLogin(alertConfig.globalThresholds.loginAlert ?? true);
    }
    if (alertConfig?.digest && !digestDirtyRef.current) {
      setDigestEnabled(alertConfig.digest.enabled);
      setDigestFreq(alertConfig.digest.frequency);
      setDigestTime(alertConfig.digest.timeHHMM || '08:00');
      setDigestDay(
        typeof alertConfig.digest.dayOfWeek === 'number' ? alertConfig.digest.dayOfWeek : 1
      );
    }
  }, [alertConfig]);

  useEffect(() => {
    if (subTab === 'alerts') {
      void fetchPushConfig();
    }
  }, [subTab, fetchPushConfig]);

  // Persistent Server Activity & Audit Logs state
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditCategory, setAuditCategory] = useState<'all' | AuditLogItem['category']>('all');
  const [clusterAuditNodeId, setClusterAuditNodeId] = useState<string>('all');

  const fetchAuditLogs = async () => {
    setLoadingAudit(true);
    try {
      const res = await authFetch('/api/cluster/activity?limit=350');
      if (res.ok) {
        const data = (await res.json()) as { logs?: AuditLogItem[] };
        if (Array.isArray(data.logs)) {
          setAuditLogs(data.logs);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingAudit(false);
    }
  };

  const handleClearAuditLogs = async (targetNodeId?: string) => {
    try {
      const qs = targetNodeId && targetNodeId !== 'all' ? `?nodeId=${encodeURIComponent(targetNodeId)}` : '';
      const res = await authFetch(`/api/cluster/activity${qs}`, { method: 'DELETE' });
      if (res.ok) {
        await fetchAuditLogs();
      }
    } catch {
      // ignore
    }
  };

  const fetchProcesses = async () => {
    setLoadingProcs(true);
    try {
      const res = await authFetch('/api/system/processes');
      if (res.ok) {
        const data = (await res.json()) as { processes: ProcessItem[] };
        setProcesses(data.processes);
      }
    } catch {
      // ignore network errors
    } finally {
      setLoadingProcs(false);
    }
  };

  useEffect(() => {
    void fetchProcesses();
    void fetchAuditLogs();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchProcesses();
      void fetchAuditLogs();
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  const selectedNode: ServerNodeSummary | undefined =
    clusterNodes.find((n) => n.id === selectedNodeId) ?? clusterNodes[0];

  useEffect(() => {
    if (subTab === 'telemetry' && selectedNode?.isLocal) {
      void fetchFirewallStatus();
    }
  }, [subTab, selectedNode?.isLocal, fetchFirewallStatus]);

  const activeMetrics = selectedNode?.isLocal
    ? selectedNode.metrics ?? metrics
    : selectedNode?.metrics ?? null;
  const activeHistory = selectedNode?.isLocal
    ? selectedNode.history.length > 0
      ? selectedNode.history
      : history
    : selectedNode?.history ?? [];

  const rangeMeta = RANGE_OPTIONS.find((r) => r.id === telemetryRange) ?? RANGE_OPTIONS[1];

  const onlineCount = clusterNodes.filter(
    (n) => !n.disabled && n.status !== 'offline' && n.status !== 'disabled'
  ).length;
  const warningOrCritCount = clusterNodes.filter(
    (n) => !n.disabled && (n.status === 'warning' || n.status === 'critical')
  ).length;
  const offlineCount = clusterNodes.filter((n) => !n.disabled && n.status === 'offline').length;
  const disabledCount = clusterNodes.filter((n) => n.disabled || n.status === 'disabled').length;

  const filteredAndSortedNodes = useMemo(() => {
    const q = hubSearch.trim().toLowerCase();
    const filtered = clusterNodes.filter((n) => {
      const isDisabled = Boolean(n.disabled || n.status === 'disabled');
      if (hubFilter === 'online' && (isDisabled || n.status !== 'online')) return false;
      if (
        hubFilter === 'alert' &&
        (isDisabled || (n.status !== 'warning' && n.status !== 'critical'))
      ) {
        return false;
      }
      if (hubFilter === 'offline' && (isDisabled || n.status !== 'offline')) return false;
      if (hubFilter === 'disabled' && !isDisabled) return false;
      if (!q) return true;
      const localIps = getLocalIpsFromMetrics(n.metrics).join(' ');
      const haystack = `${n.name} ${n.region} ${n.metrics?.hostname ?? ''} ${localIps} ${
        n.metrics?.platform ?? ''
      }`.toLowerCase();
      return haystack.includes(q);
    });

    return [...filtered].sort((a, b) => {
      const aDisabled = Boolean(a.disabled || a.status === 'disabled');
      const bDisabled = Boolean(b.disabled || b.status === 'disabled');
      if (aDisabled !== bDisabled) return aDisabled ? 1 : -1;

      const dir = sortAsc ? 1 : -1;
      switch (sortKey) {
        case 'cpu':
          return ((a.metrics?.cpu.usagePercent ?? -1) - (b.metrics?.cpu.usagePercent ?? -1)) * dir;
        case 'memory':
          return (
            ((a.metrics?.memory.usagePercent ?? -1) - (b.metrics?.memory.usagePercent ?? -1)) * dir
          );
        case 'disk':
          return (
            ((a.metrics?.storage.usagePercent ?? -1) - (b.metrics?.storage.usagePercent ?? -1)) *
            dir
          );
        case 'network': {
          const na = (a.metrics?.network.rxRateKbps ?? 0) + (a.metrics?.network.txRateKbps ?? 0);
          const nb = (b.metrics?.network.rxRateKbps ?? 0) + (b.metrics?.network.txRateKbps ?? 0);
          return (na - nb) * dir;
        }
        case 'load':
          return ((a.metrics?.cpu.loadAvg[0] ?? -1) - (b.metrics?.cpu.loadAvg[0] ?? -1)) * dir;
        case 'status':
          return (statusTextLabel(a.status).rank - statusTextLabel(b.status).rank) * dir;
        default:
          return a.name.localeCompare(b.name) * dir;
      }
    });
  }, [clusterNodes, hubSearch, hubFilter, sortKey, sortAsc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === 'name');
    }
  };

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://jagaku.local';

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError('');
    setAddBusy(true);
    try {
      const res = await authFetch('/api/cluster/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName,
          region: newRegion,
          mode: newMode,
          endpointUrl: newMode === 'pull' ? newEndpointUrl : undefined,
          pullBearerToken: newMode === 'pull' ? newPullToken : undefined,
          thresholds: {
            useCustom: newUseCustom,
            notificationsEnabled: newNotificationsEnabled,
            cpuPercent: newCpuLimit,
            memoryPercent: newRamLimit,
            storagePercent: newDiskLimit,
            tempCelsius: newTempLimit,
            bandwidthMbps: 0,
            loadAvg1m: 0,
            offlineAlert: true,
          },
        }),
      });
      const data = (await res.json()) as {
        node?: ServerNodeSummary;
        ingestToken?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menambahkan server.');
      }
      setShowAddModal(false);
      setNewName('');
      setNewEndpointUrl('');
      setNewPullToken('');
      setNewUseCustom(false);
      setNewNotificationsEnabled(true);
      await onRefreshCluster();

      if (data.node && data.ingestToken) {
        setAgentCredential({
          nodeId: data.node.id,
          nodeName: data.node.name,
          token: data.ingestToken,
        });
      }
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setAddBusy(false);
    }
  };

  const openEditModal = (node: ServerNodeSummary) => {
    setEditingNode(node);
    setEditName(node.name);
    setEditRegion(node.region);
    setEditEndpoint(node.endpointUrl ?? '');
    setEditDisabled(Boolean(node.disabled || node.status === 'disabled'));
    setEditThresholds({
      ...DEFAULT_CUSTOM_THRESHOLDS,
      ...node.thresholds,
    });
    setEditError('');
  };

  const handleSaveNodeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNode) return;
    setEditBusy(true);
    setEditError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(editingNode.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName,
          region: editRegion,
          disabled: editDisabled,
          endpointUrl: editingNode.mode === 'pull' ? editEndpoint : undefined,
          thresholds: editThresholds,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal memperbarui pengaturan server.');
      }
      setEditingNode(null);
      await onRefreshCluster();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  const [resetTrafficBusy, setResetTrafficBusy] = useState(false);
  const handleResetNodeTraffic = async (nodeId: string) => {
    setResetTrafficBusy(true);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(nodeId)}/traffic-reset`, {
        method: 'POST',
      });
      if (res.ok) {
        await onRefreshCluster();
      }
    } catch {
      // ignore reset failure
    } finally {
      setResetTrafficBusy(false);
    }
  };

  const handleToggleNodeNotifications = async (node: ServerNodeSummary, nextEnabled: boolean) => {
    setNotifToggleBusyId(node.id);
    setTgFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thresholds: {
            ...DEFAULT_CUSTOM_THRESHOLDS,
            ...node.thresholds,
            notificationsEnabled: nextEnabled,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengubah status notifikasi server.');
      }
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: nextEnabled
          ? `Notifikasi alert & Telegram untuk ${node.name} diaktifkan.`
          : `Notifikasi alert & Telegram untuk ${node.name} dinonaktifkan.`,
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setNotifToggleBusyId(null);
    }
  };

  const handleToggleNodeDisabled = async (node: ServerNodeSummary, nextDisabled: boolean) => {
    setDisableToggleBusyId(node.id);
    setTgFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disabled: nextDisabled }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengubah status aktif server.');
      }
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: nextDisabled
          ? `Server "${node.name}" dinonaktifkan sementara dan dipindahkan ke urutan terbawah.`
          : `Server "${node.name}" diaktifkan kembali.`,
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setDisableToggleBusyId(null);
    }
  };

  const [fetchingScriptToken, setFetchingScriptToken] = useState(false);

  const handleOpenAgentScript = async (node: ServerNodeSummary) => {
    setFetchingScriptToken(true);
    setEditError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}/token`);
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        throw new Error(data.error ?? 'Gagal mengambil token agent.');
      }
      setEditingNode(null);
      setAgentCredential({
        nodeId: node.id,
        nodeName: node.name,
        token: data.token,
      });
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setFetchingScriptToken(false);
    }
  };

  const handleRotateToken = async (node: ServerNodeSummary) => {
    setEditBusy(true);
    setEditError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}/rotate-token`, {
        method: 'POST',
      });
      const data = (await res.json()) as { ingestToken?: string; error?: string };
      if (!res.ok || !data.ingestToken) {
        throw new Error(data.error ?? 'Gagal membuat token baru.');
      }
      setEditingNode(null);
      setAgentCredential({
        nodeId: node.id,
        nodeName: node.name,
        token: data.ingestToken,
      });
      await onRefreshCluster();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  const handleDeleteNode = async (id: string) => {
    const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setConfirmDeleteId(null);
      if (selectedNodeId === id) {
        setSelectedNodeId('local-node');
      }
      await onRefreshCluster();
    }
  };

  const persistTelegramState = async (overrides?: {
    enabled?: boolean;
    offlineAlert?: boolean;
    recoveryAlert?: boolean;
    powerAlert?: boolean;
    loginAlert?: boolean;
  }, successMsg?: string) => {
    const nextEnabled = overrides?.enabled ?? tgEnabled;
    const nextOffline = overrides?.offlineAlert ?? tgOffline;
    const nextRecovery = overrides?.recoveryAlert ?? tgRecovery;
    const nextPower = overrides?.powerAlert ?? tgPower;
    const nextLogin = overrides?.loginAlert ?? tgLogin;

    const effectiveHasToken = Boolean(alertConfig?.hasBotToken || tgBotToken.trim().length > 0);
    const effectiveChatId = (tgChatId.trim() || alertConfig?.chatId || '').trim();

    if (!effectiveHasToken || !effectiveChatId) {
      if (nextEnabled) {
        setTgFeedback({
          type: 'err',
          text: 'Masukkan Bot Token dan Chat ID Telegram terlebih dahulu lalu klik Simpan Konfigurasi.',
        });
      }
      return;
    }

    try {
      setTgBusy(true);
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: nextEnabled,
          botToken: tgBotToken.trim() || undefined,
          chatId: effectiveChatId,
          messageThreadId: tgTopicId.trim(),
          timezone: tgTimezone,
          globalThresholds: {
            cpuPercent: tgCpu,
            memoryPercent: tgRam,
            storagePercent: tgDisk,
            tempCelsius: tgTemp,
            bandwidthMbps: tgBandwidth,
            loadAvg1m: tgLoad,
            batteryPercent: tgBattery,
            cooldownMinutes: tgCooldown,
            consecutiveChecks: tgChecks,
            offlineAlert: nextOffline,
            recoveryAlert: nextRecovery,
            powerAlert: nextPower,
            loginAlert: nextLogin,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan konfigurasi Telegram');
      }
      tgFormDirtyRef.current = false;
      setTgBotToken('');
      if (successMsg) {
        setTgFeedback({ type: 'ok', text: successMsg });
      }
      await onRefreshCluster();
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleToggleTgEnabled = async (nextChecked: boolean) => {
    setTgEnabled(nextChecked);
    tgFormDirtyRef.current = true;
    await persistTelegramState(
      { enabled: nextChecked },
      nextChecked
        ? 'Peringatan Telegram otomatis berhasil diaktifkan.'
        : 'Peringatan Telegram otomatis dinonaktifkan.'
    );
  };

  const handleToggleThresholdFlag = async (
    key: 'offlineAlert' | 'recoveryAlert' | 'powerAlert' | 'loginAlert',
    nextVal: boolean
  ) => {
    if (key === 'offlineAlert') setTgOffline(nextVal);
    if (key === 'recoveryAlert') setTgRecovery(nextVal);
    if (key === 'powerAlert') setTgPower(nextVal);
    if (key === 'loginAlert') setTgLogin(nextVal);
    tgFormDirtyRef.current = true;

    const effectiveHasToken = Boolean(alertConfig?.hasBotToken || tgBotToken.trim().length > 0);
    const effectiveChatId = (tgChatId.trim() || alertConfig?.chatId || '').trim();
    if (effectiveHasToken && effectiveChatId) {
      await persistTelegramState(
        { [key]: nextVal },
        key === 'loginAlert'
          ? nextVal
            ? 'Notifikasi Telegram login SSH/Server diaktifkan.'
            : 'Notifikasi Telegram login SSH/Server dinonaktifkan.'
          : undefined
      );
    }
  };

  const handleTimezoneChange = async (nextTz: string) => {
    const cleanTz = nextTz.trim();
    setTgTimezone(cleanTz);
    if (!isValidTimeZone(cleanTz)) {
      setTgFeedback({
        type: 'err',
        text: `Zona waktu "${cleanTz}" tidak valid. Gunakan nama IANA seperti Asia/Jakarta atau UTC.`,
      });
      return;
    }
    setConfiguredTimeZone(cleanTz);
    tgFormDirtyRef.current = true;
    try {
      setTgBusy(true);
      setTgFeedback(null);
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezone: cleanTz }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan zona waktu.');
      }
      tgFormDirtyRef.current = false;
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: `Zona waktu diperbarui ke ${cleanTz} (${formatDateTimeInTz(new Date(), cleanTz, { includeZoneName: true })}).`,
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleSaveTelegramConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setTgBusy(true);
    setTgFeedback(null);
    try {
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: tgEnabled,
          botToken: tgBotToken.trim() || undefined,
          chatId: tgChatId.trim(),
          messageThreadId: tgTopicId.trim(),
          timezone: tgTimezone.trim() || DEFAULT_TIMEZONE,
          globalThresholds: {
            cpuPercent: tgCpu,
            memoryPercent: tgRam,
            storagePercent: tgDisk,
            tempCelsius: tgTemp,
            bandwidthMbps: tgBandwidth,
            loadAvg1m: tgLoad,
            batteryPercent: tgBattery,
            cooldownMinutes: tgCooldown,
            consecutiveChecks: tgChecks,
            offlineAlert: tgOffline,
            recoveryAlert: tgRecovery,
            powerAlert: tgPower,
            loginAlert: tgLogin,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan konfigurasi Telegram.');
      }
      setConfiguredTimeZone(tgTimezone.trim() || DEFAULT_TIMEZONE);
      tgFormDirtyRef.current = false;
      setTgBotToken('');
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: 'Konfigurasi notifikasi Telegram, zona waktu, dan aturan multi-server berhasil disimpan.',
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleTestTelegram = async () => {
    setTgBusy(true);
    setTgFeedback(null);
    try {
      const res = await authFetch('/api/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: tgBotToken.trim() || undefined,
          chatId: tgChatId.trim() || undefined,
          messageThreadId: tgTopicId.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengirim pesan tes Telegram.');
      }
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: 'Pesan tes berhasil dikirim ke Telegram Anda!',
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleTogglePwaPush = async () => {
    setPwaPushBusy(true);
    setPwaPushFeedback(null);
    try {
      const isSubscribed =
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        localStorage.getItem('jagaku_browser_notif') === '1';

      if (isSubscribed) {
        const res = await unsubscribeFromPwaPush(authFetch);
        if (!res.ok) throw new Error(res.error ?? 'Gagal menonaktifkan notifikasi PWA');
        setPwaPushStatus(res.status ?? null);
        setPwaPushFeedback({
          type: 'ok',
          text: 'Notifikasi Web Push PWA pada perangkat ini telah dinonaktifkan.',
        });
      } else {
        const res = await subscribeToPwaPush(authFetch);
        if (!res.ok) throw new Error(res.error ?? 'Gagal mengaktifkan notifikasi PWA');
        setPwaPushStatus(res.status ?? null);
        setPwaPushFeedback({
          type: 'ok',
          text: 'Notifikasi Web Push PWA aktif! Semua notifikasi server akan dikirim ke perangkat ini.',
        });
      }
      await fetchPushConfig();
    } catch (err) {
      setPwaPushFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setPwaPushBusy(false);
    }
  };

  const handleTestPwaPush = async () => {
    setPwaPushBusy(true);
    setPwaPushFeedback(null);
    try {
      const res = await authFetch('/api/alerts/push/test', { method: 'POST' });
      const data = (await res.json()) as { event?: AlertEvent; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengirim tes notifikasi PWA.');
      }
      setPwaPushFeedback({
        type: 'ok',
        text: 'Tes notifikasi Web Push PWA berhasil dikirim! Periksa panel notifikasi perangkat Anda.',
      });
      await onRefreshCluster();
    } catch (err) {
      setPwaPushFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setPwaPushBusy(false);
    }
  };

  const handleSimulateAlert = async (
    nodeId: string,
    metric: 'cpu' | 'battery' | 'power' | 'login' = 'cpu'
  ) => {
    setSimBusyId(`${nodeId}:${metric}`);
    setTgFeedback(null);
    try {
      const res = await authFetch('/api/alerts/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId, metric }),
      });
      const data = (await res.json()) as { event?: AlertEvent; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menjalankan simulasi alert.');
      }
      await onRefreshCluster();
      if (data.event) {
        setTgFeedback({
          type: data.event.telegramSent ? 'ok' : 'err',
          text: `${data.event.message} — ${data.event.telegramStatus}`,
        });
      }
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setSimBusyId(null);
    }
  };

  const handleClearHistory = async () => {
    await authFetch('/api/alerts/history', { method: 'DELETE' });
    await onRefreshCluster();
  };

  const handleCopySnippet = async (text: string, target: 'install' | 'uninstall' = 'install') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setTimeout(() => setCopiedTarget((cur) => (cur === target ? null : cur)), 1800);
    } catch {
      // ignore clipboard fallback
    }
  };

  const handleControlTarget = async (
    nodeId: string,
    targetType: 'container' | 'service',
    targetId: string,
    action: 'start' | 'stop' | 'restart'
  ) => {
    const busyKey = `${nodeId}:${targetType}:${targetId}`;
    setControlBusyKey(busyKey);
    setControlFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(nodeId)}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType, targetId, action }),
      });
      const data = (await res.json()) as {
        command?: { status: string; message?: string };
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menjalankan aksi kontrol.');
      }
      await onRefreshCluster();
      void fetchAuditLogs();
      const status = data.command?.status;
      setControlFeedback({
        type: status === 'pending' ? 'pending' : 'ok',
        text:
          data.command?.message ||
          `${targetType === 'container' ? 'Container' : 'Service'} ${targetId} (${action}) diproses.`,
      });
    } catch (err) {
      setControlFeedback({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setControlBusyKey(null);
    }
  };

  const handlePruneDockerCache = async (nodeId: string) => {
    setPruneDockerBusy(true);
    setControlFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(nodeId)}/docker-prune`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        queued?: boolean;
        reclaimedBytes?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal membersihkan cache Docker.');
      }
      await onRefreshCluster();
      void fetchAuditLogs();
      setControlFeedback({
        type: data.queued ? 'pending' : 'ok',
        text: data.message || 'Pembersihan cache build & dangling image Docker diproses.',
      });
    } catch (err) {
      setControlFeedback({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setPruneDockerBusy(false);
    }
  };

  const activeTimestamps = activeHistory.map((h) => h.timestamp);

  return (
    <div className="space-y-6 min-w-0">
      {/* Header + Segmented View Controls */}
      <div className="space-y-4">
        {subTab !== 'auth-audit' &&
          subTab !== 'network-ports' &&
          subTab !== 'process-db' && (
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-extrabold text-zinc-950 dark:text-zinc-50 leading-snug">
                {pick('Hub Monitor Multi-Server', 'Multi-Server Monitor Hub')}
              </h1>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 font-mono tabular-nums">
                {pick(
                  `${onlineCount}/${clusterNodes.length} Server Online · ${warningOrCritCount} Peringatan Batas${
                    disabledCount > 0 ? ` · ${disabledCount} Dinonaktifkan` : ''
                  } · ${
                    alertConfig?.enabled ? 'Notifikasi Telegram Aktif' : 'Notifikasi Telegram Nonaktif'
                  }`,
                  `${onlineCount}/${clusterNodes.length} Servers Online · ${warningOrCritCount} Threshold Alerts${
                    disabledCount > 0 ? ` · ${disabledCount} Disabled` : ''
                  } · ${
                    alertConfig?.enabled ? 'Telegram Alerts Enabled' : 'Telegram Alerts Disabled'
                  }`
                )}
              </p>
            </div>
          )}

        {alertConfig?.maintenance?.active && alertConfig.maintenance.until && (
          <div className="px-4 py-3 rounded-xl bg-amber-100/90 dark:bg-amber-950/50 border-2 border-amber-500/70 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <PauseCircle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
              <div className="min-w-0">
                <p className="font-extrabold text-amber-950 dark:text-amber-100">
                  {pick('Mode Maintenance Aktif — Notifikasi Dibisukan', 'Maintenance Mode Active — Alerts Muted')}
                </p>
                <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 truncate">
                  {pick('Hingga', 'Until')}{' '}
                  <span className="font-mono font-bold">
                    {formatDateTimeInTz(alertConfig.maintenance.until, tgTimezone)}
                  </span>
                  {alertConfig.maintenance.reason ? ` · ${alertConfig.maintenance.reason}` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={maintBusy}
              onClick={() => void handleSetMaintenance(0)}
              className="px-3 py-1.5 rounded-lg bg-zinc-950 text-[#F5C518] font-bold hover:bg-zinc-800 disabled:opacity-60 shrink-0"
            >
              {pick('Matikan', 'Resume Alerts')}
            </button>
          </div>
        )}

        {subTab !== 'auth-audit' &&
          subTab !== 'network-ports' &&
          subTab !== 'process-db' && (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
              <div className="w-full min-w-0 sm:w-auto overflow-x-auto max-w-full pb-1 scrollbar-none">
                <div className="inline-flex items-center gap-1 p-1 bg-white dark:bg-[#18191e] border-2 border-zinc-900 dark:border-zinc-700 rounded-xl shadow-[2px_2px_0px_#18181b]">
                  <button
                    type="button"
                    onClick={() => selectSubTab('cluster')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      subTab === 'cluster'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <Server className="w-3.5 h-3.5" />
                    <span>
                      {pick('Semua Server', 'All Servers')} ({clusterNodes.length})
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectSubTab('telemetry')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      subTab === 'telemetry'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <Activity className="w-3.5 h-3.5" />
                    <span>{pick('Detail Sistem', 'System Details')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectSubTab('docker')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      subTab === 'docker'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <Box className="w-3.5 h-3.5" />
                    <span>
                      {pick('Docker & Containers', 'Docker & Containers')} (
                      {clusterNodes.reduce(
                        (sum, n) =>
                          sum + (n.metrics?.containers?.filter((c) => c.status === 'running').length ?? 0),
                        0
                      )}
                      )
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectSubTab('nginx')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      subTab === 'nginx'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>{pick('Nginx Server', 'Nginx Server')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectSubTab('pm2')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      subTab === 'pm2'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <Cpu className="w-3.5 h-3.5" />
                    <span>{pick('PM2 Services', 'PM2 Services')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => selectSubTab('terminal')}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      subTab === 'terminal'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>Terminal</span>
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="neo-btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl whitespace-nowrap w-full sm:w-auto"
              >
                <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>{pick('Tambah Server', 'Add Server')}</span>
              </button>
            </div>
          )}
      </div>

      {tgFeedback && (
        <div
          className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
            tgFeedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          <span>{tgFeedback.text}</span>
          <button
            type="button"
            onClick={() => setTgFeedback(null)}
            className="p-1 rounded hover:bg-black/5"
            aria-label="Tutup pesan"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* SUB-TAB 1: BESZEL-STYLE MULTI-SERVER HUB */}
      {subTab === 'cluster' && (
        <div className="space-y-5">
          {/* Cluster Summary KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Total Sistem', 'Total Systems')}
              </p>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <p className="font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                  {clusterNodes.length}
                </p>
                {disabledCount > 0 && (
                  <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {pick(`${disabledCount} nonaktif`, `${disabledCount} disabled`)}
                  </span>
                )}
              </div>
            </div>
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Server Online', 'Online Servers')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
                {onlineCount}
              </p>
            </div>
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Melebihi / Dekat Limit', 'Warning / Critical')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                {warningOrCritCount}
              </p>
            </div>
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Server Offline', 'Offline Servers')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-red-600 dark:text-red-400">
                {offlineCount}
              </p>
            </div>
          </div>

          {/* Search, Status Filter, & Table/Grid Switcher */}
          <div className="neo-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={hubSearch}
                  onChange={(e) => setHubSearch(e.target.value)}
                  placeholder={pick('Cari server, host, OS...', 'Search server, host, OS...')}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'all', label: pick('Semua', 'All') },
                    { id: 'online', label: 'Online' },
                    { id: 'alert', label: pick('Peringatan', 'Alerts') },
                    { id: 'offline', label: 'Offline' },
                    {
                      id: 'disabled',
                      label:
                        disabledCount > 0
                          ? `${pick('Nonaktif', 'Disabled')} (${disabledCount})`
                          : pick('Nonaktif', 'Disabled'),
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHubFilter(f.id)}
                    className={`px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap transition-colors ${
                      hubFilter === f.id
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
              <button
                type="button"
                onClick={() => handleSetHubView('table')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                  hubView === 'table'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>{pick('Tabel Hub', 'Hub Table')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSetHubView('grid')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                  hubView === 'grid'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>{pick('Kartu Grid', 'Grid Cards')}</span>
              </button>
            </div>
          </div>

          {filteredAndSortedNodes.length === 0 ? (
            <div className="neo-card rounded-2xl p-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
              {pick(
                'Tidak ada server yang cocok dengan filter pencarian saat ini.',
                'No servers match the current search filter.'
              )}
            </div>
          ) : hubView === 'table' ? (
            /* BESZEL SYSTEMS TABLE */
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-600 dark:text-zinc-400">
                      <th className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>{pick('Sistem', 'System')}</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('cpu')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>CPU</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('memory')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Memori</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('disk')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Disk</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('network')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Jaringan</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('load')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Load / Suhu</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('status')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Status</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {filteredAndSortedNodes.map((node) => {
                      const m = node.metrics;
                      const st = statusTextLabel(node.status);
                      const effCpu = node.thresholds.useCustom
                        ? node.thresholds.cpuPercent
                        : alertConfig?.globalThresholds.cpuPercent ?? 85;
                      const effRam = node.thresholds.useCustom
                        ? node.thresholds.memoryPercent
                        : alertConfig?.globalThresholds.memoryPercent ?? 85;
                      const effDisk = node.thresholds.useCustom
                        ? node.thresholds.storagePercent
                        : alertConfig?.globalThresholds.storagePercent ?? 90;

                      const renderBar = (val: number, limit: number) => (
                        <div className="w-20 h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden mt-1">
                          <div
                            className={`h-full ${val >= limit ? 'bg-red-500' : 'bg-[#F5C518]'}`}
                            style={{ width: `${m ? Math.min(100, Math.max(3, val)) : 0}%` }}
                          />
                        </div>
                      );

                      const localIps = getLocalIpsFromMetrics(m);
                      const isNodeDisabled = Boolean(node.disabled || node.status === 'disabled');
                      return (
                        <tr
                          key={node.id}
                          className={`hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 transition-colors ${
                            isNodeDisabled ? 'opacity-65' : ''
                          }`}
                        >
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedNodeId(node.id);
                                selectSubTab('telemetry');
                              }}
                              className="text-left group"
                            >
                              <p className="font-display font-extrabold text-zinc-950 dark:text-zinc-50 group-hover:underline decoration-[#F5C518] decoration-2 underline-offset-4">
                                {node.name}
                              </p>
                              <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                                {node.region} · {m?.hostname ?? node.id} ·{' '}
                                {node.mode === 'local' ? 'Lokal' : node.mode.toUpperCase()}
                                {isNodeDisabled
                                  ? ' · Dinonaktifkan'
                                  : node.thresholds.notificationsEnabled === false
                                  ? ' · Notif Nonaktif'
                                  : ''}
                                {node.mode === 'push' && node.agentInfo?.needsUpdate ? (
                                  <span className="ml-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-400/60">
                                    <AlertTriangle className="w-2.5 h-2.5" />
                                    Update Script (v{node.agentInfo.latestVersion})
                                  </span>
                                ) : node.mode === 'push' && node.agentInfo?.status === 'up_to_date' ? (
                                  <span className="ml-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-400/60">
                                    <ShieldCheck className="w-2.5 h-2.5" />
                                    v{node.agentInfo.reportedVersion || node.agentInfo.latestVersion}
                                  </span>
                                ) : null}
                              </p>
                              <p
                                className="text-[11px] font-mono text-zinc-700 dark:text-zinc-300 mt-0.5 flex items-center gap-1"
                                title={localIps.length > 0 ? localIps.join(', ') : undefined}
                              >
                                <Network className="w-3 h-3 text-[#D99B00] dark:text-[#F5C518] shrink-0" />
                                <span className="text-zinc-500 dark:text-zinc-400">IP Lokal:</span>
                                <span className="font-semibold">
                                  {localIps.length > 0 ? localIps.join(', ') : '—'}
                                </span>
                              </p>
                            </button>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                (m?.cpu.usagePercent ?? 0) >= effCpu
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {m ? `${m.cpu.usagePercent.toFixed(1)}%` : '—'}
                            </span>
                            {renderBar(m?.cpu.usagePercent ?? 0, effCpu)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                (m?.memory.usagePercent ?? 0) >= effRam
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {m ? `${m.memory.usagePercent.toFixed(1)}%` : '—'}
                            </span>
                            {renderBar(m?.memory.usagePercent ?? 0, effRam)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                (m?.storage.usagePercent ?? 0) >= effDisk
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {m ? `${m.storage.usagePercent.toFixed(1)}%` : '—'}
                            </span>
                            {renderBar(m?.storage.usagePercent ?? 0, effDisk)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                            {m ? (
                              <div className="space-y-0.5 text-[11px]">
                                <div className="text-sky-700 dark:text-sky-400 font-bold">
                                  ↓ {formatSpeedKbps(m.network.rxRateKbps)}
                                </div>
                                <div className="text-amber-700 dark:text-amber-400 font-bold">
                                  ↑ {formatSpeedKbps(m.network.txRateKbps)}
                                </div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap text-[11px]">
                            {m ? (
                              <div>
                                <div className="font-bold text-zinc-900 dark:text-zinc-100">
                                  Load {m.cpu.loadAvg[0].toFixed(2)}
                                  {typeof m.maxTempC === 'number' ? ` · ${m.maxTempC.toFixed(1)}°C` : ''}
                                  {m.battery?.present && m.battery.percent !== null
                                    ? ` · Bat ${m.battery.percent.toFixed(0)}%`
                                    : ''}
                                </div>
                                <div className="text-zinc-500 dark:text-zinc-400">
                                  {m.containers?.length ?? 0} ct · {m.services?.length ?? 0} svc
                                </div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span className={st.cls}>{st.label}</span>
                            {node.activeAlerts.length > 0 && (
                              <p className="text-[11px] text-red-600 dark:text-red-400 font-mono truncate max-w-[160px]">
                                {node.activeAlerts[0]}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedNodeId(node.id);
                                  selectSubTab('telemetry');
                                }}
                                className="neo-btn-primary px-2.5 py-1 text-[11px] font-bold rounded-lg"
                              >
                                Detail
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedNodeId(node.id);
                                  selectSubTab('terminal');
                                }}
                                className={`neo-btn-secondary p-1.5 rounded-lg ${
                                  node.thresholds.terminalEnabled === false
                                    ? 'text-zinc-400 dark:text-zinc-500 opacity-75'
                                    : 'text-zinc-900 dark:text-zinc-100'
                                }`}
                                title={
                                  node.thresholds.terminalEnabled === false
                                    ? 'Terminal dinonaktifkan untuk server ini (klik untuk detail)'
                                    : 'Buka Akses Terminal Server'
                                }
                                aria-label="Buka Akses Terminal Server"
                              >
                                <Terminal className="w-3.5 h-3.5" />
                              </button>
                              {node.mode === 'push' && (
                                <button
                                  type="button"
                                  disabled={fetchingScriptToken}
                                  onClick={() => void handleOpenAgentScript(node)}
                                  className="neo-btn-secondary p-1.5 rounded-lg text-[#D99B00] dark:text-[#F5C518] disabled:opacity-50"
                                  title="Buka Skrip Setup Agent"
                                  aria-label="Buka Skrip Setup Agent"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={notifToggleBusyId === node.id}
                                onClick={() =>
                                  void handleToggleNodeNotifications(
                                    node,
                                    node.thresholds.notificationsEnabled === false
                                  )
                                }
                                className={`neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50 ${
                                  node.thresholds.notificationsEnabled === false
                                    ? 'text-zinc-400 dark:text-zinc-500'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }`}
                                title={
                                  node.thresholds.notificationsEnabled === false
                                    ? 'Notifikasi server ini nonaktif (klik untuk aktifkan)'
                                    : 'Notifikasi server ini aktif (klik untuk nonaktifkan)'
                                }
                                aria-label="Aktifkan atau nonaktifkan notifikasi server"
                              >
                                {node.thresholds.notificationsEnabled === false ? (
                                  <BellOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Bell className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={disableToggleBusyId === node.id}
                                onClick={() =>
                                  void handleToggleNodeDisabled(node, !isNodeDisabled)
                                }
                                className={`neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50 ${
                                  isNodeDisabled
                                    ? 'text-amber-700 dark:text-amber-300 border-amber-500/60'
                                    : 'text-zinc-600 dark:text-zinc-300'
                                }`}
                                title={
                                  isNodeDisabled
                                    ? 'Server dinonaktifkan sementara (klik untuk aktifkan kembali)'
                                    : 'Nonaktifkan pemantauan & alert server ini sementara'
                                }
                                aria-label="Nonaktifkan atau aktifkan server sementara"
                              >
                                {isNodeDisabled ? (
                                  <Play className="w-3.5 h-3.5" />
                                ) : (
                                  <PauseCircle className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(node)}
                                className="neo-btn-secondary p-1.5 rounded-lg"
                                title="Atur batas & skrip agent"
                                aria-label="Atur batas dan agent"
                              >
                                <Settings2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId === node.id}
                                onClick={() => void handleSimulateAlert(node.id)}
                                className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                title="Simulasi alert ke Telegram"
                                aria-label="Simulasi alert"
                              >
                                <Send className="w-3.5 h-3.5" />
                              </button>
                              {!node.isLocal &&
                                (confirmDeleteId === node.id ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteNode(node.id)}
                                    className="px-2 py-1 text-[11px] font-bold bg-red-600 text-white rounded-lg"
                                  >
                                    Hapus?
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(node.id)}
                                    className="p-1.5 text-zinc-500 hover:text-red-600 rounded-lg"
                                    title="Hapus server"
                                    aria-label="Hapus server"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                ))}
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
            /* GRID VIEW */
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {filteredAndSortedNodes.map((node) => {
                const st = statusTextLabel(node.status);
                const m = node.metrics;
                const effCpu = node.thresholds.useCustom
                  ? node.thresholds.cpuPercent
                  : alertConfig?.globalThresholds.cpuPercent ?? 85;
                const effRam = node.thresholds.useCustom
                  ? node.thresholds.memoryPercent
                  : alertConfig?.globalThresholds.memoryPercent ?? 85;
                const effDisk = node.thresholds.useCustom
                  ? node.thresholds.storagePercent
                  : alertConfig?.globalThresholds.storagePercent ?? 90;

                const localIps = getLocalIpsFromMetrics(m);
                const isNodeDisabled = Boolean(node.disabled || node.status === 'disabled');

                return (
                  <div
                    key={node.id}
                    className={`neo-card rounded-2xl p-5 flex flex-col justify-between gap-4 transition-opacity ${
                      isNodeDisabled ? 'opacity-65 hover:opacity-100' : ''
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                            {node.name}
                          </h2>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono truncate">
                            {node.region} ·{' '}
                            {node.mode === 'local'
                              ? 'Host Lokal'
                              : node.mode === 'push'
                              ? 'Push Agent'
                              : 'Pull HTTP'}{' '}
                            · {m?.hostname ?? node.id}
                            {isNodeDisabled
                              ? ' · Dinonaktifkan'
                              : node.thresholds.notificationsEnabled === false
                              ? ' · Notif Off'
                              : ''}
                          </p>
                          <p
                            className="mt-1.5 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5 truncate"
                            title={localIps.length > 0 ? localIps.join(', ') : undefined}
                          >
                            <Network className="w-3 h-3 text-[#D99B00] dark:text-[#F5C518] shrink-0" />
                            <span className="text-zinc-500 dark:text-zinc-400">IP Lokal:</span>
                            <span className="font-bold text-zinc-900 dark:text-zinc-100 truncate">
                              {localIps.length > 0 ? localIps.join(', ') : '—'}
                            </span>
                          </p>
                        </div>
                        <span className={`text-xs whitespace-nowrap shrink-0 ${st.cls}`}>
                          {st.label}
                        </span>
                      </div>

                      {isNodeDisabled && (
                        <div className="mt-3 p-2.5 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-600 dark:text-zinc-300 flex items-center gap-2">
                          <PauseCircle className="w-4 h-4 shrink-0 text-zinc-500" />
                          <span>
                            {pick(
                              'Server dinonaktifkan sementara — pemantauan & alert dijeda.',
                              'Server temporarily disabled — monitoring & alerts paused.'
                            )}
                          </span>
                        </div>
                      )}

                      {/* Info Status Script Agent */}
                      {node.mode === 'push' && node.agentInfo && (
                        <div className="mt-3">
                          {node.agentInfo.needsUpdate ? (
                            <div className="p-2.5 rounded-xl bg-amber-500/10 dark:bg-amber-950/40 border border-amber-500/50 dark:border-amber-500/40 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between gap-2.5">
                              <div className="flex items-center gap-2 min-w-0">
                                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-bold text-amber-950 dark:text-amber-100">
                                      {pick('Script Agent Perlu Diupdate', 'Agent Script Needs Update')}
                                    </span>
                                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded font-bold bg-amber-200 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200">
                                      v{node.agentInfo.reportedVersion ? node.agentInfo.reportedVersion : '2.7'} → v{node.agentInfo.latestVersion}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5 truncate">
                                    {pick(
                                      'Pembaruan script agent tersedia untuk keamanan & relay fitur.',
                                      'New agent script available with security & telemetry updates.'
                                    )}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleOpenAgentScript(node)}
                                className="px-2.5 py-1.5 text-xs font-bold rounded-lg bg-[#F5C518] hover:bg-[#e6b810] text-zinc-950 shrink-0 border border-zinc-900 dark:border-zinc-700 shadow-xs transition-colors flex items-center gap-1"
                                title={pick('Buka panduan & perintah update script', 'Open script update command')}
                              >
                                <RotateCw className="w-3 h-3" />
                                <span>{pick('Update Script', 'Update')}</span>
                              </button>
                            </div>
                          ) : node.agentInfo.status === 'up_to_date' ? (
                            <div className="px-3 py-1.5 rounded-xl bg-emerald-500/10 dark:bg-emerald-950/30 border border-emerald-500/30 dark:border-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-xs flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                <span className="font-semibold text-[11px]">
                                  {pick('Script Agent Versi Terbaru', 'Agent Script Up-to-Date')}
                                </span>
                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded font-bold bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300">
                                  v{node.agentInfo.reportedVersion || node.agentInfo.latestVersion}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleOpenAgentScript(node)}
                                className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline shrink-0"
                              >
                                {pick('Lihat Script', 'View Script')}
                              </button>
                            </div>
                          ) : node.agentInfo.status === 'awaiting_agent' ? (
                            <div className="px-3 py-1.5 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 text-xs flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0 text-[11px]">
                                <Clock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                                <span className="truncate">
                                  {pick('Menunggu agen pertama kali', 'Awaiting first agent contact')}
                                </span>
                                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 font-bold">
                                  v{node.agentInfo.latestVersion}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleOpenAgentScript(node)}
                                className="text-[11px] font-bold text-[#D99B00] dark:text-[#F5C518] hover:underline shrink-0"
                              >
                                {pick('Salin Script', 'Copy Script')}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      )}

                      {node.activeAlerts.length > 0 && (
                        <div className="mt-3 p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-900 text-xs font-bold text-red-700 dark:text-red-300 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{node.activeAlerts.join(' · ')}</span>
                        </div>
                      )}

                      {node.lastError && !node.isLocal && !isNodeDisabled && (
                        <p className="mt-2 text-[11px] font-mono text-red-600 dark:text-red-400 truncate">
                          Error: {node.lastError}
                        </p>
                      )}

                      <div className="mt-4 space-y-3 text-xs">
                        {[
                          {
                            label: 'CPU',
                            value: m?.cpu.usagePercent ?? 0,
                            limit: effCpu,
                            sub: m ? `${m.cpu.cores} Core · Load ${m.cpu.loadAvg[0].toFixed(2)}` : '-',
                          },
                          {
                            label: 'RAM',
                            value: m?.memory.usagePercent ?? 0,
                            limit: effRam,
                            sub: m
                              ? `${formatBytes(m.memory.usedBytes)} / ${formatBytes(
                                  m.memory.totalBytes
                                )}`
                              : '-',
                          },
                          {
                            label: 'Disk',
                            value: m?.storage.usagePercent ?? 0,
                            limit: effDisk,
                            sub: m
                              ? `${formatBytes(m.storage.usedBytes)} / ${formatBytes(
                                  m.storage.totalBytes
                                )}`
                              : '-',
                          },
                        ].map((bar) => {
                          const over = bar.value >= bar.limit;
                          return (
                            <div key={bar.label}>
                              <div className="flex items-center justify-between mb-1 font-mono tabular-nums">
                                <span className="font-bold text-zinc-800 dark:text-zinc-200">
                                  {bar.label}{' '}
                                  <span className="font-normal text-zinc-500 dark:text-zinc-400">
                                    ({bar.sub})
                                  </span>
                                </span>
                                <span
                                  className={`font-extrabold ${
                                    over
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-zinc-950 dark:text-zinc-100'
                                  }`}
                                >
                                  {m ? `${bar.value.toFixed(1)}%` : '—'}{' '}
                                  <span className="text-[11px] font-normal text-zinc-400">
                                    / limit {bar.limit}%
                                  </span>
                                </span>
                              </div>
                              <div className="relative w-full h-2.5 bg-zinc-100 dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
                                <div
                                  className={`h-full transition-all duration-200 ${
                                    over ? 'bg-red-500' : 'bg-[#F5C518]'
                                  }`}
                                  style={{
                                    width: `${m ? Math.min(100, Math.max(2, bar.value)) : 0}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                        <span>
                          Net: {m ? `${formatSpeedKbps(m.network.rxRateKbps)} ↓` : '—'} /{' '}
                          {m ? `${formatSpeedKbps(m.network.txRateKbps)} ↑` : '—'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Uptime: {m ? formatDuration(m.uptimeSeconds) : '—'}</span>
                        {typeof m?.maxTempC === 'number' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Suhu: {m.maxTempC.toFixed(1)}°C</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedNodeId(node.id);
                            selectSubTab('telemetry');
                          }}
                          className="neo-btn-primary px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap"
                        >
                          Detail Sistem
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedNodeId(node.id);
                            selectSubTab('terminal');
                          }}
                          className={`neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap ${
                            node.thresholds.terminalEnabled === false ? 'opacity-70 text-zinc-500' : ''
                          }`}
                          title={
                            node.thresholds.terminalEnabled === false
                              ? 'Akses terminal dinonaktifkan di pengaturan server'
                              : 'Buka Akses Terminal Server'
                          }
                        >
                          <Terminal className="w-3.5 h-3.5" />
                          <span>
                            {node.thresholds.terminalEnabled === false ? 'Terminal Off' : 'Terminal'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={notifToggleBusyId === node.id}
                          onClick={() =>
                            void handleToggleNodeNotifications(
                              node,
                              node.thresholds.notificationsEnabled === false
                            )
                          }
                          className={`neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            node.thresholds.notificationsEnabled === false
                              ? 'text-zinc-500 dark:text-zinc-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                          title={
                            node.thresholds.notificationsEnabled === false
                              ? 'Klik untuk mengaktifkan notifikasi server ini'
                              : 'Klik untuk menonaktifkan notifikasi server ini'
                          }
                        >
                          {node.thresholds.notificationsEnabled === false ? (
                            <BellOff className="w-3.5 h-3.5" />
                          ) : (
                            <Bell className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {node.thresholds.notificationsEnabled === false ? 'Notif Off' : 'Notif On'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={disableToggleBusyId === node.id}
                          onClick={() => void handleToggleNodeDisabled(node, !isNodeDisabled)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            isNodeDisabled
                              ? 'neo-btn-primary'
                              : 'neo-btn-secondary text-zinc-700 dark:text-zinc-300'
                          }`}
                          title={
                            isNodeDisabled
                              ? 'Aktifkan kembali pemantauan & notifikasi server ini'
                              : 'Nonaktifkan pemantauan & notifikasi server ini sementara'
                          }
                        >
                          {isNodeDisabled ? (
                            <Play className="w-3.5 h-3.5" />
                          ) : (
                            <PauseCircle className="w-3.5 h-3.5" />
                          )}
                          <span>{isNodeDisabled ? 'Aktifkan' : 'Nonaktifkan'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(node)}
                          className="neo-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap"
                        >
                          <Settings2 className="w-3.5 h-3.5" />
                          <span>Batas & Agent</span>
                        </button>
                        {node.mode === 'push' && (
                          <button
                            type="button"
                            disabled={fetchingScriptToken}
                            onClick={() => void handleOpenAgentScript(node)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap disabled:opacity-50 transition-colors ${
                              node.agentInfo?.needsUpdate
                                ? 'bg-amber-100 hover:bg-amber-200 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200 border-2 border-amber-500 shadow-xs'
                                : 'neo-btn-secondary text-[#D99B00] dark:text-[#F5C518]'
                            }`}
                            title={
                              node.agentInfo?.needsUpdate
                                ? `Script agent perlu diupdate: v${node.agentInfo.reportedVersion || '2.7'} → v${node.agentInfo.latestVersion}`
                                : 'Buka Skrip Setup Agent'
                            }
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>
                              {node.agentInfo?.needsUpdate
                                ? pick('Update Skrip Agent', 'Update Agent Script')
                                : pick('Skrip Agent', 'Agent Script')}
                            </span>
                            {node.agentInfo?.needsUpdate && (
                              <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={simBusyId === node.id}
                          onClick={() => void handleSimulateAlert(node.id)}
                          className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap disabled:opacity-50"
                        >
                          <Send className="w-3 h-3" />
                          <span>{simBusyId === node.id ? 'Mengirim...' : 'Uji Limit'}</span>
                        </button>
                      </div>

                      {!node.isLocal && (
                        <>
                          {confirmDeleteId === node.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteNode(node.id)}
                                className="px-2.5 py-1 text-xs font-bold bg-red-600 text-white rounded-lg"
                              >
                                Konfirmasi
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 text-xs font-bold text-zinc-500"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(node.id)}
                              className="p-1.5 text-zinc-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg"
                              aria-label="Hapus server"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Cluster-wide Server Activity & Login Audit Feed */}
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#F5C518]" />
                <div>
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Log Aktivitas & Perubahan Seluruh Server
                  </h2>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Mencatat login SSH/Console/Web, perintah shell/sudo, perubahan paket, config, Docker, service, &amp; Nginx/PM2 di semua server.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={clusterAuditNodeId}
                  onChange={(e) => setClusterAuditNodeId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 font-bold text-xs focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  aria-label="Filter server audit"
                >
                  <option value="all">Semua Server ({clusterNodes.length})</option>
                  {clusterNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>

                <div className="relative w-44">
                  <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Cari user, IP, perintah..."
                    className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => void fetchAuditLogs()}
                  className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                  <span>Segarkan</span>
                </button>
              </div>
            </div>

            <div className="px-5 py-2.5 border-b border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'Semua' },
                    { id: 'auth', label: 'Login & Akses' },
                    { id: 'system', label: 'Shell & Sistem' },
                    { id: 'config', label: 'Konfigurasi & File' },
                    { id: 'nginx', label: 'Nginx' },
                    { id: 'pm2', label: 'PM2' },
                    { id: 'container', label: 'Docker' },
                    { id: 'service', label: 'Service' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setAuditCategory(cat.id)}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors ${
                      auditCategory === cat.id
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              {auditLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearAuditLogs(clusterAuditNodeId)}
                  className="text-[11px] font-bold text-zinc-500 hover:text-red-600 dark:hover:text-red-400"
                >
                  Bersihkan Log
                </button>
              )}
            </div>

            {(() => {
              const q = auditSearch.trim().toLowerCase();
              const filteredLogs = auditLogs.filter((item) => {
                if (clusterAuditNodeId !== 'all' && item.nodeId !== clusterAuditNodeId) return false;
                if (auditCategory !== 'all' && item.category !== auditCategory) return false;
                if (!q) return true;
                return (
                  item.nodeName.toLowerCase().includes(q) ||
                  item.user.toLowerCase().includes(q) ||
                  (item.sourceIp ?? '').toLowerCase().includes(q) ||
                  item.action.toLowerCase().includes(q) ||
                  item.description.toLowerCase().includes(q)
                );
              });

              if (filteredLogs.length === 0) {
                return (
                  <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    Belum ada log aktivitas server yang cocok dengan filter saat ini.
                  </div>
                );
              }

              return (
                <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[340px] overflow-y-auto text-xs">
                  {filteredLogs.slice(0, 120).map((item) => {
                    const meta = AUDIT_CATEGORY_META[item.category] ?? AUDIT_CATEGORY_META.system;
                    return (
                      <div
                        key={item.id}
                        className="px-5 py-3 hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`px-1.5 py-0.5 text-[10px] font-extrabold rounded border ${meta.cls}`}>
                              {meta.label}
                            </span>
                            <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200">
                              {item.nodeName}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-zinc-950 dark:text-zinc-100">
                              {item.user}
                            </span>
                            {item.sourceIp && item.sourceIp !== 'Lokal' && (
                              <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                                ({item.sourceIp})
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-zinc-800 dark:text-zinc-200 break-words">
                            {item.description}
                          </p>
                        </div>

                        <div className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0 sm:text-right">
                          <div>
                            {formatDateTimeInTz(item.timestamp, tgTimezone)}
                          </div>
                          <div className="text-[10px] uppercase text-zinc-400">{item.action}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* SUB-TAB 2: BESZEL-STYLE DETAIL TELEMETRY PER SERVER */}
      {subTab === 'telemetry' && (
        <div className="space-y-6">
          {/* Server Switcher + Beszel Time Window Selector */}
          <div className="neo-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400">Server:</span>
              {clusterNodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedNodeId(node.id)}
                  className={`px-3 py-1.5 text-xs font-bold rounded-xl border-2 transition-colors whitespace-nowrap ${
                    selectedNode?.id === node.id
                      ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                      : 'bg-[#FAF9F6] dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900'
                  }`}
                >
                  {node.name}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedNode && (
                <button
                  type="button"
                  onClick={() => selectSubTab('terminal')}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  <span>Buka Terminal</span>
                </button>
              )}
              <div className="flex items-center gap-1 p-1 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeTelemetryRange(opt.id)}
                    className={`px-2.5 py-1 text-xs font-mono font-bold rounded-lg whitespace-nowrap ${
                      telemetryRange === opt.id
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Beszel System Hardware Metadata Strip */}
          {(() => {
            const detailLocalIps = getLocalIpsFromMetrics(activeMetrics);
            return (
              <div className="neo-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-zinc-600 dark:text-zinc-300">
                  <span className="font-bold text-zinc-950 dark:text-zinc-50">
                    {activeMetrics?.hostname ?? selectedNode?.name ?? '—'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className="inline-flex items-center gap-1 font-bold text-zinc-900 dark:text-zinc-100"
                    title={detailLocalIps.length > 0 ? detailLocalIps.join(', ') : undefined}
                  >
                    <Network className="w-3.5 h-3.5 text-[#D99B00] dark:text-[#F5C518]" />
                    IP Lokal: {detailLocalIps.length > 0 ? detailLocalIps.join(', ') : '—'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{activeMetrics?.platform ?? 'Linux'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeMetrics?.cpu.model ?? 'CPU'} ({activeMetrics?.cpu.cores ?? 0} Core)</span>
                  <span aria-hidden="true">·</span>
                  <span>Uptime {activeMetrics ? formatDuration(activeMetrics.uptimeSeconds) : '—'}</span>
                </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums font-bold">
              <span>Load: {activeMetrics?.cpu.loadAvg.join(' / ') ?? '—'}</span>
              {typeof activeMetrics?.maxTempC === 'number' && (
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                  <Thermometer className="w-3.5 h-3.5" />
                  {activeMetrics.maxTempC.toFixed(1)}°C
                </span>
              )}
              {activeMetrics?.battery?.present && activeMetrics.battery.percent !== null && (
                <span
                  className={`inline-flex items-center gap-1 ${
                    activeMetrics.battery.percent <= tgBattery &&
                    activeMetrics.battery.status !== 'Charging'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  <Battery className="w-3.5 h-3.5" />
                  {activeMetrics.battery.percent.toFixed(0)}% ({activeMetrics.battery.status})
                </span>
              )}
            </div>
          </div>
            );
          })()}

          {/* Hardware & OS Specifications + System Updates Card */}
          {(() => {
            const activeUpdates: SystemUpdateInfo | null = selectedNode?.isLocal
              ? localSystemUpdates
              : activeMetrics?.systemUpdates ?? null;
            const currentNodeId = selectedNode?.id ?? 'local-node';
            const currentNodeName = selectedNode?.name ?? 'Node Utama';
            const nodeUpgradeOutput = upgradeOutputByNode[currentNodeId] ?? null;
            const osDisplay = selectedNode?.isLocal
              ? localSystemUpdates?.osRelease ?? activeMetrics?.platform ?? 'Linux'
              : activeMetrics?.systemUpdates?.osRelease ??
                (activeMetrics?.platform && activeMetrics.platform !== 'Linux Remote'
                  ? activeMetrics.platform
                  : 'Menunggu data OS agen');
            const kernelDisplay =
              activeMetrics?.kernel && activeMetrics.kernel !== '-'
                ? activeMetrics.kernel
                : 'Belum dilaporkan (perbarui skrip agen)';

            return (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Hardware & OS Specs */}
                <div className="neo-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between border-b-2 border-zinc-900 dark:border-zinc-800 pb-3">
                    <h3 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                      <HardDrive className="w-4 h-4 text-[#F5C518]" />
                      <span>Spesifikasi Hardware & OS</span>
                    </h3>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 font-bold">
                      {activeMetrics?.arch ?? '—'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500 block text-[11px]">Sistem Operasi / Kernel</span>
                      <span
                        className="font-bold text-zinc-950 dark:text-zinc-100 truncate block mt-0.5"
                        title={osDisplay}
                      >
                        {osDisplay}
                      </span>
                      <span className="text-[11px] text-zinc-500 block mt-1 truncate" title={kernelDisplay}>
                        Kernel: {kernelDisplay}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500 block text-[11px]">Prosesor (CPU)</span>
                      <span
                        className="font-bold text-zinc-950 dark:text-zinc-100 truncate block mt-0.5"
                        title={activeMetrics?.cpu.model ?? 'CPU'}
                      >
                        {activeMetrics?.cpu.model ?? '—'}
                      </span>
                      <span className="text-[11px] text-zinc-500 block mt-1">
                        {activeMetrics ? `${activeMetrics.cpu.cores} Core · Beban: ${activeMetrics.cpu.usagePercent.toFixed(1)}%` : '—'}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500 block text-[11px]">Memori RAM & Swap</span>
                      <span className="font-bold text-zinc-950 dark:text-zinc-100 block mt-0.5">
                        {activeMetrics
                          ? `${formatBytes(activeMetrics.memory.usedBytes)} / ${formatBytes(
                              activeMetrics.memory.totalBytes
                            )} (${activeMetrics.memory.usagePercent.toFixed(1)}%)`
                          : '—'}
                      </span>
                      <span className="text-[11px] text-zinc-500 block mt-1">
                        Swap:{' '}
                        {activeMetrics?.memory.swapTotalBytes
                          ? `${formatBytes(activeMetrics.memory.swapUsedBytes ?? 0)} / ${formatBytes(
                              activeMetrics.memory.swapTotalBytes
                            )}`
                          : 'Tidak aktif'}
                      </span>
                    </div>

                    {(() => {
                      const rootPart =
                        activeMetrics?.storage.partitions?.find(
                          (p) => p.mount === (activeMetrics?.storage.mount ?? '/')
                        ) ?? activeMetrics?.storage.partitions?.[0];
                      const inodePct = rootPart?.inodeUsagePercent;
                      const hasInode = typeof inodePct === 'number' && (rootPart?.inodeTotal ?? 0) > 0;
                      return (
                        <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                          <span className="text-zinc-500 block text-[11px]">Penyimpanan Utama (Disk)</span>
                          <span className="font-bold text-zinc-950 dark:text-zinc-100 block mt-0.5">
                            {activeMetrics
                              ? `${formatBytes(activeMetrics.storage.usedBytes)} / ${formatBytes(
                                  activeMetrics.storage.totalBytes
                                )} (${activeMetrics.storage.usagePercent.toFixed(1)}%)`
                              : '—'}
                          </span>
                          <span className="text-[11px] text-zinc-500 block mt-1">
                            Mount: {activeMetrics?.storage.mount ?? '/'}
                            {hasInode && (
                              <>
                                {' · '}
                                <span
                                  className={
                                    inodePct >= 90
                                      ? 'font-bold text-red-600 dark:text-red-400'
                                      : inodePct >= 80
                                      ? 'font-bold text-amber-600 dark:text-amber-400'
                                      : 'text-zinc-600 dark:text-zinc-400'
                                  }
                                >
                                  Inode: {inodePct.toFixed(1)}% ({formatCompactCount(rootPart?.inodeUsed ?? 0)}/
                                  {formatCompactCount(rootPart?.inodeTotal ?? 0)})
                                </span>
                              </>
                            )}
                          </span>
                        </div>
                      );
                    })()}

                    {(() => {
                      const localIps = getLocalIpsFromMetrics(activeMetrics);
                      const ifaceIps = (activeMetrics?.network.interfaces ?? [])
                        .filter((ifc) => ifc.address && ifc.address !== '-' && !ifc.address.startsWith('127.'))
                        .map((ifc) => `${ifc.name}: ${ifc.address}`);
                      return (
                        <div className="sm:col-span-2 p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                          <span className="text-zinc-500 block text-[11px]">Alamat IP Lokal & Jaringan</span>
                          <span
                            className="font-bold text-zinc-950 dark:text-zinc-100 block mt-0.5 break-all"
                            title={localIps.join(', ')}
                          >
                            {localIps.length > 0 ? localIps.join(', ') : '—'}
                          </span>
                          <span className="text-[11px] text-zinc-500 block mt-1 truncate" title={ifaceIps.join(' · ')}>
                            {ifaceIps.length > 0
                              ? ifaceIps.join(' · ')
                              : `Hostname: ${activeMetrics?.hostname ?? selectedNode?.name ?? '-'}`}
                          </span>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* OS & Library Updates */}
                <div className="neo-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between border-b-2 border-zinc-900 dark:border-zinc-800 pb-3">
                    <h3 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-[#F5C518]" />
                      <span>Update OS & Library ({currentNodeName})</span>
                    </h3>
                    <button
                      type="button"
                      disabled={checkingUpdates}
                      onClick={() => void fetchSystemUpdates(currentNodeId, true)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                      <span>Cek Update</span>
                    </button>
                  </div>

                  <div className="space-y-3 text-xs">
                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
                      <div>
                        <span className="font-bold text-zinc-900 dark:text-zinc-100 block">
                          Status Paket Sistem ({activeUpdates?.packageManager?.toUpperCase() ?? 'SYSTEM'})
                        </span>
                        <span className="text-zinc-500 text-[11px]">
                          {activeUpdates
                            ? activeUpdates.upgradableCount === 0
                              ? 'Sistem dan library sudah up-to-date.'
                              : `${activeUpdates.upgradableCount} paket tersedia untuk diperbarui.`
                            : selectedNode?.isLocal
                            ? 'Memeriksa pembaruan sistem lokal...'
                            : 'Data update OS belum dilaporkan. Klik Cek Update atau perbarui skrip Push Agent.'}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={
                          upgradingSystem ||
                          !activeUpdates ||
                          activeUpdates.upgradableCount === 0 ||
                          selectedNode?.mode === 'pull'
                        }
                        onClick={() => void handleRunSystemUpgrade(currentNodeId, currentNodeName)}
                        className="neo-btn-primary px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap disabled:opacity-50"
                      >
                        {upgradingSystem ? 'Memperbarui...' : 'Perbarui Sistem'}
                      </button>
                    </div>

                    {activeUpdates && activeUpdates.packages.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="font-bold text-zinc-700 dark:text-zinc-300 text-[11px]">
                          Daftar Paket Upgradable (Menampilkan 30 teratas):
                        </span>
                        <div className="max-h-28 overflow-y-auto p-2.5 rounded-xl bg-zinc-950 text-zinc-100 font-mono text-[11px] leading-relaxed">
                          {activeUpdates.packages.join(', ')}
                        </div>
                      </div>
                    )}

                    {nodeUpgradeOutput && (
                      <div
                        className={`p-3 rounded-xl border text-[11px] font-mono leading-relaxed max-h-40 overflow-y-auto ${
                          nodeUpgradeOutput.ok
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 text-emerald-800 dark:text-emerald-200'
                            : 'bg-red-50 dark:bg-red-950/40 border-red-300 text-red-800 dark:text-red-200'
                        }`}
                      >
                        <p className="font-bold mb-1">
                          {nodeUpgradeOutput.ok ? '✅ Info Pembaruan:' : '❌ Hasil Update Gagal:'}
                        </p>
                        <pre className="whitespace-pre-wrap">{nodeUpgradeOutput.output}</pre>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Interactive Crosshair Area Charts Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <TelemetryAreaChart
              title={`Penggunaan CPU (${selectedNode?.name ?? 'Node'})`}
              subtitle="Arahkan kursor pada grafik untuk melihat detail per titik waktu"
              unit="%"
              maxValue={100}
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'CPU',
                  color: '#D97706',
                  values: activeHistory.map((h) => h.cpuPercent),
                },
              ]}
            />

            <TelemetryAreaChart
              title={`Memori RAM & Swap (${selectedNode?.name ?? 'Node'})`}
              subtitle="Utilisasi memori fisik dan partisi swap"
              unit="%"
              maxValue={100}
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'RAM',
                  color: '#16A34A',
                  values: activeHistory.map((h) => h.memoryPercent),
                },
                {
                  label: 'Swap',
                  color: '#7C3AED',
                  values: activeHistory.map((h) => h.swapPercent ?? 0),
                },
              ]}
            />

            <TelemetryAreaChart
              title={`Disk I/O Throughput (${selectedNode?.name ?? 'Node'})`}
              subtitle="Kecepatan baca (Read) dan tulis (Write) disk"
              unit=" KB/s"
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'Read',
                  color: '#0284C7',
                  values: activeHistory.map((h) => h.diskReadKbps ?? 0),
                },
                {
                  label: 'Write',
                  color: '#EA580C',
                  values: activeHistory.map((h) => h.diskWriteKbps ?? 0),
                },
              ]}
            />

            <TelemetryAreaChart
              title={`Bandwidth Jaringan (${selectedNode?.name ?? 'Node'})`}
              subtitle="Kecepatan terima (RX) dan kirim (TX)"
              unit=" KB/s"
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'RX Unduh',
                  color: '#0EA5E9',
                  values: activeHistory.map((h) => h.rxKbps),
                },
                {
                  label: 'TX Unggah',
                  color: '#F59E0B',
                  values: activeHistory.map((h) => h.txKbps),
                },
              ]}
            />
          </div>

          {/* Temperature & Load Average Chart + Memory/Swap Allocation */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7">
              <TelemetryAreaChart
                title="Load Average (1m) & Sensor Suhu"
                subtitle="Beban antrean CPU dan sensor suhu kernel (jika tersedia)"
                unit=""
                timestamps={activeTimestamps}
                rangeStartLabel={rangeMeta.startLabel}
                series={[
                  {
                    label: 'Load 1m',
                    color: '#DC2626',
                    values: activeHistory.map((h) => h.load1m ?? 0),
                  },
                  ...(activeHistory.some((h) => typeof h.tempC === 'number' && h.tempC > 0)
                    ? [
                        {
                          label: 'Suhu °C',
                          color: '#D97706',
                          values: activeHistory.map((h) => h.tempC ?? 0),
                        },
                      ]
                    : []),
                ]}
              />
            </div>

            <div className="lg:col-span-5 neo-card rounded-2xl p-5 space-y-3 text-xs">
              <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                Alokasi Memori, Swap & Sensor
              </h2>

              <div className="space-y-2.5">
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">RAM Terpakai / Total</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics
                      ? `${formatBytes(activeMetrics.memory.usedBytes)} / ${formatBytes(
                          activeMetrics.memory.totalBytes
                        )}`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Page Cache & Buffer</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics ? formatBytes(activeMetrics.memory.cachedBytes) : '—'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Memori Swap</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics?.memory.swapTotalBytes
                      ? `${formatBytes(activeMetrics.memory.swapUsedBytes ?? 0)} / ${formatBytes(
                          activeMetrics.memory.swapTotalBytes
                        )} (${(activeMetrics.memory.swapPercent ?? 0).toFixed(1)}%)`
                      : 'Tidak aktif (0 B)'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Disk I/O Saat Ini</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics
                      ? `R ${formatSpeedKbps(activeMetrics.storage.readRateKbps ?? 0)} · W ${formatSpeedKbps(
                          activeMetrics.storage.writeRateKbps ?? 0
                        )}`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Sensor Suhu</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics?.temperatures && activeMetrics.temperatures.length > 0
                      ? activeMetrics.temperatures
                          .slice(0, 3)
                          .map((s) => `${s.label}: ${s.celsius}°C`)
                          .join(' · ')
                      : 'Tidak terdeteksi (VM/Container)'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-zinc-600 dark:text-zinc-400">Baterai / Daya</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics?.battery?.present && activeMetrics.battery.percent !== null
                      ? `${activeMetrics.battery.percent.toFixed(0)}% (${activeMetrics.battery.status})`
                      : activeMetrics?.battery?.acConnected
                      ? 'AC Terhubung (Tanpa Baterai)'
                      : 'Listrik AC / VM'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Multi-Server Docker Container & Host Service Control */}
          {controlFeedback && (
            <div
              className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
                controlFeedback.type === 'ok'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : controlFeedback.type === 'pending'
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                  : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
              }`}
            >
              <span>{controlFeedback.text}</span>
              <button
                type="button"
                onClick={() => setControlFeedback(null)}
                className="p-1 rounded hover:bg-black/5"
                aria-label="Tutup pesan kontrol"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Remote & Local Docker Containers with Health, Cache Usage & Start/Stop/Restart */}
            {(() => {
              const rawContainers = activeMetrics?.containers ?? [];
              const unhealthyCount = rawContainers.filter(
                (c) => c.healthStatus === 'unhealthy' || c.healthStatus === 'restarting'
              ).length;
              const crashLoopCount = rawContainers.filter(
                (c) => c.crashLoop && c.healthStatus !== 'unhealthy' && c.healthStatus !== 'restarting'
              ).length;
              const sortedContainers = [...rawContainers].sort((a, b) => {
                const rank = (ct: typeof a) => {
                  if (ct.healthStatus === 'unhealthy' || ct.healthStatus === 'restarting') return 0;
                  if (ct.crashLoop) return 1;
                  if (ct.healthStatus === 'starting') return 2;
                  if (ct.status === 'running') return 3;
                  return 4;
                };
                const d = rank(a) - rank(b);
                if (d !== 0) return d;
                return (b.cpuPercent || 0) - (a.cpuPercent || 0);
              });
              const dockerDf = activeMetrics?.dockerDiskUsage;

              return (
                <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Box className="w-4 h-4 text-zinc-500" />
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Kelola Docker ({rawContainers.length})
                      </h2>
                      {unhealthyCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-400/70 bg-red-100 dark:bg-red-950/60 text-[11px] font-bold text-red-700 dark:text-red-300">
                          <AlertTriangle className="w-3 h-3" />
                          <span>{unhealthyCount} Unhealthy</span>
                        </span>
                      )}
                      {crashLoopCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-400/70 bg-amber-100 dark:bg-amber-950/60 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                          <RotateCw className="w-3 h-3" />
                          <span>{crashLoopCount} Crash Loop</span>
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                      {selectedNode?.mode === 'push'
                        ? 'Via Antrean Agent (5s)'
                        : selectedNode?.mode === 'pull'
                        ? 'Langsung (Pull HTTPS)'
                        : 'Host Lokal'}
                    </span>
                  </div>
                  <div className="overflow-x-auto max-h-[340px] overflow-y-auto flex-1">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4">Container</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3 text-right">CPU / RAM</th>
                          <th className="py-2.5 px-4 text-right">Kontrol</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                        {sortedContainers.map((ct) => {
                          const targetKey = ct.id || ct.name;
                          const busy = controlBusyKey === `${selectedNode?.id}:container:${targetKey}`;
                          const isRunning = ct.status === 'running';
                          const uptimeLabel = ct.uptime
                            ? formatDockerUptime(ct.uptime, undefined, ct.status) ?? ct.uptime
                            : null;
                          const ports = ct.ports ?? [];
                          const isUnhealthy =
                            ct.healthStatus === 'unhealthy' || ct.healthStatus === 'restarting';
                          const isCrash = Boolean(ct.crashLoop) && !isUnhealthy;

                          return (
                            <tr
                              key={ct.id}
                              className={
                                isUnhealthy
                                  ? 'bg-red-50/70 dark:bg-red-950/20 hover:bg-red-50 dark:hover:bg-red-950/30'
                                  : isCrash
                                  ? 'bg-amber-50/60 dark:bg-amber-950/15 hover:bg-amber-50 dark:hover:bg-amber-950/25'
                                  : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
                              }
                            >
                              <td className="py-2.5 px-4 font-sans">
                                <p className="font-bold text-zinc-950 dark:text-zinc-100">{ct.name}</p>
                                <p className="text-[11px] font-mono text-zinc-500 truncate max-w-[180px]">
                                  {ct.image}
                                </p>
                                {ports.length > 0 ? (
                                  <div className="mt-1 flex flex-wrap items-center gap-1">
                                    {ports.slice(0, 4).map((portStr) => (
                                      <span
                                        key={portStr}
                                        className="inline-flex items-center px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/90 border border-zinc-200 dark:border-zinc-700 text-[10px] font-mono text-zinc-700 dark:text-zinc-300"
                                        title={portStr}
                                      >
                                        {formatPortBadge(portStr)}
                                      </span>
                                    ))}
                                    {ports.length > 4 && (
                                      <span
                                        className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400"
                                        title={ports.join(', ')}
                                      >
                                        +{ports.length - 4}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <p className="mt-0.5 text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                                    Port: -
                                  </p>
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
                                  {isCrash && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                                      Crash Loop
                                    </span>
                                  )}
                                </div>
                                {uptimeLabel && (
                                  <div
                                    className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400"
                                    title={ct.rawStatus || (isRunning ? `Sudah berjalan ${uptimeLabel}` : uptimeLabel)}
                                  >
                                    <Clock className="w-3 h-3 shrink-0" />
                                    <span>{uptimeLabel}</span>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <div>{ct.cpuPercent.toFixed(1)}%</div>
                                <div className="text-[11px] text-zinc-500">{ct.memoryMb} MB</div>
                              </td>
                              <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                {selectedNode && (
                                  <div className="inline-flex items-center gap-1">
                                    {isRunning ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleControlTarget(
                                              selectedNode.id,
                                              'container',
                                              targetKey,
                                              'restart'
                                            )
                                          }
                                          className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                          title="Restart container"
                                          aria-label={`Restart ${ct.name}`}
                                        >
                                          <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleControlTarget(
                                              selectedNode.id,
                                              'container',
                                              targetKey,
                                              'stop'
                                            )
                                          }
                                          className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                          title="Matikan container"
                                        >
                                          <Square className="w-3 h-3 fill-current" />
                                          <span>Matikan</span>
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void handleControlTarget(
                                            selectedNode.id,
                                            'container',
                                            targetKey,
                                            'start'
                                          )
                                        }
                                        className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                        title="Jalankan container"
                                      >
                                        <Play className="w-3 h-3 fill-current" />
                                        <span>Jalankan</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {sortedContainers.length === 0 && (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-8 text-center font-sans text-zinc-500 dark:text-zinc-400"
                            >
                              Tidak ada container yang dilaporkan oleh server ini.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {dockerDf && (
                    <div className="px-4 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-900/50 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                          <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
                          <span>Ruang &amp; Cache Docker</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300">
                            Dapat dibersihkan:{' '}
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
                          {selectedNode && selectedNode.mode !== 'pull' && (
                            <button
                              type="button"
                              disabled={pruneDockerBusy}
                              onClick={() => void handlePruneDockerCache(selectedNode.id)}
                              className="neo-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                              title="Hapus build cache & dangling image Docker yang tidak terpakai (container & volume tetap aman)"
                            >
                              <Trash2
                                className={`w-3 h-3 ${pruneDockerBusy ? 'animate-pulse text-amber-600' : ''}`}
                              />
                              <span>
                                {pruneDockerBusy ? 'Membersihkan...' : 'Bersihkan Cache Build'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Images{dockerDf.imagesCount !== undefined ? ` (${dockerDf.imagesCount})` : ''}
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.imagesSizeBytes)}
                          </div>
                          {dockerDf.imagesReclaimableBytes > 0 && (
                            <div className="text-[10px] font-mono text-amber-700 dark:text-amber-400">
                              Sisa {formatBytes(dockerDf.imagesReclaimableBytes)}
                            </div>
                          )}
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Containers
                            {dockerDf.containersCount !== undefined ? ` (${dockerDf.containersCount})` : ''}
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.containersSizeBytes)}
                          </div>
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Volumes
                            {dockerDf.volumesCount !== undefined ? ` (${dockerDf.volumesCount})` : ''}
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.volumesSizeBytes)}
                          </div>
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Build Cache
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.buildCacheSizeBytes)}
                          </div>
                          {dockerDf.buildCacheReclaimableBytes > 0 && (
                            <div className="text-[10px] font-mono text-amber-700 dark:text-amber-400">
                              Sisa {formatBytes(dockerDf.buildCacheReclaimableBytes)}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Host Systemd / Daemon Service Control */}
            <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cog className="w-4 h-4 text-zinc-500" />
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Kelola Service Host ({activeMetrics?.services?.length ?? 0})
                  </h2>
                </div>
                <div className="relative w-44">
                  <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={serviceSearch}
                    onChange={(e) => setServiceSearch(e.target.value)}
                    placeholder="Cari service..."
                    className="w-full pl-7 pr-2.5 py-1 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
              </div>
              <div className="overflow-x-auto max-h-[360px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                      <th className="py-2.5 px-4">Service Unit</th>
                      <th className="py-2.5 px-3">State</th>
                      <th className="py-2.5 px-3 text-right">CPU / RAM</th>
                      <th className="py-2.5 px-4 text-right">Kontrol</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                    {(activeMetrics?.services ?? [])
                      .filter((svc) => {
                        const q = serviceSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          svc.name.toLowerCase().includes(q) ||
                          svc.description.toLowerCase().includes(q)
                        );
                      })
                      .map((svc) => {
                        const busy = controlBusyKey === `${selectedNode?.id}:service:${svc.name}`;
                        const isActive = svc.activeState === 'active';
                        return (
                          <tr key={svc.name} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                            <td className="py-2.5 px-4 font-sans">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-zinc-950 dark:text-zinc-100">
                                  {svc.name}
                                </span>
                                {svc.protected && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-400"
                                    title="Service kritis dilindungi agar akses server tidak terputus"
                                  >
                                    <Shield className="w-3 h-3" />
                                    <span>Kritis</span>
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[220px]">
                                {svc.description}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span
                                className={`font-bold ${
                                  isActive
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : svc.activeState === 'failed'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-zinc-500 dark:text-zinc-400'
                                }`}
                              >
                                {svc.activeState} ({svc.subState})
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div>{(svc.cpuPercent ?? 0).toFixed(1)}%</div>
                              <div className="text-[11px] text-zinc-500">
                                {svc.memoryMb ?? 0} MB
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              {selectedNode && (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleControlTarget(
                                        selectedNode.id,
                                        'service',
                                        svc.name,
                                        'restart'
                                      )
                                    }
                                    className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                    title="Restart service"
                                    aria-label={`Restart ${svc.name}`}
                                  >
                                    <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                                  </button>
                                  {isActive ? (
                                    <button
                                      type="button"
                                      disabled={busy || Boolean(svc.protected)}
                                      onClick={() =>
                                        void handleControlTarget(
                                          selectedNode.id,
                                          'service',
                                          svc.name,
                                          'stop'
                                        )
                                      }
                                      className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-40"
                                      title={
                                        svc.protected
                                          ? 'Service kritis dilindungi dari stop'
                                          : 'Matikan service'
                                      }
                                    >
                                      <Square className="w-3 h-3 fill-current" />
                                      <span>Matikan</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleControlTarget(
                                          selectedNode.id,
                                          'service',
                                          svc.name,
                                          'start'
                                        )
                                      }
                                      className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                      title="Jalankan service"
                                    >
                                      <Play className="w-3 h-3 fill-current" />
                                      <span>Jalankan</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    {(activeMetrics?.services ?? []).length === 0 && (
                      <tr>
                        <td
                          colSpan={4}
                          className="py-8 text-center font-sans text-zinc-500 dark:text-zinc-400"
                        >
                          Belum ada daftar service host yang dikirim oleh server ini.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Remote Command Queue & Partitions Row */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-zinc-500" />
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Partisi, Inode & Kesehatan Disk
                  </h2>
                </div>
                {(() => {
                  const disks = activeMetrics?.storage.diskHealth ?? [];
                  if (disks.length === 0) return null;
                  const hasFail = disks.some((d) => d.health === 'FAILED');
                  const hasWarn = disks.some((d) => d.health === 'WARNING');
                  return (
                    <span
                      className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                        hasFail
                          ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                          : hasWarn
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                          : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                      }`}
                    >
                      S.M.A.R.T: {hasFail ? 'Bermasalah' : hasWarn ? 'Peringatan' : 'Sehat'}
                    </span>
                  );
                })()}
              </div>
              <div className="p-5 space-y-4 text-xs">
                <div className="space-y-3">
                  {(activeMetrics?.storage.partitions ?? []).map((part) => (
                    <div
                      key={part.mount}
                      className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 space-y-2"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 font-mono mb-1.5">
                          <span className="font-bold text-zinc-950 dark:text-zinc-100 truncate">
                            {part.mount}{' '}
                            <span className="font-normal text-zinc-500">({part.fsType})</span>
                          </span>
                          <span className="tabular-nums font-extrabold text-zinc-950 dark:text-zinc-100 shrink-0">
                            {formatBytes(part.usedBytes)} / {formatBytes(part.totalBytes)} (
                            {part.usagePercent.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              part.usagePercent >= 90
                                ? 'bg-red-500'
                                : part.usagePercent >= 80
                                ? 'bg-amber-500'
                                : 'bg-[#F5C518]'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(2, part.usagePercent))}%` }}
                          />
                        </div>
                      </div>

                      {typeof part.inodeUsagePercent === 'number' && (part.inodeTotal ?? 0) > 0 && (
                        <div className="pt-1 border-t border-zinc-200/70 dark:border-zinc-800/80">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px] mb-1">
                            <span className="text-zinc-500 dark:text-zinc-400">
                              Inode ({part.device})
                            </span>
                            <span
                              className={`tabular-nums font-bold ${
                                part.inodeUsagePercent >= 90
                                  ? 'text-red-600 dark:text-red-400'
                                  : part.inodeUsagePercent >= 80
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-zinc-700 dark:text-zinc-300'
                              }`}
                            >
                              {formatCompactCount(part.inodeUsed ?? 0)} /{' '}
                              {formatCompactCount(part.inodeTotal ?? 0)} ({part.inodeUsagePercent.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="w-full h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full ${
                                part.inodeUsagePercent >= 90
                                  ? 'bg-red-500'
                                  : part.inodeUsagePercent >= 80
                                  ? 'bg-amber-500'
                                  : 'bg-sky-500'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(2, part.inodeUsagePercent))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                  {(activeMetrics?.storage.partitions ?? []).length === 0 && (
                    <p className="text-zinc-500 dark:text-zinc-400">
                      Data partisi belum tersedia untuk node ini.
                    </p>
                  )}
                </div>

                {/* S.M.A.R.T / eMMC Physical Disk Health */}
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-zinc-800 dark:text-zinc-200">
                      Kesehatan Fisik Disk (S.M.A.R.T / eMMC)
                    </span>
                    <span className="text-[11px] text-zinc-500">Dicek berkala setiap 1 jam</span>
                  </div>
                  {(activeMetrics?.storage.diskHealth ?? []).length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {(activeMetrics?.storage.diskHealth ?? []).map((disk) => {
                        const badgeCls =
                          disk.health === 'FAILED'
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : disk.health === 'WARNING'
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                            : disk.health === 'PASSED'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-400/50';
                        const healthLabel =
                          disk.health === 'FAILED'
                            ? 'FAILED'
                            : disk.health === 'WARNING'
                            ? 'PERINGATAN'
                            : disk.health === 'PASSED'
                            ? 'PASSED'
                            : 'UNKNOWN';
                        return (
                          <div
                            key={disk.device}
                            className="p-2.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-zinc-950 dark:text-zinc-100 truncate">
                                  {disk.device}{' '}
                                  {disk.type && (
                                    <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                                      {disk.type}
                                    </span>
                                  )}
                                </div>
                                {disk.model && (
                                  <div className="text-[11px] text-zinc-500 truncate" title={disk.model}>
                                    {disk.model}
                                  </div>
                                )}
                              </div>
                              <span className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border shrink-0 ${badgeCls}`}>
                                {healthLabel}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
                              {typeof disk.tempC === 'number' && (
                                <span
                                  className={
                                    disk.tempC >= 65 ? 'font-bold text-red-600 dark:text-red-400' : ''
                                  }
                                >
                                  Suhu: {disk.tempC.toFixed(0)}°C
                                </span>
                              )}
                              {typeof disk.wearPercent === 'number' && (
                                <span
                                  className={
                                    disk.wearPercent >= 85 ? 'font-bold text-amber-600 dark:text-amber-400' : ''
                                  }
                                >
                                  Wear: {disk.wearPercent}%
                                </span>
                              )}
                              {typeof disk.powerOnHours === 'number' && (
                                <span>Nyala: {disk.powerOnHours.toLocaleString('id-ID')}j</span>
                              )}
                              {typeof disk.reallocatedSectors === 'number' && (
                                <span
                                  className={
                                    disk.reallocatedSectors > 0 ? 'font-bold text-red-600 dark:text-red-400' : ''
                                  }
                                >
                                  Bad Sector: {disk.reallocatedSectors}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Sensor S.M.A.R.T tidak terdeteksi (VPS virtual disk, <code className="font-mono">smartmontools</code> belum terpasang, atau Push Agent perlu diperbarui ke versi terbaru).
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Log Aksi Docker & Service ({selectedNode?.name ?? 'Node'})
                </h2>
              </div>
              <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[300px] overflow-y-auto text-xs">
                {(selectedNode?.recentCommands ?? []).map((cmd) => (
                  <div key={cmd.id} className="px-5 py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-zinc-950 dark:text-zinc-100">
                        {cmd.action.toUpperCase()} {cmd.targetType} · {cmd.targetId}
                      </span>
                      <span
                        className={`font-bold ${
                          cmd.status === 'success'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : cmd.status === 'error'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {cmd.status === 'success'
                          ? 'Berhasil'
                          : cmd.status === 'error'
                          ? 'Gagal'
                          : cmd.status === 'dispatched'
                          ? 'Dikirim ke Agent'
                          : 'Menunggu Agent'}
                      </span>
                    </div>
                    {cmd.message && (
                      <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                        {cmd.message}
                      </p>
                    )}
                  </div>
                ))}
                {(selectedNode?.recentCommands ?? []).length === 0 && (
                  <div className="p-8 text-center text-zinc-500 dark:text-zinc-400">
                    Belum ada perintah start/stop/restart yang dikirim ke server ini.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Persistent Server Login & Activity Audit Log (All servers including agent servers) */}
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#F5C518]" />
                <div>
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Log Aktivitas & Login Server ({selectedNode?.name ?? 'Node'})
                  </h2>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {selectedNode?.isLocal
                      ? 'Lokal (Auth Log, Journald, Sudo, Paket, Shell History, Terminal & Panel Web)'
                      : `Agent (${selectedNode?.mode ?? 'push'}) — Login SSH/Console, Sudo/Shell, Config, Docker, Service & Nginx/PM2`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="relative w-44">
                  <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Cari user, IP, aktivitas..."
                    className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void fetchAuditLogs()}
                  className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                  <span>Segarkan</span>
                </button>
                {selectedNode && (
                  <button
                    type="button"
                    onClick={() => void handleClearAuditLogs(selectedNode.id)}
                    className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg text-zinc-600 hover:text-red-600"
                    title="Bersihkan log aktivitas server ini"
                  >
                    Bersihkan
                  </button>
                )}
              </div>
            </div>

            <div className="px-5 py-2.5 border-b border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'auth', label: 'Login & Akses' },
                  { id: 'system', label: 'Shell & Sistem' },
                  { id: 'config', label: 'Konfigurasi & File' },
                  { id: 'nginx', label: 'Nginx' },
                  { id: 'pm2', label: 'PM2' },
                  { id: 'container', label: 'Docker' },
                  { id: 'service', label: 'Service' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setAuditCategory(cat.id)}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors ${
                    auditCategory === cat.id
                      ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {(() => {
              const nodeIdTarget = selectedNode?.id ?? 'local-node';
              const q = auditSearch.trim().toLowerCase();
              const nodeLogs = auditLogs.filter((item) => {
                if (item.nodeId !== nodeIdTarget) return false;
                if (auditCategory !== 'all' && item.category !== auditCategory) return false;
                if (!q) return true;
                return (
                  item.user.toLowerCase().includes(q) ||
                  (item.sourceIp ?? '').toLowerCase().includes(q) ||
                  item.action.toLowerCase().includes(q) ||
                  item.description.toLowerCase().includes(q)
                );
              });

              if (nodeLogs.length === 0) {
                return (
                  <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    Belum ada log login atau aktivitas perubahan yang tercatat untuk server ini.
                  </div>
                );
              }

              return (
                <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[340px] overflow-y-auto text-xs">
                  {nodeLogs.slice(0, 120).map((item) => {
                    const meta = AUDIT_CATEGORY_META[item.category] ?? AUDIT_CATEGORY_META.system;
                    return (
                      <div
                        key={item.id}
                        className="px-5 py-3 hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`px-1.5 py-0.5 text-[10px] font-extrabold rounded border ${meta.cls}`}>
                              {meta.label}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-zinc-950 dark:text-zinc-100">
                              {item.user}
                            </span>
                            {item.sourceIp && item.sourceIp !== 'Lokal' && (
                              <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                                IP: {item.sourceIp}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-zinc-800 dark:text-zinc-200 break-words">
                            {item.description}
                          </p>
                        </div>

                        <div className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0 sm:text-right">
                          <div>
                            {formatDateTimeInTz(item.timestamp, tgTimezone)}
                          </div>
                          <div className="text-[10px] uppercase text-zinc-400">{item.action}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {/* Per-Core CPU Breakdown */}
          <div className="neo-card rounded-2xl p-5">
            <div className="flex items-baseline justify-between gap-4 mb-4">
              <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                Beban Per Core CPU
              </h2>
              <span className="font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-400">
                {activeMetrics?.cpu.cores ?? 0} Thread Aktif
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {(activeMetrics?.cpu.perCore ?? []).map((core) => (
                <div
                  key={core.core}
                  className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800"
                >
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-mono font-bold text-zinc-800 dark:text-zinc-300">
                      Core #{core.core}
                    </span>
                    <span className="font-mono tabular-nums font-extrabold text-zinc-950 dark:text-zinc-100">
                      {core.usagePercent.toFixed(1)}%
                    </span>
                  </div>
                  <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#F5C518] transition-all duration-200"
                      style={{ width: `${Math.min(100, Math.max(2, core.usagePercent))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {(selectedNode?.isLocal || (activeMetrics?.network.interfaces?.length ?? 0) > 0) && (() => {
            const tr = activeMetrics?.network.traffic;
            const todayTotal = (tr?.todayRxBytes ?? 0) + (tr?.todayTxBytes ?? 0);
            const yestTotal =
              tr?.yesterdayRxBytes !== undefined || tr?.yesterdayTxBytes !== undefined
                ? (tr.yesterdayRxBytes ?? 0) + (tr.yesterdayTxBytes ?? 0)
                : null;
            const monthTotal = (tr?.monthRxBytes ?? 0) + (tr?.monthTxBytes ?? 0);
            const prevMonthTotal =
              tr?.prevMonthRxBytes !== undefined || tr?.prevMonthTxBytes !== undefined
                ? (tr.prevMonthRxBytes ?? 0) + (tr.prevMonthTxBytes ?? 0)
                : null;
            const quotaGb = tr?.monthlyQuotaGb ?? selectedNode?.thresholds.monthlyQuotaGb ?? 0;
            const quotaBytes = quotaGb > 0 ? quotaGb * 1024 * 1024 * 1024 : 0;
            const quotaPct = quotaBytes > 0 ? Math.min(999, Number(((monthTotal / quotaBytes) * 100).toFixed(1))) : 0;
            const dailyBars = tr?.dailyHistory ?? [];
            const maxBarBytes = Math.max(
              1,
              ...dailyBars.map((d) => d.rxBytes + d.txBytes)
            );
            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ArrowDownUp className="w-4 h-4 text-[#F5C518]" />
                    <div>
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Ringkasan Kuota Trafik Harian & Bulanan ({selectedNode?.name ?? 'Node'})
                      </h2>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Akumulasi otomatis dari counter RX/TX kernel · Hemat CPU tanpa dependensi tambahan
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    {quotaGb > 0 && (
                      <span
                        className={`px-2 py-1 rounded-lg font-mono font-bold border ${
                          quotaPct >= 95
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : quotaPct >= 80
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                            : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                        }`}
                      >
                        Kuota: {quotaPct.toFixed(1)}% / {quotaGb} GB
                      </span>
                    )}
                    {selectedNode && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(selectedNode)}
                          className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg"
                        >
                          Atur Kuota
                        </button>
                        <button
                          type="button"
                          disabled={resetTrafficBusy}
                          onClick={() => void handleResetNodeTraffic(selectedNode.id)}
                          className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg text-zinc-600 hover:text-red-600 disabled:opacity-50"
                          title="Reset pencatatan kuota trafik server ini"
                        >
                          {resetTrafficBusy ? 'Mereset...' : 'Reset'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="p-5 space-y-4 text-xs">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Hari Ini</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {tr ? formatBytes(todayTotal) : '—'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        ↓ {tr ? formatBytes(tr.todayRxBytes) : '—'} · ↑ {tr ? formatBytes(tr.todayTxBytes) : '—'}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Kemarin</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {yestTotal !== null ? formatBytes(yestTotal) : 'Belum ada'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        {yestTotal !== null
                          ? `↓ ${formatBytes(tr?.yesterdayRxBytes ?? 0)} · ↑ ${formatBytes(tr?.yesterdayTxBytes ?? 0)}`
                          : 'Data terekam per hari'}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Bulan Ini</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {tr ? formatBytes(monthTotal) : '—'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        ↓ {tr ? formatBytes(tr.monthRxBytes) : '—'} · ↑ {tr ? formatBytes(tr.monthTxBytes) : '—'}
                      </span>
                      {quotaBytes > 0 && (
                        <div className="mt-2 w-full h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              quotaPct >= 95
                                ? 'bg-red-500'
                                : quotaPct >= 80
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(2, quotaPct))}%` }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Bulan Lalu</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {prevMonthTotal !== null ? formatBytes(prevMonthTotal) : 'Belum ada'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        {prevMonthTotal !== null
                          ? `↓ ${formatBytes(tr?.prevMonthRxBytes ?? 0)} · ↑ ${formatBytes(tr?.prevMonthTxBytes ?? 0)}`
                          : 'Arsip 12 bulan terakhir'}
                      </span>
                    </div>
                  </div>

                  {dailyBars.length > 0 && (
                    <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span className="font-bold text-zinc-700 dark:text-zinc-300">
                          Tren Trafik Harian ({dailyBars.length} hari tercatat)
                        </span>
                        <div className="flex items-center gap-3 font-mono">
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2.5 h-2.5 rounded-xs bg-sky-500 inline-block" /> Download (RX)
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" /> Upload (TX)
                          </span>
                        </div>
                      </div>

                      <div className="h-24 flex items-end gap-1.5 px-1 pt-2">
                        {dailyBars.map((d) => {
                          const total = d.rxBytes + d.txBytes;
                          const totalPct = total > 0 ? Math.max(6, Math.round((total / maxBarBytes) * 100)) : 2;
                          const rxShare = total > 0 ? Math.round((d.rxBytes / total) * 100) : 50;
                          const txShare = 100 - rxShare;
                          const label = `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}`;
                          return (
                            <div
                              key={d.date}
                              className="flex-1 min-w-0 flex flex-col items-center gap-1 h-full justify-end group"
                              title={`${d.date}\nDownload (RX): ${formatBytes(d.rxBytes)}\nUpload (TX): ${formatBytes(d.txBytes)}\nTotal: ${formatBytes(total)}`}
                            >
                              <div className="w-full max-w-[30px] flex-1 flex items-end">
                                <div
                                  className="w-full rounded-t-md overflow-hidden border border-zinc-900/60 dark:border-zinc-700 flex flex-col justify-end transition-all group-hover:opacity-85"
                                  style={{ height: `${totalPct}%` }}
                                >
                                  <div className="w-full bg-emerald-500" style={{ height: `${txShare}%` }} />
                                  <div className="w-full bg-sky-500" style={{ height: `${rxShare}%` }} />
                                </div>
                              </div>
                              <span className="text-[10px] font-mono text-zinc-500 truncate">
                                {label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Network Ping Latency & Packet Loss Monitor */}
          {(() => {
            const ping = activeMetrics?.network.ping;
            const pingSeries = activeHistory.map((h) => (typeof h.pingMs === 'number' ? h.pingMs : 0));
            const hasPingChart = activeHistory.some((h) => typeof h.pingMs === 'number');
            const statusMeta = !ping
              ? {
                  label: 'Menunggu Agent v2.5',
                  cls: 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700',
                }
              : ping.status === 'down'
              ? {
                  label: 'Koneksi Putus (100% Loss)',
                  cls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
                }
              : ping.status === 'loss'
              ? {
                  label: `Packet Loss (${ping.packetLossPercent.toFixed(0)}%)`,
                  cls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
                }
              : ping.status === 'high'
              ? {
                  label: 'Latensi Tinggi',
                  cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60',
                }
              : {
                  label: 'Stabil',
                  cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60',
                };
            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-[#F5C518]" />
                    <div>
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Latency & Packet Loss Jaringan ({selectedNode?.name ?? 'Node'})
                      </h2>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Probe ping ringan (cache 30 dtk) ke Internet & Gateway Lokal
                        {ping?.method ? ` · Metode: ${ping.method.toUpperCase()}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${statusMeta.cls}`}>
                      {statusMeta.label}
                    </span>
                    {selectedNode && (
                      <button
                        type="button"
                        onClick={() => openEditModal(selectedNode)}
                        className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg"
                      >
                        Atur Target Ping
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch text-xs">
                  <div className="lg:col-span-6 space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Rata-rata RTT</span>
                        <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                          {ping && ping.avgMs !== null ? `${ping.avgMs.toFixed(1)} ms` : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Packet Loss</span>
                        <span
                          className={`font-display text-lg font-extrabold tabular-nums block mt-0.5 ${
                            (ping?.packetLossPercent ?? 0) > 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {ping ? `${ping.packetLossPercent.toFixed(1)}%` : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Jitter</span>
                        <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                          {ping && typeof ping.jitterMs === 'number' ? `${ping.jitterMs.toFixed(1)} ms` : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Min / Max</span>
                        <span className="font-mono text-xs font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-1.5">
                          {ping && typeof ping.minMs === 'number' && typeof ping.maxMs === 'number'
                            ? `${ping.minMs.toFixed(0)} / ${ping.maxMs.toFixed(0)} ms`
                            : '—'}
                        </span>
                      </div>
                    </div>

                    {(ping?.probes ?? []).length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {(ping?.probes ?? []).map((pr) => (
                          <div
                            key={`${pr.target}-${pr.label}`}
                            className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-zinc-950 dark:text-zinc-100 truncate">
                                {pr.label}
                              </div>
                              <div className="font-mono text-[11px] text-zinc-500 truncate">
                                {pr.target} · {pr.method?.toUpperCase() || 'ICMP'}
                              </div>
                            </div>
                            <div className="text-right font-mono shrink-0">
                              <div className="font-extrabold text-zinc-950 dark:text-zinc-100">
                                {pr.avgMs !== null ? `${pr.avgMs.toFixed(1)} ms` : 'Timeout'}
                              </div>
                              <div
                                className={`text-[11px] font-bold ${
                                  pr.packetLossPercent > 0
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                Loss {pr.packetLossPercent.toFixed(0)}%
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {ping
                          ? `Target aktif: ${ping.target}`
                          : 'Perbarui script Push Agent ke versi v2.5 untuk memantau latency & packet loss jaringan server.'}
                      </p>
                    )}
                  </div>

                  <div className="lg:col-span-6">
                    {hasPingChart ? (
                      <TelemetryAreaChart
                        title={`Tren Latency Ping (${ping?.target ?? '1.1.1.1'})`}
                        subtitle="Riwayat waktu respons jaringan (ms)"
                        unit=" ms"
                        timestamps={activeTimestamps}
                        rangeStartLabel={rangeMeta.startLabel}
                        series={[
                          {
                            label: 'Latency',
                            color: '#0EA5E9',
                            values: pingSeries,
                          },
                        ]}
                      />
                    ) : (
                      <div className="h-full min-h-[170px] rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-dashed border-zinc-300 dark:border-zinc-800 flex items-center justify-center p-4 text-center text-zinc-500 dark:text-zinc-400">
                        Grafik riwayat latency akan muncul setelah minimal 2 sampel ping terkumpul.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {(selectedNode?.isLocal || (activeMetrics?.network.interfaces?.length ?? 0) > 0) && (
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Interface Jaringan ({selectedNode?.name ?? 'Node'})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                      <th className="py-3 px-4">Interface</th>
                      <th className="py-3 px-4">Alamat IP</th>
                      <th className="py-3 px-4">MAC</th>
                      <th className="py-3 px-4 text-right">RX Rate</th>
                      <th className="py-3 px-4 text-right">TX Rate</th>
                      <th className="py-3 px-4 text-right">Total RX / TX</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                    {(activeMetrics?.network.interfaces ?? []).map((iface) => (
                      <tr key={iface.name} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                        <td className="py-3 px-4 font-bold text-zinc-950 dark:text-zinc-100">
                          {iface.name}
                        </td>
                        <td className="py-3 px-4 text-zinc-700 dark:text-zinc-300">
                          {iface.address}
                        </td>
                        <td className="py-3 px-4 text-zinc-500 dark:text-zinc-400">{iface.mac}</td>
                        <td className="py-3 px-4 text-right text-zinc-800 dark:text-zinc-200">
                          {formatSpeedKbps(iface.rxRateKbps)}
                        </td>
                        <td className="py-3 px-4 text-right text-zinc-800 dark:text-zinc-200">
                          {formatSpeedKbps(iface.txRateKbps)}
                        </td>
                        <td className="py-3 px-4 text-right text-zinc-500 dark:text-zinc-400">
                          {formatBytes(iface.rxBytes)} / {formatBytes(iface.txBytes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Security: SSH Brute-Force Detection & Listening Ports (ss) */}
          {(() => {
            const sec = activeMetrics?.security;
            const ports = sec?.listeningPorts ?? [];
            const publicCount = ports.filter((p) => p.exposedPublic).length;
            const localCount = ports.length - publicCount;
            const topIps = sec?.topFailedIps ?? [];
            return (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-5 neo-card rounded-2xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#F5C518]" />
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Deteksi Brute-Force SSH
                      </h2>
                    </div>
                    {sec ? (
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                          sec.bruteForceDetected
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : sec.failedSsh24hCount > 0
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                            : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                        }`}
                      >
                        {sec.bruteForceDetected
                          ? 'Brute-Force Terdeteksi'
                          : sec.failedSsh24hCount > 0
                          ? `${sec.failedSsh24hCount} Gagal (24j)`
                          : 'Aman'}
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-zinc-500">Menunggu Agent v2.4</span>
                    )}
                  </div>

                  <div className="p-5 space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Gagal (15 Menit)</span>
                        <span
                          className={`font-display text-lg font-extrabold tabular-nums block mt-0.5 ${
                            (sec?.failedSsh15mCount ?? 0) >= 5
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-zinc-950 dark:text-zinc-50'
                          }`}
                        >
                          {sec ? sec.failedSsh15mCount : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Total Gagal (24 Jam)</span>
                        <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                          {sec ? sec.failedSsh24hCount : '—'}
                        </span>
                      </div>
                    </div>

                    {topIps.length > 0 ? (
                      <div className="space-y-2 pt-1 max-h-[210px] overflow-y-auto">
                        {topIps.map((item) => {
                          const isHot = (item.recentCount ?? 0) >= 5 || item.count >= 15;
                          return (
                            <div
                              key={item.ip}
                              className="px-3 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-zinc-950 dark:text-zinc-100 truncate">
                                  {item.ip}
                                </div>
                                <div className="text-[11px] text-zinc-500 truncate">
                                  Target: <span className="font-mono">{item.lastUser || 'root'}</span>
                                  {item.lastSeenAt ? ` · ${formatTimeInTz(item.lastSeenAt, tgTimezone)}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`font-mono text-[11px] font-extrabold px-2 py-0.5 rounded border shrink-0 ${
                                    isHot
                                      ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                                      : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                                  }`}
                                >
                                  {item.count}x {item.recentCount ? `(${item.recentCount}/15m)` : ''}
                                </span>
                                {selectedNode?.isLocal && (() => {
                                  const alreadyBlocked = Boolean(
                                    fwStatus?.blockedIps?.includes(item.ip)
                                  );
                                  const isBlocking = fwBusyKey === `block:${item.ip}`;
                                  return (
                                    <button
                                      type="button"
                                      disabled={alreadyBlocked || isBlocking}
                                      onClick={() => void handleBlockIp(item.ip, 'auto')}
                                      title={
                                        alreadyBlocked
                                          ? 'IP sudah masuk daftar blokir'
                                          : 'Blokir IP ini via UFW / Fail2ban'
                                      }
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border transition-colors ${
                                        alreadyBlocked
                                          ? 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500 border-zinc-300 dark:border-zinc-700 cursor-default'
                                          : 'bg-red-600 text-white border-red-700 hover:bg-red-700 disabled:opacity-60'
                                      }`}
                                    >
                                      <Ban className="w-3 h-3" />
                                      <span>
                                        {alreadyBlocked
                                          ? 'Diblokir'
                                          : isBlocking
                                          ? '...'
                                          : 'Blokir'}
                                      </span>
                                    </button>
                                  );
                                })()}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 pt-1">
                        {sec
                          ? 'Belum ada percobaan login SSH gagal / brute-force yang terdeteksi.'
                          : 'Perbarui script Push Agent ke versi v2.4 untuk memantau percobaan brute-force SSH & port listening.'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-7 neo-card rounded-2xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Network className="w-4 h-4 text-zinc-500" />
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Port Listening Aktif ({ports.length})
                      </h2>
                    </div>
                    {sec && (
                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold">
                          Publik: {publicCount}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-bold">
                          Lokal: {localCount}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto max-h-[290px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-white dark:bg-zinc-900 z-10">
                        <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4">Protokol</th>
                          <th className="py-2.5 px-4">Bind Address : Port</th>
                          <th className="py-2.5 px-4">Proses</th>
                          <th className="py-2.5 px-4 text-right">Eksposur</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                        {ports.map((p) => (
                          <tr
                            key={`${p.protocol}-${p.address}-${p.port}`}
                            className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40"
                          >
                            <td className="py-2.5 px-4 uppercase font-bold text-zinc-700 dark:text-zinc-300">
                              {p.protocol}
                            </td>
                            <td className="py-2.5 px-4 font-bold text-zinc-950 dark:text-zinc-100">
                              {p.address}:{p.port}
                            </td>
                            <td className="py-2.5 px-4 text-zinc-600 dark:text-zinc-400">
                              {p.process || '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              <span
                                className={`text-[10px] font-sans font-bold px-2 py-0.5 rounded border ${
                                  p.exposedPublic
                                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                                }`}
                              >
                                {p.exposedPublic ? 'Publik / LAN' : 'Localhost'}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {ports.length === 0 && (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-8 text-center font-sans text-zinc-500 dark:text-zinc-400"
                            >
                              {sec
                                ? 'Tidak ada port listening yang terbaca.'
                                : 'Perbarui script Push Agent ke versi v2.4 untuk menampilkan daftar port listening.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Security: Nginx & PM2 Client IP Access Monitoring & Attack Detection */}
          {(() => {
            const sec = activeMetrics?.security;
            const allServiceIps = sec?.topServiceAccessIps ?? [];
            const filteredServiceIps =
              serviceIpFilter === 'all'
                ? allServiceIps
                : allServiceIps.filter((item) => item.source === serviceIpFilter);
            const nginx15m = sec?.nginxAccess15mCount ?? 0;
            const pm215m = sec?.pm2Access15mCount ?? 0;
            const attackDetected = Boolean(sec?.serviceAttackDetected);
            const hasProxyIpsOnly = allServiceIps.some((item) => Boolean(item.proxyOrigin));

            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Globe className="w-4 h-4 text-[#F5C518]" />
                    <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                      Monitoring IP Akses Nginx &amp; PM2
                    </h2>
                    {sec ? (
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                          attackDetected
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : allServiceIps.length > 0
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                            : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                        }`}
                      >
                        {attackDetected
                          ? 'Indikasi Serangan / Akses Berlebih'
                          : allServiceIps.length > 0
                          ? 'Aktif Memantau'
                          : 'Belum Ada Trafik'}
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-zinc-500">
                        Menunggu Telemetri Node
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 tabular-nums">
                      Nginx 15m: <strong>{nginx15m}</strong>
                    </span>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 tabular-nums">
                      PM2 15m: <strong>{pm215m}</strong>
                    </span>
                    <div className="flex items-center gap-1 p-0.5 bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 rounded-lg text-[11px] font-bold">
                      {(['all', 'nginx', 'pm2'] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => setServiceIpFilter(kind)}
                          className={`px-2 py-0.5 rounded-md transition-colors ${
                            serviceIpFilter === kind
                              ? 'bg-[#F5C518] text-zinc-950'
                              : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          {kind === 'all' ? 'Semua' : kind === 'nginx' ? 'Nginx' : 'PM2'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {hasProxyIpsOnly && (
                  <div className="px-5 py-2.5 bg-amber-50/90 dark:bg-amber-950/30 border-b border-amber-300/60 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <span>
                      Terdeteksi IP proxy <strong>Cloudflare / Tailscale</strong> di log. Agar log mencatat
                      IP asli pengunjung (bukan IP edge Cloudflare/Tailscale), aktifkan{' '}
                      <code className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 font-mono">
                        real_ip_header CF-Connecting-IP;
                      </code>{' '}
                      beserta daftar{' '}
                      <code className="px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 font-mono">
                        set_real_ip_from
                      </code>{' '}
                      di Nginx. Tombol blokir otomatis dinonaktifkan untuk IP proxy agar tunnel tidak terputus.
                    </span>
                  </div>
                )}

                <div className="overflow-x-auto max-h-[320px] overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-white dark:bg-zinc-900 z-10">
                      <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                        <th className="py-2.5 px-4">IP Pengakses</th>
                        <th className="py-2.5 px-3">Layanan</th>
                        <th className="py-2.5 px-3 text-right">1m / 15m / 24j</th>
                        <th className="py-2.5 px-3 text-right">Error / Probe</th>
                        <th className="py-2.5 px-3">Target Terakhir</th>
                        <th className="py-2.5 px-4 text-right">Status &amp; Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 tabular-nums">
                      {filteredServiceIps.map((item) => {
                        const alreadyBlocked = Boolean(fwStatus?.blockedIps?.includes(item.ip));
                        const isBlocking = fwBusyKey === `block:${item.ip}`;
                        const isProxy = Boolean(item.proxyOrigin);
                        return (
                          <tr
                            key={`${item.source}-${item.ip}`}
                            className={
                              item.flagged
                                ? 'bg-red-50/70 dark:bg-red-950/20 hover:bg-red-100/60 dark:hover:bg-red-950/30'
                                : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
                            }
                          >
                            <td className="py-2.5 px-4 font-mono">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-zinc-950 dark:text-zinc-100">
                                  {item.ip}
                                </span>
                                {item.proxyOrigin && (
                                  <span
                                    title="IP ini milik proxy Cloudflare/Tailscale karena Nginx/PM2 belum mencatat Real-IP"
                                    className="text-[9px] font-sans font-bold px-1.5 py-0.2 rounded border bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-400/60"
                                  >
                                    Via {item.proxyOrigin === 'cloudflare' ? 'Cloudflare' : 'Tailscale'}
                                  </span>
                                )}
                              </div>
                              {item.lastSeenAt && (
                                <div className="text-[10px] text-zinc-500">
                                  {formatTimeInTz(item.lastSeenAt, tgTimezone)}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`inline-block font-mono text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded border ${
                                  item.source === 'nginx'
                                    ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-400/50'
                                    : 'bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border-indigo-400/50'
                                }`}
                              >
                                {item.source}
                              </span>
                              {item.service && item.service !== item.source && (
                                <span className="ml-1.5 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
                                  {item.service}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono">
                              <span
                                className={`font-bold ${
                                  item.burstCount >= 45
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-zinc-950 dark:text-zinc-100'
                                }`}
                              >
                                {item.burstCount}
                              </span>
                              <span className="text-zinc-400"> / </span>
                              <span className="font-bold">{item.recentCount}</span>
                              <span className="text-zinc-400"> / </span>
                              <span className="text-zinc-500">{item.count}</span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono">
                              <span
                                className={
                                  item.errorCount > 0
                                    ? 'text-amber-700 dark:text-amber-400 font-bold'
                                    : 'text-zinc-400'
                                }
                              >
                                {item.errorCount} err
                              </span>
                              {item.suspiciousCount > 0 && (
                                <span className="ml-1 text-red-600 dark:text-red-400 font-bold">
                                  · {item.suspiciousCount} probe
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] max-w-[220px] truncate text-zinc-700 dark:text-zinc-300">
                              {item.lastMethod || item.lastPath ? (
                                <span
                                  title={`${item.lastMethod ?? ''} ${item.lastPath ?? ''} ${
                                    item.lastStatus ?? ''
                                  }`.trim()}
                                >
                                  {item.lastMethod ? `${item.lastMethod} ` : ''}
                                  {item.lastPath ?? '—'}
                                  {item.lastStatus ? ` (${item.lastStatus})` : ''}
                                </span>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                                {item.flagged && item.attackReasons?.length ? (
                                  <span
                                    title={item.attackReasons.join(' · ')}
                                    className="text-[10px] font-bold px-2 py-0.5 rounded border bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60"
                                  >
                                    {item.attackReasons[0]}
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-bold px-2 py-0.5 rounded border bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700">
                                    Normal
                                  </span>
                                )}
                                {selectedNode?.isLocal && (
                                  <button
                                    type="button"
                                    disabled={alreadyBlocked || isBlocking || isProxy}
                                    onClick={() => void handleBlockIp(item.ip, 'auto')}
                                    title={
                                      isProxy
                                        ? 'IP proxy Cloudflare/Tailscale tidak diblokir agar koneksi tunnel tidak terputus'
                                        : alreadyBlocked
                                        ? 'IP sudah masuk daftar blokir'
                                        : 'Blokir IP ini via UFW / Fail2ban'
                                    }
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border transition-colors ${
                                      alreadyBlocked || isProxy
                                        ? 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500 border-zinc-300 dark:border-zinc-700 cursor-default'
                                        : 'bg-red-600 text-white border-red-700 hover:bg-red-700 disabled:opacity-60'
                                    }`}
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>
                                      {isProxy
                                        ? 'Proxy'
                                        : alreadyBlocked
                                        ? 'Diblokir'
                                        : isBlocking
                                        ? '...'
                                        : 'Blokir'}
                                    </span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {filteredServiceIps.length === 0 && (
                        <tr>
                          <td
                            colSpan={6}
                            className="py-7 px-4 text-center text-zinc-500 dark:text-zinc-400"
                          >
                            Belum ada IP publik yang tercatat mengakses Nginx atau PM2 pada node ini
                            (pemantauan otomatis membaca access/error log Nginx dan log PM2).
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          <SecurityControlsPanel
            isLocalNode={Boolean(selectedNode?.isLocal)}
            status={fwStatus}
            loading={fwLoading}
            busyKey={fwBusyKey}
            feedback={fwFeedback}
            onClearFeedback={() => setFwFeedback(null)}
            onRefresh={() => void fetchFirewallStatus()}
            onBlockIp={handleBlockIp}
            onUnblockIp={handleUnblockIp}
          />

          {(selectedNode?.isLocal || (activeMetrics?.processes?.length ?? 0) > 0) && (() => {
            const displayProcs = selectedNode?.isLocal
              ? processes
              : activeMetrics?.processes ?? [];
            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Proses Sistem Aktif ({selectedNode?.name ?? 'Node'} · Top Memori)
                  </h2>
                  {selectedNode?.isLocal && (
                    <button
                      type="button"
                      onClick={() => void fetchProcesses()}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingProcs ? 'animate-spin' : ''}`} />
                      <span>Segarkan</span>
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                        <th className="py-3 px-4">PID</th>
                        <th className="py-3 px-4">Nama Proses</th>
                        <th className="py-3 px-4">State</th>
                        <th className="py-3 px-4 text-right">Threads</th>
                        <th className="py-3 px-4 text-right">Memori RSS</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                      {displayProcs.map((proc) => (
                        <tr key={proc.pid} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                          <td className="py-2.5 px-4 text-zinc-500 dark:text-zinc-400">{proc.pid}</td>
                          <td className="py-2.5 px-4 font-sans font-bold text-zinc-950 dark:text-zinc-100">
                            {proc.name}
                          </td>
                          <td className="py-2.5 px-4 text-zinc-600 dark:text-zinc-300">
                            {proc.state}
                          </td>
                          <td className="py-2.5 px-4 text-right text-zinc-600 dark:text-zinc-300">
                            {proc.threads}
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-zinc-950 dark:text-zinc-100">
                            {proc.memoryMb.toFixed(1)} MB
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* SUB-TAB: AKSES TERMINAL PER SERVER */}
      {subTab === 'terminal' && (
        <TerminalView
          clusterNodes={clusterNodes}
          selectedNodeId={selectedNodeId}
          onSelectNodeId={setSelectedNodeId}
          authToken={authToken}
          authFetch={authFetch}
          terminalToken={terminalUnlock?.token ?? null}
          terminalTokenExpiresAt={terminalUnlock?.expiresAt ?? null}
          onTerminalUnlock={handleTerminalUnlock}
          onTerminalLock={handleTerminalLock}
          onOpenAgentScript={(node) => void handleOpenAgentScript(node)}
        />
      )}

      {/* SUB-TAB: DOCKER MULTI-SERVER (MERGED WITH COMPOSE & LOGS PER SELECTED SERVER) */}
      {subTab === 'docker' && (
        <div className="space-y-8">
          <ClusterDockerView
            clusterNodes={clusterNodes}
            nodeFilter={dockerNodeFilter}
            onNodeFilterChange={(nextId) => {
              setDockerNodeFilter(nextId);
              if (nextId !== 'all') {
                setSelectedNodeId(nextId);
              }
            }}
            onRefreshCluster={onRefreshCluster}
            onOpenNodeDetail={(nodeId) => {
              setSelectedNodeId(nodeId);
              selectSubTab('telemetry');
            }}
            onOpenNodeConfigs={(nodeId) => {
              setDockerNodeFilter(nodeId);
              setSelectedNodeId(nodeId);
              setTimeout(() => {
                composeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 80);
            }}
            onViewContainerLog={(nodeId, containerName) => {
              setDockerNodeFilter(nodeId);
              setSelectedNodeId(nodeId);
              setSelectedDockerContainerName(containerName);
              setTimeout(() => {
                dockerLogsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 100);
            }}
            authFetch={authFetch}
          />

          {dockerNodeFilter !== 'all' && (
            <div className="space-y-4 pt-2 border-t-2 border-zinc-200 dark:border-zinc-800">
              <div>
                <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                  <FileCode2 className="w-5 h-5" />
                  <span>
                    {pick('Docker Compose & Log Container', 'Docker Compose & Container Logs')} —{' '}
                    {clusterNodes.find((n) => n.id === dockerNodeFilter)?.name ?? dockerNodeFilter}
                  </span>
                </h2>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                  {pick(
                    'Kelola lokasi file docker-compose.yml, jalankan stack, edit konfigurasi, dan pantau log container pada server terpilih.',
                    'Manage docker-compose.yml paths, run stacks, edit configs, and inspect container logs for the selected server.'
                  )}
                </p>
              </div>

              <ServerConfigView
                clusterNodes={clusterNodes}
                selectedNodeId={dockerNodeFilter}
                onSelectNodeId={(nodeId) => {
                  setDockerNodeFilter(nodeId);
                  setSelectedNodeId(nodeId);
                }}
                onRefreshCluster={onRefreshCluster}
                authFetch={authFetch}
                activeTool="docker"
                hideToolTabs
                hideServerBar
                hideDockerContainerTable
                selectedDockerContainerName={selectedDockerContainerName}
                onSelectDockerContainerName={setSelectedDockerContainerName}
                composeSectionRef={composeSectionRef}
                dockerLogsSectionRef={dockerLogsSectionRef}
              />
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB: MONITORING DOMAIN & SSL (UPTIME KUMA-STYLE) */}
      {subTab === 'uptime' && (
        <UptimeView
          monitors={uptimeMonitors}
          onRefreshMonitors={onRefreshUptime}
          authFetch={authFetch}
          focusMonitorId={focusMonitorId}
          focusTrigger={focusTrigger}
        />
      )}

      {/* SUB-TAB: NGINX CONFIG & LOGS */}
      {subTab === 'nginx' && (
        <ServerConfigView
          clusterNodes={clusterNodes}
          selectedNodeId={selectedNodeId}
          onSelectNodeId={setSelectedNodeId}
          onRefreshCluster={onRefreshCluster}
          authFetch={authFetch}
          activeTool="nginx"
          hideToolTabs
        />
      )}

      {/* SUB-TAB: PM2 PROCESS MANAGER & LOGS */}
      {subTab === 'pm2' && (
        <ServerConfigView
          clusterNodes={clusterNodes}
          selectedNodeId={selectedNodeId}
          onSelectNodeId={setSelectedNodeId}
          onRefreshCluster={onRefreshCluster}
          authFetch={authFetch}
          activeTool="pm2"
          hideToolTabs
        />
      )}

      {/* SUB-TAB: THREAT & INCIDENT QUEUE */}
      {subTab === 'incidents' && (
        <IncidentsView
          clusterNodes={clusterNodes}
          timezone={alertConfig?.timezone}
          authFetch={authFetch}
          onCountsChange={onOpenIncidentsCountChange}
        />
      )}

      {/* SUB-TAB: AUTHENTICATION & SSH AUDIT */}
      {subTab === 'auth-audit' && (
        <AuthAuditView timezone={alertConfig?.timezone} authFetch={authFetch} />
      )}

      {/* SUB-TAB: NETWORK & SOCKET DEFENSE */}
      {subTab === 'network-ports' && <NetworkDefenseView authFetch={authFetch} />}

      {/* SUB-TAB: PROCESS INTEGRITY & DATABASE SERVICES */}
      {subTab === 'process-db' && <ProcessDefenseView authFetch={authFetch} />}

      {/* SUB-TAB 4: NOTIFIKASI TELEGRAM & ATURAN MULTI-SERVER */}
      {subTab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: PWA Web Push & Telegram Bot & Global Thresholds */}
          <div className="lg:col-span-5 space-y-6">
            {/* CARD 0: NOTIFIKASI WEB LANGSUNG (TANPA PIHAK KETIGA — ALA LOKASIKU.WEB.ID) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span
                    className={`shrink-0 p-2.5 rounded-xl border transition-colors ${
                      soundEnabled
                        ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/50'
                        : 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    {soundEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
                  </span>
                  <div className="min-w-0">
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 leading-snug">
                      Notifikasi Web Langsung (Lokal)
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed mt-0.5">
                      100% lokal di browser saat web aktif — tanpa pihak ketiga (ala lokasiku.web.id)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onToggleSound}
                  title={
                    soundEnabled
                      ? 'Klik untuk membisukan suara notifikasi'
                      : 'Klik untuk mengaktifkan suara notifikasi'
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 border transition-colors ${
                    soundEnabled
                      ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-500/40 hover:bg-emerald-200/70 dark:hover:bg-emerald-900/60'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700 hover:bg-zinc-200/70 dark:hover:bg-zinc-700'
                  }`}
                >
                  {soundEnabled ? (
                    <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{soundEnabled ? 'Suara Aktif' : 'Bisu'}</span>
                </button>
              </div>

              <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                Bekerja mandiri langsung di tab peramban jagAku tanpa memerlukan bot Telegram,
                server push eksternal, atau konfigurasi akun apa pun:
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex flex-col justify-between gap-2.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-zinc-950 dark:text-zinc-100 flex items-center gap-1.5 min-w-0">
                        <Volume2 className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span className="truncate">Suara Alert Audio</span>
                      </span>
                      <span
                        className={`text-[11px] font-mono font-bold whitespace-nowrap shrink-0 ${
                          soundEnabled
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        {soundEnabled ? 'Aktif' : 'Bisu'}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                      Memutar nada peringatan sintetis otomatis saat terjadi batas limit, offline, atau
                      login SSH.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onToggleSound}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
                    >
                      {soundEnabled ? 'Bisukan' : 'Aktifkan'}
                    </button>
                    {onTestSound && (
                      <button
                        type="button"
                        onClick={() => onTestSound('warning')}
                        className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap bg-[#F5C518] text-zinc-950 hover:bg-[#e5b713] transition-colors"
                        title="Tes bunyi nada lonceng peringatan normal"
                      >
                        Uji Suara
                      </button>
                    )}
                    {onTestSound && (
                      <button
                        type="button"
                        onClick={() => onTestSound('critical')}
                        className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/60 transition-colors"
                        title="Tes bunyi sirine kritis"
                      >
                        Uji Kritis
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1">
                  <span className="font-bold text-zinc-950 dark:text-zinc-100 block">
                    Getar &amp; Judul Tab Berkedip
                  </span>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Judul tab browser otomatis berkedip (<code className="font-mono">🚨 PERINGATAN SERVER</code>) jika tab dibuka di latar belakang, dan ponsel akan bergetar singkat.
                  </p>
                  <div className="pt-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                    ✓ Otomatis aktif saat tab terbuka
                  </div>
                </div>
              </div>
            </div>

            {/* CARD 1: NOTIFIKASI PWA & WEB PUSH (SEMUA SERVER) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="shrink-0 p-2.5 rounded-xl bg-[#F5C518]/25 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                    <Smartphone className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 leading-snug">
                      Notifikasi PWA &amp; Web Push
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed mt-0.5">
                      Kirim langsung ke perangkat Android, iPhone, dan desktop
                    </p>
                  </div>
                </div>
                {(() => {
                  const pwaActive =
                    typeof Notification !== 'undefined' &&
                    Notification.permission === 'granted' &&
                    localStorage.getItem('jagaku_browser_notif') === '1';
                  return (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 border ${
                        pwaActive
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-500/40'
                          : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                      }`}
                    >
                      {pwaActive ? (
                        <Bell className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <BellOff className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{pwaActive ? 'PWA Aktif' : 'Nonaktif'}</span>
                    </span>
                  );
                })()}
              </div>

              <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                Semua notifikasi server (login SSH/Terminal, server offline &amp; recovery, batas
                resource CPU/RAM/Disk, power boot/shutdown, baterai rendah, domain down) terkirim
                ke PWA ini bahkan saat aplikasi ditutup atau layar ponsel mati.
              </p>

              {pwaPushFeedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2 border-2 ${
                    pwaPushFeedback.type === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-800 dark:text-emerald-300'
                      : 'bg-red-50 dark:bg-red-950/50 border-red-500 text-red-700 dark:text-red-300'
                  }`}
                >
                  <span>{pwaPushFeedback.text}</span>
                  <button
                    type="button"
                    onClick={() => setPwaPushFeedback(null)}
                    className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
                    aria-label="Tutup pesan"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-500 dark:text-zinc-400 block text-[11px]">
                    Izin Perangkat Ini:
                  </span>
                  <span className="font-bold text-zinc-950 dark:text-zinc-100">
                    {typeof Notification === 'undefined'
                      ? 'Tidak Didukung'
                      : Notification.permission === 'granted'
                      ? 'Diizinkan (Aktif)'
                      : Notification.permission === 'denied'
                      ? 'Diblokir Pengguna'
                      : 'Belum Diizinkan'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-500 dark:text-zinc-400 block text-[11px]">
                    Total Perangkat PWA:
                  </span>
                  <span className="font-bold text-zinc-950 dark:text-zinc-100 font-mono tabular-nums">
                    {pwaPushStatus?.subscriptionCount ?? 0} Perangkat
                  </span>
                </div>
              </div>

              {(pwaPushStatus?.subscriptions?.length ?? 0) > 0 && (
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1.5">
                  <span className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                    Daftar Perangkat PWA Terdaftar:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {pwaPushStatus?.subscriptions.map((s) => (
                      <span
                        key={s.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-mono bg-zinc-200/80 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-300 dark:border-zinc-700"
                        title={`Terdaftar: ${formatTimeInTz(s.createdAt, tgTimezone)}`}
                      >
                        <Smartphone className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                        <span className="font-semibold">{s.deviceLabel}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={pwaPushBusy}
                  onClick={() => void handleTogglePwaPush()}
                  className="neo-btn-primary px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap disabled:opacity-50"
                >
                  {pwaPushBusy
                    ? 'Memproses...'
                    : typeof Notification !== 'undefined' &&
                      Notification.permission === 'granted' &&
                      localStorage.getItem('jagaku_browser_notif') === '1'
                    ? 'Nonaktifkan di Perangkat Ini'
                    : 'Aktifkan Notifikasi PWA'}
                </button>
                <button
                  type="button"
                  disabled={pwaPushBusy}
                  onClick={() => void handleTestPwaPush()}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Kirim Tes Notifikasi PWA</span>
                </button>
              </div>

              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-normal border-t border-zinc-200 dark:border-zinc-800 pt-2.5">
                💡 <b>Tips:</b> Pada Android &amp; Chrome/Edge desktop notifikasi langsung aktif.
                Pada iPhone/iPad, ketuk <b>Share → Add to Home Screen</b> di Safari (iOS 16.4+) lalu
                buka dari layar utama.
              </p>
            </div>

            {/* CARD 1B: MODE MAINTENANCE (MUTE NOTIFIKASI SEMENTARA) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="shrink-0 p-2.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-400/50">
                    <PauseCircle className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 leading-snug">
                      Mode Maintenance
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed mt-0.5">
                      Bisukan alert otomatis sementara saat update/restart server rumah
                    </p>
                  </div>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 border ${
                    alertConfig?.maintenance?.active
                      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-500/40'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                  }`}
                >
                  {alertConfig?.maintenance?.active ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>

              {alertConfig?.maintenance?.active && alertConfig.maintenance.until ? (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 space-y-2 text-xs">
                  <p className="font-bold text-amber-950 dark:text-amber-100">
                    Notifikasi dibisukan hingga{' '}
                    <span className="font-mono">
                      {formatDateTimeInTz(alertConfig.maintenance.until, tgTimezone)}
                    </span>
                  </p>
                  {alertConfig.maintenance.reason && (
                    <p className="text-amber-900/90 dark:text-amber-200/90">
                      Alasan: {alertConfig.maintenance.reason}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={maintBusy}
                    onClick={() => void handleSetMaintenance(0)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 text-[#F5C518] font-bold hover:bg-zinc-800 disabled:opacity-60"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Matikan Sekarang</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <input
                    type="text"
                    value={maintReason}
                    onChange={(e) => setMaintReason(e.target.value)}
                    maxLength={120}
                    placeholder="Catatan singkat (opsional, mis: Upgrade Docker / Proxmox)"
                    className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400"
                  />
                  <div className="flex flex-wrap gap-2">
                    {[
                      { label: '30 mnt', mins: 30 },
                      { label: '1 jam', mins: 60 },
                      { label: '2 jam', mins: 120 },
                      { label: '6 jam', mins: 360 },
                    ].map((opt) => (
                      <button
                        key={opt.mins}
                        type="button"
                        disabled={maintBusy}
                        onClick={() => void handleSetMaintenance(opt.mins)}
                        className="neo-btn-secondary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
                      >
                        Bisukan {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {maintFeedback && (
                <p
                  className={`text-[11px] font-semibold ${
                    maintFeedback.type === 'ok'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {maintFeedback.text}
                </p>
              )}
            </div>

            {/* CARD 1C: LAPORAN RINGKAS TELEGRAM (DIGEST) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="p-2.5 rounded-xl bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border border-sky-400/50">
                    <CalendarClock className="w-5 h-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                      Laporan Ringkas Telegram (Digest)
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Kirim rekap berkala kondisi semua node, CPU/RAM/Disk &amp; uptime domain
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={digestEnabled}
                    onChange={(e) => {
                      digestDirtyRef.current = true;
                      setDigestEnabled(e.target.checked);
                    }}
                    className="sr-only peer"
                  />
                  <span className="w-9 h-5 bg-zinc-300 dark:bg-zinc-700 rounded-full peer peer-checked:bg-[#F5C518] relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border after:border-zinc-900 after:rounded-full after:w-4 after:h-4 after:transition-all peer-checked:after:translate-x-4" />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="font-bold text-zinc-700 dark:text-zinc-300">Frekuensi</span>
                  <select
                    value={digestFreq}
                    onChange={(e) => {
                      digestDirtyRef.current = true;
                      setDigestFreq(e.target.value === 'weekly' ? 'weekly' : 'daily');
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-950 dark:text-zinc-100"
                  >
                    <option value="daily">Harian</option>
                    <option value="weekly">Mingguan</option>
                  </select>
                </label>

                {digestFreq === 'weekly' && (
                  <label className="space-y-1">
                    <span className="font-bold text-zinc-700 dark:text-zinc-300">Hari</span>
                    <select
                      value={digestDay}
                      onChange={(e) => {
                        digestDirtyRef.current = true;
                        setDigestDay(Number(e.target.value));
                      }}
                      className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-950 dark:text-zinc-100"
                    >
                      <option value={0}>Minggu</option>
                      <option value={1}>Senin</option>
                      <option value={2}>Selasa</option>
                      <option value={3}>Rabu</option>
                      <option value={4}>Kamis</option>
                      <option value={5}>Jumat</option>
                      <option value={6}>Sabtu</option>
                    </select>
                  </label>
                )}

                <label className="space-y-1">
                  <span className="font-bold text-zinc-700 dark:text-zinc-300">
                    Jam ({tgTimezone.split('/').pop()?.replace(/_/g, ' ') || tgTimezone})
                  </span>
                  <input
                    type="time"
                    value={digestTime}
                    onChange={(e) => {
                      digestDirtyRef.current = true;
                      setDigestTime(e.target.value);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-mono font-bold text-zinc-950 dark:text-zinc-100"
                  />
                </label>
              </div>

              {alertConfig?.digest?.lastSentAt && (
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Terakhir terkirim:{' '}
                  <span className="font-mono font-semibold text-zinc-700 dark:text-zinc-300">
                    {formatDateTimeInTz(alertConfig.digest.lastSentAt, tgTimezone)}
                  </span>
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={digestBusy}
                  onClick={() => void handleSaveDigest()}
                  className="neo-btn-primary px-3.5 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{digestBusy ? 'Menyimpan...' : 'Simpan Jadwal'}</span>
                </button>
                <button
                  type="button"
                  disabled={digestSending}
                  onClick={() => void handleSendDigestNow()}
                  className="neo-btn-secondary px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{digestSending ? 'Mengirim...' : 'Kirim Digest Sekarang'}</span>
                </button>
              </div>

              {digestFeedback && (
                <p
                  className={`text-[11px] font-semibold ${
                    digestFeedback.type === 'ok'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {digestFeedback.text}
                </p>
              )}
            </div>

            {/* CARD 2: INTEGRASI BOT TELEGRAM & BATAS DEFAULT */}
            <form
              onSubmit={handleSaveTelegramConfig}
              className="neo-card rounded-2xl p-6 space-y-5"
            >
            <div>
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Integrasi Bot Telegram
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                Kirim peringatan otomatis ke Telegram ketika CPU, RAM, Disk, Suhu, Bandwidth, Load,
                atau status offline terpicu di server mana pun.
              </p>
            </div>

            <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 cursor-pointer">
              <div>
                <p className="text-xs font-extrabold text-zinc-950 dark:text-zinc-100">
                  Aktifkan Peringatan Telegram Otomatis
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Evaluasi berjalan setiap 5 detik untuk semua server
                </p>
              </div>
              <input
                type="checkbox"
                checked={tgEnabled}
                onChange={(e) => void handleToggleTgEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#F5C518]"
              />
            </label>

            {alertConfig?.hasBotToken && alertConfig?.chatId && !alertConfig.enabled && (
              <div className="p-3 rounded-xl text-xs bg-amber-50 dark:bg-amber-950/40 border border-amber-500/60 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                <span>
                  Bot Telegram sudah tersimpan, namun pengirim otomatis masih <b>NONAKTIF</b> (notifikasi login SSH hanya masuk ke panel web).
                </span>
                <button
                  type="button"
                  disabled={tgBusy}
                  onClick={() => void handleToggleTgEnabled(true)}
                  className="neo-btn-primary px-2.5 py-1 text-[11px] font-bold rounded-lg whitespace-nowrap shrink-0"
                >
                  Aktifkan
                </button>
              </div>
            )}

            {tgFeedback && (
              <div
                className={`p-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2 border-2 ${
                  tgFeedback.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-800 dark:text-emerald-300'
                    : 'bg-red-50 dark:bg-red-950/50 border-red-500 text-red-700 dark:text-red-300'
                }`}
              >
                <span>{tgFeedback.text}</span>
                <button
                  type="button"
                  onClick={() => setTgFeedback(null)}
                  className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
                  aria-label="Tutup pesan"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                  Telegram Bot Token (dari @BotFather)
                </label>
                <input
                  type="password"
                  value={tgBotToken}
                  onChange={(e) => {
                    tgFormDirtyRef.current = true;
                    setTgBotToken(e.target.value);
                  }}
                  placeholder={
                    alertConfig?.hasBotToken
                      ? `Tersimpan (${alertConfig.botTokenPreview}) — kosongkan jika tidak diubah`
                      : '123456789:ABCdefGHIjklMNO...'
                  }
                  disabled={alertConfig?.envConfigured}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
                {alertConfig?.envConfigured && (
                  <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                    Token & Chat ID dikelola oleh environment variable server.
                  </p>
                )}
              </div>

              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                  Telegram Chat ID / Group ID / @Channel
                </label>
                <input
                  type="text"
                  value={tgChatId}
                  onChange={(e) => {
                    tgFormDirtyRef.current = true;
                    setTgChatId(e.target.value);
                  }}
                  placeholder="Contoh: 123456789 atau -100192837465"
                  disabled={alertConfig?.envConfigured}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                  Telegram Topic ID / Message Thread ID (Opsional)
                </label>
                <input
                  type="text"
                  value={tgTopicId}
                  onChange={(e) => {
                    tgFormDirtyRef.current = true;
                    setTgTopicId(e.target.value);
                  }}
                  placeholder="Contoh: 123 (untuk forum / supergroup topic)"
                  disabled={alertConfig?.envConfigured}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
              </div>

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 font-bold text-zinc-800 dark:text-zinc-200">
                    <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>Zona Waktu Notifikasi &amp; Log</span>
                  </label>
                  <button
                    type="button"
                    disabled={tgBusy}
                    onClick={() => {
                      const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
                      if (browserTz) void handleTimezoneChange(browserTz);
                    }}
                    className="text-[11px] font-bold text-amber-700 dark:text-amber-400 hover:underline disabled:opacity-50"
                  >
                    Ikuti Browser
                  </button>
                </div>
                <select
                  value={
                    TIMEZONE_OPTIONS.some((opt) => opt.value === tgTimezone)
                      ? tgTimezone
                      : '__custom__'
                  }
                  disabled={tgBusy}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val !== '__custom__') {
                      void handleTimezoneChange(val);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-medium text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                >
                  {TIMEZONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {!TIMEZONE_OPTIONS.some((opt) => opt.value === tgTimezone) && (
                    <option value="__custom__">Kustom ({tgTimezone})</option>
                  )}
                </select>
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span>Waktu aktif:</span>
                  <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200 tabular-nums">
                    {formatDateTimeInTz(new Date(), tgTimezone, {
                      includeYear: true,
                      includeZoneName: true,
                    })}
                  </span>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
              <p className="text-xs font-extrabold text-zinc-950 dark:text-zinc-50">
                Batas Default Cluster (Multi-Metrik ala Beszel)
              </p>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    CPU (%)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={tgCpu}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgCpu(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    RAM (%)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={tgRam}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgRam(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Disk (%)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={tgDisk}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgDisk(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Suhu (°C)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={tgTemp}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgTemp(Number(e.target.value));
                    }}
                    title="0 = Nonaktif"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Net (Mbps)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={tgBandwidth}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgBandwidth(Number(e.target.value));
                    }}
                    title="0 = Nonaktif"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Load (1m)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    step={0.5}
                    value={tgLoad}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgLoad(Number(e.target.value));
                    }}
                    title="0 = Nonaktif"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Baterai ≤ (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={95}
                    value={tgBattery}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgBattery(Number(e.target.value));
                    }}
                    title="0 = Nonaktif, default 25%"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Isi <span className="font-mono font-bold">0</span> pada Suhu, Net, Load, atau
                Baterai jika ingin menonaktifkan kondisi tersebut.
              </p>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Cooldown (Menit)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={tgCooldown}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgCooldown(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Sampel Berturut-turut
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={tgChecks}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgChecks(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Notifikasi CPU &amp; Bandwidth dievaluasi menggunakan rata-rata 1 menit pada sampel
                berturut-turut yang baru (mirip Beszel) agar lonjakan sesaat tidak memicu alert palsu.
              </p>

              <div className="space-y-2 pt-1 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgOffline}
                    onChange={(e) => void handleToggleThresholdFlag('offlineAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim alert 1x saat server remote offline (&gt; 45 detik) sampai kembali online
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgRecovery}
                    onChange={(e) => void handleToggleThresholdFlag('recoveryAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim notifikasi saat resource / baterai / server kembali normal
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgPower}
                    onChange={(e) => void handleToggleThresholdFlag('powerAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim notifikasi saat server nyala (boot) &amp; akan dimatikan (shutdown)
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgLogin}
                    onChange={(e) => void handleToggleThresholdFlag('loginAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim notifikasi saat ada yang login server (SSH/Terminal &amp; Panel Web)
                  </span>
                </label>
              </div>
            </div>

            <div className="pt-3 flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={tgBusy}
                className="neo-btn-primary px-4 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
              >
                {tgBusy ? 'Menyimpan...' : 'Simpan Konfigurasi'}
              </button>
              <button
                type="button"
                disabled={tgBusy}
                onClick={() => void handleTestTelegram()}
                className="neo-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Kirim Tes Telegram</span>
              </button>
            </div>
          </form>
          </div>

          {/* Right: Per-Server Threshold Overrides & Alert History */}
          <div className="lg:col-span-7 space-y-6">
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Kondisi & Batas Per Server (Multi-Server)
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Atur batas limit khusus tiap server atau gunakan batas default global
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                      <th className="py-3 px-4">Server</th>
                      <th className="py-3 px-4">Notifikasi</th>
                      <th className="py-3 px-4">Aturan</th>
                      <th className="py-3 px-4">CPU / RAM / Disk / Suhu</th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
                    {clusterNodes.map((node) => {
                      const c = node.thresholds.useCustom ? node.thresholds.cpuPercent : tgCpu;
                      const r = node.thresholds.useCustom ? node.thresholds.memoryPercent : tgRam;
                      const d = node.thresholds.useCustom ? node.thresholds.storagePercent : tgDisk;
                      const t = node.thresholds.useCustom
                        ? node.thresholds.tempCelsius ?? tgTemp
                        : tgTemp;

                      const b = node.thresholds.useCustom
                        ? node.thresholds.batteryPercent ?? tgBattery
                        : tgBattery;
                      const isNotifEnabled = node.thresholds.notificationsEnabled !== false;

                      return (
                        <tr key={node.id} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                          <td className="py-3 px-4">
                            <p className="font-bold text-zinc-950 dark:text-zinc-100">{node.name}</p>
                            <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                              {node.region}
                            </p>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <button
                              type="button"
                              disabled={notifToggleBusyId === node.id}
                              onClick={() => void handleToggleNodeNotifications(node, !isNotifEnabled)}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold rounded-lg border whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                                isNotifEnabled
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60'
                                  : 'bg-zinc-100 dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                              }`}
                              title={
                                isNotifEnabled
                                  ? 'Klik untuk menonaktifkan semua notifikasi server ini'
                                  : 'Klik untuk mengaktifkan notifikasi server ini'
                              }
                            >
                              {isNotifEnabled ? (
                                <Bell className="w-3.5 h-3.5" />
                              ) : (
                                <BellOff className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {notifToggleBusyId === node.id
                                  ? 'Menyimpan...'
                                  : isNotifEnabled
                                  ? 'Aktif'
                                  : 'Nonaktif'}
                              </span>
                            </button>
                          </td>
                          <td className="py-3 px-4 text-zinc-700 dark:text-zinc-300 font-medium">
                            {node.thresholds.useCustom ? 'Kustom Server' : 'Default Global'}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                            {c}% / {r}% / {d}% / {t > 0 ? `${t}°C` : 'Off'} · Bat {b > 0 ? `≤${b}%` : 'Off'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex flex-wrap justify-end items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditModal(node)}
                                className="neo-btn-secondary px-2.5 py-1 text-[11px] font-bold rounded-lg"
                              >
                                Ubah Batas
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'cpu')}
                                className="neo-btn-primary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi alert resource"
                              >
                                Uji CPU
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'battery')}
                                className="neo-btn-secondary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi baterai rendah <= 25%"
                              >
                                Uji Baterai
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'power')}
                                className="neo-btn-secondary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi notifikasi server nyala/shutdown"
                              >
                                Uji Power
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'login')}
                                className="neo-btn-secondary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi notifikasi login SSH / server"
                              >
                                Uji SSH Login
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

            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Riwayat Notifikasi & Peringatan
                  </h2>
                  <div className="inline-flex rounded-lg border border-zinc-300 dark:border-zinc-700 overflow-hidden text-[11px] font-bold">
                    {(
                      [
                        { id: 'all', label: 'Semua' },
                        { id: 'login', label: 'Login SSH' },
                        { id: 'resource', label: 'Resource & Lainnya' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAlertHistoryFilter(opt.id)}
                        className={`px-2.5 py-1 transition-colors ${
                          alertHistoryFilter === opt.id
                            ? 'bg-[#F5C518] text-zinc-950'
                            : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                {alertHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearHistory()}
                    className="neo-btn-secondary px-3 py-1.5 text-xs font-bold rounded-xl"
                  >
                    Bersihkan Riwayat
                  </button>
                )}
              </div>

              {(() => {
                const visibleHistory = alertHistory.filter((ev) => {
                  if (alertHistoryFilter === 'login') return ev.metric === 'login';
                  if (alertHistoryFilter === 'resource') return ev.metric !== 'login';
                  return true;
                });
                if (visibleHistory.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                      {alertHistoryFilter === 'login'
                        ? 'Belum ada aktivitas login SSH atau terminal yang tercatat.'
                        : 'Belum ada kejadian peringatan resource melebihi batas.'}
                    </div>
                  );
                }
                return (
                  <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[380px] overflow-y-auto">
                    {visibleHistory.map((ev) => (
                      <div key={ev.id} className="px-5 py-3.5 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {ev.metric === 'login' && (
                              <span className="px-1.5 py-0.5 rounded bg-[#F5C518]/30 text-amber-900 dark:text-amber-300 border border-amber-500/40 text-[10px] font-extrabold shrink-0">
                                SSH / Login
                              </span>
                            )}
                            <span
                              className={`font-bold truncate ${
                                ev.severity === 'critical'
                                  ? 'text-red-600 dark:text-red-400'
                                  : ev.severity === 'resolved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {ev.nodeName} · {ev.message}
                            </span>
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-zinc-400 shrink-0">
                            {formatTimeInTz(ev.timestamp, tgTimezone)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          <span>Nilai: {ev.valueLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>Batas: {ev.thresholdLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              ev.telegramSent
                                ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }
                          >
                            {ev.telegramStatus}
                          </span>
                          {ev.pwaDeliveredCount !== undefined && ev.pwaDeliveredCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-700 dark:text-amber-400 font-bold inline-flex items-center gap-0.5">
                                <Smartphone className="w-3 h-3" />
                                <span>PWA ({ev.pwaDeliveredCount})</span>
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1: TAMBAH SERVER REMOTE */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Tambah Server ke Cluster Monitor
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateNode} className="space-y-4 text-xs">
              {addError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-900 text-red-700 dark:text-red-300 font-bold">
                  {addError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama Server
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Contoh: VPS Produksi 02"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Wilayah / Label
                  </label>
                  <input
                    type="text"
                    value={newRegion}
                    onChange={(e) => setNewRegion(e.target.value)}
                    placeholder="Contoh: Singapura / Homelab"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Metode Pengumpulan Metrik
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewMode('push')}
                    className={`p-3 rounded-xl border-2 text-left transition-colors ${
                      newMode === 'push'
                        ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                        : 'bg-[#FAF9F6] dark:bg-zinc-950 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    <p className="font-extrabold">Push Agent (Direkomendasikan)</p>
                    <p className="text-[11px] opacity-80 mt-0.5">
                      Server remote mengirim metrik keluar. Aman di balik NAT/LAN/Firewall.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewMode('pull')}
                    className={`p-3 rounded-xl border-2 text-left transition-colors ${
                      newMode === 'pull'
                        ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                        : 'bg-[#FAF9F6] dark:bg-zinc-950 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    <p className="font-extrabold">Pull Endpoint (HTTPS Publik)</p>
                    <p className="text-[11px] opacity-80 mt-0.5">
                      jagAku menarik metrik dari endpoint publik node jagAku lain.
                    </p>
                  </button>
                </div>
              </div>

              {newMode === 'pull' && (
                <div className="space-y-3">
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      URL Endpoint Metrik Publik
                    </label>
                    <input
                      type="url"
                      required
                      value={newEndpointUrl}
                      onChange={(e) => setNewEndpointUrl(e.target.value)}
                      placeholder="https://node2.domainanda.com/api/agent/metrics"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Bearer Token Agent (JAGAKU_AGENT_TOKEN)
                    </label>
                    <input
                      type="password"
                      value={newPullToken}
                      onChange={(e) => setNewPullToken(e.target.value)}
                      placeholder="Opsional jika endpoint butuh token"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newNotificationsEnabled}
                    onChange={(e) => setNewNotificationsEnabled(e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Aktifkan notifikasi alert & Telegram untuk server ini
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newUseCustom}
                    onChange={(e) => setNewUseCustom(e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Gunakan batas limit khusus untuk server ini
                  </span>
                </label>

                {newUseCustom && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">CPU (%)</label>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={newCpuLimit}
                        onChange={(e) => setNewCpuLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">RAM (%)</label>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={newRamLimit}
                        onChange={(e) => setNewRamLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">Disk (%)</label>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={newDiskLimit}
                        onChange={(e) => setNewDiskLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">Suhu (°C)</label>
                      <input
                        type="number"
                        min={0}
                        max={120}
                        value={newTempLimit}
                        onChange={(e) => setNewTempLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="neo-btn-secondary px-4 py-2 font-bold rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={addBusy}
                  className="neo-btn-primary px-4 py-2 font-bold rounded-xl disabled:opacity-50"
                >
                  {addBusy ? 'Menyimpan...' : 'Tambahkan Server'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: SKRIP PUSH AGENT */}
      {agentCredential && (() => {
        const displayToken = hideAgentToken
          ? maskAgentToken(agentCredential.token)
          : agentCredential.token;
        const installCmdReal = buildAgentInstallCommand(
          originUrl,
          agentCredential.nodeId,
          agentCredential.token,
          agentInstallMode
        );
        const installCmdPreview = buildAgentInstallCommand(
          originUrl,
          agentCredential.nodeId,
          displayToken,
          agentInstallMode
        );
        const uninstallCmd = buildAgentUninstallCommand(originUrl, agentInstallMode);
        const isRoot = agentInstallMode === 'root';

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
            <div className="neo-card rounded-2xl w-full max-w-2xl p-5 sm:p-6 flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-3 shrink-0">
                <div>
                  <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                    Setup Agent Push — {agentCredential.nodeName}
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Pilih mode instalasi: Bash (ringan, tanpa Node.js) untuk akses{' '}
                    <code className="font-mono">root</code> atau <code className="font-mono">non-root</code>.
                    Cukup salin perintah ringkas di bawah ke terminal server target.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAgentCredential(null)}
                  className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
                  aria-label="Tutup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="inline-flex rounded-xl p-1 bg-zinc-100 dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-700">
                  <button
                    type="button"
                    onClick={() => setAgentInstallMode('root')}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
                      isRoot
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-900'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    Bash (Root)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAgentInstallMode('non-root')}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
                      !isRoot
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-900'
                        : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    Bash (Non-Root)
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setHideAgentToken((v) => !v)}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                >
                  {hideAgentToken ? (
                    <>
                      <Eye className="w-3.5 h-3.5" />
                      <span>Tampilkan Token</span>
                    </>
                  ) : (
                    <>
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>Sembunyikan Token</span>
                    </>
                  )}
                </button>
              </div>

              <div className="space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                    {isRoot ? 'Install Command (Root / systemd)' : 'Install Command (Non-Root)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet(installCmdReal, 'install')}
                    className="neo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg"
                  >
                    {copiedTarget === 'install' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedTarget === 'install' ? 'Tersalin' : 'Salin Install'}</span>
                  </button>
                </div>
                <pre className="w-full p-4 rounded-xl bg-zinc-950 border-2 border-zinc-900 text-zinc-100 font-mono text-xs overflow-x-auto leading-relaxed">
                  {installCmdPreview}
                </pre>
              </div>

              <div className="space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                    {isRoot ? 'Uninstall Command (Root)' : 'Uninstall Command (Non-Root)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet(uninstallCmd, 'uninstall')}
                    className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg"
                  >
                    {copiedTarget === 'uninstall' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedTarget === 'uninstall' ? 'Tersalin' : 'Salin Uninstall'}</span>
                  </button>
                </div>
                <pre className="w-full p-3.5 rounded-xl bg-zinc-950 border-2 border-zinc-900 text-zinc-100 font-mono text-xs overflow-x-auto leading-relaxed">
                  {uninstallCmd}
                </pre>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono shrink-0">
                <div className="p-2.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700">
                  <span className="text-zinc-500 block text-[11px]">Node ID</span>
                  <span className="font-bold text-zinc-950 dark:text-zinc-100">
                    {agentCredential.nodeId}
                  </span>
                </div>
                <div className="p-2.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700">
                  <span className="text-zinc-500 block text-[11px]">Ingest Token</span>
                  <span className="font-bold text-zinc-950 dark:text-zinc-100 break-all">
                    {displayToken}
                  </span>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs space-y-1 shrink-0">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>Catatan Penting Jika Menggunakan Cloudflare Proxy (CDN)</span>
                </div>
                <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                  Jika domain panel ini diproxy oleh Cloudflare dan muncul pesan{' '}
                  <em>Cloudflare Challenge / 403</em> saat instalasi atau di log agen, buat aturan{' '}
                  <strong>WAF Custom Rule</strong> di dashboard Cloudflare: Field{' '}
                  <code className="font-mono font-bold">URI Path</code> starts with{' '}
                  <code className="font-mono font-bold">/api/agent/</code> atau{' '}
                  <code className="font-mono font-bold">/api/cluster/ingest</code> → Action:{' '}
                  <strong>Skip</strong> (WAF, Bot Management &amp; Rate Limiting).
                </p>
              </div>

              <div className="flex items-center justify-between gap-2 shrink-0">
                <a
                  href={`${originUrl.replace(/\/+$/, '')}/api/agent/script`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-bold text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 underline underline-offset-2"
                >
                  Lihat sumber script agen
                </a>
                <button
                  type="button"
                  onClick={() => setAgentCredential(null)}
                  className="neo-btn-secondary px-4 py-2 text-xs font-bold rounded-xl"
                >
                  Selesai
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL 3: EDIT BATAS PER SERVER & ROTASI TOKEN */}
      {editingNode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Pengaturan Server — {editingNode.name}
              </h2>
              <button
                type="button"
                onClick={() => setEditingNode(null)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveNodeEdit} className="space-y-4 text-xs">
              {editError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 text-red-700 font-bold">
                  {editError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama Server
                  </label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Wilayah / Label
                  </label>
                  <input
                    type="text"
                    value={editRegion}
                    onChange={(e) => setEditRegion(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700"
                  />
                </div>
              </div>

              {/* Panduan Setup / Info Server */}
              <div className="p-3 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Informasi & Panduan Agen Server
                  </span>
                  <span className="text-[11px] font-mono text-zinc-500">
                    Mode: {editingNode.mode.toUpperCase()} · ID: {editingNode.id}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {editingNode.isLocal
                    ? 'Node Utama memantau sistem secara lokal pada server panel web ini. Anda dapat mengubah nama dan wilayah sesuai kebutuhan.'
                    : editingNode.mode === 'push'
                    ? 'Server Push Agent mengirim metrik secara berkala ke Hub menggunakan token rahasia. Jika Anda lupa cara setup agen di server remote, jalankan ulang skrip instalasi bash push agent (putar token jika token lama hilang).'
                    : 'Server Pull Agent ditarik datanya oleh Hub secara periodik melalui URL endpoint HTTP/HTTPS.'}
                </p>
                {editingNode.mode === 'push' && editingNode.agentInfo && (
                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                    <span className="text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                      Status Skrip Agent:
                    </span>
                    {editingNode.agentInfo.needsUpdate ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-400">
                        <AlertTriangle className="w-3 h-3" />
                        Perlu Update (v{editingNode.agentInfo.reportedVersion || '2.7'} → v{editingNode.agentInfo.latestVersion})
                      </span>
                    ) : editingNode.agentInfo.status === 'up_to_date' ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-400">
                        <ShieldCheck className="w-3 h-3" />
                        Terbaru (v{editingNode.agentInfo.reportedVersion || editingNode.agentInfo.latestVersion})
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">
                        Menunggu Agent (v{editingNode.agentInfo.latestVersion})
                      </span>
                    )}
                  </div>
                )}
                {editingNode.mode === 'push' && (
                  <button
                    type="button"
                    disabled={fetchingScriptToken}
                    onClick={() => void handleOpenAgentScript(editingNode)}
                    className="text-xs font-bold text-[#D99B00] dark:text-[#F5C518] hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <span>{fetchingScriptToken ? '⏳ Mengambil Token...' : '← Buka Panduan & Skrip Instalasi Agen'}</span>
                  </button>
                )}
              </div>

              {editingNode.mode === 'pull' && (
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    URL Endpoint Publik
                  </label>
                  <input
                    type="url"
                    required
                    value={editEndpoint}
                    onChange={(e) => setEditEndpoint(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                  />
                </div>
              )}

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editThresholds.terminalEnabled !== false}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({
                        ...prev,
                        terminalEnabled: e.target.checked,
                      }))
                    }
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Izinkan akses Web Terminal (PTY) pada server ini
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editThresholds.notificationsEnabled !== false}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({
                        ...prev,
                        notificationsEnabled: e.target.checked,
                      }))
                    }
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Aktifkan notifikasi alert & Telegram untuk server ini
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editDisabled}
                    onChange={(e) => setEditDisabled(e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Nonaktifkan sementara server ini (jeda pemantauan &amp; pindah ke urutan bawah)
                  </span>
                </label>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Kuota Trafik Bulanan VPS (GB · 0 = tanpa batas)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    step={1}
                    value={editThresholds.monthlyQuotaGb ?? 0}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({
                        ...prev,
                        monthlyQuotaGb: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                    placeholder="Contoh: 1000 untuk 1 TB/bulan"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Target Ping (opsional)
                    </label>
                    <input
                      type="text"
                      value={editThresholds.pingTarget ?? ''}
                      onChange={(e) =>
                        setEditThresholds((prev) => ({
                          ...prev,
                          pingTarget: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                      placeholder="1.1.1.1 (Default)"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Batas Ping (ms · 0=off)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={editThresholds.latencyMs ?? 0}
                      onChange={(e) =>
                        setEditThresholds((prev) => ({
                          ...prev,
                          latencyMs: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Batas Loss (% · 0=off)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={editThresholds.packetLossPercent ?? 0}
                      onChange={(e) =>
                        setEditThresholds((prev) => ({
                          ...prev,
                          packetLossPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editThresholds.useCustom}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({ ...prev, useCustom: e.target.checked }))
                    }
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Timpa batas global dengan limit khusus untuk server ini
                  </span>
                </label>

                {editThresholds.useCustom && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">CPU (%)</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={editThresholds.cpuPercent}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              cpuPercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">RAM (%)</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={editThresholds.memoryPercent}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              memoryPercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Disk (%)</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={editThresholds.storagePercent}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              storagePercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Suhu (°C)</label>
                        <input
                          type="number"
                          min={0}
                          max={120}
                          value={editThresholds.tempCelsius ?? 80}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              tempCelsius: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Net (Mbps)</label>
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          value={editThresholds.bandwidthMbps ?? 0}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              bandwidthMbps: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Load (1m)</label>
                        <input
                          type="number"
                          min={0}
                          max={500}
                          step={0.5}
                          value={editThresholds.loadAvg1m ?? 0}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              loadAvg1m: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Baterai ≤ (%)</label>
                        <input
                          type="number"
                          min={0}
                          max={95}
                          value={editThresholds.batteryPercent ?? 25}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              batteryPercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                    </div>

                    {!editingNode.isLocal && (
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editThresholds.offlineAlert}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              offlineAlert: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 accent-[#F5C518]"
                        />
                        <span className="font-medium text-zinc-700 dark:text-zinc-300">
                          Peringatkan ke Telegram jika server ini offline
                        </span>
                      </label>
                    )}
                  </div>
                )}
              </div>

              {editingNode.mode === 'push' && (
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5">
                  <div>
                    <p className="font-bold text-zinc-800 dark:text-zinc-200">
                      Skrip Instalasi & Kredensial Push Agent
                    </p>
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Token aktif: <span className="font-mono font-bold">{editingNode.tokenPreview || '—'}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={fetchingScriptToken || editBusy}
                      onClick={() => void handleOpenAgentScript(editingNode)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      <span>{fetchingScriptToken ? '⏳ Mengambil Token...' : '📋 Buka Skrip Setup Agent'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={editBusy || fetchingScriptToken}
                      onClick={() => void handleRotateToken(editingNode)}
                      className="neo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>🔄 Putar / Ganti Token Baru</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingNode(null)}
                  className="neo-btn-secondary px-4 py-2 font-bold rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={editBusy}
                  className="neo-btn-primary px-4 py-2 font-bold rounded-xl disabled:opacity-50"
                >
                  {editBusy ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
