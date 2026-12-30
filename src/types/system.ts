export interface CpuCoreMetric {
  core: number;
  model: string;
  speedMhz: number;
  usagePercent: number;
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  family: string;
  mac: string;
  rxBytes: number;
  txBytes: number;
  rxRateKbps: number;
  txRateKbps: number;
}

export interface DailyTrafficBucket {
  date: string; // YYYY-MM-DD
  rxBytes: number;
  txBytes: number;
}

export interface MonthlyTrafficBucket {
  month: string; // YYYY-MM
  rxBytes: number;
  txBytes: number;
}

export interface NetworkTrafficQuota {
  todayRxBytes: number;
  todayTxBytes: number;
  yesterdayRxBytes?: number;
  yesterdayTxBytes?: number;
  monthRxBytes: number;
  monthTxBytes: number;
  prevMonthRxBytes?: number;
  prevMonthTxBytes?: number;
  dailyHistory?: DailyTrafficBucket[];
  monthlyHistory?: MonthlyTrafficBucket[];
  trackingSince?: string;
  monthlyQuotaGb?: number;
}

export interface PingProbeItem {
  label: string;
  target: string;
  avgMs: number | null;
  minMs?: number | null;
  maxMs?: number | null;
  jitterMs?: number | null;
  packetLossPercent: number;
  status: 'ok' | 'high' | 'loss' | 'down';
  method?: 'icmp' | 'tcp';
}

export interface NetworkPingInfo {
  target: string;
  avgMs: number | null;
  minMs?: number | null;
  maxMs?: number | null;
  jitterMs?: number | null;
  packetLossPercent: number;
  status: 'ok' | 'high' | 'loss' | 'down';
  method?: 'icmp' | 'tcp';
  probes?: PingProbeItem[];
  checkedAt?: string;
}

export interface ProcessItem {
  pid: number;
  name: string;
  state: string;
  memoryMb: number;
  cpuPercent?: number;
  threads: number;
}

export interface TemperatureSensor {
  label: string;
  celsius: number;
}

export interface DiskPartitionInfo {
  mount: string;
  device: string;
  fsType: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usagePercent: number;
  inodeTotal?: number;
  inodeUsed?: number;
  inodeUsagePercent?: number;
}

export interface DiskHealthInfo {
  device: string;
  model?: string;
  type?: 'ssd' | 'hdd' | 'nvme' | 'emmc' | 'sd' | 'disk';
  health: 'PASSED' | 'FAILED' | 'WARNING' | 'UNKNOWN';
  tempC?: number | null;
  wearPercent?: number | null;
  powerOnHours?: number | null;
  reallocatedSectors?: number | null;
  source?: 'smartctl' | 'sysfs';
  checkedAt?: string;
}

export interface RemoteContainerMetric {
  id: string;
  name: string;
  image: string;
  status: string;
  cpuPercent: number;
  memoryMb: number;
  uptime?: string;
  ports?: string[];
  healthStatus?: 'healthy' | 'unhealthy' | 'starting' | 'restarting' | 'none';
  crashLoop?: boolean;
  rawStatus?: string;
}

export interface DockerDiskUsageInfo {
  imagesCount?: number;
  imagesSizeBytes: number;
  imagesReclaimableBytes: number;
  containersCount?: number;
  containersSizeBytes: number;
  volumesCount?: number;
  volumesSizeBytes: number;
  buildCacheSizeBytes: number;
  buildCacheReclaimableBytes: number;
  totalReclaimableBytes: number;
  checkedAt?: string;
}

export interface HostServiceMetric {
  name: string;
  activeState: string;
  subState: string;
  description: string;
  cpuPercent?: number;
  memoryMb?: number;
  protected?: boolean;
  managedBy: 'systemd' | 'local';
}

export interface RemoteCommandItem {
  id: string;
  nodeId: string;
  targetType: 'container' | 'service' | 'nginx' | 'pm2' | 'docker' | 'compose' | 'system';
  targetId: string;
  action:
    | 'start'
    | 'stop'
    | 'restart'
    | 'reload'
    | 'test'
    | 'up'
    | 'down'
    | 'pull'
    | 'check_updates'
    | 'upgrade'
    | 'prune_cache';
  status: 'pending' | 'dispatched' | 'success' | 'error';
  message?: string;
  createdAt: string;
  completedAt?: string;
}

