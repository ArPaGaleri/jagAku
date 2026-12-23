import React, { useState } from 'react';
import {
  Search,
  Download,
  Check,
  X,
  Film,
  Image as ImageIcon,
  Cloud,
  RefreshCw,
  Shield,
  Globe,
  Lock,
  FileText,
  Home,
  Activity,
  BarChart3,
  Box,
} from 'lucide-react';
import { APP_CATALOG } from '../data/appCatalog';
import type { AppCatalogItem, ContainerItem, CreateContainerPayload } from '../types/system';

interface AppStoreViewProps {
  installedContainers: ContainerItem[];
  onInstallApp: (payload: CreateContainerPayload) => Promise<void>;
  onNavigateToDocker: () => void;
}

const CATEGORIES = [
  'Semua',
  'Media',
  'Cloud & Berkas',
  'Jaringan & DNS',
  'Produktivitas',
  'Otomasi',
  'Monitoring',
] as const;

export const AppStoreView: React.FC<AppStoreViewProps> = ({
  installedContainers,
  onInstallApp,
  onNavigateToDocker,
}) => {
  const [category, setCategory] = useState<string>('Semua');
  const [search, setSearch] = useState('');
  const [installTarget, setInstallTarget] = useState<AppCatalogItem | null>(null);
  const [customName, setCustomName] = useState('');
  const [customPort, setCustomPort] = useState('');
  const [installing, setInstalling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const installedNames = new Set(installedContainers.map((c) => c.name.toLowerCase()));

  const filteredApps = APP_CATALOG.filter((app) => {
    if (category !== 'Semua' && app.category !== category) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        app.name.toLowerCase().includes(q) ||
        app.description.toLowerCase().includes(q) ||
        app.image.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const renderAppIcon = (key: string) => {
    const cls = 'w-5 h-5 text-white';
    switch (key) {
      case 'film':
        return <Film className={cls} />;
      case 'image':
        return <ImageIcon className={cls} />;
      case 'cloud':
        return <Cloud className={cls} />;
      case 'refresh':
        return <RefreshCw className={cls} />;
      case 'shield':
        return <Shield className={cls} />;
      case 'globe':
        return <Globe className={cls} />;
      case 'lock':
        return <Lock className={cls} />;
      case 'file':
        return <FileText className={cls} />;
      case 'home':
        return <Home className={cls} />;
      case 'download':
        return <Download className={cls} />;
      case 'activity':
        return <Activity className={cls} />;
      case 'chart':
        return <BarChart3 className={cls} />;
      default:
        return <Box className={cls} />;
    }
  };

  const openInstallModal = (app: AppCatalogItem) => {
    setInstallTarget(app);
    setCustomName(app.id);
    setCustomPort(String(app.defaultPort));
    setErrorMsg(null);
  };

  const handleConfirmInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!installTarget) return;
    setInstalling(true);
    setErrorMsg(null);
    try {
      const hostPort = Number(customPort) || installTarget.defaultPort;
      const updatedPorts = installTarget.ports.map((p, idx) =>
        idx === 0 ? { ...p, host: hostPort } : p
      );
      await onInstallApp({
        name: customName.trim() || installTarget.id,
        image: installTarget.image,
        tag: installTarget.tag,
        category: installTarget.category,
        description: installTarget.description,
        webPort: hostPort,
        ports: updatedPorts,
        volumes: installTarget.volumes,
        env: installTarget.env,
        restartPolicy: 'unless-stopped',
        autoStart: true,
      });
      setInstallTarget(null);
      onNavigateToDocker();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-zinc-950 dark:text-zinc-50">
            jagAku App Store
          </h1>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">
            Pasang aplikasi self-hosted terkurasi dengan satu klik ke runtime Docker Anda
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari aplikasi (Jellyfin, Immich, Pi-hole)..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
          />
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex flex-wrap items-center gap-2">
        {CATEGORIES.map((cat) => {
          const active = category === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all whitespace-nowrap ${
                active
                  ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                  : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-500'
              }`}
            >
              {cat}
            </button>
          );
        })}
      </div>

      {/* Catalog Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {filteredApps.map((app) => {
          const isInstalled = installedNames.has(app.id.toLowerCase());
          return (
            <div
              key={app.id}
              className="neo-card rounded-2xl p-5 flex flex-col justify-between gap-4 transition-transform hover:-translate-y-0.5"
            >
              <div>
                <div className="flex items-start gap-3.5">
                  <div
                    className="w-10 h-10 rounded-xl border-2 border-zinc-900 flex items-center justify-center shrink-0 shadow-[2px_2px_0px_#18181b]"
                    style={{ backgroundColor: app.accentColor }}
                  >
                    {renderAppIcon(app.iconKey)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                      {app.name}
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                      {app.tagline}
                    </p>
                  </div>
                </div>

                <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {app.description}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400 font-mono">
                  <span>{app.category}</span>
                  <span aria-hidden="true">·</span>
                  <span>Port {app.defaultPort}</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[160px]">{app.image}</span>
                </div>
              </div>

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                {isInstalled ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                    <Check className="w-3.5 h-3.5" />
                    <span>Sudah Terpasang</span>
                  </span>
                ) : (
                  <span className="text-xs text-zinc-400 font-mono">:{app.tag}</span>
                )}

                <button
                  type="button"
                  onClick={() => openInstallModal(app)}
                  className="neo-btn-primary px-4 py-1.5 text-xs font-bold rounded-xl whitespace-nowrap"
                >
                  {isInstalled ? 'Pasang Lagi' : 'Pasang'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Install Modal */}
      {installTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={() => setInstallTarget(null)}
          />
          <form
            onSubmit={handleConfirmInstall}
            className="neo-card relative z-10 w-full max-w-md rounded-2xl p-6 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                Pasang {installTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => setInstallTarget(null)}
                className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {errorMsg && (
              <p className="p-2.5 text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 rounded-lg border-2 border-red-700">
                {errorMsg}
              </p>
            )}

            <div>
              <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                Nama Container
              </label>
              <input
                type="text"
                required
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                className="w-full px-3 py-2 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div>
              <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                Port Host Web UI (Container: {installTarget.containerPort})
              </label>
              <input
                type="number"
                required
                value={customPort}
                onChange={(e) => setCustomPort(e.target.value)}
                className="w-full px-3 py-2 font-mono tabular-nums bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div>
              <p className="font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                Image & Volume Bawaan
              </p>
              <div className="p-3 bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 rounded-xl font-mono text-[11px] text-zinc-600 dark:text-zinc-400 space-y-1">
                <div>
                  Image: {installTarget.image}:{installTarget.tag}
                </div>
                {installTarget.volumes.map((v, i) => (
                  <div key={i}>
                    Vol: {v.host} → {v.container}
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setInstallTarget(null)}
                className="neo-btn-secondary px-4 py-2 font-bold rounded-xl"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={installing}
                className="neo-btn-primary px-4 py-2 font-bold rounded-xl disabled:opacity-50"
              >
                {installing ? 'Memasang...' : 'Pasang & Jalankan'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
