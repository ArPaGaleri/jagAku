import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import type {
  UptimeCheckStatus,
  UptimeDomainExpiryInfo,
  UptimeHeartbeat,
  UptimeMonitorSummary,
  UptimeMonitorType,
  UptimeSslInfo,
} from '../src/types/system.ts';
import { dispatchDomainAlert } from './alertService.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPTIME_FILE = path.join(DATA_DIR, 'uptime-monitors.json');
const MAX_HEARTBEATS = 60;
const SSL_ALERT_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const DOMAIN_EXPIRY_TTL_MS = 12 * 60 * 60 * 1000;
const DOMAIN_EXPIRY_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const RDAP_BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;

interface StoredUptimeMonitor {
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
  domainAlertDays?: number;
  manualDomainExpiresAt?: string;
  status: UptimeCheckStatus;
  lastCheckedAt: string | null;
  latencyMs: number | null;
  sslInfo: UptimeSslInfo | null;
  domainInfo?: UptimeDomainExpiryInfo | null;
  lastError: string | null;
  heartbeats: UptimeHeartbeat[];
  lastSslAlertAt?: number;
  lastDomainExpiryAlertAt?: number;
  inDownAlert?: boolean;
  createdAt: string;
}

let cachedMonitors: StoredUptimeMonitor[] | null = null;
const checkingNow = new Set<string>();
let persistPromise: Promise<void> | null = null;
let rdapBootstrapCache: { fetchedAt: number; map: Map<string, string> } | null = null;

const BUILTIN_RDAP_ENDPOINTS: Record<string, string> = {
  com: 'https://rdap.verisign.com/com/v1/',
  net: 'https://rdap.verisign.com/net/v1/',
  org: 'https://rdap.publicinterestregistry.org/rdap/',
  id: 'https://rdap.pandi.id/rdap/',
  io: 'https://rdap.identitydigital.services/rdap/',
  info: 'https://rdap.identitydigital.services/rdap/',
  pro: 'https://rdap.identitydigital.services/rdap/',
  cloud: 'https://rdap.identitydigital.services/rdap/',
  dev: 'https://pubapi.registry.google/rdap/',
  app: 'https://pubapi.registry.google/rdap/',
  page: 'https://pubapi.registry.google/rdap/',
  xyz: 'https://rdap.centralnic.com/xyz/',
  site: 'https://rdap.centralnic.com/site/',
  online: 'https://rdap.centralnic.com/online/',
  store: 'https://rdap.centralnic.com/store/',
  tech: 'https://rdap.centralnic.com/tech/',
  co: 'https://rdap.registry.co/rdap/',
  me: 'https://rdap.identitydigital.services/rdap/',
  biz: 'https://rdap.nic.biz/',
};

const MULTI_LEVEL_TLDS = new Set([
  'co.id',
  'or.id',
  'ac.id',
  'sch.id',
  'go.id',
  'mil.id',
  'web.id',
  'my.id',
  'biz.id',
  'ponpes.id',
  'net.id',
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.sg',
  'com.my',
  'net.my',
  'org.my',
  'com.br',
  'co.nz',
  'co.kr',
  'com.tw',
  'com.hk',
  'com.cn',
  'eu.org',
  'js.org',
]);