export type NginxConfigScope =
  | 'main'
  | 'vhost'
  | 'sites-enabled'
  | 'sites-available'
  | 'conf.d'
  | 'include'
  | 'custom'
  | 'local';

export interface NginxConfigFile {
  id: string;
  name: string;
  scope: NginxConfigScope;
  filePath?: string;
  sourceLabel?: string;
  enabled: boolean;
  sizeBytes: number;
  modifiedAt: string;
  content?: string;
}

export interface NginxDiscoveredDir {
  path: string;
  source: 'default' | 'include' | 'custom';
  exists: boolean;
  fileCount: number;
}

export interface NginxTestResult {
  ok: boolean;
  output: string;
  checkedAt: string;
  mode: 'system' | 'local';
}

export interface LogViewerResponse {
  source: 'nginx-access' | 'nginx-error' | 'pm2-out' | 'pm2-err' | 'docker';
  pathLabel: string;
  lines: string[];
  totalLines: number;
  stats: Record<string, number>;
}

export interface DockerComposeFile {
  id: string;
  name: string;
  filePath: string;
  projectDir: string;
  source: 'auto' | 'manual';
  exists: boolean;
  services: string[];
  sizeBytes: number;
  modifiedAt: string;
  content?: string;
}

export interface Pm2ProcessItem {
  pmId: number;
  name: string;
  status: string;
  cpuPercent: number;
  memoryMb: number;
  restarts: number;
  uptimeSeconds: number;
  execMode: string;
  instances: number;
  script: string;
}

export interface ServerToolsSnapshot {
  nginxMode: 'system' | 'local';
  pm2Mode: 'system' | 'local';
  dockerMode?: 'socket' | 'cli' | 'local';
  composeCliAvailable?: boolean;
  nginxFiles: NginxConfigFile[];
  nginxDiscoveredDirs?: NginxDiscoveredDir[];
  nginxCustomDirs?: string[];
  nginxTest: NginxTestResult;
  pm2Apps: Pm2ProcessItem[];
  pm2EcosystemName: string;
  pm2EcosystemContent: string;
  dockerContainers?: RemoteContainerMetric[];
  dockerComposePaths?: string[];
  dockerComposeFiles?: DockerComposeFile[];
  dockerContainerLogs?: Record<string, string[]>;
  nginxAccessTail?: string[];
  nginxErrorTail?: string[];
  pm2OutTail?: string[];
  pm2ErrorTail?: string[];
  pm2AppLogs?: Record<string, { outTail: string[]; errTail: string[] }>;
  updatedAt: string;
}

export interface BatteryInfo {
  present: boolean;
  percent: number | null;
  status: 'Charging' | 'Discharging' | 'Full' | 'Not charging' | 'Unknown';
  acConnected?: boolean;
}

export interface SystemUpdateInfo {
  osRelease: string;
  kernel?: string;
  packageManager: string;
  upgradableCount: number;
  packages: string[];
  lastChecked: string;
}

export interface ServerLoginEvent {
  user: string;
  sourceIp: string;
  method: string;
  timestamp?: string;
}

export interface ListeningPortInfo {
  protocol: 'tcp' | 'udp';
  address: string;
  port: number;
  process?: string;
  exposedPublic: boolean;
}

export interface SshFailedAttemptStat {
  ip: string;
  count: number;
  recentCount?: number;
  lastUser?: string;
  lastSeenAt?: string;
}

export interface ServiceIpAccessStat {
  ip: string;
  source: 'nginx' | 'pm2';
  service?: string;
  count: number;
  recentCount: number;
  burstCount: number;
  errorCount: number;
  suspiciousCount: number;
  activeMinutes15m?: number;
  lastMethod?: string;
  lastPath?: string;
  lastStatus?: number;
  attackReasons?: string[];
  proxyOrigin?: 'cloudflare' | 'tailscale';
  flagged: boolean;
  lastSeenAt?: string;
}

