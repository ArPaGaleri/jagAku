import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AuditLogItem } from '../src/types/system.ts';
import type { FailedSshAttemptInput } from './securityService.ts';

const execFileAsync = promisify(execFile);

export interface ServerLoginEvent {
  user: string;
  sourceIp: string;
  method: string;
  timestamp: string;
  detail?: string;
}

export interface HostActivityEvent {
  category: AuditLogItem['category'];
  action: string;
  description: string;
  user: string;
  sourceIp?: string;
}

const AUTH_LOG_CANDIDATES = ['/var/log/auth.log', '/var/log/secure'];
const PKG_LOG_CANDIDATES = ['/var/log/dpkg.log', '/var/log/dnf.log', '/var/log/yum.log'];
const WATCHED_CONFIG_FILES = [
  '/etc/ssh/sshd_config',
  '/etc/hosts',
  '/etc/crontab',
  '/etc/nginx/nginx.conf',
];
const WATCHED_CONFIG_DIRS = [
  '/etc/nginx/vhost',
  '/etc/nginx/vhosts',
  '/etc/nginx/sites-enabled',
  '/etc/nginx/conf.d',
];

const logOffsets = new Map<string, number>();
const activityLogOffsets = new Map<string, number>();
const historyOffsets = new Map<string, number>();
const configMtimes = new Map<string, number>();
let initializedOffsets = false;
let initializedActivity = false;
let knownWhoKeys = new Set<string>();
let journalCursor: string | null = null;
let journalLastSinceEpoch = Math.floor(Date.now() / 1000);
let journalCheckedInit = false;
let activityJournalCursor: string | null = null;
let activityJournalCheckedInit = false;
let journalRetryAfter = 0;
const JOURNAL_RETRY_BACKOFF_MS = 5 * 60_000;
const DISCOVERY_CACHE_TTL_MS = 60_000;
let cachedShellHistoryFiles: { fetchedAt: number; files: { user: string; filePath: string }[] } | null = null;
let cachedWatchedConfigs: { fetchedAt: number; files: string[] } | null = null;
const recentDedupe = new Map<string, number>();
const recentUserDedupe = new Map<string, number>();
const recentActivityDedupe = new Map<string, number>();
const pendingFailedSsh: FailedSshAttemptInput[] = [];

