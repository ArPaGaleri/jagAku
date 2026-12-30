import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';
import type {
  BatteryInfo,
  CpuCoreMetric,
  DiskHealthInfo,
  DiskPartitionInfo,
  NetworkInterfaceInfo,
  ProcessItem,
  SystemMetrics,
  TelemetryPoint,
  TelemetryRange,
  TemperatureSensor,
} from '../src/types/system.ts';
import { resolveLocalIps } from '../src/utils/format.ts';
import { getLatestLocalPing } from './pingService.ts';

const execFileAsync = promisify(execFile);

interface CpuSnapshot {
  idle: number;
  total: number;
}

interface NetSnapshot {
  rxBytes: number;
  txBytes: number;
  timestamp: number;
}

interface DiskIoSnapshot {
  readBytes: number;
  writeBytes: number;
  timestamp: number;
}

let prevProcSnapshots: Map<string, CpuSnapshot> | null = null;
let prevNetByIface = new Map<string, NetSnapshot>();
let prevDiskIo: DiskIoSnapshot | null = null;
let lastMetrics: SystemMetrics | null = null;
let inFlightMetricsPromise: Promise<SystemMetrics> | null = null;
let cachedDiskHealth: { timestamp: number; items: DiskHealthInfo[] } | null = null;
let inFlightDiskHealthPromise: Promise<DiskHealthInfo[]> | null = null;
const DISK_HEALTH_TTL_MS = 60 * 60 * 1000; // 1 hour cache to keep CPU & disk I/O ultra-low
const PARTITIONS_CACHE_TTL_MS = 15_000;
const THERMAL_CACHE_TTL_MS = 10_000;
const BATTERY_CACHE_TTL_MS = 15_000;
let cachedPartitions: { timestamp: number; items: DiskPartitionInfo[] } | null = null;
let cachedThermal: { timestamp: number; items: TemperatureSensor[] } | null = null;
let cachedBattery: { timestamp: number; info: BatteryInfo } | null = null;
const historyBuffer: TelemetryPoint[] = [];
const MAX_HISTORY = 1200; // 1 hour at 3s intervals

const VIRTUAL_FS_TYPES = new Set([
  'proc',
  'sysfs',
  'devtmpfs',
  'devpts',
  'tmpfs',
  'cgroup',
  'cgroup2',
  'pstore',
  'securityfs',
  'debugfs',
  'tracefs',
  'configfs',
  'hugetlbfs',
  'mqueue',
  'fusectl',
  'efivarfs',
  'autofs',
  'binfmt_misc',
  'rpc_pipefs',
  'nsfs',
  'ramfs',
  'squashfs',
]);

function snapshotOsCpus(): Map<string, CpuSnapshot> {
  const map = new Map<string, CpuSnapshot>();
  const cpus = os.cpus();
  let aggIdle = 0;
  let aggTotal = 0;
  cpus.forEach((cpu, idx) => {
    const t = cpu.times;
    const total = t.user + t.nice + t.sys + t.idle + t.irq;
    aggIdle += t.idle;
    aggTotal += total;
    map.set(`cpu${idx}`, { idle: t.idle, total });
  });
  map.set('cpu', { idle: aggIdle, total: aggTotal });
  return map;
}

async function readProcStatSnapshots(): Promise<Map<string, CpuSnapshot> | null> {
  try {
    const raw = await fs.readFile('/proc/stat', 'utf8');
    const map = new Map<string, CpuSnapshot>();
    for (const line of raw.split('\n')) {
      if (!line.startsWith('cpu')) continue;
      const parts = line.trim().split(/\s+/);
      const key = parts[0];
      if (key !== 'cpu' && !/^cpu\d+$/.test(key)) continue;
      const nums = parts.slice(1, 11).map((x) => Number(x) || 0);
      while (nums.length < 8) nums.push(0);
      const [user, nice, system, idle, iowait, irq, softirq, steal] = nums;
      const idleAll = idle + iowait;
      const active = user + nice + system + irq + softirq + steal;
      map.set(key, { idle: idleAll, total: active + idleAll });
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  }
}

async function readProcMeminfo(): Promise<{
  totalBytes: number;
  freeBytes: number;
  availableBytes: number;
  cachedBytes: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
} | null> {
  try {
    const raw = await fs.readFile('/proc/meminfo', 'utf8');
    const values: Record<string, number> = {};
    for (const line of raw.split('\n')) {
      const match = line.match(/^([^:]+):\s+(\d+)\s+kB/);
      if (match) {
        values[match[1]] = Number(match[2]) * 1024;
      }
    }
    const totalBytes = values['MemTotal'] ?? os.totalmem();
    const freeBytes = values['MemFree'] ?? os.freemem();
    const cachedBytes = (values['Cached'] ?? 0) + (values['Buffers'] ?? 0) + (values['SReclaimable'] ?? 0);
    const availableBytes = values['MemAvailable'] ?? Math.min(totalBytes, freeBytes + cachedBytes);
    const swapTotalBytes = values['SwapTotal'] ?? 0;
    const swapFreeBytes = values['SwapFree'] ?? swapTotalBytes;
    const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
    return {
      totalBytes,
      freeBytes,
      availableBytes,
      cachedBytes,
      swapTotalBytes,
      swapUsedBytes,
    };
  } catch {
    return null;
  }
}

let cachedOsPlatform: string | null = null;
async function readOsPlatformName(): Promise<string> {
  if (cachedOsPlatform) return cachedOsPlatform;
  try {
    const raw = await fs.readFile('/etc/os-release', 'utf8');
    const match = raw.match(/^PRETTY_NAME="([^"]+)"/m) || raw.match(/^NAME="([^"]+)"/m);
    if (match && match[1]) {
      cachedOsPlatform = match[1].trim();
      return cachedOsPlatform;
    }
  } catch {
    // ignore
  }
  cachedOsPlatform = `${os.type()} ${os.release()}`;
  return cachedOsPlatform;
}

async function readProcNetDev(): Promise<Map<string, { rxBytes: number; txBytes: number }>> {
  const result = new Map<string, { rxBytes: number; txBytes: number }>();
  try {
    const raw = await fs.readFile('/proc/net/dev', 'utf8');
    const lines = raw.split('\n').slice(2);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [ifacePart, statsPart] = trimmed.split(':');
      if (!ifacePart || !statsPart) continue;
      const iface = ifacePart.trim();
      const cols = statsPart.trim().split(/\s+/);
      if (cols.length >= 9) {
        result.set(iface, {
          rxBytes: Number(cols[0]) || 0,
          txBytes: Number(cols[8]) || 0,
        });
      }
    }
  } catch {
    // /proc/net/dev unavailable on non-Linux hosts
  }
  return result;
}