export interface SecuritySnapshot {
  listeningPorts: ListeningPortInfo[];
  failedSsh24hCount: number;
  failedSsh15mCount: number;
  bruteForceDetected: boolean;
  topFailedIps: SshFailedAttemptStat[];
  nginxAccess15mCount?: number;
  pm2Access15mCount?: number;
  serviceAttackDetected?: boolean;
  topServiceAccessIps?: ServiceIpAccessStat[];
  checkedAt?: string;
}

export interface SystemMetrics {
  timestamp: number;
  hostname: string;
  localIp?: string;
  localIps?: string[];
  platform: string;
  arch: string;
  kernel: string;
  uptimeSeconds: number;
  cpu: {
    model: string;
    cores: number;
    usagePercent: number;
    loadAvg: [number, number, number];
    perCore: CpuCoreMetric[];
  };
  memory: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    cachedBytes: number;
    usagePercent: number;
    swapTotalBytes?: number;
    swapUsedBytes?: number;
    swapPercent?: number;
  };
  storage: {
    mount: string;
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    usagePercent: number;
    readRateKbps?: number;
    writeRateKbps?: number;
    partitions?: DiskPartitionInfo[];
    diskHealth?: DiskHealthInfo[];
  };
  network: {
    rxRateKbps: number;
    txRateKbps: number;
    totalRxBytes: number;
    totalTxBytes: number;
    interfaces: NetworkInterfaceInfo[];
    traffic?: NetworkTrafficQuota;
    ping?: NetworkPingInfo;
  };
  temperatures?: TemperatureSensor[];
  maxTempC?: number | null;
  battery?: BatteryInfo;
  containers?: RemoteContainerMetric[];
  dockerDiskUsage?: DockerDiskUsageInfo;
  services?: HostServiceMetric[];
  servicesMode?: 'systemd' | 'local';
  processes?: ProcessItem[];
  systemUpdates?: SystemUpdateInfo;
  loginEvents?: ServerLoginEvent[];
  security?: SecuritySnapshot;
  dockerMode: 'socket' | 'local';
}

export interface TelemetryPoint {
  timestamp: number;
  cpuPercent: number;
  memoryPercent: number;
  swapPercent?: number;
  diskReadKbps?: number;
  diskWriteKbps?: number;
  rxKbps: number;
  txKbps: number;
  tempC?: number | null;
  load1m?: number;
  pingMs?: number | null;
  packetLossPercent?: number;
}

export type ContainerStatus = 'running' | 'stopped' | 'paused';

export interface PortMapping {
  host: number;
  container: number;
  protocol: 'tcp' | 'udp';
}

export interface VolumeMapping {
  host: string;
  container: string;
}

export interface EnvVariable {
  key: string;
  value: string;
}

export interface ContainerItem {
  id: string;
  name: string;
  image: string;
  tag: string;
  status: ContainerStatus;
  category: string;
  description: string;
  webPort?: number;
  ports: PortMapping[];
  exposedPorts?: string[];
  volumes: VolumeMapping[];
  env: EnvVariable[];
  restartPolicy: 'unless-stopped' | 'always' | 'no' | 'on-failure';
  cpuLimit?: string;
  memoryLimitMb?: number;
  cpuPercent: number;
  memoryMb: number;
  uptimeSeconds: number;
  healthStatus?: 'healthy' | 'unhealthy' | 'starting' | 'restarting' | 'none';
  crashLoop?: boolean;
  createdAt: string;
  logs: string[];
  managedBy: 'socket' | 'local';
}

export interface CreateContainerPayload {
  name: string;
  image: string;
  tag?: string;
  category?: string;
  description?: string;
  webPort?: number;
  ports?: PortMapping[];
  volumes?: VolumeMapping[];
  env?: EnvVariable[];
  restartPolicy?: 'unless-stopped' | 'always' | 'no' | 'on-failure';
  autoStart?: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
  extension: string;
  mimeCategory: 'folder' | 'image' | 'video' | 'audio' | 'code' | 'document' | 'archive' | 'other';
}

