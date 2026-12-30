import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  Check,
  Languages,
  Menu,
  Plus,
  ShieldAlert,
  Terminal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { PWAInstallButton } from './PWAControls';
import { useI18n } from '../i18n';
import type { AlertEvent } from '../types/system';
import { formatTimeInTz } from '../utils/time';

export type NavTab = 'overview' | 'docker' | 'files' | 'appstore' | 'monitor';
export type TopBarMonitorSubTab =
  | 'cluster'
  | 'uptime'
  | 'alerts'
  | 'incidents'
  | 'docker'
  | 'nginx'
  | 'pm2';

interface TopBarProps {
  activeTab: NavTab;
  monitorSubTab?: string;
  onSelectTab: (tab: NavTab) => void;
  onSelectMonitorSubTab?: (subTab: TopBarMonitorSubTab) => void;
  onOpenAddServer: () => void;
  onToggleMobileMenu: () => void;
  alertHistory?: AlertEvent[];
  unreadCount?: number;
  openIncidentsCount?: number;
  onMarkAllRead?: () => void;
  onOpenAlertsPage?: () => void;
  onOpenAlertEvent?: (ev: AlertEvent) => void;
  browserNotifSupported?: boolean;
  browserNotifEnabled?: boolean;
  onToggleBrowserNotif?: () => void;
  onTestBrowserNotif?: () => Promise<{ ok: boolean; message?: string }>;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onTestSound?: () => void;
}

