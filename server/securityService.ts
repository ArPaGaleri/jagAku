import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  ListeningPortInfo,
  SecuritySnapshot,
  ServiceIpAccessStat,
  SshFailedAttemptStat,
} from '../src/types/system.ts';
import { classifyProxyIp } from './serviceAccessMonitor.ts';

const execFileAsync = promisify(execFile);

const PORTS_CACHE_TTL_MS = 60_000; // 1 minute cache to stay ultra-lightweight
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const WINDOW_15M_MS = 15 * 60 * 1000;
const WINDOW_1M_MS = 60 * 1000;
const BRUTE_FORCE_15M_THRESHOLD = 5;
const BRUTE_FORCE_24H_THRESHOLD = 15;
const BRUTE_FORCE_ALERT_THRESHOLD = 8; // 8 fails in 15m triggers alert
const BRUTE_FORCE_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

// Thresholds for Nginx & PM2 HTTP/Service IP access attack detection
const SERVICE_BURST_1M_THRESHOLD = 45; // >= 45 requests in 60s
const SERVICE_RECENT_15M_THRESHOLD = 180; // >= 180 requests in 15m
const SERVICE_CONTINUOUS_MINUTES_THRESHOLD = 5; // active across >= 5 distinct mins in 15m
const SERVICE_CONTINUOUS_RECENT_MIN = 80; // ...with at least 80 requests in 15m
const SERVICE_ERROR_15M_THRESHOLD = 20; // >= 20 4xx/5xx or error hits in 15m
const SERVICE_SUSPICIOUS_15M_THRESHOLD = 5; // >= 5 scanner/exploit payload hits in 15m
const SERVICE_ATTACK_COOLDOWN_MS = 20 * 60 * 1000;
const MAX_TRACKED_IPS_PER_NODE = 120;

export interface FailedSshAttemptInput {
  ip: string;
  user?: string;
  timestampMs?: number;
  seedOnly?: boolean;
}

export interface BruteForceTrigger {
  ip: string;
  recentCount: number;
  total24hCount: number;
  lastUser?: string;
}

export interface ServiceAccessEventInput {
  source: 'nginx' | 'pm2';
  service?: string;
  ip: string;
  count?: number;
  errorCount?: number;
  suspiciousCount?: number;
  lastMethod?: string;
  lastPath?: string;
  lastStatus?: number;
  timestampMs?: number;
  seedOnly?: boolean;
}

export interface ServiceAttackTrigger {
  ip: string;
  source: 'nginx' | 'pm2';
  service?: string;
  severity: 'critical' | 'high';
  reasons: string[];
  burstCount: number;
  recentCount: number;
  total24hCount: number;
  errorCount: number;
  suspiciousCount: number;
  activeMinutes15m: number;
  lastMethod?: string;
  lastPath?: string;
  lastStatus?: number;
}

interface StoredFailSample {
  ip: string;
  user?: string;
  ts: number;
}

interface MinuteBucket {
  count: number;
  errorCount: number;
  suspiciousCount: number;
}

interface BurstIncrement {
  ts: number;
  count: number;
  errorCount: number;
  suspiciousCount: number;
}

interface TrackedServiceIpState {
  ip: string;
  source: 'nginx' | 'pm2';
  service?: string;
  buckets: Map<number, MinuteBucket>; // key = Math.floor(ts / 60_000)
  bursts: BurstIncrement[];
  lastMethod?: string;
  lastPath?: string;
  lastStatus?: number;
  lastTs: number;
}

let cachedLocalPorts: { timestamp: number; ports: ListeningPortInfo[]; checkedAt: string } | null = null;
let inFlightPortsPromise: Promise<ListeningPortInfo[]> | null = null;

// Per-node rolling 24h failed SSH samples (kept compact in memory)
const failedSamplesByNode = new Map<string, StoredFailSample[]>();
const alertCooldownByNodeIp = new Map<string, number>();

// Per-node compact rolling 24h Nginx/PM2 IP access buckets
const serviceAccessByNode = new Map<string, Map<string, TrackedServiceIpState>>();
const serviceAlertCooldown = new Map<string, number>();

function isLoopbackAddress(addr: string): boolean {
  const clean = addr.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  return clean === '127.0.0.1' || clean.startsWith('127.') || clean === '::1' || clean === 'localhost';
}