export interface FileListResponse {
  currentPath: string;
  breadcrumbs: { name: string; path: string }[];
  entries: FileEntry[];
  storage: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    cloudFolderBytes: number;
  };
}

export interface AppCatalogItem {
  id: string;
  name: string;
  tagline: string;
  description: string;
  category: 'Media' | 'Cloud & Berkas' | 'Jaringan & DNS' | 'Produktivitas' | 'Otomasi' | 'Monitoring';
  image: string;
  tag: string;
  defaultPort: number;
  containerPort: number;
  ports: PortMapping[];
  volumes: VolumeMapping[];
  env: EnvVariable[];
  accentColor: string;
  iconKey: string;
}

export interface NodeThresholds {
  useCustom: boolean;
  notificationsEnabled?: boolean;
  cpuPercent: number;
  memoryPercent: number;
  storagePercent: number;
  tempCelsius?: number; // 0 = nonaktif
  bandwidthMbps?: number; // 0 = nonaktif
  loadAvg1m?: number; // 0 = nonaktif
  batteryPercent?: number; // 0 = nonaktif, default 25
  monthlyQuotaGb?: number; // 0 = tanpa batas kuota
  pingTarget?: string; // opsional: host/IP custom untuk ping monitor
  latencyMs?: number; // 0 = nonaktif
  packetLossPercent?: number; // 0 = nonaktif
  offlineAlert: boolean;
  terminalEnabled?: boolean;
}

export interface TerminalSecurityConfig {
  requireReauth: boolean;
  unlockDurationMinutes: number;
  idleTimeoutMinutes: number;
  commandGuardEnabled: boolean;
}

export type ServerNodeStatus = 'online' | 'warning' | 'critical' | 'offline' | 'disabled';
export type TelemetryRange = '1m' | '5m' | '15m' | '1h';

export type NodeAgentScriptStatus =
  | 'up_to_date'
  | 'update_available'
  | 'awaiting_agent'
  | 'builtin'
  | 'pull_mode';

export interface NodeAgentScriptInfo {
  reportedVersion: string | null;
  latestVersion: string;
  needsUpdate: boolean;
  status: NodeAgentScriptStatus;
}

export interface ServerNodeSummary {
  id: string;
  name: string;
  region: string;
  mode: 'local' | 'push' | 'pull';
  endpointUrl?: string;
  hasToken: boolean;
  tokenPreview?: string;
  isLocal: boolean;
  disabled?: boolean;
  status: ServerNodeStatus;
  lastSeenAt: string | null;
  lastError?: string | null;
  metrics: SystemMetrics | null;
  history: TelemetryPoint[];
  thresholds: NodeThresholds;
  activeAlerts: string[];
  recentCommands?: RemoteCommandItem[];
  toolsSnapshot?: ServerToolsSnapshot;
  agentInfo?: NodeAgentScriptInfo;
}

export interface GlobalAlertThresholds {
  cpuPercent: number;
  memoryPercent: number;
  storagePercent: number;
  tempCelsius: number; // 0 = nonaktif
  bandwidthMbps: number; // 0 = nonaktif
  loadAvg1m: number; // 0 = nonaktif
  batteryPercent: number; // 0 = nonaktif, default 25
  offlineAlert: boolean;
  recoveryAlert: boolean;
  powerAlert: boolean;
  loginAlert: boolean;
  cooldownMinutes: number;
  consecutiveChecks: number;
}

export interface MaintenanceModeConfig {
  active: boolean;
  until: string | null;
  reason?: string;
  startedAt?: string;
}

export interface TelegramDigestConfig {
  enabled: boolean;
  frequency: 'daily' | 'weekly';
  timeHHMM: string;
  dayOfWeek: number; // 0 = Minggu ... 6 = Sabtu
  lastSentKey?: string;
  lastSentAt?: string;
}

export interface TelegramAlertConfigDTO {
  enabled: boolean;
  hasBotToken: boolean;
  botTokenPreview: string;
  envConfigured: boolean;
  chatId: string;
  messageThreadId?: string;
  timezone?: string;
  globalThresholds: GlobalAlertThresholds;
  maintenance?: MaintenanceModeConfig;
  digest?: TelegramDigestConfig;
}

