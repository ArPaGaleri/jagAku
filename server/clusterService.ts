import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  ActiveTerminalSession,
  AuditLogItem,
  AuthAuditNodeSummary,
  AuthAuditResponse,
  BatteryInfo,
  CpuCoreMetric,
  DiskHealthInfo,
  DiskPartitionInfo,
  DockerComposeFile,
  DockerDiskUsageInfo,
  HostServiceMetric,
  ListeningPortInfo,
  LogViewerResponse,
  NetworkDefenseNodeSummary,
  NetworkDefenseResponse,
  NetworkInterfaceInfo,
  NginxConfigScope,
  NginxDiscoveredDir,
  NginxTestResult,
  NodeAgentScriptInfo,
  NodeThresholds,
  ProcessDefenseResponse,
  ProcessItem,
  RemoteCommandItem,
  RemoteContainerMetric,
  ServerNodeStatus,
  ServerNodeSummary,
  ServerToolsSnapshot,
  SystemMetrics,
  SystemUpdateInfo,
  TelemetryPoint,
  TelemetryRange,
  TemperatureSensor,
} from '../src/types/system.ts';
import { compareAgentVersions, getLatestAgentVersion } from './agentInstaller.ts';
import { formatDockerUptime, resolveLocalIps } from '../src/utils/format.ts';
import {
  collectSystemMetrics,
  downsampleHistory,
  getLatestMetrics,
  getTelemetryHistory,
  readActiveProcesses,
} from './telemetry.ts';
import {
  getDockerMode,
  listContainers,
  parseDockerHealthInfo,
  performContainerAction,
  pruneDockerCacheLocal,
  readDockerDiskUsageCached,
  toRemoteContainerMetric,
} from './dockerService.ts';
import {
  isProtectedServiceUnit,
  isValidServiceUnitName,
  listHostServices,
  performHostServiceAction,
} from './serviceManager.ts';
import {
  addCustomNginxDir,
  addLocalComposePath,
  checkSystemUpdates,
  createDockerComposeFile,
  createNginxConfigFile,
  getLocalServerToolsSnapshot,
  isAllowedComposePath,
  isValidDockerTarget,
  isValidPm2Target,
  isValidSafeConfigName,
  normalizeComposePath,
  performDockerComposeAction,
  performPm2Action,
  performSystemUpgrade,
  readServerLogs,
  reloadNginxService,
  removeCustomNginxDir,
  removeLocalComposePath,
  runNginxConfigTest,
  saveDockerComposeFile,
  saveNginxConfigFile,
  savePm2EcosystemConfig,
} from './serverConfigService.ts';
import {
  dispatchNetworkDefenseAlert,
  dispatchNodePowerAlert,
  dispatchProcessWatchAlert,
  dispatchServerLoginAlert,
  dispatchServiceAttackAlert,
  dispatchSshBruteForceAlert,
  evaluateClusterAlerts,
  getAlertConfigDTO,
  getEffectiveThresholdsForNode,
} from './alertService.ts';
import {
  drainLocalFailedSshEvents,
  drainPendingAuthAuditSeeds,
  getLocalActiveWhoSessions,
  initLocalLoginMonitor,
  pollLocalActivityEvents,
  pollLocalLoginEvents,
} from './loginMonitor.ts';
import { readAuditLogs, recordServerActivity } from './auditService.ts';
import {
  clearNodeSecurityState,
  getSecuritySnapshot,
  readLocalListeningPortsCached,
  recordFailedSshEvents,
  recordServiceAccessEvents,
  sanitizeListeningPorts,
  type ServiceAccessEventInput,
  type ServiceAttackTrigger,
} from './securityService.ts';
import {
  clearNodeServiceTailHistory,
  extractServiceAccessEventsFromToolsSnapshot,
  normalizeClientIp,
  pollLocalServiceAccessEvents,
} from './serviceAccessMonitor.ts';
import {
  analyzeClusterSocketFindings,
  flattenSocketConnections,
  readIpWatchlist,
  readLocalSocketConnectionsCached,
  sanitizeIncomingSocketConnections,
  type NodeSocketCollectionInput,
  type RawSocketEntry,
} from './networkDefenseService.ts';
import {
  buildProcessDefenseData,
  evaluateProcessWatchStatuses,
  readProcessWatches,
} from './processDefenseService.ts';
import {
  flushTrafficStore,
  getTrafficQuotaSummarySync,
  initTrafficStore,
  recordTrafficSample,
  resetNodeTrafficStats,
} from './trafficService.ts';
import {
  readLocalPingCached,
  sanitizeNetworkPing,
  sanitizePingTarget,
} from './pingService.ts';

export interface ClusterAuditActor {
  user?: string;
  sourceIp?: string;
}

const VALID_AUDIT_CATEGORIES = new Set<AuditLogItem['category']>([
  'auth',
  'container',
  'service',
  'nginx',
  'pm2',
  'system',
  'config',
]);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const NODES_FILE = path.join(DATA_DIR, 'nodes.json');
const MAX_NODE_HISTORY = 1800;
const OFFLINE_TIMEOUT_MS = 45_000;

interface StoredRemoteNode {
  id: string;
  name: string;
  region: string;
  mode: 'push' | 'pull';
  endpointUrl?: string;
  tokenHash?: string; // SHA-256 hex of push ingestToken
  ingestToken?: string; // Stored push ingestToken so real script can be viewed anytime
  pullBearerToken?: string;
  tokenPreview: string;
  thresholds: NodeThresholds;
  disabled?: boolean;
  composePaths?: string[];
  createdAt: string;
}

interface StoredClusterConfig {
  localName: string;
  localRegion: string;
  localDisabled?: boolean;
  localThresholds: NodeThresholds;
  localComposePaths?: string[];
  remoteNodes: StoredRemoteNode[];
}

interface RuntimeNodeState {
  metrics: SystemMetrics | null;
  history: TelemetryPoint[];
  lastSeenAt: number | null;
  lastError: string | null;
  agentVersion?: string;
  toolsSnapshot?: ServerToolsSnapshot;
  listeningPorts?: ListeningPortInfo[];
  listeningPortsCheckedAt?: string;
  activeSessions?: Array<{ user: string; tty: string; sourceIp: string; loginTime: string }>;
  socketConnections?: RawSocketEntry[];
  totalSockets?: number;
}

const DEFAULT_NODE_THRESHOLDS: NodeThresholds = {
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

let cachedCluster: StoredClusterConfig | null = null;
let cachedAlertTimezone: string | undefined;
const runtimeStates = new Map<string, RuntimeNodeState>();
const commandQueues = new Map<string, RemoteCommandItem[]>();
const remoteLoginDedupe = new Map<string, number>();
const MAX_NODE_COMMANDS = 20;
const SAFE_CONTROL_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$/;

function isRemoteLoginDuplicate(nodeId: string, user: string, sourceIp: string): boolean {
  const now = Date.now();
  for (const [k, ts] of remoteLoginDedupe.entries()) {
    if (now - ts > 15_000) remoteLoginDedupe.delete(k);
  }
  const key = `${nodeId}|${user.toLowerCase()}|${sourceIp.toLowerCase()}`;
  const prev = remoteLoginDedupe.get(key);
  if (prev && now - prev < 15_000) return true;
  remoteLoginDedupe.set(key, now);
  return false;
}

function getNodeRecentCommands(nodeId: string): RemoteCommandItem[] {
  return [...(commandQueues.get(nodeId) ?? [])].slice(0, 12);
}

function saveNodeCommand(item: RemoteCommandItem): void {
  const existing = commandQueues.get(item.nodeId) ?? [];
  const next = [item, ...existing.filter((c) => c.id !== item.id)].slice(0, MAX_NODE_COMMANDS);
  commandQueues.set(item.nodeId, next);
}

function clampPercent(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(10, Math.min(100, Math.round(num)));
}

function clampNonNegInt(value: unknown, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(max, Math.round(num)));
}

function sanitizeThresholds(
  input: Partial<NodeThresholds> | undefined,
  fallback: NodeThresholds = DEFAULT_NODE_THRESHOLDS
): NodeThresholds {
  return {
    useCustom: typeof input?.useCustom === 'boolean' ? input.useCustom : fallback.useCustom,
    notificationsEnabled:
      typeof input?.notificationsEnabled === 'boolean'
        ? input.notificationsEnabled
        : fallback.notificationsEnabled ?? true,
    cpuPercent: clampPercent(input?.cpuPercent, fallback.cpuPercent),
    memoryPercent: clampPercent(input?.memoryPercent, fallback.memoryPercent),
    storagePercent: clampPercent(input?.storagePercent, fallback.storagePercent),
    tempCelsius: clampNonNegInt(input?.tempCelsius, 120, fallback.tempCelsius ?? 80),
    bandwidthMbps: clampNonNegInt(input?.bandwidthMbps, 100000, fallback.bandwidthMbps ?? 0),
    loadAvg1m: Number(
      Math.max(
        0,
        Math.min(500, Number.isFinite(Number(input?.loadAvg1m)) ? Number(input?.loadAvg1m) : fallback.loadAvg1m ?? 0)
      ).toFixed(1)
    ),
    batteryPercent: clampNonNegInt(input?.batteryPercent, 95, fallback.batteryPercent ?? 25),
    monthlyQuotaGb: Number(
      Math.max(
        0,
        Math.min(
          1_000_000,
          Number.isFinite(Number(input?.monthlyQuotaGb))
            ? Number(input?.monthlyQuotaGb)
            : fallback.monthlyQuotaGb ?? 0
        )
      ).toFixed(1)
    ),
    pingTarget:
      input?.pingTarget !== undefined
        ? sanitizePingTarget(input.pingTarget)
        : sanitizePingTarget(fallback.pingTarget),
    latencyMs: clampNonNegInt(input?.latencyMs, 10_000, fallback.latencyMs ?? 0),
    packetLossPercent: clampNonNegInt(
      input?.packetLossPercent,
      100,
      fallback.packetLossPercent ?? 0
    ),
    offlineAlert:
      typeof input?.offlineAlert === 'boolean' ? input.offlineAlert : fallback.offlineAlert,
    terminalEnabled:
      typeof input?.terminalEnabled === 'boolean'
        ? input.terminalEnabled
        : fallback.terminalEnabled ?? true,
  };
}

export async function isNodeNotificationsEnabled(nodeId: string): Promise<boolean> {
  const config = await readClusterConfig();
  if (nodeId === 'local-node') {
    return !config.localDisabled && config.localThresholds.notificationsEnabled !== false;
  }
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) return true;
  return !node.disabled && node.thresholds.notificationsEnabled !== false;
}

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function makeTokenPreview(token: string): string {
  if (!token) return '';
  if (token.length <= 8) return '••••';
  return `${token.slice(0, 6)}••••${token.slice(-4)}`;
}

// Strict IP & SSRF verification helpers
function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIP(ipRaw: string): boolean {
  const ip = ipRaw.toLowerCase();
  if (net.isIPv4(ip)) {
    return isBlockedIPv4(ip);
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fe80:')) return true; // link-local
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // unique local
    if (ip.startsWith('ff')) return true; // multicast
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIPv4(mapped)) return isBlockedIPv4(mapped);
    }
    return false;
  }
  return true;
}

export async function validateSafePullUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL endpoint tidak valid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Endpoint harus menggunakan protokol http:// atau https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL endpoint tidak boleh mengandung kredensial user:pass.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(
      'Host lokal/internal tidak diizinkan untuk mode Pull. Gunakan mode Push Agent untuk server di jaringan privat/NAT.'
    );
  }

  if (net.isIP(host)) {
    if (isBlockedIP(host)) {
      throw new Error(
        'Alamat IP privat, loopback, atau metadata diblokir pada mode Pull. Gunakan mode Push Agent untuk jaringan LAN/privat.'
      );
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (!records || records.length === 0) {
      throw new Error('Domain endpoint tidak dapat di-resolve melalui DNS.');
    }
    for (const rec of records) {
      if (isBlockedIP(rec.address)) {
        throw new Error(
          'Domain endpoint mengarah ke IP privat/loopback yang diblokir. Gunakan mode Push Agent untuk jaringan internal.'
        );
      }
    }
  } catch (err) {
    if ((err as Error).message.includes('diblokir') || (err as Error).message.includes('Domain')) {
      throw err;
    }
    throw new Error('Gagal melakukan resolusi DNS untuk endpoint server.');
  }

  return parsed;
}

async function readClusterConfig(): Promise<StoredClusterConfig> {
  if (cachedCluster) return cachedCluster;

  try {
    const raw = await fs.readFile(NODES_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredClusterConfig>;
    cachedCluster = {
      localName:
        typeof parsed.localName === 'string' && parsed.localName.trim()
          ? parsed.localName.trim()
          : 'Node Utama (Lokal)',
      localRegion:
        typeof parsed.localRegion === 'string' && parsed.localRegion.trim()
          ? parsed.localRegion.trim()
          : 'Host Lokal',
      localDisabled: Boolean(parsed.localDisabled),
      localThresholds: sanitizeThresholds(parsed.localThresholds),
      localComposePaths: Array.isArray(parsed.localComposePaths)
        ? parsed.localComposePaths
            .filter((p): p is string => typeof p === 'string' && isAllowedComposePath(p))
            .map((p) => normalizeComposePath(p))
            .slice(0, 30)
        : [],
      remoteNodes: Array.isArray(parsed.remoteNodes)
        ? parsed.remoteNodes.map((n) => ({
            ...n,
            disabled: Boolean(n.disabled),
            thresholds: sanitizeThresholds(n.thresholds),
            composePaths: Array.isArray(n.composePaths)
              ? n.composePaths
                  .filter((p): p is string => typeof p === 'string' && isAllowedComposePath(p))
                  .map((p) => normalizeComposePath(p))
                  .slice(0, 30)
              : [],
          }))
        : [],
    };
    return cachedCluster;
  } catch {
    cachedCluster = {
      localName: 'Node Utama (Lokal)',
      localRegion: 'Host Lokal',
      localThresholds: { ...DEFAULT_NODE_THRESHOLDS },
      remoteNodes: [],
    };
    return cachedCluster;
  }
}

async function persistClusterConfig(config: StoredClusterConfig): Promise<void> {
  cachedCluster = config;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(NODES_FILE, JSON.stringify(config, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function computeStatus(
  isLocal: boolean,
  metrics: SystemMetrics | null,
  lastSeenAt: number | null,
  thresholds: {
    cpuPercent: number;
    memoryPercent: number;
    storagePercent: number;
    tempCelsius?: number;
    bandwidthMbps?: number;
    loadAvg1m?: number;
    batteryPercent?: number;
    latencyMs?: number;
    packetLossPercent?: number;
  },
  history: TelemetryPoint[] = []
): { status: ServerNodeStatus; activeAlerts: string[] } {
  const now = Date.now();
  if (!isLocal && (!metrics || !lastSeenAt || now - lastSeenAt > OFFLINE_TIMEOUT_MS)) {
    return { status: 'offline', activeAlerts: ['Heartbeat terputus (>45 detik)'] };
  }
  if (!metrics) {
    return { status: 'offline', activeAlerts: ['Menunggu telemetri awal'] };
  }

  const activeAlerts: string[] = [];
  let level: ServerNodeStatus = 'online';

  const recentCpuPts = history.filter((p) => p.timestamp >= metrics.timestamp - 30_000);
  const cpuSustained =
    recentCpuPts.length >= 2
      ? Number(
          (
            recentCpuPts.reduce((acc, p) => acc + p.cpuPercent, 0) / recentCpuPts.length
          ).toFixed(1)
        )
      : metrics.cpu.usagePercent;

  if (cpuSustained >= thresholds.cpuPercent) {
    level = 'critical';
    activeAlerts.push(`CPU ${cpuSustained.toFixed(1)}% (avg) >= ${thresholds.cpuPercent}%`);
  } else if (
    metrics.cpu.usagePercent >= thresholds.cpuPercent ||
    cpuSustained >= Math.max(0, thresholds.cpuPercent - 10)
  ) {
    if (level === 'online') level = 'warning';
  }

  if (metrics.memory.usagePercent >= thresholds.memoryPercent) {
    level = 'critical';
    activeAlerts.push(
      `RAM ${metrics.memory.usagePercent.toFixed(1)}% >= ${thresholds.memoryPercent}%`
    );
  } else if (metrics.memory.usagePercent >= Math.max(0, thresholds.memoryPercent - 10)) {
    if (level === 'online') level = 'warning';
  }

  if (metrics.storage.usagePercent >= thresholds.storagePercent) {
    level = 'critical';
    activeAlerts.push(
      `Disk ${metrics.storage.usagePercent.toFixed(1)}% >= ${thresholds.storagePercent}%`
    );
  } else if (metrics.storage.usagePercent >= Math.max(0, thresholds.storagePercent - 10)) {
    if (level === 'online') level = 'warning';
  }

  if (
    thresholds.tempCelsius &&
    thresholds.tempCelsius > 0 &&
    typeof metrics.maxTempC === 'number' &&
    metrics.maxTempC >= thresholds.tempCelsius
  ) {
    level = 'critical';
    activeAlerts.push(`Suhu ${metrics.maxTempC.toFixed(1)}°C >= ${thresholds.tempCelsius}°C`);
  }

  if (thresholds.bandwidthMbps && thresholds.bandwidthMbps > 0) {
    const bwMbps = ((metrics.network.rxRateKbps + metrics.network.txRateKbps) * 8) / 1000;
    if (bwMbps >= thresholds.bandwidthMbps) {
      level = 'critical';
      activeAlerts.push(`Bandwidth ${bwMbps.toFixed(1)} Mbps >= ${thresholds.bandwidthMbps} Mbps`);
    }
  }

  if (
    thresholds.loadAvg1m &&
    thresholds.loadAvg1m > 0 &&
    metrics.cpu.loadAvg[0] >= thresholds.loadAvg1m
  ) {
    level = 'critical';
    activeAlerts.push(`Load ${metrics.cpu.loadAvg[0].toFixed(2)} >= ${thresholds.loadAvg1m}`);
  }

  if (
    thresholds.batteryPercent &&
    thresholds.batteryPercent > 0 &&
    metrics.battery?.present &&
    typeof metrics.battery.percent === 'number' &&
    metrics.battery.status !== 'Charging' &&
    metrics.battery.status !== 'Full'
  ) {
    if (metrics.battery.percent <= thresholds.batteryPercent) {
      level = metrics.battery.percent <= 15 ? 'critical' : level === 'online' ? 'warning' : level;
      activeAlerts.push(
        `Baterai ${metrics.battery.percent.toFixed(0)}% <= ${thresholds.batteryPercent}%`
      );
    } else if (metrics.battery.percent <= thresholds.batteryPercent + 5 && level === 'online') {
      level = 'warning';
    }
  }

  const ping = metrics.network.ping;
  if (ping) {
    if (
      thresholds.packetLossPercent &&
      thresholds.packetLossPercent > 0 &&
      ping.packetLossPercent >= thresholds.packetLossPercent
    ) {
      level = ping.packetLossPercent >= 50 ? 'critical' : level === 'online' ? 'warning' : level;
      activeAlerts.push(
        `Packet Loss ${ping.packetLossPercent.toFixed(0)}% (${ping.target}) >= ${thresholds.packetLossPercent}%`
      );
    }
    if (
      thresholds.latencyMs &&
      thresholds.latencyMs > 0 &&
      typeof ping.avgMs === 'number' &&
      ping.avgMs >= thresholds.latencyMs
    ) {
      if (level === 'online') level = 'warning';
      activeAlerts.push(
        `Ping ${ping.avgMs.toFixed(1)} ms (${ping.target}) >= ${thresholds.latencyMs} ms`
      );
    }
  }

  return { status: level, activeAlerts };
}

function sanitizeServicesList(raw: unknown): HostServiceMetric[] {
  if (!Array.isArray(raw)) return [];
  const out: HostServiceMetric[] = [];
  for (const item of raw.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!isValidServiceUnitName(name)) continue;
    const activeState =
      typeof obj.activeState === 'string' && obj.activeState.trim()
        ? obj.activeState.trim().slice(0, 24)
        : 'unknown';
    const subState =
      typeof obj.subState === 'string' && obj.subState.trim()
        ? obj.subState.trim().slice(0, 24)
        : activeState === 'active'
        ? 'running'
        : 'dead';
    const description =
      typeof obj.description === 'string' ? obj.description.trim().slice(0, 140) : name;
    const cpuNum = Number(obj.cpuPercent);
    const memNum = Number(obj.memoryMb);
    out.push({
      name,
      activeState,
      subState,
      description,
      cpuPercent: Number.isFinite(cpuNum) ? Math.max(0, Number(cpuNum.toFixed(1))) : 0,
      memoryMb: Number.isFinite(memNum) ? Math.max(0, Number(memNum.toFixed(1))) : 0,
      protected: isProtectedServiceUnit(name),
      managedBy: obj.managedBy === 'local' ? 'local' : 'systemd',
    });
  }
  return out;
}

function sanitizeSystemUpdates(raw: unknown): SystemUpdateInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const osRelease = typeof obj.osRelease === 'string' && obj.osRelease.trim() ? obj.osRelease.trim().slice(0, 120) : '';
  const packageManager =
    typeof obj.packageManager === 'string' && obj.packageManager.trim()
      ? obj.packageManager.trim().slice(0, 32)
      : 'generic';
  if (!osRelease && obj.upgradableCount === undefined) return undefined;
  const packages = Array.isArray(obj.packages)
    ? obj.packages
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .slice(0, 30)
        .map((p) => p.trim().slice(0, 96))
    : [];
  const countNum = Number(obj.upgradableCount);
  const upgradableCount = Number.isFinite(countNum) ? Math.max(0, Math.floor(countNum)) : packages.length;
  return {
    osRelease: osRelease || 'Linux OS',
    kernel: typeof obj.kernel === 'string' ? obj.kernel.trim().slice(0, 100) : undefined,
    packageManager,
    upgradableCount,
    packages,
    lastChecked:
      typeof obj.lastChecked === 'string' && obj.lastChecked.trim()
        ? obj.lastChecked.trim().slice(0, 64)
        : new Date().toISOString(),
  };
}

function sanitizeProcesses(raw: unknown): ProcessItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ProcessItem[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const pid = Number(obj.pid);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const cpuRaw = Number(obj.cpuPercent);
    out.push({
      pid: Math.floor(pid),
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 64) : 'proc',
      state: typeof obj.state === 'string' && obj.state.trim() ? obj.state.trim().slice(0, 4) : 'S',
      memoryMb: Math.max(0, Number(Number(obj.memoryMb ?? 0).toFixed(1)) || 0),
      ...(Number.isFinite(cpuRaw) && cpuRaw >= 0
        ? { cpuPercent: Number(Math.min(6400, cpuRaw).toFixed(2)) }
        : {}),
      threads: Math.max(1, Math.floor(Number(obj.threads) || 1)),
    });
  }
  return out;
}

