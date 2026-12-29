import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DailyTrafficBucket,
  MonthlyTrafficBucket,
  NetworkTrafficQuota,
} from '../src/types/system.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TRAFFIC_FILE = path.join(DATA_DIR, 'traffic-stats.json');
const FLUSH_INTERVAL_MS = 30_000;
const MAX_DAILY_BUCKETS = 35;
const MAX_MONTHLY_BUCKETS = 12;

interface TrafficCounterBucket {
  rxBytes: number;
  txBytes: number;
}

interface NodeTrafficRecord {
  lastRxBytes: number;
  lastTxBytes: number;
  lastUptimeSeconds?: number;
  trackingSince: string;
  updatedAt: string;
  daily: Record<string, TrafficCounterBucket>;
  monthly: Record<string, TrafficCounterBucket>;
}

interface StoredTrafficFile {
  version: number;
  nodes: Record<string, NodeTrafficRecord>;
}

let store: StoredTrafficFile | null = null;
let initPromise: Promise<StoredTrafficFile> | null = null;
let dirty = false;
let lastFlushedAt = 0;
let flushTimer: NodeJS.Timeout | null = null;
let writeChain: Promise<unknown> = Promise.resolve();

const dateKeyFormatters = new Map<string, Intl.DateTimeFormat>();

function getDateKeyFormatter(tz: string): Intl.DateTimeFormat | null {
  const cached = dateKeyFormatters.get(tz);
  if (cached) return cached;
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    if (dateKeyFormatters.size < 32) {
      dateKeyFormatters.set(tz, fmt);
    }
    return fmt;
  } catch {
    return null;
  }
}

function getDateKeysInTimezone(timezone?: string, dateObj: Date = new Date()): {
  dateKey: string;
  monthKey: string;
  yesterdayKey: string;
  prevMonthKey: string;
} {
  const tz = timezone?.trim() || 'Asia/Jakarta';
  const fmt = getDateKeyFormatter(tz);
  const formatDateKey = (d: Date): string => {
    if (!fmt) return d.toISOString().slice(0, 10);
    try {
      const parts = fmt.formatToParts(d);
      const y = parts.find((p) => p.type === 'year')?.value ?? String(d.getUTCFullYear());
      const m = parts.find((p) => p.type === 'month')?.value ?? String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = parts.find((p) => p.type === 'day')?.value ?? String(d.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    } catch {
      return d.toISOString().slice(0, 10);
    }
  };

  const dateKey = formatDateKey(dateObj);
  const monthKey = dateKey.slice(0, 7);

  const yestDate = new Date(dateObj.getTime() - 24 * 60 * 60 * 1000);
  const yesterdayKey = formatDateKey(yestDate);

  const [yStr, mStr] = monthKey.split('-');
  let y = Number(yStr);
  let m = Number(mStr) - 1;
  if (m <= 0) {
    m = 12;
    y -= 1;
  }
  const prevMonthKey = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;

  return { dateKey, monthKey, yesterdayKey, prevMonthKey };
}

function pruneBuckets(rec: NodeTrafficRecord): void {
  const dailyKeys = Object.keys(rec.daily).sort();
  if (dailyKeys.length > MAX_DAILY_BUCKETS) {
    for (const k of dailyKeys.slice(0, dailyKeys.length - MAX_DAILY_BUCKETS)) {
      delete rec.daily[k];
    }
  }
  const monthlyKeys = Object.keys(rec.monthly).sort();
  if (monthlyKeys.length > MAX_MONTHLY_BUCKETS) {
    for (const k of monthlyKeys.slice(0, monthlyKeys.length - MAX_MONTHLY_BUCKETS)) {
      delete rec.monthly[k];
    }
  }
}

async function ensureLoaded(): Promise<StoredTrafficFile> {
  if (store) return store;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const raw = await fs.readFile(TRAFFIC_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredTrafficFile>;
      if (parsed && typeof parsed.nodes === 'object' && parsed.nodes) {
        const cleanNodes: Record<string, NodeTrafficRecord> = {};
        for (const [nodeId, rawRec] of Object.entries(parsed.nodes)) {
          if (!rawRec || typeof rawRec !== 'object') continue;
          const cleanDaily: Record<string, TrafficCounterBucket> = {};
          if (rawRec.daily && typeof rawRec.daily === 'object') {
            for (const [dk, bv] of Object.entries(rawRec.daily)) {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || !bv) continue;
              cleanDaily[dk] = {
                rxBytes: Math.max(0, Number(bv.rxBytes) || 0),
                txBytes: Math.max(0, Number(bv.txBytes) || 0),
              };
            }
          }
          const cleanMonthly: Record<string, TrafficCounterBucket> = {};
          if (rawRec.monthly && typeof rawRec.monthly === 'object') {
            for (const [mk, bv] of Object.entries(rawRec.monthly)) {
              if (!/^\d{4}-\d{2}$/.test(mk) || !bv) continue;
              cleanMonthly[mk] = {
                rxBytes: Math.max(0, Number(bv.rxBytes) || 0),
                txBytes: Math.max(0, Number(bv.txBytes) || 0),
              };
            }
          }
          cleanNodes[nodeId] = {
            lastRxBytes: Math.max(0, Number(rawRec.lastRxBytes) || 0),
            lastTxBytes: Math.max(0, Number(rawRec.lastTxBytes) || 0),
            lastUptimeSeconds:
              typeof rawRec.lastUptimeSeconds === 'number' && Number.isFinite(rawRec.lastUptimeSeconds)
                ? Math.max(0, rawRec.lastUptimeSeconds)
                : undefined,
            trackingSince:
              typeof rawRec.trackingSince === 'string' && rawRec.trackingSince
                ? rawRec.trackingSince
                : new Date().toISOString(),
            updatedAt:
              typeof rawRec.updatedAt === 'string' && rawRec.updatedAt
                ? rawRec.updatedAt
                : new Date().toISOString(),
            daily: cleanDaily,
            monthly: cleanMonthly,
          };
          pruneBuckets(cleanNodes[nodeId]);
        }
        store = { version: 1, nodes: cleanNodes };
        return store;
      }
    } catch {
      // ignore missing or corrupt file, start clean
    }
    store = { version: 1, nodes: {} };
    return store;
  })();

  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export async function flushTrafficStore(): Promise<void> {
  if (!store || !dirty) return;
  const snapshot = JSON.stringify(store);
  dirty = false;
  lastFlushedAt = Date.now();
  const next = writeChain.then(async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      await fs.writeFile(TRAFFIC_FILE, snapshot, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // ignore transient disk write error
    }
  });
  writeChain = next.then(
    () => undefined,
    () => undefined
  );
  await next;
}

