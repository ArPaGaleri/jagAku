import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import QRCode from 'qrcode';
import type { TotpStatusDTO } from '../src/types/system.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TOTP_FILE = path.join(DATA_DIR, 'totp.json');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW_STEPS = 1; // ±30s tolerance
const RECOVERY_CODE_COUNT = 8;

interface StoredTotpRecord {
  enabled: boolean;
  secret?: string;
  pendingSecret?: string;
  pendingCreatedAt?: string;
  recoveryCodeHashes: string[];
  enabledAt?: string;
  lastUsedCounter?: number;
}

type StoredTotpFile = Record<string, StoredTotpRecord>;

let writeChain: Promise<unknown> = Promise.resolve();

function withTotpLock<T>(task: () => Promise<T>): Promise<T> {
  const next = writeChain.then(task, task);
  writeChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function normalizeUserKey(username: string): string {
  return username.trim().toLowerCase() || 'admin';
}

async function readTotpStore(): Promise<StoredTotpFile> {
  try {
    const raw = await fs.readFile(TOTP_FILE, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as StoredTotpFile;
    }
  } catch {
    // file does not exist yet
  }
  return {};
}

async function writeTotpStore(store: StoredTotpFile): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(TOTP_FILE, JSON.stringify(store, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function computeTotpAtCounter(secretBase32: string, counter: number): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binary % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, '0');
}

function verifyTotpCode(
  secretBase32: string,
  codeInput: string,
  lastUsedCounter?: number
): { valid: boolean; matchedCounter?: number } {
  const cleaned = codeInput.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) {
    return { valid: false };
  }
  const currentCounter = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS);
  for (let delta = -TOTP_WINDOW_STEPS; delta <= TOTP_WINDOW_STEPS; delta++) {
    const counter = currentCounter + delta;
    if (typeof lastUsedCounter === 'number' && counter <= lastUsedCounter) {
      continue;
    }
    const expected = computeTotpAtCounter(secretBase32, counter);
    const a = Buffer.from(cleaned, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { valid: true, matchedCounter: counter };
    }
  }
  return { valid: false };
}

function hashRecoveryCode(code: string): Promise<string> {
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(12).toString('hex');
    crypto.scrypt(normalized, salt, 32, (err, derived) => {
      if (err) return reject(err);
      resolve(`${salt}:${derived.toString('hex')}`);
    });
  });
}

function verifyRecoveryCodeHash(code: string, stored: string): Promise<boolean> {
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length < 6) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const [salt, hashHex] = stored.split(':');
    if (!salt || !hashHex) {
      resolve(false);
      return;
    }
    const storedBuf = Buffer.from(hashHex, 'hex');
    crypto.scrypt(normalized, salt, 32, (err, derived) => {
      if (err) return reject(err);
      if (derived.length !== storedBuf.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derived, storedBuf));
    });
  });
}

async function generateRecoveryCodes(): Promise<{ plain: string[]; hashes: string[] }> {
  const plain: string[] = [];
  const hashes: string[] = [];
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plain.push(formatted);
    hashes.push(await hashRecoveryCode(formatted));
  }
  return { plain, hashes };
}

export async function isTotpEnabled(username: string): Promise<boolean> {
  const store = await readTotpStore();
  const rec = store[normalizeUserKey(username)];
  return Boolean(rec?.enabled && rec?.secret);
}

export async function getTotpStatus(username: string): Promise<TotpStatusDTO> {
  const store = await readTotpStore();
  const rec = store[normalizeUserKey(username)];
  const enabled = Boolean(rec?.enabled && rec?.secret);
  return {
    enabled,
    enabledAt: enabled ? rec?.enabledAt : undefined,
    remainingRecoveryCodes: enabled ? (rec?.recoveryCodeHashes?.length ?? 0) : 0,
    hasPendingSetup: Boolean(rec?.pendingSecret),
  };
}

