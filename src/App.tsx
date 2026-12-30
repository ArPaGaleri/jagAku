import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ShieldAlert, Terminal, X } from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { OfflineIndicator } from './components/PWAControls';
import { Sidebar } from './components/Sidebar';
import { TopBar, type NavTab } from './components/TopBar';
import { OverviewView } from './components/OverviewView';
import { DockerView } from './components/DockerView';
import { FileManagerView } from './components/FileManagerView';
import { AppStoreView } from './components/AppStoreView';
import { MonitorView, type MonitorSubTab } from './components/MonitorView';
import { TotpSettingsModal } from './components/TotpSettingsModal';
import { formatTimeInTz, setConfiguredTimeZone } from './utils/time';
import { formatAlertNotificationTitle, resolveAlertDeepLink } from './utils/format';
import {
  isPushSupported,
  showLocalPwaNotification,
  subscribeToPwaPush,
  unsubscribeFromPwaPush,
} from './utils/pwaPush';
import {
  getSoundEnabled,
  setSoundEnabled,
  playAlertSound,
  vibrateDevice,
  flashTabTitle,
  type AlertSoundKind,
} from './utils/audioAlert';
import { useI18n } from './i18n';
import type {
  AlertEvent,
  ContainerItem,
  CreateContainerPayload,
  EnvVariable,
  PortMapping,
  ServerNodeSummary,
  SystemMetrics,
  TelegramAlertConfigDTO,
  TelemetryPoint,
  TelemetryRange,
  UptimeMonitorSummary,
  VolumeMapping,
} from './types/system';