function scheduleFlush(): void {
  dirty = true;
  const now = Date.now();
  if (now - lastFlushedAt >= FLUSH_INTERVAL_MS) {
    void flushTrafficStore();
    return;
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushTrafficStore();
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref();
  }
}

export async function initTrafficStore(): Promise<void> {
  await ensureLoaded();
}

export async function recordTrafficSample(
  nodeId: string,
  totalRxBytes: number,
  totalTxBytes: number,
  opts?: { timezone?: string; uptimeSeconds?: number; hasInterfaces?: boolean }
): Promise<void> {
  if (!nodeId) return;
  const rx = Number(totalRxBytes);
  const tx = Number(totalTxBytes);
  if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) return;

  const data = await ensureLoaded();
  const nowIso = new Date().toISOString();
  const { dateKey, monthKey } = getDateKeysInTimezone(opts?.timezone);
  const uptime =
    typeof opts?.uptimeSeconds === 'number' && Number.isFinite(opts.uptimeSeconds)
      ? Math.max(0, opts.uptimeSeconds)
      : undefined;

  const existing = data.nodes[nodeId];
  if (!existing) {
    if (rx === 0 && tx === 0 && opts?.hasInterfaces === false) return;
    data.nodes[nodeId] = {
      lastRxBytes: rx,
      lastTxBytes: tx,
      lastUptimeSeconds: uptime,
      trackingSince: nowIso,
      updatedAt: nowIso,
      daily: { [dateKey]: { rxBytes: 0, txBytes: 0 } },
      monthly: { [monthKey]: { rxBytes: 0, txBytes: 0 } },
    };
    scheduleFlush();
    return;
  }

  // Guard against transient empty/shutdown payloads where counters drop to exact 0
  if ((existing.lastRxBytes > 0 || existing.lastTxBytes > 0) && rx === 0 && tx === 0 && !opts?.hasInterfaces) {
    return;
  }

  const uptimeReset =
    uptime !== undefined &&
    existing.lastUptimeSeconds !== undefined &&
    uptime < existing.lastUptimeSeconds - 30;

  let deltaRx = 0;
  if (rx >= existing.lastRxBytes) {
    deltaRx = rx - existing.lastRxBytes;
  } else if (uptimeReset) {
    deltaRx = rx;
  }

  let deltaTx = 0;
  if (tx >= existing.lastTxBytes) {
    deltaTx = tx - existing.lastTxBytes;
  } else if (uptimeReset) {
    deltaTx = tx;
  }

  existing.lastRxBytes = rx;
  existing.lastTxBytes = tx;
  if (uptime !== undefined) {
    existing.lastUptimeSeconds = uptime;
  }
  existing.updatedAt = nowIso;

  if (!existing.daily[dateKey]) {
    existing.daily[dateKey] = { rxBytes: 0, txBytes: 0 };
  }
  if (!existing.monthly[monthKey]) {
    existing.monthly[monthKey] = { rxBytes: 0, txBytes: 0 };
  }

  if (deltaRx > 0 || deltaTx > 0) {
    existing.daily[dateKey].rxBytes += deltaRx;
    existing.daily[dateKey].txBytes += deltaTx;
    existing.monthly[monthKey].rxBytes += deltaRx;
    existing.monthly[monthKey].txBytes += deltaTx;
    pruneBuckets(existing);
    scheduleFlush();
  } else if (!dirty) {
    scheduleFlush();
  }
}