function extractTargetHostname(target: string, type: UptimeMonitorType): string | null {
  try {
    const raw = target.trim();
    if (!raw) return null;
    if (type === 'http' || type === 'keyword') {
      return new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    }
    if (type === 'tcp') {
      const idx = raw.lastIndexOf(':');
      const h = idx > 0 ? raw.slice(0, idx) : raw;
      return h.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    }
    return raw.toLowerCase().replace(/^https?:\/\//i, '').split('/')[0].trim().replace(/\.$/, '');
  } catch {
    return null;
  }
}

function extractRootDomain(target: string, type: UptimeMonitorType): string | null {
  const host = extractTargetHostname(target, type);
  if (!host || net.isIP(host) !== 0) return null;
  const parts = host.split('.').filter(Boolean);
  if (parts.length < 2) return null;
  if (parts.length >= 3) {
    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (MULTI_LEVEL_TLDS.has(lastTwo)) {
      return parts.slice(-3).join('.');
    }
  }
  return parts.slice(-2).join('.');
}

function parseManualDateIso(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T23:59:59.000Z`
    : trimmed;
  const ms = Date.parse(isoCandidate);
  if (!Number.isFinite(ms)) {
    throw new Error('Format tanggal expired domain tidak valid (gunakan YYYY-MM-DD).');
  }
  return new Date(ms).toISOString();
}

function computeDaysRemaining(expiresAt?: string): number | undefined {
  if (!expiresAt) return undefined;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return undefined;
  return Math.floor((ms - Date.now()) / (1000 * 60 * 60 * 24));
}

function buildEffectiveDomainInfo(m: StoredUptimeMonitor): UptimeDomainExpiryInfo | null {
  const rootDomain = extractRootDomain(m.target, m.type);
  if (m.manualDomainExpiresAt) {
    const daysRemaining = computeDaysRemaining(m.manualDomainExpiresAt);
    return {
      domain: rootDomain || m.domainInfo?.domain || extractTargetHostname(m.target, m.type) || m.target,
      expiresAt: m.manualDomainExpiresAt,
      daysRemaining,
      registrar: m.domainInfo?.registrar,
      registeredAt: m.domainInfo?.registeredAt,
      source: 'manual',
      checkedAt: m.domainInfo?.checkedAt ?? new Date().toISOString(),
    };
  }
  if (!m.domainInfo) return null;
  const daysRemaining = computeDaysRemaining(m.domainInfo.expiresAt);
  return {
    ...m.domainInfo,
    ...(daysRemaining !== undefined ? { daysRemaining } : {}),
  };
}

function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIP(ipRaw: string): boolean {
  const ip = ipRaw.toLowerCase();
  if (net.isIPv4(ip)) return isBlockedIPv4(ip);
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fe80:')) return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('ff')) return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIPv4(mapped)) return isBlockedIPv4(mapped);
    }
    return false;
  }
  return true;
}

function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return (
    !h ||
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata.google.internal'
  );
}

async function resolvePublicHost(hostRaw: string): Promise<string> {
  const host = hostRaw.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isBlockedHostname(host)) {
    throw new Error('Host lokal/internal atau metadata diblokir demi keamanan SSRF.');
  }

  if (net.isIP(host)) {
    if (isBlockedIP(host)) {
      throw new Error('Alamat IP privat, loopback, atau metadata tidak diizinkan.');
    }
    return host;
  }

  let records: { address: string; family: number }[] = [];
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`DNS gagal me-resolve domain "${host}".`);
  }
  if (!records || records.length === 0) {
    throw new Error(`Domain "${host}" tidak memiliki record DNS.`);
  }
  for (const r of records) {
    if (isBlockedIP(r.address)) {
      throw new Error('Domain mengarah ke alamat IP privat/loopback yang diblokir.');
    }
  }
  return records[0].address;
}

export async function normalizeAndValidateTarget(
  rawTarget: string,
  type: UptimeMonitorType
): Promise<{ normalizedTarget: string; host: string; port?: number; url?: URL }> {
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.length > 300) {
    throw new Error('Target domain atau host tidak valid.');
  }

  if (type === 'http' || type === 'keyword') {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error('Format URL tidak valid (contoh: https://domainanda.com).');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Protokol URL harus http:// atau https://.');
    }
    if (parsed.username || parsed.password) {
      throw new Error('URL tidak boleh mengandung kredensial user:pass.');
    }
    await resolvePublicHost(parsed.hostname);
    return { normalizedTarget: parsed.toString(), host: parsed.hostname, url: parsed };
  }

  if (type === 'tcp') {
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon <= 0) {
      throw new Error('Target TCP wajib berformat host:port (contoh: api.domain.com:443).');
    }
    const host = trimmed.slice(0, lastColon).trim();
    const port = Number(trimmed.slice(lastColon + 1).trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Port TCP harus angka 1–65535.');
    }
    await resolvePublicHost(host);
    return { normalizedTarget: `${host}:${port}`, host, port };
  }

  // DNS monitor
  const host = trimmed.replace(/^https?:\/\//i, '').split('/')[0].trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]{1,252}$/.test(host) || host.includes('..')) {
    throw new Error('Nama domain DNS tidak valid (contoh: domainanda.com).');
  }
  await resolvePublicHost(host);
  return { normalizedTarget: host, host };
}

async function readMonitors(): Promise<StoredUptimeMonitor[]> {
  if (cachedMonitors) return cachedMonitors;
  try {
    const raw = await fs.readFile(UPTIME_FILE, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    cachedMonitors = Array.isArray(parsed) ? (parsed as StoredUptimeMonitor[]) : [];
    return cachedMonitors;
  } catch {
    cachedMonitors = [];
    return cachedMonitors;
  }
}

async function persistMonitors(monitors: StoredUptimeMonitor[]): Promise<void> {
  cachedMonitors = monitors;
  if (persistPromise) {
    await persistPromise;
  }
  persistPromise = (async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(UPTIME_FILE, JSON.stringify(monitors, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  })();
  try {
    await persistPromise;
  } finally {
    persistPromise = null;
  }
}

function toSummary(m: StoredUptimeMonitor): UptimeMonitorSummary {
  const beats = m.heartbeats.slice(-MAX_HEARTBEATS);
  const upCount = beats.filter((b) => b.status === 'up' || b.status === 'degraded').length;
  const uptime24hPercent =
    beats.length > 0 ? Number(((upCount / beats.length) * 100).toFixed(2)) : 100;
  const validLatencies = beats
    .filter((b) => b.status !== 'down' && b.latencyMs > 0)
    .map((b) => b.latencyMs);
  const avgLatencyMs =
    validLatencies.length > 0
      ? Math.round(validLatencies.reduce((a, b) => a + b, 0) / validLatencies.length)
      : null;
  const effectiveDomainInfo = buildEffectiveDomainInfo(m);

  return {
    id: m.id,
    name: m.name,
    type: m.type,
    target: m.target,
    intervalSeconds: m.intervalSeconds,
    timeoutMs: m.timeoutMs,
    keyword: m.keyword,
    expectedStatus: m.expectedStatus,
    paused: m.paused,
    notifyTelegram: m.notifyTelegram,
    sslAlertDays: m.sslAlertDays,
    domainAlertDays: m.domainAlertDays ?? 30,
    ...(m.manualDomainExpiresAt ? { manualDomainExpiresAt: m.manualDomainExpiresAt } : {}),
    status: m.paused ? 'paused' : m.status,
    lastCheckedAt: m.lastCheckedAt,
    latencyMs: m.latencyMs,
    avgLatencyMs,
    uptime24hPercent,
    certDaysRemaining: m.sslInfo?.daysRemaining ?? null,
    sslInfo: m.sslInfo,
    domainDaysRemaining: effectiveDomainInfo?.daysRemaining ?? null,
    domainInfo: effectiveDomainInfo,
    lastError: m.lastError,
    heartbeats: beats,
  };
}

async function inspectSslCertificate(
  safeIp: string,
  servername: string,
  port: number
): Promise<UptimeSslInfo> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host: safeIp,
        port,
        servername,
        rejectUnauthorized: false,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          const authorized = socket.authorized;
          const authErr = socket.authorizationError ? String(socket.authorizationError) : undefined;
          socket.end();

          if (!cert || !cert.valid_to) {
            resolve({ valid: false, error: 'Sertifikat TLS tidak terbaca.' });
            return;
          }

          const validToDate = new Date(cert.valid_to);
          const daysRemaining = Math.floor(
            (validToDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
          );
          const issuerObj = cert.issuer as unknown as Record<string, string | undefined> | undefined;
          const subjectObj = cert.subject as unknown as Record<string, string | undefined> | undefined;

          resolve({
            valid: authorized && daysRemaining >= 0,
            issuer: issuerObj?.O || issuerObj?.CN || 'Unknown CA',
            subject: subjectObj?.CN || servername,
            validTo: validToDate.toISOString(),
            daysRemaining,
            error: !authorized ? authErr : undefined,
          });
        } catch (err) {
          socket.destroy();
          resolve({ valid: false, error: (err as Error).message });
        }
      }
    );

    socket.setTimeout(4500, () => {
      socket.destroy();
      resolve({ valid: false, error: 'Timeout saat memeriksa sertifikat SSL.' });
    });

    socket.on('error', (err) => {
      resolve({ valid: false, error: err.message });
    });
  });
}

async function getRdapBaseForTld(tld: string): Promise<string | null> {
  const key = tld.toLowerCase();
  if (rdapBootstrapCache && Date.now() - rdapBootstrapCache.fetchedAt < RDAP_BOOTSTRAP_TTL_MS) {
    const hit = rdapBootstrapCache.map.get(key);
    if (hit) return hit;
  }

  if (BUILTIN_RDAP_ENDPOINTS[key]) {
    return BUILTIN_RDAP_ENDPOINTS[key];
  }

  try {
    const res = await fetch('https://data.iana.org/rdap/dns.json', {
      headers: { Accept: 'application/json', 'User-Agent': 'jagAku-DomainMonitor/1.0' },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const json = (await res.json()) as { services?: [string[], string[]][] };
      const map = new Map<string, string>();
      for (const svc of json.services ?? []) {
        const tlds = Array.isArray(svc?.[0]) ? svc[0] : [];
        const urls = Array.isArray(svc?.[1]) ? svc[1] : [];
        const base = urls.find((u) => typeof u === 'string' && u.startsWith('https://')) || urls[0];
        if (!base) continue;
        const normalizedBase = base.endsWith('/') ? base : `${base}/`;
        for (const t of tlds) {
          if (typeof t === 'string' && t.trim()) {
            map.set(t.trim().toLowerCase(), normalizedBase);
          }
        }
      }
      if (map.size > 0) {
        rdapBootstrapCache = { fetchedAt: Date.now(), map };
        return map.get(key) ?? null;
      }
    }
  } catch {
    // ignore bootstrap fetch error and fall back to rdap.org
  }

  return null;
}

function parseRdapPayload(domain: string, data: Record<string, unknown>): UptimeDomainExpiryInfo {
  const events = Array.isArray(data.events) ? (data.events as Record<string, unknown>[]) : [];
  let expiresAt: string | undefined;
  let registeredAt: string | undefined;

  for (const ev of events) {
    const action = String(ev?.eventAction || '').toLowerCase();
    const dateRaw = typeof ev?.eventDate === 'string' ? ev.eventDate.trim() : '';
    if (!dateRaw) continue;
    const ms = Date.parse(dateRaw);
    if (!Number.isFinite(ms)) continue;
    const iso = new Date(ms).toISOString();
    if ((action === 'expiration' || action === 'soft expiration') && !expiresAt) {
      expiresAt = iso;
    } else if (action === 'registration' && !registeredAt) {
      registeredAt = iso;
    }
  }

  let registrar: string | undefined;
  const entities = Array.isArray(data.entities) ? (data.entities as Record<string, unknown>[]) : [];
  for (const ent of entities) {
    const roles = Array.isArray(ent?.roles)
      ? ent.roles.map((r) => String(r).toLowerCase())
      : [];
    if (!roles.includes('registrar')) continue;
    const vcard = Array.isArray(ent?.vcardArray) ? ent.vcardArray : null;
    const props = vcard && Array.isArray(vcard[1]) ? (vcard[1] as unknown[]) : [];
    for (const p of props) {
      if (Array.isArray(p) && p[0] === 'fn' && typeof p[3] === 'string' && p[3].trim()) {
        registrar = p[3].trim().slice(0, 96);
        break;
      }
    }
    if (!registrar && typeof ent?.handle === 'string' && ent.handle.trim()) {
      registrar = ent.handle.trim().slice(0, 96);
    }
    if (registrar) break;
  }

  const daysRemaining = computeDaysRemaining(expiresAt);
  return {
    domain,
    ...(expiresAt ? { expiresAt } : {}),
    ...(daysRemaining !== undefined ? { daysRemaining } : {}),
    ...(registrar ? { registrar } : {}),
    ...(registeredAt ? { registeredAt } : {}),
    source: 'rdap',
    checkedAt: new Date().toISOString(),
    ...(!expiresAt ? { error: 'Data tanggal kedaluwarsa tidak tersedia di RDAP.' } : {}),
  };
}

async function inspectDomainExpiry(domain: string): Promise<UptimeDomainExpiryInfo> {
  const tld = domain.split('.').pop()?.toLowerCase() ?? '';
  const rdapBase = tld ? await getRdapBaseForTld(tld) : null;
  const endpoints = [
    ...(rdapBase ? [`${rdapBase}domain/${encodeURIComponent(domain)}`] : []),
    `https://rdap.org/domain/${encodeURIComponent(domain)}`,
  ];

  let lastErr = 'Lookup RDAP tidak tersedia untuk TLD ini.';
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: {
          Accept: 'application/rdap+json, application/json',
          'User-Agent': 'jagAku-DomainMonitor/1.0',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        lastErr = `RDAP HTTP ${res.status}`;
        continue;
      }
      const json = (await res.json()) as Record<string, unknown>;
      const parsed = parseRdapPayload(domain, json);
      if (parsed.expiresAt || parsed.registrar) {
        return parsed;
      }
      lastErr = parsed.error || lastErr;
    } catch (err) {
      lastErr = (err as Error).message || lastErr;
    }
  }

  return {
    domain,
    source: 'rdap',
    checkedAt: new Date().toISOString(),
    error: lastErr,
  };
}

