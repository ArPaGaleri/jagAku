import type { PwaPushStatusDTO } from '../types/system';

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getPushPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Perangkat Web';
  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isMac = /Macintosh|Mac OS X/i.test(ua);
  const isLinux = /Linux/i.test(ua);

  let os = 'Desktop';
  if (isAndroid) os = 'Android';
  else if (isIOS) os = 'iOS / Safari';
  else if (isWindows) os = 'Windows';
  else if (isMac) os = 'macOS';
  else if (isLinux) os = 'Linux';

  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      // @ts-expect-error iOS Safari standalone check
      navigator.standalone === true);

  return `${os} ${isStandalone ? '(PWA Mandiri)' : '(Browser)'}`;
}

/**
 * Show a notification safely across Android PWA, iOS PWA, and desktop browsers.
 * Android throws "Illegal constructor" on `new Notification(...)`, so this uses
 * `ServiceWorkerRegistration.showNotification()` whenever available.
 */
export async function showLocalPwaNotification(
  title: string,
  options: NotificationOptions = {}
): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  const defaultOptions: any = {
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    renotify: false,
    ...options,
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(title, defaultOptions);
        return true;
      }
    }
  } catch {
    // fallback to new Notification
  }

  try {
    new Notification(title, defaultOptions);
    return true;
  } catch {
    return false;
  }
}

export async function fetchPwaPushStatus(
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): Promise<PwaPushStatusDTO | null> {
  try {
    const res = await authFetch('/api/alerts/push/status');
    if (!res.ok) return null;
    return (await res.json()) as PwaPushStatusDTO;
  } catch {
    return null;
  }
}

function keysMatch(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  const viewA = new Uint8Array(a);
  for (let i = 0; i < viewA.length; i += 1) {
    if (viewA[i] !== b[i]) return false;
  }
  return true;
}

function formatPushSubscribeError(err: unknown): string {
  const e = err as { name?: string; message?: string };
  const raw = e?.message || 'Gagal mengaktifkan notifikasi push.';
  const lower = raw.toLowerCase();

  if (lower.includes('push service error') || (e?.name === 'AbortError' && lower.includes('registration failed'))) {
    return (
      `${raw}. Di Android, error ini berasal dari layanan Push browser (FCM / Google Play Services), bukan dari server jagAku. ` +
      'Coba cek: (1) Jika memakai Brave, aktifkan "Use Google services for push messaging" di Settings > Privacy and security. ' +
      '(2) Pastikan memakai Chrome/Edge/Samsung Internet terbaru (bukan mode Incognito atau browser dalam aplikasi seperti Telegram/WA). ' +
      '(3) Pastikan Google Play Services aktif dan koneksi ke FCM tidak terblokir VPN, Private DNS, atau AdBlock. ' +
      '(4) Nonaktifkan optimasi baterai untuk browser lalu coba hapus & install ulang PWA.'
    );
  }

  if (lower.includes('not allowed') || e?.name === 'NotAllowedError') {
    return 'Izin notifikasi diblokir oleh browser atau pengaturan sistem Android. Aktifkan izin notifikasi untuk situs ini di Pengaturan Browser.';
  }

  return raw;
}

export async function subscribeToPwaPush(
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): Promise<{ ok: boolean; status?: PwaPushStatusDTO; error?: string }> {
  if (!isPushSupported()) {
    return {
      ok: false,
      error:
        'Browser atau perangkat ini belum mendukung Web Push API (di iOS, pastikan gunakan opsi "Add to Home Screen" di Safari iOS 16.4+).',
    };
  }

  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return {
      ok: false,
      error: 'Web Push wajib diakses melalui HTTPS yang valid (bukan HTTP biasa).',
    };
  }

  let perm = Notification.permission;
  if (perm === 'default') {
    perm = await Notification.requestPermission();
  }
  if (perm !== 'granted') {
    return {
      ok: false,
      error: 'Izin notifikasi ditolak oleh pengguna atau sistem perangkat.',
    };
  }

  try {
    const statusData = await fetchPwaPushStatus(authFetch);
    if (!statusData || !statusData.publicKey) {
      return { ok: false, error: 'Gagal mengambil kunci VAPID server.' };
    }

    const applicationServerKey = urlBase64ToUint8Array(statusData.publicKey.trim());
    if (applicationServerKey.byteLength !== 65 || applicationServerKey[0] !== 4) {
      return {
        ok: false,
        error: 'Kunci VAPID publik server tidak valid (harus 65 byte P-256 uncompressed).',
      };
    }

    const reg = await navigator.serviceWorker.ready;
    if (!reg.pushManager) {
      return {
        ok: false,
        error: 'Service Worker aktif tetapi PushManager tidak tersedia di browser ini.',
      };
    }

    let subscription = await reg.pushManager.getSubscription();

    // If an old subscription exists with a different VAPID key, remove it before re-subscribing
    if (subscription && !keysMatch(subscription.options?.applicationServerKey, applicationServerKey)) {
      try {
        await subscription.unsubscribe();
      } catch {
        // continue and try fresh subscribe
      }
      subscription = null;
    }

    if (!subscription) {
      const keyBuffer = applicationServerKey.buffer.slice(
        applicationServerKey.byteOffset,
        applicationServerKey.byteOffset + applicationServerKey.byteLength
      ) as ArrayBuffer;

      try {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBuffer,
        });
      } catch (firstErr) {
        const msg = ((firstErr as Error)?.message || '').toLowerCase();
        // Retry once after a short delay for transient Android FCM registration glitches
        if (msg.includes('push service error')) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          subscription = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: keyBuffer,
          });
        } else {
          throw firstErr;
        }
      }
    }

    const subJson = subscription.toJSON();
    const deviceLabel = getDeviceLabel();

    const saveRes = await authFetch('/api/alerts/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: {
          endpoint: subJson.endpoint,
          keys: subJson.keys,
        },
        deviceLabel,
      }),
    });

    if (!saveRes.ok) {
      const errBody = (await saveRes.json()) as { error?: string };
      return { ok: false, error: errBody.error ?? 'Gagal mendaftarkan langganan push ke server.' };
    }

    const updated = (await saveRes.json()) as PwaPushStatusDTO;
    try {
      localStorage.setItem('jagaku_pwa_push_enabled', '1');
      localStorage.setItem('jagaku_browser_notif', '1');
    } catch {
      // ignore
    }
    return { ok: true, status: updated };
  } catch (err) {
    return {
      ok: false,
      error: formatPushSubscribeError(err),
    };
  }
}

export async function unsubscribeFromPwaPush(
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): Promise<{ ok: boolean; status?: PwaPushStatusDTO; error?: string }> {
  try {
    let endpoint: string | undefined;
    if (isPushSupported()) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        endpoint = sub.endpoint;
        await sub.unsubscribe();
      }
    }

    const res = await authFetch('/api/alerts/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });

    const updated = res.ok ? ((await res.json()) as PwaPushStatusDTO) : undefined;
    try {
      localStorage.setItem('jagaku_pwa_push_enabled', '0');
    } catch {
      // ignore
    }
    return { ok: true, status: updated };
  } catch (err) {
    return {
      ok: false,
      error: (err as Error).message || 'Gagal menonaktifkan notifikasi push.',
    };
  }
}