export function getTrafficQuotaSummarySync(
  nodeId: string,
  monthlyQuotaGb?: number,
  timezone?: string
): NetworkTrafficQuota | undefined {
  if (!store) return undefined;
  const rec = store.nodes[nodeId];
  if (!rec) return undefined;

  const { dateKey, monthKey, yesterdayKey, prevMonthKey } = getDateKeysInTimezone(timezone);
  const today = rec.daily[dateKey] ?? { rxBytes: 0, txBytes: 0 };
  const yesterday = rec.daily[yesterdayKey];
  const month = rec.monthly[monthKey] ?? { rxBytes: 0, txBytes: 0 };
  const prevMonth = rec.monthly[prevMonthKey];

  const dailyHistory: DailyTrafficBucket[] = Object.keys(rec.daily)
    .sort()
    .slice(-14)
    .map((date) => ({
      date,
      rxBytes: Math.round(rec.daily[date].rxBytes),
      txBytes: Math.round(rec.daily[date].txBytes),
    }));

  const monthlyHistory: MonthlyTrafficBucket[] = Object.keys(rec.monthly)
    .sort()
    .slice(-6)
    .map((monthStr) => ({
      month: monthStr,
      rxBytes: Math.round(rec.monthly[monthStr].rxBytes),
      txBytes: Math.round(rec.monthly[monthStr].txBytes),
    }));

  const cleanQuotaGb =
    typeof monthlyQuotaGb === 'number' && Number.isFinite(monthlyQuotaGb) && monthlyQuotaGb > 0
      ? Number(monthlyQuotaGb.toFixed(1))
      : undefined;

  return {
    todayRxBytes: Math.round(today.rxBytes),
    todayTxBytes: Math.round(today.txBytes),
    ...(yesterday
      ? {
          yesterdayRxBytes: Math.round(yesterday.rxBytes),
          yesterdayTxBytes: Math.round(yesterday.txBytes),
        }
      : {}),
    monthRxBytes: Math.round(month.rxBytes),
    monthTxBytes: Math.round(month.txBytes),
    ...(prevMonth
      ? {
          prevMonthRxBytes: Math.round(prevMonth.rxBytes),
          prevMonthTxBytes: Math.round(prevMonth.txBytes),
        }
      : {}),
    dailyHistory,
    monthlyHistory,
    trackingSince: rec.trackingSince,
    ...(cleanQuotaGb !== undefined ? { monthlyQuotaGb: cleanQuotaGb } : {}),
  };
}

export async function resetNodeTrafficStats(nodeId: string): Promise<void> {
  const data = await ensureLoaded();
  if (data.nodes[nodeId]) {
    delete data.nodes[nodeId];
    dirty = true;
    await flushTrafficStore();
  }
}
