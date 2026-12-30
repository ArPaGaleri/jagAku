import type { AlertEvent, NetworkInterfaceInfo, SystemMetrics } from '../types/system';

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${sizes[i]}`;
}

export function formatSpeedKbps(kbps: number): string {
  if (!Number.isFinite(kbps) || kbps <= 0) return '0 KB/s';
  if (kbps >= 1024) {
    return `${(kbps / 1024).toFixed(2)} MB/s`;
  }
  return `${kbps.toFixed(1)} KB/s`;
}

export function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(Math.round(count));
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0m';
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}h ${hours}j`;
  if (hours > 0) return `${hours}j ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${Math.floor(totalSeconds)}d`;
}

function translateDockerTimeFragment(fragment: string): string {
  let s = fragment.trim();
  if (!s) return '';
  s = s
    .replace(/\bLess than a second\b/gi, '<1 dtk')
    .replace(/\bAbout an hour\b/gi, '~1 jam')
    .replace(/\bAbout a minute\b/gi, '~1 mnt')
    .replace(/\bAbout a second\b/gi, '~1 dtk')
    .replace(/\bAbout\s+/gi, '~')
    .replace(/\b(an|a)\s+(second|minute|hour|day|week|month|year)s?\b/gi, '1 $2')
    .replace(/\bseconds?\b/gi, 'dtk')
    .replace(/\bminutes?\b/gi, 'mnt')
    .replace(/\bhours?\b/gi, 'jam')
    .replace(/\bdays?\b/gi, 'hari')
    .replace(/\bweeks?\b/gi, 'mgg')
    .replace(/\bmonths?\b/gi, 'bln')
    .replace(/\byears?\b/gi, 'thn');
  return s.replace(/\s+/g, ' ').trim();
}

export function formatDockerUptime(
  rawStatus?: string,
  fallbackSeconds?: number,
  state?: string
): string | undefined {
  const raw = typeof rawStatus === 'string' ? rawStatus.trim() : '';
  if (raw) {
    if (/^Up\b/i.test(raw)) {
      const stripped = raw
        .replace(/^Up\s+/i, '')
        .replace(/\s*\([^)]*\)\s*$/g, '')
        .trim();
      const translated = translateDockerTimeFragment(stripped);
      if (translated) return translated;
    }
    if (/^Exited\b/i.test(raw)) {
      const m = raw.match(/^Exited\s*(?:\(\d+\))?\s*(.+?)\s*ago$/i);
      if (m?.[1]) {
        const ago = translateDockerTimeFragment(m[1]);
        return ago ? `Mati ${ago} lalu` : 'Mati';
      }
      return 'Mati';
    }
    if (/^Restarting\b/i.test(raw)) return 'Restarting';
    if (/^Created\b/i.test(raw)) return 'Baru dibuat';
    if (raw.toLowerCase() !== 'running' && raw.toLowerCase() !== 'stopped' && raw.toLowerCase() !== 'paused') {
      return translateDockerTimeFragment(raw).slice(0, 40);
    }
  }
  if (state === 'running' && typeof fallbackSeconds === 'number' && Number.isFinite(fallbackSeconds) && fallbackSeconds > 0) {
    return formatDuration(fallbackSeconds);
  }
  return undefined;
}

export function formatPortBadge(portStr: string): string {
  const raw = portStr.trim();
  if (!raw) return '';
  if (raw.includes('->')) {
    return raw.replace('->', '→').replace(/\/tcp$/i, '');
  }
  return raw;
}

export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const VIRTUAL_BRIDGE_IFACE_RE = /^(lo|docker\d*|br-|veth|virbr|cni|flannel|kube|cali|podman)/i;
const VPN_TUNNEL_IFACE_RE = /^(tun|tap|wg|tailscale|zt|ppp)/i;

function isValidLocalIpv4(addr: string | undefined | null): addr is string {
  if (!addr || typeof addr !== 'string') return false;
  const clean = addr.trim().split('/')[0];
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return false;
  if (clean.startsWith('127.') || clean.startsWith('169.254.') || clean === '0.0.0.0') return false;
  return true;
}

export function resolveLocalIps(
  interfaces?: NetworkInterfaceInfo[],
  explicitIp?: unknown,
  explicitIps?: unknown
): string[] {
  const physicalIps: string[] = [];
  const vpnIps: string[] = [];
  const bridgeIps: string[] = [];
  const explicitList: string[] = [];

  const pushUnique = (target: string[], raw: unknown) => {
    if (typeof raw !== 'string') return;
    const clean = raw.trim().split('/')[0];
    if (!isValidLocalIpv4(clean)) return;
    if (!target.includes(clean)) target.push(clean);
  };

  if (Array.isArray(interfaces)) {
    for (const iface of interfaces) {
      if (!iface || !isValidLocalIpv4(iface.address)) continue;
      const name = String(iface.name || '').trim();
      const addr = iface.address.trim().split('/')[0];
      if (VIRTUAL_BRIDGE_IFACE_RE.test(name)) {
        pushUnique(bridgeIps, addr);
      } else if (VPN_TUNNEL_IFACE_RE.test(name)) {
        pushUnique(vpnIps, addr);
      } else {
        pushUnique(physicalIps, addr);
      }
    }
  }

  pushUnique(explicitList, explicitIp);
  if (Array.isArray(explicitIps)) {
    for (const item of explicitIps) {
      pushUnique(explicitList, item);
    }
  }

  const ordered: string[] = [];
  const addAll = (items: string[]) => {
    for (const ip of items) {
      if (!ordered.includes(ip)) ordered.push(ip);
    }
  };

  addAll(physicalIps);
  // Add explicit IPs that aren't purely docker/bridge IPs unless needed
  addAll(explicitList.filter((ip) => !bridgeIps.includes(ip)));
  addAll(vpnIps);

  if (ordered.length === 0) {
    addAll(explicitList);
    addAll(bridgeIps);
  }

  return ordered.slice(0, 8);
}

