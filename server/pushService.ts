import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import * as webpush from 'web-push';
import type { PwaPushStatusDTO, PwaPushSubscriptionDTO } from '../src/types/system.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const PUSH_FILE = path.join(DATA_DIR, 'push-subscriptions.json');
const MAX_SUBSCRIPTIONS = 30;

interface StoredPushSubscription {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceLabel: string;
  createdAt: string;
  lastSuccessAt?: string;
  lastError?: string;
}

interface StoredPushConfig {
  enabled: boolean;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  subscriptions: StoredPushSubscription[];
}

export interface PwaPushPayload {
  title: string;
  body: string;
  tag: string;
  url?: string;
  severity?: 'warning' | 'critical' | 'resolved' | 'info';
  timestamp?: string;
  nodeName?: string;
  nodeId?: string;
  monitorId?: string;
  metric?: string;
}

let cachedPushConfig: StoredPushConfig | null = null;
let pushWriteChain: Promise<unknown> = Promise.resolve();

function withPushLock<T>(task: () => Promise<T>): Promise<T> {
  const next = pushWriteChain.then(task, task);
  pushWriteChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function stripQuotes(val: string | undefined): string {
  return (val ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function isDisallowedPushHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipVersion === 6) {
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.') ||
      host.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
  }
  return false;
}

function validatePushSubscriptionInput(input: {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown };
}): {
  endpoint: string;
  endpointHost: string;
  keys: { p256dh: string; auth: string };
} {
  const rawEndpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!rawEndpoint || rawEndpoint.length > 2048) {
    throw new Error('Endpoint PushSubscription tidak valid.');
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawEndpoint);
  } catch {
    throw new Error('URL endpoint PushSubscription tidak valid.');
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Endpoint Web Push wajib menggunakan protokol HTTPS.');
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('Endpoint Web Push tidak boleh menyertakan kredensial pada URL.');
  }
  if (isDisallowedPushHost(parsedUrl.hostname)) {
    throw new Error('Host endpoint Web Push tidak diizinkan.');
  }

  const p256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
  const auth = typeof input.keys?.auth === 'string' ? input.keys.auth.trim() : '';
  if (
    !p256dh ||
    !auth ||
    p256dh.length > 512 ||
    auth.length > 512 ||
    !/^[A-Za-z0-9_-]+=*$/.test(p256dh) ||
    !/^[A-Za-z0-9_-]+=*$/.test(auth)
  ) {
    throw new Error('Kunci enkripsi PushSubscription (p256dh/auth) tidak valid.');
  }

  return {
    endpoint: parsedUrl.toString(),
    endpointHost: parsedUrl.hostname,
    keys: { p256dh, auth },
  };
}

function sanitizeDeviceLabel(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').trim() : '';
  if (!clean) return 'Perangkat PWA';
  return clean.slice(0, 80);
}

function normalizeVapidSubject(raw: string): string {
  const clean = raw.trim();
  if (!clean) return 'mailto:admin@jagaku.local';
  if (clean.startsWith('mailto:') || clean.startsWith('https://')) {
    return clean;
  }
  if (clean.includes('@')) {
    return `mailto:${clean}`;
  }
  return 'mailto:admin@jagaku.local';
}

