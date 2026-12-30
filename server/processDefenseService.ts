import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ClusterProcessConsumer,
  DatabaseServiceStatus,
  ProcessDefenseNodeSummary,
  ProcessWatchRule,
  ProcessWatchStatusItem,
  ServerNodeSummary,
} from '../src/types/system.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const PROCESS_WATCH_FILE = path.join(DATA_DIR, 'process-watches.json');

let cachedWatches: ProcessWatchRule[] | null = null;
let watchWriteChain: Promise<unknown> = Promise.resolve();

function withWatchLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = watchWriteChain.then(fn, fn);
  watchWriteChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function readProcessWatches(): Promise<ProcessWatchRule[]> {
  if (cachedWatches) return [...cachedWatches];
  try {
    const raw = await fs.readFile(PROCESS_WATCH_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cachedWatches = parsed
        .map((item) => {
          const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim() : '';
          const pattern = typeof o.pattern === 'string' && o.pattern.trim() ? o.pattern.trim() : '';
          if (!id || !pattern) return null;
          return {
            id: id.slice(0, 64),
            label:
              typeof o.label === 'string' && o.label.trim()
                ? o.label.trim().slice(0, 64)
                : pattern.slice(0, 64),
            type: o.type === 'systemd' ? 'systemd' : 'keyword',
            pattern: pattern.slice(0, 80),
            nodeId:
              typeof o.nodeId === 'string' && o.nodeId.trim() ? o.nodeId.trim().slice(0, 64) : 'local-node',
            createdAt:
              typeof o.createdAt === 'string' && o.createdAt.trim()
                ? o.createdAt
                : new Date().toISOString(),
          } satisfies ProcessWatchRule;
        })
        .filter((x): x is ProcessWatchRule => Boolean(x));
      return [...cachedWatches];
    }
  } catch {
    // file absent
  }
  cachedWatches = [];
  return [];
}

