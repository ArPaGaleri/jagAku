import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  IncidentCategory,
  IncidentCounts,
  IncidentItem,
  IncidentSeverity,
  IncidentStatus,
  IncidentsResponse,
} from '../src/types/system.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const INCIDENTS_FILE = path.join(DATA_DIR, 'incidents.json');
const MAX_INCIDENTS = 500;
const DEFAULT_BURST_DEDUPE_MS = 5_000;

interface IncidentStoreData {
  incidents: IncidentItem[];
}

export interface RecordIncidentInput {
  severity: IncidentSeverity;
  category: IncidentCategory;
  title: string;
  detail: string;
  nodeId: string;
  nodeName: string;
  nodeRole?: 'hub' | 'agent' | 'domain';
  sourceTag: string;
  sourceIp?: string;
  username?: string;
  telegramDelivered?: boolean;
  dedupeKey?: string;
  dedupeMs?: number;
}

let cachedIncidents: IncidentItem[] | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();
const recentDedupeMap = new Map<string, { id: string; at: number }>();

function withIncidentLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function normalizeNodeRole(nodeId: string, explicit?: 'hub' | 'agent' | 'domain'): 'hub' | 'agent' | 'domain' {
  if (explicit) return explicit;
  if (nodeId === 'local-node') return 'hub';
  if (nodeId.startsWith('srv-')) return 'agent';
  return 'domain';
}

function sanitizeText(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen) || fallback;
}

function isValidStatus(value: unknown): value is IncidentStatus {
  return value === 'open' || value === 'acknowledged' || value === 'resolved';
}

function isValidSeverity(value: unknown): value is IncidentSeverity {
  return value === 'critical' || value === 'high' || value === 'medium' || value === 'info';
}

function isValidCategory(value: unknown): value is IncidentCategory {
  return (
    value === 'access' ||
    value === 'security' ||
    value === 'system' ||
    value === 'network' ||
    value === 'container' ||
    value === 'availability'
  );
}

