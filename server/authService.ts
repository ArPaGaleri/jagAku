import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');

const rawSessionSecret = (process.env.JAGAKU_SESSION_SECRET || '').trim();
const SESSION_SECRET =
  rawSessionSecret.length >= 16
    ? rawSessionSecret
    : crypto.randomBytes(32).toString('hex');

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const revokedTokens = new Set<string>();

interface StoredAdminCredential {
  username: string;
  passwordHash: string;
  createdAt: string;
}

interface SessionPayload {
  sub: string;
  jti: string;
  scope?: 'session' | 'terminal' | 'totp_challenge';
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

export function issueSessionToken(username: string): string {
  const now = Date.now();
  const payload: SessionPayload = {
    sub: username,
    jti: crypto.randomBytes(16).toString('hex'),
    scope: 'session',
    iat: now,
    exp: now + TOKEN_TTL_MS,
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

export function issueTotpChallengeToken(username: string): string {
  const now = Date.now();
  const payload: SessionPayload = {
    sub: username,
    jti: crypto.randomBytes(16).toString('hex'),
    scope: 'totp_challenge',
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

export function revokeSessionToken(jti: string): void {
  revokedTokens.add(jti);
}

export function revokeRawToken(token: string): void {
  const payload = verifySignedPayload(token);
  if (payload?.jti) {
    revokedTokens.add(payload.jti);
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
  passwordRaw: string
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

  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.writeFile(AUTH_FILE, JSON.stringify(record, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Akun administrator sudah diklaim.');
    }
    throw err;
  }

  const token = issueSessionToken(username);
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
  passwordRaw: string
): Promise<{ token: string; username: string }> {
  const resolvedUsername = await verifyUserCredential(clientIp, usernameRaw, passwordRaw);
  const token = issueSessionToken(resolvedUsername);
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