async function persistPushConfig(config: StoredPushConfig): Promise<void> {
  cachedPushConfig = config;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(PUSH_FILE, JSON.stringify(config, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

async function readOrInitPushConfig(): Promise<StoredPushConfig> {
  const envPublic = stripQuotes(process.env.VAPID_PUBLIC_KEY);
  const envPrivate = stripQuotes(process.env.VAPID_PRIVATE_KEY);
  const envSubject = normalizeVapidSubject(stripQuotes(process.env.VAPID_SUBJECT));

  if (cachedPushConfig) {
    if (envPublic && envPrivate) {
      return {
        ...cachedPushConfig,
        vapidPublicKey: envPublic,
        vapidPrivateKey: envPrivate,
        vapidSubject: envSubject,
      };
    }
    return cachedPushConfig;
  }

  try {
    const raw = await fs.readFile(PUSH_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredPushConfig>;
    const validSubs = Array.isArray(parsed.subscriptions)
      ? parsed.subscriptions.filter(
          (s): s is StoredPushSubscription =>
            Boolean(s && typeof s.endpoint === 'string' && s.keys?.p256dh && s.keys?.auth)
        )
      : [];

    if (
      typeof parsed.vapidPublicKey === 'string' &&
      parsed.vapidPublicKey.length > 20 &&
      typeof parsed.vapidPrivateKey === 'string' &&
      parsed.vapidPrivateKey.length > 20
    ) {
      cachedPushConfig = {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        vapidPublicKey: parsed.vapidPublicKey,
        vapidPrivateKey: parsed.vapidPrivateKey,
        vapidSubject: normalizeVapidSubject(parsed.vapidSubject || envSubject),
        subscriptions: validSubs.slice(0, MAX_SUBSCRIPTIONS),
      };
    } else {
      const generated = webpush.generateVAPIDKeys();
      cachedPushConfig = {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        vapidPublicKey: generated.publicKey,
        vapidPrivateKey: generated.privateKey,
        vapidSubject: envSubject,
        subscriptions: validSubs.slice(0, MAX_SUBSCRIPTIONS),
      };
      await persistPushConfig(cachedPushConfig);
    }
  } catch {
    const generated = webpush.generateVAPIDKeys();
    cachedPushConfig = {
      enabled: true,
      vapidPublicKey: generated.publicKey,
      vapidPrivateKey: generated.privateKey,
      vapidSubject: envSubject,
      subscriptions: [],
    };
    await persistPushConfig(cachedPushConfig);
  }

  if (envPublic && envPrivate) {
    return {
      ...cachedPushConfig,
      vapidPublicKey: envPublic,
      vapidPrivateKey: envPrivate,
      vapidSubject: envSubject,
    };
  }
  return cachedPushConfig;
}

function toSubscriptionDTO(sub: StoredPushSubscription): PwaPushSubscriptionDTO {
  let endpointHost = 'push-service';
  try {
    endpointHost = new URL(sub.endpoint).hostname;
  } catch {
    // ignore
  }
  return {
    id: sub.id,
    deviceLabel: sub.deviceLabel,
    endpointHost,
    createdAt: sub.createdAt,
    lastSuccessAt: sub.lastSuccessAt,
    lastError: sub.lastError,
  };
}

export async function getPwaPushStatus(): Promise<PwaPushStatusDTO> {
  const cfg = await readOrInitPushConfig();
  return {
    enabled: cfg.enabled,
    publicKey: cfg.vapidPublicKey,
    subscriptionCount: cfg.subscriptions.length,
    subscriptions: cfg.subscriptions.map(toSubscriptionDTO),
  };
}

export async function setPwaPushEnabled(enabled: boolean): Promise<PwaPushStatusDTO> {
  return withPushLock(async () => {
    const cfg = await readOrInitPushConfig();
    const next: StoredPushConfig = {
      ...cfg,
      enabled: Boolean(enabled),
    };
    await persistPushConfig(next);
    return {
      enabled: next.enabled,
      publicKey: next.vapidPublicKey,
      subscriptionCount: next.subscriptions.length,
      subscriptions: next.subscriptions.map(toSubscriptionDTO),
    };
  });
}

export async function registerPwaPushSubscription(params: {
  subscription: {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
  deviceLabel?: unknown;
}): Promise<PwaPushStatusDTO> {
  const validated = validatePushSubscriptionInput(params.subscription ?? {});
  const deviceLabel = sanitizeDeviceLabel(params.deviceLabel);

  return withPushLock(async () => {
    const cfg = await readOrInitPushConfig();
    const nowIso = new Date().toISOString();
    const filteredSubs = cfg.subscriptions.filter((s) => s.endpoint !== validated.endpoint);
    const nextSubs = [
      {
        id: crypto.randomUUID(),
        endpoint: validated.endpoint,
        keys: validated.keys,
        deviceLabel,
        createdAt: nowIso,
      },
      ...filteredSubs,
    ];

    const trimmedSubs = nextSubs.slice(0, MAX_SUBSCRIPTIONS);
    const nextCfg: StoredPushConfig = {
      ...cfg,
      subscriptions: trimmedSubs,
    };
    await persistPushConfig(nextCfg);
    return {
      enabled: nextCfg.enabled,
      publicKey: nextCfg.vapidPublicKey,
      subscriptionCount: nextCfg.subscriptions.length,
      subscriptions: nextCfg.subscriptions.map(toSubscriptionDTO),
    };
  });
}

export async function unregisterPwaPushSubscription(params: {
  endpoint?: string;
  id?: string;
}): Promise<PwaPushStatusDTO> {
  const cleanEndpoint = typeof params.endpoint === 'string' ? params.endpoint.trim() : '';
  const cleanId = typeof params.id === 'string' ? params.id.trim() : '';

  return withPushLock(async () => {
    const cfg = await readOrInitPushConfig();
    const nextSubs = cfg.subscriptions.filter((s) => {
      if (cleanEndpoint && s.endpoint === cleanEndpoint) return false;
      if (cleanId && s.id === cleanId) return false;
      return true;
    });

    const nextCfg: StoredPushConfig = {
      ...cfg,
      subscriptions: nextSubs,
    };
    await persistPushConfig(nextCfg);
    return {
      enabled: nextCfg.enabled,
      publicKey: nextCfg.vapidPublicKey,
      subscriptionCount: nextCfg.subscriptions.length,
      subscriptions: nextCfg.subscriptions.map(toSubscriptionDTO),
    };
  });
}

export async function sendPushToAllSubscribers(
  payload: PwaPushPayload,
  options?: { ignoreDisabled?: boolean }
): Promise<{ sent: number; failed: number; removed: number; total: number }> {
  const cfg = await readOrInitPushConfig();
  if (!options?.ignoreDisabled && !cfg.enabled) {
    return { sent: 0, failed: 0, removed: 0, total: cfg.subscriptions.length };
  }
  if (cfg.subscriptions.length === 0) {
    return { sent: 0, failed: 0, removed: 0, total: 0 };
  }

  const bodyJson = JSON.stringify({
    title: payload.title,
    body: payload.body,
    tag: payload.tag,
    url: payload.url || '/?open=alerts',
    severity: payload.severity || 'info',
    timestamp: payload.timestamp || new Date().toISOString(),
    nodeName: payload.nodeName,
    nodeId: payload.nodeId,
    monitorId: payload.monitorId,
    metric: payload.metric,
  });

  const vapidDetails = {
    subject: cfg.vapidSubject,
    publicKey: cfg.vapidPublicKey,
    privateKey: cfg.vapidPrivateKey,
  };

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = new Set<string>();
  const successEndpoints = new Set<string>();
  const errorsByEndpoint = new Map<string, string>();

  await Promise.all(
    cfg.subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          bodyJson,
          {
            vapidDetails,
            TTL: 3600,
            urgency: payload.severity === 'critical' ? 'high' : 'normal',
            timeout: 8000,
          }
        );
        sent += 1;
        successEndpoints.add(sub.endpoint);
      } catch (err) {
        const wpErr = err as { statusCode?: number; message?: string };
        if (wpErr?.statusCode === 404 || wpErr?.statusCode === 410) {
          expiredEndpoints.add(sub.endpoint);
        } else {
          failed += 1;
          errorsByEndpoint.set(
            sub.endpoint,
            wpErr?.statusCode ? `HTTP ${wpErr.statusCode}` : (wpErr?.message || 'Push gagal').slice(0, 120)
          );
        }
      }
    })
  );

  if (expiredEndpoints.size > 0 || successEndpoints.size > 0 || errorsByEndpoint.size > 0) {
    const nowIso = new Date().toISOString();
    await withPushLock(async () => {
      const latest = await readOrInitPushConfig();
      const updatedSubs = latest.subscriptions
        .filter((s) => !expiredEndpoints.has(s.endpoint))
        .map((s) => {
          if (successEndpoints.has(s.endpoint)) {
            return { ...s, lastSuccessAt: nowIso, lastError: undefined };
          }
          const errText = errorsByEndpoint.get(s.endpoint);
          if (errText) {
            return { ...s, lastError: errText };
          }
          return s;
        });
      await persistPushConfig({
        ...latest,
        subscriptions: updatedSubs,
      });
    });
  }

  return {
    sent,
    failed,
    removed: expiredEndpoints.size,
    total: cfg.subscriptions.length,
  };
}