async function readDiskIoRates(now: number): Promise<{ readRateKbps: number; writeRateKbps: number }> {
  try {
    const raw = await fs.readFile('/proc/diskstats', 'utf8');
    let readSectors = 0;
    let writeSectors = 0;
    for (const line of raw.split('\n')) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 14) continue;
      const devName = cols[2];
      // Count whole disks (sda, vda, nvme0n1, xvda, mmcblk0) rather than double-counting partitions
      if (
        /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(devName)
      ) {
        readSectors += Number(cols[5]) || 0;
        writeSectors += Number(cols[9]) || 0;
      }
    }
    const readBytes = readSectors * 512;
    const writeBytes = writeSectors * 512;
    let readRateKbps = 0;
    let writeRateKbps = 0;

    if (prevDiskIo && now > prevDiskIo.timestamp) {
      const sec = (now - prevDiskIo.timestamp) / 1000;
      readRateKbps = Math.max(0, (readBytes - prevDiskIo.readBytes) / 1024 / sec);
      writeRateKbps = Math.max(0, (writeBytes - prevDiskIo.writeBytes) / 1024 / sec);
    }
    prevDiskIo = { readBytes, writeBytes, timestamp: now };

    return {
      readRateKbps: Number(readRateKbps.toFixed(1)),
      writeRateKbps: Number(writeRateKbps.toFixed(1)),
    };
  } catch {
    return { readRateKbps: 0, writeRateKbps: 0 };
  }
}

async function readMountedPartitions(): Promise<DiskPartitionInfo[]> {
  const now = Date.now();
  if (cachedPartitions && now - cachedPartitions.timestamp < PARTITIONS_CACHE_TTL_MS) {
    return cachedPartitions.items;
  }
  const partitions: DiskPartitionInfo[] = [];
  const seenMounts = new Set<string>();

  try {
    const raw = await fs.readFile('/proc/mounts', 'utf8');
    for (const line of raw.split('\n')) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 3) continue;
      const [device, mount, fsType] = cols;
      if (VIRTUAL_FS_TYPES.has(fsType)) continue;
      if (mount.startsWith('/proc') || mount.startsWith('/sys') || mount.startsWith('/dev')) continue;
      if (seenMounts.has(mount)) continue;
      seenMounts.add(mount);

      try {
        const stats = await fs.statfs(mount);
        const totalBytes = Number(stats.blocks) * Number(stats.bsize);
        if (totalBytes <= 0) continue;
        const availableBytes = Number(stats.bavail) * Number(stats.bsize);
        const freeBytes = Number(stats.bfree) * Number(stats.bsize);
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        const usagePercent = Number(((usedBytes / totalBytes) * 100).toFixed(1));
        const inodeTotal = Number(stats.files) || 0;
        const inodeFree = Number(stats.ffree) || 0;
        const inodeUsed = inodeTotal > 0 ? Math.max(0, inodeTotal - inodeFree) : 0;
        const inodeUsagePercent =
          inodeTotal > 0 ? Number(((inodeUsed / inodeTotal) * 100).toFixed(1)) : 0;
        partitions.push({
          mount,
          device,
          fsType,
          totalBytes,
          usedBytes,
          availableBytes,
          usagePercent,
          ...(inodeTotal > 0 ? { inodeTotal, inodeUsed, inodeUsagePercent } : {}),
        });
      } catch {
        // mount unreadable
      }
    }
  } catch {
    // /proc/mounts unavailable
  }

  if (partitions.length === 0) {
    try {
      const stats = await fs.statfs(process.cwd());
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const availableBytes = Number(stats.bavail) * Number(stats.bsize);
      const freeBytes = Number(stats.bfree) * Number(stats.bsize);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usagePercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
      const inodeTotal = Number(stats.files) || 0;
      const inodeFree = Number(stats.ffree) || 0;
      const inodeUsed = inodeTotal > 0 ? Math.max(0, inodeTotal - inodeFree) : 0;
      const inodeUsagePercent =
        inodeTotal > 0 ? Number(((inodeUsed / inodeTotal) * 100).toFixed(1)) : 0;
      partitions.push({
        mount: '/',
        device: 'rootfs',
        fsType: 'fs',
        totalBytes,
        usedBytes,
        availableBytes,
        usagePercent,
        ...(inodeTotal > 0 ? { inodeTotal, inodeUsed, inodeUsagePercent } : {}),
      });
    } catch {
      // ignore
    }
  }

  // Prefer '/' first, then sort by total size descending, cap to 8 partitions
  const result = partitions
    .sort((a, b) => (a.mount === '/' ? -1 : b.mount === '/' ? 1 : b.totalBytes - a.totalBytes))
    .slice(0, 8);
  cachedPartitions = { timestamp: Date.now(), items: result };
  return result;
}

