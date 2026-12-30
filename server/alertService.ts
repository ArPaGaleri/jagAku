import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';
import type {
  AlertEvent,
  GlobalAlertThresholds,
  MaintenanceModeConfig,
  ServerNodeSummary,
  TelegramAlertConfigDTO,
  TelegramDigestConfig,
  UptimeMonitorSummary,
} from '../src/types/system.ts';
import { formatAlertNotificationTitle, resolveAlertDeepLink } from '../src/utils/format.ts';
import { markIncidentTelegramDelivered, recordIncident } from './incidentService.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const ALERTS_FILE = path.join(DATA_DIR, 'alerts.json');
const MAX_HISTORY = 60;

const DEFAULT_TIMEZONE = process.env.TZ?.trim() || 'Asia/Jakarta';

interface StoredAlertConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
  messageThreadId: string;
  timezone: string;
  offlineAlertedNodes: Record<string, boolean>;
  globalThresholds: GlobalAlertThresholds;
  maintenance: {
    until: string | null;
    reason?: string;
    startedAt?: string;
  };
  digest: TelegramDigestConfig;
  history: AlertEvent[];
}

const DEFAULT_DIGEST: TelegramDigestConfig = {
  enabled: false,
  frequency: 'daily',
  timeHHMM: '08:00',
  dayOfWeek: 1, // Senin
};

const DEFAULT_THRESHOLDS: GlobalAlertThresholds = {
  cpuPercent: 85,
  memoryPercent: 85,
  storagePercent: 90,
  tempCelsius: 80,
  bandwidthMbps: 0,
  loadAvg1m: 0,
  batteryPercent: 25,
  offlineAlert: true,
  recoveryAlert: true,
  powerAlert: true,
  loginAlert: true,
  cooldownMinutes: 10,
  consecutiveChecks: 3,
};

function sanitizeTimeHHMM(raw: unknown, fallback = '08:00'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const m = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) return fallback;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function buildMaintenanceDTO(raw?: StoredAlertConfig['maintenance']): MaintenanceModeConfig {
  const until = raw?.until ?? null;
  const untilMs = until ? Date.parse(until) : NaN;
  const active = Number.isFinite(untilMs) && untilMs > Date.now();
  return {
    active,
    until: active ? until : null,
    ...(active && raw?.reason ? { reason: raw.reason } : {}),
    ...(active && raw?.startedAt ? { startedAt: raw.startedAt } : {}),
  };
}

function isMaintenanceActive(config: StoredAlertConfig): boolean {
  const until = config.maintenance?.until;
  if (!until) return false;
  const ms = Date.parse(until);
  return Number.isFinite(ms) && ms > Date.now();
}

let cachedConfig: StoredAlertConfig | null = null;
let alertWriteChain: Promise<unknown> = Promise.resolve();
let alertEvalChain: Promise<unknown> = Promise.resolve();

const TELEGRAM_DEDUPE_WINDOW_MS = 5000;
const recentTelegramDispatches = new Map<string, number>();
const recentEventDispatches = new Map<string, number>();

function withAlertLock<T>(task: () => Promise<T>): Promise<T> {
  const next = alertWriteChain.then(task, task);
  alertWriteChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function withAlertEvalLock<T>(task: () => Promise<T>): Promise<T> {
  const next = alertEvalChain.then(task, task);
  alertEvalChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function claimEventDispatchSlot(key: string, windowMs = TELEGRAM_DEDUPE_WINDOW_MS): boolean {
  const now = Date.now();
  for (const [k, ts] of recentEventDispatches.entries()) {
    if (now - ts > 60_000) recentEventDispatches.delete(k);
  }
  const prev = recentEventDispatches.get(key);
  if (prev && now - prev < windowMs) {
    return false;
  }
  recentEventDispatches.set(key, now);
  return true;
}

function hasRecentEventDispatch(key: string, windowMs: number): boolean {
  const prev = recentEventDispatches.get(key);
  return Boolean(prev && Date.now() - prev < windowMs);
}

interface MetricAlertTracker {
  streak: number;
  inAlert: boolean;
  lastSentAt: number;
  lastSampleTs?: number;
  firstBreachAt?: number;
}

// Key: `${nodeId}:${metric}`
const alertTrackers = new Map<string, MetricAlertTracker>();

function computeRollingWindowAvg(
  history: ServerNodeSummary['history'],
  selector: (p: ServerNodeSummary['history'][number]) => number,
  windowMs: number,
  fallbackValue: number,
  referenceTs: number
): { value: number; isAveraged: boolean } {
  if (!Array.isArray(history) || history.length === 0) {
    return { value: fallbackValue, isAveraged: false };
  }
  const cutoff = referenceTs - windowMs;
  const recent = history.filter((p) => p.timestamp >= cutoff && p.timestamp <= referenceTs + 5000);
  if (recent.length < 2) {
    return { value: fallbackValue, isAveraged: false };
  }
  const avg = recent.reduce((acc, p) => acc + selector(p), 0) / recent.length;
  return { value: Number(avg.toFixed(1)), isAveraged: true };
}

function clampPercent(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(10, Math.min(100, Math.round(num)));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.max(min, Math.min(max, num)).toFixed(1));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const timeZoneValidCache = new Map<string, boolean>();
function isValidIanaTimeZone(tz: string): boolean {
  const clean = tz.trim();
  if (!clean) return false;
  const cached = timeZoneValidCache.get(clean);
  if (cached !== undefined) return cached;
  let valid = false;
  try {
    new Intl.DateTimeFormat('id-ID', { timeZone: clean });
    valid = true;
  } catch {
    valid = false;
  }
  if (timeZoneValidCache.size < 64) {
    timeZoneValidCache.set(clean, valid);
  }
  return valid;
}

function normalizeTimeZone(raw: unknown, fallback = 'Asia/Jakarta'): string {
  const safeFallback = isValidIanaTimeZone(fallback) ? fallback : 'Asia/Jakarta';
  if (typeof raw !== 'string') return safeFallback;
  const trimmed = raw.trim();
  return isValidIanaTimeZone(trimmed) ? trimmed : safeFallback;
}

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 8) return '••••••••';
  return `${token.slice(0, 4)}••••••${token.slice(-4)}`;
}

async function readAlertConfig(): Promise<StoredAlertConfig> {
  if (cachedConfig) return cachedConfig;
  try {
    const raw = await fs.readFile(ALERTS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredAlertConfig>;
    const rawOfflineMap = parsed.offlineAlertedNodes;
    const offlineAlertedNodes: Record<string, boolean> = {};
    if (rawOfflineMap && typeof rawOfflineMap === 'object' && !Array.isArray(rawOfflineMap)) {
      for (const [k, v] of Object.entries(rawOfflineMap)) {
        if (v === true && k) offlineAlertedNodes[k] = true;
      }
    }

    cachedConfig = {
      enabled: Boolean(parsed.enabled),
      botToken: typeof parsed.botToken === 'string' ? parsed.botToken : '',
      chatId: typeof parsed.chatId === 'string' ? parsed.chatId : '',
      messageThreadId: typeof parsed.messageThreadId === 'string' ? parsed.messageThreadId : '',
      timezone: normalizeTimeZone(parsed.timezone, DEFAULT_TIMEZONE),
      offlineAlertedNodes,
      globalThresholds: {
        cpuPercent: clampPercent(parsed.globalThresholds?.cpuPercent, DEFAULT_THRESHOLDS.cpuPercent),
        memoryPercent: clampPercent(
          parsed.globalThresholds?.memoryPercent,
          DEFAULT_THRESHOLDS.memoryPercent
        ),
        storagePercent: clampPercent(
          parsed.globalThresholds?.storagePercent,
          DEFAULT_THRESHOLDS.storagePercent
        ),
        tempCelsius: clampInt(
          parsed.globalThresholds?.tempCelsius,
          0,
          120,
          DEFAULT_THRESHOLDS.tempCelsius
        ),
        bandwidthMbps: clampInt(
          parsed.globalThresholds?.bandwidthMbps,
          0,
          100000,
          DEFAULT_THRESHOLDS.bandwidthMbps
        ),
        loadAvg1m: clampFloat(
          parsed.globalThresholds?.loadAvg1m,
          0,
          500,
          DEFAULT_THRESHOLDS.loadAvg1m
        ),
        batteryPercent: clampInt(
          parsed.globalThresholds?.batteryPercent,
          0,
          95,
          DEFAULT_THRESHOLDS.batteryPercent
        ),
        offlineAlert:
          typeof parsed.globalThresholds?.offlineAlert === 'boolean'
            ? parsed.globalThresholds.offlineAlert
            : DEFAULT_THRESHOLDS.offlineAlert,
        recoveryAlert:
          typeof parsed.globalThresholds?.recoveryAlert === 'boolean'
            ? parsed.globalThresholds.recoveryAlert
            : DEFAULT_THRESHOLDS.recoveryAlert,
        powerAlert:
          typeof parsed.globalThresholds?.powerAlert === 'boolean'
            ? parsed.globalThresholds.powerAlert
            : DEFAULT_THRESHOLDS.powerAlert,
        loginAlert:
          typeof parsed.globalThresholds?.loginAlert === 'boolean'
            ? parsed.globalThresholds.loginAlert
            : DEFAULT_THRESHOLDS.loginAlert,
        cooldownMinutes: clampInt(
          parsed.globalThresholds?.cooldownMinutes,
          1,
          1440,
          DEFAULT_THRESHOLDS.cooldownMinutes
        ),
        consecutiveChecks: clampInt(
          parsed.globalThresholds?.consecutiveChecks,
          1,
          20,
          DEFAULT_THRESHOLDS.consecutiveChecks
        ),
      },
      maintenance: {
        until:
          typeof parsed.maintenance?.until === 'string' && parsed.maintenance.until
            ? parsed.maintenance.until
            : null,
        reason:
          typeof parsed.maintenance?.reason === 'string'
            ? parsed.maintenance.reason.slice(0, 140)
            : undefined,
        startedAt:
          typeof parsed.maintenance?.startedAt === 'string'
            ? parsed.maintenance.startedAt
            : undefined,
      },
      digest: {
        enabled: Boolean(parsed.digest?.enabled),
        frequency: parsed.digest?.frequency === 'weekly' ? 'weekly' : 'daily',
        timeHHMM: sanitizeTimeHHMM(parsed.digest?.timeHHMM, DEFAULT_DIGEST.timeHHMM),
        dayOfWeek: clampInt(parsed.digest?.dayOfWeek, 0, 6, DEFAULT_DIGEST.dayOfWeek),
        ...(typeof parsed.digest?.lastSentKey === 'string'
          ? { lastSentKey: parsed.digest.lastSentKey }
          : {}),
        ...(typeof parsed.digest?.lastSentAt === 'string'
          ? { lastSentAt: parsed.digest.lastSentAt }
          : {}),
      },
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY) : [],
    };
    return cachedConfig;
  } catch {
    cachedConfig = {
      enabled: false,
      botToken: '',
      chatId: '',
      messageThreadId: '',
      timezone: normalizeTimeZone(DEFAULT_TIMEZONE, 'Asia/Jakarta'),
      offlineAlertedNodes: {},
      globalThresholds: { ...DEFAULT_THRESHOLDS },
      maintenance: { until: null },
      digest: { ...DEFAULT_DIGEST },
      history: [],
    };
    return cachedConfig;
  }
}