function sanitizeRemoteContainers(raw: unknown, maxItems = 40): RemoteContainerMetric[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, maxItems).map((c, idx) => {
    const co = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const status =
      typeof co.status === 'string' && co.status.trim() ? co.status.trim().slice(0, 24) : 'running';
    const uptime = formatDockerUptime(
      typeof co.uptime === 'string' ? co.uptime : undefined,
      typeof co.uptimeSeconds === 'number' ? co.uptimeSeconds : undefined,
      status
    );
    const ports: string[] = [];
    if (Array.isArray(co.ports)) {
      const seen = new Set<string>();
      for (const p of co.ports) {
        if (typeof p === 'string') {
          const clean = p.trim().slice(0, 36);
          if (clean && !seen.has(clean)) {
            seen.add(clean);
            ports.push(clean);
          }
        } else if (p && typeof p === 'object') {
          const po = p as Record<string, unknown>;
          const host = Number(po.host);
          const container = Number(po.container);
          const proto = po.protocol === 'udp' ? 'udp' : 'tcp';
          if (Number.isFinite(host) && host > 0 && Number.isFinite(container) && container > 0) {
            const clean = `${Math.floor(host)}->${Math.floor(container)}/${proto}`;
            if (!seen.has(clean)) {
              seen.add(clean);
              ports.push(clean);
            }
          }
        }
        if (ports.length >= 12) break;
      }
    }
    const rawStatusStr =
      typeof co.rawStatus === 'string' && co.rawStatus.trim()
        ? co.rawStatus.trim().slice(0, 64)
        : undefined;
    const parsedHealth = parseDockerHealthInfo(
      status,
      rawStatusStr ?? (typeof co.uptime === 'string' ? co.uptime : undefined)
    );
    const validHealth =
      co.healthStatus === 'healthy' ||
      co.healthStatus === 'unhealthy' ||
      co.healthStatus === 'starting' ||
      co.healthStatus === 'restarting' ||
      co.healthStatus === 'none'
        ? co.healthStatus
        : parsedHealth.healthStatus;
    const crashLoop =
      typeof co.crashLoop === 'boolean' ? co.crashLoop : parsedHealth.crashLoop;

    return {
      id: typeof co.id === 'string' && co.id ? co.id.slice(0, 64) : `rc-${idx}`,
      name: typeof co.name === 'string' && co.name ? co.name.slice(0, 80) : `container-${idx}`,
      image: typeof co.image === 'string' ? co.image.slice(0, 120) : '-',
      status,
      cpuPercent: Number(Math.max(0, Math.min(3200, Number(co.cpuPercent) || 0)).toFixed(1)),
      memoryMb: Math.max(0, Number((Number(co.memoryMb) || 0).toFixed(1))),
      ...(uptime ? { uptime } : {}),
      ...(ports.length > 0 ? { ports } : {}),
      ...(validHealth !== 'none' ? { healthStatus: validHealth } : {}),
      ...(crashLoop ? { crashLoop } : {}),
      ...(rawStatusStr ? { rawStatus: rawStatusStr } : {}),
    };
  });
}

function sanitizeDockerDiskUsage(raw: unknown): DockerDiskUsageInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
  };
  const optCount = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  };
  const imagesSizeBytes = num(o.imagesSizeBytes);
  const imagesReclaimableBytes = num(o.imagesReclaimableBytes);
  const containersSizeBytes = num(o.containersSizeBytes);
  const volumesSizeBytes = num(o.volumesSizeBytes);
  const buildCacheSizeBytes = num(o.buildCacheSizeBytes);
  const buildCacheReclaimableBytes = num(o.buildCacheReclaimableBytes);
  const totalReclaimableBytes =
    o.totalReclaimableBytes !== undefined
      ? num(o.totalReclaimableBytes)
      : imagesReclaimableBytes + buildCacheReclaimableBytes;

  return {
    ...(optCount(o.imagesCount) !== undefined ? { imagesCount: optCount(o.imagesCount) } : {}),
    imagesSizeBytes,
    imagesReclaimableBytes,
    ...(optCount(o.containersCount) !== undefined
      ? { containersCount: optCount(o.containersCount) }
      : {}),
    containersSizeBytes,
    ...(optCount(o.volumesCount) !== undefined ? { volumesCount: optCount(o.volumesCount) } : {}),
    volumesSizeBytes,
    buildCacheSizeBytes,
    buildCacheReclaimableBytes,
    totalReclaimableBytes,
    checkedAt:
      typeof o.checkedAt === 'string' && o.checkedAt.trim()
        ? o.checkedAt.trim().slice(0, 64)
        : new Date().toISOString(),
  };
}

function sanitizePartitions(raw: unknown): DiskPartitionInfo[] {
  if (!Array.isArray(raw)) return [];
  const num = (v: unknown, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const pct = (v: unknown) => Number(Math.max(0, Math.min(100, num(v, 0))).toFixed(1));
  return raw
    .slice(0, 12)
    .map((p) => {
      const po = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
      const pt = Math.max(0, num(po.totalBytes, 0));
      const pu = Math.max(0, num(po.usedBytes, 0));
      const pa = Math.max(0, num(po.availableBytes, Math.max(0, pt - pu)));
      const it = Math.max(0, Math.round(num(po.inodeTotal, 0)));
      const iu = Math.max(0, Math.round(num(po.inodeUsed, 0)));
      const ip =
        po.inodeUsagePercent !== undefined
          ? pct(po.inodeUsagePercent)
          : it > 0
          ? pct((iu / it) * 100)
          : undefined;
      return {
        mount: typeof po.mount === 'string' && po.mount ? po.mount.slice(0, 80) : '/',
        device: typeof po.device === 'string' && po.device ? po.device.slice(0, 80) : 'disk',
        fsType: typeof po.fsType === 'string' && po.fsType ? po.fsType.slice(0, 24) : 'ext4',
        totalBytes: pt,
        usedBytes: pu,
        availableBytes: pa,
        usagePercent: po.usagePercent !== undefined ? pct(po.usagePercent) : pt > 0 ? pct((pu / pt) * 100) : 0,
        ...(it > 0 ? { inodeTotal: it, inodeUsed: iu, inodeUsagePercent: ip } : {}),
      };
    })
    .filter((p) => p.totalBytes > 0);
}

function sanitizeDiskHealth(raw: unknown): DiskHealthInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 10)
    .map((item) => {
      const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const device = typeof o.device === 'string' && o.device.trim() ? o.device.trim().slice(0, 64) : '';
      if (!device) return null;
      const healthRaw = String(o.health ?? 'UNKNOWN').toUpperCase();
      const health: DiskHealthInfo['health'] =
        healthRaw === 'PASSED' || healthRaw === 'FAILED' || healthRaw === 'WARNING' ? healthRaw : 'UNKNOWN';
      const typeRaw = String(o.type ?? 'disk').toLowerCase();
      const type: DiskHealthInfo['type'] =
        typeRaw === 'ssd' ||
        typeRaw === 'hdd' ||
        typeRaw === 'nvme' ||
        typeRaw === 'emmc' ||
        typeRaw === 'sd'
          ? typeRaw
          : 'disk';
      const tempNum = Number(o.tempC);
      const wearNum = Number(o.wearPercent);
      const pohNum = Number(o.powerOnHours);
      const reallocNum = Number(o.reallocatedSectors);
      const entry: DiskHealthInfo = {
        device,
        ...(typeof o.model === 'string' && o.model.trim() ? { model: o.model.trim().slice(0, 80) } : {}),
        type,
        health,
        ...(Number.isFinite(tempNum) && tempNum > 0 && tempNum < 150 ? { tempC: Number(tempNum.toFixed(1)) } : {}),
        ...(Number.isFinite(wearNum) && wearNum >= 0 ? { wearPercent: Math.max(0, Math.min(100, Math.round(wearNum))) } : {}),
        ...(Number.isFinite(pohNum) && pohNum >= 0 ? { powerOnHours: Math.round(pohNum) } : {}),
        ...(Number.isFinite(reallocNum) && reallocNum >= 0 ? { reallocatedSectors: Math.round(reallocNum) } : {}),
        ...(o.source === 'smartctl' || o.source === 'sysfs' ? { source: o.source } : {}),
        ...(typeof o.checkedAt === 'string' && o.checkedAt ? { checkedAt: o.checkedAt.slice(0, 48) } : {}),
      };
      return entry;
    })
    .filter((d): d is DiskHealthInfo => Boolean(d));
}