export async function startTotpSetup(
  username: string
): Promise<{ secret: string; otpauthUri: string; qrDataUrl: string }> {
  return withTotpLock(async () => {
    const key = normalizeUserKey(username);
    const store = await readTotpStore();
    const secretBytes = crypto.randomBytes(20);
    const secret = base32Encode(secretBytes);
    const issuer = 'jagAku';
    const label = `${issuer}:${key}`;
    const otpauthUri = `otpauth://totp/${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(
      issuer
    )}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;

    const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
      width: 220,
      margin: 2,
      color: {
        dark: '#111827',
        light: '#FFFFFF',
      },
    });

    const existing = store[key];
    store[key] = {
      enabled: Boolean(existing?.enabled && existing?.secret),
      secret: existing?.secret,
      enabledAt: existing?.enabledAt,
      lastUsedCounter: existing?.lastUsedCounter,
      recoveryCodeHashes: existing?.recoveryCodeHashes ?? [],
      pendingSecret: secret,
      pendingCreatedAt: new Date().toISOString(),
    };
    await writeTotpStore(store);

    return { secret, otpauthUri, qrDataUrl };
  });
}

export async function enableTotpSetup(
  username: string,
  code: string
): Promise<{ recoveryCodes: string[] }> {
  return withTotpLock(async () => {
    const key = normalizeUserKey(username);
    const store = await readTotpStore();
    const rec = store[key];
    if (!rec?.pendingSecret) {
      throw new Error('Setup 2FA belum dimulai. Klik "Mulai Setup 2FA" terlebih dahulu.');
    }

    const check = verifyTotpCode(rec.pendingSecret, code);
    if (!check.valid) {
      throw new Error('Kode 6 digit authenticator tidak valid atau sudah kedaluwarsa.');
    }

    const { plain, hashes } = await generateRecoveryCodes();
    store[key] = {
      enabled: true,
      secret: rec.pendingSecret,
      recoveryCodeHashes: hashes,
      enabledAt: new Date().toISOString(),
      lastUsedCounter: check.matchedCounter,
    };
    await writeTotpStore(store);

    return { recoveryCodes: plain };
  });
}

export async function verifyTotpOrRecoveryCode(
  username: string,
  code: string
): Promise<{ valid: boolean; usedRecoveryCode: boolean; remainingRecoveryCodes: number }> {
  return withTotpLock(async () => {
    const key = normalizeUserKey(username);
    const store = await readTotpStore();
    const rec = store[key];
    if (!rec?.enabled || !rec?.secret) {
      return { valid: false, usedRecoveryCode: false, remainingRecoveryCodes: 0 };
    }

    const trimmed = code.trim();
    const totpRes = verifyTotpCode(rec.secret, trimmed, rec.lastUsedCounter);
    if (totpRes.valid) {
      rec.lastUsedCounter = totpRes.matchedCounter;
      store[key] = rec;
      await writeTotpStore(store);
      return {
        valid: true,
        usedRecoveryCode: false,
        remainingRecoveryCodes: rec.recoveryCodeHashes?.length ?? 0,
      };
    }

    const hashes = rec.recoveryCodeHashes ?? [];
    for (let i = 0; i < hashes.length; i++) {
      if (await verifyRecoveryCodeHash(trimmed, hashes[i])) {
        const nextHashes = hashes.filter((_, idx) => idx !== i);
        rec.recoveryCodeHashes = nextHashes;
        store[key] = rec;
        await writeTotpStore(store);
        return {
          valid: true,
          usedRecoveryCode: true,
          remainingRecoveryCodes: nextHashes.length,
        };
      }
    }

    return {
      valid: false,
      usedRecoveryCode: false,
      remainingRecoveryCodes: hashes.length,
    };
  });
}

export async function disableTotp(username: string, code: string): Promise<void> {
  const verifyRes = await verifyTotpOrRecoveryCode(username, code);
  if (!verifyRes.valid) {
    throw new Error('Kode authenticator atau kode pemulihan tidak valid.');
  }
  await withTotpLock(async () => {
    const key = normalizeUserKey(username);
    const store = await readTotpStore();
    delete store[key];
    await writeTotpStore(store);
  });
}

export async function regenerateTotpRecoveryCodes(
  username: string,
  code: string
): Promise<{ recoveryCodes: string[] }> {
  const verifyRes = await verifyTotpOrRecoveryCode(username, code);
  if (!verifyRes.valid) {
    throw new Error('Kode authenticator tidak valid.');
  }
  return withTotpLock(async () => {
    const key = normalizeUserKey(username);
    const store = await readTotpStore();
    const rec = store[key];
    if (!rec?.enabled || !rec?.secret) {
      throw new Error('2FA belum aktif untuk akun ini.');
    }
    const { plain, hashes } = await generateRecoveryCodes();
    rec.recoveryCodeHashes = hashes;
    store[key] = rec;
    await writeTotpStore(store);
    return { recoveryCodes: plain };
  });
}