async function ensureIncidentsLoaded(): Promise<IncidentItem[]> {
  if (cachedIncidents !== null) return cachedIncidents;
  try {
    const raw = await fs.readFile(INCIDENTS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<IncidentStoreData>;
    if (Array.isArray(parsed.incidents)) {
      cachedIncidents = parsed.incidents
        .filter((item): item is IncidentItem => Boolean(item && typeof item.id === 'string'))
        .map((item) => ({
          ...item,
          severity: isValidSeverity(item.severity) ? item.severity : 'info',
          status: isValidStatus(item.status) ? item.status : 'open',
          category: isValidCategory(item.category) ? item.category : 'system',
          nodeRole: normalizeNodeRole(item.nodeId, item.nodeRole),
          telegramDelivered: Boolean(item.telegramDelivered),
        }));
      return cachedIncidents;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[jagaku-incidents] Gagal membaca data/incidents.json:', (err as Error).message);
    }
  }
  cachedIncidents = [];
  return cachedIncidents;
}

async function persistIncidents(items: IncidentItem[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmpFile = `${INCIDENTS_FILE}.tmp.${process.pid}.${Date.now()}`;
  const payload = JSON.stringify({ incidents: items }, null, 2);
  await fs.writeFile(tmpFile, payload, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmpFile, INCIDENTS_FILE);
  cachedIncidents = items;
}

/**
 * When enforcing MAX_INCIDENTS, remove oldest resolved items first, then oldest
 * acknowledged items, preserving OPEN incidents whenever possible so nothing
 * requiring manual review silently disappears.
 */
function pruneIncidents(items: IncidentItem[]): IncidentItem[] {
  if (items.length <= MAX_INCIDENTS) return items;
  const next = [...items];
  const dropByStatus = (target: IncidentStatus) => {
    for (let i = next.length - 1; i >= 0 && next.length > MAX_INCIDENTS; i -= 1) {
      if (next[i].status === target) {
        next.splice(i, 1);
      }
    }
  };
  dropByStatus('resolved');
  dropByStatus('acknowledged');
  if (next.length > MAX_INCIDENTS) {
    next.length = MAX_INCIDENTS;
  }
  return next;
}

function computeCounts(items: IncidentItem[]): IncidentCounts {
  const counts: IncidentCounts = {
    total: items.length,
    open: 0,
    acknowledged: 0,
    resolved: 0,
    critical: 0,
    high: 0,
    medium: 0,
    info: 0,
  };
  for (const item of items) {
    counts[item.status] += 1;
    counts[item.severity] += 1;
  }
  return counts;
}

function pruneDedupeMap(now: number): void {
  if (recentDedupeMap.size < 400) return;
  for (const [key, entry] of recentDedupeMap.entries()) {
    if (now - entry.at > 120_000) {
      recentDedupeMap.delete(key);
    }
  }
}

/**
 * Record a new incident into the persistent Threat & Incident Queue.
 * Always initializes status as `open`. Never auto-resolves or auto-acknowledges
 * any existing open incident, and is completely isolated from alert history clearing.
 */
export async function recordIncident(input: RecordIncidentInput): Promise<IncidentItem> {
  return withIncidentLock(async () => {
    const items = await ensureIncidentsLoaded();
    const now = Date.now();
    pruneDedupeMap(now);

    const dedupeWindow = Math.max(0, input.dedupeMs ?? DEFAULT_BURST_DEDUPE_MS);
    const dedupeKey = input.dedupeKey
      ? input.dedupeKey
      : `${input.nodeId}|${input.category}|${input.title}|${input.sourceIp ?? ''}`;

    if (dedupeWindow > 0) {
      const prev = recentDedupeMap.get(dedupeKey);
      if (prev && now - prev.at < dedupeWindow) {
        const existing = items.find((i) => i.id === prev.id);
        if (existing) {
          if (input.telegramDelivered && !existing.telegramDelivered) {
            existing.telegramDelivered = true;
            existing.updatedAt = new Date(now).toISOString();
            await persistIncidents(items);
          }
          return existing;
        }
      }
    }

    const nowIso = new Date(now).toISOString();
    const item: IncidentItem = {
      id: `inc-${crypto.randomUUID()}`,
      severity: isValidSeverity(input.severity) ? input.severity : 'info',
      status: 'open',
      category: isValidCategory(input.category) ? input.category : 'system',
      title: sanitizeText(input.title, 140, 'Server Event'),
      detail: sanitizeText(input.detail, 420, '-'),
      nodeId: sanitizeText(input.nodeId, 80, 'local-node'),
      nodeName: sanitizeText(input.nodeName, 120, 'Hub Server'),
      nodeRole: normalizeNodeRole(input.nodeId, input.nodeRole),
      sourceTag: sanitizeText(input.sourceTag, 80, 'System Monitor'),
      sourceIp: input.sourceIp ? sanitizeText(input.sourceIp, 80) : undefined,
      username: input.username ? sanitizeText(input.username, 64) : undefined,
      telegramDelivered: Boolean(input.telegramDelivered),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const next = pruneIncidents([item, ...items]);
    await persistIncidents(next);
    recentDedupeMap.set(dedupeKey, { id: item.id, at: now });
    return item;
  });
}

export async function markIncidentTelegramDelivered(id: string, delivered: boolean): Promise<void> {
  if (!id || !delivered) return;
  return withIncidentLock(async () => {
    const items = await ensureIncidentsLoaded();
    const target = items.find((item) => item.id === id);
    if (!target || target.telegramDelivered) return;
    target.telegramDelivered = true;
    target.updatedAt = new Date().toISOString();
    await persistIncidents(items);
  });
}

export async function listIncidents(filters: {
  severity?: string;
  status?: string;
  nodeId?: string;
  q?: string;
  limit?: number;
} = {}): Promise<IncidentsResponse> {
  const items = await ensureIncidentsLoaded();
  const counts = computeCounts(items);

  const nodeMap = new Map<string, { id: string; name: string; role: 'hub' | 'agent' | 'domain' }>();
  for (const item of items) {
    if (!nodeMap.has(item.nodeId)) {
      nodeMap.set(item.nodeId, { id: item.nodeId, name: item.nodeName, role: item.nodeRole });
    }
  }

  const sev = filters.severity && filters.severity !== 'all' ? filters.severity.toLowerCase() : '';
  const st = filters.status && filters.status !== 'all' ? filters.status.toLowerCase() : '';
  const nodeId = filters.nodeId && filters.nodeId !== 'all' ? filters.nodeId : '';
  const query = (filters.q || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(MAX_INCIDENTS, Number(filters.limit) || MAX_INCIDENTS));

  const filtered = items.filter((item) => {
    if (sev && item.severity !== sev) return false;
    if (st && item.status !== st) return false;
    if (nodeId && item.nodeId !== nodeId) return false;
    if (query) {
      const haystack = [
        item.title,
        item.detail,
        item.nodeName,
        item.sourceTag,
        item.sourceIp ?? '',
        item.username ?? '',
        item.category,
        item.severity,
        item.status,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  return {
    incidents: filtered.slice(0, limit),
    counts,
    nodes: Array.from(nodeMap.values()),
  };
}

export async function updateIncidentStatus(
  id: string,
  status: IncidentStatus,
  actorName: string
): Promise<IncidentItem | null> {
  if (!isValidStatus(status)) {
    throw new Error('Status insiden tidak valid.');
  }
  return withIncidentLock(async () => {
    const items = await ensureIncidentsLoaded();
    const target = items.find((item) => item.id === id);
    if (!target) return null;

    const nowIso = new Date().toISOString();
    const cleanActor = sanitizeText(actorName, 64, 'admin');
    target.status = status;
    target.updatedAt = nowIso;

    if (status === 'open') {
      delete target.acknowledgedAt;
      delete target.acknowledgedBy;
      delete target.resolvedAt;
      delete target.resolvedBy;
    } else if (status === 'acknowledged') {
      target.acknowledgedAt = nowIso;
      target.acknowledgedBy = cleanActor;
      delete target.resolvedAt;
      delete target.resolvedBy;
    } else if (status === 'resolved') {
      if (!target.acknowledgedAt) {
        target.acknowledgedAt = nowIso;
        target.acknowledgedBy = cleanActor;
      }
      target.resolvedAt = nowIso;
      target.resolvedBy = cleanActor;
    }

    await persistIncidents(items);
    return target;
  });
}

export async function acknowledgeAllOpenIncidents(actorName: string): Promise<{
  updatedCount: number;
  counts: IncidentCounts;
}> {
  return withIncidentLock(async () => {
    const items = await ensureIncidentsLoaded();
    const nowIso = new Date().toISOString();
    const cleanActor = sanitizeText(actorName, 64, 'admin');
    let updatedCount = 0;

    for (const item of items) {
      if (item.status === 'open') {
        item.status = 'acknowledged';
        item.acknowledgedAt = nowIso;
        item.acknowledgedBy = cleanActor;
        item.updatedAt = nowIso;
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      await persistIncidents(items);
    }

    return {
      updatedCount,
      counts: computeCounts(items),
    };
  });
}
