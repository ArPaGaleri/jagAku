import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { HostServiceMetric } from '../src/types/system.ts';
import { recordServerActivity } from './auditService.ts';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SERVICES_FILE = path.join(DATA_DIR, 'services.json');

const SAFE_UNIT_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,80}$/;

const PROTECTED_UNITS = new Set([
  'ssh.service',
  'sshd.service',
  'systemd-journald.service',
  'systemd-udevd.service',
  'dbus.service',
  'networking.service',
  'systemd-networkd.service',
  'NetworkManager.service',
  'jagaku-agent.service',
]);

let systemdAvailableCache: { checkedAt: number; available: boolean } | null = null;
const HOST_SERVICES_CACHE_TTL_MS = 15_000;
let servicesCache: {
  fetchedAt: number;
  data: { mode: 'systemd' | 'local'; services: HostServiceMetric[] };
} | null = null;
let inFlightServicesPromise: Promise<{
  mode: 'systemd' | 'local';
  services: HostServiceMetric[];
}> | null = null;

export function isValidServiceUnitName(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/')) return false;
  return SAFE_UNIT_REGEX.test(name);
}

export function isProtectedServiceUnit(name: string): boolean {
  const normalized = name.endsWith('.service') ? name : `${name}.service`;
  return PROTECTED_UNITS.has(name) || PROTECTED_UNITS.has(normalized);
}

async function runSystemctl(args: string[], timeout = 10_000): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync('systemctl', args, { timeout });
  } catch (err) {
    const msg = (err as Error).message || '';
    if (
      msg.includes('Interactive authentication required') ||
      msg.includes('Permission denied') ||
      msg.includes('Access denied') ||
      msg.includes('privileges')
    ) {
      return await execFileAsync('sudo', ['-n', 'systemctl', ...args], { timeout });
    }
    try {
      return await execFileAsync('sudo', ['-n', 'systemctl', ...args], { timeout });
    } catch {
      throw err;
    }
  }
}

async function detectSystemd(): Promise<boolean> {
  const now = Date.now();
  if (systemdAvailableCache && now - systemdAvailableCache.checkedAt < 15_000) {
    return systemdAvailableCache.available;
  }

  try {
    await fs.access('/run/systemd/system');
    await runSystemctl(['--version'], 2500);
    systemdAvailableCache = { checkedAt: now, available: true };
    return true;
  } catch {
    systemdAvailableCache = { checkedAt: now, available: false };
    return false;
  }
}

function seedDefaultServices(): HostServiceMetric[] {
  return [];
}

async function ensureLocalServicesStore(): Promise<HostServiceMetric[]> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await fs.readFile(SERVICES_FILE, 'utf8');
    const parsed = JSON.parse(raw) as HostServiceMetric[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((s) => ({
        ...s,
        protected: isProtectedServiceUnit(s.name),
        managedBy: 'local',
      }));
    }
  } catch {
    // initialize store
  }
  const seeded = seedDefaultServices();
  await fs.writeFile(SERVICES_FILE, JSON.stringify(seeded, null, 2), 'utf8');
  return seeded;
}

