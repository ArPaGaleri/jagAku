import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import { promisify } from 'node:util';
import type { NetworkPingInfo, PingProbeItem } from '../src/types/system.ts';

const execFileAsync = promisify(execFile);

const PING_CACHE_TTL_MS = 30_000;
const PING_TARGET_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9.:-]{0,119}$/;

interface PingCacheEntry {
  targetKey: string;
  fetchedAt: number;
  data: NetworkPingInfo;
}

let pingCache: PingCacheEntry | null = null;
let inFlightPingPromise: Promise<NetworkPingInfo> | null = null;

export function sanitizePingTarget(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim();
  if (!cleaned || cleaned.startsWith('-')) return '';
  if (!PING_TARGET_REGEX.test(cleaned)) return '';
  return cleaned;
}

function classifyPingStatus(
  avgMs: number | null,
  packetLossPercent: number
): PingProbeItem['status'] {
  if (packetLossPercent >= 100 || avgMs === null) return 'down';
  if (packetLossPercent > 0) return 'loss';
  if (avgMs >= 150) return 'high';
  return 'ok';
}

function roundMs(val: unknown): number | null {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number(n.toFixed(1));
}

function roundPct(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Number(n.toFixed(1))));
}

async function detectDefaultGateway(): Promise<string | null> {
  try {
    const raw = await fs.readFile('/proc/net/route', 'utf8');
    const lines = raw.trim().split('\n').slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 4) continue;
      const destHex = cols[1];
      const gwHex = cols[2];
      const flags = parseInt(cols[3], 16);
      if (destHex === '00000000' && (flags & 0x2) !== 0 && /^[0-9a-fA-F]{8}$/.test(gwHex)) {
        const val = parseInt(gwHex, 16);
        // /proc/net/route stores IPv4 in host byte order (little endian on x86/ARM)
        const b1 = val & 0xff;
        const b2 = (val >> 8) & 0xff;
        const b3 = (val >> 16) & 0xff;
        const b4 = (val >> 24) & 0xff;
        const ip = `${b1}.${b2}.${b3}.${b4}`;
        if (ip !== '0.0.0.0' && net.isIPv4(ip)) {
          return ip;
        }
      }
    }
  } catch {
    // /proc/net/route unavailable
  }
  return null;
}

function parsePingStdout(stdout: string): {
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
  packetLossPercent: number;
} | null {
  if (!stdout) return null;
  const lossMatch = stdout.match(/(\d+(?:\.\d+)?)%\s+packet loss/i);
  const packetLossPercent = lossMatch ? roundPct(lossMatch[1]) : 100;

  const rttMatch = stdout.match(
    /(?:rtt|round-trip)\s+min\/avg\/max(?:\/(?:mdev|stddev))?\s*=\s*([0-9.]+)\/([0-9.]+)\/([0-9.]+)(?:\/([0-9.]+))?\s*ms/i
  );
  if (!rttMatch) {
    return {
      avgMs: null,
      minMs: null,
      maxMs: null,
      jitterMs: null,
      packetLossPercent,
    };
  }

  return {
    minMs: roundMs(rttMatch[1]),
    avgMs: roundMs(rttMatch[2]),
    maxMs: roundMs(rttMatch[3]),
    jitterMs: rttMatch[4] ? roundMs(rttMatch[4]) : null,
    packetLossPercent,
  };
}

