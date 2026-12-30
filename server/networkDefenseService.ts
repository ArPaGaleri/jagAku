import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  HighVolumeSocketIp,
  SocketConnectionItem,
  WatchedIpEntry,
} from '../src/types/system.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const WATCHLIST_FILE = path.join(DATA_DIR, 'ip-watchlist.json');
const SOCKETS_CACHE_TTL_MS = 6000;
const HIGH_VOLUME_SOCKET_THRESHOLD = 20;

export interface RawSocketEntry {
  proto: 'TCP' | 'UDP';
  state: string;
  localAddress: string;
  remoteAddress: string;
  remoteIp: string;
  process: string;
}

let cachedWatchlist: WatchedIpEntry[] | null = null;
let watchlistWriteChain: Promise<unknown> = Promise.resolve();
let cachedLocalSockets: {
  timestamp: number;
  totalSockets: number;
  sockets: RawSocketEntry[];
} | null = null;
let inFlightLocalSocketsPromise: Promise<{
  totalSockets: number;
  sockets: RawSocketEntry[];
}> | null = null;

function withWatchlistLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = watchlistWriteChain.then(fn, fn);
  watchlistWriteChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function extractRemoteIp(remoteAddr: string): string {
  const trimmed = remoteAddr.trim();
  if (!trimmed || trimmed === '*' || trimmed === '*:*') return '';
  let host = trimmed;
  if (host.startsWith('[')) {
    const endIdx = host.indexOf(']');
    if (endIdx > 0) host = host.slice(1, endIdx);
  } else {
    const lastColon = host.lastIndexOf(':');
    if (lastColon > 0) {
      host = host.slice(0, lastColon);
    }
  }
  host = host.replace(/^::ffff:/i, '').split('%')[0].trim();
  if (!host || host === '*' || host === '0.0.0.0' || host === '::') return '';
  return host.slice(0, 64);
}

function isWildcardOrLoopbackIp(ip: string): boolean {
  if (!ip) return true;
  const low = ip.toLowerCase();
  return (
    low === '0.0.0.0' ||
    low === '::' ||
    low === '*' ||
    low === '127.0.0.1' ||
    low.startsWith('127.') ||
    low === '::1' ||
    low === 'localhost'
  );
}

export function normalizeWatchlistIp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().replace(/^\[|\]$/g, '');
  if (!cleaned) return null;
  if (cleaned.toLowerCase().startsWith('::ffff:')) {
    cleaned = cleaned.slice(7);
  }
  if (cleaned.includes('%')) {
    cleaned = cleaned.split('%')[0];
  }
  const version = net.isIP(cleaned);
  if (version === 0) return null;
  return cleaned;
}

export async function readIpWatchlist(): Promise<WatchedIpEntry[]> {
  if (cachedWatchlist) return [...cachedWatchlist];
  try {
    const raw = await fs.readFile(WATCHLIST_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cachedWatchlist = parsed
        .map((item) => {
          const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const ip = normalizeWatchlistIp(obj.ip);
          if (!ip) return null;
          return {
            ip,
            ...(typeof obj.note === 'string' && obj.note.trim()
              ? { note: obj.note.trim().slice(0, 120) }
              : {}),
            addedAt:
              typeof obj.addedAt === 'string' && obj.addedAt.trim()
                ? obj.addedAt
                : new Date().toISOString(),
          } satisfies WatchedIpEntry;
        })
        .filter((x): x is WatchedIpEntry => Boolean(x));
      return [...cachedWatchlist];
    }
  } catch {
    // file does not exist yet
  }
  cachedWatchlist = [];
  return [];
}

