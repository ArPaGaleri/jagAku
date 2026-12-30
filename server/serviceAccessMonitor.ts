import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ServerToolsSnapshot } from '../src/types/system.ts';
import type { ServiceAccessEventInput } from './securityService.ts';

interface FileCursor {
  ino: number;
  offset: number;
  seeded: boolean;
}

interface DiscoveredLogFile {
  filePath: string;
  source: 'nginx' | 'pm2';
  service: string;
  kind: 'access' | 'error';
}

const LOG_DISCOVERY_TTL_MS = 60_000;
const FIRST_SEED_BYTES = 32 * 1024;
const MAX_READ_PER_TICK_BYTES = 256 * 1024;
const MAX_AGGREGATED_EVENTS = 160;

let cachedLogFiles: { ts: number; files: DiscoveredLogFile[] } | null = null;
const localFileCursors = new Map<string, FileCursor>();
const snapshotTailHistory = new Map<string, string[]>();

const SUSPICIOUS_PATH_RE =
  /(\/\.env|\/\.git|\/\.svn|\/\.hg|\/wp-login\.php|\/wp-admin|\/wp-content\/plugins|\/xmlrpc\.php|\/phpmyadmin|\/pma\b|\/adminer|\/cgi-bin\/|\/boaform\/|\/actuator|\/vendor\/phpunit|\/eval-stdin\.php|\/shell\.php|\/config\.php|\/etc\/passwd|\/proc\/self|\.\.\/\.\.|<script|%3cscript|union(?:\+|%20|\s)+select|sleep\(|benchmark\(|base64_decode|wget\s+http|curl\s+http)/i;

const IPV4_MAPPED_RE = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const ANSI_RE = /\x1B\[[0-9;]*m/g;

// Official Cloudflare IPv4 ranges + Tailscale CGNAT (100.64.0.0/10)
function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const p of parts) {
    const n = Number.parseInt(p, 10);
    if (!Number.isFinite(n) || n < 0 || n > 255) return null;
    acc = (acc << 8) | n;
  }
  return acc >>> 0;
}

const CLOUDFLARE_V4_CIDRS: Array<[number, number]> = [
  ['173.245.48.0', 20],
  ['103.21.244.0', 22],
  ['103.22.200.0', 22],
  ['103.31.4.0', 22],
  ['141.101.64.0', 18],
  ['108.162.192.0', 18],
  ['190.93.240.0', 20],
  ['188.114.96.0', 20],
  ['197.234.240.0', 22],
  ['198.41.128.0', 17],
  ['162.158.0.0', 15],
  ['104.16.0.0', 13],
  ['104.24.0.0', 14],
  ['172.64.0.0', 13],
  ['131.0.72.0', 22],
].map(([base, bits]) => {
  const num = ipv4ToUint32(base as string) ?? 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - (bits as number))) >>> 0;
  return [num & mask, mask];
});

const TAILSCALE_V4_BASE = (ipv4ToUint32('100.64.0.0') ?? 0) >>> 0;
const TAILSCALE_V4_MASK = (~0 << (32 - 10)) >>> 0;

const CLOUDFLARE_V6_PREFIXES = [
  '2400:cb00:',
  '2606:4700:',
  '2803:f800:',
  '2405:b500:',
  '2405:8100:',
  '2a06:98c0:',
  '2a06:98c1:',
  '2a06:98c2:',
  '2a06:98c3:',
  '2a06:98c4:',
  '2a06:98c5:',
  '2a06:98c6:',
  '2a06:98c7:',
  '2c0f:f248:',
];

export function classifyProxyIp(ip: string): 'cloudflare' | 'tailscale' | undefined {
  const clean = ip.toLowerCase();
  if (net.isIPv4(clean)) {
    const val = ipv4ToUint32(clean);
    if (val === null) return undefined;
    if ((val & TAILSCALE_V4_MASK) === (TAILSCALE_V4_BASE & TAILSCALE_V4_MASK)) {
      return 'tailscale';
    }
    for (const [netAddr, mask] of CLOUDFLARE_V4_CIDRS) {
      if ((val & mask) === netAddr) return 'cloudflare';
    }
    return undefined;
  }
  if (net.isIPv6(clean)) {
    if (clean.startsWith('fd7a:115c:a1e0:')) return 'tailscale';
    for (const prefix of CLOUDFLARE_V6_PREFIXES) {
      if (clean.startsWith(prefix)) return 'cloudflare';
    }
  }
  return undefined;
}