async function runSmartctlJson(devPath: string): Promise<Record<string, any> | null> {
  const tryExec = async (cmd: string, args: string[]) => {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        timeout: 3500,
        env: { ...process.env, LC_ALL: 'C' },
      });
      return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
    } catch (err: any) {
      return {
        stdout: typeof err?.stdout === 'string' ? err.stdout : '',
        stderr: typeof err?.stderr === 'string' ? err.stderr : String(err?.message ?? ''),
      };
    }
  };

  let res = await tryExec('smartctl', ['-H', '-A', '-i', '-j', devPath]);
  const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
  if (
    (!res.stdout.trim() || combined.includes('permission denied')) &&
    typeof process.getuid === 'function' &&
    process.getuid() !== 0
  ) {
    res = await tryExec('sudo', ['-n', 'smartctl', '-H', '-A', '-i', '-j', devPath]);
  }
  const trimmed = res.stdout.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    return JSON.parse(trimmed) as Record<string, any>;
  } catch {
    return null;
  }
}

async function readSysfsTrim(filePath: string): Promise<string> {
  try {
    return (await fs.readFile(filePath, 'utf8')).trim();
  } catch {
    return '';
  }
}

async function readDiskHealthUncached(): Promise<DiskHealthInfo[]> {
  const results: DiskHealthInfo[] = [];
  const checkedAt = new Date().toISOString();
  let entries: string[] = [];
  try {
    entries = (await fs.readdir('/sys/block'))
      .filter((name) => /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|hd[a-z]+|vd[a-z]+)$/.test(name))
      .sort()
      .slice(0, 8);
  } catch {
    return [];
  }

  for (const name of entries) {
    const devPath = `/dev/${name}`;
    const sysBase = `/sys/block/${name}`;
    const modelSys = (await readSysfsTrim(`${sysBase}/device/model`)) || (await readSysfsTrim(`${sysBase}/device/name`));
    const rotRaw = await readSysfsTrim(`${sysBase}/queue/rotational`);
    let diskType: DiskHealthInfo['type'] = 'disk';
    if (name.startsWith('nvme')) diskType = 'nvme';
    else if (name.startsWith('mmcblk')) diskType = 'emmc';
    else if (rotRaw === '0') diskType = 'ssd';
    else if (rotRaw === '1') diskType = 'hdd';

    let health: DiskHealthInfo['health'] = 'UNKNOWN';
    let model = modelSys || undefined;
    let tempC: number | null = null;
    let wearPercent: number | null = null;
    let powerOnHours: number | null = null;
    let reallocatedSectors: number | null = null;
    let source: DiskHealthInfo['source'] | undefined;

    if (!name.startsWith('vd')) {
      const smart = await runSmartctlJson(devPath);
      if (smart) {
        const smartModel =
          typeof smart.model_name === 'string' && smart.model_name.trim()
            ? smart.model_name.trim()
            : typeof smart.scsi_model_name === 'string' && smart.scsi_model_name.trim()
            ? smart.scsi_model_name.trim()
            : '';
        if (smartModel) model = smartModel.slice(0, 80);

        if (smart.smart_status && typeof smart.smart_status.passed === 'boolean') {
          health = smart.smart_status.passed ? 'PASSED' : 'FAILED';
          source = 'smartctl';
        }
        if (typeof smart.rotation_rate === 'number') {
          if (smart.rotation_rate === 0 && diskType === 'disk') diskType = 'ssd';
          else if (smart.rotation_rate > 0 && diskType === 'disk') diskType = 'hdd';
        }
        const curTemp = Number(smart.temperature?.current);
        if (Number.isFinite(curTemp) && curTemp > 0 && curTemp < 150) {
          tempC = Number(curTemp.toFixed(1));
        }
        const poh = Number(smart.power_on_time?.hours);
        if (Number.isFinite(poh) && poh >= 0) {
          powerOnHours = Math.round(poh);
        }

        const nvmeLog = smart.nvme_smart_health_information_log;
        if (nvmeLog && typeof nvmeLog === 'object') {
          source = source ?? 'smartctl';
          const pctUsed = Number(nvmeLog.percentage_used);
          if (Number.isFinite(pctUsed) && pctUsed >= 0) {
            wearPercent = Math.max(0, Math.min(100, Math.round(pctUsed)));
          }
          const mediaErr = Number(nvmeLog.media_errors);
          if (Number.isFinite(mediaErr) && mediaErr >= 0) {
            reallocatedSectors = Math.round(mediaErr);
          }
          if (tempC === null && Number.isFinite(Number(nvmeLog.temperature))) {
            const nt = Number(nvmeLog.temperature);
            if (nt > 0 && nt < 150) tempC = Number(nt.toFixed(1));
          }
        }

        const ataTable = smart.ata_smart_attributes?.table;
        if (Array.isArray(ataTable)) {
          source = source ?? 'smartctl';
          for (const attr of ataTable) {
            const id = Number(attr?.id);
            const val = Number(attr?.value);
            const rawVal = Number(attr?.raw?.value);
            if (id === 5 && Number.isFinite(rawVal) && rawVal >= 0) {
              reallocatedSectors = Math.round(rawVal);
            }
            if (id === 9 && powerOnHours === null && Number.isFinite(rawVal) && rawVal >= 0 && rawVal < 2_000_000) {
              powerOnHours = Math.round(rawVal);
            }
            if ((id === 190 || id === 194) && tempC === null && Number.isFinite(rawVal)) {
              const tLow = rawVal > 150 ? rawVal & 0xff : rawVal;
              if (tLow > 0 && tLow < 120) tempC = Number(tLow.toFixed(1));
            }
            if (
              wearPercent === null &&
              (id === 231 || id === 177 || id === 233 || id === 202) &&
              Number.isFinite(val) &&
              val >= 0 &&
              val <= 100
            ) {
              wearPercent = Math.max(0, Math.min(100, Math.round(100 - val)));
            }
          }
        }
      }
    }

    // eMMC / sysfs fallback (very common on Armbian / SBC / STB hosts)
    if (name.startsWith('mmcblk')) {
      const lifeRaw = await readSysfsTrim(`${sysBase}/device/life_time`);
      if (lifeRaw) {
        const hexTokens = lifeRaw
          .split(/\s+/)
          .map((t) => Number.parseInt(t, 16))
          .filter((n) => Number.isFinite(n) && n > 0 && n <= 11);
        if (hexTokens.length > 0) {
          const maxLife = Math.max(...hexTokens);
          const pct = maxLife >= 11 ? 100 : Math.min(100, maxLife * 10);
          if (wearPercent === null) wearPercent = pct;
          if (health === 'UNKNOWN') {
            health = maxLife >= 11 ? 'FAILED' : maxLife >= 9 ? 'WARNING' : 'PASSED';
          }
          source = source ?? 'sysfs';
        }
      }
      const preEol = await readSysfsTrim(`${sysBase}/device/pre_eol_info`);
      if (preEol) {
        const code = Number.parseInt(preEol, 16);
        if (code === 1 && health === 'UNKNOWN') health = 'PASSED';
        else if (code === 2) health = 'WARNING';
        else if (code === 3) health = 'FAILED';
        source = source ?? 'sysfs';
      }
    }

    // Optional sysfs hwmon temperature fallback (e.g., NVMe / drivetemp)
    if (tempC === null) {
      try {
        const hwmonDir = `${sysBase}/device/hwmon`;
        const hwmons = await fs.readdir(hwmonDir);
        for (const h of hwmons.slice(0, 2)) {
          const tRaw = await readSysfsTrim(`${hwmonDir}/${h}/temp1_input`);
          const tVal = Number(tRaw);
          if (Number.isFinite(tVal) && tVal > 1000 && tVal < 150000) {
            tempC = Number((tVal / 1000).toFixed(1));
            break;
          }
        }
      } catch {
        // no device hwmon
      }
    }

    if (health === 'PASSED') {
      if ((reallocatedSectors ?? 0) > 0 || (wearPercent ?? 0) >= 85 || (tempC ?? 0) >= 65) {
        health = 'WARNING';
      }
    }

    if (source || model || tempC !== null || wearPercent !== null) {
      results.push({
        device: devPath,
        ...(model ? { model } : {}),
        type: diskType,
        health,
        ...(tempC !== null ? { tempC } : {}),
        ...(wearPercent !== null ? { wearPercent } : {}),
        ...(powerOnHours !== null ? { powerOnHours } : {}),
        ...(reallocatedSectors !== null ? { reallocatedSectors } : {}),
        ...(source ? { source } : {}),
        checkedAt,
      });
    }
  }

  return results;
}