export interface AlertEvent {
  id: string;
  timestamp: string;
  nodeId: string;
  nodeName: string;
  metric:
    | 'cpu'
    | 'memory'
    | 'storage'
    | 'temperature'
    | 'bandwidth'
    | 'load'
    | 'battery'
    | 'power'
    | 'login'
    | 'offline'
    | 'recovery'
    | 'domain'
    | 'domain_expiry'
    | 'ssl'
    | 'security'
    | 'service_attack'
    | 'network'
    | 'process'
    | 'latency'
    | 'container'
    | 'test';
  severity: 'warning' | 'critical' | 'resolved' | 'info';
  valueLabel: string;
  thresholdLabel: string;
  message: string;
  telegramSent: boolean;
  telegramStatus: string;
  pwaDeliveredCount?: number;
}

export interface PwaPushSubscriptionDTO {
  id: string;
  deviceLabel: string;
  endpointHost: string;
  createdAt: string;
  lastSuccessAt?: string;
  lastError?: string;
}

export interface PwaPushStatusDTO {
  enabled: boolean;
  publicKey: string;
  subscriptionCount: number;
  subscriptions: PwaPushSubscriptionDTO[];
}

export type UptimeMonitorType = 'http' | 'keyword' | 'tcp' | 'dns';
export type UptimeCheckStatus = 'up' | 'down' | 'degraded' | 'paused';

export interface UptimeHeartbeat {
  timestamp: string;
  status: 'up' | 'down' | 'degraded';
  latencyMs: number;
  statusCode?: number;
  message?: string;
}

export interface UptimeSslInfo {
  valid: boolean;
  issuer?: string;
  subject?: string;
  validTo?: string;
  daysRemaining?: number;
  error?: string;
}

export interface UptimeDomainExpiryInfo {
  domain: string;
  expiresAt?: string;
  daysRemaining?: number;
  registrar?: string;
  registeredAt?: string;
  source: 'rdap' | 'manual';
  checkedAt?: string;
  error?: string;
}

export interface UptimeMonitorSummary {
  id: string;
  name: string;
  type: UptimeMonitorType;
  target: string;
  intervalSeconds: number;
  timeoutMs: number;
  keyword?: string;
  expectedStatus?: number;
  paused: boolean;
  notifyTelegram: boolean;
  sslAlertDays: number;
  domainAlertDays: number;
  manualDomainExpiresAt?: string;
  status: UptimeCheckStatus;
  lastCheckedAt: string | null;
  latencyMs: number | null;
  avgLatencyMs: number | null;
  uptime24hPercent: number;
  certDaysRemaining: number | null;
  sslInfo: UptimeSslInfo | null;
  domainDaysRemaining: number | null;
  domainInfo: UptimeDomainExpiryInfo | null;
  lastError: string | null;
  heartbeats: UptimeHeartbeat[];
}

export interface AuditLogItem {
  id: string;
  nodeId: string;
  nodeName: string;
  category: 'auth' | 'container' | 'service' | 'nginx' | 'pm2' | 'system' | 'config';
  action: string;
  description: string;
  user: string;
  sourceIp?: string;
  timestamp: string;
}

export interface TotpStatusDTO {
  enabled: boolean;
  enabledAt?: string;
  remainingRecoveryCodes: number;
  hasPendingSetup?: boolean;
}

export interface FirewallRuleInfo {
  num: number;
  to: string;
  action: string;
  from: string;
  ipv6?: boolean;
}

export interface Fail2banJailInfo {
  name: string;
  currentlyFailed: number;
  totalFailed: number;
  currentlyBanned: number;
  totalBanned: number;
  bannedIps: string[];
}

export interface FirewallStatusSnapshot {
  ufw: {
    available: boolean;
    active: boolean;
    rules: FirewallRuleInfo[];
    error?: string;
  };
  fail2ban: {
    available: boolean;
    jails: Fail2banJailInfo[];
    error?: string;
  };
  blockedIps: string[];
  checkedAt: string;
}