function normalizeRemoteMetrics(
  nodeName: string,
  payload: Record<string, unknown>
): SystemMetrics {
  const num = (v: unknown, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const pct = (v: unknown) => Number(Math.max(0, Math.min(100, num(v, 0))).toFixed(1));

  // Support both full SystemMetrics shape and flat Linux Push Agent payload
  if (
    payload.cpu &&
    typeof payload.cpu === 'object' &&
    payload.memory &&
    typeof payload.memory === 'object' &&
    payload.storage &&
    typeof payload.storage === 'object'
  ) {
    const m = payload as unknown as SystemMetrics;
    const cpuUsage = pct(m.cpu?.usagePercent);
    const memUsage = pct(m.memory?.usagePercent);
    const diskUsage = pct(m.storage?.usagePercent);
    const ifaces = Array.isArray(m.network?.interfaces) ? m.network.interfaces.slice(0, 16) : [];
    const localIps = resolveLocalIps(ifaces, m.localIp, m.localIps);
    return {
      timestamp: Date.now(),
      hostname: typeof m.hostname === 'string' && m.hostname ? m.hostname : nodeName,
      localIp: localIps[0],
      localIps,
      platform: typeof m.platform === 'string' && m.platform ? m.platform : 'Linux Remote',
      arch: typeof m.arch === 'string' && m.arch ? m.arch : 'x86_64',
      kernel: typeof m.kernel === 'string' && m.kernel ? m.kernel : 'unknown',
      uptimeSeconds: Math.max(0, Math.floor(num(m.uptimeSeconds, 0))),
      cpu: {
        model: m.cpu?.model || 'Remote CPU',
        cores: Math.max(1, Math.floor(num(m.cpu?.cores, 1))),
        usagePercent: cpuUsage,
        loadAvg: Array.isArray(m.cpu?.loadAvg) && m.cpu.loadAvg.length === 3
          ? [num(m.cpu.loadAvg[0]), num(m.cpu.loadAvg[1]), num(m.cpu.loadAvg[2])]
          : [0, 0, 0],
        perCore: Array.isArray(m.cpu?.perCore) ? m.cpu.perCore.slice(0, 64) : [],
      },
      memory: {
        totalBytes: Math.max(0, num(m.memory?.totalBytes, 0)),
        usedBytes: Math.max(0, num(m.memory?.usedBytes, 0)),
        freeBytes: Math.max(0, num(m.memory?.freeBytes, 0)),
        cachedBytes: Math.max(0, num(m.memory?.cachedBytes, 0)),
        usagePercent: memUsage,
        swapTotalBytes: Math.max(0, num(m.memory?.swapTotalBytes, 0)),
        swapUsedBytes: Math.max(0, num(m.memory?.swapUsedBytes, 0)),
        swapPercent: pct(m.memory?.swapPercent),
      },
      storage: (() => {
        const cleanParts = sanitizePartitions(m.storage?.partitions);
        const cleanHealth = sanitizeDiskHealth(m.storage?.diskHealth ?? payload.diskHealth);
        return {
          mount: m.storage?.mount || '/',
          totalBytes: Math.max(0, num(m.storage?.totalBytes, 0)),
          usedBytes: Math.max(0, num(m.storage?.usedBytes, 0)),
          availableBytes: Math.max(0, num(m.storage?.availableBytes, 0)),
          usagePercent: diskUsage,
          readRateKbps: Math.max(0, num(m.storage?.readRateKbps, 0)),
          writeRateKbps: Math.max(0, num(m.storage?.writeRateKbps, 0)),
          partitions: cleanParts,
          ...(cleanHealth.length > 0 ? { diskHealth: cleanHealth } : {}),
        };
      })(),
      network: (() => {
        const cleanPing = sanitizeNetworkPing(m.network?.ping ?? payload.ping);
        return {
          rxRateKbps: Math.max(0, num(m.network?.rxRateKbps, 0)),
          txRateKbps: Math.max(0, num(m.network?.txRateKbps, 0)),
          totalRxBytes: Math.max(0, num(m.network?.totalRxBytes, 0)),
          totalTxBytes: Math.max(0, num(m.network?.totalTxBytes, 0)),
          interfaces: Array.isArray(m.network?.interfaces) ? m.network.interfaces.slice(0, 16) : [],
          ...(cleanPing ? { ping: cleanPing } : {}),
        };
      })(),
      temperatures: Array.isArray(m.temperatures) ? m.temperatures.slice(0, 8) : [],
      maxTempC: typeof m.maxTempC === 'number' ? m.maxTempC : null,
      battery: m.battery && typeof m.battery === 'object' ? sanitizeBattery(m.battery) : undefined,
      containers: sanitizeRemoteContainers(m.containers, 40),
      ...(sanitizeDockerDiskUsage(m.dockerDiskUsage ?? payload.dockerDiskUsage)
        ? { dockerDiskUsage: sanitizeDockerDiskUsage(m.dockerDiskUsage ?? payload.dockerDiskUsage) }
        : {}),
      services: sanitizeServicesList(m.services),
      servicesMode: m.servicesMode === 'systemd' ? 'systemd' : 'local',
      processes: sanitizeProcesses(m.processes),
      systemUpdates: sanitizeSystemUpdates(m.systemUpdates),
      dockerMode: m.dockerMode === 'socket' ? 'socket' : 'local',
    };
  }

  const memTotal = Math.max(0, num(payload.memoryTotalBytes, 0));
  const memUsed = Math.max(0, num(payload.memoryUsedBytes, 0));
  const memCached = Math.max(0, num(payload.memoryCachedBytes ?? payload.cachedBytes, 0));
  const memPct =
    payload.memoryPercent !== undefined
      ? pct(payload.memoryPercent)
      : memTotal > 0
      ? pct((memUsed / memTotal) * 100)
      : 0;

  const diskTotal = Math.max(0, num(payload.storageTotalBytes, 0));
  const diskUsed = Math.max(0, num(payload.storageUsedBytes, 0));
  const diskPct =
    payload.storagePercent !== undefined
      ? pct(payload.storagePercent)
      : diskTotal > 0
      ? pct((diskUsed / diskTotal) * 100)
      : 0;

  const cores = Math.max(1, Math.floor(num(payload.cpuCores, 1)));
  const cpuPct = pct(payload.cpuPercent);
  const cpuModelStr =
    typeof payload.cpuModel === 'string' && payload.cpuModel.trim()
      ? payload.cpuModel.trim().slice(0, 120)
      : 'Linux CPU';

  const loadRaw = Array.isArray(payload.loadAvg) ? payload.loadAvg : [0, 0, 0];

  const swapTotal = Math.max(0, num(payload.swapTotalBytes, 0));
  const swapUsed = Math.max(0, num(payload.swapUsedBytes, 0));
  const swapPct =
    payload.swapPercent !== undefined
      ? pct(payload.swapPercent)
      : swapTotal > 0
      ? pct((swapUsed / swapTotal) * 100)
      : 0;

  const rawTemps: TemperatureSensor[] = Array.isArray(payload.temperatures)
    ? payload.temperatures
        .slice(0, 8)
        .map((t) => {
          const obj = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
          const celsius = Number(num(obj.celsius, 0).toFixed(1));
          return {
            label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 48) : 'Sensor',
            celsius,
          };
        })
        .filter((t) => t.celsius > 0 && t.celsius < 150)
    : [];

  const scalarTemp =
    typeof payload.tempC === 'number' && Number.isFinite(payload.tempC) && payload.tempC > 0
      ? Number(payload.tempC.toFixed(1))
      : null;

  const temperatures =
    rawTemps.length > 0
      ? rawTemps
      : scalarTemp !== null
      ? [{ label: 'CPU Package', celsius: scalarTemp }]
      : [];

  const tempVal =
    temperatures.length > 0 ? Math.max(...temperatures.map((t) => t.celsius)) : scalarTemp;

  const perCore: CpuCoreMetric[] =
    Array.isArray(payload.perCore) && payload.perCore.length > 0
      ? payload.perCore.slice(0, 64).map((c, idx) => {
          if (typeof c === 'number') {
            return { core: idx, model: cpuModelStr, speedMhz: 0, usagePercent: pct(c) };
          }
          const co = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
          return {
            core: Math.max(0, Math.floor(num(co.core, idx))),
            model: typeof co.model === 'string' && co.model ? co.model.slice(0, 100) : cpuModelStr,
            speedMhz: Math.max(0, Math.round(num(co.speedMhz, 0))),
            usagePercent: pct(co.usagePercent),
          };
        })
      : Array.from({ length: Math.min(cores, 16) }, (_, idx) => ({
          core: idx,
          model: cpuModelStr,
          speedMhz: Math.max(0, Math.round(num(payload.cpuSpeedMhz, 0))),
          usagePercent: cpuPct,
        }));

  const cleanParts = sanitizePartitions(payload.partitions);
  const partitions: DiskPartitionInfo[] =
    cleanParts.length > 0
      ? cleanParts
      : [
          {
            mount: typeof payload.storageMount === 'string' && payload.storageMount ? payload.storageMount : '/',
            device: typeof payload.storageDevice === 'string' && payload.storageDevice ? payload.storageDevice : 'rootfs',
            fsType: typeof payload.storageFsType === 'string' && payload.storageFsType ? payload.storageFsType : 'ext4',
            totalBytes: diskTotal,
            usedBytes: diskUsed,
            availableBytes: Math.max(0, diskTotal - diskUsed),
            usagePercent: diskPct,
          },
        ];

  const diskHealth = sanitizeDiskHealth(payload.diskHealth);

  const rootPart = partitions.find((p) => p.mount === '/') ?? partitions[0];

  const interfaces: NetworkInterfaceInfo[] = Array.isArray(payload.interfaces)
    ? payload.interfaces.slice(0, 16).map((ifc, idx) => {
        const io = (ifc && typeof ifc === 'object' ? ifc : {}) as Record<string, unknown>;
        return {
          name: typeof io.name === 'string' && io.name ? io.name.slice(0, 32) : `eth${idx}`,
          address: typeof io.address === 'string' ? io.address.slice(0, 48) : '-',
          family: typeof io.family === 'string' ? io.family.slice(0, 12) : 'IPv4',
          mac: typeof io.mac === 'string' ? io.mac.slice(0, 32) : '-',
          rxBytes: Math.max(0, num(io.rxBytes, 0)),
          txBytes: Math.max(0, num(io.txBytes, 0)),
          rxRateKbps: Math.max(0, Number(num(io.rxRateKbps, 0).toFixed(1))),
          txRateKbps: Math.max(0, Number(num(io.txRateKbps, 0).toFixed(1))),
        };
      })
    : [];

  const remoteContainers: RemoteContainerMetric[] = sanitizeRemoteContainers(payload.containers, 40);

  const remoteServices = sanitizeServicesList(payload.services);
  const sysUpdates = sanitizeSystemUpdates(payload.systemUpdates);
  const processes = sanitizeProcesses(payload.processes);

  const platformStr =
    typeof payload.platform === 'string' && payload.platform.trim()
      ? payload.platform.trim().slice(0, 120)
      : sysUpdates?.osRelease || 'Linux Remote';

  const localIps = resolveLocalIps(interfaces, payload.localIp, payload.localIps);

  return {
    timestamp: Date.now(),
    hostname: typeof payload.hostname === 'string' && payload.hostname ? payload.hostname : nodeName,
    localIp: localIps[0],
    localIps,
    platform: platformStr,
    arch: typeof payload.arch === 'string' && payload.arch.trim() ? payload.arch.trim().slice(0, 32) : 'x86_64',
    kernel: typeof payload.kernel === 'string' && payload.kernel.trim() ? payload.kernel.trim().slice(0, 96) : '-',
    uptimeSeconds: Math.max(0, Math.floor(num(payload.uptimeSeconds, 0))),
    cpu: {
      model: cpuModelStr,
      cores,
      usagePercent: cpuPct,
      loadAvg: [num(loadRaw[0]), num(loadRaw[1]), num(loadRaw[2])],
      perCore,
    },
    memory: {
      totalBytes: memTotal,
      usedBytes: memUsed,
      freeBytes: Math.max(0, num(payload.memoryAvailableBytes, Math.max(0, memTotal - memUsed))),
      cachedBytes: memCached,
      usagePercent: memPct,
      swapTotalBytes: swapTotal,
      swapUsedBytes: swapUsed,
      swapPercent: swapPct,
    },
    storage: {
      mount: rootPart?.mount ?? '/',
      totalBytes: diskTotal || rootPart?.totalBytes || 0,
      usedBytes: diskUsed || rootPart?.usedBytes || 0,
      availableBytes: Math.max(0, (diskTotal || rootPart?.totalBytes || 0) - (diskUsed || rootPart?.usedBytes || 0)),
      usagePercent: diskPct || rootPart?.usagePercent || 0,
      readRateKbps: Math.max(0, Number(num(payload.diskReadKbps, 0).toFixed(1))),
      writeRateKbps: Math.max(0, Number(num(payload.diskWriteKbps, 0).toFixed(1))),
      partitions,
      ...(diskHealth.length > 0 ? { diskHealth } : {}),
    },
    network: (() => {
      const cleanPing = sanitizeNetworkPing(payload.ping);
      return {
        rxRateKbps: Math.max(0, Number(num(payload.rxRateKbps, 0).toFixed(1))),
        txRateKbps: Math.max(0, Number(num(payload.txRateKbps, 0).toFixed(1))),
        totalRxBytes: Math.max(0, num(payload.totalRxBytes, 0)),
        totalTxBytes: Math.max(0, num(payload.totalTxBytes, 0)),
        interfaces,
        ...(cleanPing ? { ping: cleanPing } : {}),
      };
    })(),
    temperatures,
    maxTempC: tempVal,
    battery: sanitizeBattery(payload.battery, payload.batteryPercent, payload.batteryStatus),
    containers: remoteContainers,
    ...(sanitizeDockerDiskUsage(payload.dockerDiskUsage)
      ? { dockerDiskUsage: sanitizeDockerDiskUsage(payload.dockerDiskUsage) }
      : {}),
    services: remoteServices,
    servicesMode: remoteServices.some((s) => s.managedBy === 'systemd') ? 'systemd' : 'local',
    processes,
    systemUpdates: sysUpdates,
    loginEvents: Array.isArray(payload.loginEvents)
      ? payload.loginEvents.map((ev: any) => ({
          user: typeof ev?.user === 'string' ? ev.user.slice(0, 48) : 'user',
          sourceIp: typeof ev?.sourceIp === 'string' ? ev.sourceIp.slice(0, 64) : '-',
          method: typeof ev?.method === 'string' ? ev.method.slice(0, 48) : 'SSH',
          timestamp: typeof ev?.timestamp === 'string' ? ev.timestamp : new Date().toISOString(),
        }))
      : [],
    dockerMode: payload.dockerMode === 'socket' ? 'socket' : 'local',
  };
}

function sanitizeBattery(
  rawObj: unknown,
  flatPercent?: unknown,
  flatStatus?: unknown
): BatteryInfo | undefined {
  const obj = rawObj && typeof rawObj === 'object' ? (rawObj as Record<string, unknown>) : null;
  const pctRaw = obj ? obj.percent : flatPercent;
  const present = obj ? Boolean(obj.present) : typeof pctRaw === 'number';
  if (!present && pctRaw === undefined) return undefined;
  const numPct = Number(pctRaw);
  const percent =
    present && Number.isFinite(numPct) ? Number(Math.max(0, Math.min(100, numPct)).toFixed(1)) : null;
  const stRaw = String(obj?.status ?? flatStatus ?? 'Unknown');
  const status: BatteryInfo['status'] =
    stRaw === 'Charging' ||
    stRaw === 'Discharging' ||
    stRaw === 'Full' ||
    stRaw === 'Not charging'
      ? stRaw
      : 'Unknown';
  return {
    present,
    percent,
    status,
    acConnected: typeof obj?.acConnected === 'boolean' ? obj.acConnected : undefined,
  };
}

function sanitizeIncomingServiceAccessEvents(raw: unknown): ServiceAccessEventInput[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: ServiceAccessEventInput[] = [];
  for (const item of raw.slice(0, 200)) {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rawIp = typeof o.ip === 'string' ? o.ip : '';
    const ip = normalizeClientIp(rawIp);
    if (!ip) continue;
    const source: 'nginx' | 'pm2' = o.source === 'pm2' ? 'pm2' : 'nginx';
    const count = Math.max(1, Math.min(5000, Math.round(Number(o.count) || 1)));
    const errorCount = Math.max(0, Math.min(count, Math.round(Number(o.errorCount) || 0)));
    const suspiciousCount = Math.max(
      0,
      Math.min(count, Math.round(Number(o.suspiciousCount) || 0))
    );
    const statusNum = Number(o.lastStatus);
    const lastStatus =
      Number.isFinite(statusNum) && statusNum >= 100 && statusNum < 600
        ? Math.round(statusNum)
        : undefined;
    out.push({
      source,
      ...(typeof o.service === 'string' && o.service.trim()
        ? { service: o.service.trim().slice(0, 48) }
        : {}),
      ip,
      count,
      errorCount,
      suspiciousCount,
      ...(typeof o.lastMethod === 'string' && o.lastMethod.trim()
        ? { lastMethod: o.lastMethod.trim().slice(0, 12) }
        : {}),
      ...(typeof o.lastPath === 'string' && o.lastPath.trim()
        ? { lastPath: o.lastPath.trim().slice(0, 180) }
        : {}),
      ...(lastStatus !== undefined ? { lastStatus } : {}),
      seedOnly: Boolean(o.seedOnly),
    });
  }
  return out;
}

function processServiceAttackTriggers(params: {
  nodeId: string;
  nodeName: string;
  hostname: string;
  triggers: ServiceAttackTrigger[];
  nodeNotificationsEnabled: boolean;
}): void {
  for (const trig of params.triggers) {
    const svcLabel = trig.source === 'nginx' ? 'Nginx' : 'PM2';
    const svcName = trig.service && trig.service !== trig.source ? ` (${trig.service})` : '';
    const reasonText = trig.reasons.join(', ');
    void recordServerActivity({
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      category: trig.source === 'nginx' ? 'nginx' : 'pm2',
      action: 'service_attack_detected',
      description: `Indikasi serangan/akses tinggi ${svcLabel}${svcName} dari IP ${trig.ip}: ${reasonText} (${trig.burstCount} req/1m, ${trig.recentCount} req/15m, ${trig.errorCount} error)`,
      user: 'Security Monitor',
      sourceIp: trig.ip,
      dedupeMs: 60_000,
    });
    void dispatchServiceAttackAlert({
      nodeId: params.nodeId,
      nodeName: `${params.nodeName} (${params.hostname})`,
      source: trig.source,
      service: trig.service,
      ip: trig.ip,
      severity: trig.severity,
      reasons: trig.reasons,
      burstCount: trig.burstCount,
      recentCount: trig.recentCount,
      total24hCount: trig.total24hCount,
      errorCount: trig.errorCount,
      suspiciousCount: trig.suspiciousCount,
      activeMinutes15m: trig.activeMinutes15m,
      lastMethod: trig.lastMethod,
      lastPath: trig.lastPath,
      lastStatus: trig.lastStatus,
      nodeNotificationsEnabled: params.nodeNotificationsEnabled,
    });
  }
}

function sanitizeIncomingSessions(
  raw: unknown
): Array<{ user: string; tty: string; sourceIp: string; loginTime: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.slice(0, 40).map((s) => {
    const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    return {
      user: typeof o.user === 'string' && o.user.trim() ? o.user.trim().slice(0, 48) : 'user',
      tty: typeof o.tty === 'string' && o.tty.trim() ? o.tty.trim().slice(0, 32) : 'pts/0',
      sourceIp:
        typeof o.sourceIp === 'string' && o.sourceIp.trim() ? o.sourceIp.trim().slice(0, 64) : 'local',
      loginTime:
        typeof o.loginTime === 'string' && o.loginTime.trim() ? o.loginTime.trim().slice(0, 32) : '-',
    };
  });
}

function recordNodeSample(
  nodeId: string,
  metrics: SystemMetrics,
  toolsSnapshot?: ServerToolsSnapshot,
  listeningPorts?: ListeningPortInfo[],
  extra?: {
    agentVersion?: string;
    activeSessions?: Array<{ user: string; tty: string; sourceIp: string; loginTime: string }>;
    socketConnections?: RawSocketEntry[];
    totalSockets?: number;
  }
): void {
  let state = runtimeStates.get(nodeId);
  if (!state) {
    state = {
      metrics: null,
      history: [],
      lastSeenAt: null,
      lastError: null,
    };
    runtimeStates.set(nodeId, state);
  }
  state.history.push({
    timestamp: metrics.timestamp,
    cpuPercent: metrics.cpu.usagePercent,
    memoryPercent: metrics.memory.usagePercent,
    swapPercent: metrics.memory.swapPercent ?? 0,
    diskReadKbps: metrics.storage.readRateKbps ?? 0,
    diskWriteKbps: metrics.storage.writeRateKbps ?? 0,
    rxKbps: metrics.network.rxRateKbps,
    txKbps: metrics.network.txRateKbps,
    tempC: metrics.maxTempC ?? null,
    load1m: metrics.cpu.loadAvg[0] ?? 0,
    pingMs: metrics.network.ping?.avgMs ?? null,
    ...(metrics.network.ping
      ? { packetLossPercent: metrics.network.ping.packetLossPercent }
      : {}),
  });
  if (state.history.length > MAX_NODE_HISTORY) {
    state.history.splice(0, state.history.length - MAX_NODE_HISTORY);
  }

  state.metrics = metrics;
  state.lastSeenAt = Date.now();
  state.lastError = null;
  if (extra?.agentVersion !== undefined) {
    state.agentVersion = extra.agentVersion;
  }
  if (toolsSnapshot !== undefined) {
    state.toolsSnapshot = toolsSnapshot;
  }
  if (listeningPorts !== undefined) {
    state.listeningPorts = listeningPorts;
    state.listeningPortsCheckedAt = new Date().toISOString();
  }
  if (extra?.activeSessions !== undefined) {
    state.activeSessions = extra.activeSessions;
  }
  if (extra?.socketConnections !== undefined) {
    state.socketConnections = extra.socketConnections;
    state.totalSockets =
      typeof extra.totalSockets === 'number' && Number.isFinite(extra.totalSockets)
        ? Math.max(extra.socketConnections.length, Math.round(extra.totalSockets))
        : extra.socketConnections.length;
  }

  void recordTrafficSample(nodeId, metrics.network.totalRxBytes, metrics.network.totalTxBytes, {
    timezone: cachedAlertTimezone,
    uptimeSeconds: metrics.uptimeSeconds,
    hasInterfaces: (metrics.network.interfaces?.length ?? 0) > 0,
  });
}