async function saveLocalServicesStore(services: HostServiceMetric[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(SERVICES_FILE, JSON.stringify(services, null, 2), 'utf8');
}

export async function listHostServices(forceRefresh = false): Promise<{
  mode: 'systemd' | 'local';
  services: HostServiceMetric[];
}> {
  const now = Date.now();
  if (!forceRefresh && servicesCache && now - servicesCache.fetchedAt < HOST_SERVICES_CACHE_TTL_MS) {
    return servicesCache.data;
  }
  if (!forceRefresh && inFlightServicesPromise) {
    return inFlightServicesPromise;
  }

  const task = (async (): Promise<{ mode: 'systemd' | 'local'; services: HostServiceMetric[] }> => {
    const hasSystemd = await detectSystemd();
    if (hasSystemd) {
      try {
        const [{ stdout }, psResult] = await Promise.all([
          runSystemctl(
            ['list-units', '--type=service', '--all', '--no-pager', '--no-legend', '--plain'],
            4000
          ),
        execFileAsync('ps', ['-eo', 'unit=,%cpu=,rss='], { timeout: 2500 }).catch(() => ({
          stdout: '',
        })),
      ]);

      const usageByUnit = new Map<string, { cpu: number; rssKb: number }>();
      for (const pline of psResult.stdout.split('\n')) {
        const trimmed = pline.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        if (parts.length < 3) continue;
        const unit = parts[0];
        if (!unit || unit === '-') continue;
        const cpu = Number(parts[1]) || 0;
        const rssKb = Number(parts[2]) || 0;
        const prev = usageByUnit.get(unit) ?? { cpu: 0, rssKb: 0 };
        prev.cpu += cpu;
        prev.rssKb += rssKb;
        usageByUnit.set(unit, prev);
      }

      const services: HostServiceMetric[] = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const match = trimmed.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
        if (!match) continue;
        const [, unitName, , activeState, subState, desc] = match;
        if (!isValidServiceUnitName(unitName)) continue;
        const psUsage = usageByUnit.get(unitName);
        const memMb = psUsage ? Number((psUsage.rssKb / 1024).toFixed(1)) : 0;
        const cpuPct = psUsage ? Number(Math.min(100, Math.max(0, psUsage.cpu)).toFixed(1)) : 0;

        services.push({
          name: unitName,
          activeState,
          subState,
          description: desc?.trim() || unitName,
          cpuPercent: cpuPct,
          memoryMb: memMb,
          protected: isProtectedServiceUnit(unitName),
          managedBy: 'systemd',
        });
      }

      services.sort((a, b) => {
        const scoreA = ((a.memoryMb ?? 0) * 2) + ((a.cpuPercent ?? 0) * 5);
        const scoreB = ((b.memoryMb ?? 0) * 2) + ((b.cpuPercent ?? 0) * 5);
        return scoreB - scoreA;
      });

      if (services.length > 0) {
        const result = {
          mode: 'systemd' as const,
          services: services.slice(0, 60),
        };
        servicesCache = { fetchedAt: Date.now(), data: result };
        return result;
      }
    } catch {
      // fallback to local store if systemctl query fails
    }
  }

  const localServices = await ensureLocalServicesStore();
  const fallbackResult = { mode: 'local' as const, services: localServices };
  servicesCache = { fetchedAt: Date.now(), data: fallbackResult };
  return fallbackResult;
  })();

  inFlightServicesPromise = task;
  try {
    return await task;
  } finally {
    if (inFlightServicesPromise === task) {
      inFlightServicesPromise = null;
    }
  }
}

export interface ServiceAuditActor {
  user?: string;
  sourceIp?: string;
  nodeId?: string;
  nodeName?: string;
  skipAudit?: boolean;
}

export async function performHostServiceAction(
  unitNameRaw: string,
  action: 'start' | 'stop' | 'restart',
  actor?: ServiceAuditActor
): Promise<HostServiceMetric> {
  const unitName = unitNameRaw.trim();
  if (!isValidServiceUnitName(unitName)) {
    throw new Error('Nama unit service tidak valid.');
  }
  if (!['start', 'stop', 'restart'].includes(action)) {
    throw new Error('Aksi service harus start, stop, atau restart.');
  }
  if (action === 'stop' && isProtectedServiceUnit(unitName)) {
    throw new Error(
      `Service kritis (${unitName}) dilindungi agar akses SSH/jaringan/agent server tidak terputus.`
    );
  }

  const hasSystemd = await detectSystemd();
  if (hasSystemd) {
    await runSystemctl([action, unitName], 10_000);
    servicesCache = null;
    const list = await listHostServices(true);
    const found = list.services.find((s) => s.name === unitName);
    if (!actor?.skipAudit) {
      void recordServerActivity({
        nodeId: actor?.nodeId ?? 'local-node',
        nodeName: actor?.nodeName ?? 'Server Lokal',
        category: 'service',
        action,
        description: `Service host "${unitName}" berhasil di-${action}`,
        user: actor?.user ?? 'Admin',
        sourceIp: actor?.sourceIp,
      });
    }
    if (found) return found;
    return {
      name: unitName,
      activeState: action === 'stop' ? 'inactive' : 'active',
      subState: action === 'stop' ? 'dead' : 'running',
      description: unitName,
      protected: isProtectedServiceUnit(unitName),
      managedBy: 'systemd',
    };
  }

  const services = await ensureLocalServicesStore();
  const idx = services.findIndex((s) => s.name === unitName);
  if (idx === -1) {
    throw new Error(`Service "${unitName}" tidak ditemukan.`);
  }

  const updated: HostServiceMetric = {
    ...services[idx],
    activeState: action === 'stop' ? 'inactive' : 'active',
    subState: action === 'stop' ? 'dead' : 'running',
    managedBy: 'local',
  };
  services[idx] = updated;
  await saveLocalServicesStore(services);
  servicesCache = null;
  if (!actor?.skipAudit) {
    void recordServerActivity({
      nodeId: actor?.nodeId ?? 'local-node',
      nodeName: actor?.nodeName ?? 'Server Lokal',
      category: 'service',
      action,
      description: `Service host "${unitName}" berhasil di-${action}`,
      user: actor?.user ?? 'Admin',
      sourceIp: actor?.sourceIp,
    });
  }
  return updated;
}