async function readDiskHealthCached(): Promise<DiskHealthInfo[]> {
  const now = Date.now();
  if (cachedDiskHealth && now - cachedDiskHealth.timestamp < DISK_HEALTH_TTL_MS) {
    return cachedDiskHealth.items;
  }
  if (inFlightDiskHealthPromise) {
    return inFlightDiskHealthPromise;
  }
  inFlightDiskHealthPromise = (async () => {
    try {
      const items = await readDiskHealthUncached();
      cachedDiskHealth = { timestamp: Date.now(), items };
      return items;
    } catch {
      return cachedDiskHealth?.items ?? [];
    } finally {
      inFlightDiskHealthPromise = null;
    }
  })();
  return inFlightDiskHealthPromise;
}

async function readThermalSensors(): Promise<TemperatureSensor[]> {
  const now = Date.now();
  if (cachedThermal && now - cachedThermal.timestamp < THERMAL_CACHE_TTL_MS) {
    return cachedThermal.items;
  }
  const sensors: TemperatureSensor[] = [];
  try {
    const entries = await fs.readdir('/sys/class/thermal');
    for (const entry of entries) {
      if (!entry.startsWith('thermal_zone')) continue;
      try {
        const tempRaw = await fs.readFile(`/sys/class/thermal/${entry}/temp`, 'utf8');
        const milli = Number(tempRaw.trim());
        if (!Number.isFinite(milli) || milli <= 0) continue;
        let label = entry;
        try {
          label = (await fs.readFile(`/sys/class/thermal/${entry}/type`, 'utf8')).trim() || entry;
        } catch {
          // keep zone name
        }
        const celsius = Number((milli > 1000 ? milli / 1000 : milli).toFixed(1));
        if (celsius > 0 && celsius < 150) {
          sensors.push({ label, celsius });
        }
      } catch {
        // unreadable zone
      }
    }
  } catch {
    // thermal sysfs unavailable
  }
  if (sensors.length === 0) {
    try {
      const hwmons = await fs.readdir('/sys/class/hwmon');
      for (const hw of hwmons) {
        const base = `/sys/class/hwmon/${hw}`;
        let hwName = hw;
        try {
          hwName = (await fs.readFile(`${base}/name`, 'utf8')).trim() || hw;
        } catch {
          // keep hw
        }
        try {
          const files = await fs.readdir(base);
          for (const f of files) {
            const m = f.match(/^temp(\d+)_input$/);
            if (!m) continue;
            const raw = (await fs.readFile(`${base}/${f}`, 'utf8')).trim();
            const milli = Number(raw);
            if (!Number.isFinite(milli) || milli <= 0) continue;
            const celsius = Number((milli > 1000 ? milli / 1000 : milli).toFixed(1));
            if (celsius > 0 && celsius < 150) {
              let label = hwName;
              try {
                const lbl = (await fs.readFile(`${base}/temp${m[1]}_label`, 'utf8')).trim();
                if (lbl) label = `${hwName}: ${lbl}`;
              } catch {
                // use hwName
              }
              sensors.push({ label, celsius });
            }
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // hwmon unavailable
    }
  }
  const result = sensors.slice(0, 8);
  cachedThermal = { timestamp: Date.now(), items: result };
  return result;
}

async function readBatteryInfo(): Promise<BatteryInfo> {
  const now = Date.now();
  if (cachedBattery && now - cachedBattery.timestamp < BATTERY_CACHE_TTL_MS) {
    return cachedBattery.info;
  }
  const fallback: BatteryInfo = {
    present: false,
    percent: null,
    status: 'Unknown',
  };

  try {
    const base = '/sys/class/power_supply';
    const entries = await fs.readdir(base);
    let acConnected: boolean | undefined;
    const capacities: number[] = [];
    let resolvedStatus: BatteryInfo['status'] = 'Unknown';

    for (const entry of entries) {
      let supplyType = '';
      try {
        supplyType = (await fs.readFile(`${base}/${entry}/type`, 'utf8')).trim();
      } catch {
        // ignore unreadable type
      }

      if (supplyType === 'Mains' || entry.startsWith('AC') || entry.startsWith('ADP')) {
        try {
          const onlineRaw = (await fs.readFile(`${base}/${entry}/online`, 'utf8')).trim();
          if (onlineRaw === '1') acConnected = true;
          else if (onlineRaw === '0' && acConnected === undefined) acConnected = false;
        } catch {
          // ignore
        }
        continue;
      }

      if (supplyType === 'Battery' || supplyType === 'UPS' || /^BAT\d+$/i.test(entry)) {
        try {
          const capRaw = (await fs.readFile(`${base}/${entry}/capacity`, 'utf8')).trim();
          const cap = Number(capRaw);
          if (Number.isFinite(cap) && cap >= 0 && cap <= 100) {
            capacities.push(cap);
          }
          try {
            const stRaw = (await fs.readFile(`${base}/${entry}/status`, 'utf8')).trim();
            if (
              stRaw === 'Charging' ||
              stRaw === 'Discharging' ||
              stRaw === 'Full' ||
              stRaw === 'Not charging'
            ) {
              resolvedStatus = stRaw;
            }
          } catch {
            // ignore missing status
          }
        } catch {
          // ignore battery without capacity
        }
      }
    }

    if (capacities.length === 0) {
      const info = acConnected !== undefined ? { ...fallback, acConnected } : fallback;
      cachedBattery = { timestamp: Date.now(), info };
      return info;
    }

    const avgPct = Number(
      (capacities.reduce((sum, v) => sum + v, 0) / capacities.length).toFixed(1)
    );
    const info: BatteryInfo = {
      present: true,
      percent: avgPct,
      status: resolvedStatus,
      acConnected,
    };
    cachedBattery = { timestamp: Date.now(), info };
    return info;
  } catch {
    cachedBattery = { timestamp: Date.now(), info: fallback };
    return fallback;
  }
}

export async function collectSystemMetrics(dockerMode: 'socket' | 'local'): Promise<SystemMetrics> {
  if (inFlightMetricsPromise) {
    return inFlightMetricsPromise;
  }
  if (lastMetrics && Date.now() - lastMetrics.timestamp < 900) {
    return lastMetrics;
  }

  inFlightMetricsPromise = (async () => {
    const now = Date.now();
    const cpus = os.cpus();
    let currSnapshots = (await readProcStatSnapshots()) ?? snapshotOsCpus();

    if (!prevProcSnapshots) {
      prevProcSnapshots = currSnapshots;
      await new Promise((r) => setTimeout(r, 250));
      currSnapshots = (await readProcStatSnapshots()) ?? snapshotOsCpus();
    }

    const calcSnapshotPct = (key: string, fallback = 0): number => {
      const curr = currSnapshots.get(key);
      const prev = prevProcSnapshots?.get(key);
      if (!curr || !prev) return fallback;
      const totalDelta = curr.total - prev.total;
      const idleDelta = curr.idle - prev.idle;
      if (totalDelta <= 0) return fallback;
      const usage = ((totalDelta - idleDelta) / totalDelta) * 100;
      return Number(Math.max(0, Math.min(100, usage)).toFixed(1));
    };

    const perCore: CpuCoreMetric[] = cpus.map((cpu, idx) => ({
      core: idx,
      model: cpu.model,
      speedMhz: cpu.speed,
      usagePercent: calcSnapshotPct(
        `cpu${idx}`,
        lastMetrics?.cpu.perCore[idx]?.usagePercent ?? 0
      ),
    }));

    const fallbackAvg =
      perCore.length > 0
        ? Number((perCore.reduce((acc, c) => acc + c.usagePercent, 0) / perCore.length).toFixed(1))
        : 0;
    const avgCpu = currSnapshots.has('cpu')
      ? calcSnapshotPct('cpu', lastMetrics?.cpu.usagePercent ?? fallbackAvg)
      : fallbackAvg;

    const prevAgg = prevProcSnapshots?.get('cpu');
    const currAgg = currSnapshots.get('cpu');
    if (!prevAgg || !currAgg || currAgg.total !== prevAgg.total) {
      prevProcSnapshots = currSnapshots;
    }

  const [memInfo, partitions, diskIo, diskHealth, temperatures, procNet, battery, platformName] = await Promise.all([
    readProcMeminfo(),
    readMountedPartitions(),
    readDiskIoRates(now),
    readDiskHealthCached(),
    readThermalSensors(),
    readProcNetDev(),
    readBatteryInfo(),
    readOsPlatformName(),
  ]);

  const totalBytes = memInfo?.totalBytes ?? os.totalmem();
  const availableBytes = memInfo?.availableBytes ?? os.freemem();
  const cachedBytes = memInfo?.cachedBytes ?? 0;
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const memPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
  const swapTotalBytes = memInfo?.swapTotalBytes ?? 0;
  const swapUsedBytes = memInfo?.swapUsedBytes ?? 0;
  const swapPercent =
    swapTotalBytes > 0 ? Number(((swapUsedBytes / swapTotalBytes) * 100).toFixed(1)) : 0;

  const rootDisk = partitions.find((p) => p.mount === '/') ?? partitions[0] ?? {
    mount: '/',
    totalBytes: 0,
    usedBytes: 0,
    availableBytes: 0,
    usagePercent: 0,
  };

  const osIfaces = os.networkInterfaces();
  const interfaces: NetworkInterfaceInfo[] = [];
  let totalRxBytes = 0;
  let totalTxBytes = 0;
  let totalRxRateKbps = 0;
  let totalTxRateKbps = 0;

  for (const [name, addrs] of Object.entries(osIfaces)) {
    if (!addrs) continue;
    const ipv4 =
      addrs.find((a) => a.family === 'IPv4' && !a.internal) ??
      addrs.find((a) => a.family === 'IPv4');
    if (!ipv4) continue;
    const procStat = procNet.get(name) ?? { rxBytes: 0, txBytes: 0 };
    const prev = prevNetByIface.get(name);
    let rxRateKbps = 0;
    let txRateKbps = 0;
    if (prev && now > prev.timestamp) {
      const sec = (now - prev.timestamp) / 1000;
      rxRateKbps = Math.max(0, (procStat.rxBytes - prev.rxBytes) / 1024 / sec);
      txRateKbps = Math.max(0, (procStat.txBytes - prev.txBytes) / 1024 / sec);
    }
    prevNetByIface.set(name, {
      rxBytes: procStat.rxBytes,
      txBytes: procStat.txBytes,
      timestamp: now,
    });

    if (!ipv4.internal) {
      totalRxBytes += procStat.rxBytes;
      totalTxBytes += procStat.txBytes;
      totalRxRateKbps += rxRateKbps;
      totalTxRateKbps += txRateKbps;
    }

    interfaces.push({
      name,
      address: ipv4.address,
      family: ipv4.family,
      mac: ipv4.mac,
      rxBytes: procStat.rxBytes,
      txBytes: procStat.txBytes,
      rxRateKbps: Number(rxRateKbps.toFixed(1)),
      txRateKbps: Number(txRateKbps.toFixed(1)),
    });
  }

  const maxTempC =
    temperatures.length > 0
      ? Math.max(...temperatures.map((t) => t.celsius))
      : null;

  const localIps = resolveLocalIps(interfaces);
  const loadRaw = os.loadavg();
  const metrics: SystemMetrics = {
    timestamp: now,
    hostname: os.hostname(),
    localIp: localIps[0],
    localIps,
    platform: platformName,
    arch: os.arch(),
    kernel: os.release(),
    uptimeSeconds: Math.floor(os.uptime()),
    cpu: {
      model: cpus[0]?.model ?? 'Linux x86_64 CPU',
      cores: cpus.length,
      usagePercent: avgCpu,
      loadAvg: [
        Number(loadRaw[0].toFixed(2)),
        Number(loadRaw[1].toFixed(2)),
        Number(loadRaw[2].toFixed(2)),
      ],
      perCore,
    },
    memory: {
      totalBytes,
      usedBytes,
      freeBytes: availableBytes,
      cachedBytes,
      usagePercent: memPercent,
      swapTotalBytes,
      swapUsedBytes,
      swapPercent,
    },
    storage: {
      mount: rootDisk.mount,
      totalBytes: rootDisk.totalBytes,
      usedBytes: rootDisk.usedBytes,
      availableBytes: rootDisk.availableBytes,
      usagePercent: rootDisk.usagePercent,
      readRateKbps: diskIo.readRateKbps,
      writeRateKbps: diskIo.writeRateKbps,
      partitions,
      ...(diskHealth.length > 0 ? { diskHealth } : {}),
    },
    network: {
      rxRateKbps: Number(totalRxRateKbps.toFixed(1)),
      txRateKbps: Number(totalTxRateKbps.toFixed(1)),
      totalRxBytes,
      totalTxBytes,
      interfaces,
    },
    temperatures,
    maxTempC,
    battery,
    dockerMode,
  };

  lastMetrics = metrics;
  return metrics;
  })();

  try {
    return await inFlightMetricsPromise;
  } finally {
    inFlightMetricsPromise = null;
  }
}

export function downsampleHistory(points: TelemetryPoint[], range: TelemetryRange): TelemetryPoint[] {
  const windowMs =
    range === '1m'
      ? 60_000
      : range === '5m'
      ? 5 * 60_000
      : range === '15m'
      ? 15 * 60_000
      : 60 * 60_000;

  const cutoff = Date.now() - windowMs;
  const filtered = points.filter((p) => p.timestamp >= cutoff);
  const source = filtered.length > 0 ? filtered : points.slice(-30);
  const targetCount = 90;
  if (source.length <= targetCount) return source;

  const bucketSize = source.length / targetCount;
  const sampled: TelemetryPoint[] = [];
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.min(source.length, Math.floor((i + 1) * bucketSize));
    const slice = source.slice(start, Math.max(start + 1, end));
    const len = slice.length;
    const avg = (fn: (p: TelemetryPoint) => number) =>
      Number((slice.reduce((acc, p) => acc + fn(p), 0) / len).toFixed(1));
    const temps = slice.map((p) => p.tempC).filter((t): t is number => typeof t === 'number');
    const pings = slice.map((p) => p.pingMs).filter((v): v is number => typeof v === 'number');
    const losses = slice
      .map((p) => p.packetLossPercent)
      .filter((v): v is number => typeof v === 'number');

    sampled.push({
      timestamp: slice[len - 1].timestamp,
      cpuPercent: avg((p) => p.cpuPercent),
      memoryPercent: avg((p) => p.memoryPercent),
      swapPercent: avg((p) => p.swapPercent ?? 0),
      diskReadKbps: avg((p) => p.diskReadKbps ?? 0),
      diskWriteKbps: avg((p) => p.diskWriteKbps ?? 0),
      rxKbps: avg((p) => p.rxKbps),
      txKbps: avg((p) => p.txKbps),
      tempC: temps.length > 0 ? Number((temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1)) : null,
      load1m: avg((p) => p.load1m ?? 0),
      pingMs: pings.length > 0 ? Number((pings.reduce((a, b) => a + b, 0) / pings.length).toFixed(1)) : null,
      ...(losses.length > 0
        ? {
            packetLossPercent: Number(
              (losses.reduce((a, b) => a + b, 0) / losses.length).toFixed(1)
            ),
          }
        : {}),
    });
  }
  return sampled;
}

export function startTelemetrySampler(getDockerMode: () => 'socket' | 'local') {
  const sample = async () => {
    try {
      const m = await collectSystemMetrics(getDockerMode());
      const latestPing = getLatestLocalPing();
      historyBuffer.push({
        timestamp: m.timestamp,
        cpuPercent: m.cpu.usagePercent,
        memoryPercent: m.memory.usagePercent,
        swapPercent: m.memory.swapPercent ?? 0,
        diskReadKbps: m.storage.readRateKbps ?? 0,
        diskWriteKbps: m.storage.writeRateKbps ?? 0,
        rxKbps: m.network.rxRateKbps,
        txKbps: m.network.txRateKbps,
        tempC: m.maxTempC ?? null,
        load1m: m.cpu.loadAvg[0],
        pingMs: latestPing?.avgMs ?? null,
        ...(latestPing ? { packetLossPercent: latestPing.packetLossPercent } : {}),
      });
      if (historyBuffer.length > MAX_HISTORY) {
        historyBuffer.shift();
      }
    } catch {
      // ignore transient sampling error
    }
  };

  void sample();
  const timer = setInterval(() => {
    void sample();
  }, 3000);
  timer.unref();
}

export function getTelemetryHistory(range: TelemetryRange = '5m'): TelemetryPoint[] {
  return downsampleHistory(historyBuffer, range);
}

export function getLatestMetrics(): SystemMetrics | null {
  return lastMetrics;
}

let cachedProcesses: { timestamp: number; items: ProcessItem[] } | null = null;
let inFlightProcessPromise: Promise<ProcessItem[]> | null = null;

export async function readActiveProcesses(): Promise<ProcessItem[]> {
  const now = Date.now();
  if (cachedProcesses && now - cachedProcesses.timestamp < 5000) {
    return cachedProcesses.items;
  }
  if (inFlightProcessPromise) {
    return inFlightProcessPromise;
  }

  inFlightProcessPromise = (async () => {
    try {
      const { stdout } = await execFileAsync(
        'ps',
        ['-eo', 'pid=,stat=,nlwp=,%cpu=,rss=,comm=', '--sort=-%cpu'],
        { timeout: 2500, env: { ...process.env, LC_ALL: 'C' } }
      );
      const byPid = new Map<number, ProcessItem>();
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const cols = trimmed.split(/\s+/, 6);
        if (cols.length < 6) continue;
        const pid = Number.parseInt(cols[0], 10);
        if (!Number.isFinite(pid) || pid <= 0) continue;
        const cpuPct = Number.parseFloat(cols[3].replace(',', '.')) || 0;
        const rssKb = Number.parseInt(cols[4], 10) || 0;
        const item: ProcessItem = {
          pid,
          name: cols[5].trim().slice(0, 64),
          state: cols[1].slice(0, 2) || 'S',
          cpuPercent: Number(Math.max(0, cpuPct).toFixed(2)),
          memoryMb: Number((rssKb / 1024).toFixed(1)),
          threads: Math.max(1, Number.parseInt(cols[2], 10) || 1),
        };
        byPid.set(pid, item);
      }

      const all = Array.from(byPid.values());
      const topCpu = [...all].sort((a, b) => (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0)).slice(0, 15);
      const topMem = [...all].sort((a, b) => b.memoryMb - a.memoryMb).slice(0, 15);
      const merged = new Map<number, ProcessItem>();
      for (const p of [...topCpu, ...topMem]) merged.set(p.pid, p);
      const finalItems = Array.from(merged.values())
        .sort((a, b) => b.memoryMb - a.memoryMb)
        .slice(0, 28);
      cachedProcesses = { timestamp: Date.now(), items: finalItems };
      return finalItems;
    } catch {
      // Fallback to /proc scan if ps fails
      const processes: ProcessItem[] = [];
      try {
        const entries = await fs.readdir('/proc');
        for (const entry of entries) {
          if (!/^\d+$/.test(entry)) continue;
          try {
            const statusRaw = await fs.readFile(`/proc/${entry}/status`, 'utf8');
            let name = 'process';
            let state = 'S';
            let vmRssKb = 0;
            let threads = 1;
            for (const line of statusRaw.split('\n')) {
              if (line.startsWith('Name:')) name = line.slice(5).trim();
              else if (line.startsWith('State:')) state = line.slice(6).trim().slice(0, 1);
              else if (line.startsWith('VmRSS:')) {
                const match = line.match(/(\d+)/);
                if (match) vmRssKb = Number(match[1]);
              } else if (line.startsWith('Threads:')) {
                const match = line.match(/(\d+)/);
                if (match) threads = Number(match[1]);
              }
            }
            processes.push({
              pid: Number(entry),
              name,
              state,
              cpuPercent: 0,
              memoryMb: Number((vmRssKb / 1024).toFixed(1)),
              threads,
            });
          } catch {
            // process may have exited
          }
        }
      } catch {
        // /proc unavailable
      }
      const fallback = processes.sort((a, b) => b.memoryMb - a.memoryMb).slice(0, 20);
      cachedProcesses = { timestamp: Date.now(), items: fallback };
      return fallback;
    } finally {
      inFlightProcessPromise = null;
    }
  })();

  return inFlightProcessPromise;
}