async function pollPullNode(node: StoredRemoteNode): Promise<void> {
  if (node.mode !== 'pull' || !node.endpointUrl) return;
  try {
    const safeUrl = await validateSafePullUrl(node.endpointUrl);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (node.pullBearerToken) {
      headers['Authorization'] = `Bearer ${node.pullBearerToken}`;
    }

    const res = await fetch(safeUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as Record<string, unknown>;
    const normalized = normalizeRemoteMetrics(node.name, json);
    const pullTools = json.toolsSnapshot ? sanitizeToolsSnapshot(json.toolsSnapshot) : undefined;
    recordNodeSample(node.id, normalized, pullTools);
    const pullEvents = sanitizeIncomingServiceAccessEvents(json.serviceAccessEvents);
    const effectivePullEvents =
      pullEvents.length > 0
        ? pullEvents
        : pullTools
        ? extractServiceAccessEventsFromToolsSnapshot(node.id, pullTools)
        : [];
    if (effectivePullEvents.length > 0) {
      const svcTriggers = recordServiceAccessEvents(node.id, effectivePullEvents);
      if (svcTriggers.length > 0) {
        processServiceAttackTriggers({
          nodeId: node.id,
          nodeName: node.name,
          hostname: normalized.hostname,
          triggers: svcTriggers,
          nodeNotificationsEnabled: node.thresholds.notificationsEnabled !== false,
        });
      }
    }
  } catch (err) {
    const prev = runtimeStates.get(node.id) ?? {
      metrics: null,
      history: [],
      lastSeenAt: null,
      lastError: null,
    };
    runtimeStates.set(node.id, {
      ...prev,
      lastError: (err as Error).message || 'Gagal menghubungi endpoint',
    });
  }
}

export async function listClusterNodes(
  range: TelemetryRange = '5m'
): Promise<ServerNodeSummary[]> {
  const config = await readClusterConfig();

  let localMetrics = getLatestMetrics();
  if (!localMetrics) {
    localMetrics = await collectSystemMetrics(getDockerMode());
  }

  let localContainers: RemoteContainerMetric[] = [];
  let localDockerDf: DockerDiskUsageInfo | undefined = undefined;
  let localServices: HostServiceMetric[] = [];
  let localServicesMode: 'systemd' | 'local' = 'local';
  let localProcesses: ProcessItem[] = [];
  let localPorts: ListeningPortInfo[] = [];
  let localPing = undefined;
  try {
    const [dockerRes, dockerDfRes, serviceRes, procRes, portsRes, pingRes] = await Promise.all([
      listContainers(),
      readDockerDiskUsageCached().catch(() => undefined),
      listHostServices(),
      readActiveProcesses().catch(() => []),
      readLocalListeningPortsCached().catch(() => []),
      readLocalPingCached(config.localThresholds.pingTarget).catch(() => undefined),
    ]);
    localContainers = dockerRes.containers.map(toRemoteContainerMetric);
    localDockerDf = dockerDfRes;
    localServices = serviceRes.services;
    localServicesMode = serviceRes.mode;
    localProcesses = procRes;
    localPorts = portsRes;
    localPing = pingRes;
  } catch {
    // ignore listing failure
  }

  try {
    const alertCfg = await getAlertConfigDTO();
    if (alertCfg.timezone) cachedAlertTimezone = alertCfg.timezone;
  } catch {
    // ignore timezone lookup error
  }

  await recordTrafficSample(
    'local-node',
    localMetrics.network.totalRxBytes,
    localMetrics.network.totalTxBytes,
    {
      timezone: cachedAlertTimezone,
      uptimeSeconds: localMetrics.uptimeSeconds,
      hasInterfaces: (localMetrics.network.interfaces?.length ?? 0) > 0,
    }
  );
  const localTraffic = getTrafficQuotaSummarySync(
    'local-node',
    config.localThresholds.monthlyQuotaGb,
    cachedAlertTimezone
  );
  const localSecurity = getSecuritySnapshot('local-node', localPorts);

  const enrichedLocalMetrics: SystemMetrics = {
    ...localMetrics,
    network: {
      ...localMetrics.network,
      ...(localTraffic ? { traffic: localTraffic } : {}),
      ...(localPing ? { ping: localPing } : {}),
    },
    containers: localContainers,
    ...(localDockerDf ? { dockerDiskUsage: localDockerDf } : {}),
    services: localServices,
    servicesMode: localServicesMode,
    processes: localProcesses,
    security: localSecurity,
  };
  const localHistory = getTelemetryHistory(range);

  const localDisabled = Boolean(config.localDisabled);
  const latestAgentVer = await getLatestAgentVersion();

  const localDraft: ServerNodeSummary = {
    id: 'local-node',
    name: config.localName,
    region: config.localRegion,
    mode: 'local',
    hasToken: false,
    isLocal: true,
    disabled: localDisabled,
    status: localDisabled ? 'disabled' : 'online',
    lastSeenAt: new Date(enrichedLocalMetrics.timestamp).toISOString(),
    lastError: null,
    metrics: enrichedLocalMetrics,
    history: localHistory,
    thresholds: config.localThresholds,
    activeAlerts: [],
    recentCommands: getNodeRecentCommands('local-node'),
    agentInfo: {
      reportedVersion: null,
      latestVersion: latestAgentVer,
      needsUpdate: false,
      status: 'builtin',
    },
  };
  if (!localDisabled) {
    const localEffective = await getEffectiveThresholdsForNode(localDraft);
    const localEval = computeStatus(
      true,
      enrichedLocalMetrics,
      enrichedLocalMetrics.timestamp,
      {
        ...localEffective,
        latencyMs: config.localThresholds.latencyMs,
        packetLossPercent: config.localThresholds.packetLossPercent,
      },
      localHistory
    );
    localDraft.status = localEval.status;
    localDraft.activeAlerts = localEval.activeAlerts;
  }

  const remotes: ServerNodeSummary[] = [];
  for (const node of config.remoteNodes) {
    const isDisabled = Boolean(node.disabled);
    const state = runtimeStates.get(node.id);
    const remoteTraffic = state?.metrics
      ? getTrafficQuotaSummarySync(
          node.id,
          node.thresholds.monthlyQuotaGb,
          cachedAlertTimezone
        )
      : undefined;
    const remoteSecurity = state?.metrics
      ? getSecuritySnapshot(
          node.id,
          state.listeningPorts ?? [],
          state.listeningPortsCheckedAt
        )
      : undefined;
    const hasSecurityData =
      Boolean(state?.listeningPorts) ||
      (remoteSecurity?.failedSsh24hCount ?? 0) > 0 ||
      (remoteSecurity?.topServiceAccessIps?.length ?? 0) > 0 ||
      (remoteSecurity?.nginxAccess15mCount ?? 0) > 0 ||
      (remoteSecurity?.pm2Access15mCount ?? 0) > 0;
    const remoteMetrics = state?.metrics
      ? {
          ...state.metrics,
          ...(remoteTraffic
            ? {
                network: {
                  ...state.metrics.network,
                  traffic: remoteTraffic,
                },
              }
            : {}),
          ...(hasSecurityData && remoteSecurity ? { security: remoteSecurity } : {}),
        }
      : null;

    let agentInfo: NodeAgentScriptInfo;
    if (node.mode === 'pull') {
      agentInfo = {
        reportedVersion: state?.agentVersion ?? null,
        latestVersion: latestAgentVer,
        needsUpdate: false,
        status: 'pull_mode',
      };
    } else if (state?.agentVersion) {
      const isLegacy = state.agentVersion === 'legacy';
      const cleanVer = isLegacy ? '2.7' : state.agentVersion.replace(/^v/i, '');
      const cmp = isLegacy ? -1 : compareAgentVersions(cleanVer, latestAgentVer);
      const needsUpdate = cmp < 0;
      agentInfo = {
        reportedVersion: cleanVer,
        latestVersion: latestAgentVer,
        needsUpdate,
        status: needsUpdate ? 'update_available' : 'up_to_date',
      };
    } else if (state?.lastSeenAt) {
      agentInfo = {
        reportedVersion: '2.7',
        latestVersion: latestAgentVer,
        needsUpdate: true,
        status: 'update_available',
      };
    } else {
      agentInfo = {
        reportedVersion: null,
        latestVersion: latestAgentVer,
        needsUpdate: false,
        status: 'awaiting_agent',
      };
    }

    const draft: ServerNodeSummary = {
      id: node.id,
      name: node.name,
      region: node.region,
      mode: node.mode,
      endpointUrl: node.endpointUrl,
      hasToken: Boolean(node.tokenHash || node.pullBearerToken),
      tokenPreview: node.tokenPreview,
      isLocal: false,
      disabled: isDisabled,
      status: isDisabled ? 'disabled' : 'offline',
      lastSeenAt: state?.lastSeenAt ? new Date(state.lastSeenAt).toISOString() : null,
      lastError: isDisabled ? null : state?.lastError ?? null,
      metrics: remoteMetrics,
      history: state?.history ? downsampleHistory(state.history, range) : [],
      thresholds: node.thresholds,
      activeAlerts: [],
      recentCommands: getNodeRecentCommands(node.id),
      agentInfo,
    };
    if (!isDisabled) {
      const eff = await getEffectiveThresholdsForNode(draft);
      const evaluated = computeStatus(
        false,
        draft.metrics,
        state?.lastSeenAt ?? null,
        {
          ...eff,
          latencyMs: node.thresholds.latencyMs,
          packetLossPercent: node.thresholds.packetLossPercent,
        },
        state?.history ?? []
      );
      draft.status = evaluated.status;
      draft.activeAlerts = evaluated.activeAlerts;
    }
    remotes.push(draft);
  }

  const allNodes = [localDraft, ...remotes];
  return [
    ...allNodes.filter((n) => !n.disabled),
    ...allNodes.filter((n) => n.disabled),
  ];
}

export async function createRemoteNode(
  payload: {
    name: string;
    region?: string;
    mode: 'push' | 'pull';
    endpointUrl?: string;
    pullBearerToken?: string;
    thresholds?: Partial<NodeThresholds>;
  },
  actor?: ClusterAuditActor
): Promise<{ node: ServerNodeSummary; ingestToken?: string }> {
  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (name.length < 2 || name.length > 48) {
    throw new Error('Nama server harus terdiri dari 2–48 karakter.');
  }
  const region =
    typeof payload.region === 'string' && payload.region.trim()
      ? payload.region.trim().slice(0, 40)
      : 'Remote VPS';

  if (payload.mode !== 'push' && payload.mode !== 'pull') {
    throw new Error('Mode koneksi harus push atau pull.');
  }

  const id = `srv-${crypto.randomBytes(5).toString('hex')}`;
  const thresholds = sanitizeThresholds(payload.thresholds);
  const config = await readClusterConfig();

  if (payload.mode === 'pull') {
    if (!payload.endpointUrl || !payload.endpointUrl.trim()) {
      throw new Error('URL endpoint wajib diisi untuk mode Pull.');
    }
    const safeUrl = await validateSafePullUrl(payload.endpointUrl);
    const bearer = typeof payload.pullBearerToken === 'string' ? payload.pullBearerToken.trim() : '';

    const record: StoredRemoteNode = {
      id,
      name,
      region,
      mode: 'pull',
      endpointUrl: safeUrl.toString(),
      pullBearerToken: bearer || undefined,
      tokenPreview: bearer ? makeTokenPreview(bearer) : 'Tanpa Token',
      thresholds,
      createdAt: new Date().toISOString(),
    };
    config.remoteNodes.push(record);
    await persistClusterConfig(config);
    await pollPullNode(record);

    const nodes = await listClusterNodes();
    const created = nodes.find((n) => n.id === id);
    if (!created) throw new Error('Gagal membaca node yang baru dibuat');
    void recordServerActivity({
      nodeId: created.id,
      nodeName: created.name,
      category: 'config',
      action: 'node_create',
      description: `Menambahkan server baru "${created.name}" (${region}, mode PULL)`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
    return { node: created };
  }

  // Push mode: generate one-time ingestToken and store only SHA-256 hash
  const ingestToken = `cd_push_${crypto.randomBytes(20).toString('hex')}`;
  const record: StoredRemoteNode = {
    id,
    name,
    region,
    mode: 'push',
    tokenHash: sha256Hex(ingestToken),
    ingestToken,
    tokenPreview: makeTokenPreview(ingestToken),
    thresholds,
    createdAt: new Date().toISOString(),
  };
  config.remoteNodes.push(record);
  await persistClusterConfig(config);

  const nodes = await listClusterNodes();
  const created = nodes.find((n) => n.id === id);
  if (!created) throw new Error('Gagal membaca node yang baru dibuat');
  void recordServerActivity({
    nodeId: created.id,
    nodeName: created.name,
    category: 'config',
    action: 'node_create',
    description: `Menambahkan server agen baru "${created.name}" (${region}, mode PUSH)`,
    user: actor?.user ?? 'Admin',
    sourceIp: actor?.sourceIp,
  });
  return { node: created, ingestToken };
}

export async function updateNodeSettings(
  nodeId: string,
  payload: {
    name?: string;
    region?: string;
    disabled?: boolean;
    endpointUrl?: string;
    pullBearerToken?: string;
    thresholds?: Partial<NodeThresholds>;
  },
  actor?: ClusterAuditActor
): Promise<ServerNodeSummary> {
  const config = await readClusterConfig();

  if (nodeId === 'local-node') {
    const prevDisabled = Boolean(config.localDisabled);
    if (typeof payload.name === 'string' && payload.name.trim()) {
      config.localName = payload.name.trim().slice(0, 48);
    }
    if (typeof payload.region === 'string' && payload.region.trim()) {
      config.localRegion = payload.region.trim().slice(0, 40);
    }
    if (typeof payload.disabled === 'boolean') {
      config.localDisabled = payload.disabled;
    }
    if (payload.thresholds) {
      config.localThresholds = sanitizeThresholds(payload.thresholds, config.localThresholds);
    }
    await persistClusterConfig(config);
    const nodes = await listClusterNodes();
    const updatedLocal = nodes.find((n) => n.id === 'local-node') ?? nodes[0];
    const disabledChanged =
      typeof payload.disabled === 'boolean' && payload.disabled !== prevDisabled;
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: config.localName,
      category: 'config',
      action: disabledChanged
        ? config.localDisabled
          ? 'node_disable'
          : 'node_enable'
        : 'node_update',
      description: disabledChanged
        ? config.localDisabled
          ? `Menonaktifkan sementara pemantauan server "${config.localName}"`
          : `Mengaktifkan kembali pemantauan server "${config.localName}"`
        : `Mengubah pengaturan / threshold server "${config.localName}"`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
    return updatedLocal;
  }

  const idx = config.remoteNodes.findIndex((n) => n.id === nodeId);
  if (idx === -1) {
    throw new Error('Server tidak ditemukan.');
  }

  const target = config.remoteNodes[idx];
  const prevDisabled = Boolean(target.disabled);
  if (typeof payload.name === 'string' && payload.name.trim()) {
    target.name = payload.name.trim().slice(0, 48);
  }
  if (typeof payload.region === 'string' && payload.region.trim()) {
    target.region = payload.region.trim().slice(0, 40);
  }
  if (typeof payload.disabled === 'boolean') {
    target.disabled = payload.disabled;
  }
  if (target.mode === 'pull' && typeof payload.endpointUrl === 'string' && payload.endpointUrl.trim()) {
    const safeUrl = await validateSafePullUrl(payload.endpointUrl);
    target.endpointUrl = safeUrl.toString();
  }
  if (target.mode === 'pull' && typeof payload.pullBearerToken === 'string' && payload.pullBearerToken.trim()) {
    const trimmed = payload.pullBearerToken.trim();
    target.pullBearerToken = trimmed;
    target.tokenPreview = makeTokenPreview(trimmed);
  }
  if (payload.thresholds) {
    target.thresholds = sanitizeThresholds(payload.thresholds, target.thresholds);
  }

  config.remoteNodes[idx] = target;
  await persistClusterConfig(config);
  const nodes = await listClusterNodes();
  const updated = nodes.find((n) => n.id === nodeId);
  if (!updated) throw new Error('Server tidak ditemukan.');
  const disabledChanged =
    typeof payload.disabled === 'boolean' && payload.disabled !== prevDisabled;
  void recordServerActivity({
    nodeId: updated.id,
    nodeName: updated.name,
    category: 'config',
    action: disabledChanged
      ? target.disabled
        ? 'node_disable'
        : 'node_enable'
      : 'node_update',
    description: disabledChanged
      ? target.disabled
        ? `Menonaktifkan sementara server "${updated.name}"`
        : `Mengaktifkan kembali server "${updated.name}"`
      : `Mengubah pengaturan / threshold server "${updated.name}"`,
    user: actor?.user ?? 'Admin',
    sourceIp: actor?.sourceIp,
  });
  return updated;
}

export async function rotatePushToken(
  nodeId: string,
  actor?: ClusterAuditActor
): Promise<string> {
  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');
  if (node.mode !== 'push') throw new Error('Rotasi token hanya berlaku untuk mode Push Agent.');

  const ingestToken = `cd_push_${crypto.randomBytes(20).toString('hex')}`;
  node.tokenHash = sha256Hex(ingestToken);
  node.ingestToken = ingestToken;
  node.tokenPreview = makeTokenPreview(ingestToken);
  await persistClusterConfig(config);
  void recordServerActivity({
    nodeId: node.id,
    nodeName: node.name,
    category: 'auth',
    action: 'rotate_token',
    description: `Merotasi token Push Agent untuk server "${node.name}"`,
    user: actor?.user ?? 'Admin',
    sourceIp: actor?.sourceIp,
  });
  return ingestToken;
}

export async function getNodePushToken(nodeId: string): Promise<string> {
  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');
  if (node.mode !== 'push') throw new Error('Hanya berlaku untuk server dengan mode Push Agent.');

  if (!node.ingestToken) {
    const freshToken = `cd_push_${crypto.randomBytes(20).toString('hex')}`;
    node.tokenHash = sha256Hex(freshToken);
    node.ingestToken = freshToken;
    node.tokenPreview = makeTokenPreview(freshToken);
    await persistClusterConfig(config);
    return freshToken;
  }
  return node.ingestToken;
}

export async function deleteRemoteNode(
  nodeId: string,
  actor?: ClusterAuditActor
): Promise<void> {
  if (nodeId === 'local-node') {
    throw new Error('Node lokal utama tidak dapat dihapus.');
  }
  const config = await readClusterConfig();
  const removed = config.remoteNodes.find((n) => n.id === nodeId);
  const next = config.remoteNodes.filter((n) => n.id !== nodeId);
  if (next.length === config.remoteNodes.length) {
    throw new Error('Server tidak ditemukan.');
  }
  config.remoteNodes = next;
  runtimeStates.delete(nodeId);
  clearNodeSecurityState(nodeId);
  clearNodeServiceTailHistory(nodeId);
  await resetNodeTrafficStats(nodeId);
  await persistClusterConfig(config);
  if (removed) {
    void recordServerActivity({
      nodeId: removed.id,
      nodeName: removed.name,
      category: 'config',
      action: 'node_delete',
      description: `Menghapus server "${removed.name}" dari cluster monitor`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
  }
}

function applyCommandAckResults(nodeId: string, nodeName: string, results: unknown): void {
  if (!Array.isArray(results)) return;
  const queue = commandQueues.get(nodeId);
  if (!queue || queue.length === 0) return;
  const now = new Date().toISOString();

  for (const r of results) {
    if (!r || typeof r !== 'object') continue;
    const obj = r as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id : '';
    const cmd = queue.find((c) => c.id === id);
    if (!cmd) continue;
    const ok = Boolean(obj.ok);
    cmd.status = ok ? 'success' : 'error';
    cmd.completedAt = now;
    cmd.message =
      typeof obj.message === 'string' && obj.message.trim()
        ? obj.message.trim().slice(0, 180)
        : ok
        ? `${cmd.action} ${cmd.targetId} selesai di agent`
        : `${cmd.action} ${cmd.targetId} gagal di agent`;

    const category: AuditLogItem['category'] =
      cmd.targetType === 'container' || cmd.targetType === 'docker' || cmd.targetType === 'compose'
        ? 'container'
        : cmd.targetType === 'service'
        ? 'service'
        : cmd.targetType === 'nginx'
        ? 'nginx'
        : cmd.targetType === 'pm2'
        ? 'pm2'
        : 'system';
    void recordServerActivity({
      nodeId,
      nodeName,
      category,
      action: `${cmd.action}_${ok ? 'ok' : 'err'}`,
      description: `Agent selesai eksekusi ${cmd.action.toUpperCase()} ${cmd.targetType} (${cmd.targetId}): ${cmd.message}`,
      user: 'jagaku-agent',
    });
  }
}

const VALID_NGINX_SCOPES = new Set<NginxConfigScope>([
  'main',
  'vhost',
  'sites-enabled',
  'sites-available',
  'conf.d',
  'include',
  'custom',
  'local',
]);

function sanitizeToolsSnapshot(raw: unknown): ServerToolsSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const files = Array.isArray(obj.nginxFiles)
    ? obj.nginxFiles.slice(0, 60).map((f, idx) => {
        const fo = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
        const rawScope = typeof fo.scope === 'string' ? (fo.scope as NginxConfigScope) : 'local';
        const scope: NginxConfigScope = VALID_NGINX_SCOPES.has(rawScope) ? rawScope : 'local';
        return {
          id: typeof fo.id === 'string' ? fo.id.slice(0, 140) : `local:cfg-${idx}.conf`,
          name: typeof fo.name === 'string' ? fo.name.slice(0, 80) : `cfg-${idx}.conf`,
          scope,
          filePath: typeof fo.filePath === 'string' ? fo.filePath.slice(0, 220) : undefined,
          sourceLabel:
            typeof fo.sourceLabel === 'string' ? fo.sourceLabel.slice(0, 64) : undefined,
          enabled: fo.enabled !== false,
          sizeBytes: Math.max(0, Number(fo.sizeBytes) || 0),
          modifiedAt: typeof fo.modifiedAt === 'string' ? fo.modifiedAt : new Date().toISOString(),
          content: typeof fo.content === 'string' ? fo.content.slice(0, 128 * 1024) : '',
        };
      })
    : [];

  const discoveredDirs: NginxDiscoveredDir[] = Array.isArray(obj.nginxDiscoveredDirs)
    ? obj.nginxDiscoveredDirs.slice(0, 25).map((d) => {
        const doObj = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
        const src =
          doObj.source === 'include' || doObj.source === 'custom' ? doObj.source : 'default';
        return {
          path: typeof doObj.path === 'string' ? doObj.path.slice(0, 180) : '/etc/nginx/vhost',
          source: src,
          exists: Boolean(doObj.exists),
          fileCount: Math.max(0, Number(doObj.fileCount) || 0),
        };
      })
    : [];

  const testObj = (obj.nginxTest && typeof obj.nginxTest === 'object' ? obj.nginxTest : {}) as Record<
    string,
    unknown
  >;
  const pm2Apps = Array.isArray(obj.pm2Apps)
    ? obj.pm2Apps.slice(0, 40).map((a, idx) => {
        const ao = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        return {
          pmId: Number(ao.pmId) || idx,
          name: typeof ao.name === 'string' ? ao.name.slice(0, 64) : `app-${idx}`,
          status: typeof ao.status === 'string' ? ao.status.slice(0, 24) : 'online',
          cpuPercent: Math.max(0, Number(ao.cpuPercent) || 0),
          memoryMb: Math.max(0, Number(ao.memoryMb) || 0),
          restarts: Math.max(0, Number(ao.restarts) || 0),
          uptimeSeconds: Math.max(0, Number(ao.uptimeSeconds) || 0),
          execMode: typeof ao.execMode === 'string' ? ao.execMode.slice(0, 32) : 'fork_mode',
          instances: Math.max(1, Number(ao.instances) || 1),
          script: typeof ao.script === 'string' ? ao.script.slice(0, 120) : '-',
        };
      })
    : [];

  const toLines = (v: unknown) =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === 'string')
          .slice(0, 150)
          .map((s) => s.slice(0, 500))
      : [];

  const pm2AppLogs: Record<string, { outTail: string[]; errTail: string[] }> = {};
  if (obj.pm2AppLogs && typeof obj.pm2AppLogs === 'object' && !Array.isArray(obj.pm2AppLogs)) {
    for (const [appKey, rawLogObj] of Object.entries(obj.pm2AppLogs as Record<string, unknown>).slice(0, 30)) {
      if (!rawLogObj || typeof rawLogObj !== 'object') continue;
      const cleanName = appKey.trim().slice(0, 64);
      if (!cleanName) continue;
      const lo = rawLogObj as Record<string, unknown>;
      pm2AppLogs[cleanName] = {
        outTail: toLines(lo.outTail),
        errTail: toLines(lo.errTail),
      };
    }
  }

  const dockerContainers: RemoteContainerMetric[] = sanitizeRemoteContainers(
    obj.dockerContainers,
    60
  );

  const dockerComposePaths = Array.isArray(obj.dockerComposePaths)
    ? obj.dockerComposePaths
        .filter((x): x is string => typeof x === 'string' && isAllowedComposePath(x))
        .slice(0, 30)
        .map((s) => normalizeComposePath(s))
    : [];

  const dockerComposeFiles: DockerComposeFile[] = Array.isArray(obj.dockerComposeFiles)
    ? obj.dockerComposeFiles.slice(0, 50).map((cf, idx) => {
        const cfo = (cf && typeof cf === 'object' ? cf : {}) as Record<string, unknown>;
        const fpath =
          typeof cfo.filePath === 'string' ? cfo.filePath.slice(0, 220) : `/opt/stack-${idx}/docker-compose.yml`;
        return {
          id: typeof cfo.id === 'string' ? cfo.id.slice(0, 220) : fpath,
          name: typeof cfo.name === 'string' ? cfo.name.slice(0, 100) : path.posix.basename(fpath),
          filePath: fpath,
          projectDir:
            typeof cfo.projectDir === 'string' ? cfo.projectDir.slice(0, 200) : path.posix.dirname(fpath),
          source: cfo.source === 'manual' ? 'manual' : 'auto',
          exists: cfo.exists !== false,
          services: Array.isArray(cfo.services)
            ? cfo.services.filter((s): s is string => typeof s === 'string').slice(0, 40).map((s) => s.slice(0, 64))
            : [],
          sizeBytes: Math.max(0, Number(cfo.sizeBytes) || 0),
          modifiedAt: typeof cfo.modifiedAt === 'string' ? cfo.modifiedAt : new Date().toISOString(),
          content: typeof cfo.content === 'string' ? cfo.content.slice(0, 128 * 1024) : '',
        };
      })
    : [];

  const dockerContainerLogs: Record<string, string[]> = {};
  if (obj.dockerContainerLogs && typeof obj.dockerContainerLogs === 'object' && !Array.isArray(obj.dockerContainerLogs)) {
    for (const [cKey, rawLines] of Object.entries(obj.dockerContainerLogs as Record<string, unknown>).slice(0, 30)) {
      const cleanName = cKey.trim().slice(0, 80);
      if (!cleanName) continue;
      dockerContainerLogs[cleanName] = toLines(rawLines);
    }
  }

  return {
    nginxMode: obj.nginxMode === 'system' ? 'system' : 'local',
    pm2Mode: obj.pm2Mode === 'system' ? 'system' : 'local',
    dockerMode:
      obj.dockerMode === 'socket' ? 'socket' : obj.dockerMode === 'cli' ? 'cli' : 'local',
    composeCliAvailable:
      typeof obj.composeCliAvailable === 'boolean' ? obj.composeCliAvailable : undefined,
    nginxFiles: files,
    nginxDiscoveredDirs: discoveredDirs,
    nginxCustomDirs: Array.isArray(obj.nginxCustomDirs)
      ? obj.nginxCustomDirs
          .filter((x): x is string => typeof x === 'string')
          .slice(0, 20)
          .map((s) => s.slice(0, 180))
      : [],
    nginxTest: {
      ok: Boolean(testObj.ok),
      output:
        typeof testObj.output === 'string'
          ? testObj.output.slice(0, 4000)
          : 'Belum ada hasil pemeriksaan syntax nginx -t',
      checkedAt:
        typeof testObj.checkedAt === 'string' ? testObj.checkedAt : new Date().toISOString(),
      mode: testObj.mode === 'system' ? 'system' : 'local',
    },
    pm2Apps,
    pm2EcosystemName:
      typeof obj.pm2EcosystemName === 'string' ? obj.pm2EcosystemName.slice(0, 64) : 'ecosystem.config.json',
    pm2EcosystemContent:
      typeof obj.pm2EcosystemContent === 'string' ? obj.pm2EcosystemContent.slice(0, 64 * 1024) : '',
    dockerContainers,
    dockerComposePaths,
    dockerComposeFiles,
    dockerContainerLogs: Object.keys(dockerContainerLogs).length > 0 ? dockerContainerLogs : undefined,
    nginxAccessTail: toLines(obj.nginxAccessTail),
    nginxErrorTail: toLines(obj.nginxErrorTail),
    pm2OutTail: toLines(obj.pm2OutTail),
    pm2ErrorTail: toLines(obj.pm2ErrorTail),
    pm2AppLogs: Object.keys(pm2AppLogs).length > 0 ? pm2AppLogs : undefined,
    updatedAt: new Date().toISOString(),
  };
}

export async function ingestRemoteNodeMetrics(
  nodeId: string,
  token: string,
  payload: Record<string, unknown>
): Promise<{
  node: ServerNodeSummary;
  commands: {
    id: string;
    targetType: RemoteCommandItem['targetType'];
    targetId: string;
    action: RemoteCommandItem['action'];
  }[];
  dockerComposePaths: string[];
  pingTarget: string;
}> {
  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId && n.mode === 'push');
  if (!node || !node.tokenHash) {
    throw new Error('Node Push tidak ditemukan atau tidak valid.');
  }

  const incomingHash = sha256Hex(token.trim());
  const tokenValid =
    (node.tokenHash && constantTimeHexEqual(incomingHash, node.tokenHash)) ||
    (node.ingestToken && token.trim() === node.ingestToken);
  if (!tokenValid) {
    throw new Error('Token autentikasi agent tidak sah.');
  }

  if (payload.commandResults) {
    applyCommandAckResults(node.id, node.name, payload.commandResults);
  }

  if (node.disabled) {
    const nodes = await listClusterNodes();
    const matched = nodes.find((n) => n.id === node.id);
    if (!matched) throw new Error('Server tidak ditemukan.');
    return {
      node: matched,
      commands: [],
      dockerComposePaths: node.composePaths ?? [],
      pingTarget: node.thresholds.pingTarget ?? '',
    };
  }

  const prevState = runtimeStates.get(node.id);
  const prevUptime = prevState?.metrics?.uptimeSeconds ?? null;
  const wasOfflineOrNew = !prevState?.lastSeenAt || Date.now() - prevState.lastSeenAt > OFFLINE_TIMEOUT_MS;

  const metrics = normalizeRemoteMetrics(node.name, payload);
  const toolsSnapshot = sanitizeToolsSnapshot(payload.toolsSnapshot);
  const listeningPorts = Array.isArray(payload.listeningPorts)
    ? sanitizeListeningPorts(payload.listeningPorts)
    : undefined;
  const activeSessions = sanitizeIncomingSessions(payload.activeSessions);
  const socketConnections =
    Array.isArray(payload.socketConnections)
      ? sanitizeIncomingSocketConnections(payload.socketConnections)
      : undefined;
  const totalSockets =
    typeof payload.totalSockets === 'number' && Number.isFinite(payload.totalSockets)
      ? Math.max(0, Math.round(payload.totalSockets))
      : undefined;
  const incomingAgentVer =
    typeof payload.agentVersion === 'string' && payload.agentVersion.trim()
      ? payload.agentVersion.trim().slice(0, 32)
      : prevState?.agentVersion && prevState.agentVersion !== 'legacy'
      ? prevState.agentVersion
      : 'legacy';

  recordNodeSample(node.id, metrics, toolsSnapshot, listeningPorts, {
    agentVersion: incomingAgentVer,
    activeSessions,
    socketConnections,
    totalSockets,
  });

  const nodeNotifEnabled = node.thresholds.notificationsEnabled !== false;

  if (Array.isArray(payload.failedSshEvents) && payload.failedSshEvents.length > 0) {
    const failedInputs = payload.failedSshEvents
      .slice(0, 150)
      .map((item) => {
        const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          ip: typeof o.ip === 'string' ? o.ip : '',
          user: typeof o.user === 'string' ? o.user : undefined,
          seedOnly: Boolean(o.seedOnly),
        };
      })
      .filter((x) => Boolean(x.ip));
    const triggers = recordFailedSshEvents(node.id, failedInputs);
    for (const trig of triggers) {
      void recordServerActivity({
        nodeId: node.id,
        nodeName: node.name,
        category: 'auth',
        action: 'ssh_bruteforce',
        description: `Terdeteksi percobaan brute-force SSH dari IP ${trig.ip} (target: ${trig.lastUser || 'unknown'}, ${trig.recentCount}x dalam 15 menit)`,
        user: trig.lastUser || 'unknown',
        sourceIp: trig.ip,
        dedupeMs: 60_000,
      });
      void dispatchSshBruteForceAlert({
        nodeId: node.id,
        nodeName: `${node.name} (${metrics.hostname})`,
        ip: trig.ip,
        recentCount: trig.recentCount,
        total24hCount: trig.total24hCount,
        lastUser: trig.lastUser,
        nodeNotificationsEnabled: nodeNotifEnabled,
      });
    }
  }

  const incomingServiceEvents = sanitizeIncomingServiceAccessEvents(payload.serviceAccessEvents);
  const effectiveServiceEvents =
    incomingServiceEvents.length > 0
      ? incomingServiceEvents
      : toolsSnapshot
      ? extractServiceAccessEventsFromToolsSnapshot(node.id, toolsSnapshot)
      : [];
  if (effectiveServiceEvents.length > 0) {
    const svcTriggers = recordServiceAccessEvents(node.id, effectiveServiceEvents);
    if (svcTriggers.length > 0) {
      processServiceAttackTriggers({
        nodeId: node.id,
        nodeName: node.name,
        hostname: metrics.hostname,
        triggers: svcTriggers,
        nodeNotificationsEnabled: nodeNotifEnabled,
      });
    }
  }

  // Detect remote boot / reboot (uptime reset or first online contact after boot)
  const rebooted = prevUptime !== null && prevUptime > 120 && metrics.uptimeSeconds < prevUptime - 60;
  const freshBoot = wasOfflineOrNew && metrics.uptimeSeconds > 0 && metrics.uptimeSeconds <= 300;
  if (rebooted || freshBoot) {
    const detailMsg = rebooted
      ? `Server remote baru restart/boot ulang (uptime ${metrics.uptimeSeconds} detik)`
      : `Server remote baru menyala (uptime ${metrics.uptimeSeconds} detik)`;
    void recordServerActivity({
      nodeId: node.id,
      nodeName: node.name,
      category: 'system',
      action: rebooted ? 'reboot' : 'startup',
      description: detailMsg,
      user: 'System',
      dedupeMs: 30_000,
    });
    void dispatchNodePowerAlert({
      nodeId: node.id,
      nodeName: node.name,
      region: node.region,
      hostname: metrics.hostname,
      eventKind: 'startup',
      detail: detailMsg,
      nodeNotificationsEnabled: nodeNotifEnabled,
    });
  }

  // Detect remote shutdown / scheduled shutdown signals from push agent
  if (payload.powerEvent === 'shutting_down' || payload.shutdownScheduled === true) {
    const shutKey = `${node.id}:${payload.shutdownScheduled ? 'sched' : 'shut'}`;
    const lastNotified = remoteShutdownNoticeMap.get(shutKey) ?? 0;
    if (Date.now() - lastNotified > 60_000) {
      remoteShutdownNoticeMap.set(shutKey, Date.now());
      const shutDetail = payload.shutdownScheduled
        ? 'Perintah shutdown/reboot terjadwal terdeteksi di server remote'
        : 'Agent server remote menerima sinyal shutdown/reboot sistem';
      void recordServerActivity({
        nodeId: node.id,
        nodeName: node.name,
        category: 'system',
        action: payload.shutdownScheduled ? 'scheduled_shutdown' : 'shutdown',
        description: shutDetail,
        user: 'System',
        dedupeMs: 30_000,
      });
      void dispatchNodePowerAlert({
        nodeId: node.id,
        nodeName: node.name,
        region: node.region,
        hostname: metrics.hostname,
        eventKind: payload.shutdownScheduled ? 'scheduled_shutdown' : 'shutdown',
        detail: shutDetail,
        nodeNotificationsEnabled: nodeNotifEnabled,
      });
    }
  }

  // Detect remote SSH / console login events sent by push agent
  if (Array.isArray(payload.loginEvents)) {
    const loginTasks: Promise<unknown>[] = [];
    for (const ev of payload.loginEvents.slice(0, 5)) {
      if (!ev || typeof ev !== 'object') continue;
      const obj = ev as Record<string, unknown>;
      const user = typeof obj.user === 'string' ? obj.user.trim().slice(0, 48) : '';
      const sourceIp = typeof obj.sourceIp === 'string' ? obj.sourceIp.trim().slice(0, 64) : '-';
      const method = typeof obj.method === 'string' ? obj.method.trim().slice(0, 48) : 'SSH / Terminal';
      const detail = typeof obj.detail === 'string' ? obj.detail.trim().slice(0, 320) : '';
      if (user && !isRemoteLoginDuplicate(node.id, user, sourceIp)) {
        void recordServerActivity({
          nodeId: node.id,
          nodeName: node.name,
          category: 'auth',
          action: 'server_login',
          description: detail || `Login ${method} sebagai "${user}" (${metrics.hostname}) dari ${sourceIp}`,
          user,
          sourceIp,
          dedupeMs: 15_000,
        });
        loginTasks.push(
          dispatchServerLoginAlert({
            nodeId: node.id,
            nodeName: `${node.name} (${metrics.hostname})`,
            username: user,
            sourceIp,
            method,
            nodeNotificationsEnabled: nodeNotifEnabled,
          }).catch((err) => {
            console.warn('[jagaku-login-alert] Gagal kirim alert login remote:', err);
          })
        );
      }
    }
    if (loginTasks.length > 0) {
      await Promise.allSettled(loginTasks);
    }
  }

  // Ingest OS-level activity changes (sudo, useradd, dpkg, shell history, /etc config edits) from push agent
  if (Array.isArray(payload.activityEvents)) {
    for (const ev of payload.activityEvents.slice(0, 25)) {
      if (!ev || typeof ev !== 'object') continue;
      const obj = ev as Record<string, unknown>;
      const rawCat = typeof obj.category === 'string' ? obj.category.trim() : 'system';
      const category: AuditLogItem['category'] = VALID_AUDIT_CATEGORIES.has(
        rawCat as AuditLogItem['category']
      )
        ? (rawCat as AuditLogItem['category'])
        : 'system';
      const action = typeof obj.action === 'string' && obj.action.trim() ? obj.action.trim().slice(0, 48) : 'os_activity';
      const description = typeof obj.description === 'string' ? obj.description.trim().slice(0, 400) : '';
      const user = typeof obj.user === 'string' && obj.user.trim() ? obj.user.trim().slice(0, 64) : 'Host OS';
      const sourceIp = typeof obj.sourceIp === 'string' && obj.sourceIp.trim() ? obj.sourceIp.trim().slice(0, 64) : undefined;
      if (description) {
        void recordServerActivity({
          nodeId: node.id,
          nodeName: node.name,
          category,
          action,
          description,
          user,
          sourceIp,
          dedupeMs: 10_000,
        });
      }
    }
  }

  const nodes = await listClusterNodes();
  await evaluateClusterAlerts(nodes);

  const queue = commandQueues.get(node.id) ?? [];
  const pendingCommands = queue
    .filter((c) => c.status === 'pending')
    .slice(0, 5)
    .reverse();

  for (const cmd of pendingCommands) {
    cmd.status = 'dispatched';
    cmd.message = 'Dikirim ke agent remote, menunggu eksekusi...';
  }

  const matched = nodes.find((n) => n.id === node.id);
  if (!matched) throw new Error('Server tidak ditemukan.');
  return {
    node: matched,
    commands: pendingCommands.map((c) => ({
      id: c.id,
      targetType: c.targetType,
      targetId: c.targetId,
      action: c.action,
    })),
    dockerComposePaths: node.composePaths ?? [],
    pingTarget: node.thresholds.pingTarget ?? '',
  };
}

export async function acknowledgeRemoteCommands(
  nodeId: string,
  token: string,
  results: unknown
): Promise<void> {
  await verifyPushNodeToken(nodeId, token);
  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  applyCommandAckResults(nodeId, node?.name ?? nodeId, results);
}

export async function verifyPushNodeToken(nodeId: string, token: string): Promise<void> {
  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId && n.mode === 'push');
  if (!node || !node.tokenHash) {
    throw new Error('Node Push tidak ditemukan atau tidak valid.');
  }
  const incomingHash = sha256Hex(token.trim());
  const tokenValid =
    (node.tokenHash && constantTimeHexEqual(incomingHash, node.tokenHash)) ||
    (node.ingestToken && token.trim() === node.ingestToken);
  if (!tokenValid) {
    throw new Error('Token autentikasi agent tidak sah.');
  }
}