export function normalizeClientIp(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim().replace(/^["'\[(<]+|["'\])>,;]+$/g, '');
  if (!cleaned) return null;

  // Strip port suffix from IPv4:port or [IPv6]:port
  const bracketV6 = cleaned.match(/^\[([0-9a-fA-F:]+)\](?::\d+)?$/);
  if (bracketV6) {
    cleaned = bracketV6[1];
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(cleaned)) {
    cleaned = cleaned.split(':')[0];
  }

  const mapped = cleaned.match(IPV4_MAPPED_RE);
  if (mapped) cleaned = mapped[1];

  const zoneIdx = cleaned.indexOf('%');
  if (zoneIdx > 0) cleaned = cleaned.slice(0, zoneIdx);

  const ipVersion = net.isIP(cleaned);
  if (ipVersion === 0) return null;

  const low = cleaned.toLowerCase();
  if (
    low === '127.0.0.1' ||
    low.startsWith('127.') ||
    low === '::1' ||
    low === '0.0.0.0' ||
    low === '::'
  ) {
    return null;
  }

  return low.slice(0, 64);
}

function isPrivateOrLocalIp(ip: string): boolean {
  if (ip === 'localhost') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  const m = ip.match(/^172\.(\d{1,3})\./);
  if (m) {
    const second = Number.parseInt(m[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  return false;
}

function pickBestIp(candidates: Array<string | undefined | null>): string | null {
  let proxyFallback: string | null = null;
  let privateFallback: string | null = null;
  for (const cand of candidates) {
    if (!cand) continue;
    // Handle comma-separated X-Forwarded-For chains (leftmost is original client)
    const parts = cand.split(',');
    for (const part of parts) {
      const normalized = normalizeClientIp(part);
      if (!normalized) continue;
      if (isPrivateOrLocalIp(normalized)) {
        if (!privateFallback) privateFallback = normalized;
        continue;
      }
      if (classifyProxyIp(normalized)) {
        if (!proxyFallback) proxyFallback = normalized;
        continue;
      }
      return normalized;
    }
  }
  return proxyFallback ?? privateFallback;
}

function isSuspiciousRequest(urlOrLine: string): boolean {
  return SUSPICIOUS_PATH_RE.test(urlOrLine);
}

export interface ParsedServiceLine {
  ip: string;
  method?: string;
  path?: string;
  status?: number;
  isError: boolean;
  suspicious: boolean;
}

export function parseNginxAccessLine(line: string): ParsedServiceLine | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 12) return null;

  // JSON format nginx access logs
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const ip = pickBestIp([
        typeof obj.http_cf_connecting_ip === 'string' ? obj.http_cf_connecting_ip : null,
        typeof obj.cf_connecting_ip === 'string' ? obj.cf_connecting_ip : null,
        typeof obj.http_true_client_ip === 'string' ? obj.http_true_client_ip : null,
        typeof obj.http_x_forwarded_for === 'string' ? obj.http_x_forwarded_for : null,
        typeof obj.x_forwarded_for === 'string' ? obj.x_forwarded_for : null,
        typeof obj.http_x_real_ip === 'string' ? obj.http_x_real_ip : null,
        typeof obj.x_real_ip === 'string' ? obj.x_real_ip : null,
        typeof obj.real_ip === 'string' ? obj.real_ip : null,
        typeof obj.client_ip === 'string' ? obj.client_ip : null,
        typeof obj.remote_addr === 'string' ? obj.remote_addr : null,
        typeof obj.ip === 'string' ? obj.ip : null,
      ]);
      if (!ip) return null;
      const statusNum = Number(obj.status ?? obj.http_status ?? 0);
      const status = Number.isFinite(statusNum) && statusNum >= 100 && statusNum < 600 ? statusNum : undefined;
      const reqStr = typeof obj.request === 'string' ? obj.request : '';
      const reqParts = reqStr.split(/\s+/);
      const method =
        typeof obj.request_method === 'string'
          ? obj.request_method.toUpperCase().slice(0, 12)
          : reqParts[0]?.toUpperCase().slice(0, 12);
      const reqPath =
        typeof obj.request_uri === 'string'
          ? obj.request_uri.slice(0, 180)
          : typeof obj.uri === 'string'
          ? obj.uri.slice(0, 180)
          : reqParts[1]?.slice(0, 180);
      const suspicious = isSuspiciousRequest(`${reqPath ?? ''} ${reqStr}`);
      const isError = (status !== undefined && status >= 400) || suspicious;
      return { ip, method, path: reqPath, status, isError, suspicious };
    } catch {
      // fall through to standard parser
    }
  }

  // Standard / combined / vhost nginx log:
  // 1.2.3.4 - user [date] "GET /path HTTP/1.1" 200 123 "-" "UA" ["X-Forwarded-For"] ["CF-Connecting-IP"]
  const m = trimmed.match(
    /^(\S+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"([A-Z]{2,10})\s+([^"\s]+)[^"]*"\s+(\d{3})\b(.*)$/
  );
  if (m) {
    const rawIp = m[1];
    const method = m[2].slice(0, 12);
    const reqPath = m[3].slice(0, 180);
    const status = Number.parseInt(m[4], 10);
    const rest = m[5] ?? '';

    // Scan all trailing quoted or key=value IP tokens (e.g. "$http_cf_connecting_ip", "$http_x_forwarded_for")
    const extraCandidates: string[] = [];
    for (const qm of rest.matchAll(/"([0-9a-fA-F:.,\s[\]]{7,140})"/g)) {
      extraCandidates.push(qm[1]);
    }
    for (const km of rest.matchAll(
      /\b(?:cf-connecting-ip|x-forwarded-for|x-real-ip|true-client-ip)=([^\s;]+)/gi
    )) {
      extraCandidates.push(km[1]);
    }
    const ip = pickBestIp([...extraCandidates, rawIp]);
    if (!ip) return null;

    const suspicious = isSuspiciousRequest(reqPath) || isSuspiciousRequest(rest);
    const isError = status >= 400 || suspicious;
    return { ip, method, path: reqPath, status, isError, suspicious };
  }

  // Malformed/bad request in access log: 1.2.3.4 - - [date] "\x16\x03..." 400 ...
  const mBad = trimmed.match(/^(\S+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"[^"]*"\s+(\d{3})\b(.*)$/);
  if (mBad) {
    const extraCandidates: string[] = [];
    for (const qm of (mBad[3] ?? '').matchAll(/"([0-9a-fA-F:.,\s[\]]{7,140})"/g)) {
      extraCandidates.push(qm[1]);
    }
    const ip = pickBestIp([...extraCandidates, mBad[1]]);
    if (!ip) return null;
    const status = Number.parseInt(mBad[2], 10);
    return {
      ip,
      status,
      isError: status >= 400,
      suspicious: status === 400 || status === 403 || status === 444,
    };
  }

  return null;
}

export function parseNginxErrorLine(line: string): ParsedServiceLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const cm = trimmed.match(/\bclient:\s*([^,\s]+)/i);
  if (!cm) return null;
  const ip = pickBestIp([cm[1]]);
  if (!ip) return null;
  const rm = trimmed.match(/\brequest:\s*"([A-Z]{2,10})\s+([^"\s]+)/i);
  const method = rm?.[1]?.toUpperCase().slice(0, 12);
  const reqPath = rm?.[2]?.slice(0, 180);
  const suspicious = isSuspiciousRequest(`${reqPath ?? ''} ${trimmed}`);
  return {
    ip,
    method,
    path: reqPath,
    isError: true,
    suspicious,
  };
}