export default function App() {
  const { pick } = useI18n();
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    try {
      const saved = localStorage.getItem('jagaku_active_tab') as NavTab;
      if (saved && ['overview', 'docker', 'files', 'monitor', 'appstore'].includes(saved)) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'overview';
  });
  const [fileInitialPath, setFileInitialPath] = useState<string>('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showTotpModal, setShowTotpModal] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem('jagaku_active_tab', activeTab);
    } catch {
      // ignore
    }
  }, [activeTab]);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('jagaku-theme');
      return saved === 'dark';
    } catch {
      return false;
    }
  });

  const [authToken, setAuthToken] = useState<string | null>(() => {
    try {
      const local = localStorage.getItem('jagaku_token');
      if (local) return local;
      return sessionStorage.getItem('jagaku_token');
    } catch {
      return null;
    }
  });
  const [authUsername, setAuthUsername] = useState<string>('admin');
  const [authInitialized, setAuthInitialized] = useState<boolean | null>(null);
  const [envConfigured, setEnvConfigured] = useState<boolean>(false);

  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [history, setHistory] = useState<TelemetryPoint[]>([]);
  const [containers, setContainers] = useState<ContainerItem[]>([]);
  const [dockerMode, setDockerMode] = useState<'socket' | 'local'>('local');
  const [selectedContainer, setSelectedContainer] = useState<ContainerItem | null>(null);
  const [showDeployModal, setShowDeployModal] = useState(false);
  const [addServerTrigger, setAddServerTrigger] = useState(0);

  const [clusterNodes, setClusterNodes] = useState<ServerNodeSummary[]>([]);
  const [uptimeMonitors, setUptimeMonitors] = useState<UptimeMonitorSummary[]>([]);
  const [alertConfig, setAlertConfig] = useState<TelegramAlertConfigDTO | null>(null);
  const [alertHistory, setAlertHistory] = useState<AlertEvent[]>([]);
  const [openIncidentsCount, setOpenIncidentsCount] = useState<number>(0);
  const [defenseBadges, setDefenseBadges] = useState<{
    activeSessions: number;
    activeSockets: number;
    watchedProcesses: number;
  }>({ activeSessions: 0, activeSockets: 0, watchedProcesses: 0 });
  const [liveToasts, setLiveToasts] = useState<AlertEvent[]>([]);
  const [lastSeenAlertId, setLastSeenAlertId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('jagaku_last_seen_alert_id');
    } catch {
      return null;
    }
  });
  const [browserNotifEnabled, setBrowserNotifEnabled] = useState<boolean>(() => {
    try {
      return (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        localStorage.getItem('jagaku_browser_notif') === '1'
      );
    } catch {
      return false;
    }
  });
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(() => getSoundEnabled());

  const handleToggleSound = useCallback(() => {
    setSoundEnabledState((prev) => {
      const next = !prev;
      setSoundEnabled(next);
      if (next) {
        playAlertSound('warning');
      }
      return next;
    });
  }, []);

  const handleTestSound = useCallback((kind: AlertSoundKind = 'warning') => {
    playAlertSound(kind);
    vibrateDevice(kind);
  }, []);

  const alertBaselineInitRef = useRef(false);
  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const pollInFlightRef = useRef(false);
  const pollTickRef = useRef(0);
  const rateLimitedUntilRef = useRef(0);
  const [monitorSubTab, setMonitorSubTab] = useState<MonitorSubTab>(() => {
    try {
      const saved = localStorage.getItem('jagaku_monitor_subtab');
      if (saved === 'configs') return 'nginx';
      if (
        saved &&
        [
          'cluster',
          'docker',
          'telemetry',
          'terminal',
          'uptime',
          'nginx',
          'pm2',
          'incidents',
          'auth-audit',
          'network-ports',
          'process-db',
          'alerts',
        ].includes(saved)
      ) {
        return saved as MonitorSubTab;
      }
    } catch {
      // ignore
    }
    return 'cluster';
  });
  const [telemetryRange, setTelemetryRange] = useState<TelemetryRange>('5m');
  const [focusNodeId, setFocusNodeId] = useState<string>('');
  const [focusMonitorId, setFocusMonitorId] = useState<string>('');
  const [focusTrigger, setFocusTrigger] = useState<number>(0);

  useEffect(() => {
    try {
      localStorage.setItem('jagaku_monitor_subtab', monitorSubTab);
    } catch {
      // ignore
    }
  }, [monitorSubTab]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('jagaku-theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage failure
    }
  }, [darkMode]);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      if (res.ok) {
        const data = (await res.json()) as {
          initialized: boolean;
          envConfigured: boolean;
        };
        setAuthInitialized(data.initialized);
        setEnvConfigured(data.envConfigured);
      }
    } catch {
      setAuthInitialized(true);
    }
  }, []);

  useEffect(() => {
    void checkAuthStatus();
  }, [checkAuthStatus]);

  const authFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers);
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401) {
        setAuthToken(null);
        void checkAuthStatus();
      }
      return res;
    },
    [authToken, checkAuthStatus]
  );

  const pollData = useCallback(
    async (forceFull: boolean) => {
      if (!authToken) return;
      if (pollInFlightRef.current) return;
      if (!forceFull && Date.now() < rateLimitedUntilRef.current) return;
      pollInFlightRef.current = true;
      try {
        const tick = pollTickRef.current;
        pollTickRef.current = tick + 1;
        const includeSecondary = forceFull || tick % 3 === 0;

        const [mRes, hRes, cRes, dRes, aRes, uRes, iRes, bRes] = await Promise.all([
          authFetch('/api/system/metrics'),
          authFetch(`/api/system/history?range=${telemetryRange}`),
          authFetch(`/api/cluster/nodes?range=${telemetryRange}`),
          includeSecondary ? authFetch('/api/docker/containers') : Promise.resolve(null),
          includeSecondary ? authFetch('/api/alerts/config') : Promise.resolve(null),
          includeSecondary ? authFetch('/api/uptime/monitors') : Promise.resolve(null),
          includeSecondary ? authFetch('/api/incidents?limit=1') : Promise.resolve(null),
          includeSecondary ? authFetch('/api/cluster/defense-badges') : Promise.resolve(null),
        ]);

        const anyRateLimited = [mRes, hRes, cRes, dRes, aRes, uRes, iRes, bRes].some(
          (r) => r && r.status === 429
        );
        if (anyRateLimited) {
          rateLimitedUntilRef.current = Date.now() + 30_000;
          return;
        }

      if (mRes.ok) {
        const mData = (await mRes.json()) as SystemMetrics;
        setMetrics(mData);
      }
      if (hRes.ok) {
        const hData = (await hRes.json()) as { points: TelemetryPoint[] };
        setHistory(hData.points);
      }
      if (dRes && dRes.ok) {
        const dData = (await dRes.json()) as {
          mode: 'socket' | 'local';
          containers: ContainerItem[];
        };
        setDockerMode(dData.mode);
        setContainers(dData.containers);
        setSelectedContainer((prev) =>
          prev ? dData.containers.find((c) => c.id === prev.id) ?? null : null
        );
      }
      if (cRes.ok) {
        const cData = (await cRes.json()) as { nodes: ServerNodeSummary[] };
        setClusterNodes(cData.nodes);
      }
      if (aRes && aRes.ok) {
        const aData = (await aRes.json()) as {
          config: TelegramAlertConfigDTO;
          history: AlertEvent[];
        };
        setAlertConfig(aData.config);
        setConfiguredTimeZone(aData.config?.timezone);
        setAlertHistory(aData.history);

        if (!alertBaselineInitRef.current) {
          alertBaselineInitRef.current = true;
          for (const ev of aData.history) {
            seenAlertIdsRef.current.add(ev.id);
          }
          if (!lastSeenAlertId && aData.history.length > 0) {
            const topId = aData.history[0].id;
            setLastSeenAlertId(topId);
            try {
              localStorage.setItem('jagaku_last_seen_alert_id', topId);
            } catch {
              // ignore
            }
          }
        } else {
          const freshEvents: AlertEvent[] = [];
          for (const ev of aData.history) {
            if (!seenAlertIdsRef.current.has(ev.id)) {
              seenAlertIdsRef.current.add(ev.id);
              freshEvents.push(ev);
            }
          }
          if (freshEvents.length > 0) {
            setLiveToasts((prev) => [...freshEvents, ...prev].slice(0, 3));

            // 1. Web Audio synthesizer sound & mobile vibration (100% in-browser, zero 3rd party!)
            const topSeverity: AlertSoundKind = freshEvents.some((e) => e.severity === 'critical')
              ? 'critical'
              : freshEvents.some((e) => e.metric === 'login')
              ? 'login'
              : freshEvents.some((e) => e.metric === 'recovery')
              ? 'resolved'
              : 'warning';
            playAlertSound(topSeverity);
            vibrateDevice(topSeverity);

            // 2. Flash tab title when window is backgrounded
            if (typeof document !== 'undefined' && document.hidden) {
              const topEv = freshEvents[0];
              flashTabTitle(`${topEv.nodeName}: ${topEv.message}`);
            }

            for (const ev of freshEvents) {
              setTimeout(() => {
                setLiveToasts((curr) => curr.filter((t) => t.id !== ev.id));
              }, 9000);
              if (
                browserNotifEnabled &&
                typeof window !== 'undefined' &&
                'Notification' in window &&
                Notification.permission === 'granted'
              ) {
                const title = formatAlertNotificationTitle(ev);
                const deepTarget = resolveAlertDeepLink(ev);
                void showLocalPwaNotification(title, {
                  body: ev.message,
                  tag: `jagaku-alert-${ev.id}`,
                  data: {
                    url: deepTarget.url,
                    nodeId: deepTarget.nodeId,
                    monitorId: deepTarget.monitorId,
                    metric: ev.metric,
                  },
                });
              }
            }
          }
        }
      }
      if (uRes && uRes.ok) {
        const uData = (await uRes.json()) as { monitors: UptimeMonitorSummary[] };
        setUptimeMonitors(uData.monitors);
      }
      if (iRes && iRes.ok) {
        const iData = (await iRes.json()) as { counts?: { open?: number } };
        if (typeof iData.counts?.open === 'number') {
          setOpenIncidentsCount(iData.counts.open);
        }
      }
      if (bRes && bRes.ok) {
        const bData = (await bRes.json()) as {
          activeSessions?: number;
          activeSockets?: number;
          watchedProcesses?: number;
        };
        setDefenseBadges({
          activeSessions: bData.activeSessions ?? 0,
          activeSockets: bData.activeSockets ?? 0,
          watchedProcesses: bData.watchedProcesses ?? 0,
        });
      }
    } catch {
      // transient network retry on next poll
    } finally {
      pollInFlightRef.current = false;
    }
    },
    [authToken, authFetch, telemetryRange]
  );

  const fetchAllData = useCallback(async () => {
    await pollData(true);
  }, [pollData]);

  useEffect(() => {
    if (!authToken) return;
    void pollData(true);
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void pollData(false);
    }, 5000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void pollData(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [authToken, pollData]);

  const handleLogout = async () => {
    if (authToken) {
      try {
        await authFetch('/api/auth/logout', { method: 'POST' });
      } catch {
        // ignore network error on logout
      }
    }
    try {
      sessionStorage.removeItem('jagaku_token');
      localStorage.removeItem('jagaku_token');
    } catch {
      // ignore
    }
    setAuthToken(null);
    setMetrics(null);
    setHistory([]);
    setContainers([]);
    setClusterNodes([]);
    setUptimeMonitors([]);
    setAlertConfig(null);
    setAlertHistory([]);
    setOpenIncidentsCount(0);
    setDefenseBadges({ activeSessions: 0, activeSockets: 0, watchedProcesses: 0 });
    setLiveToasts([]);
    alertBaselineInitRef.current = false;
    seenAlertIdsRef.current.clear();
    setSelectedContainer(null);
    void checkAuthStatus();
  };

  const unreadCount = useMemo(() => {
    if (alertHistory.length === 0) return 0;
    if (!lastSeenAlertId) return 0;
    const idx = alertHistory.findIndex((ev) => ev.id === lastSeenAlertId);
    return idx === -1 ? Math.min(alertHistory.length, 9) : idx;
  }, [alertHistory, lastSeenAlertId]);

  const handleMarkAllRead = useCallback(() => {
    const topId = alertHistory[0]?.id ?? '';
    setLastSeenAlertId(topId);
    try {
      if (topId) {
        localStorage.setItem('jagaku_last_seen_alert_id', topId);
      } else {
        localStorage.removeItem('jagaku_last_seen_alert_id');
      }
    } catch {
      // ignore
    }
  }, [alertHistory]);

  const handleToggleBrowserNotif = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (browserNotifEnabled) {
      setBrowserNotifEnabled(false);
      try {
        localStorage.setItem('jagaku_browser_notif', '0');
        localStorage.setItem('jagaku_pwa_push_enabled', '0');
      } catch {
        // ignore
      }
      void unsubscribeFromPwaPush(authFetch);
      return;
    }

    const res = await subscribeToPwaPush(authFetch);
    if (res.ok) {
      setBrowserNotifEnabled(true);
      try {
        localStorage.setItem('jagaku_browser_notif', '1');
      } catch {
        // ignore
      }
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      // Keep local notification indicator off if push registration failed
      setBrowserNotifEnabled(false);
    }
  }, [browserNotifEnabled, authFetch]);

  const handleTestBrowserNotif = useCallback(async (): Promise<{
    ok: boolean;
    message?: string;
  }> => {
    try {
      const res = await authFetch('/api/alerts/push/test', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        event?: AlertEvent;
        error?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          message:
            data.error ||
            pick('Gagal mengirim tes notifikasi Web Push PWA.', 'Failed to send PWA Web Push test.'),
        };
      }
      const delivered = data.event?.pwaDeliveredCount ?? 0;
      void fetchAllData();
      return {
        ok: true,
        message:
          delivered > 0
            ? pick(
                `Tes Web Push terkirim ke ${delivered} perangkat PWA!`,
                `Web Push test sent to ${delivered} PWA device(s)!`
              )
            : pick('Tes Web Push berhasil diproses.', 'Web Push test processed.'),
      };
    } catch (err) {
      return {
        ok: false,
        message:
          (err as Error)?.message ||
          pick('Gagal mengirim tes notifikasi Web Push PWA.', 'Failed to send PWA Web Push test.'),
      };
    }
  }, [authFetch, fetchAllData, pick]);

  useEffect(() => {
    if (!authToken) return;
    if (
      isPushSupported() &&
      Notification.permission === 'granted' &&
      localStorage.getItem('jagaku_pwa_push_enabled') === '1'
    ) {
      setBrowserNotifEnabled(true);
      void subscribeToPwaPush(authFetch).then((res) => {
        if (!res.ok) {
          try {
            localStorage.setItem('jagaku_pwa_push_enabled', '0');
          } catch {
            // ignore
          }
        }
      });
    }
  }, [authToken, authFetch]);

  const navigateFromAlertUrl = useCallback(
    (
      rawUrl: string,
      payloadData?: { nodeId?: string; monitorId?: string; metric?: string }
    ) => {
      try {
        const parsed = new URL(rawUrl, window.location.origin);
        const open = parsed.searchParams.get('open');
        const nodeId = parsed.searchParams.get('nodeId') || payloadData?.nodeId || '';
        const monitorId = parsed.searchParams.get('monitorId') || payloadData?.monitorId || '';

        if (open === 'uptime') {
          setActiveTab('monitor');
          setMonitorSubTab('uptime');
          if (monitorId) {
            setFocusMonitorId(monitorId);
            setFocusTrigger((prev) => prev + 1);
          }
          return true;
        }
        if (open === 'telemetry') {
          setActiveTab('monitor');
          setMonitorSubTab('telemetry');
          if (nodeId) {
            setFocusNodeId(nodeId);
            setFocusTrigger((prev) => prev + 1);
          }
          return true;
        }
        if (open === 'network-ports') {
          setActiveTab('monitor');
          setMonitorSubTab('network-ports');
          return true;
        }
        if (open === 'process-db') {
          setActiveTab('monitor');
          setMonitorSubTab('process-db');
          return true;
        }
        if (open === 'alerts' || parsed.hash === '#alerts') {
          setActiveTab('monitor');
          setMonitorSubTab('alerts');
          return true;
        }
      } catch {
        // ignore invalid URL
      }
      return false;
    },
    []
  );

  const navigateFromAlertEvent = useCallback(
    (ev: AlertEvent) => {
      const target = resolveAlertDeepLink(ev);
      navigateFromAlertUrl(target.url, {
        nodeId: target.nodeId,
        monitorId: target.monitorId,
        metric: ev.metric,
      });
    },
    [navigateFromAlertUrl]
  );

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const matched = navigateFromAlertUrl(window.location.href);
      if (matched && window.location.search) {
        try {
          window.history.replaceState({}, '', window.location.pathname);
        } catch {
          // ignore history failure
        }
      }
    }

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const handleSwMessage = (e: MessageEvent) => {
        if (
          e.data &&
          (e.data.type === 'JAGAKU_OPEN_NOTIFICATION' || e.data.type === 'JAGAKU_OPEN_ALERTS')
        ) {
          const handled = navigateFromAlertUrl(e.data.url || '/?open=alerts', e.data.data);
          if (!handled) {
            setActiveTab('monitor');
            setMonitorSubTab('alerts');
          }
          handleMarkAllRead();
        }
      };
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      return () => {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      };
    }
  }, [handleMarkAllRead, navigateFromAlertUrl]);

  const handleNavigate = (tab: NavTab, folderPath?: string) => {
    if (tab === 'files' && folderPath !== undefined) {
      setFileInitialPath(folderPath);
    }
    if (tab === 'monitor') {
      setMonitorSubTab('cluster');
    }
    setActiveTab(tab);
  };

  const handleContainerAction = async (
    id: string,
    action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause'
  ) => {
    const res = await authFetch(`/api/docker/containers/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      throw new Error(body.error ?? 'Gagal menjalankan aksi container');
    }
    await fetchAllData();
  };

  const handleCreateContainer = async (payload: CreateContainerPayload) => {
    const res = await authFetch('/api/docker/containers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      throw new Error(body.error ?? 'Gagal mendeploy container');
    }
    await fetchAllData();
  };

  const handleUpdateConfig = async (
    id: string,
    updates: {
      ports: PortMapping[];
      volumes: VolumeMapping[];
      env: EnvVariable[];
      restartPolicy: ContainerItem['restartPolicy'];
    }
  ) => {
    const res = await authFetch(`/api/docker/containers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      throw new Error(body.error ?? 'Gagal memperbarui konfigurasi');
    }
    await fetchAllData();
  };

  const handleDeleteContainer = async (id: string) => {
    const res = await authFetch(`/api/docker/containers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      throw new Error(body.error ?? 'Gagal menghapus container');
    }
    if (selectedContainer?.id === id) {
      setSelectedContainer(null);
    }
    await fetchAllData();
  };

  if (authInitialized === null) {
    return (
      <div className="min-h-screen jagaku-canvas flex items-center justify-center text-xs font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
        {pick('Memeriksa status keamanan node...', 'Checking node security status...')}
      </div>
    );
  }

  if (!authToken) {
    return (
      <>
        <AuthGate
          initialized={authInitialized}
          envConfigured={envConfigured}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((prev) => !prev)}
          onAuthenticated={(token, username, rememberMe) => {
            try {
              if (rememberMe || window.matchMedia('(display-mode: standalone)').matches) {
                localStorage.setItem('jagaku_token', token);
              } else {
                sessionStorage.setItem('jagaku_token', token);
              }
            } catch {
              // ignore
            }
            setAuthToken(token);
            setAuthUsername(username);
            setAuthInitialized(true);
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  const runningContainers = containers.filter((c) => c.status === 'running').length;
  const clusterTotalContainers = clusterNodes.reduce(
    (sum, n) => sum + (n.metrics?.containers?.length ?? 0),
    0
  );
  const clusterRunningContainers = clusterNodes.reduce(
    (sum, n) =>
      sum + (n.metrics?.containers?.filter((c) => c.status === 'running').length ?? 0),
    0
  );
  const onlineNodes = clusterNodes.filter(
    (n) => !n.disabled && n.status !== 'offline' && n.status !== 'disabled'
  ).length;
  const totalNodes = clusterNodes.length > 0 ? clusterNodes.length : 1;
  const uptimeUpCount = uptimeMonitors.filter(
    (m) => m.status === 'up' || m.status === 'degraded'
  ).length;

  return (
    <div className="min-h-screen flex flex-col jagaku-canvas overflow-x-clip text-zinc-900 dark:text-zinc-100">
      <TopBar
        activeTab={activeTab}
        monitorSubTab={monitorSubTab}
        onSelectTab={(tab) => handleNavigate(tab)}
        onSelectMonitorSubTab={(sub) => {
          setMonitorSubTab(sub);
          setActiveTab('monitor');
        }}
        onOpenAddServer={() => {
          setMonitorSubTab('cluster');
          setActiveTab('monitor');
          setAddServerTrigger((prev) => prev + 1);
        }}
        onToggleMobileMenu={() => setMobileMenuOpen(true)}
        alertHistory={alertHistory}
        unreadCount={unreadCount}
        openIncidentsCount={openIncidentsCount}
        onMarkAllRead={handleMarkAllRead}
        onOpenAlertsPage={() => {
          handleMarkAllRead();
          setMonitorSubTab('alerts');
          setActiveTab('monitor');
        }}
        onOpenAlertEvent={(ev) => {
          handleMarkAllRead();
          navigateFromAlertEvent(ev);
        }}
        browserNotifSupported={typeof window !== 'undefined' && 'Notification' in window}
        browserNotifEnabled={browserNotifEnabled}
        onToggleBrowserNotif={() => void handleToggleBrowserNotif()}
        onTestBrowserNotif={handleTestBrowserNotif}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        onTestSound={() => handleTestSound('warning')}
      />

      <div className="flex flex-1 min-w-0">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={(tab) => handleNavigate(tab)}
          isNginxActive={activeTab === 'monitor' && monitorSubTab === 'nginx'}
          onOpenNginx={() => {
            setMonitorSubTab('nginx');
            setActiveTab('monitor');
          }}
          isPm2Active={activeTab === 'monitor' && monitorSubTab === 'pm2'}
          onOpenPm2={() => {
            setMonitorSubTab('pm2');
            setActiveTab('monitor');
          }}
          isClusterDockerActive={activeTab === 'monitor' && monitorSubTab === 'docker'}
          onOpenClusterDocker={() => {
            setMonitorSubTab('docker');
            setActiveTab('monitor');
          }}
          clusterRunningContainers={clusterRunningContainers}
          clusterTotalContainers={clusterTotalContainers}
          isTerminalActive={activeTab === 'monitor' && monitorSubTab === 'terminal'}
          onOpenTerminal={() => {
            setMonitorSubTab('terminal');
            setActiveTab('monitor');
          }}
          isUptimeActive={activeTab === 'monitor' && monitorSubTab === 'uptime'}
          onOpenUptime={() => {
            setMonitorSubTab('uptime');
            setActiveTab('monitor');
          }}
          uptimeUpCount={uptimeUpCount}
          uptimeTotalCount={uptimeMonitors.length}
          isIncidentsActive={activeTab === 'monitor' && monitorSubTab === 'incidents'}
          onOpenIncidents={() => {
            setMonitorSubTab('incidents');
            setActiveTab('monitor');
          }}
          openIncidentsCount={openIncidentsCount}
          isAuthAuditActive={activeTab === 'monitor' && monitorSubTab === 'auth-audit'}
          onOpenAuthAudit={() => {
            setMonitorSubTab('auth-audit');
            setActiveTab('monitor');
          }}
          activeSessionsCount={defenseBadges.activeSessions}
          isNetworkActive={activeTab === 'monitor' && monitorSubTab === 'network-ports'}
          onOpenNetwork={() => {
            setMonitorSubTab('network-ports');
            setActiveTab('monitor');
          }}
          activeSocketsCount={defenseBadges.activeSockets}
          isProcessDbActive={activeTab === 'monitor' && monitorSubTab === 'process-db'}
          onOpenProcessDb={() => {
            setMonitorSubTab('process-db');
            setActiveTab('monitor');
          }}
          watchedProcessCount={defenseBadges.watchedProcesses}
          isAlertsActive={activeTab === 'monitor' && monitorSubTab === 'alerts'}
          onOpenAlerts={() => {
            handleMarkAllRead();
            setMonitorSubTab('alerts');
            setActiveTab('monitor');
          }}
          alertsEnabled={Boolean(alertConfig?.enabled)}
          metrics={metrics}
          runningContainers={runningContainers}
          totalContainers={containers.length}
          onlineNodes={onlineNodes}
          totalNodes={totalNodes}
          darkMode={darkMode}
          onToggleDarkMode={() => setDarkMode((prev) => !prev)}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
          authUsername={authUsername}
          onOpenSecurity2FA={() => setShowTotpModal(true)}
          onLogout={() => void handleLogout()}
        />

        <main className="flex-1 min-w-0 px-3 sm:px-6 lg:px-8 py-5 lg:py-7 max-w-7xl w-full mx-auto">
          <div key={activeTab} className="min-w-0 animate-[fadeIn_160ms_ease-out]">
            {activeTab === 'overview' && (
              <OverviewView
                metrics={metrics}
                history={history}
                containers={containers}
                clusterNodes={clusterNodes}
                alertEnabled={Boolean(alertConfig?.enabled)}
                onNavigate={handleNavigate}
                onOpenMonitorSubTab={(sub) => {
                  setMonitorSubTab(sub);
                  setActiveTab('monitor');
                }}
              />
            )}

            {activeTab === 'docker' && (
              <DockerView
                containers={containers}
                dockerMode={dockerMode}
                selectedContainer={selectedContainer}
                onSelectContainer={setSelectedContainer}
                onAction={handleContainerAction}
                onCreateContainer={handleCreateContainer}
                onUpdateConfig={handleUpdateConfig}
                onDeleteContainer={handleDeleteContainer}
                showDeployModal={showDeployModal}
                onCloseDeployModal={() => setShowDeployModal(false)}
                onOpenDeployModal={() => setShowDeployModal(true)}
                onOpenAppStore={() => setActiveTab('appstore')}
                authFetch={authFetch}
              />
            )}

            {activeTab === 'files' && (
              <FileManagerView
                initialPath={fileInitialPath}
                authToken={authToken}
                authFetch={authFetch}
              />
            )}

            {activeTab === 'appstore' && (
              <AppStoreView
                installedContainers={containers}
                onInstallApp={handleCreateContainer}
                onNavigateToDocker={() => setActiveTab('docker')}
              />
            )}

            {activeTab === 'monitor' && (
              <MonitorView
                metrics={metrics}
                history={history}
                clusterNodes={clusterNodes}
                alertConfig={alertConfig}
                alertHistory={alertHistory}
                initialSubTab={monitorSubTab}
                onSubTabChange={setMonitorSubTab}
                openAddServerTrigger={addServerTrigger}
                focusNodeId={focusNodeId}
                focusMonitorId={focusMonitorId}
                focusTrigger={focusTrigger}
                telemetryRange={telemetryRange}
                onChangeTelemetryRange={setTelemetryRange}
                onRefreshCluster={fetchAllData}
                uptimeMonitors={uptimeMonitors}
                onRefreshUptime={fetchAllData}
                authToken={authToken}
                authFetch={authFetch}
                onOpenIncidentsCountChange={setOpenIncidentsCount}
              />
            )}
          </div>
        </main>
      </div>

      {liveToasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2.5 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
        >
          {liveToasts.length > 1 && (
            <button
              type="button"
              onClick={() => setLiveToasts([])}
              className="pointer-events-auto neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-extrabold shadow-md"
              title={pick('Tutup semua notifikasi', 'Dismiss all notifications')}
            >
              <X className="w-3.5 h-3.5" />
              <span>{pick(`Tutup Semua (${liveToasts.length})`, `Dismiss All (${liveToasts.length})`)}</span>
            </button>
          )}
          {liveToasts.map((toast) => {
            const isLogin = toast.metric === 'login';
            return (
              <div
                key={toast.id}
                className="pointer-events-auto w-full neo-card rounded-2xl p-3.5 shadow-lg flex items-start gap-3 animate-[fadeIn_160ms_ease-out]"
              >
                <span
                  className={`p-2 rounded-xl shrink-0 ${
                    isLogin
                      ? 'bg-[#F5C518] text-zinc-950 border border-zinc-900'
                      : toast.severity === 'critical'
                      ? 'bg-red-600 text-white'
                      : 'bg-zinc-900 text-white dark:bg-zinc-800'
                  }`}
                >
                  {isLogin ? (
                    <Terminal className="w-4 h-4" />
                  ) : (
                    <ShieldAlert className="w-4 h-4" />
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setLiveToasts((curr) => curr.filter((t) => t.id !== toast.id));
                    handleMarkAllRead();
                    navigateFromAlertEvent(toast);
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wide text-zinc-950 dark:text-zinc-50">
                      {isLogin
                        ? pick('Login SSH / Server', 'SSH / Server Login')
                        : pick('Notifikasi Server', 'Server Alert')}
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400 tabular-nums">
                      {formatTimeInTz(toast.timestamp, alertConfig?.timezone)}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-zinc-900 dark:text-zinc-100 truncate mt-0.5">
                    {toast.nodeName}
                  </p>
                  <p className="text-[11px] text-zinc-600 dark:text-zinc-300 mt-0.5 line-clamp-2">
                    {toast.message}
                  </p>
                  <p
                    className={`text-[10px] font-mono mt-1 font-semibold ${
                      toast.telegramSent
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {toast.telegramStatus}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLiveToasts((curr) => curr.filter((t) => t.id !== toast.id));
                  }}
                  aria-label={pick('Tutup notifikasi', 'Dismiss notification')}
                  title={pick('Tutup notifikasi', 'Dismiss notification')}
                  className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-red-600 hover:text-white hover:border-red-600 transition-colors shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <TotpSettingsModal
        open={showTotpModal}
        onClose={() => setShowTotpModal(false)}
        authFetch={authFetch}
      />
      <OfflineIndicator />
    </div>
  );
}