const SSH_ACCEPTED_RE =
  /(?:sshd|sshd-session)\[\d+\]:\s+Accepted\s+([^\s]+)\s+for\s+(?:invalid user\s+)?([^\s]+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+/;
const SSH_PAM_OPEN_RE =
  /(?:sshd|sshd-session)\[\d+\]:\s+pam_unix\(sshd:session\):\s+session\s+opened\s+for\s+user\s+([^\s(]+)/;
const TTY_PAM_OPEN_RE =
  /pam_unix\(login:session\):\s+session\s+opened\s+for\s+user\s+([^\s(]+)/;
const SSH_FAILED_RE =
  /(?:sshd|sshd-session)\[\d+\]:\s+Failed\s+(?:password|publickey|keyboard-interactive[^\s]*)\s+for\s+(?:invalid user\s+)?([^\s]+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+/;
const SSH_INVALID_USER_RE =
  /(?:sshd|sshd-session)\[\d+\]:\s+Invalid user\s+([^\s]+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+/;
const SSH_MAX_AUTH_RE =
  /(?:sshd|sshd-session)\[\d+\]:\s+maximum authentication attempts exceeded for\s+(?:invalid user\s+)?([^\s]+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+/i;

const SUDO_CMD_RE =
  /sudo(?:\[\d+\])?:\s+([^\s:]+)\s*:.*?(?:USER=([^\s;]+)\s*;\s*)?COMMAND=(.+)$/;
const USER_MOD_RE =
  /\b(useradd|usermod|userdel|groupadd|groupdel|passwd|chpasswd)\b(?:\[\d+\])?:\s+(.+)$/;
const DPKG_ACTION_RE = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+(install|upgrade|remove|purge)\s+(\S+)\s+(\S+)\s+(\S+)/;

export interface LocalWhoSession {
  key: string;
  user: string;
  tty: string;
  source: string;
  sourceIp: string;
  loginTime: string;
}

const WHO_CACHE_TTL_MS = 4000;
let cachedWhoSessions: { fetchedAt: number; sessions: LocalWhoSession[] } | null = null;
let inFlightWhoPromise: Promise<LocalWhoSession[]> | null = null;

function parseWhoLine(line: string): LocalWhoSession | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) return null;
  const user = parts[0].slice(0, 48);
  const tty = parts[1].slice(0, 32);
  const hostMatch = trimmed.match(/\(([^)]+)\)\s*$/);
  const source = hostMatch ? hostMatch[1].slice(0, 64) : tty;
  const sourceIp = hostMatch ? hostMatch[1].slice(0, 64) : 'local';

  // Extract login time columns between tty and optional trailing (...)
  let withoutHost = hostMatch ? trimmed.slice(0, hostMatch.index).trim() : trimmed;
  const afterUserIdx = withoutHost.indexOf(user);
  if (afterUserIdx >= 0) {
    withoutHost = withoutHost.slice(afterUserIdx + user.length).trim();
  }
  const afterTtyIdx = withoutHost.indexOf(tty);
  if (afterTtyIdx >= 0) {
    withoutHost = withoutHost.slice(afterTtyIdx + tty.length).trim();
  }
  const loginTime = withoutHost ? withoutHost.slice(0, 32) : '-';
  const key = `${user}|${tty}|${source}`;
  return { key, user, tty, source, sourceIp, loginTime };
}

async function readWhoSessions(): Promise<LocalWhoSession[]> {
  const now = Date.now();
  if (cachedWhoSessions && now - cachedWhoSessions.fetchedAt < WHO_CACHE_TTL_MS) {
    return cachedWhoSessions.sessions;
  }
  if (inFlightWhoPromise) {
    return inFlightWhoPromise;
  }
  inFlightWhoPromise = (async () => {
    try {
      const { stdout } = await execFileAsync('who', [], {
        timeout: 2500,
        env: { ...process.env, LC_ALL: 'C' },
      });
      const sessions: LocalWhoSession[] = [];
      for (const line of stdout.split('\n')) {
        const parsed = parseWhoLine(line);
        if (parsed) sessions.push(parsed);
      }
      cachedWhoSessions = { fetchedAt: Date.now(), sessions };
      return sessions;
    } catch {
      return cachedWhoSessions?.sessions ?? [];
    } finally {
      inFlightWhoPromise = null;
    }
  })();
  return inFlightWhoPromise;
}

export async function getLocalActiveWhoSessions(): Promise<
  Array<{ user: string; tty: string; sourceIp: string; loginTime: string }>
> {
  const rows = await readWhoSessions();
  return rows.map((r) => ({
    user: r.user,
    tty: r.tty,
    sourceIp: r.sourceIp,
    loginTime: r.loginTime,
  }));
}

export interface RawAuthAuditSeedItem {
  category: AuditLogItem['category'];
  action: string;
  user: string;
  sourceIp: string;
  description: string;
  timestamp: string;
}

function parseLogLineTimestamp(line: string): string | null {
  const isoMatch = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\b/);
  if (isoMatch) {
    const ms = Date.parse(isoMatch[1]);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  const sysMatch = line.match(/^([A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2})\b/);
  if (sysMatch) {
    const year = new Date().getFullYear();
    const ms = Date.parse(`${sysMatch[1]} ${year}`);
    if (Number.isFinite(ms)) {
      const candidate = ms > Date.now() + 86_400_000 ? Date.parse(`${sysMatch[1]} ${year - 1}`) : ms;
      if (Number.isFinite(candidate)) return new Date(candidate).toISOString();
    }
  }
  return null;
}

export function extractAuthTimelineEventFromLine(line: string): RawAuthAuditSeedItem | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const ts = parseLogLineTimestamp(trimmed) || new Date().toISOString();
  const detail = trimmed.slice(0, 360);

  const sshMatch = trimmed.match(SSH_ACCEPTED_RE);
  if (sshMatch) {
    return {
      category: 'auth',
      action: 'server_login',
      user: sshMatch[2].slice(0, 48),
      sourceIp: sshMatch[3].slice(0, 64),
      description: detail,
      timestamp: ts,
    };
  }

  const sudoMatch = trimmed.match(SUDO_CMD_RE);
  if (sudoMatch) {
    return {
      category: 'system',
      action: 'sudo_command',
      user: sudoMatch[1].trim().slice(0, 48),
      sourceIp: 'local',
      description: detail,
      timestamp: ts,
    };
  }

  const failMatch =
    trimmed.match(SSH_FAILED_RE) ||
    trimmed.match(SSH_INVALID_USER_RE) ||
    trimmed.match(SSH_MAX_AUTH_RE);
  if (failMatch) {
    return {
      category: 'auth',
      action: 'ssh_failed',
      user: (failMatch[1] || 'unknown').trim().slice(0, 48),
      sourceIp: (failMatch[2] || '').trim().slice(0, 64) || 'unknown',
      description: detail,
      timestamp: ts,
    };
  }

  const userModMatch = trimmed.match(USER_MOD_RE);
  if (userModMatch) {
    return {
      category: 'auth',
      action: userModMatch[1],
      user: 'root/sudo',
      sourceIp: 'local',
      description: detail,
      timestamp: ts,
    };
  }

  return null;
}

const pendingHistoricalAuthSeeds: RawAuthAuditSeedItem[] = [];
export function drainPendingAuthAuditSeeds(): RawAuthAuditSeedItem[] {
  if (pendingHistoricalAuthSeeds.length === 0) return [];
  return pendingHistoricalAuthSeeds.splice(0, pendingHistoricalAuthSeeds.length);
}

function parseLoginLogLine(line: string): ServerLoginEvent | null {
  const sshMatch = line.match(SSH_ACCEPTED_RE);
  if (sshMatch) {
    const authMethod = sshMatch[1];
    const user = sshMatch[2].slice(0, 48);
    const sourceIp = sshMatch[3].slice(0, 64);
    if (!isDuplicateRecent(user, sourceIp)) {
      return {
        user,
        sourceIp,
        method: `SSH (${authMethod})`,
        timestamp: parseLogLineTimestamp(line) || new Date().toISOString(),
        detail: line.trim().slice(0, 360),
      };
    }
    return null;
  }

  const ttyMatch = line.match(TTY_PAM_OPEN_RE);
  if (ttyMatch) {
    const user = ttyMatch[1].slice(0, 48);
    if (!isDuplicateRecent(user, 'Console/TTY')) {
      return {
        user,
        sourceIp: 'Console/TTY',
        method: 'Console Login',
        timestamp: parseLogLineTimestamp(line) || new Date().toISOString(),
        detail: line.trim().slice(0, 360),
      };
    }
  }

  return null;
}

function parseFailedSshLine(line: string, seedOnly = false): FailedSshAttemptInput | null {
  const m =
    line.match(SSH_FAILED_RE) || line.match(SSH_INVALID_USER_RE) || line.match(SSH_MAX_AUTH_RE);
  if (!m) return null;
  const user = m[1]?.trim().slice(0, 48) || 'unknown';
  const ip = m[2]?.trim().slice(0, 64) || '';
  if (!ip) return null;
  return {
    ip,
    user,
    timestampMs: Date.now(),
    ...(seedOnly ? { seedOnly: true } : {}),
  };
}

export function drainLocalFailedSshEvents(): FailedSshAttemptInput[] {
  if (pendingFailedSsh.length === 0) return [];
  return pendingFailedSsh.splice(0, pendingFailedSsh.length);
}

async function initJournalCursor(): Promise<void> {
  if (journalCheckedInit) return;
  journalCheckedInit = true;
  try {
    const { stdout } = await execFileAsync(
      'journalctl',
      ['-n', '0', '--no-pager', '--show-cursor', '-t', 'sshd', '-t', 'sshd-session', '-u', 'ssh', '-u', 'sshd'],
      { timeout: 2500 }
    );
    const m = stdout.match(/^--\s*cursor:\s*(.+)$/m);
    if (m && m[1]?.trim()) {
      journalCursor = m[1].trim();
    }
  } catch {
    journalLastSinceEpoch = Math.floor(Date.now() / 1000);
  }
}

async function pollJournalLogins(): Promise<ServerLoginEvent[]> {
  if (Date.now() < journalRetryAfter) return [];
  if (!journalCheckedInit) {
    await initJournalCursor();
    return [];
  }
  const events: ServerLoginEvent[] = [];
  try {
    const args = journalCursor
      ? [
          '--no-pager',
          '-o',
          'short-iso',
          '--show-cursor',
          '--after-cursor',
          journalCursor,
          '-n',
          '80',
          '-t',
          'sshd',
          '-t',
          'sshd-session',
          '-u',
          'ssh',
          '-u',
          'sshd',
        ]
      : [
          '--no-pager',
          '-o',
          'short-iso',
          '--show-cursor',
          '--since',
          `@${journalLastSinceEpoch}`,
          '-n',
          '80',
          '-t',
          'sshd',
          '-t',
          'sshd-session',
          '-u',
          'ssh',
          '-u',
          'sshd',
        ];
    const { stdout } = await execFileAsync('journalctl', args, { timeout: 2500 });
    journalLastSinceEpoch = Math.floor(Date.now() / 1000);
    const cursorMatch = stdout.match(/^--\s*cursor:\s*(.+)$/m);
    if (cursorMatch && cursorMatch[1]?.trim()) {
      journalCursor = cursorMatch[1].trim();
    }
    const pamFallbackUsers: string[] = [];
    for (const line of stdout.split('\n')) {
      if (line.startsWith('-- cursor:')) continue;
      const failEv = parseFailedSshLine(line);
      if (failEv) {
        pendingFailedSsh.push(failEv);
        continue;
      }
      const ev = parseLoginLogLine(line);
      if (ev) {
        events.push(ev);
        continue;
      }
      const pamMatch = line.match(SSH_PAM_OPEN_RE);
      if (pamMatch) {
        pamFallbackUsers.push(pamMatch[1].slice(0, 48));
      }
    }
    for (const user of pamFallbackUsers) {
      const uLower = user.toLowerCase();
      const prevUserTs = recentUserDedupe.get(uLower);
      const alreadyRecentUser = Boolean(prevUserTs && Date.now() - prevUserTs < 15_000);
      const alreadyMatched = events.some((e) => e.user.toLowerCase() === uLower);
      if (!alreadyMatched && !alreadyRecentUser && !isDuplicateRecent(user, 'SSH PAM')) {
        events.push({
          user,
          sourceIp: 'SSH Session',
          method: 'SSH (PAM)',
          timestamp: new Date().toISOString(),
        });
      }
    }
  } catch {
    journalRetryAfter = Date.now() + JOURNAL_RETRY_BACKOFF_MS;
  }
  return events;
}

export async function initLocalLoginMonitor(): Promise<void> {
  if (initializedOffsets) return;
  initializedOffsets = true;

  for (const logPath of AUTH_LOG_CANDIDATES) {
    let fh: fs.FileHandle | null = null;
    try {
      const st = await fs.stat(logPath);
      if (st.isFile()) {
        logOffsets.set(logPath, st.size);
        // One-time light tail scan (last 128 KB) to pre-populate recent failed SSH attempts & auth audit seeds
        const tailBytes = Math.min(128 * 1024, st.size);
        if (tailBytes > 0) {
          fh = await fs.open(logPath, 'r');
          const buf = Buffer.alloc(tailBytes);
          const { bytesRead } = await fh.read(buf, 0, tailBytes, st.size - tailBytes);
          const lines = buf.toString('utf8', 0, bytesRead).split('\n');
          for (const ln of lines) {
            const failEv = parseFailedSshLine(ln, true);
            if (failEv) pendingFailedSsh.push(failEv);
            const authSeed = extractAuthTimelineEventFromLine(ln);
            if (authSeed) {
              pendingHistoricalAuthSeeds.push(authSeed);
              if (pendingHistoricalAuthSeeds.length > 40) pendingHistoricalAuthSeeds.shift();
            }
          }
        }
      }
    } catch {
      // log file unavailable
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }

  await initJournalCursor();
  if (pendingFailedSsh.length === 0 || pendingHistoricalAuthSeeds.length === 0) {
    try {
      const { stdout } = await execFileAsync(
        'journalctl',
        [
          '-n',
          '150',
          '--no-pager',
          '-o',
          'short-iso',
          '-t',
          'sshd',
          '-t',
          'sshd-session',
          '-t',
          'sudo',
          '-u',
          'ssh',
          '-u',
          'sshd',
        ],
        { timeout: 2500 }
      );
      for (const ln of stdout.split('\n')) {
        const failEv = parseFailedSshLine(ln, true);
        if (failEv && pendingFailedSsh.length < 150) pendingFailedSsh.push(failEv);
        const authSeed = extractAuthTimelineEventFromLine(ln);
        if (authSeed) {
          pendingHistoricalAuthSeeds.push(authSeed);
          if (pendingHistoricalAuthSeeds.length > 40) pendingHistoricalAuthSeeds.shift();
        }
      }
    } catch {
      // journalctl unavailable
    }
  }

  const initialSessions = await readWhoSessions();
  knownWhoKeys = new Set(initialSessions.map((s) => s.key));
}

function isDuplicateRecent(user: string, sourceIp: string): boolean {
  const now = Date.now();
  for (const [k, ts] of recentDedupe.entries()) {
    if (now - ts > 15_000) recentDedupe.delete(k);
  }
  for (const [u, ts] of recentUserDedupe.entries()) {
    if (now - ts > 15_000) recentUserDedupe.delete(u);
  }
  const uLower = user.toLowerCase();
  const key = `${uLower}|${sourceIp.toLowerCase()}`;
  const prev = recentDedupe.get(key);
  if (prev && now - prev < 15_000) return true;
  recentDedupe.set(key, now);
  recentUserDedupe.set(uLower, now);
  return false;
}

function isActivityDuplicate(key: string): boolean {
  const now = Date.now();
  for (const [k, ts] of recentActivityDedupe.entries()) {
    if (now - ts > 12_000) recentActivityDedupe.delete(k);
  }
  const prev = recentActivityDedupe.get(key);
  if (prev && now - prev < 10_000) return true;
  recentActivityDedupe.set(key, now);
  return false;
}

export async function pollLocalLoginEvents(): Promise<ServerLoginEvent[]> {
  if (!initializedOffsets) {
    await initLocalLoginMonitor();
    return [];
  }

  const events: ServerLoginEvent[] = [];

  for (const logPath of AUTH_LOG_CANDIDATES) {
    let fh: fs.FileHandle | null = null;
    try {
      const st = await fs.stat(logPath);
      if (!st.isFile()) continue;

      let prevOffset = logOffsets.get(logPath);
      if (prevOffset === undefined) {
        logOffsets.set(logPath, st.size);
        continue;
      }

      if (st.size < prevOffset) {
        prevOffset = 0;
      }
      if (st.size === prevOffset) continue;

      const bytesToRead = Math.min(64 * 1024, st.size - prevOffset);
      const startPos = st.size - bytesToRead;
      fh = await fs.open(logPath, 'r');
      const buf = Buffer.alloc(bytesToRead);
      const { bytesRead } = await fh.read(buf, 0, bytesToRead, startPos);
      logOffsets.set(logPath, startPos + bytesRead);

      const text = buf.toString('utf8', 0, bytesRead);
      for (const line of text.split('\n')) {
        const failEv = parseFailedSshLine(line);
        if (failEv) {
          pendingFailedSsh.push(failEv);
          continue;
        }
        const ev = parseLoginLogLine(line);
        if (ev) events.push(ev);
      }
    } catch {
      // ignore permission or missing auth.log
    } finally {
      await fh?.close().catch(() => undefined);
    }
  }

  const journalEvents = await pollJournalLogins();
  for (const ev of journalEvents) {
    events.push(ev);
  }

  const currentSessions = await readWhoSessions();
  const nextKeys = new Set(currentSessions.map((s) => s.key));
  for (const s of currentSessions) {
    if (!knownWhoKeys.has(s.key)) {
      if (!isDuplicateRecent(s.user, s.source)) {
        const isRemoteIp = /^\d+\.\d+\.\d+\.\d+$/.test(s.source) || s.source.includes(':');
        events.push({
          user: s.user,
          sourceIp: s.source,
          method: isRemoteIp ? `SSH (${s.tty})` : `Sesi Terminal (${s.tty})`,
          timestamp: new Date().toISOString(),
        });
      }
    }
  }
  knownWhoKeys = nextKeys;

  return events.slice(0, 10);
}

async function discoverShellHistoryFiles(): Promise<{ user: string; filePath: string }[]> {
  const now = Date.now();
  if (cachedShellHistoryFiles && now - cachedShellHistoryFiles.fetchedAt < DISCOVERY_CACHE_TTL_MS) {
    return cachedShellHistoryFiles.files;
  }
  const out: { user: string; filePath: string }[] = [];
  for (const name of ['.bash_history', '.zsh_history']) {
    const p = path.join('/root', name);
    try {
      const st = await fs.stat(p);
      if (st.isFile()) out.push({ user: 'root', filePath: p });
    } catch {
      // ignore
    }
  }
  try {
    const homes = await fs.readdir('/home', { withFileTypes: true });
    for (const ent of homes) {
      if (!ent.isDirectory()) continue;
      for (const name of ['.bash_history', '.zsh_history']) {
        const p = path.join('/home', ent.name, name);
        try {
          const st = await fs.stat(p);
          if (st.isFile()) out.push({ user: ent.name, filePath: p });
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  cachedShellHistoryFiles = { fetchedAt: now, files: out };
  return out;
}

async function discoverWatchedConfigs(): Promise<string[]> {
  const now = Date.now();
  if (cachedWatchedConfigs && now - cachedWatchedConfigs.fetchedAt < DISCOVERY_CACHE_TTL_MS) {
    return cachedWatchedConfigs.files;
  }
  const files = new Set<string>();
  for (const f of WATCHED_CONFIG_FILES) {
    try {
      const st = await fs.stat(f);
      if (st.isFile()) files.add(f);
    } catch {
      // ignore
    }
  }
  for (const dir of WATCHED_CONFIG_DIRS) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const ent of entries.slice(0, 30)) {
        if (!ent.isFile()) continue;
        files.add(path.join(dir, ent.name));
      }
    } catch {
      // ignore
    }
  }
  const result = Array.from(files);
  cachedWatchedConfigs = { fetchedAt: now, files: result };
  return result;
}

async function readAppendedLines(
  filePath: string,
  offsetMap: Map<string, number>
): Promise<string[]> {
  let fh: fs.FileHandle | null = null;
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) return [];
    let prev = offsetMap.get(filePath);
    if (prev === undefined) {
      offsetMap.set(filePath, st.size);
      return [];
    }
    if (st.size < prev) prev = 0;
    if (st.size === prev) return [];

    const toRead = Math.min(32 * 1024, st.size - prev);
    const startPos = st.size - toRead;
    fh = await fs.open(filePath, 'r');
    const buf = Buffer.alloc(toRead);
    const { bytesRead } = await fh.read(buf, 0, toRead, startPos);
    offsetMap.set(filePath, startPos + bytesRead);
    return buf
      .toString('utf8', 0, bytesRead)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return [];
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

function parseAuthActivityLine(line: string): HostActivityEvent | null {
  const trimmed = line.trim();
  const sudoMatch = trimmed.match(SUDO_CMD_RE);
  if (sudoMatch) {
    const invoker = sudoMatch[1].trim().slice(0, 48);
    const targetUser = (sudoMatch[2] || 'root').trim().slice(0, 48);
    const cmd = sudoMatch[3].trim().slice(0, 220);
    if (!isActivityDuplicate(`sudo|${invoker}|${cmd}`)) {
      return {
        category: 'system',
        action: 'sudo_command',
        user: invoker,
        sourceIp: 'local',
        description: trimmed.length <= 360 ? trimmed : `Menjalankan perintah sudo (as ${targetUser}): ${cmd}`,
      };
    }
    return null;
  }

  const userModMatch = trimmed.match(USER_MOD_RE);
  if (userModMatch) {
    const tool = userModMatch[1];
    const detail = userModMatch[2].trim().slice(0, 200);
    if (!isActivityDuplicate(`usermod|${tool}|${detail}`)) {
      return {
        category: 'auth',
        action: tool,
        user: 'root/sudo',
        sourceIp: 'local',
        description: trimmed.length <= 360 ? trimmed : `Perubahan akun/akses (${tool}): ${detail}`,
      };
    }
  }

  return null;
}

async function initActivityMonitor(): Promise<void> {
  if (initializedActivity) return;
  initializedActivity = true;

  for (const p of [...AUTH_LOG_CANDIDATES, ...PKG_LOG_CANDIDATES]) {
    try {
      const st = await fs.stat(p);
      if (st.isFile()) activityLogOffsets.set(p, st.size);
    } catch {
      // ignore
    }
  }

  const histFiles = await discoverShellHistoryFiles();
  for (const h of histFiles) {
    try {
      const st = await fs.stat(h.filePath);
      historyOffsets.set(h.filePath, st.size);
    } catch {
      // ignore
    }
  }

  const cfgs = await discoverWatchedConfigs();
  for (const c of cfgs) {
    try {
      const st = await fs.stat(c);
      configMtimes.set(c, st.mtimeMs);
    } catch {
      // ignore
    }
  }

  if (!activityJournalCheckedInit) {
    activityJournalCheckedInit = true;
    try {
      const { stdout } = await execFileAsync(
        'journalctl',
        ['-n', '0', '--no-pager', '--show-cursor', '-t', 'sudo', '-t', 'useradd', '-t', 'usermod', '-t', 'userdel', '-t', 'passwd'],
        { timeout: 2500 }
      );
      const m = stdout.match(/^--\s*cursor:\s*(.+)$/m);
      if (m && m[1]?.trim()) activityJournalCursor = m[1].trim();
    } catch {
      // journalctl unavailable
    }
  }
}

export async function pollLocalActivityEvents(): Promise<HostActivityEvent[]> {
  if (!initializedActivity) {
    await initActivityMonitor();
    return [];
  }

  const events: HostActivityEvent[] = [];

  // 1. Sudo & User/Passwd changes from auth logs
  for (const p of AUTH_LOG_CANDIDATES) {
    const lines = await readAppendedLines(p, activityLogOffsets);
    for (const ln of lines) {
      const ev = parseAuthActivityLine(ln);
      if (ev) events.push(ev);
    }
  }

  // 2. Journald sudo & usermod (for Debian 12+/Ubuntu without auth.log)
  if (activityJournalCursor) {
    try {
      const { stdout } = await execFileAsync(
        'journalctl',
        [
          '--no-pager',
          '-o',
          'short-iso',
          '--show-cursor',
          '--after-cursor',
          activityJournalCursor,
          '-n',
          '50',
          '-t',
          'sudo',
          '-t',
          'useradd',
          '-t',
          'usermod',
          '-t',
          'userdel',
          '-t',
          'passwd',
        ],
        { timeout: 2500 }
      );
      const cm = stdout.match(/^--\s*cursor:\s*(.+)$/m);
      if (cm && cm[1]?.trim()) activityJournalCursor = cm[1].trim();
      for (const ln of stdout.split('\n')) {
        if (ln.startsWith('-- cursor:')) continue;
        const ev = parseAuthActivityLine(ln);
        if (ev) events.push(ev);
      }
    } catch {
      // ignore
    }
  }

  // 3. Package install / upgrade / remove from dpkg/dnf/yum logs
  for (const p of PKG_LOG_CANDIDATES) {
    const lines = await readAppendedLines(p, activityLogOffsets);
    for (const ln of lines) {
      const m = ln.match(DPKG_ACTION_RE);
      if (m) {
        const [, act, pkg, oldV, newV] = m;
        const ver = newV && newV !== '<none>' ? newV : oldV;
        if (!isActivityDuplicate(`pkg|${act}|${pkg}|${ver}`)) {
          events.push({
            category: 'system',
            action: `pkg_${act}`,
            user: 'root/apt',
            description: `Paket sistem "${pkg}" (${ver}) di-${act}`,
          });
        }
      }
    }
  }

  // 4. Shell command history additions (.bash_history / .zsh_history)
  const histFiles = await discoverShellHistoryFiles();
  for (const h of histFiles) {
    const lines = await readAppendedLines(h.filePath, historyOffsets);
    for (const rawLine of lines.slice(-10)) {
      // Strip zsh extended history timestamp prefix `: 1700000000:0;`
      const cleaned = rawLine.replace(/^:\s*\d+:\d+;/, '').trim();
      if (!cleaned || cleaned.startsWith('#')) continue;
      if (!isActivityDuplicate(`hist|${h.user}|${cleaned}`)) {
        events.push({
          category: 'system',
          action: 'shell_command',
          user: h.user,
          description: `Menjalankan perintah shell: ${cleaned.slice(0, 220)}`,
        });
      }
    }
  }

  // 5. Critical config file modifications (/etc/ssh/sshd_config, /etc/hosts, /etc/nginx/*)
  const cfgs = await discoverWatchedConfigs();
  for (const filePath of cfgs) {
    try {
      const st = await fs.stat(filePath);
      const prevMtime = configMtimes.get(filePath);
      if (prevMtime === undefined) {
        configMtimes.set(filePath, st.mtimeMs);
        continue;
      }
      if (Math.abs(st.mtimeMs - prevMtime) > 500) {
        configMtimes.set(filePath, st.mtimeMs);
        if (!isActivityDuplicate(`cfg|${filePath}`)) {
          const isNginx = filePath.includes('/nginx');
          events.push({
            category: isNginx ? 'nginx' : 'config',
            action: 'file_modified',
            user: 'Host OS',
            description: `Berkas konfigurasi "${filePath}" dimodifikasi di server`,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  return events.slice(0, 20);
}