async function probeHttpMonitor(
  monitor: StoredUptimeMonitor
): Promise<{ beat: UptimeHeartbeat; sslInfo: UptimeSslInfo | null; error: string | null }> {
  const started = performance.now();
  let currentUrl = new URL(monitor.target);
  let hops = 0;
  let lastSafeIp = await resolvePublicHost(currentUrl.hostname);
  let sslInfo: UptimeSslInfo | null = null;

  while (true) {
    lastSafeIp = await resolvePublicHost(currentUrl.hostname);
    if (currentUrl.protocol === 'https:' && !sslInfo) {
      const tlsPort = currentUrl.port ? Number(currentUrl.port) : 443;
      sslInfo = await inspectSslCertificate(lastSafeIp, currentUrl.hostname, tlsPort);
    }

    const res = await fetch(currentUrl.toString(), {
      method: monitor.type === 'keyword' ? 'GET' : 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'jagAku-UptimeMonitor/1.0',
        Accept: 'text/html,application/json,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(monitor.timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc && hops < 3) {
        hops++;
        currentUrl = new URL(loc, currentUrl);
        if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
          throw new Error('Redirect mengarah ke protokol tidak aman.');
        }
        continue;
      }
    }

    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    const expected = monitor.expectedStatus ?? 0;
    const statusOk =
      expected > 0 ? res.status === expected : res.status >= 200 && res.status < 400;

    if (!statusOk) {
      const msg = `HTTP ${res.status} (${res.statusText || 'Error'})`;
      return {
        beat: {
          timestamp: new Date().toISOString(),
          status: 'down',
          latencyMs,
          statusCode: res.status,
          message: msg,
        },
        sslInfo,
        error: msg,
      };
    }

    if (monitor.type === 'keyword' && monitor.keyword?.trim()) {
      const bodyText = (await res.text()).slice(0, 200_000);
      if (!bodyText.includes(monitor.keyword.trim())) {
        const msg = `Kata kunci "${monitor.keyword.trim()}" tidak ditemukan di halaman`;
        return {
          beat: {
            timestamp: new Date().toISOString(),
            status: 'down',
            latencyMs,
            statusCode: res.status,
            message: msg,
          },
          sslInfo,
          error: msg,
        };
      }
    }

    const isDegraded =
      latencyMs > Math.max(2500, monitor.timeoutMs * 0.7) ||
      (sslInfo !== null && (!sslInfo.valid || (sslInfo.daysRemaining ?? 99) < 0));

    const msg = `HTTP ${res.status} OK${hops > 0 ? ` (${hops} redirect)` : ''}`;
    return {
      beat: {
        timestamp: new Date().toISOString(),
        status: isDegraded ? 'degraded' : 'up',
        latencyMs,
        statusCode: res.status,
        message: isDegraded && sslInfo && !sslInfo.valid ? 'SSL bermasalah' : msg,
      },
      sslInfo,
      error: isDegraded && sslInfo && !sslInfo.valid ? sslInfo.error || 'Sertifikat SSL tidak valid' : null,
    };
  }
}