async function persistAlertConfig(config: StoredAlertConfig): Promise<void> {
  cachedConfig = config;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(ALERTS_FILE, JSON.stringify(config, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

async function setNodeOfflineAlertState(nodeId: string, isOffline: boolean): Promise<void> {
  return withAlertLock(async () => {
    const config = await readAlertConfig();
    const currentlySet = Boolean(config.offlineAlertedNodes[nodeId]);
    if (currentlySet === isOffline) return;
    const nextMap = { ...config.offlineAlertedNodes };
    if (isOffline) {
      nextMap[nodeId] = true;
    } else {
      delete nextMap[nodeId];
    }
    await persistAlertConfig({
      ...config,
      offlineAlertedNodes: nextMap,
    });
  });
}

function stripQuotes(val: string | undefined): string {
  return (val ?? '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function getEffectiveCredentials(config: StoredAlertConfig): {
  botToken: string;
  chatId: string;
  messageThreadId: string;
  envConfigured: boolean;
} {
  const envToken = stripQuotes(process.env.TELEGRAM_BOT_TOKEN).replace(/^bot/i, '');
  const envChatId = stripQuotes(process.env.TELEGRAM_CHAT_ID);
  const envTopicId =
    stripQuotes(process.env.TELEGRAM_TOPIC_ID) ||
    stripQuotes(process.env.TELEGRAM_MESSAGE_THREAD_ID);
  return {
    botToken: envToken || config.botToken,
    chatId: envChatId || config.chatId,
    messageThreadId: envTopicId || config.messageThreadId,
    envConfigured: Boolean(envToken && envChatId),
  };
}

export async function getAlertConfigDTO(): Promise<TelegramAlertConfigDTO> {
  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);
  return {
    enabled: config.enabled,
    hasBotToken: creds.botToken.length > 0,
    botTokenPreview: maskToken(creds.botToken),
    envConfigured: creds.envConfigured,
    chatId: creds.chatId,
    messageThreadId: creds.messageThreadId,
    timezone: config.timezone,
    globalThresholds: { ...config.globalThresholds },
    maintenance: buildMaintenanceDTO(config.maintenance),
    digest: { ...config.digest },
  };
}

export async function getAlertHistory(): Promise<AlertEvent[]> {
  const config = await readAlertConfig();
  return [...config.history];
}

export async function clearAlertHistory(): Promise<void> {
  return withAlertLock(async () => {
    const config = await readAlertConfig();
    await persistAlertConfig({
      ...config,
      history: [],
    });
  });
}

export async function updateAlertConfig(payload: {
  enabled?: boolean;
  botToken?: string;
  clearBotToken?: boolean;
  chatId?: string;
  messageThreadId?: string;
  timezone?: string;
  globalThresholds?: Partial<GlobalAlertThresholds>;
  digest?: Partial<TelegramDigestConfig>;
}): Promise<TelegramAlertConfigDTO> {
  return withAlertLock(async () => {
    const current = await readAlertConfig();

  let nextBotToken = current.botToken;
  if (payload.clearBotToken) {
    nextBotToken = '';
  } else if (typeof payload.botToken === 'string' && payload.botToken.trim().length > 0) {
    const trimmed = payload.botToken.trim().replace(/^bot/i, '');
    if (!/^\d{5,25}:[A-Za-z0-9_-]{15,60}$/.test(trimmed)) {
      throw new Error('Format Bot Token Telegram tidak valid (contoh: 123456789:ABCdef...).');
    }
    nextBotToken = trimmed;
  }

  let nextChatId = current.chatId;
  if (typeof payload.chatId === 'string') {
    const trimmedChat = payload.chatId.trim();
    if (trimmedChat && !/^-?\d{3,25}$|^@[A-Za-z0-9_]{4,}$/.test(trimmedChat)) {
      throw new Error('Format Chat ID Telegram tidak valid (angka ID seperti 123456789, ID grup -100..., atau @username channel).');
    }
    nextChatId = trimmedChat;
  }

  let nextMessageThreadId = current.messageThreadId;
  if (typeof payload.messageThreadId === 'string') {
    const trimmedThread = payload.messageThreadId.trim();
    if (trimmedThread && !/^\d{1,15}$/.test(trimmedThread)) {
      throw new Error('Format Topic ID / Message Thread ID Telegram harus berupa angka.');
    }
    nextMessageThreadId = trimmedThread;
  }

  let nextTimezone = current.timezone;
  if (typeof payload.timezone === 'string' && payload.timezone.trim().length > 0) {
    const trimmedTz = payload.timezone.trim();
    if (!isValidIanaTimeZone(trimmedTz)) {
      throw new Error(`Zona waktu "${trimmedTz}" tidak valid. Gunakan format IANA seperti Asia/Jakarta atau UTC.`);
    }
    nextTimezone = trimmedTz;
  }

  const g = payload.globalThresholds ?? {};
  const nextThresholds: GlobalAlertThresholds = {
    cpuPercent: clampPercent(g.cpuPercent, current.globalThresholds.cpuPercent),
    memoryPercent: clampPercent(g.memoryPercent, current.globalThresholds.memoryPercent),
    storagePercent: clampPercent(g.storagePercent, current.globalThresholds.storagePercent),
    tempCelsius: clampInt(g.tempCelsius, 0, 120, current.globalThresholds.tempCelsius),
    bandwidthMbps: clampInt(g.bandwidthMbps, 0, 100000, current.globalThresholds.bandwidthMbps),
    loadAvg1m: clampFloat(g.loadAvg1m, 0, 500, current.globalThresholds.loadAvg1m),
    batteryPercent: clampInt(g.batteryPercent, 0, 95, current.globalThresholds.batteryPercent),
    offlineAlert:
      typeof g.offlineAlert === 'boolean'
        ? g.offlineAlert
        : current.globalThresholds.offlineAlert,
    recoveryAlert:
      typeof g.recoveryAlert === 'boolean'
        ? g.recoveryAlert
        : current.globalThresholds.recoveryAlert,
    powerAlert:
      typeof g.powerAlert === 'boolean' ? g.powerAlert : current.globalThresholds.powerAlert,
    loginAlert:
      typeof g.loginAlert === 'boolean' ? g.loginAlert : current.globalThresholds.loginAlert,
    cooldownMinutes: clampInt(
      g.cooldownMinutes,
      1,
      1440,
      current.globalThresholds.cooldownMinutes
    ),
    consecutiveChecks: clampInt(
      g.consecutiveChecks,
      1,
      20,
      current.globalThresholds.consecutiveChecks
    ),
  };

  const d = payload.digest;
  const nextDigest: TelegramDigestConfig = d
    ? {
        ...current.digest,
        enabled: typeof d.enabled === 'boolean' ? d.enabled : current.digest.enabled,
        frequency:
          d.frequency === 'weekly'
            ? 'weekly'
            : d.frequency === 'daily'
            ? 'daily'
            : current.digest.frequency,
        timeHHMM:
          d.timeHHMM !== undefined
            ? sanitizeTimeHHMM(d.timeHHMM, current.digest.timeHHMM)
            : current.digest.timeHHMM,
        dayOfWeek:
          d.dayOfWeek !== undefined
            ? clampInt(d.dayOfWeek, 0, 6, current.digest.dayOfWeek)
            : current.digest.dayOfWeek,
      }
    : current.digest;

  const next: StoredAlertConfig = {
    ...current,
    enabled: typeof payload.enabled === 'boolean' ? payload.enabled : current.enabled,
    botToken: nextBotToken,
    chatId: nextChatId,
    messageThreadId: nextMessageThreadId,
    timezone: nextTimezone,
    globalThresholds: nextThresholds,
    digest: nextDigest,
  };

    await persistAlertConfig(next);
    return getAlertConfigDTO();
  });
}

function postTelegramIpv4(
  apiPath: string,
  bodyJson: string
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.telegram.org',
        port: 443,
        path: apiPath,
        method: 'POST',
        family: 4,
        timeout: 8000,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyJson, 'utf8'),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Telegram request timeout (IPv4)'));
    });
    req.on('error', reject);
    req.write(bodyJson);
    req.end();
  });
}

function buildTelegramDedupeKey(
  cleanToken: string,
  cleanChatId: string,
  cleanThreadId: string,
  htmlText: string
): string {
  const normalizedBody = htmlText
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('• <b>Waktu:</b>'))
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
  return crypto
    .createHash('sha256')
    .update(`${cleanToken}|${cleanChatId}|${cleanThreadId}|${normalizedBody}`)
    .digest('hex');
}

async function dispatchTelegramHtml(
  botToken: string,
  chatId: string,
  htmlText: string,
  messageThreadId?: string
): Promise<{ sent: boolean; statusText: string; deduplicated?: boolean }> {
  const cleanToken = botToken.trim().replace(/^bot/i, '');
  const cleanChatId = chatId.trim();
  const cleanThreadId = (messageThreadId ?? '').trim();
  if (!cleanToken || !cleanChatId) {
    return {
      sent: false,
      statusText: 'Bot Token atau Chat ID belum dikonfigurasi',
    };
  }

  // Global 5-second deduplication: check & claim slot synchronously before any async I/O
  const now = Date.now();
  for (const [k, ts] of recentTelegramDispatches.entries()) {
    if (now - ts > 60_000) recentTelegramDispatches.delete(k);
  }
  const dedupeKey = buildTelegramDedupeKey(cleanToken, cleanChatId, cleanThreadId, htmlText);
  const prevDispatchedAt = recentTelegramDispatches.get(dedupeKey);
  if (prevDispatchedAt && now - prevDispatchedAt < TELEGRAM_DEDUPE_WINDOW_MS) {
    return {
      sent: false,
      deduplicated: true,
      statusText: 'Duplikat ditahan (< 5 detik)',
    };
  }
  recentTelegramDispatches.set(dedupeKey, now);

  const payload: Record<string, unknown> = {
    chat_id: cleanChatId,
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (cleanThreadId.length > 0) {
    const threadNum = Number(cleanThreadId);
    if (Number.isInteger(threadNum)) {
      payload.message_thread_id = threadNum;
    }
  }

  const bodyJson = JSON.stringify(payload);
  const safeTokenPath = /^\d{5,25}:[A-Za-z0-9_-]{15,60}$/.test(cleanToken)
    ? cleanToken
    : encodeURIComponent(cleanToken);
  const apiPath = `/bot${safeTokenPath}/sendMessage`;
  // Strictly hardcode Telegram Bot API origin to prevent SSRF
  const apiUrl = `https://api.telegram.org${apiPath}`;

  try {
    let statusCode = 0;
    let rawBody = '';

    try {
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyJson,
        signal: AbortSignal.timeout(8000),
      });
      statusCode = response.status;
      rawBody = await response.text();
    } catch {
      // Fallback to explicit IPv4 socket (avoids broken IPv6 routes on some Proxmox/LXC hosts)
      const ipv4Res = await postTelegramIpv4(apiPath, bodyJson);
      statusCode = ipv4Res.statusCode;
      rawBody = ipv4Res.body;
    }

    if (statusCode < 200 || statusCode >= 300) {
      let detail = `HTTP ${statusCode}`;
      try {
        const errJson = JSON.parse(rawBody) as { description?: string };
        if (errJson.description) {
          detail = errJson.description;
        }
      } catch {
        // ignore JSON parse failure
      }
      console.warn(`[jagaku-telegram] Gagal kirim (${detail}) ke chat ${cleanChatId}`);
      return {
        sent: false,
        statusText: `Gagal Telegram: ${detail}`,
      };
    }

    recentTelegramDispatches.set(dedupeKey, Date.now());
    return {
      sent: true,
      statusText: 'Terkirim ke Telegram',
    };
  } catch (err) {
    const rawMsg = (err as Error).message || 'Kesalahan jaringan';
    // Ensure bot token can never leak in error string
    const safeMsg = rawMsg.split(cleanToken).join('[REDACTED]');
    console.warn(`[jagaku-telegram] Gagal koneksi: ${safeMsg}`);
    return {
      sent: false,
      statusText: `Gagal koneksi Telegram: ${safeMsg}`,
    };
  }
}