async function persistIpWatchlist(items: WatchedIpEntry[]): Promise<void> {
  cachedWatchlist = items;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(WATCHLIST_FILE, JSON.stringify(items, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export async function addWatchlistIp(
  rawIp: unknown,
  note?: unknown
): Promise<WatchedIpEntry[]> {
  const ip = normalizeWatchlistIp(rawIp);
  if (!ip) {
    throw new Error('Alamat IP tidak valid (harus IPv4 atau IPv6 yang sah).');
  }
  return withWatchlistLock(async () => {
    const existing = await readIpWatchlist();
    if (existing.some((x) => x.ip.toLowerCase() === ip.toLowerCase())) {
      return existing;
    }
    const entry: WatchedIpEntry = {
      ip,
      ...(typeof note === 'string' && note.trim() ? { note: note.trim().slice(0, 120) } : {}),
      addedAt: new Date().toISOString(),
    };
    const next = [entry, ...existing].slice(0, 200);
    await persistIpWatchlist(next);
    return next;
  });
}

export async function removeWatchlistIp(rawIp: unknown): Promise<WatchedIpEntry[]> {
  const ip = normalizeWatchlistIp(rawIp) || (typeof rawIp === 'string' ? rawIp.trim() : '');
  if (!ip) {
    throw new Error('Alamat IP tidak valid.');
  }
  return withWatchlistLock(async () => {
    const existing = await readIpWatchlist();
    const next = existing.filter((x) => x.ip.toLowerCase() !== ip.toLowerCase());
    await persistIpWatchlist(next);
    return next;
  });
}

function prioritizeSockets(entries: RawSocketEntry[], limit = 100): RawSocketEntry[] {
  const score = (e: RawSocketEntry): number => {
    if (e.state === 'ESTAB' || e.state === 'SYN-RECV') return 0;
    if (e.state === 'LISTEN' || e.state === 'UNCONN') return 1;
    return 2;
  };
  return [...entries]
    .sort((a, b) => score(a) - score(b))
    .slice(0, limit);
}

async function readLocalSocketsUncached(): Promise<{
  totalSockets: number;
  sockets: RawSocketEntry[];
}> {
  const entries: RawSocketEntry[] = [];
  try {
    const { stdout } = await execFileAsync('ss', ['-tunapH'], {
      timeout: 3000,
      env: { ...process.env, LC_ALL: 'C' },
      maxBuffer: 2 * 1024 * 1024,
    });
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(/\s+/);
      if (cols.length < 6) continue;
      const proto: 'TCP' | 'UDP' = cols[0].toLowerCase().startsWith('udp') ? 'UDP' : 'TCP';
      const state = cols[1].toUpperCase().slice(0, 20);
      const localAddress = cols[4].slice(0, 80);
      const remoteAddress = cols[5].slice(0, 80);
      const remoteIp = extractRemoteIp(remoteAddress);
      const procMatch = trimmed.match(/users:\(\("([^"]+)"/);
      const process = procMatch?.[1]?.slice(0, 48) || '-';
      entries.push({
        proto,
        state,
        localAddress,
        remoteAddress,
        remoteIp,
        process,
      });
    }
  } catch {
    // Fallback to /proc/net/tcp & /proc/net/udp if ss unavailable
    const procSources: Array<{ file: string; proto: 'TCP' | 'UDP' }> = [
      { file: '/proc/net/tcp', proto: 'TCP' },
      { file: '/proc/net/udp', proto: 'UDP' },
    ];
    const tcpStates: Record<string, string> = {
      '01': 'ESTAB',
      '02': 'SYN-SENT',
      '03': 'SYN-RECV',
      '06': 'TIME-WAIT',
      '07': 'UNCONN',
      '0A': 'LISTEN',
    };
    const decodeHexIp = (hex: string): string => {
      if (hex.length !== 8) return '0.0.0.0';
      return `${parseInt(hex.slice(6, 8), 16)}.${parseInt(hex.slice(4, 6), 16)}.${parseInt(
        hex.slice(2, 4),
        16
      )}.${parseInt(hex.slice(0, 2), 16)}`;
    };
    for (const src of procSources) {
      try {
        const raw = await fs.readFile(src.file, 'utf8');
        for (const ln of raw.split('\n').slice(1)) {
          const cols = ln.trim().split(/\s+/);
          if (cols.length < 4) continue;
          const [lHex, lpHex] = cols[1].split(':');
          const [rHex, rpHex] = cols[2].split(':');
          if (!lHex || !lpHex || !rHex || !rpHex) continue;
          const localAddress = `${decodeHexIp(lHex)}:${parseInt(lpHex, 16)}`;
          const rIp = decodeHexIp(rHex);
          const rPort = parseInt(rpHex, 16);
          const remoteAddress = `${rIp}:${rPort === 0 ? '*' : rPort}`;
          const state = tcpStates[cols[3].toUpperCase()] || (src.proto === 'UDP' ? 'UNCONN' : 'ESTAB');
          entries.push({
            proto: src.proto,
            state,
            localAddress,
            remoteAddress,
            remoteIp: isWildcardOrLoopbackIp(rIp) ? '' : rIp,
            process: '-',
          });
        }
      } catch {
        // ignore missing /proc/net
      }
    }
  }

  return {
    totalSockets: entries.length,
    sockets: prioritizeSockets(entries, 100),
  };
}

export async function readLocalSocketConnectionsCached(): Promise<{
  totalSockets: number;
  sockets: RawSocketEntry[];
}> {
  const now = Date.now();
  if (cachedLocalSockets && now - cachedLocalSockets.timestamp < SOCKETS_CACHE_TTL_MS) {
    return {
      totalSockets: cachedLocalSockets.totalSockets,
      sockets: cachedLocalSockets.sockets,
    };
  }
  if (inFlightLocalSocketsPromise) {
    return inFlightLocalSocketsPromise;
  }
  inFlightLocalSocketsPromise = (async () => {
    try {
      const res = await readLocalSocketsUncached();
      cachedLocalSockets = {
        timestamp: Date.now(),
        totalSockets: res.totalSockets,
        sockets: res.sockets,
      };
      return res;
    } catch {
      return {
        totalSockets: cachedLocalSockets?.totalSockets ?? 0,
        sockets: cachedLocalSockets?.sockets ?? [],
      };
    } finally {
      inFlightLocalSocketsPromise = null;
    }
  })();
  return inFlightLocalSocketsPromise;
}

export function sanitizeIncomingSocketConnections(raw: unknown): RawSocketEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RawSocketEntry[] = [];
  for (const item of raw.slice(0, 120)) {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const proto: 'TCP' | 'UDP' =
      typeof o.proto === 'string' && o.proto.toUpperCase() === 'UDP' ? 'UDP' : 'TCP';
    const state =
      typeof o.state === 'string' && o.state.trim()
        ? o.state.trim().toUpperCase().slice(0, 20)
        : 'ESTAB';
    const localAddress =
      typeof o.localAddress === 'string' && o.localAddress.trim()
        ? o.localAddress.trim().slice(0, 80)
        : '0.0.0.0:*';
    const remoteAddress =
      typeof o.remoteAddress === 'string' && o.remoteAddress.trim()
        ? o.remoteAddress.trim().slice(0, 80)
        : '0.0.0.0:*';
    const explicitRemote =
      typeof o.remoteIp === 'string' ? o.remoteIp.trim().slice(0, 64) : '';
    const remoteIp = explicitRemote || extractRemoteIp(remoteAddress);
    const process =
      typeof o.process === 'string' && o.process.trim() ? o.process.trim().slice(0, 48) : '-';
    out.push({
      proto,
      state,
      localAddress,
      remoteAddress,
      remoteIp,
      process,
    });
  }
  return out;
}

export interface NodeSocketCollectionInput {
  nodeId: string;
  nodeName: string;
  isHub: boolean;
  sockets: RawSocketEntry[];
}

export interface SocketWatchdogFindings {
  highVolumeIps: HighVolumeSocketIp[];
  watchlistHits: Array<{
    nodeId: string;
    nodeName: string;
    ip: string;
    connections: number;
  }>;
}

export function analyzeClusterSocketFindings(
  nodeSockets: NodeSocketCollectionInput[],
  watchlist: WatchedIpEntry[],
  threshold = HIGH_VOLUME_SOCKET_THRESHOLD
): SocketWatchdogFindings {
  const watchedSet = new Set(watchlist.map((w) => w.ip.toLowerCase()));
  const highVolumeIps: HighVolumeSocketIp[] = [];
  const watchlistHits: SocketWatchdogFindings['watchlistHits'] = [];

  for (const ns of nodeSockets) {
    const countsByIp = new Map<string, number>();
    for (const sock of ns.sockets) {
      if (sock.state === 'LISTEN' || sock.state === 'UNCONN') continue;
      const ip = sock.remoteIp || extractRemoteIp(sock.remoteAddress);
      if (!ip || isWildcardOrLoopbackIp(ip)) continue;
      countsByIp.set(ip, (countsByIp.get(ip) ?? 0) + 1);
    }

    for (const [ip, count] of countsByIp.entries()) {
      const isWatched = watchedSet.has(ip.toLowerCase());
      if (isWatched) {
        watchlistHits.push({
          nodeId: ns.nodeId,
          nodeName: ns.nodeName,
          ip,
          connections: count,
        });
      }
      if (count >= threshold) {
        highVolumeIps.push({
          nodeId: ns.nodeId,
          nodeName: ns.nodeName,
          ip,
          connections: count,
          watched: isWatched,
        });
      }
    }
  }

  highVolumeIps.sort((a, b) => b.connections - a.connections);
  watchlistHits.sort((a, b) => b.connections - a.connections);

  return { highVolumeIps, watchlistHits };
}

export function flattenSocketConnections(
  nodeSockets: NodeSocketCollectionInput[],
  filterNodeId?: string,
  limit = 160
): SocketConnectionItem[] {
  const items: SocketConnectionItem[] = [];
  for (const ns of nodeSockets) {
    if (filterNodeId && filterNodeId !== 'all' && ns.nodeId !== filterNodeId) continue;
    for (const s of ns.sockets) {
      items.push({
        nodeId: ns.nodeId,
        nodeName: ns.nodeName,
        isHub: ns.isHub,
        proto: s.proto,
        state: s.state,
        localAddress: s.localAddress,
        remoteAddress: s.remoteAddress,
        remoteIp: s.remoteIp,
        process: s.process,
      });
    }
  }

  const stateRank = (st: string) => {
    if (st === 'ESTAB' || st === 'SYN-RECV') return 0;
    if (st === 'LISTEN') return 1;
    if (st === 'UNCONN') return 2;
    return 3;
  };

  return items
    .sort((a, b) => stateRank(a.state) - stateRank(b.state))
    .slice(0, limit);
}