async function probeTcpMonitor(
  monitor: StoredUptimeMonitor
): Promise<{ beat: UptimeHeartbeat; sslInfo: UptimeSslInfo | null; error: string | null }> {
  const lastColon = monitor.target.lastIndexOf(':');
  const host = monitor.target.slice(0, lastColon);
  const port = Number(monitor.target.slice(lastColon + 1));
  const safeIp = await resolvePublicHost(host);
  const started = performance.now();

  return new Promise((resolve) => {
    const socket = net.createConnection({ host: safeIp, port });
    socket.setTimeout(monitor.timeoutMs);

    socket.on('connect', () => {
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      socket.destroy();
      resolve({
        beat: {
          timestamp: new Date().toISOString(),
          status: latencyMs > 2500 ? 'degraded' : 'up',
          latencyMs,
          message: `TCP port ${port} terbuka`,
        },
        sslInfo: null,
        error: null,
      });
    });

    socket.on('timeout', () => {
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      socket.destroy();
      const msg = `TCP timeout ke port ${port}`;
      resolve({
        beat: { timestamp: new Date().toISOString(), status: 'down', latencyMs, message: msg },
        sslInfo: null,
        error: msg,
      });
    });

    socket.on('error', (err) => {
      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      socket.destroy();
      resolve({
        beat: {
          timestamp: new Date().toISOString(),
          status: 'down',
          latencyMs,
          message: err.message,
        },
        sslInfo: null,
        error: err.message,
      });
    });
  });
}