type HeaderMenuItem = {
  id: string;
  labelId: string;
  labelEn: string;
  isActive: (activeTab: NavTab, monitorSubTab?: string) => boolean;
  badgeCount?: number;
  onClick: () => void;
};

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  monitorSubTab,
  onSelectTab,
  onSelectMonitorSubTab,
  onOpenAddServer,
  onToggleMobileMenu,
  alertHistory = [],
  unreadCount = 0,
  openIncidentsCount = 0,
  onMarkAllRead,
  onOpenAlertsPage,
  onOpenAlertEvent,
  browserNotifSupported = false,
  browserNotifEnabled = false,
  onToggleBrowserNotif,
  onTestBrowserNotif,
  soundEnabled = true,
  onToggleSound,
  onTestSound,
}) => {
  const { lang, toggleLang, pick } = useI18n();
  const [notifOpen, setNotifOpen] = useState(false);
  const [pushTestBusy, setPushTestBusy] = useState(false);
  const [pushTestFeedback, setPushTestFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const popoverRef = useRef<HTMLDivElement>(null);

  const headerItems: HeaderMenuItem[] = [
    {
      id: 'overview',
      labelId: 'Overview',
      labelEn: 'Overview',
      isActive: (tab) => tab === 'overview',
      onClick: () => onSelectTab('overview'),
    },
    {
      id: 'monitor',
      labelId: 'Monitor',
      labelEn: 'Monitor',
      isActive: (tab, sub) =>
        tab === 'monitor' &&
        sub !== 'uptime' &&
        sub !== 'alerts' &&
        sub !== 'incidents' &&
        sub !== 'auth-audit' &&
        sub !== 'network-ports' &&
        sub !== 'process-db',
      onClick: () => {
        if (onSelectMonitorSubTab) {
          onSelectMonitorSubTab('cluster');
        } else {
          onSelectTab('monitor');
        }
      },
    },
    {
      id: 'incidents',
      labelId: 'Incidents',
      labelEn: 'Incidents',
      isActive: (tab, sub) => tab === 'monitor' && sub === 'incidents',
      badgeCount: openIncidentsCount,
      onClick: () => {
        if (onSelectMonitorSubTab) {
          onSelectMonitorSubTab('incidents');
        } else {
          onSelectTab('monitor');
        }
      },
    },
    {
      id: 'domain-ssl',
      labelId: 'Domain & SSL',
      labelEn: 'Domain & SSL',
      isActive: (tab, sub) => tab === 'monitor' && sub === 'uptime',
      onClick: () => {
        if (onSelectMonitorSubTab) {
          onSelectMonitorSubTab('uptime');
        } else {
          onSelectTab('monitor');
        }
      },
    },
    {
      id: 'notification',
      labelId: 'Notification',
      labelEn: 'Notification',
      isActive: (tab, sub) => tab === 'monitor' && sub === 'alerts',
      onClick: () => {
        if (onSelectMonitorSubTab) {
          onSelectMonitorSubTab('alerts');
        } else {
          onSelectTab('monitor');
        }
      },
    },
  ];

  useEffect(() => {
    if (!notifOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNotifOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [notifOpen]);

  return (
    <header className="sticky top-0 z-30 h-16 w-full max-w-full bg-white/95 dark:bg-[#111216]/95 backdrop-blur border-b border-zinc-200 dark:border-zinc-800/90 px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-2 sm:gap-4">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink">
        <button
          type="button"
          onClick={onToggleMobileMenu}
          className="lg:hidden p-1.5 sm:p-2 -ml-1 sm:-ml-1.5 rounded-lg text-zinc-800 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] shrink-0"
          aria-label={pick('Buka menu navigasi', 'Open navigation menu')}
        >
          <Menu className="w-5 h-5" />
        </button>
        <a
          href="#overview"
          onClick={(e) => {
            e.preventDefault();
            onSelectTab('overview');
          }}
          className="inline-flex items-center whitespace-nowrap min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] rounded-lg"
        >
          <BrandLogo size="md" compactMobile />
        </a>
      </div>

      <nav
        aria-label={pick('Navigasi utama', 'Primary navigation')}
        className="hidden md:flex items-center gap-5 xl:gap-7 text-xs font-bold tracking-wide"
      >
        {headerItems.map((item) => {
          const active = item.isActive(activeTab, monitorSubTab);
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className={`relative py-1.5 whitespace-nowrap shrink-0 transition-colors border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518] ${
                active
                  ? 'border-[#F5C518] text-zinc-950 dark:text-[#F5C518]'
                  : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
              }`}
            >
              {pick(item.labelId, item.labelEn)}
              {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                <span className="absolute -top-1 -right-4 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[9px] font-extrabold font-mono leading-4 text-center tabular-nums">
                  {item.badgeCount > 99 ? '99+' : item.badgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <div className="hidden sm:inline-flex">
          <PWAInstallButton compact />
        </div>
        <button
          type="button"
          onClick={toggleLang}
          title={pick('Switch language to English', 'Ubah bahasa ke Indonesia')}
          aria-label={pick('Ubah bahasa ke Inggris', 'Switch language to Indonesian')}
          className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-xl border border-zinc-300 dark:border-zinc-700/80 bg-white dark:bg-[#18191e] hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-extrabold text-zinc-800 dark:text-zinc-200 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518]"
        >
          <Languages className="hidden sm:inline w-3.5 h-3.5" />
          <span>{lang.toUpperCase()}</span>
        </button>

        <div className="relative" ref={popoverRef}>
          <button
            type="button"
            onClick={() => setNotifOpen((prev) => !prev)}
            aria-label={pick('Notifikasi server & login SSH', 'Server & SSH login notifications')}
            aria-expanded={notifOpen}
            className="relative p-2 rounded-xl border border-zinc-300 dark:border-zinc-700/80 bg-white dark:bg-[#18191e] hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-200 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F5C518]"
          >
            {unreadCount > 0 ? (
              <BellRing className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            ) : (
              <Bell className="w-4 h-4" />
            )}
            {unreadCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white border border-zinc-900 text-[10px] font-extrabold leading-none flex items-center justify-center tabular-nums">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="absolute right-0 mt-2 w-[min(22rem,calc(100vw-2rem))] sm:w-96 neo-card rounded-2xl overflow-hidden z-50">
              <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-extrabold text-zinc-950 dark:text-zinc-50">
                    {pick('Notifikasi Server & SSH', 'Server & SSH Notifications')}
                  </p>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {unreadCount > 0
                      ? pick(
                          `${unreadCount} notifikasi baru belum dibaca`,
                          `${unreadCount} unread notifications`
                        )
                      : pick('Semua notifikasi sudah terbaca', 'All notifications read')}
                  </p>
                </div>
                {unreadCount > 0 && onMarkAllRead && (
                  <button
                    type="button"
                    onClick={onMarkAllRead}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                  >
                    <Check className="w-3 h-3" />
                    <span>{pick('Dibaca', 'Mark read')}</span>
                  </button>
                )}
              </div>

              {onToggleSound && (
                <div className="px-4 py-2 bg-[#FAF9F6] dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300 font-medium">
                    {soundEnabled ? (
                      <Volume2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                    <span>{pick('Suara Alert Web (Lokal)', 'Web Alert Sound (Local)')}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {onTestSound && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onTestSound();
                        }}
                        className="px-2 py-0.5 rounded text-[10px] font-bold bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 transition-colors"
                        title={pick(
                          'Tes bunyi suara alert di peramban ini',
                          'Test alert sound in this browser'
                        )}
                      >
                        {pick('Uji', 'Test')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onToggleSound}
                      className={`px-2 py-0.5 rounded-md font-bold border transition-colors ${
                        soundEnabled
                          ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border-emerald-400/60'
                          : 'bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                      }`}
                    >
                      {soundEnabled ? pick('Aktif', 'On') : pick('Bisu', 'Muted')}
                    </button>
                  </div>
                </div>
              )}

              {browserNotifSupported && onToggleBrowserNotif && (
                <div className="px-4 py-2 bg-[#FAF9F6] dark:bg-zinc-900/60 border-b border-zinc-200 dark:border-zinc-800 space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-600 dark:text-zinc-400 font-medium">
                      {pick('Notifikasi PWA & Web Push', 'PWA & Web Push Notifications')}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {onTestBrowserNotif && (
                        <button
                          type="button"
                          disabled={pushTestBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (pushTestBusy) return;
                            setPushTestBusy(true);
                            setPushTestFeedback(null);
                            void onTestBrowserNotif()
                              .then((res) => {
                                setPushTestFeedback({
                                  ok: res.ok,
                                  text:
                                    res.message ||
                                    (res.ok
                                      ? pick('Tes PWA Push terkirim!', 'PWA Push test sent!')
                                      : pick('Gagal mengirim tes push.', 'Failed to send push test.')),
                                });
                              })
                              .catch((err) => {
                                setPushTestFeedback({
                                  ok: false,
                                  text:
                                    (err as Error)?.message ||
                                    pick('Gagal mengirim tes push.', 'Failed to send push test.'),
                                });
                              })
                              .finally(() => {
                                setPushTestBusy(false);
                              });
                          }}
                          className="px-2 py-0.5 rounded text-[10px] font-bold bg-zinc-200 dark:bg-zinc-800 hover:bg-zinc-300 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 transition-colors disabled:opacity-50"
                          title={pick(
                            'Kirim tes notifikasi Web Push ke seluruh perangkat PWA terdaftar',
                            'Send a test Web Push notification to all registered PWA devices'
                          )}
                        >
                          {pushTestBusy ? '...' : pick('Uji', 'Test')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onToggleBrowserNotif}
                        className={`px-2 py-0.5 rounded-md font-bold border transition-colors ${
                          browserNotifEnabled
                            ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 border-emerald-400/60'
                            : 'bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                        }`}
                      >
                        {browserNotifEnabled ? pick('Aktif', 'On') : pick('Aktifkan', 'Enable')}
                      </button>
                    </div>
                  </div>
                  {pushTestFeedback && (
                    <p
                      className={`text-[10px] font-semibold leading-snug ${
                        pushTestFeedback.ok
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }`}
                    >
                      {pushTestFeedback.text}
                    </p>
                  )}
                </div>
              )}

              <div className="max-h-72 overflow-y-auto divide-y divide-zinc-200/80 dark:divide-zinc-800">
                {alertHistory.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    {pick(
                      'Belum ada aktivitas login SSH atau peringatan server.',
                      'No SSH login activity or server alerts yet.'
                    )}
                  </div>
                ) : (
                  alertHistory.slice(0, 8).map((ev) => {
                    const isLogin = ev.metric === 'login';
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => {
                          setNotifOpen(false);
                          if (onOpenAlertEvent) {
                            onOpenAlertEvent(ev);
                          } else {
                            onMarkAllRead?.();
                            onOpenAlertsPage?.();
                          }
                        }}
                        className="w-full text-left px-4 py-3 hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/60 transition-colors flex items-start gap-2.5"
                      >
                        <span
                          className={`mt-0.5 p-1.5 rounded-lg shrink-0 ${
                            isLogin
                              ? 'bg-[#F5C518]/25 text-amber-800 dark:text-amber-300'
                              : ev.severity === 'critical'
                              ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                              : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                          }`}
                        >
                          {isLogin ? (
                            <Terminal className="w-3.5 h-3.5" />
                          ) : (
                            <ShieldAlert className="w-3.5 h-3.5" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-extrabold text-zinc-950 dark:text-zinc-100 truncate">
                              {ev.nodeName}
                            </span>
                            <span className="text-[10px] font-mono text-zinc-400 shrink-0 tabular-nums">
                              {formatTimeInTz(ev.timestamp, undefined, false)}
                            </span>
                          </div>
                          <p className="text-[11px] text-zinc-600 dark:text-zinc-300 mt-0.5 line-clamp-2">
                            {ev.message}
                          </p>
                          <p
                            className={`text-[10px] font-mono mt-1 ${
                              ev.telegramSent
                                ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                                : 'text-amber-700 dark:text-amber-400 font-semibold'
                            }`}
                          >
                            {ev.telegramStatus}
                          </p>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="px-4 py-2.5 border-t border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-900/60">
                <button
                  type="button"
                  onClick={() => {
                    setNotifOpen(false);
                    onMarkAllRead?.();
                    onOpenAlertsPage?.();
                  }}
                  className="w-full py-1.5 text-xs font-bold text-center text-zinc-900 dark:text-zinc-100 hover:underline"
                >
                  {pick('Lihat Riwayat & Atur Telegram →', 'View History & Telegram Settings →')}
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenAddServer}
          title={pick('Tambah Server', 'Add Server')}
          aria-label={pick('Tambah Server', 'Add Server')}
          className="neo-btn-primary inline-flex items-center justify-center sm:gap-1.5 p-2 sm:px-3.5 sm:py-2 text-xs font-bold rounded-xl whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950"
        >
          <Plus className="w-4 h-4 sm:w-3.5 sm:h-3.5 stroke-[2.5]" />
          <span className="hidden sm:inline">{pick('Tambah Server', 'Add Server')}</span>
        </button>
      </div>
    </header>
  );
};
