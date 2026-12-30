import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SESSION_SECRET_FILE = path.join(DATA_DIR, 'session-secret');
const REVOKED_SESSIONS_FILE = path.join(DATA_DIR, 'revoked-sessions.json');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours (without Remember Me)
const envSessionDays = Number.parseInt((process.env.JAGAKU_SESSION_DAYS || '').trim(), 10);
const REMEMBER_SESSION_DAYS =
  Number.isFinite(envSessionDays) && envSessionDays >= 1
    ? Math.min(90, envSessionDays)
    : 30;
const REMEMBER_TOKEN_TTL_MS = REMEMBER_SESSION_DAYS * 24 * 60 * 60 * 1000; // 30 days default

function loadOrCreateSessionSecret(): string {
  const envSecret = (process.env.JAGAKU_SESSION_SECRET || '').trim();
  if (envSecret.length >= 16) {
    return envSecret;
  }

  try {
    const existing = fsSync.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  } catch {
    // file does not exist yet
  }

  const generated = crypto.randomBytes(32).toString('hex');
  try {
    fsSync.mkdirSync(DATA_DIR, { recursive: true });
    fsSync.writeFileSync(SESSION_SECRET_FILE, generated, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    return generated;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      try {
        const existing = fsSync.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
        if (existing.length >= 32) {
          return existing;
        }
      } catch {
        // fall back to overwriting invalid/empty file below
      }
    }
    try {
      fsSync.mkdirSync(DATA_DIR, { recursive: true });
      fsSync.writeFileSync(SESSION_SECRET_FILE, generated, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // read-only filesystem fallback: keep in-memory secret
    }
    return generated;
  }
}

function loadRevokedTokens(): Map<string, number> {
  const map = new Map<string, number>();
  const now = Date.now();
  try {
    const raw = fsSync.readFileSync(REVOKED_SESSIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, number>;
    if (parsed && typeof parsed === 'object') {
      for (const [jti, exp] of Object.entries(parsed)) {
        if (typeof jti === 'string' && typeof exp === 'number' && exp > now) {
          map.set(jti, exp);
        }
      }
    }
  } catch {
    // no persisted revocations yet
  }
  return map;
}

function persistRevokedTokens(): void {
  const now = Date.now();
  const payload: Record<string, number> = {};
  for (const [jti, exp] of revokedTokens.entries()) {
    if (exp > now) {
      payload[jti] = exp;
    } else {
      revokedTokens.delete(jti);
    }
  }
  void (async () => {
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${REVOKED_SESSIONS_FILE}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      await fs.rename(tmp, REVOKED_SESSIONS_FILE);
    } catch {
      // non-fatal if filesystem is read-only
    }
  })();
}

const SESSION_SECRET = loadOrCreateSessionSecret();
const revokedTokens = loadRevokedTokens();

interface StoredAdminCredential {
  username: string;
  passwordHash: string;
  createdAt: string;
}

interface SessionPayload {
  sub: string;
  jti: string;
  scope?: 'session' | 'terminal' | 'totp_challenge';
  rememberMe?: boolean;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  authUser?: { username: string; jti: string };
}

// Simple in-memory brute-force protection per IP
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILED_ATTEMPTS = 10;
const LOCK_WINDOW_MS = 5 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS_ENTRIES = 2000;

function pruneLoginAttempts(now: number): void {
  if (loginAttempts.size < 500) return;
  for (const [ip, entry] of loginAttempts.entries()) {
    if (now >= entry.resetAt) {
      loginAttempts.delete(ip);
    }
  }
  while (loginAttempts.size >= MAX_LOGIN_ATTEMPTS_ENTRIES) {
    const oldestKey = loginAttempts.keys().next().value;
    if (!oldestKey) break;
    loginAttempts.delete(oldestKey);
  }
}

function getEnvPasscode(): string | null {
  const val = (process.env.JAGAKU_ADMIN_PASSCODE || '').trim();
  return val.length > 0 ? val : null;
}

async function readClaimedCredential(): Promise<StoredAdminCredential | null> {
  try {
    const raw = await fs.readFile(AUTH_FILE, 'utf8');
    const parsed = JSON.parse(raw) as StoredAdminCredential;
    if (parsed && typeof parsed.username === 'string' && typeof parsed.passwordHash === 'string') {
      return parsed;
    }
  } catch {
    // not claimed yet
  }
  return null;
}

function hashPasswordScrypt(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

function verifyPasswordScrypt(password: string, stored: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const [salt, hashHex] = stored.split(':');
    if (!salt || !hashHex) {
      resolve(false);
      return;
    }
    const storedBuf = Buffer.from(hashHex, 'hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      if (derivedKey.length !== storedBuf.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derivedKey, storedBuf));
    });
  });
}