async function probeDnsMonitor(
  monitor: StoredUptimeMonitor
): Promise<{ beat: UptimeHeartbeat; sslInfo: UptimeSslInfo | null; error: string | null }> {
  const started = performance.now();
  const host = monitor.target;
  if (isBlockedHostname(host)) {
    throw new Error('Domain internal diblokir.');
  }

  let answers: string[] = [];
  try {
    answers = await dns.resolve4(host);
  } catch {
    try {
      answers = await dns.resolve6(host);
    } catch {
      answers = [];
    }
  }
  const latencyMs = Math.max(1, Math.round(performance.now() - started));
  if (answers.length === 0) {
    const msg = `Record DNS A/AAAA untuk ${host} tidak ditemukan`;
    return {
      beat: { timestamp: new Date().toISOString(), status: 'down', latencyMs, message: msg },
      sslInfo: null,
      error: msg,
    };
  }
  for (const ip of answers) {
    if (isBlockedIP(ip)) {
      throw new Error('Record DNS mengarah ke IP privat/loopback yang diblokir.');
    }
  }
  return {
    beat: {
      timestamp: new Date().toISOString(),
      status: 'up',
      latencyMs,
      message: `Resolved: ${answers.slice(0, 3).join(', ')}`,
    },
    sslInfo: null,
    error: null,
  };
}

