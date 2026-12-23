export const DEFAULT_TIMEZONE = 'Asia/Jakarta';

export const TIMEZONE_OPTIONS: { value: string; label: string }[] = [
  { value: 'Asia/Jakarta', label: 'WIB — Asia/Jakarta (UTC+7)' },
  { value: 'Asia/Makassar', label: 'WITA — Asia/Makassar (UTC+8)' },
  { value: 'Asia/Jayapura', label: 'WIT — Asia/Jayapura (UTC+9)' },
  { value: 'Asia/Singapore', label: 'SGT — Asia/Singapore (UTC+8)' },
  { value: 'Asia/Kuala_Lumpur', label: 'MYT — Asia/Kuala Lumpur (UTC+8)' },
  { value: 'Asia/Bangkok', label: 'ICT — Asia/Bangkok (UTC+7)' },
  { value: 'Asia/Tokyo', label: 'JST — Asia/Tokyo (UTC+9)' },
  { value: 'Asia/Seoul', label: 'KST — Asia/Seoul (UTC+9)' },
  { value: 'UTC', label: 'UTC — Coordinated Universal Time (UTC+0)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'America/New_York', label: 'America/New_York (EST/EDT)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PST/PDT)' },
];

const STORAGE_KEY = 'jagaku_timezone';
let activeTimeZone = (() => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && isValidTimeZone(saved)) return saved;
  } catch {
    // ignore storage failures
  }
  return DEFAULT_TIMEZONE;
})();

export function isValidTimeZone(tz: string): boolean {
  const clean = tz.trim();
  if (!clean) return false;
  try {
    new Intl.DateTimeFormat('id-ID', { timeZone: clean });
    return true;
  } catch {
    return false;
  }
}

export function getConfiguredTimeZone(): string {
  return activeTimeZone;
}

export function setConfiguredTimeZone(tz?: string | null): void {
  if (!tz || !isValidTimeZone(tz)) return;
  const clean = tz.trim();
  activeTimeZone = clean;
  try {
    localStorage.setItem(STORAGE_KEY, clean);
  } catch {
    // ignore
  }
}

export function formatTimeInTz(
  value: string | number | Date,
  timeZone?: string,
  withSeconds = true
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const tz = timeZone && isValidTimeZone(timeZone) ? timeZone : activeTimeZone;
  try {
    return date.toLocaleTimeString('id-ID', {
      timeZone: tz,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
    });
  } catch {
    return date.toLocaleTimeString('id-ID', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
    });
  }
}

export function formatDateTimeInTz(
  value: string | number | Date,
  timeZone?: string,
  options?: { includeYear?: boolean; includeZoneName?: boolean }
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const tz = timeZone && isValidTimeZone(timeZone) ? timeZone : activeTimeZone;
  const fmtOpts: Intl.DateTimeFormatOptions = {
    timeZone: tz,
    hour12: false,
    day: '2-digit',
    month: 'short',
    ...(options?.includeYear ? { year: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    ...(options?.includeZoneName ? { timeZoneName: 'short' } : {}),
  };
  try {
    return date.toLocaleString('id-ID', fmtOpts);
  } catch {
    const { timeZone: _omit, ...fallback } = fmtOpts;
    return date.toLocaleString('id-ID', fallback);
  }
}

export function formatDateInTz(value: string | number | Date, timeZone?: string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const tz = timeZone && isValidTimeZone(timeZone) ? timeZone : activeTimeZone;
  try {
    return date.toLocaleDateString('id-ID', {
      timeZone: tz,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return date.toLocaleDateString('id-ID');
  }
}
