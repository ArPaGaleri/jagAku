import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AuditLogItem } from '../src/types/system.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const AUDIT_FILE = path.join(DATA_DIR, 'activity-audit.json');
const MAX_AUDIT_LOGS = 1000;

let auditCache: AuditLogItem[] | null = null;
const recentActivityDedupe = new Map<string, number>();

export async function readAuditLogs(filter?: {
  nodeId?: string;
  category?: string;
  limit?: number;
}): Promise<AuditLogItem[]> {
  if (!auditCache) {
    try {
      const raw = await fs.readFile(AUDIT_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        auditCache = parsed as AuditLogItem[];
      } else {
        auditCache = [];
      }
    } catch {
      auditCache = [];
    }
  }

  let items = auditCache;
  if (filter?.nodeId && filter.nodeId !== 'all') {
    items = items.filter((i) => i.nodeId === filter.nodeId);
  }
  if (filter?.category && filter.category !== 'all') {
    items = items.filter((i) => i.category === filter.category);
  }
  const limit =
    typeof filter?.limit === 'number' && Number.isFinite(filter.limit) && filter.limit > 0
      ? Math.min(MAX_AUDIT_LOGS, Math.floor(filter.limit))
      : 300;
  return items.slice(0, limit);
}

export async function clearAuditLogs(nodeId?: string): Promise<void> {
  const existing = await readAuditLogs({ limit: MAX_AUDIT_LOGS });
  const next =
    nodeId && nodeId !== 'all' ? existing.filter((item) => item.nodeId !== nodeId) : [];
  auditCache = next;
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(AUDIT_FILE, JSON.stringify(next, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // ignore write error
  }
}

export async function recordServerActivity(payload: {
  nodeId: string;
  nodeName: string;
  category: AuditLogItem['category'];
  action: string;
  description: string;
  user?: string;
  sourceIp?: string;
  timestamp?: string;
  dedupeMs?: number;
}): Promise<AuditLogItem | null> {
  const now = Date.now();
  const parsedTs = payload.timestamp ? Date.parse(payload.timestamp) : NaN;
  const isoTimestamp = Number.isFinite(parsedTs)
    ? new Date(parsedTs).toISOString()
    : new Date(now).toISOString();

  const dedupeWindow = payload.dedupeMs ?? 0;
  if (dedupeWindow > 0) {
    for (const [k, ts] of recentActivityDedupe.entries()) {
      if (now - ts > 60_000) recentActivityDedupe.delete(k);
    }
    const dedupeKey = `${payload.nodeId}|${payload.category}|${payload.action}|${payload.user ?? ''}|${payload.description}`;
    const prevTs = recentActivityDedupe.get(dedupeKey);
    if (prevTs && now - prevTs < dedupeWindow) {
      return null;
    }
    recentActivityDedupe.set(dedupeKey, now);
  }

  await readAuditLogs({ limit: MAX_AUDIT_LOGS });
  const logs = auditCache ?? [];

  if (payload.timestamp) {
    const dupHistorical = logs.some(
      (x) =>
        x.nodeId === (payload.nodeId || 'local-node') &&
        x.action === (payload.action || 'execute').slice(0, 48) &&
        x.description === (payload.description || 'Aktivitas sistem').slice(0, 400) &&
        x.timestamp === isoTimestamp
    );
    if (dupHistorical) return null;
  }

  const item: AuditLogItem = {
    id: `act-${crypto.randomBytes(6).toString('hex')}`,
    nodeId: (payload.nodeId || 'local-node').slice(0, 64),
    nodeName: (payload.nodeName || 'Server Lokal').slice(0, 80),
    category: payload.category || 'system',
    action: (payload.action || 'execute').slice(0, 48),
    description: (payload.description || 'Aktivitas sistem').slice(0, 400),
    user: (payload.user || 'System / Admin').slice(0, 64),
    sourceIp: (payload.sourceIp || 'Lokal').slice(0, 64),
    timestamp: isoTimestamp,
  };

  logs.unshift(item);
  if (payload.timestamp && logs.length > 1) {
    logs.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  }
  if (logs.length > MAX_AUDIT_LOGS) {
    logs.length = MAX_AUDIT_LOGS;
  }
  auditCache = logs;

  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(AUDIT_FILE, JSON.stringify(logs, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // ignore write error
  }

  return item;
}