function tcpConnectOnce(host: string, port: number, timeoutMs = 1100): Promise<number | null> {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    let settled = false;
    const socket = net.createConnection({ host, port });

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (!ok) {
        resolve(null);
        return;
      }
      const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      resolve(Number(elapsedMs.toFixed(1)));
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function runTcpRttProbe(target: string, label: string): Promise<PingProbeItem> {
  const portsToTry = target === '8.8.8.8' || target === '1.1.1.1' ? [443, 53] : [443, 80, 22];
  let chosenPort = portsToTry[0];

  // Quick check to pick a responsive TCP port on first sample
  const samples: number[] = [];
  let lost = 0;

  for (let i = 0; i < 3; i++) {
    let rtt: number | null = null;
    if (i === 0) {
      for (const p of portsToTry) {
        rtt = await tcpConnectOnce(target, p, 1000);
        if (rtt !== null) {
          chosenPort = p;
          break;
        }
      }
    } else {
      rtt = await tcpConnectOnce(target, chosenPort, 1000);
    }
    if (rtt !== null) {
      samples.push(rtt);
    } else {
      lost += 1;
    }
    if (i < 2) {
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  const lossPct = roundPct((lost / 3) * 100);
  if (samples.length === 0) {
    return {
      label,
      target,
      avgMs: null,
      minMs: null,
      maxMs: null,
      jitterMs: null,
      packetLossPercent: 100,
      status: 'down',
      method: 'tcp',
    };
  }

  const minMs = Number(Math.min(...samples).toFixed(1));
  const maxMs = Number(Math.max(...samples).toFixed(1));
  const avgMs = Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(1));
  const jitterMs = Number((maxMs - minMs).toFixed(1));

  return {
    label,
    target,
    avgMs,
    minMs,
    maxMs,
    jitterMs,
    packetLossPercent: lossPct,
    status: classifyPingStatus(avgMs, lossPct),
    method: 'tcp',
  };
}

async function probeSingleTarget(target: string, label: string): Promise<PingProbeItem> {
  try {
    const res = await execFileAsync('ping', ['-n', '-q', '-c', '3', '-i', '0.2', '-W', '1', target], {
      timeout: 3800,
      env: { ...process.env, LC_ALL: 'C' },
    });
    const parsed = parsePingStdout(res.stdout || '');
    if (parsed) {
      return {
        label,
        target,
        avgMs: parsed.avgMs,
        minMs: parsed.minMs,
        maxMs: parsed.maxMs,
        jitterMs: parsed.jitterMs,
        packetLossPercent: parsed.packetLossPercent,
        status: classifyPingStatus(parsed.avgMs, parsed.packetLossPercent),
        method: 'icmp',
      };
    }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    // Exit code 1 means 100% packet loss or host unreachable when stdout still has statistics
    const parsed = parsePingStdout(e.stdout || '');
    const errText = `${e.stderr || ''} ${e.message || ''}`.toLowerCase();
    const permissionOrMissing =
      e.code === 'ENOENT' ||
      errText.includes('operation not permitted') ||
      errText.includes('permission denied') ||
      errText.includes('socket:');

    if (parsed && !permissionOrMissing) {
      return {
        label,
        target,
        avgMs: parsed.avgMs,
        minMs: parsed.minMs,
        maxMs: parsed.maxMs,
        jitterMs: parsed.jitterMs,
        packetLossPercent: parsed.packetLossPercent,
        status: classifyPingStatus(parsed.avgMs, parsed.packetLossPercent),
        method: 'icmp',
      };
    }
  }

  return runTcpRttProbe(target, label);
}

async function measureLocalPing(customTarget?: string): Promise<NetworkPingInfo> {
  const cleanCustom = sanitizePingTarget(customTarget);
  const primaryTarget = cleanCustom || '1.1.1.1';
  const primaryLabel = cleanCustom ? `Target (${cleanCustom})` : 'Internet (1.1.1.1)';
  const gateway = await detectDefaultGateway();

  const probePromises: Promise<PingProbeItem>[] = [
    probeSingleTarget(primaryTarget, primaryLabel),
  ];
  if (gateway && gateway !== primaryTarget) {
    probePromises.push(probeSingleTarget(gateway, `Gateway (${gateway})`));
  }

  const probes = await Promise.all(probePromises);
  const primary = probes[0];
  const checkedAt = new Date().toISOString();

  return {
    target: primary.target,
    avgMs: primary.avgMs,
    minMs: primary.minMs,
    maxMs: primary.maxMs,
    jitterMs: primary.jitterMs,
    packetLossPercent: primary.packetLossPercent,
    status: primary.status,
    method: primary.method,
    probes,
    checkedAt,
  };
}

function triggerBackgroundPingRefresh(customTarget?: string): void {
  const cleanKey = sanitizePingTarget(customTarget) || '1.1.1.1';
  if (inFlightPingPromise) return;
  inFlightPingPromise = measureLocalPing(cleanKey)
    .then((result) => {
      pingCache = {
        targetKey: cleanKey,
        fetchedAt: Date.now(),
        data: result,
      };
      return result;
    })
    .finally(() => {
      inFlightPingPromise = null;
    });
}

export async function readLocalPingCached(customTarget?: string): Promise<NetworkPingInfo | undefined> {
  const targetKey = sanitizePingTarget(customTarget) || '1.1.1.1';
  const now = Date.now();
  if (pingCache && pingCache.targetKey === targetKey) {
    if (now - pingCache.fetchedAt >= PING_CACHE_TTL_MS) {
      triggerBackgroundPingRefresh(targetKey);
    }
    return pingCache.data;
  }

  // Target changed or cold cache: wait briefly on first probe so UI gets real value cleanly
  triggerBackgroundPingRefresh(targetKey);
  if (inFlightPingPromise) {
    try {
      return await Promise.race([
        inFlightPingPromise,
        new Promise<NetworkPingInfo | undefined>((resolve) =>
          setTimeout(() => resolve(pingCache?.data), 1600)
        ),
      ]);
    } catch {
      return pingCache?.data;
    }
  }
  return pingCache?.data;
}

export function getLatestLocalPing(): NetworkPingInfo | undefined {
  if (!pingCache) {
    triggerBackgroundPingRefresh();
    return undefined;
  }
  if (Date.now() - pingCache.fetchedAt >= PING_CACHE_TTL_MS) {
    triggerBackgroundPingRefresh(pingCache.targetKey);
  }
  return pingCache.data;
}

export function sanitizeNetworkPing(raw: unknown): NetworkPingInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const target = sanitizePingTarget(obj.target);
  if (!target) return undefined;

  const avgMs = obj.avgMs === null ? null : roundMs(obj.avgMs);
  const packetLossPercent = roundPct(obj.packetLossPercent);
  const rawStatus = typeof obj.status === 'string' ? obj.status : '';
  const status: NetworkPingInfo['status'] =
    rawStatus === 'ok' || rawStatus === 'high' || rawStatus === 'loss' || rawStatus === 'down'
      ? rawStatus
      : classifyPingStatus(avgMs, packetLossPercent);

  const probes: PingProbeItem[] = Array.isArray(obj.probes)
    ? obj.probes
        .slice(0, 6)
        .map((p): PingProbeItem | null => {
          if (!p || typeof p !== 'object') return null;
          const po = p as Record<string, unknown>;
          const pTarget = sanitizePingTarget(po.target);
          if (!pTarget) return null;
          const pAvg = po.avgMs === null ? null : roundMs(po.avgMs);
          const pLoss = roundPct(po.packetLossPercent);
          const pRawSt = typeof po.status === 'string' ? po.status : '';
          const pStatus: PingProbeItem['status'] =
            pRawSt === 'ok' || pRawSt === 'high' || pRawSt === 'loss' || pRawSt === 'down'
              ? pRawSt
              : classifyPingStatus(pAvg, pLoss);
          return {
            label:
              typeof po.label === 'string' && po.label.trim()
                ? po.label.trim().slice(0, 48)
                : pTarget,
            target: pTarget,
            avgMs: pAvg,
            minMs: po.minMs !== undefined && po.minMs !== null ? roundMs(po.minMs) : undefined,
            maxMs: po.maxMs !== undefined && po.maxMs !== null ? roundMs(po.maxMs) : undefined,
            jitterMs:
              po.jitterMs !== undefined && po.jitterMs !== null ? roundMs(po.jitterMs) : undefined,
            packetLossPercent: pLoss,
            status: pStatus,
            method: po.method === 'tcp' ? 'tcp' : 'icmp',
          };
        })
        .filter((x): x is PingProbeItem => Boolean(x))
    : [];

  return {
    target,
    avgMs,
    minMs: obj.minMs !== undefined && obj.minMs !== null ? roundMs(obj.minMs) : undefined,
    maxMs: obj.maxMs !== undefined && obj.maxMs !== null ? roundMs(obj.maxMs) : undefined,
    jitterMs: obj.jitterMs !== undefined && obj.jitterMs !== null ? roundMs(obj.jitterMs) : undefined,
    packetLossPercent,
    status,
    method: obj.method === 'tcp' ? 'tcp' : 'icmp',
    ...(probes.length > 0 ? { probes } : {}),
    checkedAt:
      typeof obj.checkedAt === 'string' && obj.checkedAt.trim()
        ? obj.checkedAt.trim().slice(0, 64)
        : new Date().toISOString(),
  };
}