async function runSingleCheck(
  monitorId: string,
  options: { forceDomainCheck?: boolean } = {}
): Promise<UptimeMonitorSummary | null> {
  if (checkingNow.has(monitorId)) return null;
  checkingNow.add(monitorId);
  try {
    const monitors = await readMonitors();
    const idx = monitors.findIndex((m) => m.id === monitorId);
    if (idx === -1) return null;
    const monitor = monitors[idx];

    const rootDomain = extractRootDomain(monitor.target, monitor.type);
    const domainCheckedAtMs = monitor.domainInfo?.checkedAt
      ? Date.parse(monitor.domainInfo.checkedAt)
      : 0;
    const domainAgeMs = Number.isFinite(domainCheckedAtMs) ? Date.now() - domainCheckedAtMs : Infinity;
    const shouldCheckRdap =
      Boolean(rootDomain) &&
      !monitor.manualDomainExpiresAt &&
      (!monitor.domainInfo ||
        monitor.domainInfo.domain !== rootDomain ||
        domainAgeMs >= DOMAIN_EXPIRY_TTL_MS ||
        (Boolean(options.forceDomainCheck) && domainAgeMs >= 60_000));

    let result: { beat: UptimeHeartbeat; sslInfo: UptimeSslInfo | null; error: string | null };
    const probePromise = (async () => {
      if (monitor.type === 'tcp') {
        return probeTcpMonitor(monitor);
      }
      if (monitor.type === 'dns') {
        return probeDnsMonitor(monitor);
      }
      return probeHttpMonitor(monitor);
    })();

    const rdapPromise =
      shouldCheckRdap && rootDomain
        ? inspectDomainExpiry(rootDomain).catch(
            (err): UptimeDomainExpiryInfo => ({
              domain: rootDomain,
              source: 'rdap',
              checkedAt: new Date().toISOString(),
              error: (err as Error).message,
            })
          )
        : Promise.resolve(null);

    const [probeSettled, rdapRes] = await Promise.allSettled([probePromise, rdapPromise]);
    if (probeSettled.status === 'fulfilled') {
      result = probeSettled.value;
    } else {
      const msg =
        (probeSettled.reason as Error)?.message || 'Gagal melakukan pemeriksaan domain';
      result = {
        beat: {
          timestamp: new Date().toISOString(),
          status: 'down',
          latencyMs: 0,
          message: msg,
        },
        sslInfo: monitor.sslInfo,
        error: msg,
      };
    }

    if (rdapSettledHasData(rdapRes)) {
      const nextRdap = rdapRes.value;
      // Preserve previously discovered expiresAt if a transient RDAP error occurs
      if (
        !nextRdap.expiresAt &&
        monitor.domainInfo?.domain === nextRdap.domain &&
        monitor.domainInfo.expiresAt
      ) {
        monitor.domainInfo = {
          ...monitor.domainInfo,
          checkedAt: nextRdap.checkedAt,
          error: nextRdap.error,
        };
      } else {
        monitor.domainInfo = nextRdap;
      }
    }

    const prevStatus = monitor.status;
    monitor.status = result.beat.status;
    monitor.lastCheckedAt = result.beat.timestamp;
    monitor.latencyMs = result.beat.latencyMs;
    if (result.sslInfo !== null) {
      monitor.sslInfo = result.sslInfo;
    }
    monitor.lastError = result.error;
    monitor.heartbeats = [...monitor.heartbeats, result.beat].slice(-MAX_HEARTBEATS);

    // Trigger Telegram & PWA transition alerts
    if (result.beat.status === 'down' && prevStatus !== 'down') {
      monitor.inDownAlert = true;
      await dispatchDomainAlert({
        monitorId: monitor.id,
        monitorName: monitor.name,
        target: monitor.target,
        eventKind: 'down',
        valueLabel: result.beat.statusCode ? `HTTP ${result.beat.statusCode}` : 'DOWN',
        thresholdLabel: 'Online',
        detail: result.error || 'Endpoint tidak merespons',
        notifyTelegram: monitor.notifyTelegram,
      });
    } else if (
      (result.beat.status === 'up' || result.beat.status === 'degraded') &&
      monitor.inDownAlert
    ) {
      monitor.inDownAlert = false;
      await dispatchDomainAlert({
        monitorId: monitor.id,
        monitorName: monitor.name,
        target: monitor.target,
        eventKind: 'recovery',
        valueLabel: `Online (${result.beat.latencyMs} ms)`,
        thresholdLabel: 'Online',
        detail: result.beat.message || 'Layanan kembali normal',
        notifyTelegram: monitor.notifyTelegram,
      });
    }

    const daysLeft = monitor.sslInfo?.daysRemaining;
    if (
      typeof daysLeft === 'number' &&
      monitor.sslAlertDays > 0 &&
      daysLeft <= monitor.sslAlertDays &&
      Date.now() - (monitor.lastSslAlertAt ?? 0) >= SSL_ALERT_COOLDOWN_MS
    ) {
      monitor.lastSslAlertAt = Date.now();
      await dispatchDomainAlert({
        monitorId: monitor.id,
        monitorName: monitor.name,
        target: monitor.target,
        eventKind: 'ssl',
        valueLabel: `${daysLeft} hari tersisa`,
        thresholdLabel: `${monitor.sslAlertDays} hari`,
        detail:
          daysLeft < 0
            ? 'Sertifikat SSL sudah kedaluwarsa!'
            : `Sertifikat SSL akan berakhir dalam ${daysLeft} hari.`,
        notifyTelegram: monitor.notifyTelegram,
      });
    }

    const domainAlertDays = monitor.domainAlertDays ?? 30;
    const effectiveDomain = buildEffectiveDomainInfo(monitor);
    const domainDaysLeft = effectiveDomain?.daysRemaining;
    if (
      typeof domainDaysLeft === 'number' &&
      domainAlertDays > 0 &&
      domainDaysLeft <= domainAlertDays &&
      Date.now() - (monitor.lastDomainExpiryAlertAt ?? 0) >= DOMAIN_EXPIRY_ALERT_COOLDOWN_MS
    ) {
      monitor.lastDomainExpiryAlertAt = Date.now();
      await dispatchDomainAlert({
        monitorId: monitor.id,
        monitorName: monitor.name,
        target: monitor.target,
        eventKind: 'domain_expiry',
        severity: domainDaysLeft <= 7 ? 'critical' : 'warning',
        valueLabel:
          domainDaysLeft < 0 ? 'Sudah kedaluwarsa' : `${domainDaysLeft} hari tersisa`,
        thresholdLabel: `${domainAlertDays} hari`,
        detail:
          domainDaysLeft < 0
            ? `Domain ${effectiveDomain?.domain ?? monitor.target} sudah melewati masa berlaku (${Math.abs(domainDaysLeft)} hari lalu)!`
            : `Masa berlaku domain ${effectiveDomain?.domain ?? monitor.target} tersisa ${domainDaysLeft} hari lagi.`,
        notifyTelegram: monitor.notifyTelegram,
      });
    }

    monitors[idx] = monitor;
    await persistMonitors(monitors);
    return toSummary(monitor);
  } finally {
    checkingNow.delete(monitorId);
  }
}