async function persistProcessWatches(rules: ProcessWatchRule[]): Promise<void> {
  cachedWatches = rules;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(PROCESS_WATCH_FILE, JSON.stringify(rules, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export async function addProcessWatch(input: {
  label?: unknown;
  type?: unknown;
  pattern?: unknown;
  nodeId?: unknown;
}): Promise<ProcessWatchRule> {
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim() : '';
  if (pattern.length < 2 || pattern.length > 80) {
    throw new Error('Target service/kata kunci proses harus 2–80 karakter.');
  }
  const type: 'systemd' | 'keyword' = input.type === 'systemd' ? 'systemd' : 'keyword';
  const label =
    typeof input.label === 'string' && input.label.trim()
      ? input.label.trim().slice(0, 64)
      : pattern.slice(0, 64);
  const nodeId =
    typeof input.nodeId === 'string' && input.nodeId.trim()
      ? input.nodeId.trim().slice(0, 64)
      : 'local-node';

  return withWatchLock(async () => {
    const existing = await readProcessWatches();
    if (existing.length >= 40) {
      throw new Error('Maksimal 40 aturan Process Watch dapat didaftarkan.');
    }
    const rule: ProcessWatchRule = {
      id: `pw-${crypto.randomBytes(5).toString('hex')}`,
      label,
      type,
      pattern,
      nodeId,
      createdAt: new Date().toISOString(),
    };
    await persistProcessWatches([rule, ...existing]);
    return rule;
  });
}

export async function deleteProcessWatch(id: string): Promise<void> {
  const cleanId = id.trim();
  if (!cleanId) throw new Error('ID Process Watch tidak valid.');
  await withWatchLock(async () => {
    const existing = await readProcessWatches();
    const next = existing.filter((r) => r.id !== cleanId);
    if (next.length === existing.length) {
      throw new Error('Aturan Process Watch tidak ditemukan.');
    }
    await persistProcessWatches(next);
  });
}

export function detectNodeDatabaseServices(node: ServerNodeSummary): DatabaseServiceStatus {
  const services = node.metrics?.services ?? [];
  const processes = node.metrics?.processes ?? [];
  const containers = node.metrics?.containers ?? [];
  const ports = node.metrics?.security?.listeningPorts ?? [];

  const isServiceActive = (patterns: RegExp[]) =>
    services.some(
      (s) =>
        patterns.some((re) => re.test(s.name)) &&
        s.activeState?.toLowerCase() === 'active'
    );
  const isProcRunning = (patterns: RegExp[]) =>
    processes.some((p) => patterns.some((re) => re.test(p.name)));
  const isContainerRunning = (patterns: RegExp[]) =>
    containers.some(
      (c) =>
        c.status === 'running' &&
        (patterns.some((re) => re.test(c.name)) || patterns.some((re) => re.test(c.image)))
    );
  const isPortListening = (port: number) => ports.some((p) => p.port === port);

  const mysqlUp =
    isServiceActive([/^(mysql|mysqld|mariadb)(@|\.)?/i]) ||
    isProcRunning([/^(mysqld|mariadbd|mysql)$/i]) ||
    isContainerRunning([/\b(mysql|mariadb)\b/i]) ||
    isPortListening(3306);

  const postgresUp =
    isServiceActive([/^postgresql(@|\.)?/i]) ||
    isProcRunning([/^(postgres|postgresql)$/i]) ||
    isContainerRunning([/\bpostgres(ql)?\b/i]) ||
    isPortListening(5432);

  return {
    mysql: mysqlUp ? 'running' : 'down',
    postgresql: postgresUp ? 'running' : 'down',
  };
}

export function evaluateProcessWatchStatuses(
  nodes: ServerNodeSummary[],
  rules: ProcessWatchRule[]
): ProcessWatchStatusItem[] {
  const results: ProcessWatchStatusItem[] = [];

  for (const rule of rules) {
    const targetNodes =
      rule.nodeId === 'all'
        ? nodes
        : nodes.filter((n) => n.id === rule.nodeId);

    const patLower = rule.pattern.toLowerCase();
    const normUnit = patLower.endsWith('.service') ? patLower : `${patLower}.service`;

    for (const node of targetNodes) {
      if (node.disabled || node.status === 'disabled') {
        continue;
      }
      if (!node.metrics || node.status === 'offline') {
        results.push({
          ruleId: rule.id,
          label: rule.label,
          type: rule.type,
          pattern: rule.pattern,
          nodeId: node.id,
          nodeName: node.name,
          isHub: node.isLocal,
          healthy: false,
          matchedCount: 0,
          detail: 'Node sedang offline / belum mengirim telemetry',
        });
        continue;
      }

      if (rule.type === 'systemd') {
        const services = node.metrics.services ?? [];
        const matched = services.filter((s) => {
          const n = s.name.toLowerCase();
          return n === patLower || n === normUnit || n.includes(patLower);
        });
        const activeCount = matched.filter(
          (s) => s.activeState?.toLowerCase() === 'active'
        ).length;
        const firstState = matched[0]
          ? `${matched[0].activeState}/${matched[0].subState}`
          : 'unit tidak ditemukan';
        results.push({
          ruleId: rule.id,
          label: rule.label,
          type: rule.type,
          pattern: rule.pattern,
          nodeId: node.id,
          nodeName: node.name,
          isHub: node.isLocal,
          healthy: activeCount > 0,
          matchedCount: activeCount,
          detail:
            activeCount > 0
              ? `Active (${matched.find((s) => s.activeState?.toLowerCase() === 'active')?.name ?? rule.pattern})`
              : `DOWN (${firstState})`,
        });
      } else {
        const procs = node.metrics.processes ?? [];
        const matched = procs.filter((p) => p.name.toLowerCase().includes(patLower));
        results.push({
          ruleId: rule.id,
          label: rule.label,
          type: rule.type,
          pattern: rule.pattern,
          nodeId: node.id,
          nodeName: node.name,
          isHub: node.isLocal,
          healthy: matched.length > 0,
          matchedCount: matched.length,
          detail:
            matched.length > 0
              ? `${matched.length} proses cocok (PID ${matched[0].pid}: ${matched[0].name})`
              : `Tidak ada proses aktif cocok "${rule.pattern}"`,
        });
      }
    }
  }

  return results;
}

export function buildProcessDefenseData(
  nodes: ServerNodeSummary[],
  rules: ProcessWatchRule[],
  filterNodeId?: string
): {
  nodeSummaries: ProcessDefenseNodeSummary[];
  watchStatuses: ProcessWatchStatusItem[];
  topCpu: ClusterProcessConsumer[];
  topMemory: ClusterProcessConsumer[];
} {
  const allStatuses = evaluateProcessWatchStatuses(nodes, rules);

  const nodeSummaries: ProcessDefenseNodeSummary[] = nodes.map((node) => ({
    id: node.id,
    name: node.name,
    isHub: node.isLocal,
    online: node.status !== 'offline' && node.status !== 'disabled',
    watchedCount: allStatuses.filter((st) => st.nodeId === node.id).length,
    databases: detectNodeDatabaseServices(node),
  }));

  const scopedStatuses =
    filterNodeId && filterNodeId !== 'all'
      ? allStatuses.filter((s) => s.nodeId === filterNodeId)
      : allStatuses;

  const consumers: ClusterProcessConsumer[] = [];
  for (const node of nodes) {
    if (filterNodeId && filterNodeId !== 'all' && node.id !== filterNodeId) continue;
    for (const proc of node.metrics?.processes ?? []) {
      consumers.push({
        nodeId: node.id,
        nodeName: node.name,
        isHub: node.isLocal,
        pid: proc.pid,
        name: proc.name,
        cpuPercent: Number((proc.cpuPercent ?? 0).toFixed(2)),
        memoryMb: Number((proc.memoryMb ?? 0).toFixed(1)),
      });
    }
  }

  const topCpu = [...consumers]
    .sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryMb - a.memoryMb)
    .slice(0, 15);
  const topMemory = [...consumers]
    .sort((a, b) => b.memoryMb - a.memoryMb || b.cpuPercent - a.cpuPercent)
    .slice(0, 15);

  return {
    nodeSummaries,
    watchStatuses: scopedStatuses,
    topCpu,
    topMemory,
  };
}