import {
  getPwaPushStatus,
  sendPushToAllSubscribers,
  type PwaPushPayload,
} from './pushService.ts';

async function broadcastAlertToPwa(event: AlertEvent, timezone: string): Promise<number> {
  try {
    const formattedTime = formatAlertTime(timezone, new Date(event.timestamp));
    const title = formatAlertNotificationTitle(event);
    const target = resolveAlertDeepLink(event);

    const payload: PwaPushPayload = {
      title,
      body: `${event.message}\n• Waktu: ${formattedTime}`,
      tag: `jagaku-alert-${event.id}`,
      url: target.url,
      severity: event.severity,
      timestamp: event.timestamp,
      nodeName: event.nodeName,
      nodeId: target.nodeId,
      monitorId: target.monitorId,
      metric: event.metric,
    };

    const res = await sendPushToAllSubscribers(payload);
    return res.sent;
  } catch (err) {
    console.warn('[jagaku-push] Gagal broadcast Web Push ke PWA:', (err as Error).message);
    return 0;
  }
}

async function recordIncidentFromAlertEvent(event: AlertEvent): Promise<void> {
  if (
    event.severity === 'resolved' ||
    event.metric === 'recovery' ||
    event.metric === 'test' ||
    event.metric === 'login' ||
    event.metric === 'security' ||
    event.metric === 'service_attack' ||
    event.metric === 'power'
  ) {
    return;
  }

  const isLocal = event.nodeId === 'local-node';
  let category: 'system' | 'network' | 'container' | 'availability' = 'system';
  let severity: 'critical' | 'high' | 'medium' | 'info' =
    event.severity === 'critical' ? 'critical' : event.severity === 'warning' ? 'high' : 'info';
  let sourceTag = isLocal ? 'Hub Telemetry' : 'Remote Agent Telemetry';
  let nodeRole: 'hub' | 'agent' | 'domain' = isLocal
    ? 'hub'
    : event.nodeId.startsWith('srv-')
    ? 'agent'
    : 'domain';
  let title = `${event.nodeName} · ${event.metric.toUpperCase()} Alert`;

  if (event.metric === 'offline') {
    category = 'availability';
    severity = 'critical';
    sourceTag = 'Cluster Heartbeat';
    title = `Server Offline / Unreachable (${event.nodeName})`;
  } else if (event.metric === 'container') {
    category = 'container';
    severity = event.severity === 'critical' ? 'critical' : 'high';
    sourceTag = 'Docker Health';
    title = `Container Issue on ${event.nodeName}`;
  } else if (event.metric === 'bandwidth' || event.metric === 'latency') {
    category = 'network';
    severity = event.severity === 'critical' ? 'high' : 'medium';
    title = `${event.nodeName} · Network ${event.metric === 'latency' ? 'Latency' : 'Bandwidth'} Alert`;
  } else if (event.metric === 'domain') {
    category = 'network';
    severity = 'critical';
    sourceTag = 'Domain & SSL Probe';
    nodeRole = 'domain';
    title = `Domain Down: ${event.nodeName}`;
  } else if (event.metric === 'ssl' || event.metric === 'domain_expiry') {
    category = 'network';
    severity = event.severity === 'critical' ? 'critical' : 'medium';
    sourceTag = 'Domain & SSL Probe';
    nodeRole = 'domain';
    title =
      event.metric === 'ssl'
        ? `SSL Expiry Warning: ${event.nodeName}`
        : `Domain Expiry Warning: ${event.nodeName}`;
  } else if (event.metric === 'battery') {
    category = 'system';
    severity = event.severity === 'critical' ? 'critical' : 'medium';
    title = `Low Battery on ${event.nodeName}`;
  }

  try {
    await recordIncident({
      severity,
      category,
      title,
      detail: `${event.message} (Nilai: ${event.valueLabel}, Batas: ${event.thresholdLabel})`,
      nodeId: event.nodeId,
      nodeName: event.nodeName,
      nodeRole,
      sourceTag,
      telegramDelivered: event.telegramSent,
      dedupeKey: `alert:${event.nodeId}:${event.metric}:${event.valueLabel}`,
      dedupeMs: 15_000,
    });
  } catch (err) {
    console.warn('[jagaku-incidents] Gagal mencatat insiden alert:', (err as Error).message);
  }
}

async function appendAlertEvent(event: AlertEvent): Promise<void> {
  return withAlertLock(async () => {
    const config = await readAlertConfig();
    const nextHistory = [event, ...config.history].slice(0, MAX_HISTORY);
    await persistAlertConfig({
      ...config,
      history: nextHistory,
    });
    // Record into independent incident queue (never cleared by DELETE /api/alerts/history)
    void recordIncidentFromAlertEvent(event);
    // Asynchronously dispatch Web Push to all subscribed PWA devices without blocking file save
    void broadcastAlertToPwa(event, config.timezone).then((sentCount) => {
      if (sentCount > 0) {
        event.pwaDeliveredCount = sentCount;
      }
    });
  });
}

export async function sendTestPwaNotification(): Promise<AlertEvent> {
  const config = await readAlertConfig();
  const pushStatus = await getPwaPushStatus();

  if (pushStatus.subscriptionCount === 0) {
    throw new Error(
      'Belum ada perangkat PWA yang terdaftar. Buka jagAku di PWA atau browser dan klik "Aktifkan Notifikasi PWA" terlebih dahulu.'
    );
  }

  const timeStr = formatAlertTime(config.timezone);
  const event: AlertEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    nodeId: 'pwa-cluster',
    nodeName: 'jagAku PWA',
    metric: 'test',
    severity: 'info',
    valueLabel: 'Tes PWA Push',
    thresholdLabel: `${pushStatus.subscriptionCount} Perangkat`,
    message: `Pengujian pengiriman notifikasi Web Push ke ${pushStatus.subscriptionCount} perangkat PWA yang terdaftar.`,
    telegramSent: false,
    telegramStatus: `Terkirim ke PWA (${pushStatus.subscriptionCount} perangkat)`,
  };

  const payload: PwaPushPayload = {
    title: `🟡 jagAku — Tes Notifikasi PWA`,
    body: `Tes notifikasi berhasil terkirim ke perangkat ini!\n• Waktu: ${timeStr}`,
    tag: `jagaku-test-${Date.now()}`,
    url: '/?open=alerts',
    severity: 'info',
    timestamp: event.timestamp,
    nodeName: event.nodeName,
    metric: event.metric,
  };

  const pushResult = await sendPushToAllSubscribers(payload, { ignoreDisabled: true });
  event.pwaDeliveredCount = pushResult.sent;

  if (pushResult.sent === 0 && pushResult.failed > 0) {
    throw new Error('Gagal mengirim Web Push ke perangkat PWA yang terdaftar.');
  }

  await appendAlertEvent(event);
  return event;
}

function formatAlertTime(timeZone: string, date = new Date()): string {
  return date.toLocaleString('id-ID', {
    timeZone: normalizeTimeZone(timeZone),
    hour12: false,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
}

export async function sendTestTelegramNotification(params?: {
  botToken?: string;
  chatId?: string;
  messageThreadId?: string;
}): Promise<AlertEvent> {
  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);

  const testBotToken = params?.botToken?.trim().replace(/^bot/i, '') || creds.botToken;
  const testChatId = params?.chatId?.trim() || creds.chatId;
  const testThreadId = params?.messageThreadId?.trim() || creds.messageThreadId;

  if (!testBotToken || !testChatId) {
    throw new Error('Silakan isi Bot Token dan Chat ID Telegram terlebih dahulu.');
  }

  const timeStr = formatAlertTime(config.timezone);
  const html = [
    `🟡 <b>jagAku Multi-Server Monitor</b>`,
    `Tes koneksi notifikasi Telegram berhasil!`,
    ``,
    `• <b>Batas Default:</b> CPU ${config.globalThresholds.cpuPercent}% · RAM ${config.globalThresholds.memoryPercent}% · Disk ${config.globalThresholds.storagePercent}%`,
    `• <b>Cooldown:</b> ${config.globalThresholds.cooldownMinutes} menit`,
    `• <b>Zona Waktu:</b> ${escapeHtml(config.timezone)}`,
    `• <b>Waktu:</b> ${escapeHtml(timeStr)}`,
  ].join('\n');

  const delivery = await dispatchTelegramHtml(testBotToken, testChatId, html, testThreadId);
  const event: AlertEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    nodeId: 'cluster',
    nodeName: 'jagAku Cluster',
    metric: 'test',
    severity: 'info',
    valueLabel: 'Tes Koneksi',
    thresholdLabel: '-',
    message: 'Pengujian pengiriman notifikasi Telegram',
    telegramSent: delivery.sent,
    telegramStatus: delivery.statusText,
  };
  await appendAlertEvent(event);

  if (!delivery.sent) {
    throw new Error(delivery.statusText);
  }
  return event;
}