function rdapSettledHasData(
  settled: PromiseSettledResult<UptimeDomainExpiryInfo | null>
): settled is PromiseFulfilledResult<UptimeDomainExpiryInfo> {
  return settled.status === 'fulfilled' && settled.value !== null;
}

export async function listUptimeMonitors(): Promise<UptimeMonitorSummary[]> {
  const monitors = await readMonitors();
  return monitors.map(toSummary);
}

export async function createUptimeMonitor(payload: {
  name?: string;
  type?: UptimeMonitorType;
  target?: string;
  intervalSeconds?: number;
  timeoutMs?: number;
  keyword?: string;
  expectedStatus?: number;
  notifyTelegram?: boolean;
  sslAlertDays?: number;
  domainAlertDays?: number;
  manualDomainExpiresAt?: string;
}): Promise<UptimeMonitorSummary> {
  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (name.length < 2 || name.length > 64) {
    throw new Error('Nama monitor domain harus 2–64 karakter.');
  }
  const type: UptimeMonitorType =
    payload.type === 'keyword' || payload.type === 'tcp' || payload.type === 'dns'
      ? payload.type
      : 'http';

  const validated = await normalizeAndValidateTarget(String(payload.target ?? ''), type);
  const intervalSeconds = Math.max(20, Math.min(3600, Math.round(Number(payload.intervalSeconds) || 60)));
  const timeoutMs = Math.max(1500, Math.min(20000, Math.round(Number(payload.timeoutMs) || 8000)));
  const sslAlertDays = Math.max(0, Math.min(90, Math.round(Number(payload.sslAlertDays ?? 14))));
  const domainAlertDays = Math.max(
    0,
    Math.min(365, Math.round(Number(payload.domainAlertDays ?? 30)))
  );
  const manualDomainExpiresAt = parseManualDateIso(payload.manualDomainExpiresAt);
  const expectedStatus = Math.max(0, Math.min(599, Math.round(Number(payload.expectedStatus) || 0)));
  const keyword =
    type === 'keyword' && typeof payload.keyword === 'string'
      ? payload.keyword.trim().slice(0, 120)
      : undefined;
  if (type === 'keyword' && !keyword) {
    throw new Error('Kata kunci wajib diisi untuk tipe monitor HTTP Keyword.');
  }

  const monitors = await readMonitors();
  const created: StoredUptimeMonitor = {
    id: `dom-${crypto.randomBytes(5).toString('hex')}`,
    name,
    type,
    target: validated.normalizedTarget,
    intervalSeconds,
    timeoutMs,
    keyword,
    expectedStatus: expectedStatus > 0 ? expectedStatus : undefined,
    paused: false,
    notifyTelegram: payload.notifyTelegram !== false,
    sslAlertDays,
    domainAlertDays,
    ...(manualDomainExpiresAt ? { manualDomainExpiresAt } : {}),
    status: 'up',
    lastCheckedAt: null,
    latencyMs: null,
    sslInfo: null,
    domainInfo: null,
    lastError: null,
    heartbeats: [],
    createdAt: new Date().toISOString(),
  };

  monitors.push(created);
  await persistMonitors(monitors);
  const checked = await runSingleCheck(created.id, { forceDomainCheck: true });
  return checked ?? toSummary(created);
}