export async function getNodeInfoForTerminal(nodeId: string): Promise<{
  id: string;
  name: string;
  mode: 'local' | 'push' | 'pull';
  terminalEnabled: boolean;
} | null> {
  const config = await readClusterConfig();
  if (nodeId === 'local-node') {
    return {
      id: 'local-node',
      name: config.localName,
      mode: 'local',
      terminalEnabled: config.localThresholds.terminalEnabled !== false,
    };
  }
  const found = config.remoteNodes.find((n) => n.id === nodeId);
  if (!found) return null;
  return {
    id: found.id,
    name: found.name,
    mode: found.mode,
    terminalEnabled: found.thresholds.terminalEnabled !== false,
  };
}

export async function executeNodeControlAction(
  nodeId: string,
  payload: {
    targetType: 'container' | 'service';
    targetId: string;
    action: 'start' | 'stop' | 'restart';
  },
  actor?: ClusterAuditActor
): Promise<{ command: RemoteCommandItem; node: ServerNodeSummary }> {
  const { targetType, action } = payload;
  const targetId = typeof payload.targetId === 'string' ? payload.targetId.trim() : '';

  if (targetType !== 'container' && targetType !== 'service') {
    throw new Error('Target kontrol harus berupa container atau service.');
  }
  if (action !== 'start' && action !== 'stop' && action !== 'restart') {
    throw new Error('Aksi kontrol harus start, stop, atau restart.');
  }
  if (!targetId || targetId.includes('..') || targetId.includes('/') || !SAFE_CONTROL_ID_REGEX.test(targetId)) {
    throw new Error('Nama atau ID target tidak valid.');
  }
  if (targetType === 'service' && !isValidServiceUnitName(targetId)) {
    throw new Error('Nama unit service tidak valid.');
  }
  if (targetType === 'service' && action === 'stop' && isProtectedServiceUnit(targetId)) {
    throw new Error(
      `Service kritis (${targetId}) dilindungi agar akses SSH, jaringan, atau agent server tidak terputus.`
    );
  }

  const cmdId = `cmd-${crypto.randomBytes(5).toString('hex')}`;
  const now = new Date().toISOString();

  // 1. Local Host Node
  if (nodeId === 'local-node') {
    const config = await readClusterConfig();
    try {
      const auditActor = {
        user: actor?.user,
        sourceIp: actor?.sourceIp,
        nodeId: 'local-node',
        nodeName: config.localName,
      };
      if (targetType === 'container') {
        await performContainerAction(targetId, action, auditActor);
      } else {
        await performHostServiceAction(targetId, action, auditActor);
      }
      const command: RemoteCommandItem = {
        id: cmdId,
        nodeId,
        targetType,
        targetId,
        action,
        status: 'success',
        message: `${targetType === 'container' ? 'Container' : 'Service'} ${targetId} berhasil di-${action}.`,
        createdAt: now,
        completedAt: new Date().toISOString(),
      };
      saveNodeCommand(command);
      const nodes = await listClusterNodes();
      return { command, node: nodes.find((n) => n.id === 'local-node') ?? nodes[0] };
    } catch (err) {
      const command: RemoteCommandItem = {
        id: cmdId,
        nodeId,
        targetType,
        targetId,
        action,
        status: 'error',
        message: (err as Error).message,
        createdAt: now,
        completedAt: new Date().toISOString(),
      };
      saveNodeCommand(command);
      throw err;
    }
  }

  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) {
    throw new Error('Server target tidak ditemukan.');
  }

  // 2. Pull Agent Node (direct HTTPS call to /api/agent/control with SSRF verification)
  if (node.mode === 'pull') {
    if (!node.endpointUrl) {
      throw new Error('Endpoint URL server Pull belum dikonfigurasi.');
    }
    const safeMetricsUrl = await validateSafePullUrl(node.endpointUrl);
    const controlUrl = new URL(safeMetricsUrl.toString());
    controlUrl.pathname = controlUrl.pathname.endsWith('/metrics')
      ? controlUrl.pathname.replace(/\/metrics$/, '/control')
      : '/api/agent/control';
    controlUrl.search = '';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (node.pullBearerToken) {
      headers['Authorization'] = `Bearer ${node.pullBearerToken}`;
    }

    try {
      const res = await fetch(controlUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify({ targetType, targetId, action }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        throw new Error(body.error ?? `Remote agent menolak aksi (HTTP ${res.status})`);
      }

      await pollPullNode(node);
      const command: RemoteCommandItem = {
        id: cmdId,
        nodeId,
        targetType,
        targetId,
        action,
        status: 'success',
        message:
          body.message ||
          `${targetType === 'container' ? 'Container' : 'Service'} ${targetId} berhasil di-${action} di ${node.name}.`,
        createdAt: now,
        completedAt: new Date().toISOString(),
      };
      saveNodeCommand(command);
      void recordServerActivity({
        nodeId: node.id,
        nodeName: node.name,
        category: targetType === 'container' ? 'container' : 'service',
        action,
        description: `${targetType === 'container' ? 'Container' : 'Service'} "${targetId}" berhasil di-${action} via Pull Agent`,
        user: actor?.user ?? 'Admin',
        sourceIp: actor?.sourceIp,
      });
      const nodes = await listClusterNodes();
      const updatedNode = nodes.find((n) => n.id === nodeId);
      if (!updatedNode) throw new Error('Server target tidak ditemukan.');
      return { command, node: updatedNode };
    } catch (err) {
      const command: RemoteCommandItem = {
        id: cmdId,
        nodeId,
        targetType,
        targetId,
        action,
        status: 'error',
        message: (err as Error).message,
        createdAt: now,
        completedAt: new Date().toISOString(),
      };
      saveNodeCommand(command);
      throw err;
    }
  }

  // 3. Push Agent Node (enqueue command for next 5s agent heartbeat)
  const existingPending = (commandQueues.get(node.id) ?? []).filter(
    (c) => c.status === 'pending' || c.status === 'dispatched'
  );
  if (existingPending.length >= 10) {
    throw new Error('Antrean perintah untuk server ini sedang penuh (maks 10). Tunggu sinkronisasi agent.');
  }

  const command: RemoteCommandItem = {
    id: cmdId,
    nodeId: node.id,
    targetType,
    targetId,
    action,
    status: 'pending',
    message: `Menunggu heartbeat jagaku-agent (${node.name}) untuk ${action} ${targetId}...`,
    createdAt: now,
  };
  saveNodeCommand(command);
  void recordServerActivity({
    nodeId: node.id,
    nodeName: node.name,
    category: targetType === 'container' ? 'container' : 'service',
    action,
    description: `Mengirim perintah ${action.toUpperCase()} ${targetType} "${targetId}" ke Push Agent ${node.name}`,
    user: actor?.user ?? 'Admin',
    sourceIp: actor?.sourceIp,
  });

  const nodes = await listClusterNodes();
  const updatedNode = nodes.find((n) => n.id === nodeId);
  if (!updatedNode) throw new Error('Server target tidak ditemukan.');
  return { command, node: updatedNode };
}

