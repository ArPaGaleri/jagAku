import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';

// Exactly one reference to self.__WB_MANIFEST is required by workbox-build injectManifest
declare const self: any;

self.skipWaiting();
clientsClaim();

try {
  cleanupOutdatedCaches();
  precacheAndRoute(self.__WB_MANIFEST);
} catch (err) {
  console.warn('[jagaku-sw] Precache bypass (mode dev):', err);
}

// Runtime caching: Google Fonts stylesheets & webfonts
registerRoute(
  ({ url }) => url.origin === 'https://fonts.googleapis.com',
  new CacheFirst({
    cacheName: 'google-fonts-stylesheets',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

registerRoute(
  ({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'google-fonts-webfonts',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 }),
    ],
  })
);

// Offline navigation fallback to index.html for SPA (excluding /api routes)
try {
  const handler = createHandlerBoundToURL('/index.html');
  const navigationRoute = new NavigationRoute(handler, {
    denylist: [/^\/api\//],
  });
  registerRoute(navigationRoute);
} catch {
  // Safe in development mode when index.html is dynamically served by Vite
}

interface PushDataPayload {
  title?: string;
  body?: string;
  tag?: string;
  url?: string;
  severity?: 'warning' | 'critical' | 'resolved' | 'info';
  timestamp?: string;
  nodeName?: string;
  nodeId?: string;
  monitorId?: string;
  metric?: string;
}

// 1. PWA Push Event Listener — receives Web Push notifications in background / closed state
self.addEventListener('push', (event: any) => {
  let data: PushDataPayload = {};
  if (event.data) {
    try {
      data = event.data.json() as PushDataPayload;
    } catch {
      data = {
        title: 'jagAku Monitoring',
        body: event.data.text(),
      };
    }
  }

  const title = data.title || 'Peringatan Server — jagAku';
  const body = data.body || 'Pemberitahuan status sistem server jagAku.';
  const tag = data.tag || `jagaku-alert-${Date.now()}`;
  const icon = '/icons/icon-192.png';
  const badge = '/icons/icon-192.png';

  const notificationOptions: any = {
    body,
    icon,
    badge,
    tag,
    renotify: false,
    requireInteraction: data.severity === 'critical',
    data: {
      url: data.url || '/?open=alerts',
      timestamp: data.timestamp || new Date().toISOString(),
      nodeName: data.nodeName,
      nodeId: data.nodeId,
      monitorId: data.monitorId,
      metric: data.metric,
    },
  };

  event.waitUntil(self.registration.showNotification(title, notificationOptions));
});

// 2. Notification Click Listener — brings PWA window to front & opens target server/domain/alerts view
self.addEventListener('notificationclick', (event: any) => {
  event.notification.close();
  const targetUrl = (event.notification.data?.url as string) || '/?open=alerts';

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        if ('focus' in client) {
          await client.focus();
          try {
            client.postMessage({
              type: 'JAGAKU_OPEN_NOTIFICATION',
              url: targetUrl,
              data: event.notification.data,
            });
          } catch {
            // ignore message posting errors
          }
          return;
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});

// 3. Skip Waiting message handling from PWA updater
self.addEventListener('message', (event: any) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});