export function getLocalIpsFromMetrics(metrics?: SystemMetrics | null): string[] {
  if (!metrics) return [];
  return resolveLocalIps(metrics.network?.interfaces, metrics.localIp, metrics.localIps);
}

export function getPrimaryLocalIp(metrics?: SystemMetrics | null): string | null {
  const ips = getLocalIpsFromMetrics(metrics);
  return ips[0] ?? null;
}

export function isDomainAlertEvent(
  event: Pick<AlertEvent, 'id' | 'nodeId' | 'metric' | 'message'>
): boolean {
  const msg = (event.message || '').toLowerCase();
  return (
    event.metric === 'domain' ||
    event.metric === 'domain_expiry' ||
    event.metric === 'ssl' ||
    event.nodeId.startsWith('dom-') ||
    event.id.startsWith('dom-') ||
    (event.metric === 'recovery' && (msg.includes('domain') || msg.includes('monitor')))
  );
}

export function resolveAlertDeepLink(
  event: Pick<AlertEvent, 'id' | 'nodeId' | 'metric' | 'message'>
): {
  url: string;
  subTab: 'telemetry' | 'uptime' | 'alerts' | 'network-ports' | 'process-db';
  nodeId?: string;
  monitorId?: string;
} {
  if (
    event.metric === 'test' ||
    event.nodeId === 'cluster' ||
    event.nodeId === 'pwa-cluster' ||
    !event.nodeId
  ) {
    return { url: '/?open=alerts', subTab: 'alerts' };
  }

  if (event.metric === 'network') {
    return {
      url: `/?open=network-ports&nodeId=${encodeURIComponent(event.nodeId)}`,
      subTab: 'network-ports',
      nodeId: event.nodeId,
    };
  }

  if (event.metric === 'process') {
    return {
      url: `/?open=process-db&nodeId=${encodeURIComponent(event.nodeId)}`,
      subTab: 'process-db',
      nodeId: event.nodeId,
    };
  }

  if (isDomainAlertEvent(event)) {
    return {
      url: `/?open=uptime&monitorId=${encodeURIComponent(event.nodeId)}`,
      subTab: 'uptime',
      monitorId: event.nodeId,
    };
  }

  return {
    url: `/?open=telemetry&nodeId=${encodeURIComponent(event.nodeId)}`,
    subTab: 'telemetry',
    nodeId: event.nodeId,
  };
}

export function formatAlertNotificationTitle(
  event: Pick<AlertEvent, 'id' | 'nodeId' | 'nodeName' | 'metric' | 'message'>
): string {
  if (event.metric === 'login') return `🔐 Login SSH/Server — ${event.nodeName}`;
  if (event.metric === 'offline') return `🔴 Server Offline — ${event.nodeName}`;
  if (event.metric === 'recovery') {
    return isDomainAlertEvent(event)
      ? `🟢 Domain Kembali Online — ${event.nodeName}`
      : `🟢 Server Kembali Online — ${event.nodeName}`;
  }
  if (event.metric === 'power') return `🔌 Power Server — ${event.nodeName}`;
  if (event.metric === 'test') return `🟡 Tes Notifikasi — ${event.nodeName}`;
  if (event.metric === 'domain') return `🔴 Domain Down — ${event.nodeName}`;
  if (event.metric === 'domain_expiry') return `📅 Masa Berlaku Domain Hampir Habis — ${event.nodeName}`;
  if (event.metric === 'ssl') return `⚠️ SSL Mendekati Kedaluwarsa — ${event.nodeName}`;
  if (event.metric === 'security') return `🛡️ Deteksi Brute-Force SSH — ${event.nodeName}`;
  if (event.metric === 'service_attack') return `🚨 Serangan / Akses Berlebih Nginx & PM2 — ${event.nodeName}`;
  if (event.metric === 'network') return `🌐 Peringatan Socket & Jaringan — ${event.nodeName}`;
  if (event.metric === 'process') return `⚙️ Peringatan Proses / Daemon — ${event.nodeName}`;
  if (event.metric === 'latency') return `📡 Gangguan Jaringan / Ping — ${event.nodeName}`;
  if (event.metric === 'container') return `🐳 Masalah Kesehatan Container — ${event.nodeName}`;
  return `🚨 Peringatan ${event.nodeName}`;
}