export async function pruneNodeDockerCache(
  nodeId: string,
  actor?: ClusterAuditActor
): Promise<{ ok: boolean; queued?: boolean; reclaimedBytes?: number; message: string }> {
  if (nodeId === 'local-node') {
    const res = await pruneDockerCacheLocal({
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
      nodeId: 'local-node',
      nodeName: 'Server Lokal',
    });
    return { ok: true, reclaimedBytes: res.reclaimedBytes, message: res.message };
  }

  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');

  if (node.mode !== 'push') {
    throw new Error('Pembersihan cache Docker jarak jauh saat ini hanya mendukung Host Lokal & Push Agent.');
  }

  const queue = commandQueues.get(node.id) ?? [];
  const already = queue.some(
    (c) =>
      c.targetType === 'docker' &&
      c.action === 'prune_cache' &&
      (c.status === 'pending' || c.status === 'dispatched')
  );
  if (!already) {
    saveNodeCommand({
      id: `cmd-${crypto.randomBytes(5).toString('hex')}`,
      nodeId: node.id,
      targetType: 'docker',
      targetId: 'system',
      action: 'prune_cache',
      status: 'pending',
      message: `Menunggu heartbeat jagaku-agent (${node.name}) untuk membersihkan cache build Docker...`,
      createdAt: new Date().toISOString(),
    });
    void recordServerActivity({
      nodeId: node.id,
      nodeName: node.name,
      category: 'container',
      action: 'prune_cache',
      description: `Mengirim perintah pembersihan cache build & dangling image Docker ke ${node.name}`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
  }

  return {
    ok: true,
    queued: true,
    message: `Perintah pembersihan cache build Docker dijadwalkan untuk ${node.name} (dijalankan dalam ±5 detik).`,
  };
}

function buildPullToolUrl(endpointUrl: string, suffixPath: string): URL {
  const url = new URL(endpointUrl);
  url.pathname = url.pathname.endsWith('/metrics')
    ? url.pathname.replace(/\/metrics$/, suffixPath)
    : `/api/agent${suffixPath}`;
  url.search = '';
  return url;
}

export async function getNodeServerTools(nodeId: string): Promise<{
  mode: 'local' | 'pull' | 'push';
  snapshot: ServerToolsSnapshot | null;
}> {
  const config = await readClusterConfig();
  if (nodeId === 'local-node') {
    const snapshot = await getLocalServerToolsSnapshot(config.localComposePaths ?? []);
    return { mode: 'local', snapshot };
  }

  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');

  if (node.mode === 'pull') {
    if (!node.endpointUrl) throw new Error('URL endpoint Pull belum dikonfigurasi.');
    const safeBase = await validateSafePullUrl(node.endpointUrl);
    const toolsUrl = buildPullToolUrl(safeBase.toString(), '/tools');
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (node.pullBearerToken) {
      headers['Authorization'] = `Bearer ${node.pullBearerToken}`;
    }
    const res = await fetch(toolsUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) {
      throw new Error(`Gagal mengambil config Nginx/PM2/Docker dari agent Pull (HTTP ${res.status})`);
    }
    const snapshot = (await res.json()) as ServerToolsSnapshot;
    const prev = runtimeStates.get(node.id);
    if (prev) {
      runtimeStates.set(node.id, { ...prev, toolsSnapshot: snapshot });
    }
    return { mode: 'pull', snapshot };
  }

  const state = runtimeStates.get(node.id);
  const baseSnap = state?.toolsSnapshot ?? null;
  const configuredComposePaths = node.composePaths ?? [];
  if (!baseSnap) {
    const metricsContainers = state?.metrics?.containers ?? [];
    if (metricsContainers.length === 0 && configuredComposePaths.length === 0) {
      return { mode: 'push', snapshot: null };
    }
    return {
      mode: 'push',
      snapshot: {
        nginxMode: 'local',
        pm2Mode: 'local',
        dockerMode: state?.metrics?.dockerMode === 'socket' ? 'cli' : 'local',
        nginxFiles: [],
        nginxTest: {
          ok: false,
          output: 'Menunggu snapshot tools dari Push Agent',
          checkedAt: new Date().toISOString(),
          mode: 'local',
        },
        pm2Apps: [],
        pm2EcosystemName: 'ecosystem.config.json',
        pm2EcosystemContent: '',
        dockerContainers: metricsContainers,
        dockerComposePaths: configuredComposePaths,
        dockerComposeFiles: [],
        updatedAt: new Date().toISOString(),
      },
    };
  }

  const mergedComposePaths = Array.from(
    new Set([...configuredComposePaths, ...(baseSnap.dockerComposePaths ?? [])])
  );
  const mergedContainers =
    (baseSnap.dockerContainers?.length ?? 0) > 0
      ? baseSnap.dockerContainers
      : state?.metrics?.containers ?? [];

  return {
    mode: 'push',
    snapshot: {
      ...baseSnap,
      dockerContainers: mergedContainers,
      dockerComposePaths: mergedComposePaths,
    },
  };
}

export async function getNodeServerLogs(
  nodeId: string,
  params: {
    source: 'nginx-access' | 'nginx-error' | 'pm2-out' | 'pm2-err' | 'docker';
    linesLimit?: number;
    query?: string;
    appName?: string;
  }
): Promise<LogViewerResponse> {
  if (nodeId === 'local-node') {
    return readServerLogs(params);
  }

  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');

  if (node.mode === 'pull') {
    if (!node.endpointUrl) throw new Error('URL endpoint Pull belum dikonfigurasi.');
    const safeBase = await validateSafePullUrl(node.endpointUrl);
    const logsUrl = buildPullToolUrl(safeBase.toString(), '/tools/logs');
    logsUrl.searchParams.set('source', params.source);
    if (params.linesLimit) logsUrl.searchParams.set('lines', String(params.linesLimit));
    if (params.query) logsUrl.searchParams.set('q', params.query);
    if (params.appName) logsUrl.searchParams.set('app', params.appName);

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (node.pullBearerToken) {
      headers['Authorization'] = `Bearer ${node.pullBearerToken}`;
    }
    const res = await fetch(logsUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) {
      throw new Error(`Gagal membaca log dari agent Pull (HTTP ${res.status})`);
    }
    return (await res.json()) as LogViewerResponse;
  }

  const state = runtimeStates.get(node.id);
  const snap = state?.toolsSnapshot;
  const appFilter = (params.appName ?? '').trim();
  let rawLines: string[] = [];
  if (params.source === 'nginx-access') {
    rawLines = snap?.nginxAccessTail ?? [];
  } else if (params.source === 'nginx-error') {
    rawLines = snap?.nginxErrorTail ?? [];
  } else if (params.source === 'docker') {
    const dockerLogsMap = snap?.dockerContainerLogs ?? {};
    if (appFilter && dockerLogsMap[appFilter]) {
      rawLines = dockerLogsMap[appFilter];
    } else if (!appFilter) {
      const firstContainer = Object.keys(dockerLogsMap)[0];
      rawLines = firstContainer ? dockerLogsMap[firstContainer] : [];
    } else {
      rawLines = [];
    }
  } else if (params.source === 'pm2-out') {
    rawLines =
      appFilter && snap?.pm2AppLogs?.[appFilter]
        ? snap.pm2AppLogs[appFilter].outTail
        : snap?.pm2OutTail ?? [];
  } else {
    rawLines =
      appFilter && snap?.pm2AppLogs?.[appFilter]
        ? snap.pm2AppLogs[appFilter].errTail
        : snap?.pm2ErrorTail ?? [];
  }

  const q = (params.query ?? '').trim().toLowerCase();
  const filtered = q ? rawLines.filter((l) => l.toLowerCase().includes(q)) : rawLines;
  const limit = Math.max(20, Math.min(500, Number(params.linesLimit) || 120));
  const stats: Record<string, number> =
    params.source === 'nginx-access'
      ? { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 }
      : { error: 0, warn: 0, notice: 0 };

  for (const line of rawLines) {
    if (params.source === 'nginx-access') {
      const m = line.match(/"\s+(\d{3})\s+/);
      if (m) {
        const code = Number(m[1]);
        if (code >= 200 && code < 300) stats['2xx']++;
        else if (code >= 300 && code < 400) stats['3xx']++;
        else if (code >= 400 && code < 500) stats['4xx']++;
        else if (code >= 500 && code < 600) stats['5xx']++;
      }
    } else {
      const low = line.toLowerCase();
      if (low.includes('error') || low.includes('emerg') || low.includes('crit')) stats.error++;
      else if (low.includes('warn')) stats.warn++;
      else stats.notice++;
    }
  }

  return {
    source: params.source,
    pathLabel: `${node.name} (${params.source}${appFilter ? ` · ${appFilter}` : ''} via Push Agent)`,
    lines: filtered.slice(-limit).reverse(),
    totalLines: filtered.length,
    stats,
  };
}

export async function executeNodeToolAction(
  nodeId: string,
  payload: {
    tool: 'nginx' | 'pm2' | 'docker';
    action:
      | 'test'
      | 'reload'
      | 'save-config'
      | 'add-dir'
      | 'remove-dir'
      | 'create-config'
      | 'start'
      | 'stop'
      | 'restart'
      | 'save-ecosystem'
      | 'add-compose-path'
      | 'remove-compose-path'
      | 'save-compose'
      | 'create-compose'
      | 'compose-up'
      | 'compose-down'
      | 'compose-restart'
      | 'compose-pull'
      | 'compose-stop';
    targetId?: string;
    content?: string;
    dirPath?: string;
    fileName?: string;
  },
  actor?: ClusterAuditActor
): Promise<{
  ok: boolean;
  message: string;
  testResult?: NginxTestResult;
  fileId?: string;
  queued?: boolean;
}> {
  const { tool, action } = payload;
  if (tool !== 'nginx' && tool !== 'pm2' && tool !== 'docker') {
    throw new Error('Tool harus berupa nginx, pm2, atau docker.');
  }

  if (nodeId === 'local-node') {
    const config = await readClusterConfig();
    const localNodeName = config.localName;
    if (tool === 'nginx') {
      if (action === 'test') {
        const testResult = await runNginxConfigTest();
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'nginx',
          action: 'nginx_test',
          description: `Uji konfigurasi Nginx (nginx -t): ${testResult.ok ? 'Valid' : 'Error'}`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: testResult.ok, message: testResult.output, testResult };
      }
      if (action === 'reload') {
        const testResult = await reloadNginxService();
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'nginx',
          action: 'nginx_reload',
          description: 'Reload layanan Nginx di host lokal',
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: true, message: 'Nginx berhasil di-reload setelah lolos cek config.', testResult };
      }
      if (action === 'save-config') {
        if (!payload.targetId || typeof payload.content !== 'string') {
          throw new Error('ID file config dan konten wajib diisi.');
        }
        const res = await saveNginxConfigFile(payload.targetId, payload.content);
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'nginx',
          action: 'nginx_save',
          description: `Menyimpan config Nginx "${payload.targetId}" (${res.testResult.ok ? 'syntax OK' : 'syntax warning'})`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return {
          ok: res.testResult.ok,
          message: res.testResult.ok
            ? 'Config Nginx tersimpan dan lolos cek syntax.'
            : 'Config tersimpan, namun terdeteksi error syntax saat cek config!',
          testResult: res.testResult,
        };
      }
      if (action === 'add-dir') {
        const dir = payload.dirPath || payload.targetId || '';
        const out = await addCustomNginxDir(dir);
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'nginx',
          action: 'nginx_add_dir',
          description: `Menambahkan direktori pemindaian Nginx: "${dir}"`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return {
          ok: true,
          message: `Direktori Nginx ditambahkan (${out.customDirs.length} folder kustom aktif).`,
        };
      }
      if (action === 'remove-dir') {
        const dir = payload.dirPath || payload.targetId || '';
        await removeCustomNginxDir(dir);
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'nginx',
          action: 'nginx_remove_dir',
          description: `Menghapus direktori kustom Nginx: "${dir}"`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: true, message: `Direktori kustom "${dir}" dihapus dari pemindaian.` };
      }
      if (action === 'create-config') {
        if (!payload.dirPath || !payload.fileName) {
          throw new Error('Direktori dan nama file konfigurasi wajib diisi.');
        }
        const created = await createNginxConfigFile(
          payload.dirPath,
          payload.fileName,
          payload.content
        );
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'nginx',
          action: 'nginx_create',
          description: `Membuat berkas config Nginx baru "${payload.fileName}" di ${payload.dirPath}`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return {
          ok: created.testResult.ok,
          message: `Berkas ${payload.fileName} dibuat di ${payload.dirPath}.`,
          testResult: created.testResult,
          fileId: created.fileId,
        };
      }
      throw new Error('Aksi Nginx tidak valid.');
    }

    if (tool === 'docker') {
      const localPaths = config.localComposePaths ?? [];
      if (action === 'add-compose-path') {
        const rawPath = payload.dirPath || payload.targetId || '';
        const norm = normalizeComposePath(rawPath);
        if (!isAllowedComposePath(norm)) {
          throw new Error('Lokasi Docker Compose ditolak demi keamanan sistem.');
        }
        await addLocalComposePath(norm);
        if (!localPaths.includes(norm)) {
          config.localComposePaths = [...localPaths, norm].slice(0, 30);
          await persistClusterConfig(config);
        }
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'config',
          action: 'compose_add_path',
          description: `Menambahkan lokasi Docker Compose "${norm}" pada ${localNodeName}`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return {
          ok: true,
          message: `Lokasi Docker Compose "${norm}" berhasil didaftarkan.`,
        };
      }
      if (action === 'remove-compose-path') {
        const rawPath = payload.dirPath || payload.targetId || '';
        const norm = normalizeComposePath(rawPath);
        await removeLocalComposePath(norm);
        config.localComposePaths = localPaths.filter((p) => p !== norm);
        await persistClusterConfig(config);
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'config',
          action: 'compose_remove_path',
          description: `Menghapus lokasi Docker Compose "${norm}" dari ${localNodeName}`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: true, message: `Lokasi Docker Compose "${norm}" dihapus.` };
      }
      if (action === 'create-compose') {
        const rawPath = payload.dirPath || payload.targetId || '';
        const created = await createDockerComposeFile(rawPath, payload.content);
        await addLocalComposePath(created.filePath);
        if (!(config.localComposePaths ?? []).includes(created.filePath)) {
          config.localComposePaths = [...(config.localComposePaths ?? []), created.filePath].slice(0, 30);
          await persistClusterConfig(config);
        }
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'config',
          action: 'compose_create',
          description: `Membuat berkas Docker Compose "${created.filePath}"`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: created.ok, message: created.message, fileId: created.filePath };
      }
      if (action === 'save-compose') {
        if (!payload.targetId || typeof payload.content !== 'string') {
          throw new Error('Lokasi file Docker Compose dan konten wajib diisi.');
        }
        const saved = await saveDockerComposeFile(payload.targetId, payload.content, localPaths);
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'config',
          action: 'compose_save',
          description: `Menyimpan config Docker Compose "${payload.targetId}"`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: saved.ok, message: saved.message };
      }
      if (
        action === 'compose-up' ||
        action === 'compose-down' ||
        action === 'compose-restart' ||
        action === 'compose-pull' ||
        action === 'compose-stop'
      ) {
        const filePath = payload.targetId || payload.dirPath || '';
        const composeAct = action.replace('compose-', '') as 'up' | 'down' | 'restart' | 'pull' | 'stop';
        const out = await performDockerComposeAction(filePath, composeAct, localPaths);
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: localNodeName,
          category: 'container',
          action: `compose_${composeAct}`,
          description: `Menjalankan Docker Compose ${composeAct.toUpperCase()} pada "${filePath}"`,
          user: actor?.user ?? 'Admin',
          sourceIp: actor?.sourceIp,
        });
        return { ok: out.ok, message: out.message };
      }
      if (action === 'start' || action === 'stop' || action === 'restart') {
        const target = (payload.targetId ?? '').trim();
        if (!isValidDockerTarget(target)) {
          throw new Error('Nama atau ID container Docker tidak valid.');
        }
        const updated = await performContainerAction(target, action, {
          user: actor?.user,
          sourceIp: actor?.sourceIp,
          nodeId: 'local-node',
          nodeName: localNodeName,
        });
        return {
          ok: true,
          message: `Container "${updated.name}" berhasil di-${action} (status: ${updated.status}).`,
        };
      }
      throw new Error('Aksi Docker tidak valid.');
    }

    if (action === 'save-ecosystem') {
      if (typeof payload.content !== 'string') {
        throw new Error('Isi ecosystem config wajib diisi.');
      }
      const res = await savePm2EcosystemConfig(payload.content);
      void recordServerActivity({
        nodeId: 'local-node',
        nodeName: localNodeName,
        category: 'pm2',
        action: 'pm2_ecosystem_save',
        description: 'Menyimpan konfigurasi PM2 ecosystem.config',
        user: actor?.user ?? 'Admin',
        sourceIp: actor?.sourceIp,
      });
      return { ok: res.ok, message: res.message };
    }

    if (!payload.targetId || !isValidPm2Target(payload.targetId)) {
      throw new Error('Nama proses PM2 tidak valid.');
    }
    if (action !== 'start' && action !== 'stop' && action !== 'restart' && action !== 'reload') {
      throw new Error('Aksi PM2 tidak valid.');
    }
    const updated = await performPm2Action(payload.targetId, action);
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: localNodeName,
      category: 'pm2',
      action: `pm2_${action}`,
      description: `Aplikasi PM2 "${updated.name}" di-${action} (status: ${updated.status})`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
    return {
      ok: true,
      message: `PM2 app "${updated.name}" berhasil di-${action} (status: ${updated.status}).`,
    };
  }

  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');

  // Hub-persisted per-server Compose path setup (works immediately for both Pull & Push nodes!)
  if (tool === 'docker' && (action === 'add-compose-path' || action === 'remove-compose-path')) {
    const rawPath = payload.dirPath || payload.targetId || '';
    const norm = normalizeComposePath(rawPath);
    if (action === 'add-compose-path' && !isAllowedComposePath(norm)) {
      throw new Error('Lokasi Docker Compose ditolak demi keamanan sistem.');
    }

    if (node.mode === 'pull' && node.endpointUrl) {
      const safeBase = await validateSafePullUrl(node.endpointUrl);
      const actionUrl = buildPullToolUrl(safeBase.toString(), '/tools/action');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (node.pullBearerToken) headers['Authorization'] = `Bearer ${node.pullBearerToken}`;
      await fetch(actionUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      }).catch(() => null);
    }

    const cur = node.composePaths ?? [];
    node.composePaths =
      action === 'add-compose-path'
        ? Array.from(new Set([...cur, norm])).slice(0, 30)
        : cur.filter((p) => p !== norm);
    await persistClusterConfig(config);

    void recordServerActivity({
      nodeId: node.id,
      nodeName: node.name,
      category: 'config',
      action: action === 'add-compose-path' ? 'compose_add_path' : 'compose_remove_path',
      description: `${action === 'add-compose-path' ? 'Menambahkan' : 'Menghapus'} lokasi Docker Compose "${norm}" untuk ${node.name}`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });

    return {
      ok: true,
      message:
        action === 'add-compose-path'
          ? `Lokasi Docker Compose "${norm}" ditambahkan untuk ${node.name}. ${
              node.mode === 'push' ? 'Push Agent akan memindai lokasi ini pada heartbeat berikutnya.' : ''
            }`.trim()
          : `Lokasi Docker Compose "${norm}" dihapus dari ${node.name}.`,
    };
  }

  if (node.mode === 'pull') {
    if (!node.endpointUrl) throw new Error('URL endpoint Pull belum dikonfigurasi.');
    const safeBase = await validateSafePullUrl(node.endpointUrl);
    const actionUrl = buildPullToolUrl(safeBase.toString(), '/tools/action');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (node.pullBearerToken) {
      headers['Authorization'] = `Bearer ${node.pullBearerToken}`;
    }
    const res = await fetch(actionUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      testResult?: NginxTestResult;
      fileId?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(body.error ?? `Agent Pull menolak aksi (HTTP ${res.status})`);
    }
    void recordServerActivity({
      nodeId: node.id,
      nodeName: node.name,
      category: tool === 'docker' ? 'container' : tool,
      action: `${tool}_${action}`,
      description: `Menjalankan ${tool.toUpperCase()} ${action}${payload.targetId ? ` (${payload.targetId})` : ''} di ${node.name}: ${body.message || 'selesai'}`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
    return {
      ok: body.ok !== false,
      message: body.message || 'Aksi berhasil dijalankan pada server remote.',
      testResult: body.testResult,
      fileId: body.fileId,
    };
  }

  // Push mode: reject direct file edits, queue runtime actions
  if (
    action === 'save-config' ||
    action === 'save-ecosystem' ||
    action === 'add-dir' ||
    action === 'remove-dir' ||
    action === 'create-config' ||
    action === 'save-compose' ||
    action === 'create-compose'
  ) {
    throw new Error(
      'Pengaturan edit isi file langsung tersedia untuk Host Lokal dan node Pull HTTPS. Untuk node Push, Anda dapat mendaftarkan lokasi Compose manual lalu menjalankan Compose Up/Restart/Pull/Down.'
    );
  }

  const cmdId = `cmd-${crypto.randomBytes(5).toString('hex')}`;
  let targetType: RemoteCommandItem['targetType'] = tool;
  let cmdAction: RemoteCommandItem['action'] = action as RemoteCommandItem['action'];
  let targetId = tool === 'nginx' ? 'nginx' : (payload.targetId ?? payload.dirPath ?? '').trim();

  if (tool === 'pm2' && !isValidPm2Target(targetId)) {
    throw new Error('Nama proses PM2 tidak valid.');
  }
  if (tool === 'nginx' && !isValidSafeConfigName(targetId)) {
    throw new Error('Target Nginx tidak valid.');
  }
  if (tool === 'docker') {
    if (
      action === 'compose-up' ||
      action === 'compose-down' ||
      action === 'compose-restart' ||
      action === 'compose-pull' ||
      action === 'compose-stop'
    ) {
      const norm = normalizeComposePath(targetId);
      if (!isAllowedComposePath(norm) || (!norm.endsWith('.yml') && !norm.endsWith('.yaml'))) {
        throw new Error('Lokasi file Docker Compose (.yml/.yaml) tidak valid.');
      }
      targetType = 'compose';
      targetId = norm;
      cmdAction = action.replace('compose-', '') as RemoteCommandItem['action'];
    } else if (action === 'start' || action === 'stop' || action === 'restart') {
      if (!isValidDockerTarget(targetId)) {
        throw new Error('Nama atau ID container Docker tidak valid.');
      }
      targetType = 'container';
      cmdAction = action;
    } else {
      throw new Error('Aksi Docker tidak valid.');
    }
  }

  const command: RemoteCommandItem = {
    id: cmdId,
    nodeId: node.id,
    targetType,
    targetId,
    action: cmdAction,
    status: 'pending',
    message: `Menunggu heartbeat jagaku-agent (${node.name}) untuk ${targetType} ${cmdAction}...`,
    createdAt: new Date().toISOString(),
  };
  saveNodeCommand(command);
  void recordServerActivity({
    nodeId: node.id,
    nodeName: node.name,
    category: tool === 'docker' || targetType === 'container' || targetType === 'compose' ? 'container' : tool,
    action: `${targetType}_${cmdAction}`,
    description: `Mengirim perintah ${targetType.toUpperCase()} ${cmdAction}${targetId && targetId !== 'nginx' ? ` (${targetId})` : ''} ke Push Agent ${node.name}`,
    user: actor?.user ?? 'Admin',
    sourceIp: actor?.sourceIp,
  });
  return {
    ok: true,
    queued: true,
    message: command.message || 'Perintah dimasukkan ke antrean agent.',
  };
}

export async function getNodeSystemUpdates(
  nodeId: string,
  refresh = false
): Promise<{
  mode: 'local' | 'push' | 'pull';
  updates: SystemUpdateInfo | null;
  queued?: boolean;
  message?: string;
}> {
  if (nodeId === 'local-node') {
    const updates = await checkSystemUpdates();
    return { mode: 'local', updates };
  }

  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');

  const state = runtimeStates.get(node.id);
  const existing = state?.metrics?.systemUpdates ?? null;

  if (node.mode === 'pull') {
    return {
      mode: 'pull',
      updates: existing,
      message: 'Pemeriksaan update otomatis penuh tersedia untuk Node Utama dan Push Agent.',
    };
  }

  let queued = false;
  if (refresh) {
    const queue = commandQueues.get(node.id) ?? [];
    const alreadyQueued = queue.some(
      (c) =>
        c.targetType === 'system' &&
        c.action === 'check_updates' &&
        (c.status === 'pending' || c.status === 'dispatched')
    );
    if (!alreadyQueued) {
      saveNodeCommand({
        id: `cmd-${crypto.randomBytes(5).toString('hex')}`,
        nodeId: node.id,
        targetType: 'system',
        targetId: 'system-updates',
        action: 'check_updates',
        status: 'pending',
        message: `Menunggu heartbeat jagaku-agent (${node.name}) untuk cek update OS...`,
        createdAt: new Date().toISOString(),
      });
    }
    queued = true;
  }

  return {
    mode: 'push',
    updates: existing,
    queued,
    message: queued
      ? `Permintaan cek update dikirim ke ${node.name}. Hasil muncul dalam 5-10 detik.`
      : undefined,
  };
}

export async function triggerNodeSystemUpgrade(
  nodeId: string,
  actor?: ClusterAuditActor
): Promise<{
  ok: boolean;
  queued?: boolean;
  output: string;
}> {
  if (nodeId === 'local-node') {
    const config = await readClusterConfig();
    const res = await performSystemUpgrade();
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: config.localName,
      category: 'system',
      action: 'system_upgrade',
      description: `Menjalankan upgrade sistem/paket OS pada ${config.localName}: ${res.ok ? 'Selesai' : 'Gagal'}`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
    return res;
  }

  const config = await readClusterConfig();
  const node = config.remoteNodes.find((n) => n.id === nodeId);
  if (!node) throw new Error('Server tidak ditemukan.');
  if (node.mode !== 'push') {
    throw new Error('Upgrade sistem jarak jauh hanya didukung untuk Node Utama dan Push Agent.');
  }

  const queue = commandQueues.get(node.id) ?? [];
  const alreadyRunning = queue.some(
    (c) =>
      c.targetType === 'system' &&
      c.action === 'upgrade' &&
      (c.status === 'pending' || c.status === 'dispatched')
  );
  if (alreadyRunning) {
    return {
      ok: true,
      queued: true,
      output: `Proses upgrade sistem pada ${node.name} sudah ada di antrean dan sedang diproses.`,
    };
  }

  saveNodeCommand({
    id: `cmd-${crypto.randomBytes(5).toString('hex')}`,
    nodeId: node.id,
    targetType: 'system',
    targetId: 'system-updates',
    action: 'upgrade',
    status: 'pending',
    message: `Mengantrekan upgrade paket OS di ${node.name}...`,
    createdAt: new Date().toISOString(),
  });
  void recordServerActivity({
    nodeId: node.id,
    nodeName: node.name,
    category: 'system',
    action: 'system_upgrade',
    description: `Mengirim perintah upgrade paket OS ke Push Agent ${node.name}`,
    user: actor?.user ?? 'Admin',
    sourceIp: actor?.sourceIp,
  });

  return {
    ok: true,
    queued: true,
    output: `Perintah upgrade OS & library dimasukkan ke antrean ${node.name}. Pantau hasil eksekusi di panel Log Aksi di bawah.`,
  };
}

export function verifyAgentPullToken(authHeader?: string, customHeader?: string): boolean {
  const configured = (process.env.JAGAKU_AGENT_TOKEN || '').trim();
  if (!configured) return false;
  let provided = '';
  if (authHeader && authHeader.startsWith('Bearer ')) {
    provided = authHeader.slice(7).trim();
  } else if (customHeader) {
    provided = customHeader.trim();
  }
  if (!provided) return false;
  return constantTimeHexEqual(sha256Hex(provided), sha256Hex(configured));
}

const remoteShutdownNoticeMap = new Map<string, number>();
let lastScheduledShutdownToken = '';
let localShutdownSent = false;

async function checkLocalScheduledShutdown(
  localName: string,
  localRegion: string,
  nodeNotificationsEnabled: boolean
): Promise<void> {
  try {
    const raw = await fs.readFile('/run/systemd/shutdown/scheduled', 'utf8');
    const usecMatch = raw.match(/USEC=(\d+)/);
    const modeMatch = raw.match(/MODE=([a-zA-Z0-9_-]+)/);
    const token = usecMatch ? usecMatch[1] : raw.trim().slice(0, 64);
    if (!token || token === lastScheduledShutdownToken) return;
    lastScheduledShutdownToken = token;
    const mode = modeMatch ? modeMatch[1] : 'poweroff';
    const detail = `Sistem menjadwalkan ${mode} melalui systemd shutdown`;
    void recordServerActivity({
      nodeId: 'local-node',
      nodeName: localName,
      category: 'system',
      action: 'scheduled_shutdown',
      description: detail,
      user: 'System',
      dedupeMs: 30_000,
    });
    await dispatchNodePowerAlert({
      nodeId: 'local-node',
      nodeName: localName,
      region: localRegion,
      hostname: os.hostname(),
      eventKind: 'scheduled_shutdown',
      detail,
      nodeNotificationsEnabled,
    });
  } catch {
    lastScheduledShutdownToken = '';
  }
}

export async function notifyLocalServerShutdown(signalName: string): Promise<void> {
  if (localShutdownSent) return;
  localShutdownSent = true;
  try {
    const config = await readClusterConfig();
    const detail = `Server/proses menerima sinyal berhenti (${signalName}) dan akan dimatikan`;
    await recordServerActivity({
      nodeId: 'local-node',
      nodeName: config.localName,
      category: 'system',
      action: 'shutdown',
      description: detail,
      user: 'System',
    });
    await dispatchNodePowerAlert({
      nodeId: 'local-node',
      nodeName: config.localName,
      region: config.localRegion,
      hostname: os.hostname(),
      eventKind: 'shutdown',
      detail,
      nodeNotificationsEnabled: config.localThresholds.notificationsEnabled !== false,
    });
    await flushTrafficStore();
  } catch {
    // ignore shutdown notification error
  }
}

export function startClusterMonitor(): void {
  void initTrafficStore();
  void initLocalLoginMonitor();

  setTimeout(() => {
    void (async () => {
      try {
        const config = await readClusterConfig();
        const upSec = Math.floor(os.uptime());
        const detail =
          upSec < 300
            ? `Server baru dinyalakan / boot (uptime ${upSec} detik)`
            : `Server & monitor jagAku aktif kembali (uptime host ${Math.floor(upSec / 60)} menit)`;
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: config.localName,
          category: 'system',
          action: upSec < 300 ? 'startup' : 'monitor_start',
          description: detail,
          user: 'System',
          dedupeMs: 30_000,
        });
        await dispatchNodePowerAlert({
          nodeId: 'local-node',
          nodeName: config.localName,
          region: config.localRegion,
          hostname: os.hostname(),
          eventKind: 'startup',
          detail,
          nodeNotificationsEnabled: config.localThresholds.notificationsEnabled !== false,
        });
      } catch {
        // ignore startup alert failure
      }
    })();
  }, 3000).unref();

  let tickInFlight = false;
  let lastLoginPollAt = 0;
  let lastActivityPollAt = 0;
  const LOGIN_POLL_INTERVAL_MS = 10_000;
  const ACTIVITY_POLL_INTERVAL_MS = 20_000;

  const tick = async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      const now = Date.now();
      const config = await readClusterConfig();
      const localNotifEnabled =
        !config.localDisabled && config.localThresholds.notificationsEnabled !== false;
      const pullNodes = config.remoteNodes.filter((n) => n.mode === 'pull' && !n.disabled);
      if (pullNodes.length > 0) {
        await Promise.allSettled(pullNodes.map((n) => pollPullNode(n)));
      }
      await checkLocalScheduledShutdown(config.localName, config.localRegion, localNotifEnabled);

      const shouldPollLogins = now - lastLoginPollAt >= LOGIN_POLL_INTERVAL_MS;
      const shouldPollActivity = now - lastActivityPollAt >= ACTIVITY_POLL_INTERVAL_MS;
      if (shouldPollLogins) lastLoginPollAt = now;
      if (shouldPollActivity) lastActivityPollAt = now;

      const [localLogins, localActivities] = await Promise.all([
        shouldPollLogins ? pollLocalLoginEvents().catch(() => []) : Promise.resolve([]),
        shouldPollActivity ? pollLocalActivityEvents().catch(() => []) : Promise.resolve([]),
      ]);

      const localFailedSsh = drainLocalFailedSshEvents();
      if (localFailedSsh.length > 0) {
        const triggers = recordFailedSshEvents('local-node', localFailedSsh);
        for (const trig of triggers) {
          void recordServerActivity({
            nodeId: 'local-node',
            nodeName: config.localName,
            category: 'auth',
            action: 'ssh_bruteforce',
            description: `Terdeteksi percobaan brute-force SSH dari IP ${trig.ip} (target: ${trig.lastUser || 'unknown'}, ${trig.recentCount}x dalam 15 menit)`,
            user: trig.lastUser || 'unknown',
            sourceIp: trig.ip,
            dedupeMs: 60_000,
          });
          await dispatchSshBruteForceAlert({
            nodeId: 'local-node',
            nodeName: `${config.localName} (${os.hostname()})`,
            ip: trig.ip,
            recentCount: trig.recentCount,
            total24hCount: trig.total24hCount,
            lastUser: trig.lastUser,
            nodeNotificationsEnabled: localNotifEnabled,
          });
        }
      }

      const localServiceEvents = await pollLocalServiceAccessEvents().catch(() => []);
      if (localServiceEvents.length > 0) {
        const svcTriggers = recordServiceAccessEvents('local-node', localServiceEvents);
        if (svcTriggers.length > 0) {
          processServiceAttackTriggers({
            nodeId: 'local-node',
            nodeName: config.localName,
            hostname: os.hostname(),
            triggers: svcTriggers,
            nodeNotificationsEnabled: localNotifEnabled,
          });
        }
      }

      for (const ev of localLogins) {
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: config.localName,
          category: 'auth',
          action: 'server_login',
          description: ev.detail || `Login ${ev.method} sebagai "${ev.user}" (${os.hostname()}) dari ${ev.sourceIp}`,
          user: ev.user,
          sourceIp: ev.sourceIp,
          timestamp: ev.timestamp,
          dedupeMs: 15_000,
        });
        await dispatchServerLoginAlert({
          nodeId: 'local-node',
          nodeName: `${config.localName} (${os.hostname()})`,
          username: ev.user,
          sourceIp: ev.sourceIp,
          method: ev.method,
          nodeNotificationsEnabled: localNotifEnabled,
        });
      }

      // Flush one-time historical auth seeds if available
      const authSeeds = drainPendingAuthAuditSeeds();
      for (const seed of authSeeds) {
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: config.localName,
          category: seed.category,
          action: seed.action,
          description: seed.description,
          user: seed.user,
          sourceIp: seed.sourceIp,
          timestamp: seed.timestamp,
        });
      }

      for (const act of localActivities) {
        void recordServerActivity({
          nodeId: 'local-node',
          nodeName: config.localName,
          category: act.category,
          action: act.action,
          description: act.description,
          user: act.user,
          sourceIp: act.sourceIp,
          dedupeMs: 10_000,
        });
      }

      const nodes = await listClusterNodes();
      await evaluateClusterAlerts(nodes);

      // Evaluate Network & Socket Defense watchdogs + Process Integrity watchdogs (lightweight, every 20s)
      if (shouldPollActivity) {
        const activeNodes = nodes.filter((n) => !n.disabled && n.status !== 'disabled');
        void evaluateClusterDefenseWatchdogs(activeNodes).catch(() => undefined);
      }
    } catch {
      // ignore transient monitor cycle error
    } finally {
      tickInFlight = false;
    }
  };

  setTimeout(() => {
    void tick();
  }, 2500).unref();

  const timer = setInterval(() => {
    void tick();
  }, 5000);
  timer.unref();
}