export function parsePm2LogLine(line: string, isErrStream = false): ParsedServiceLine | null {
  const clean = line.replace(ANSI_RE, '').trim();
  if (!clean || clean.length < 7) return null;

  // Strip optional leading [appName] or ISO timestamp so date/version numbers aren't misparsed
  const body = clean
    .replace(/^\[[^\]]{1,64}\]\s*/, '')
    .replace(/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*[:|-]?\s*/, '');

  const cfCandidates: string[] = [];
  const xffCandidates: string[] = [];
  const genericCandidates: string[] = [];

  for (const km of body.matchAll(
    /(?:"?(cf-connecting-ip|true-client-ip|x-forwarded-for|x-real-ip|remoteAddress|remote_addr|clientIp|client_ip|ip)"?\s*[:=]\s*"?([0-9a-fA-F:.,\s[\]]{7,90})"?)/gi
  )) {
    const k = km[1].toLowerCase();
    if (k === 'cf-connecting-ip' || k === 'true-client-ip') cfCandidates.push(km[2]);
    else if (k === 'x-forwarded-for' || k === 'x-real-ip') xffCandidates.push(km[2]);
    else genericCandidates.push(km[2]);
  }

  // Common ::ffff:a.b.c.d pattern in Node/Express
  for (const mm of body.matchAll(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})/gi)) {
    genericCandidates.push(mm[1]);
  }

  // Generic IPv4 addresses (ensure not preceded by 'v' like v1.2.3.4)
  for (const vm of body.matchAll(/(?<![\dv.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d.])/g)) {
    genericCandidates.push(vm[1]);
  }

  // Standalone IPv6 with at least 2 colons and hex groups (skip HH:MM:SS)
  for (const v6m of body.matchAll(
    /(?:^|[\s\[("'])([0-9a-fA-F]{0,4}(?::[0-9a-fA-F]{0,4}){2,7})(?:[\s\])"':,]|$)/g
  )) {
    const tok = v6m[1];
    if (/^\d{2}:\d{2}:\d{2}$/.test(tok)) continue;
    genericCandidates.push(tok);
  }

  const ip = pickBestIp([...cfCandidates, ...xffCandidates, ...genericCandidates]);
  if (!ip) return null;

  const reqMatch = body.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s"'?#]*(?:\?[^\s"']*)?)/i);
  const method = reqMatch?.[1]?.toUpperCase().slice(0, 12);
  const reqPath = reqMatch?.[2]?.slice(0, 180);

  let status: number | undefined;
  const statusMatch =
    body.match(/"(?:status|statusCode)":\s*(\d{3})\b/i) ||
    body.match(/\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+(?:\s+HTTP\/[0-9.]+")?\s+(\d{3})\b/i) ||
    body.match(/\bstatus[=:\s]+(\d{3})\b/i);
  if (statusMatch) {
    const parsed = Number.parseInt(statusMatch[1], 10);
    if (parsed >= 100 && parsed < 600) status = parsed;
  }

  const suspicious = isSuspiciousRequest(`${reqPath ?? ''} ${body}`);
  const isError =
    isErrStream ||
    (status !== undefined && status >= 400) ||
    suspicious ||
    /\b(unauthorized|forbidden|too many requests|rate limit|ebadf|econnreset|attack|blocked)\b/i.test(body);

  return { ip, method, path: reqPath, status, isError, suspicious };
}

function aggregateParsedLines(
  lines: string[],
  source: 'nginx' | 'pm2',
  service: string,
  kind: 'access' | 'error',
  seedOnly: boolean
): ServiceAccessEventInput[] {
  const agg = new Map<string, ServiceAccessEventInput>();

  for (const line of lines) {
    let parsed: ParsedServiceLine | null = null;
    if (source === 'nginx') {
      parsed = kind === 'access' ? parseNginxAccessLine(line) : parseNginxErrorLine(line);
    } else {
      parsed = parsePm2LogLine(line, kind === 'error');
    }
    if (!parsed) continue;

    const key = `${source}|${service}|${parsed.ip}`;
    const prev = agg.get(key);
    if (!prev) {
      agg.set(key, {
        source,
        service,
        ip: parsed.ip,
        count: 1,
        errorCount: parsed.isError ? 1 : 0,
        suspiciousCount: parsed.suspicious ? 1 : 0,
        ...(parsed.method ? { lastMethod: parsed.method } : {}),
        ...(parsed.path ? { lastPath: parsed.path } : {}),
        ...(parsed.status !== undefined ? { lastStatus: parsed.status } : {}),
        seedOnly,
      });
    } else {
      prev.count = (prev.count ?? 1) + 1;
      if (parsed.isError) prev.errorCount = (prev.errorCount ?? 0) + 1;
      if (parsed.suspicious) prev.suspiciousCount = (prev.suspiciousCount ?? 0) + 1;
      if (parsed.method) prev.lastMethod = parsed.method;
      if (parsed.path) prev.lastPath = parsed.path;
      if (parsed.status !== undefined) prev.lastStatus = parsed.status;
    }
  }

  return Array.from(agg.values())
    .sort((a, b) => (b.suspiciousCount ?? 0) - (a.suspiciousCount ?? 0) || (b.count ?? 0) - (a.count ?? 0))
    .slice(0, MAX_AGGREGATED_EVENTS);
}

async function discoverLocalNginxLogFiles(): Promise<DiscoveredLogFile[]> {
  const found = new Map<string, DiscoveredLogFile>();
  const register = (filePath: string, kind: 'access' | 'error', service: string) => {
    const abs = path.resolve(filePath);
    if (!found.has(abs)) {
      found.set(abs, { filePath: abs, source: 'nginx', kind, service });
    }
  };

  register('/var/log/nginx/access.log', 'access', 'nginx');
  register('/var/log/nginx/error.log', 'error', 'nginx');

  // Scan nginx configs for custom access_log / error_log paths
  const confFiles: string[] = ['/etc/nginx/nginx.conf'];
  for (const dir of ['/etc/nginx/sites-enabled', '/etc/nginx/conf.d', '/etc/nginx/vhost', '/etc/nginx/vhosts']) {
    try {
      const ents = await fs.readdir(dir);
      for (const ent of ents.slice(0, 40)) {
        confFiles.push(path.join(dir, ent));
      }
    } catch {
      // ignore missing dirs
    }
  }

  for (const cf of confFiles) {
    try {
      const txt = await fs.readFile(cf, 'utf8');
      for (const ln of txt.split('\n')) {
        const stripped = ln.replace(/#.*$/, '').trim();
        const am = stripped.match(/^access_log\s+([^\s;]+)/i);
        if (am && am[1] !== 'off' && am[1].startsWith('/')) {
          register(am[1], 'access', path.basename(cf, '.conf'));
        }
        const em = stripped.match(/^error_log\s+([^\s;]+)/i);
        if (em && em[1] !== 'off' && em[1] !== 'stderr' && em[1].startsWith('/')) {
          register(em[1], 'error', path.basename(cf, '.conf'));
        }
      }
    } catch {
      // ignore unreadable configs
    }
  }

  // Filter to files that actually exist and are readable
  const existing: DiscoveredLogFile[] = [];
  for (const cand of found.values()) {
    try {
      const st = await fs.stat(cand.filePath);
      if (st.isFile()) existing.push(cand);
    } catch {
      // ignore missing log files
    }
  }

  // Fallback to local simulated logs if no system nginx logs exist
  if (existing.length === 0) {
    const localAccess = path.resolve(process.cwd(), 'data', 'logs', 'access.log');
    const localError = path.resolve(process.cwd(), 'data', 'logs', 'error.log');
    for (const [fp, kind] of [
      [localAccess, 'access'],
      [localError, 'error'],
    ] as const) {
      try {
        const st = await fs.stat(fp);
        if (st.isFile()) existing.push({ filePath: fp, source: 'nginx', kind, service: 'nginx' });
      } catch {
        // ignore
      }
    }
  }

  return existing.slice(0, 24);
}

async function discoverLocalPm2LogFiles(): Promise<DiscoveredLogFile[]> {
  const found = new Map<string, DiscoveredLogFile>();
  const dirs = new Set<string>([
    path.join(os.homedir(), '.pm2', 'logs'),
    '/root/.pm2/logs',
    path.resolve(process.cwd(), 'data', 'pm2-logs'),
  ]);

  try {
    const homeEnts = await fs.readdir('/home');
    for (const u of homeEnts.slice(0, 8)) {
      dirs.add(path.join('/home', u, '.pm2', 'logs'));
    }
  } catch {
    // ignore
  }

  for (const dir of dirs) {
    try {
      const ents = await fs.readdir(dir);
      for (const f of ents.slice(0, 30)) {
        const abs = path.join(dir, f);
        if (f.endsWith('-out.log') || f === 'out.log') {
          const svc = f === 'out.log' ? 'pm2' : f.slice(0, -8).replace(/-\d+$/, '') || 'pm2';
          if (!found.has(abs)) found.set(abs, { filePath: abs, source: 'pm2', kind: 'access', service: svc });
        } else if (f.endsWith('-error.log') || f === 'error.log') {
          const svc = f === 'error.log' ? 'pm2' : f.slice(0, -10).replace(/-\d+$/, '') || 'pm2';
          if (!found.has(abs)) found.set(abs, { filePath: abs, source: 'pm2', kind: 'error', service: svc });
        }
      }
    } catch {
      // ignore missing pm2 log dirs
    }
  }

  return Array.from(found.values()).slice(0, 24);
}

async function getDiscoveredLocalLogsCached(): Promise<DiscoveredLogFile[]> {
  const now = Date.now();
  if (cachedLogFiles && now - cachedLogFiles.ts < LOG_DISCOVERY_TTL_MS) {
    return cachedLogFiles.files;
  }
  const [nginxFiles, pm2Files] = await Promise.all([
    discoverLocalNginxLogFiles(),
    discoverLocalPm2LogFiles(),
  ]);
  const files = [...nginxFiles, ...pm2Files];
  cachedLogFiles = { ts: now, files };
  return files;
}

async function readAppendedLines(filePath: string): Promise<{ lines: string[]; seedOnly: boolean }> {
  let st;
  try {
    st = await fs.stat(filePath);
    if (!st.isFile()) return { lines: [], seedOnly: false };
  } catch {
    return { lines: [], seedOnly: false };
  }

  const prev = localFileCursors.get(filePath);
  if (!prev) {
    const start = Math.max(0, st.size - FIRST_SEED_BYTES);
    const len = st.size - start;
    localFileCursors.set(filePath, { ino: st.ino, offset: st.size, seeded: true });
    if (len <= 0) return { lines: [], seedOnly: true };
    const fh = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, start);
      const lines = buf.toString('utf8').split('\n').filter((x) => x.trim().length > 0);
      return { lines: start > 0 ? lines.slice(1) : lines, seedOnly: true };
    } finally {
      await fh.close();
    }
  }

  let readFrom = prev.offset;
  if (st.ino !== prev.ino || st.size < prev.offset) {
    // Rotated or truncated log file
    readFrom = 0;
  }

  if (st.size <= readFrom) {
    localFileCursors.set(filePath, { ino: st.ino, offset: st.size, seeded: true });
    return { lines: [], seedOnly: false };
  }

  const readStart = Math.max(readFrom, st.size - MAX_READ_PER_TICK_BYTES);
  const len = st.size - readStart;
  localFileCursors.set(filePath, { ino: st.ino, offset: st.size, seeded: true });

  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, readStart);
    const lines = buf.toString('utf8').split('\n').filter((x) => x.trim().length > 0);
    return { lines: readStart > readFrom ? lines.slice(1) : lines, seedOnly: false };
  } finally {
    await fh.close();
  }
}

export async function pollLocalServiceAccessEvents(): Promise<ServiceAccessEventInput[]> {
  const files = await getDiscoveredLocalLogsCached();
  if (files.length === 0) return [];

  const allEvents: ServiceAccessEventInput[] = [];
  for (const f of files) {
    try {
      const { lines, seedOnly } = await readAppendedLines(f.filePath);
      if (lines.length === 0) continue;
      const evs = aggregateParsedLines(lines, f.source, f.service, f.kind, seedOnly);
      allEvents.push(...evs);
    } catch {
      // ignore transient read failure
    }
  }
  return allEvents.slice(0, MAX_AGGREGATED_EVENTS);
}

function diffTailLines(streamKey: string, nextLines: string[]): { lines: string[]; seedOnly: boolean } {
  const cleanNext = nextLines.map((x) => x.trim()).filter(Boolean).slice(-150);
  const prev = snapshotTailHistory.get(streamKey);
  if (!prev) {
    snapshotTailHistory.set(streamKey, cleanNext);
    return { lines: cleanNext, seedOnly: true };
  }
  if (cleanNext.length === 0) return { lines: [], seedOnly: false };

  // Find longest overlap where suffix of prev matches prefix of cleanNext
  let overlap = 0;
  const maxCheck = Math.min(prev.length, cleanNext.length);
  for (let k = maxCheck; k >= 1; k--) {
    let match = true;
    const prevOffset = prev.length - k;
    for (let i = 0; i < k; i++) {
      if (prev[prevOffset + i] !== cleanNext[i]) {
        match = false;
        break;
      }
    }
    if (match) {
      overlap = k;
      break;
    }
  }

  snapshotTailHistory.set(streamKey, cleanNext);
  return { lines: cleanNext.slice(overlap), seedOnly: false };
}

export function extractServiceAccessEventsFromToolsSnapshot(
  nodeId: string,
  tools: ServerToolsSnapshot
): ServiceAccessEventInput[] {
  const events: ServiceAccessEventInput[] = [];

  if (Array.isArray(tools.nginxAccessTail) && tools.nginxAccessTail.length > 0) {
    const diff = diffTailLines(`${nodeId}|nginx-access`, tools.nginxAccessTail);
    if (diff.lines.length > 0) {
      events.push(...aggregateParsedLines(diff.lines, 'nginx', 'nginx', 'access', diff.seedOnly));
    }
  }

  if (Array.isArray(tools.nginxErrorTail) && tools.nginxErrorTail.length > 0) {
    const diff = diffTailLines(`${nodeId}|nginx-error`, tools.nginxErrorTail);
    if (diff.lines.length > 0) {
      events.push(...aggregateParsedLines(diff.lines, 'nginx', 'nginx', 'error', diff.seedOnly));
    }
  }

  if (tools.pm2AppLogs && Object.keys(tools.pm2AppLogs).length > 0) {
    for (const [appName, appLogs] of Object.entries(tools.pm2AppLogs)) {
      if (Array.isArray(appLogs.outTail) && appLogs.outTail.length > 0) {
        const diff = diffTailLines(`${nodeId}|pm2-out|${appName}`, appLogs.outTail);
        if (diff.lines.length > 0) {
          events.push(...aggregateParsedLines(diff.lines, 'pm2', appName, 'access', diff.seedOnly));
        }
      }
      if (Array.isArray(appLogs.errTail) && appLogs.errTail.length > 0) {
        const diff = diffTailLines(`${nodeId}|pm2-err|${appName}`, appLogs.errTail);
        if (diff.lines.length > 0) {
          events.push(...aggregateParsedLines(diff.lines, 'pm2', appName, 'error', diff.seedOnly));
        }
      }
    }
  } else {
    if (Array.isArray(tools.pm2OutTail) && tools.pm2OutTail.length > 0) {
      const diff = diffTailLines(`${nodeId}|pm2-out`, tools.pm2OutTail);
      if (diff.lines.length > 0) {
        events.push(...aggregateParsedLines(diff.lines, 'pm2', 'pm2', 'access', diff.seedOnly));
      }
    }
    if (Array.isArray(tools.pm2ErrorTail) && tools.pm2ErrorTail.length > 0) {
      const diff = diffTailLines(`${nodeId}|pm2-err`, tools.pm2ErrorTail);
      if (diff.lines.length > 0) {
        events.push(...aggregateParsedLines(diff.lines, 'pm2', 'pm2', 'error', diff.seedOnly));
      }
    }
  }

  // Prune snapshotTailHistory entries if map gets overly large
  if (snapshotTailHistory.size > 500) {
    const keys = Array.from(snapshotTailHistory.keys()).slice(0, 100);
    for (const k of keys) snapshotTailHistory.delete(k);
  }

  return events.slice(0, MAX_AGGREGATED_EVENTS);
}

export function clearNodeServiceTailHistory(nodeId: string): void {
  const prefix = `${nodeId}|`;
  for (const key of snapshotTailHistory.keys()) {
    if (key.startsWith(prefix)) snapshotTailHistory.delete(key);
  }
}