function parseAddressPort(raw: string): { address: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon <= 0) return null;
  const portStr = trimmed.slice(lastColon + 1);
  const port = Number.parseInt(portStr, 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return null;
  let addr = trimmed.slice(0, lastColon).replace(/^\[|\]$/g, '');
  if (addr.includes('%')) addr = addr.split('%')[0];
  if (!addr) addr = '*';
  return { address: addr.slice(0, 64), port };
}

function decodeProcIpv4(hexIp: string): string {
  if (hexIp.length !== 8) return '0.0.0.0';
  const b0 = Number.parseInt(hexIp.slice(6, 8), 16);
  const b1 = Number.parseInt(hexIp.slice(4, 6), 16);
  const b2 = Number.parseInt(hexIp.slice(2, 4), 16);
  const b3 = Number.parseInt(hexIp.slice(0, 2), 16);
  if ([b0, b1, b2, b3].some((n) => Number.isNaN(n))) return '0.0.0.0';
  return `${b0}.${b1}.${b2}.${b3}`;
}

async function readProcListeningPorts(): Promise<ListeningPortInfo[]> {
  const sources: { file: string; protocol: 'tcp' | 'udp'; stateHex: string; v6: boolean }[] = [
    { file: '/proc/net/tcp', protocol: 'tcp', stateHex: '0A', v6: false },
    { file: '/proc/net/tcp6', protocol: 'tcp', stateHex: '0A', v6: true },
    { file: '/proc/net/udp', protocol: 'udp', stateHex: '07', v6: false },
    { file: '/proc/net/udp6', protocol: 'udp', stateHex: '07', v6: true },
  ];
  const out: ListeningPortInfo[] = [];
  const seen = new Set<string>();

  for (const src of sources) {
    try {
      const raw = await fs.readFile(src.file, 'utf8');
      for (const line of raw.split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 4) continue;
        if (cols[3].toUpperCase() !== src.stateHex) continue;
        const [hexIp, hexPort] = cols[1].split(':');
        if (!hexIp || !hexPort) continue;
        const port = Number.parseInt(hexPort, 16);
        if (!Number.isFinite(port) || port <= 0 || port > 65535) continue;
        const address = src.v6
          ? hexIp === '00000000000000000000000000000000'
            ? '::'
            : hexIp === '00000000000000000000000001000000' ||
              hexIp === '00000000000000000000000000000001'
            ? '::1'
            : '::'
          : decodeProcIpv4(hexIp);
        const key = `${src.protocol}|${address}|${port}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          protocol: src.protocol,
          address,
          port,
          exposedPublic: !isLoopbackAddress(address),
        });
      }
    } catch {
      // ignore missing /proc/net/*
    }
  }
  return out;
}

async function readLocalListeningPortsUncached(): Promise<ListeningPortInfo[]> {
  const ports: ListeningPortInfo[] = [];
  const seen = new Set<string>();

  try {
    const { stdout } = await execFileAsync('ss', ['-tulnpH'], {
      timeout: 3000,
      env: { ...process.env, LC_ALL: 'C' },
    });
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(/\s+/);
      if (cols.length < 5) continue;
      const netid = cols[0].toLowerCase();
      const protocol: 'tcp' | 'udp' = netid.startsWith('udp') ? 'udp' : 'tcp';
      const parsed = parseAddressPort(cols[4]);
      if (!parsed) continue;
      const procMatch = trimmed.match(/users:\(\("([^"]+)"/);
      const processName = procMatch?.[1]?.slice(0, 48);
      const key = `${protocol}|${parsed.address}|${parsed.port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ports.push({
        protocol,
        address: parsed.address,
        port: parsed.port,
        ...(processName ? { process: processName } : {}),
        exposedPublic: !isLoopbackAddress(parsed.address),
      });
    }
  } catch {
    const procPorts = await readProcListeningPorts();
    for (const p of procPorts) {
      const key = `${p.protocol}|${p.address}|${p.port}`;
      if (!seen.has(key)) {
        seen.add(key);
        ports.push(p);
      }
    }
  }

  return ports
    .sort((a, b) => {
      if (a.exposedPublic !== b.exposedPublic) return a.exposedPublic ? -1 : 1;
      if (a.port !== b.port) return a.port - b.port;
      return a.protocol.localeCompare(b.protocol);
    })
    .slice(0, 45);
}

export async function readLocalListeningPortsCached(): Promise<ListeningPortInfo[]> {
  const now = Date.now();
  if (cachedLocalPorts && now - cachedLocalPorts.timestamp < PORTS_CACHE_TTL_MS) {
    return cachedLocalPorts.ports;
  }
  if (inFlightPortsPromise) {
    return inFlightPortsPromise;
  }
  inFlightPortsPromise = (async () => {
    try {
      const ports = await readLocalListeningPortsUncached();
      cachedLocalPorts = {
        timestamp: Date.now(),
        ports,
        checkedAt: new Date().toISOString(),
      };
      return ports;
    } catch {
      return cachedLocalPorts?.ports ?? [];
    } finally {
      inFlightPortsPromise = null;
    }
  })();
  return inFlightPortsPromise;
}

export function sanitizeListeningPorts(raw: unknown): ListeningPortInfo[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ListeningPortInfo[] = [];
  for (const item of raw.slice(0, 60)) {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const port = Math.round(Number(o.port));
    if (!Number.isFinite(port) || port <= 0 || port > 65535) continue;
    const protocol: 'tcp' | 'udp' = o.protocol === 'udp' ? 'udp' : 'tcp';
    const address =
      typeof o.address === 'string' && o.address.trim()
        ? o.address.trim().slice(0, 64)
        : '0.0.0.0';
    const processName =
      typeof o.process === 'string' && o.process.trim() ? o.process.trim().slice(0, 48) : undefined;
    const exposedPublic =
      typeof o.exposedPublic === 'boolean' ? o.exposedPublic : !isLoopbackAddress(address);
    const key = `${protocol}|${address}|${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      protocol,
      address,
      port,
      ...(processName ? { process: processName } : {}),
      exposedPublic,
    });
  }
  return out
    .sort((a, b) => {
      if (a.exposedPublic !== b.exposedPublic) return a.exposedPublic ? -1 : 1;
      if (a.port !== b.port) return a.port - b.port;
      return a.protocol.localeCompare(b.protocol);
    })
    .slice(0, 45);
}

export function recordFailedSshEvents(
  nodeId: string,
  events: FailedSshAttemptInput[]
): BruteForceTrigger[] {
  if (!nodeId || !Array.isArray(events) || events.length === 0) return [];
  const now = Date.now();
  const cutoff24h = now - WINDOW_24H_MS;
  const cutoff15m = now - WINDOW_15M_MS;

  const existing = (failedSamplesByNode.get(nodeId) ?? []).filter((s) => s.ts >= cutoff24h);
  let hasLiveEvent = false;
  const touchedIps = new Set<string>();

  for (const ev of events.slice(0, 200)) {
    const ip = typeof ev.ip === 'string' ? ev.ip.trim().slice(0, 64) : '';
    if (!ip) continue;
    const ts =
      typeof ev.timestampMs === 'number' && Number.isFinite(ev.timestampMs)
        ? Math.min(now, Math.max(cutoff24h, ev.timestampMs))
        : now;
    existing.push({
      ip,
      ...(typeof ev.user === 'string' && ev.user.trim() ? { user: ev.user.trim().slice(0, 48) } : {}),
      ts,
    });
    if (!ev.seedOnly) {
      hasLiveEvent = true;
      touchedIps.add(ip);
    }
  }

  // Keep memory strictly bounded per node
  const trimmed = existing.slice(-1500);
  failedSamplesByNode.set(nodeId, trimmed);

  if (!hasLiveEvent || touchedIps.size === 0) return [];

  const triggers: BruteForceTrigger[] = [];
  for (const ip of touchedIps) {
    let recentCount = 0;
    let total24hCount = 0;
    let lastUser: string | undefined;
    for (const s of trimmed) {
      if (s.ip !== ip) continue;
      total24hCount += 1;
      if (s.ts >= cutoff15m) recentCount += 1;
      if (s.user) lastUser = s.user;
    }
    if (recentCount >= BRUTE_FORCE_ALERT_THRESHOLD) {
      const coolKey = `${nodeId}|${ip}`;
      const lastAlertTs = alertCooldownByNodeIp.get(coolKey) ?? 0;
      if (now - lastAlertTs >= BRUTE_FORCE_ALERT_COOLDOWN_MS) {
        alertCooldownByNodeIp.set(coolKey, now);
        triggers.push({ ip, recentCount, total24hCount, lastUser });
      }
    }
  }

  // Prune expired alert cooldown entries periodically
  for (const [k, ts] of alertCooldownByNodeIp.entries()) {
    if (now - ts > BRUTE_FORCE_ALERT_COOLDOWN_MS * 2) {
      alertCooldownByNodeIp.delete(k);
    }
  }

  return triggers;
}

function pruneTrackedServiceIp(entry: TrackedServiceIpState, now: number): void {
  const minMinute24h = Math.floor((now - WINDOW_24H_MS) / 60_000);
  for (const mKey of entry.buckets.keys()) {
    if (mKey < minMinute24h) entry.buckets.delete(mKey);
  }
  const cutoff1m = now - WINDOW_1M_MS;
  if (entry.bursts.length > 0) {
    entry.bursts = entry.bursts.filter((b) => b.ts >= cutoff1m).slice(-60);
  }
}

function summarizeTrackedServiceIp(
  entry: TrackedServiceIpState,
  now: number
): ServiceIpAccessStat {
  pruneTrackedServiceIp(entry, now);
  const minMinute15m = Math.floor((now - WINDOW_15M_MS) / 60_000);

  let count = 0;
  let recentCount = 0;
  let errorCount = 0;
  let errorRecentCount = 0;
  let suspiciousCount = 0;
  let suspiciousRecentCount = 0;
  let activeMinutes15m = 0;

  for (const [mKey, b] of entry.buckets.entries()) {
    count += b.count;
    errorCount += b.errorCount;
    suspiciousCount += b.suspiciousCount;
    if (mKey >= minMinute15m) {
      recentCount += b.count;
      errorRecentCount += b.errorCount;
      suspiciousRecentCount += b.suspiciousCount;
      if (b.count > 0) activeMinutes15m += 1;
    }
  }

  let burstCount = 0;
  for (const b of entry.bursts) {
    burstCount += b.count;
  }

  const proxyOrigin = classifyProxyIp(entry.ip);
  const reasons: string[] = [];
  if (!proxyOrigin) {
    if (burstCount >= SERVICE_BURST_1M_THRESHOLD) {
      reasons.push(`Flood ${burstCount} req/1m`);
    }
    if (recentCount >= SERVICE_RECENT_15M_THRESHOLD) {
      reasons.push(`Trafik tinggi ${recentCount} req/15m`);
    } else if (
      activeMinutes15m >= SERVICE_CONTINUOUS_MINUTES_THRESHOLD &&
      recentCount >= SERVICE_CONTINUOUS_RECENT_MIN
    ) {
      reasons.push(`Akses terus-menerus (${activeMinutes15m} mnt, ${recentCount} req/15m)`);
    }
    if (errorRecentCount >= SERVICE_ERROR_15M_THRESHOLD) {
      reasons.push(`Lonjakan error ${errorRecentCount}x (4xx/5xx)`);
    }
  }
  if (suspiciousRecentCount >= SERVICE_SUSPICIOUS_15M_THRESHOLD) {
    reasons.push(
      proxyOrigin
        ? `Pemindaian exploit (${suspiciousRecentCount}x · Via ${
            proxyOrigin === 'cloudflare' ? 'Cloudflare' : 'Tailscale'
          })`
        : `Pemindaian exploit/path (${suspiciousRecentCount}x)`
    );
  }

  return {
    ip: entry.ip,
    source: entry.source,
    ...(entry.service ? { service: entry.service } : {}),
    count,
    recentCount,
    burstCount,
    errorCount,
    suspiciousCount,
    activeMinutes15m,
    ...(entry.lastMethod ? { lastMethod: entry.lastMethod } : {}),
    ...(entry.lastPath ? { lastPath: entry.lastPath } : {}),
    ...(entry.lastStatus !== undefined ? { lastStatus: entry.lastStatus } : {}),
    ...(reasons.length > 0 ? { attackReasons: reasons } : {}),
    ...(proxyOrigin ? { proxyOrigin } : {}),
    flagged: reasons.length > 0,
    lastSeenAt: new Date(entry.lastTs).toISOString(),
  };
}

export function recordServiceAccessEvents(
  nodeId: string,
  events: ServiceAccessEventInput[]
): ServiceAttackTrigger[] {
  if (!nodeId || !Array.isArray(events) || events.length === 0) return [];
  const now = Date.now();
  const cutoff24h = now - WINDOW_24H_MS;

  let nodeMap = serviceAccessByNode.get(nodeId);
  if (!nodeMap) {
    nodeMap = new Map<string, TrackedServiceIpState>();
    serviceAccessByNode.set(nodeId, nodeMap);
  }

  let hasLiveEvent = false;
  const touchedKeys = new Set<string>();

  for (const ev of events.slice(0, 250)) {
    const ip = typeof ev.ip === 'string' ? ev.ip.trim().slice(0, 64) : '';
    if (!ip) continue;
    const source: 'nginx' | 'pm2' = ev.source === 'pm2' ? 'pm2' : 'nginx';
    const count = Math.max(1, Math.min(5000, Math.round(Number(ev.count) || 1)));
    const errorCount = Math.max(0, Math.min(count, Math.round(Number(ev.errorCount) || 0)));
    const suspiciousCount = Math.max(
      0,
      Math.min(count, Math.round(Number(ev.suspiciousCount) || 0))
    );
    const ts =
      typeof ev.timestampMs === 'number' && Number.isFinite(ev.timestampMs)
        ? Math.min(now, Math.max(cutoff24h, ev.timestampMs))
        : now;
    const minuteKey = Math.floor(ts / 60_000);
    const entryKey = `${source}|${ip}`;

    let entry = nodeMap.get(entryKey);
    if (!entry) {
      entry = {
        ip,
        source,
        ...(typeof ev.service === 'string' && ev.service.trim()
          ? { service: ev.service.trim().slice(0, 48) }
          : {}),
        buckets: new Map<number, MinuteBucket>(),
        bursts: [],
        lastTs: ts,
      };
      nodeMap.set(entryKey, entry);
    }

    const bucket = entry.buckets.get(minuteKey) ?? { count: 0, errorCount: 0, suspiciousCount: 0 };
    bucket.count += count;
    bucket.errorCount += errorCount;
    bucket.suspiciousCount += suspiciousCount;
    entry.buckets.set(minuteKey, bucket);

    if (!ev.seedOnly) {
      entry.bursts.push({ ts, count, errorCount, suspiciousCount });
      hasLiveEvent = true;
      touchedKeys.add(entryKey);
    }

    if (typeof ev.service === 'string' && ev.service.trim()) {
      entry.service = ev.service.trim().slice(0, 48);
    }
    if (typeof ev.lastMethod === 'string' && ev.lastMethod.trim()) {
      entry.lastMethod = ev.lastMethod.trim().slice(0, 12);
    }
    if (typeof ev.lastPath === 'string' && ev.lastPath.trim()) {
      entry.lastPath = ev.lastPath.trim().slice(0, 180);
    }
    if (typeof ev.lastStatus === 'number' && Number.isFinite(ev.lastStatus)) {
      entry.lastStatus = Math.round(ev.lastStatus);
    }
    if (ts >= entry.lastTs) entry.lastTs = ts;
  }

  // Keep per-node IP map bounded to protect memory on 1 GB VMs
  if (nodeMap.size > MAX_TRACKED_IPS_PER_NODE) {
    for (const [k, v] of nodeMap.entries()) {
      pruneTrackedServiceIp(v, now);
      if (v.buckets.size === 0) nodeMap.delete(k);
    }
    if (nodeMap.size > MAX_TRACKED_IPS_PER_NODE) {
      const sorted = Array.from(nodeMap.entries()).sort((a, b) => a[1].lastTs - b[1].lastTs);
      for (const [k] of sorted.slice(0, nodeMap.size - MAX_TRACKED_IPS_PER_NODE)) {
        nodeMap.delete(k);
      }
    }
  }

  if (!hasLiveEvent || touchedKeys.size === 0) return [];

  const triggers: ServiceAttackTrigger[] = [];
  for (const key of touchedKeys) {
    const entry = nodeMap.get(key);
    if (!entry) continue;
    const summary = summarizeTrackedServiceIp(entry, now);
    if (!summary.flagged || !summary.attackReasons || summary.attackReasons.length === 0) {
      continue;
    }

    const coolKey = `${nodeId}|${key}`;
    const lastAlertTs = serviceAlertCooldown.get(coolKey) ?? 0;
    if (now - lastAlertTs < SERVICE_ATTACK_COOLDOWN_MS) continue;

    serviceAlertCooldown.set(coolKey, now);
    const isCritical =
      summary.burstCount >= SERVICE_BURST_1M_THRESHOLD ||
      summary.suspiciousCount >= SERVICE_SUSPICIOUS_15M_THRESHOLD ||
      summary.recentCount >= 250 ||
      summary.errorCount >= 50;

    triggers.push({
      ip: summary.ip,
      source: summary.source,
      service: summary.service,
      severity: isCritical ? 'critical' : 'high',
      reasons: summary.attackReasons,
      burstCount: summary.burstCount,
      recentCount: summary.recentCount,
      total24hCount: summary.count,
      errorCount: summary.errorCount,
      suspiciousCount: summary.suspiciousCount,
      activeMinutes15m: summary.activeMinutes15m ?? 1,
      lastMethod: summary.lastMethod,
      lastPath: summary.lastPath,
      lastStatus: summary.lastStatus,
    });
  }

  for (const [k, ts] of serviceAlertCooldown.entries()) {
    if (now - ts > SERVICE_ATTACK_COOLDOWN_MS * 2) {
      serviceAlertCooldown.delete(k);
    }
  }

  return triggers;
}

export function getSecuritySnapshot(
  nodeId: string,
  listeningPorts: ListeningPortInfo[],
  checkedAt?: string
): SecuritySnapshot {
  const now = Date.now();
  const cutoff24h = now - WINDOW_24H_MS;
  const cutoff15m = now - WINDOW_15M_MS;

  const samples = (failedSamplesByNode.get(nodeId) ?? []).filter((s) => s.ts >= cutoff24h);
  failedSamplesByNode.set(nodeId, samples);

  const byIp = new Map<
    string,
    { count: number; recentCount: number; lastUser?: string; lastTs: number }
  >();
  let failedSsh15mCount = 0;

  for (const s of samples) {
    if (s.ts >= cutoff15m) failedSsh15mCount += 1;
    const prev = byIp.get(s.ip) ?? { count: 0, recentCount: 0, lastTs: 0 };
    prev.count += 1;
    if (s.ts >= cutoff15m) prev.recentCount += 1;
    if (s.user && s.ts >= prev.lastTs) prev.lastUser = s.user;
    if (s.ts >= prev.lastTs) prev.lastTs = s.ts;
    byIp.set(s.ip, prev);
  }

  const topFailedIps: SshFailedAttemptStat[] = Array.from(byIp.entries())
    .map(([ip, info]) => ({
      ip,
      count: info.count,
      recentCount: info.recentCount,
      ...(info.lastUser ? { lastUser: info.lastUser } : {}),
      lastSeenAt: new Date(info.lastTs).toISOString(),
    }))
    .sort((a, b) => (b.recentCount ?? 0) - (a.recentCount ?? 0) || b.count - a.count)
    .slice(0, 8);

  const bruteForceDetected = topFailedIps.some(
    (entry) =>
      (entry.recentCount ?? 0) >= BRUTE_FORCE_15M_THRESHOLD ||
      entry.count >= BRUTE_FORCE_24H_THRESHOLD
  );

  // Summarize Nginx & PM2 accessing IPs
  const svcMap = serviceAccessByNode.get(nodeId);
  let nginxAccess15mCount = 0;
  let pm2Access15mCount = 0;
  const serviceSummaries: ServiceIpAccessStat[] = [];

  if (svcMap) {
    for (const [key, entry] of svcMap.entries()) {
      const stat = summarizeTrackedServiceIp(entry, now);
      if (entry.buckets.size === 0) {
        svcMap.delete(key);
        continue;
      }
      if (stat.source === 'nginx') nginxAccess15mCount += stat.recentCount;
      else pm2Access15mCount += stat.recentCount;
      serviceSummaries.push(stat);
    }
  }

  const topServiceAccessIps = serviceSummaries
    .sort(
      (a, b) =>
        (a.flagged === b.flagged ? 0 : a.flagged ? -1 : 1) ||
        b.burstCount - a.burstCount ||
        b.recentCount - a.recentCount ||
        b.count - a.count
    )
    .slice(0, 15);

  const serviceAttackDetected = topServiceAccessIps.some((x) => x.flagged);

  return {
    listeningPorts,
    failedSsh24hCount: samples.length,
    failedSsh15mCount,
    bruteForceDetected,
    topFailedIps,
    nginxAccess15mCount,
    pm2Access15mCount,
    serviceAttackDetected,
    topServiceAccessIps,
    checkedAt: checkedAt ?? cachedLocalPorts?.checkedAt ?? new Date().toISOString(),
  };
}

export function clearNodeSecurityState(nodeId: string): void {
  failedSamplesByNode.delete(nodeId);
  serviceAccessByNode.delete(nodeId);
}