const AUTH_AUDIT_ACTIONS = new Set([
  'server_login',
  'ssh_bruteforce',
  'ssh_failed',
  'sudo_command',
  'useradd',
  'usermod',
  'userdel',
  'groupadd',
  'groupdel',
  'passwd',
  'chpasswd',
]);

async function collectClusterSocketCollections(
  nodes: ServerNodeSummary[]
): Promise<{
  collections: NodeSocketCollectionInput[];
  totalByNode: Map<string, number>;
}> {
  const localSockData = await readLocalSocketConnectionsCached().catch(() => ({
    totalSockets: 0,
    sockets: [] as RawSocketEntry[],
  }));

  const collections: NodeSocketCollectionInput[] = [];
  const totalByNode = new Map<string, number>();

  for (const node of nodes) {
    if (node.isLocal) {
      collections.push({
        nodeId: node.id,
        nodeName: node.name,
        isHub: true,
        sockets: localSockData.sockets,
      });
      totalByNode.set(node.id, localSockData.totalSockets);
    } else {
      const state = runtimeStates.get(node.id);
      const remoteSocks = state?.socketConnections ?? [];
      const fallbackPortSocks: RawSocketEntry[] =
        remoteSocks.length === 0 && state?.listeningPorts
          ? state.listeningPorts.map((p) => ({
              proto: p.protocol === 'udp' ? 'UDP' : 'TCP',
              state: p.protocol === 'udp' ? 'UNCONN' : 'LISTEN',
              localAddress: `${p.address}:${p.port}`,
              remoteAddress: p.address.includes(':') ? ':::*' : '0.0.0.0:*',
              remoteIp: '',
              process: p.process || '-',
            }))
          : remoteSocks;
      const total =
        typeof state?.totalSockets === 'number'
          ? state.totalSockets
          : fallbackPortSocks.length;
      collections.push({
        nodeId: node.id,
        nodeName: node.name,
        isHub: false,
        sockets: fallbackPortSocks,
      });
      totalByNode.set(node.id, total);
    }
  }

  return { collections, totalByNode };
}

