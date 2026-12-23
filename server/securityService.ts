import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  ListeningPortInfo,
  SecuritySnapshot,
  SshFailedAttemptStat,
} from '../src/types/system.ts';

const execFileAsync = promisify(execFile);

const PORTS_CACHE_TTL_MS = 60_000; // 1 minute cache to stay ultra-lightweight
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
const WINDOW_15M_MS = 15 * 60 * 1000;
const BRUTE_FORCE_15M_THRESHOLD = 5;
const BRUTE_FORCE_24H_THRESHOLD = 15;
const BRUTE_FORCE_ALERT_THRESHOLD = 8; // 8 fails in 15m triggers alert
const BRUTE_FORCE_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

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

interface StoredFailSample {
  ip: string;
  user?: string;
  ts: number;
}

let cachedLocalPorts: { timestamp: number; ports: ListeningPortInfo[]; checkedAt: string } | null = null;
let inFlightPortsPromise: Promise<ListeningPortInfo[]> | null = null;

// Per-node rolling 24h failed SSH samples (kept compact in memory)
const failedSamplesByNode = new Map<string, StoredFailSample[]>();
const alertCooldownByNodeIp = new Map<string, number>();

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

  return {
    listeningPorts,
    failedSsh24hCount: samples.length,
    failedSsh15mCount,
    bruteForceDetected,
    topFailedIps,
    checkedAt: checkedAt ?? cachedLocalPorts?.checkedAt ?? new Date().toISOString(),
  };
}

export function clearNodeSecurityState(nodeId: string): void {
  failedSamplesByNode.delete(nodeId);
}