export async function simulateNodeLimitAlert(
  node: ServerNodeSummary,
  metricKind: 'cpu' | 'battery' | 'power' | 'login' = 'cpu'
): Promise<AlertEvent> {
  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);
  const timeStr = formatAlertTime(config.timezone);

  if (metricKind === 'battery') {
    const batLimit = node.thresholds.useCustom
      ? node.thresholds.batteryPercent ?? config.globalThresholds.batteryPercent
      : config.globalThresholds.batteryPercent;
    const targetLimit = batLimit > 0 ? batLimit : 25;
    const simLevel = Math.max(5, Math.min(targetLimit - 1, 24));
    const html = [
      `🔋 <b>[SIMULASI] BATERAI SERVER RENDAH</b>`,
      `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
      `Host: <code>${escapeHtml(node.metrics?.hostname ?? node.id)}</code>`,
      ``,
      `• <b>Sisa Baterai:</b> <b>${simLevel}%</b> (Discharging)`,
      `• <b>Ambang Batas:</b> ≤ ${targetLimit}%`,
      `• <b>Waktu:</b> ${escapeHtml(timeStr)}`,
    ].join('\n');

    const delivery =
      creds.botToken && creds.chatId
        ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
        : { sent: false, statusText: 'Simulasi dicatat (Telegram belum dikonfigurasi)' };

    const event: AlertEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: node.id,
      nodeName: node.name,
      metric: 'battery',
      severity: 'warning',
      valueLabel: `${simLevel}% (Simulasi)`,
      thresholdLabel: `≤ ${targetLimit}%`,
      message: `[Simulasi] Baterai ${node.name} turun ke ${simLevel}% (batas ≤ ${targetLimit}%)`,
      telegramSent: delivery.sent,
      telegramStatus: delivery.statusText,
    };
    await appendAlertEvent(event);
    return event;
  }

  if (metricKind === 'power') {
    return dispatchNodePowerAlert({
      nodeId: node.id,
      nodeName: node.name,
      region: node.region,
      hostname: node.metrics?.hostname ?? node.id,
      eventKind: 'startup',
      detail: 'Simulasi notifikasi server nyala / shutdown',
      force: true,
    });
  }

  if (metricKind === 'login') {
    return dispatchServerLoginAlert({
      nodeId: node.id,
      nodeName: node.name,
      username: 'root',
      sourceIp: '192.168.1.50',
      method: 'SSH (Simulasi)',
      force: true,
    });
  }

  const limitCpu = node.thresholds.useCustom
    ? node.thresholds.cpuPercent
    : config.globalThresholds.cpuPercent;
  const simulatedValue = Math.min(99.4, Math.max(limitCpu + 7.5, 92.4));

  const html = [
    `🚨 <b>[SIMULASI] BATAS RESOURCE TERCAPAI</b>`,
    `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
    `Host: <code>${escapeHtml(node.metrics?.hostname ?? node.id)}</code>`,
    ``,
    `• <b>Metrik:</b> CPU Usage`,
    `• <b>Nilai Saat Ini:</b> <b>${simulatedValue.toFixed(1)}%</b>`,
    `• <b>Batas Maksimum:</b> ${limitCpu}%`,
    `• <b>Waktu:</b> ${escapeHtml(timeStr)}`,
  ].join('\n');

  const delivery =
    creds.botToken && creds.chatId
      ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
      : { sent: false, statusText: 'Simulasi dicatat (Telegram belum dikonfigurasi)' };

  const event: AlertEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    nodeId: node.id,
    nodeName: node.name,
    metric: 'cpu',
    severity: 'critical',
    valueLabel: `${simulatedValue.toFixed(1)}% (Simulasi)`,
    thresholdLabel: `${limitCpu}%`,
    message: `[Simulasi] CPU ${node.name} mencapai ${simulatedValue.toFixed(1)}% (batas ${limitCpu}%)`,
    telegramSent: delivery.sent,
    telegramStatus: delivery.statusText,
  };
  await appendAlertEvent(event);
  return event;
}

export async function getEffectiveThresholdsForNode(
  node: ServerNodeSummary
): Promise<GlobalAlertThresholds> {
  const config = await readAlertConfig();
  if (!node.thresholds.useCustom) {
    return { ...config.globalThresholds };
  }
  return {
    ...config.globalThresholds,
    cpuPercent: node.thresholds.cpuPercent,
    memoryPercent: node.thresholds.memoryPercent,
    storagePercent: node.thresholds.storagePercent,
    tempCelsius: node.thresholds.tempCelsius ?? config.globalThresholds.tempCelsius,
    bandwidthMbps: node.thresholds.bandwidthMbps ?? config.globalThresholds.bandwidthMbps,
    loadAvg1m: node.thresholds.loadAvg1m ?? config.globalThresholds.loadAvg1m,
    batteryPercent: node.thresholds.batteryPercent ?? config.globalThresholds.batteryPercent,
    offlineAlert: node.thresholds.offlineAlert,
  };
}