async function evaluateClusterDefenseWatchdogs(nodes: ServerNodeSummary[]): Promise<void> {
  const [watchlist, processWatches, sockInfo] = await Promise.all([
    readIpWatchlist().catch(() => []),
    readProcessWatches().catch(() => []),
    collectClusterSocketCollections(nodes),
  ]);

  if (watchlist.length > 0 || sockInfo.collections.length > 0) {
    const findings = analyzeClusterSocketFindings(sockInfo.collections, watchlist);
    for (const hit of findings.watchlistHits) {
      const node = nodes.find((n) => n.id === hit.nodeId);
      if (!node) continue;
      void dispatchNetworkDefenseAlert({
        kind: 'watchlist',
        nodeId: node.id,
        nodeName: node.name,
        ip: hit.ip,
        connections: hit.connections,
        totalSockets: sockInfo.totalByNode.get(node.id) ?? 0,
        rxKbps: node.metrics?.network.rxRateKbps ?? 0,
        txKbps: node.metrics?.network.txRateKbps ?? 0,
        nodeNotificationsEnabled: node.thresholds.notificationsEnabled !== false,
      });
    }
    for (const hv of findings.highVolumeIps) {
      const node = nodes.find((n) => n.id === hv.nodeId);
      if (!node) continue;
      void dispatchNetworkDefenseAlert({
        kind: 'high_volume',
        nodeId: node.id,
        nodeName: node.name,
        ip: hv.ip,
        connections: hv.connections,
        totalSockets: sockInfo.totalByNode.get(node.id) ?? 0,
        rxKbps: node.metrics?.network.rxRateKbps ?? 0,
        txKbps: node.metrics?.network.txRateKbps ?? 0,
        nodeNotificationsEnabled: node.thresholds.notificationsEnabled !== false,
      });
    }
  }

  if (processWatches.length > 0) {
    const statuses = evaluateProcessWatchStatuses(nodes, processWatches);
    for (const st of statuses) {
      if (st.healthy) continue;
      const node = nodes.find((n) => n.id === st.nodeId);
      if (!node || node.status === 'offline') continue;
      void dispatchProcessWatchAlert({
        ruleId: st.ruleId,
        label: st.label,
        pattern: st.pattern,
        nodeId: node.id,
        nodeName: node.name,
        detail: st.detail,
        nodeNotificationsEnabled: node.thresholds.notificationsEnabled !== false,
      });
    }
  }
}

export async function getAuthAuditSnapshot(nodeId?: string): Promise<AuthAuditResponse> {
  const [nodes, localSessions, allLogs] = await Promise.all([
    listClusterNodes(),
    getLocalActiveWhoSessions().catch(() => []),
    readAuditLogs({ limit: 500 }),
  ]);

  const sessions: ActiveTerminalSession[] = [];
  const nodeSummaries: AuthAuditNodeSummary[] = [];

  for (const node of nodes) {
    const rawList = node.isLocal
      ? localSessions
      : runtimeStates.get(node.id)?.activeSessions ?? [];
    nodeSummaries.push({
      id: node.id,
      name: node.name,
      isHub: node.isLocal,
      online: node.status !== 'offline' && node.status !== 'disabled',
      sessionCount: rawList.length,
    });
    if (nodeId && nodeId !== 'all' && node.id !== nodeId) continue;
    for (const s of rawList) {
      sessions.push({
        nodeId: node.id,
        nodeName: node.name,
        isHub: node.isLocal,
        user: s.user,
        tty: s.tty,
        sourceIp: s.sourceIp,
        loginTime: s.loginTime,
      });
    }
  }

  const timeline = allLogs
    .filter((item) => {
      if (nodeId && nodeId !== 'all' && item.nodeId !== nodeId) return false;
      return AUTH_AUDIT_ACTIONS.has(item.action);
    })
    .slice(0, 120);

  return {
    sessions,
    timeline,
    nodes: nodeSummaries,
    checkedAt: new Date().toISOString(),
  };
}

export async function getNetworkDefenseSnapshot(
  nodeId?: string
): Promise<NetworkDefenseResponse> {
  const [nodes, watchlist] = await Promise.all([
    listClusterNodes(),
    readIpWatchlist(),
  ]);
  const { collections, totalByNode } = await collectClusterSocketCollections(nodes);

  const nodeSummaries: NetworkDefenseNodeSummary[] = nodes.map((node) => ({
    id: node.id,
    name: node.name,
    isHub: node.isLocal,
    online: node.status !== 'offline' && node.status !== 'disabled',
    socketCount: totalByNode.get(node.id) ?? 0,
    rxRateKbps: node.metrics?.network.rxRateKbps ?? 0,
    txRateKbps: node.metrics?.network.txRateKbps ?? 0,
  }));

  const scopedCollections =
    nodeId && nodeId !== 'all'
      ? collections.filter((c) => c.nodeId === nodeId)
      : collections;

  const findings = analyzeClusterSocketFindings(scopedCollections, watchlist);
  const sockets = flattenSocketConnections(collections, nodeId, 160);

  const scopedSummaries =
    nodeId && nodeId !== 'all'
      ? nodeSummaries.filter((n) => n.id === nodeId)
      : nodeSummaries;

  const totalSockets = scopedSummaries.reduce((sum, n) => sum + n.socketCount, 0);
  const totalRxKbps = Number(
    scopedSummaries.reduce((sum, n) => sum + n.rxRateKbps, 0).toFixed(2)
  );
  const totalTxKbps = Number(
    scopedSummaries.reduce((sum, n) => sum + n.txRateKbps, 0).toFixed(2)
  );

  return {
    totalSockets,
    totalRxKbps,
    totalTxKbps,
    watchlist,
    highVolumeIps: findings.highVolumeIps,
    sockets,
    nodes: nodeSummaries,
    checkedAt: new Date().toISOString(),
  };
}

export async function getProcessDefenseSnapshot(
  nodeId?: string
): Promise<ProcessDefenseResponse> {
  const [nodes, watches] = await Promise.all([
    listClusterNodes(),
    readProcessWatches(),
  ]);
  const data = buildProcessDefenseData(nodes, watches, nodeId);
  return {
    nodes: data.nodeSummaries,
    watches,
    watchStatuses: data.watchStatuses,
    topCpu: data.topCpu,
    topMemory: data.topMemory,
    checkedAt: new Date().toISOString(),
  };
}