export type IncidentSeverity = 'critical' | 'high' | 'medium' | 'info';
export type IncidentStatus = 'open' | 'acknowledged' | 'resolved';
export type IncidentCategory =
  | 'access'
  | 'security'
  | 'system'
  | 'network'
  | 'container'
  | 'availability';

export interface IncidentItem {
  id: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  category: IncidentCategory;
  title: string;
  detail: string;
  nodeId: string;
  nodeName: string;
  nodeRole: 'hub' | 'agent' | 'domain';
  sourceTag: string;
  sourceIp?: string;
  username?: string;
  telegramDelivered: boolean;
  createdAt: string;
  updatedAt: string;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

export interface IncidentCounts {
  total: number;
  open: number;
  acknowledged: number;
  resolved: number;
  critical: number;
  high: number;
  medium: number;
  info: number;
}

export interface IncidentsResponse {
  incidents: IncidentItem[];
  counts: IncidentCounts;
  nodes: Array<{ id: string; name: string; role: 'hub' | 'agent' | 'domain' }>;
}

export interface ActiveTerminalSession {
  nodeId: string;
  nodeName: string;
  isHub: boolean;
  user: string;
  tty: string;
  sourceIp: string;
  loginTime: string;
}

export interface AuthAuditNodeSummary {
  id: string;
  name: string;
  isHub: boolean;
  online: boolean;
  sessionCount: number;
}

export interface AuthAuditResponse {
  sessions: ActiveTerminalSession[];
  timeline: AuditLogItem[];
  nodes: AuthAuditNodeSummary[];
  checkedAt: string;
}

export interface SocketConnectionItem {
  nodeId: string;
  nodeName: string;
  isHub: boolean;
  proto: 'TCP' | 'UDP';
  state: string;
  localAddress: string;
  remoteAddress: string;
  remoteIp: string;
  process: string;
}

export interface HighVolumeSocketIp {
  nodeId: string;
  nodeName: string;
  ip: string;
  connections: number;
  watched: boolean;
}

export interface WatchedIpEntry {
  ip: string;
  note?: string;
  addedAt: string;
}

export interface NetworkDefenseNodeSummary {
  id: string;
  name: string;
  isHub: boolean;
  online: boolean;
  socketCount: number;
  rxRateKbps: number;
  txRateKbps: number;
}

export interface NetworkDefenseResponse {
  totalSockets: number;
  totalRxKbps: number;
  totalTxKbps: number;
  watchlist: WatchedIpEntry[];
  highVolumeIps: HighVolumeSocketIp[];
  sockets: SocketConnectionItem[];
  nodes: NetworkDefenseNodeSummary[];
  checkedAt: string;
}

export interface DatabaseServiceStatus {
  mysql: 'running' | 'down';
  postgresql: 'running' | 'down';
}

export interface ProcessWatchRule {
  id: string;
  label: string;
  type: 'systemd' | 'keyword';
  pattern: string;
  nodeId: string;
  createdAt: string;
}

export interface ProcessWatchStatusItem {
  ruleId: string;
  label: string;
  type: 'systemd' | 'keyword';
  pattern: string;
  nodeId: string;
  nodeName: string;
  isHub: boolean;
  healthy: boolean;
  matchedCount: number;
  detail: string;
}

export interface ClusterProcessConsumer {
  nodeId: string;
  nodeName: string;
  isHub: boolean;
  pid: number;
  name: string;
  cpuPercent: number;
  memoryMb: number;
}

export interface ProcessDefenseNodeSummary {
  id: string;
  name: string;
  isHub: boolean;
  online: boolean;
  watchedCount: number;
  databases: DatabaseServiceStatus;
}

export interface ProcessDefenseResponse {
  nodes: ProcessDefenseNodeSummary[];
  watches: ProcessWatchRule[];
  watchStatuses: ProcessWatchStatusItem[];
  topCpu: ClusterProcessConsumer[];
  topMemory: ClusterProcessConsumer[];
  checkedAt: string;
}