function verifyConstantTimeString(input: string, expected: string): boolean {
  const inputDigest = crypto.createHash('sha256').update(input).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(inputDigest, expectedDigest);
}

export function issueSessionToken(username: string, rememberMe = false): string {
  const now = Date.now();
  const ttl = rememberMe ? REMEMBER_TOKEN_TTL_MS : TOKEN_TTL_MS;
  const payload: SessionPayload = {
    sub: username,
    jti: crypto.randomBytes(16).toString('hex'),
    scope: 'session',
    iat: now,
    exp: now + ttl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function issueTerminalUnlockToken(
  username: string,
  ttlMinutes = 15
): { token: string; expiresAt: number } {
  const now = Date.now();
  const clampedMins = Math.max(1, Math.min(60, Math.floor(ttlMinutes)));
  const expiresAt = now + clampedMins * 60_000;
  const payload: SessionPayload = {
    sub: username,
    jti: crypto.randomBytes(16).toString('hex'),
    scope: 'terminal',
    iat: now,
    exp: expiresAt,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return { token: `${encodedPayload}.${sig}`, expiresAt };
}

export function issueTotpChallengeToken(username: string, rememberMe = false): string {
  const now = Date.now();
  const payload: SessionPayload = {
    sub: username,
    jti: crypto.randomBytes(16).toString('hex'),
    scope: 'totp_challenge',
    rememberMe: Boolean(rememberMe),
    iat: now,
    exp: now + 5 * 60_000, // 5 minutes
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

function verifySignedPayload(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const sigBuf = Buffer.from(providedSig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as SessionPayload;
    if (!payload.sub || !payload.jti || !payload.exp) return null;
    if (Date.now() > payload.exp) return null;
    if (revokedTokens.has(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function verifySessionToken(token: string): SessionPayload | null {
  const payload = verifySignedPayload(token);
  if (!payload) return null;
  if (payload.scope && payload.scope !== 'session') return null;
  return payload;
}

export function verifyTerminalUnlockToken(
  token: string,
  expectedUsername?: string
): SessionPayload | null {
  const payload = verifySignedPayload(token);
  if (!payload || payload.scope !== 'terminal') return null;
  if (expectedUsername && payload.sub !== expectedUsername) return null;
  return payload;
}

export function verifyTotpChallengeToken(token: string): SessionPayload | null {
  const payload = verifySignedPayload(token);
  if (!payload || payload.scope !== 'totp_challenge') return null;
  return payload;
}

export function assertLoginRateLimit(clientIp: string): void {
  const now = Date.now();
  const record = loginAttempts.get(clientIp);
  if (record && now < record.resetAt && record.count >= MAX_FAILED_ATTEMPTS) {
    throw new Error('Terlalu banyak percobaan gagal. Coba lagi dalam beberapa menit.');
  }
  if (record && now >= record.resetAt) {
    loginAttempts.delete(clientIp);
  }
}

export function recordLoginFailure(clientIp: string): void {
  const now = Date.now();
  pruneLoginAttempts(now);
  const prev = loginAttempts.get(clientIp);
  if (!prev || now >= prev.resetAt) {
    loginAttempts.set(clientIp, { count: 1, resetAt: now + LOCK_WINDOW_MS });
  } else {
    loginAttempts.set(clientIp, { count: prev.count + 1, resetAt: prev.resetAt });
  }
}

export function clearLoginFailures(clientIp: string): void {
  loginAttempts.delete(clientIp);
}

export function revokeSessionToken(jti: string, exp?: number): void {
  const expiry = typeof exp === 'number' && exp > Date.now() ? exp : Date.now() + TOKEN_TTL_MS;
  revokedTokens.set(jti, expiry);
  persistRevokedTokens();
}

export function revokeRawToken(token: string): void {
  const payload = verifySignedPayload(token);
  if (payload?.jti) {
    revokedTokens.set(payload.jti, payload.exp);
    persistRevokedTokens();
  }
}

export async function getAuthStatus(authHeader?: string): Promise<{
  initialized: boolean;
  envConfigured: boolean;
  authenticated: boolean;
  username?: string;
}> {
  const envPass = getEnvPasscode();
  const claimed = await readClaimedCredential();
  const initialized = Boolean(envPass || claimed);

  let authenticated = false;
  let username: string | undefined;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const verified = verifySessionToken(token);
    if (verified) {
      authenticated = true;
      username = verified.sub;
    }
  }

  return {
    initialized,
    envConfigured: Boolean(envPass),
    authenticated,
    username,
  };
}

export async function claimInitialAdmin(
  usernameRaw: string,
  passwordRaw: string,
  rememberMe = false
): Promise<{ token: string; username: string }> {
  const envPass = getEnvPasscode();
  if (envPass) {
    throw new Error('Passcode server sudah dikonfigurasi di environment; setup awal dikunci.');
  }

  const existing = await readClaimedCredential();
  if (existing) {
    throw new Error('Akun administrator sudah dibuat sebelumnya.');
  }

  const username = usernameRaw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (username.length < 3 || username.length > 32) {
    throw new Error('Username harus terdiri dari 3–32 karakter alfanumerik.');
  }
  if (passwordRaw.length < 8) {
    throw new Error('Kata sandi minimal 8 karakter.');
  }

  const passwordHash = await hashPasswordScrypt(passwordRaw);
  const record: StoredAdminCredential = {
    username,
    passwordHash,
    createdAt: new Date().toISOString(),
  };

  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(AUTH_FILE, JSON.stringify(record, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Akun administrator sudah diklaim.');
    }
    throw err;
  }

  const token = issueSessionToken(username, rememberMe);
  return { token, username };
}

async function verifyUserCredential(
  clientIp: string,
  usernameRaw: string,
  passwordRaw: string
): Promise<string> {
  const now = Date.now();
  const record = loginAttempts.get(clientIp);
  if (record && now < record.resetAt && record.count >= MAX_FAILED_ATTEMPTS) {
    throw new Error('Terlalu banyak percobaan kata sandi gagal. Coba lagi dalam beberapa menit.');
  }
  if (record && now >= record.resetAt) {
    loginAttempts.delete(clientIp);
  }

  const username = usernameRaw.trim().toLowerCase();
  const envPass = getEnvPasscode();
  let valid = false;
  let resolvedUsername = username || 'admin';

  if (envPass) {
    if (username === 'admin' && verifyConstantTimeString(passwordRaw, envPass)) {
      valid = true;
      resolvedUsername = 'admin';
    }
  } else {
    const claimed = await readClaimedCredential();
    if (!claimed) {
      throw new Error('Akun administrator belum diatur.');
    }
    if (username === claimed.username && (await verifyPasswordScrypt(passwordRaw, claimed.passwordHash))) {
      valid = true;
      resolvedUsername = claimed.username;
    }
  }

  if (!valid) {
    pruneLoginAttempts(now);
    const prev = loginAttempts.get(clientIp);
    if (!prev || now >= prev.resetAt) {
      loginAttempts.set(clientIp, { count: 1, resetAt: now + LOCK_WINDOW_MS });
    } else {
      loginAttempts.set(clientIp, { count: prev.count + 1, resetAt: prev.resetAt });
    }
    throw new Error('Username atau kata sandi salah.');
  }

  loginAttempts.delete(clientIp);
  return resolvedUsername;
}

export async function verifyUserPassword(
  clientIp: string,
  usernameRaw: string,
  passwordRaw: string
): Promise<void> {
  if (!passwordRaw) {
    throw new Error('Kata sandi wajib diisi.');
  }
  await verifyUserCredential(clientIp, usernameRaw, passwordRaw);
}

export async function authenticateUser(
  clientIp: string,
  usernameRaw: string,
  passwordRaw: string,
  rememberMe = false
): Promise<{ token: string; username: string }> {
  const resolvedUsername = await verifyUserCredential(clientIp, usernameRaw, passwordRaw);
  const token = issueSessionToken(resolvedUsername, rememberMe);
  return { token, username: resolvedUsername };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sesi tidak valid atau belum login' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Token sesi kedaluwarsa atau tidak sah' });
    return;
  }
  req.authUser = { username: payload.sub, jti: payload.jti };
  next();
}