export async function evaluateClusterAlerts(nodes: ServerNodeSummary[]): Promise<void> {
  return withAlertEvalLock(async () => {
    const config = await readAlertConfig();
    if (isMaintenanceActive(config)) {
      return;
    }
    const creds = getEffectiveCredentials(config);
    const now = Date.now();
    const cooldownMs = config.globalThresholds.cooldownMinutes * 60 * 1000;
    const requiredStreak = config.globalThresholds.consecutiveChecks;

    for (const node of nodes) {
    if (node.disabled || node.status === 'disabled' || node.thresholds.notificationsEnabled === false) {
      const keepOfflineTracker =
        !node.disabled && node.status === 'offline';
      for (const trackerKey of Array.from(alertTrackers.keys())) {
        if (trackerKey.startsWith(`${node.id}:`)) {
          if (keepOfflineTracker && trackerKey === `${node.id}:offline`) {
            continue;
          }
          alertTrackers.delete(trackerKey);
        }
      }
      if ((node.disabled || node.status !== 'offline') && config.offlineAlertedNodes[node.id]) {
        await setNodeOfflineAlertState(node.id, false);
      }
      continue;
    }

    const thresholds = node.thresholds.useCustom
      ? {
          ...config.globalThresholds,
          cpuPercent: node.thresholds.cpuPercent,
          memoryPercent: node.thresholds.memoryPercent,
          storagePercent: node.thresholds.storagePercent,
          tempCelsius: node.thresholds.tempCelsius ?? config.globalThresholds.tempCelsius,
          bandwidthMbps: node.thresholds.bandwidthMbps ?? config.globalThresholds.bandwidthMbps,
          loadAvg1m: node.thresholds.loadAvg1m ?? config.globalThresholds.loadAvg1m,
          batteryPercent: node.thresholds.batteryPercent ?? config.globalThresholds.batteryPercent,
          offlineAlert: node.thresholds.offlineAlert,
        }
      : config.globalThresholds;

    // 1. Check Offline condition for remote nodes (strictly ONCE until recovery)
    if (!node.isLocal) {
      const offlineKey = `${node.id}:offline`;
      const persistedOffline = Boolean(config.offlineAlertedNodes[node.id]);
      const tracker = alertTrackers.get(offlineKey) ?? {
        streak: 0,
        inAlert: persistedOffline,
        lastSentAt: 0,
      };
      if (persistedOffline) {
        tracker.inAlert = true;
      }

      if (node.status === 'offline') {
        tracker.streak += 1;
        const alreadyNotified = tracker.inAlert || persistedOffline;

        if (thresholds.offlineAlert && !alreadyNotified) {
          tracker.inAlert = true;
          tracker.lastSentAt = now;
          await setNodeOfflineAlertState(node.id, true);

          const html = [
            `🔴 <b>SERVER TIDAK MERESPONS (OFFLINE)</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Mode: ${node.mode === 'pull' ? 'Pull Endpoint' : 'Push Agent'}`,
            node.lastError ? `Detail: <code>${escapeHtml(node.lastError)}</code>` : '',
            ``,
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ]
            .filter(Boolean)
            .join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : {
                  sent: false,
                  statusText: config.enabled
                    ? 'Telegram belum dikonfigurasi'
                    : 'Notifikasi Telegram nonaktif',
                };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: 'offline',
              severity: 'critical',
              valueLabel: 'Offline',
              thresholdLabel: 'Heartbeat > 45 dtk',
              message: `Server ${node.name} tidak merespons (${node.lastError ?? 'timeout'})`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
      } else {
        const wasOffline = tracker.inAlert || persistedOffline;
        if (wasOffline) {
          await setNodeOfflineAlertState(node.id, false);
          if (config.globalThresholds.recoveryAlert) {
            const html = [
              `🟢 <b>SERVER KEMBALI ONLINE</b>`,
              `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
              `Host: <code>${escapeHtml(node.metrics?.hostname ?? node.id)}</code>`,
              ``,
              `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
            ].join('\n');

            const delivery =
              config.enabled && creds.botToken && creds.chatId
                ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
                : { sent: false, statusText: 'Notifikasi Telegram nonaktif' };

            if (!delivery.deduplicated) {
              await appendAlertEvent({
                id: crypto.randomUUID(),
                timestamp: new Date().toISOString(),
                nodeId: node.id,
                nodeName: node.name,
                metric: 'recovery',
                severity: 'resolved',
                valueLabel: 'Online',
                thresholdLabel: '-',
                message: `Server ${node.name} kembali terhubung dan online`,
                telegramSent: delivery.sent,
                telegramStatus: delivery.statusText,
              });
            }
          }
        }
        tracker.streak = 0;
        tracker.inAlert = false;
      }
      alertTrackers.set(offlineKey, tracker);
    }

    // 2. Check CPU, Memory, Storage limits when metrics are available
    if (!node.metrics || node.status === 'offline') {
      continue;
    }

    const sampleTs = node.metrics.timestamp || now;
    const totalBandwidthMbps = Number(
      (((node.metrics.network.rxRateKbps + node.metrics.network.txRateKbps) * 8) / 1000).toFixed(2)
    );

    const cpuAvg1m = computeRollingWindowAvg(
      node.history,
      (p) => p.cpuPercent,
      60_000,
      node.metrics.cpu.usagePercent,
      sampleTs
    );
    const bwAvg1m = computeRollingWindowAvg(
      node.history,
      (p) => ((p.rxKbps + p.txKbps) * 8) / 1000,
      60_000,
      totalBandwidthMbps,
      sampleTs
    );

    const checks: Array<{
      metric: 'cpu' | 'memory' | 'storage' | 'temperature' | 'bandwidth' | 'load' | 'latency';
      trackerSuffix?: string;
      label: string;
      value: number;
      instantValue: number;
      isAveraged: boolean;
      minSustainedMs: number;
      limit: number;
      unit: string;
      hysteresis: number;
    }> = [
      {
        metric: 'cpu',
        label: 'CPU',
        value: cpuAvg1m.value,
        instantValue: node.metrics.cpu.usagePercent,
        isAveraged: cpuAvg1m.isAveraged,
        minSustainedMs: requiredStreak >= 2 ? 30_000 : 0,
        limit: thresholds.cpuPercent,
        unit: '%',
        hysteresis: 3,
      },
      {
        metric: 'memory',
        label: 'RAM',
        value: node.metrics.memory.usagePercent,
        instantValue: node.metrics.memory.usagePercent,
        isAveraged: false,
        minSustainedMs: 0,
        limit: thresholds.memoryPercent,
        unit: '%',
        hysteresis: 3,
      },
      {
        metric: 'storage',
        label: 'Disk Storage',
        value: node.metrics.storage.usagePercent,
        instantValue: node.metrics.storage.usagePercent,
        isAveraged: false,
        minSustainedMs: 0,
        limit: thresholds.storagePercent,
        unit: '%',
        hysteresis: 3,
      },
    ];

    if (thresholds.tempCelsius > 0 && typeof node.metrics.maxTempC === 'number') {
      checks.push({
        metric: 'temperature',
        label: 'Suhu CPU',
        value: node.metrics.maxTempC,
        instantValue: node.metrics.maxTempC,
        isAveraged: false,
        minSustainedMs: 0,
        limit: thresholds.tempCelsius,
        unit: '°C',
        hysteresis: 3,
      });
    }

    if (thresholds.bandwidthMbps > 0) {
      checks.push({
        metric: 'bandwidth',
        label: 'Bandwidth Jaringan',
        value: bwAvg1m.value,
        instantValue: totalBandwidthMbps,
        isAveraged: bwAvg1m.isAveraged,
        minSustainedMs: requiredStreak >= 2 ? 30_000 : 0,
        limit: thresholds.bandwidthMbps,
        unit: ' Mbps',
        hysteresis: Math.max(1, thresholds.bandwidthMbps * 0.1),
      });
    }

    if (thresholds.loadAvg1m > 0) {
      checks.push({
        metric: 'load',
        label: 'Load Average (1m)',
        value: node.metrics.cpu.loadAvg[0] ?? 0,
        instantValue: node.metrics.cpu.loadAvg[0] ?? 0,
        isAveraged: false,
        minSustainedMs: 0,
        limit: thresholds.loadAvg1m,
        unit: '',
        hysteresis: 0.2,
      });
    }

    const pingInfo = node.metrics.network.ping;
    const latencyLimit = node.thresholds.latencyMs ?? 0;
    if (latencyLimit > 0 && pingInfo && typeof pingInfo.avgMs === 'number') {
      checks.push({
        metric: 'latency',
        trackerSuffix: 'latency_rtt',
        label: `Latency Ping (${pingInfo.target})`,
        value: pingInfo.avgMs,
        instantValue: pingInfo.avgMs,
        isAveraged: false,
        minSustainedMs: 0,
        limit: latencyLimit,
        unit: ' ms',
        hysteresis: Math.max(10, Math.round(latencyLimit * 0.15)),
      });
    }

    const packetLossLimit = node.thresholds.packetLossPercent ?? 0;
    if (packetLossLimit > 0 && pingInfo) {
      checks.push({
        metric: 'latency',
        trackerSuffix: 'packet_loss',
        label: `Packet Loss (${pingInfo.target})`,
        value: pingInfo.packetLossPercent,
        instantValue: pingInfo.packetLossPercent,
        isAveraged: false,
        minSustainedMs: 0,
        limit: packetLossLimit,
        unit: '%',
        hysteresis: Math.max(5, Math.round(packetLossLimit * 0.2)),
      });
    }

    for (const check of checks) {
      const key = `${node.id}:${check.trackerSuffix ?? check.metric}`;
      const tracker = alertTrackers.get(key) ?? {
        streak: 0,
        inAlert: false,
        lastSentAt: 0,
      };

      // Prevent counting the exact same telemetry sample multiple times between heartbeats
      if (tracker.lastSampleTs !== undefined && sampleTs <= tracker.lastSampleTs) {
        alertTrackers.set(key, tracker);
        continue;
      }
      tracker.lastSampleTs = sampleTs;

      const formattedVal = check.isAveraged
        ? `${check.value.toFixed(1)}${check.unit} (avg 1m)`
        : `${check.value.toFixed(1)}${check.unit}`;
      const formattedLimit = `${check.limit}${check.unit}`;

      if (check.value >= check.limit) {
        tracker.streak += 1;
        if (!tracker.firstBreachAt) {
          tracker.firstBreachAt = sampleTs;
        }
        const sustainedOk =
          check.minSustainedMs <= 0 || sampleTs - tracker.firstBreachAt >= check.minSustainedMs;
        const reachedStreak = tracker.streak >= requiredStreak && sustainedOk;
        const canNotify = !tracker.inAlert || now - tracker.lastSentAt >= cooldownMs;

        if (reachedStreak && canNotify) {
          tracker.inAlert = true;
          tracker.lastSentAt = now;

          const detailNote = check.isAveraged
            ? ` (saat ini ${check.instantValue.toFixed(1)}${check.unit})`
            : '';

          const html = [
            `🚨 <b>PERINGATAN RESOURCE MELEBIHI BATAS</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Host: <code>${escapeHtml(node.metrics.hostname)}</code>`,
            ``,
            `• <b>Metrik:</b> ${check.label}`,
            `• <b>Penggunaan:</b> <b>${escapeHtml(formattedVal)}</b>${escapeHtml(detailNote)}`,
            `• <b>Batas Limit:</b> ${escapeHtml(formattedLimit)}`,
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ].join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : {
                  sent: false,
                  statusText: config.enabled
                    ? 'Telegram belum dikonfigurasi'
                    : 'Notifikasi Telegram nonaktif',
                };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: check.metric,
              severity: 'critical',
              valueLabel: formattedVal,
              thresholdLabel: formattedLimit,
              message: `${check.label} pada ${node.name} mencapai ${formattedVal} (batas ${formattedLimit})`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
      } else if (check.value < Math.max(0, check.limit - check.hysteresis)) {
        if (tracker.inAlert && config.globalThresholds.recoveryAlert) {
          const html = [
            `✅ <b>RESOURCE KEMBALI NORMAL</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Host: <code>${escapeHtml(node.metrics.hostname)}</code>`,
            ``,
            `• <b>Metrik:</b> ${check.label}`,
            `• <b>Nilai Saat Ini:</b> ${escapeHtml(formattedVal)} (Batas: ${escapeHtml(formattedLimit)})`,
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ].join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : { sent: false, statusText: 'Notifikasi Telegram nonaktif' };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: 'recovery',
              severity: 'resolved',
              valueLabel: formattedVal,
              thresholdLabel: formattedLimit,
              message: `${check.label} pada ${node.name} pulih ke ${formattedVal}`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
        tracker.streak = 0;
        tracker.inAlert = false;
        tracker.firstBreachAt = undefined;
      }

      alertTrackers.set(key, tracker);
    }

    // 3. Check Low Battery condition (when battery is present & discharging/not charging)
    if (
      thresholds.batteryPercent > 0 &&
      node.metrics.battery?.present &&
      typeof node.metrics.battery.percent === 'number'
    ) {
      const batKey = `${node.id}:battery`;
      const tracker = alertTrackers.get(batKey) ?? {
        streak: 0,
        inAlert: false,
        lastSentAt: 0,
      };
      if (tracker.lastSampleTs !== undefined && sampleTs <= tracker.lastSampleTs) {
        alertTrackers.set(batKey, tracker);
        continue;
      }
      tracker.lastSampleTs = sampleTs;

      const batPct = node.metrics.battery.percent;
      const batStatus = node.metrics.battery.status;
      const isChargingOrFull = batStatus === 'Charging' || batStatus === 'Full';
      const isLow = !isChargingOrFull && batPct <= thresholds.batteryPercent;

      if (isLow) {
        tracker.streak += 1;
        const reachedStreak = tracker.streak >= requiredStreak;
        const canNotify = !tracker.inAlert || now - tracker.lastSentAt >= cooldownMs;

        if (reachedStreak && canNotify) {
          tracker.inAlert = true;
          tracker.lastSentAt = now;

          const html = [
            `🔋 <b>PERINGATAN BATERAI SERVER RENDAH</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Host: <code>${escapeHtml(node.metrics.hostname)}</code>`,
            ``,
            `• <b>Sisa Baterai:</b> <b>${batPct.toFixed(0)}%</b> (${escapeHtml(batStatus)})`,
            `• <b>Batas Peringatan:</b> ≤ ${thresholds.batteryPercent}%`,
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ].join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : {
                  sent: false,
                  statusText: config.enabled
                    ? 'Telegram belum dikonfigurasi'
                    : 'Notifikasi Telegram nonaktif',
                };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: 'battery',
              severity: batPct <= 15 ? 'critical' : 'warning',
              valueLabel: `${batPct.toFixed(0)}% (${batStatus})`,
              thresholdLabel: `≤ ${thresholds.batteryPercent}%`,
              message: `Baterai ${node.name} turun ke ${batPct.toFixed(0)}% (${batStatus})`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
      } else if (
        isChargingOrFull ||
        batPct >= Math.min(100, thresholds.batteryPercent + 5)
      ) {
        if (tracker.inAlert && config.globalThresholds.recoveryAlert) {
          const html = [
            `🔌 <b>BATERAI SERVER PULIH / TERISI</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Host: <code>${escapeHtml(node.metrics.hostname)}</code>`,
            ``,
            `• <b>Baterai Saat Ini:</b> ${batPct.toFixed(0)}% (${escapeHtml(batStatus)})`,
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ].join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : { sent: false, statusText: 'Notifikasi Telegram nonaktif' };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: 'recovery',
              severity: 'resolved',
              valueLabel: `${batPct.toFixed(0)}% (${batStatus})`,
              thresholdLabel: `≤ ${thresholds.batteryPercent}%`,
              message: `Baterai ${node.name} pulih ke ${batPct.toFixed(0)}% (${batStatus})`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
        tracker.streak = 0;
        tracker.inAlert = false;
      }

      alertTrackers.set(batKey, tracker);
    }

    // 4. Check Docker Container health (unhealthy / restarting crash loop)
    const containers = node.metrics.containers ?? [];
    for (const ct of containers.slice(0, 40)) {
      const isBad = ct.healthStatus === 'unhealthy' || ct.healthStatus === 'restarting';
      const ctKey = `${node.id}:ct:${ct.name}`;
      const tracker = alertTrackers.get(ctKey) ?? {
        streak: 0,
        inAlert: false,
        lastSentAt: 0,
      };
      if (tracker.lastSampleTs !== undefined && sampleTs <= tracker.lastSampleTs) {
        alertTrackers.set(ctKey, tracker);
        continue;
      }
      tracker.lastSampleTs = sampleTs;

      if (isBad) {
        tracker.streak += 1;
        const canNotify = !tracker.inAlert || now - tracker.lastSentAt >= cooldownMs;
        if (tracker.streak >= 2 && canNotify) {
          tracker.inAlert = true;
          tracker.lastSentAt = now;
          const problemLabel =
            ct.healthStatus === 'restarting' ? 'Crash Loop (Restarting)' : 'Unhealthy';

          const html = [
            `🐳 <b>MASALAH KESEHATAN CONTAINER</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Container: <code>${escapeHtml(ct.name)}</code>`,
            ``,
            `• <b>Status:</b> <b>${escapeHtml(problemLabel)}</b>`,
            ...(ct.rawStatus ? [`• <b>Detail:</b> ${escapeHtml(ct.rawStatus)}`] : []),
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ].join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : {
                  sent: false,
                  statusText: config.enabled
                    ? 'Telegram belum dikonfigurasi'
                    : 'Notifikasi Telegram nonaktif',
                };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: 'container',
              severity: ct.healthStatus === 'restarting' ? 'critical' : 'warning',
              valueLabel: problemLabel,
              thresholdLabel: 'Healthy / Running',
              message: `Container "${ct.name}" pada ${node.name} berstatus ${problemLabel}`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
      } else if (ct.status === 'running' && ct.healthStatus !== 'starting') {
        if (tracker.inAlert && config.globalThresholds.recoveryAlert) {
          const html = [
            `✅ <b>CONTAINER KEMBALI SEHAT</b>`,
            `Server: <b>${escapeHtml(node.name)}</b> (${escapeHtml(node.region)})`,
            `Container: <code>${escapeHtml(ct.name)}</code>`,
            ``,
            `• <b>Status:</b> ${ct.healthStatus === 'healthy' ? 'Healthy' : 'Running Normal'}`,
            `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
          ].join('\n');

          const delivery =
            config.enabled && creds.botToken && creds.chatId
              ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
              : { sent: false, statusText: 'Notifikasi Telegram nonaktif' };

          if (!delivery.deduplicated) {
            await appendAlertEvent({
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              nodeId: node.id,
              nodeName: node.name,
              metric: 'recovery',
              severity: 'resolved',
              valueLabel: ct.healthStatus === 'healthy' ? 'Healthy' : 'Running',
              thresholdLabel: '-',
              message: `Container "${ct.name}" pada ${node.name} kembali normal`,
              telegramSent: delivery.sent,
              telegramStatus: delivery.statusText,
            });
          }
        }
        tracker.streak = 0;
        tracker.inAlert = false;
      }

      alertTrackers.set(ctKey, tracker);
    }
  }
  });
}

export async function dispatchNodePowerAlert(params: {
  nodeId: string;
  nodeName: string;
  region?: string;
  hostname?: string;
  eventKind: 'startup' | 'shutdown' | 'scheduled_shutdown';
  detail: string;
  force?: boolean;
  nodeNotificationsEnabled?: boolean;
}): Promise<AlertEvent> {
  if (!params.force && !claimEventDispatchSlot(`power:${params.nodeId}:${params.eventKind}`, 5000)) {
    return {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'power',
      severity: 'info',
      valueLabel: '-',
      thresholdLabel: 'Duplikat',
      message: `Notifikasi power duplikat untuk ${params.nodeName} ditahan`,
      telegramSent: false,
      telegramStatus: 'Duplikat ditahan (< 5 detik)',
    };
  }

  let incidentId: string | null = null;
  if (!params.force) {
    try {
      const inc = await recordIncident({
        severity:
          params.eventKind === 'shutdown'
            ? 'high'
            : params.eventKind === 'scheduled_shutdown'
            ? 'medium'
            : 'info',
        category: 'system',
        title:
          params.eventKind === 'startup'
            ? `Server Started / Booted (${params.nodeName})`
            : params.eventKind === 'scheduled_shutdown'
            ? `Scheduled Shutdown Detected (${params.nodeName})`
            : `Server Shutdown / Restart (${params.nodeName})`,
        detail: params.detail,
        nodeId: params.nodeId,
        nodeName: params.nodeName,
        nodeRole: params.nodeId === 'local-node' ? 'hub' : 'agent',
        sourceTag: params.nodeId === 'local-node' ? 'Hub Power Lifecycle' : 'Agent Power Lifecycle',
        dedupeKey: `power:${params.nodeId}:${params.eventKind}`,
        dedupeMs: 15_000,
      });
      incidentId = inc.id;
    } catch {
      // ignore incident store failure so alert dispatch continues
    }
  }

  if (!params.force && params.nodeNotificationsEnabled === false) {
    return {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'power',
      severity: 'info',
      valueLabel: '-',
      thresholdLabel: 'Dinonaktifkan',
      message: `Notifikasi power untuk ${params.nodeName} dinonaktifkan`,
      telegramSent: false,
      telegramStatus: 'Notifikasi server ini dinonaktifkan',
    };
  }

  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);

  const isStartup = params.eventKind === 'startup';
  const emoji = isStartup ? '🟢' : params.eventKind === 'scheduled_shutdown' ? '⚠️' : '🔌';
  const heading = isStartup
    ? 'SERVER NYALA / AKTIF'
    : params.eventKind === 'scheduled_shutdown'
    ? 'SERVER AKAN DIMATIKAN (TERJADWAL)'
    : 'SERVER AKAN DIMATIKAN / RESTART';

  const html = [
    `${emoji} <b>${params.force ? '[SIMULASI] ' : ''}${heading}</b>`,
    `Server: <b>${escapeHtml(params.nodeName)}</b>${params.region ? ` (${escapeHtml(params.region)})` : ''}`,
    params.hostname ? `Host: <code>${escapeHtml(params.hostname)}</code>` : '',
    ``,
    `• <b>Keterangan:</b> ${escapeHtml(params.detail)}`,
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ]
    .filter(Boolean)
    .join('\n');

  const maintenanceMuted = !params.force && isMaintenanceActive(config);
  const hasCredentials = Boolean(creds.botToken && creds.chatId);
  const shouldSend =
    !maintenanceMuted &&
    (params.force || (config.enabled && config.globalThresholds.powerAlert)) &&
    hasCredentials;

  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: maintenanceMuted
          ? 'Ditahan (Mode Maintenance aktif)'
          : !hasCredentials
          ? 'Telegram belum dikonfigurasi'
          : !config.enabled
          ? 'Notifikasi Telegram nonaktif'
          : 'Notifikasi power server nonaktif',
      };

  if (incidentId && delivery.sent) {
    void markIncidentTelegramDelivered(incidentId, true);
  }

  const event: AlertEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    nodeId: params.nodeId,
    nodeName: params.nodeName,
    metric: 'power',
    severity: isStartup ? 'resolved' : 'warning',
    valueLabel: isStartup ? 'Nyala / Boot' : 'Akan Dimatikan',
    thresholdLabel: 'Status Power',
    message: `${params.nodeName}: ${params.detail}`,
    telegramSent: delivery.sent,
    telegramStatus: delivery.statusText,
  };
  if (!delivery.deduplicated) {
    await appendAlertEvent(event);
  }
  return event;
}

export async function dispatchServerLoginAlert(params: {
  nodeId: string;
  nodeName: string;
  username: string;
  sourceIp: string;
  method: string;
  detail?: string;
  force?: boolean;
  nodeNotificationsEnabled?: boolean;
}): Promise<AlertEvent> {
  if (!params.force) {
    const uKey = params.username.trim().toLowerCase();
    const ipKey = params.sourceIp.trim().toLowerCase();
    const isPamFallback = ipKey === 'ssh session' || params.method.toLowerCase().includes('(pam)');
    const userKey = `login-user:${params.nodeId}:${uKey}`;
    if (isPamFallback && hasRecentEventDispatch(userKey, 10_000)) {
      return {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        nodeId: params.nodeId,
        nodeName: params.nodeName,
        metric: 'login',
        severity: 'info',
        valueLabel: `${params.username} (${params.sourceIp})`,
        thresholdLabel: params.method,
        message: `Notifikasi login duplikat (${params.username}) ditahan`,
        telegramSent: false,
        telegramStatus: 'Duplikat ditahan (< 5 detik)',
      };
    }
    if (!claimEventDispatchSlot(`login:${params.nodeId}:${uKey}:${ipKey}`, 5000)) {
      return {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        nodeId: params.nodeId,
        nodeName: params.nodeName,
        metric: 'login',
        severity: 'info',
        valueLabel: `${params.username} (${params.sourceIp})`,
        thresholdLabel: params.method,
        message: `Notifikasi login duplikat (${params.username} dari ${params.sourceIp}) ditahan`,
        telegramSent: false,
        telegramStatus: 'Duplikat ditahan (< 5 detik)',
      };
    }
    recentEventDispatches.set(userKey, Date.now());
  }

  const isSsh = params.method.toLowerCase().includes('ssh');
  const isDashboard = params.method.toLowerCase().includes('dashboard');
  const isRecovery = params.method.toLowerCase().includes('recovery');
  const isRootUser = params.username.trim().toLowerCase() === 'root';

  let incidentId: string | null = null;
  if (!params.force) {
    try {
      const inc = await recordIncident({
        severity: isRecovery ? 'high' : isSsh && isRootUser ? 'high' : isSsh ? 'medium' : 'info',
        category: 'access',
        title: isSsh
          ? `SSH Access (${params.username} from ${params.sourceIp})`
          : isDashboard
          ? `Hub Dashboard Login (${params.username})`
          : `Server Access (${params.username} from ${params.sourceIp})`,
        detail: `Metode: ${params.method} · User: ${params.username} · IP: ${params.sourceIp}${
          params.detail ? ` · ${params.detail}` : ''
        }`,
        nodeId: params.nodeId,
        nodeName: params.nodeName,
        nodeRole: params.nodeId === 'local-node' ? 'hub' : 'agent',
        sourceTag: isDashboard
          ? 'Hub Web Auth'
          : params.nodeId === 'local-node'
          ? 'Hub SSH / Console'
          : 'Agent SSH / Console',
        sourceIp: params.sourceIp,
        username: params.username,
        dedupeKey: `login:${params.nodeId}:${params.username.toLowerCase()}:${params.sourceIp.toLowerCase()}:${params.method.toLowerCase()}`,
        dedupeMs: 10_000,
      });
      incidentId = inc.id;
    } catch {
      // ignore incident store failure so alert dispatch continues
    }
  }

  if (!params.force && params.nodeNotificationsEnabled === false) {
    return {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'login',
      severity: 'info',
      valueLabel: `${params.username} (${params.sourceIp})`,
      thresholdLabel: params.method,
      message: `Notifikasi login untuk ${params.nodeName} dinonaktifkan`,
      telegramSent: false,
      telegramStatus: 'Notifikasi server ini dinonaktifkan',
    };
  }

  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);

  const titleText = isSsh ? 'LOGIN SSH TERDETEKSI' : 'AKTIVITAS LOGIN SERVER';

  const html = [
    `🔐 <b>${params.force ? '[SIMULASI] ' : ''}${titleText}</b>`,
    `Server: <b>${escapeHtml(params.nodeName)}</b>`,
    `User: <code>${escapeHtml(params.username)}</code>`,
    `Sumber / IP: <code>${escapeHtml(params.sourceIp)}</code>`,
    `Metode: ${escapeHtml(params.method)}`,
    params.detail ? `Info: ${escapeHtml(params.detail)}` : '',
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ]
    .filter(Boolean)
    .join('\n');

  const maintenanceMuted = !params.force && isMaintenanceActive(config);
  const hasCredentials = Boolean(creds.botToken && creds.chatId);
  const shouldSend =
    !maintenanceMuted &&
    (params.force || (config.enabled && config.globalThresholds.loginAlert)) &&
    hasCredentials;

  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: !hasCredentials
          ? 'Telegram belum dikonfigurasi'
          : !config.enabled
          ? 'Notifikasi Telegram nonaktif'
          : 'Notifikasi login server nonaktif',
      };

  if (incidentId && delivery.sent) {
    void markIncidentTelegramDelivered(incidentId, true);
  }

  const event: AlertEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    nodeId: params.nodeId,
    nodeName: params.nodeName,
    metric: 'login',
    severity: 'info',
    valueLabel: `${params.username} (${params.sourceIp})`,
    thresholdLabel: params.method,
    message: isSsh
      ? `Login SSH (${params.method}): ${params.username} dari ${params.sourceIp}`
      : `Login ${params.method}: ${params.username} dari ${params.sourceIp}`,
    telegramSent: delivery.sent,
    telegramStatus: delivery.statusText,
  };
  if (!delivery.deduplicated) {
    await appendAlertEvent(event);
  }
  return event;
}

export async function dispatchDomainAlert(params: {
  monitorId: string;
  monitorName: string;
  target: string;
  eventKind: 'down' | 'recovery' | 'ssl' | 'domain_expiry';
  valueLabel: string;
  thresholdLabel: string;
  detail: string;
  notifyTelegram: boolean;
  severity?: 'warning' | 'critical';
}): Promise<void> {
  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);

  const emoji =
    params.eventKind === 'recovery'
      ? '✅'
      : params.eventKind === 'ssl'
      ? '⚠️'
      : params.eventKind === 'domain_expiry'
      ? '📅'
      : '🔴';
  const heading =
    params.eventKind === 'recovery'
      ? 'DOMAIN KEMBALI ONLINE'
      : params.eventKind === 'ssl'
      ? 'SERTIFIKAT SSL MENDEKATI KEDALUWARSA'
      : params.eventKind === 'domain_expiry'
      ? 'MASA BERLAKU DOMAIN MENDEKATI KEDALUWARSA'
      : 'DOMAIN DOWN / GANGGUAN';

  const html = [
    `${emoji} <b>${heading}</b>`,
    `Monitor: <b>${escapeHtml(params.monitorName)}</b>`,
    `Target: <code>${escapeHtml(params.target)}</code>`,
    ``,
    `• <b>Status:</b> ${escapeHtml(params.valueLabel)}`,
    `• <b>Detail:</b> ${escapeHtml(params.detail)}`,
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ].join('\n');

  if (isMaintenanceActive(config)) return;
  const shouldSend =
    params.notifyTelegram && config.enabled && Boolean(creds.botToken && creds.chatId);
  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: !params.notifyTelegram
          ? 'Notifikasi monitor ini dimatikan'
          : config.enabled
          ? 'Telegram belum dikonfigurasi'
          : 'Notifikasi Telegram nonaktif',
      };

  if (!delivery.deduplicated) {
    await appendAlertEvent({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.monitorId,
      nodeName: params.monitorName,
      metric:
        params.eventKind === 'ssl'
          ? 'ssl'
          : params.eventKind === 'domain_expiry'
          ? 'domain_expiry'
          : params.eventKind === 'recovery'
          ? 'recovery'
          : 'domain',
      severity:
        params.eventKind === 'recovery'
          ? 'resolved'
          : params.eventKind === 'ssl'
          ? 'warning'
          : params.eventKind === 'domain_expiry'
          ? params.severity ?? 'warning'
          : 'critical',
      valueLabel: params.valueLabel,
      thresholdLabel: params.thresholdLabel,
      message: `${params.monitorName} (${params.target}): ${params.detail}`,
      telegramSent: delivery.sent,
      telegramStatus: delivery.statusText,
    });
  }
}

export async function dispatchSshBruteForceAlert(params: {
  nodeId: string;
  nodeName: string;
  ip: string;
  recentCount: number;
  total24hCount: number;
  lastUser?: string;
  nodeNotificationsEnabled?: boolean;
}): Promise<void> {
  const dedupeKey = `bruteforce:${params.nodeId}:${params.ip}`;
  if (!claimEventDispatchSlot(dedupeKey, 60_000)) return;

  let incidentId: string | null = null;
  try {
    const inc = await recordIncident({
      severity: 'critical',
      category: 'security',
      title: `SSH Brute-Force Attempt (${params.ip})`,
      detail: `Percobaan gagal SSH: ${params.recentCount}x dalam 15 menit (total 24j: ${params.total24hCount}x) · Target user: ${params.lastUser || 'unknown'}`,
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      nodeRole: params.nodeId === 'local-node' ? 'hub' : 'agent',
      sourceTag: 'SSH Brute-Force Defense',
      sourceIp: params.ip,
      username: params.lastUser || undefined,
      dedupeKey,
      dedupeMs: 60_000,
    });
    incidentId = inc.id;
  } catch {
    // ignore incident store failure so alert dispatch continues
  }

  const config = await readAlertConfig();
  if (isMaintenanceActive(config)) return;
  if (!config.globalThresholds.loginAlert) return;
  if (params.nodeNotificationsEnabled === false) return;

  const creds = getEffectiveCredentials(config);
  const html = [
    `🛡️ <b>PERINGATAN BRUTE-FORCE SSH</b>`,
    `Server: <b>${escapeHtml(params.nodeName)}</b>`,
    `IP Penyerang: <code>${escapeHtml(params.ip)}</code>`,
    `User Target: <code>${escapeHtml(params.lastUser || 'root/unknown')}</code>`,
    `Percobaan Gagal: <b>${params.recentCount}x</b> (15 mnt) · Total 24j: <b>${params.total24hCount}x</b>`,
    ``,
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ].join('\n');

  const shouldSend = config.enabled && Boolean(creds.botToken && creds.chatId);
  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: config.enabled ? 'Telegram belum dikonfigurasi' : 'Notifikasi Telegram nonaktif',
      };

  if (incidentId && delivery.sent) {
    void markIncidentTelegramDelivered(incidentId, true);
  }

  if (!delivery.deduplicated) {
    await appendAlertEvent({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'security',
      severity: 'critical',
      valueLabel: `${params.recentCount}x gagal (${params.ip})`,
      thresholdLabel: '>= 8 gagal / 15m',
      message: `Percobaan brute-force SSH dari IP ${params.ip} (target: ${params.lastUser || 'unknown'}, ${params.recentCount}x dalam 15 menit)`,
      telegramSent: delivery.sent,
      telegramStatus: delivery.statusText,
    });
  }
}

export async function dispatchServiceAttackAlert(params: {
  nodeId: string;
  nodeName: string;
  source: 'nginx' | 'pm2';
  service?: string;
  ip: string;
  severity: 'critical' | 'high';
  reasons: string[];
  burstCount: number;
  recentCount: number;
  total24hCount: number;
  errorCount: number;
  suspiciousCount: number;
  activeMinutes15m: number;
  lastMethod?: string;
  lastPath?: string;
  lastStatus?: number;
  nodeNotificationsEnabled?: boolean;
}): Promise<void> {
  const dedupeKey = `service-attack:${params.nodeId}:${params.source}:${params.ip}`;
  if (!claimEventDispatchSlot(dedupeKey, 60_000)) return;

  const sourceLabel = params.source === 'nginx' ? 'Nginx' : 'PM2';
  const svcTag = params.service && params.service !== params.source ? ` (${params.service})` : '';
  const reasonText = params.reasons.join(', ');
  const reqTarget =
    params.lastMethod || params.lastPath
      ? `${params.lastMethod ?? ''} ${params.lastPath ?? ''}`.trim()
      : '-';

  let incidentId: string | null = null;
  try {
    const inc = await recordIncident({
      severity: params.severity,
      category: 'security',
      title: `Serangan / Akses ${sourceLabel}${svcTag} (${params.ip})`,
      detail: `${reasonText} · Burst 1m: ${params.burstCount} req · 15m: ${params.recentCount} req · Error: ${params.errorCount}x · Mencurigakan: ${params.suspiciousCount}x · Target terakhir: ${reqTarget}${params.lastStatus ? ` [${params.lastStatus}]` : ''}`,
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      nodeRole: params.nodeId === 'local-node' ? 'hub' : 'agent',
      sourceTag: params.source === 'nginx' ? 'Nginx Access Defense' : 'PM2 Access Defense',
      sourceIp: params.ip,
      dedupeKey,
      dedupeMs: 60_000,
    });
    incidentId = inc.id;
  } catch {
    // ignore incident store failure so alert dispatch continues
  }

  const config = await readAlertConfig();
  if (isMaintenanceActive(config)) return;
  if (params.nodeNotificationsEnabled === false) return;

  const creds = getEffectiveCredentials(config);
  const html = [
    `🚨 <b>INDIKASI SERANGAN / AKSES TINGGI ${sourceLabel.toUpperCase()}</b>`,
    `Server: <b>${escapeHtml(params.nodeName)}</b>`,
    `Layanan: <b>${escapeHtml(sourceLabel + svcTag)}</b>`,
    `IP Pengakses: <code>${escapeHtml(params.ip)}</code>`,
    `Indikasi: <b>${escapeHtml(reasonText)}</b>`,
    `Statistik: <b>${params.burstCount}</b> req/1m · <b>${params.recentCount}</b> req/15m (${params.activeMinutes15m} mnt aktif) · 24j: <b>${params.total24hCount}</b>`,
    `Error/Probe: <b>${params.errorCount}x</b> error · <b>${params.suspiciousCount}x</b> path sensitif`,
    ...(reqTarget !== '-'
      ? [
          `Target Terakhir: <code>${escapeHtml(reqTarget)}</code>${params.lastStatus ? ` (${params.lastStatus})` : ''}`,
        ]
      : []),
    ``,
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ].join('\n');

  const shouldSend = config.enabled && Boolean(creds.botToken && creds.chatId);
  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: config.enabled ? 'Telegram belum dikonfigurasi' : 'Notifikasi Telegram nonaktif',
      };

  if (incidentId && delivery.sent) {
    void markIncidentTelegramDelivered(incidentId, true);
  }

  if (!delivery.deduplicated) {
    await appendAlertEvent({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'service_attack',
      severity: params.severity === 'critical' ? 'critical' : 'warning',
      valueLabel: `${params.recentCount} req/15m (${params.ip})`,
      thresholdLabel: reasonText,
      message: `${sourceLabel}${svcTag}: ${reasonText} dari IP ${params.ip} (${params.burstCount} req/1m, ${params.recentCount} req/15m, ${params.errorCount} error)`,
      telegramSent: delivery.sent,
      telegramStatus: delivery.statusText,
    });
  }
}

export async function dispatchNetworkDefenseAlert(params: {
  kind: 'watchlist' | 'high_volume';
  nodeId: string;
  nodeName: string;
  ip: string;
  connections: number;
  totalSockets: number;
  rxKbps: number;
  txKbps: number;
  nodeNotificationsEnabled?: boolean;
}): Promise<void> {
  const dedupeKey = `netdef:${params.kind}:${params.nodeId}:${params.ip}`;
  if (!claimEventDispatchSlot(dedupeKey, 20 * 60_000)) return;

  const isWatchlist = params.kind === 'watchlist';
  const title = isWatchlist
    ? `IP Watchlist Terdeteksi Aktif (${params.ip})`
    : `High-Volume Socket IP (${params.ip} · ${params.connections} conn)`;
  const detail = isWatchlist
    ? `IP Watchlist/Blocklist ${params.ip} terdeteksi memiliki ${params.connections} koneksi socket aktif di ${params.nodeName}`
    : `Total sockets: ${params.totalSockets} · IP ${params.ip} membuka ${params.connections} koneksi bersamaan · RX ${params.rxKbps.toFixed(2)} KB/s · TX ${params.txKbps.toFixed(2)} KB/s`;

  let incidentId: string | null = null;
  try {
    const inc = await recordIncident({
      severity: isWatchlist ? 'critical' : 'high',
      category: 'network',
      title,
      detail,
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      nodeRole: params.nodeId === 'local-node' ? 'hub' : 'agent',
      sourceTag: 'Network & Socket Defense',
      sourceIp: params.ip,
      dedupeKey,
      dedupeMs: 20 * 60_000,
    });
    incidentId = inc.id;
  } catch {
    // ignore incident write error
  }

  const config = await readAlertConfig();
  if (isMaintenanceActive(config)) return;
  if (params.nodeNotificationsEnabled === false) return;

  const creds = getEffectiveCredentials(config);
  const html = [
    isWatchlist ? `🚫 <b>IP WATCHLIST TERDETEKSI AKTIF</b>` : `🌐 <b>HIGH-VOLUME SOCKET ALERT</b>`,
    `Server: <b>${escapeHtml(params.nodeName)}</b>`,
    `IP Remote: <code>${escapeHtml(params.ip)}</code>`,
    `Koneksi Aktif IP: <b>${params.connections}</b> · Total Socket Node: <b>${params.totalSockets}</b>`,
    `Bandwidth: RX <b>${params.rxKbps.toFixed(2)} KB/s</b> · TX <b>${params.txKbps.toFixed(2)} KB/s</b>`,
    ``,
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ].join('\n');

  const shouldSend = config.enabled && Boolean(creds.botToken && creds.chatId);
  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: config.enabled ? 'Telegram belum dikonfigurasi' : 'Notifikasi Telegram nonaktif',
      };

  if (incidentId && delivery.sent) {
    void markIncidentTelegramDelivered(incidentId, true);
  }

  if (!delivery.deduplicated) {
    await appendAlertEvent({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'network',
      severity: isWatchlist ? 'critical' : 'warning',
      valueLabel: `${params.connections} conn (${params.ip})`,
      thresholdLabel: isWatchlist ? 'IP Watchlist' : '>= 20 sockets',
      message: detail,
      telegramSent: delivery.sent,
      telegramStatus: delivery.statusText,
    });
  }
}

export async function dispatchProcessWatchAlert(params: {
  ruleId: string;
  label: string;
  pattern: string;
  nodeId: string;
  nodeName: string;
  detail: string;
  nodeNotificationsEnabled?: boolean;
}): Promise<void> {
  const dedupeKey = `procwatch:${params.ruleId}:${params.nodeId}`;
  if (!claimEventDispatchSlot(dedupeKey, 20 * 60_000)) return;

  let incidentId: string | null = null;
  try {
    const inc = await recordIncident({
      severity: 'critical',
      category: 'system',
      title: `Process Watch Down: ${params.label}`,
      detail: `${params.detail} (pola: ${params.pattern})`,
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      nodeRole: params.nodeId === 'local-node' ? 'hub' : 'agent',
      sourceTag: 'Process Integrity Watch',
      dedupeKey,
      dedupeMs: 20 * 60_000,
    });
    incidentId = inc.id;
  } catch {
    // ignore
  }

  const config = await readAlertConfig();
  if (isMaintenanceActive(config)) return;
  if (params.nodeNotificationsEnabled === false) return;

  const creds = getEffectiveCredentials(config);
  const html = [
    `⚙️ <b>PROCESS WATCHDOG TIDAK AKTIF / DOWN</b>`,
    `Server: <b>${escapeHtml(params.nodeName)}</b>`,
    `Target: <b>${escapeHtml(params.label)}</b> (<code>${escapeHtml(params.pattern)}</code>)`,
    `Status: ${escapeHtml(params.detail)}`,
    ``,
    `• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`,
  ].join('\n');

  const shouldSend = config.enabled && Boolean(creds.botToken && creds.chatId);
  const delivery = shouldSend
    ? await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId)
    : {
        sent: false,
        statusText: config.enabled ? 'Telegram belum dikonfigurasi' : 'Notifikasi Telegram nonaktif',
      };

  if (incidentId && delivery.sent) {
    void markIncidentTelegramDelivered(incidentId, true);
  }

  if (!delivery.deduplicated) {
    await appendAlertEvent({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      nodeId: params.nodeId,
      nodeName: params.nodeName,
      metric: 'process',
      severity: 'critical',
      valueLabel: `${params.label}: DOWN`,
      thresholdLabel: 'Process Watch',
      message: `${params.label} (${params.pattern}) tidak aktif di ${params.nodeName}: ${params.detail}`,
      telegramSent: delivery.sent,
      telegramStatus: delivery.statusText,
    });
  }
}

export async function setMaintenanceMode(params: {
  durationMinutes: number;
  reason?: string;
}): Promise<TelegramAlertConfigDTO> {
  return withAlertLock(async () => {
    const config = await readAlertConfig();
    const mins = Math.max(0, Math.min(10080, Math.round(Number(params.durationMinutes) || 0)));
    const now = Date.now();
    const cleanReason =
      typeof params.reason === 'string' && params.reason.trim()
        ? params.reason.trim().slice(0, 140)
        : undefined;

    const next: StoredAlertConfig = {
      ...config,
      maintenance:
        mins > 0
          ? {
              until: new Date(now + mins * 60_000).toISOString(),
              startedAt: new Date(now).toISOString(),
              ...(cleanReason ? { reason: cleanReason } : {}),
            }
          : { until: null },
    };

    await persistAlertConfig(next);
    return getAlertConfigDTO();
  });
}

function getLocalClockParts(timeZone: string, date = new Date()): {
  dateKey: string;
  hhmm: string;
  dayOfWeek: number;
} {
  const tz = normalizeTimeZone(timeZone);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
    const hourRaw = get('hour') === '24' ? '00' : get('hour');
    const hhmm = `${hourRaw.padStart(2, '0')}:${get('minute').padStart(2, '0')}`;
    const wdMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const dayOfWeek = wdMap[get('weekday')] ?? date.getUTCDay();
    return { dateKey, hhmm, dayOfWeek };
  } catch {
    return {
      dateKey: date.toISOString().slice(0, 10),
      hhmm: date.toISOString().slice(11, 16),
      dayOfWeek: date.getUTCDay(),
    };
  }
}

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function buildClusterDigestHtml(
  nodes: ServerNodeSummary[],
  monitors: UptimeMonitorSummary[],
  config: StoredAlertConfig
): string {
  const onlineCount = nodes.filter((n) => n.status !== 'offline').length;
  const offlineCount = nodes.length - onlineCount;
  const warnCount = nodes.filter((n) => n.status === 'warning' || n.status === 'critical').length;

  const lines: string[] = [
    `📊 <b>RINGKASAN KESEHATAN JAGAKU (${config.digest.frequency === 'weekly' ? 'MINGGUAN' : 'HARIAN'})</b>`,
    `Status Cluster: <b>${onlineCount}/${nodes.length} Online</b>${offlineCount > 0 ? ` · 🔴 ${offlineCount} Offline` : ''}${warnCount > 0 ? ` · ⚠️ ${warnCount} Waspada` : ''}`,
  ];

  if (isMaintenanceActive(config) && config.maintenance.until) {
    lines.push(
      `🔇 <i>Mode Maintenance aktif s/d ${escapeHtml(formatAlertTime(config.timezone, new Date(config.maintenance.until)))}</i>`
    );
  }

  lines.push('');
  for (const node of nodes.slice(0, 12)) {
    const icon =
      node.status === 'offline'
        ? '🔴'
        : node.status === 'critical'
        ? '🚨'
        : node.status === 'warning'
        ? '⚠️'
        : '🟢';
    if (!node.metrics || node.status === 'offline') {
      lines.push(`${icon} <b>${escapeHtml(node.name)}</b> — Offline`);
      continue;
    }
    const cpu = node.metrics.cpu.usagePercent.toFixed(0);
    const ram = node.metrics.memory.usagePercent.toFixed(0);
    const disk = node.metrics.storage.usagePercent.toFixed(0);
    const temp =
      typeof node.metrics.maxTempC === 'number' ? ` · ${Math.round(node.metrics.maxTempC)}°C` : '';
    const bat =
      node.metrics.battery?.present && typeof node.metrics.battery.percent === 'number'
        ? ` · 🔋${Math.round(node.metrics.battery.percent)}%`
        : '';
    lines.push(
      `${icon} <b>${escapeHtml(node.name)}</b> — CPU ${cpu}% · RAM ${ram}% · Disk ${disk}%${temp}${bat}`
    );

    const extras: string[] = [];
    const traffic = node.metrics.network.traffic;
    if (traffic) {
      extras.push(
        `Trafik bln: ${formatBytesShort(traffic.monthRxBytes + traffic.monthTxBytes)}`
      );
    }
    const updates = node.metrics.systemUpdates?.upgradableCount ?? 0;
    if (updates > 0) {
      extras.push(`Update OS: ${updates}`);
    }
    const failedSsh = node.metrics.security?.failedSsh24hCount ?? 0;
    if (failedSsh > 0) {
      extras.push(`SSH gagal 24j: ${failedSsh}`);
    }
    if (extras.length > 0) {
      lines.push(`   └ ${escapeHtml(extras.join(' · '))}`);
    }
  }

  if (monitors.length > 0) {
    const upMon = monitors.filter((m) => m.status === 'up' || m.status === 'degraded').length;
    const downMon = monitors.filter((m) => m.status === 'down').length;
    const expiringSsl = monitors.filter(
      (m) => typeof m.certDaysRemaining === 'number' && m.certDaysRemaining <= 30
    );
    const expiringDom = monitors.filter(
      (m) => typeof m.domainDaysRemaining === 'number' && m.domainDaysRemaining <= 30
    );
    lines.push('');
    lines.push(
      `🌐 <b>Domain & SSL:</b> ${upMon}/${monitors.length} Online${downMon > 0 ? ` · 🔴 ${downMon} Down` : ''}`
    );
    if (expiringSsl.length > 0) {
      lines.push(
        `   └ SSL ≤ 30 hari: ${escapeHtml(
          expiringSsl.map((m) => `${m.name} (${m.certDaysRemaining}h)`).join(', ')
        )}`
      );
    }
    if (expiringDom.length > 0) {
      lines.push(
        `   └ Domain ≤ 30 hari: ${escapeHtml(
          expiringDom.map((m) => `${m.name} (${m.domainDaysRemaining}h)`).join(', ')
        )}`
      );
    }
  }

  lines.push('');
  lines.push(`• <b>Waktu:</b> ${escapeHtml(formatAlertTime(config.timezone))}`);
  return lines.join('\n');
}

export async function sendTelegramDigestNow(
  nodes: ServerNodeSummary[],
  monitors: UptimeMonitorSummary[],
  options?: { scheduledKey?: string }
): Promise<AlertEvent> {
  const config = await readAlertConfig();
  const creds = getEffectiveCredentials(config);
  if (!creds.botToken || !creds.chatId) {
    throw new Error('Silakan isi Bot Token dan Chat ID Telegram terlebih dahulu.');
  }

  const html = buildClusterDigestHtml(nodes, monitors, config);
  const delivery = await dispatchTelegramHtml(creds.botToken, creds.chatId, html, creds.messageThreadId);

  if (delivery.sent) {
    await withAlertLock(async () => {
      const latest = await readAlertConfig();
      const nowIso = new Date().toISOString();
      const key =
        options?.scheduledKey || getLocalClockParts(latest.timezone).dateKey;
      await persistAlertConfig({
        ...latest,
        digest: {
          ...latest.digest,
          lastSentKey: key,
          lastSentAt: nowIso,
        },
      });
    });
  }

  const event: AlertEvent = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    nodeId: 'cluster',
    nodeName: 'Ringkasan Cluster',
    metric: 'test',
    severity: 'info',
    valueLabel: config.digest.frequency === 'weekly' ? 'Digest Mingguan' : 'Digest Harian',
    thresholdLabel: `${nodes.length} server`,
    message: `Laporan ringkas kesehatan cluster dikirim ke Telegram`,
    telegramSent: delivery.sent,
    telegramStatus: delivery.statusText,
  };
  await appendAlertEvent(event);

  if (!delivery.sent) {
    throw new Error(delivery.statusText);
  }
  return event;
}

let digestTimer: NodeJS.Timeout | null = null;
export function startTelegramDigestScheduler(
  getNodes: () => Promise<ServerNodeSummary[]>,
  getMonitors: () => Promise<UptimeMonitorSummary[]>
): void {
  if (digestTimer) return;
  const tick = async () => {
    try {
      const config = await readAlertConfig();
      if (!config.digest.enabled) return;
      const creds = getEffectiveCredentials(config);
      if (!creds.botToken || !creds.chatId) return;

      const clock = getLocalClockParts(config.timezone);
      if (config.digest.frequency === 'weekly' && clock.dayOfWeek !== config.digest.dayOfWeek) {
        return;
      }
      if (clock.hhmm !== config.digest.timeHHMM) return;

      const scheduleKey = `${config.digest.frequency}:${clock.dateKey}`;
      if (config.digest.lastSentKey === scheduleKey) return;

      const [nodes, monitors] = await Promise.all([getNodes(), getMonitors()]);
      await sendTelegramDigestNow(nodes, monitors, { scheduledKey: scheduleKey });
    } catch {
      // ignore transient scheduler errors
    }
  };

  digestTimer = setInterval(() => {
    void tick();
  }, 45_000);
  digestTimer.unref();
}