export async function updateUptimeMonitor(
  id: string,
  payload: {
    name?: string;
    type?: UptimeMonitorType;
    target?: string;
    intervalSeconds?: number;
    timeoutMs?: number;
    keyword?: string;
    expectedStatus?: number;
    paused?: boolean;
    notifyTelegram?: boolean;
    sslAlertDays?: number;
    domainAlertDays?: number;
    manualDomainExpiresAt?: string;
  }
): Promise<UptimeMonitorSummary> {
  const monitors = await readMonitors();
  const idx = monitors.findIndex((m) => m.id === id);
  if (idx === -1) throw new Error('Monitor domain tidak ditemukan.');

  const cur = monitors[idx];
  const prevTarget = cur.target;
  const nextType: UptimeMonitorType =
    payload.type === 'http' ||
    payload.type === 'keyword' ||
    payload.type === 'tcp' ||
    payload.type === 'dns'
      ? payload.type
      : cur.type;

  let nextTarget = cur.target;
  if (typeof payload.target === 'string' && payload.target.trim()) {
    const validated = await normalizeAndValidateTarget(payload.target, nextType);
    nextTarget = validated.normalizedTarget;
  } else if (nextType !== cur.type) {
    const validated = await normalizeAndValidateTarget(cur.target, nextType);
    nextTarget = validated.normalizedTarget;
  }

  if (typeof payload.name === 'string' && payload.name.trim()) {
    cur.name = payload.name.trim().slice(0, 64);
  }
  cur.type = nextType;
  cur.target = nextTarget;
  if (nextTarget !== prevTarget) {
    cur.domainInfo = null;
  }
  if (payload.intervalSeconds !== undefined) {
    cur.intervalSeconds = Math.max(20, Math.min(3600, Math.round(Number(payload.intervalSeconds) || 60)));
  }
  if (payload.timeoutMs !== undefined) {
    cur.timeoutMs = Math.max(1500, Math.min(20000, Math.round(Number(payload.timeoutMs) || 8000)));
  }
  if (payload.sslAlertDays !== undefined) {
    cur.sslAlertDays = Math.max(0, Math.min(90, Math.round(Number(payload.sslAlertDays) || 14)));
  }
  if (payload.domainAlertDays !== undefined) {
    cur.domainAlertDays = Math.max(
      0,
      Math.min(365, Math.round(Number(payload.domainAlertDays ?? 30)))
    );
  }
  if (payload.manualDomainExpiresAt !== undefined) {
    const trimmed = String(payload.manualDomainExpiresAt ?? '').trim();
    cur.manualDomainExpiresAt = trimmed ? parseManualDateIso(trimmed) : undefined;
  }
  if (payload.expectedStatus !== undefined) {
    const st = Math.max(0, Math.min(599, Math.round(Number(payload.expectedStatus) || 0)));
    cur.expectedStatus = st > 0 ? st : undefined;
  }
  if (nextType === 'keyword') {
    if (typeof payload.keyword === 'string') {
      cur.keyword = payload.keyword.trim().slice(0, 120);
    }
    if (!cur.keyword) throw new Error('Kata kunci wajib diisi untuk tipe HTTP Keyword.');
  } else {
    cur.keyword = undefined;
  }
  if (typeof payload.paused === 'boolean') {
    cur.paused = payload.paused;
  }
  if (typeof payload.notifyTelegram === 'boolean') {
    cur.notifyTelegram = payload.notifyTelegram;
  }

  monitors[idx] = cur;
  await persistMonitors(monitors);
  if (nextTarget !== prevTarget) {
    const checked = await runSingleCheck(cur.id, { forceDomainCheck: true });
    if (checked) return checked;
  }
  return toSummary(cur);
}

export async function deleteUptimeMonitor(id: string): Promise<void> {
  const monitors = await readMonitors();
  const next = monitors.filter((m) => m.id !== id);
  if (next.length === monitors.length) {
    throw new Error('Monitor domain tidak ditemukan.');
  }
  await persistMonitors(next);
}

export async function triggerUptimeCheck(id: string): Promise<UptimeMonitorSummary> {
  const updated = await runSingleCheck(id, { forceDomainCheck: true });
  if (!updated) throw new Error('Monitor domain tidak ditemukan atau sedang diperiksa.');
  return updated;
}

export function startUptimeMonitor(): void {
  let tickInFlight = false;
  const tick = async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      const monitors = await readMonitors();
      const now = Date.now();
      const due = monitors.filter((m) => {
        if (m.paused) return false;
        if (!m.lastCheckedAt) return true;
        return now - new Date(m.lastCheckedAt).getTime() >= m.intervalSeconds * 1000;
      });
      if (due.length > 0) {
        await Promise.allSettled(due.slice(0, 6).map((m) => runSingleCheck(m.id)));
      }
    } catch {
      // ignore transient scheduler cycle errors
    } finally {
      tickInFlight = false;
    }
  };

  setTimeout(() => {
    void tick();
  }, 3500).unref();

  const timer = setInterval(() => {
    void tick();
  }, 5000);
  timer.unref();
}
