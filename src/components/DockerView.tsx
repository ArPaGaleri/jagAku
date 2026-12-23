import React, { useEffect, useState } from 'react';
import {
  Play,
  Square,
  RotateCw,
  Trash2,
  Terminal,
  Search,
  Plus,
  X,
  FileCode2,
  Check,
  AlertTriangle,
  RefreshCw,
  Store,
} from 'lucide-react';
import type {
  ContainerItem,
  CreateContainerPayload,
  EnvVariable,
  PortMapping,
  VolumeMapping,
} from '../types/system';
import { AppSquircleIcon } from '../utils/appIcons';
import { formatDuration } from '../utils/format';

interface DockerViewProps {
  containers: ContainerItem[];
  dockerMode: 'socket' | 'local';
  selectedContainer: ContainerItem | null;
  onSelectContainer: (c: ContainerItem | null) => void;
  onAction: (id: string, action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause') => Promise<void>;
  onCreateContainer: (payload: CreateContainerPayload) => Promise<void>;
  onUpdateConfig: (
    id: string,
    updates: {
      ports: PortMapping[];
      volumes: VolumeMapping[];
      env: EnvVariable[];
      restartPolicy: ContainerItem['restartPolicy'];
    }
  ) => Promise<void>;
  onDeleteContainer: (id: string) => Promise<void>;
  showDeployModal: boolean;
  onCloseDeployModal: () => void;
  onOpenDeployModal: () => void;
  onOpenAppStore?: () => void;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export const DockerView: React.FC<DockerViewProps> = ({
  containers,
  dockerMode,
  selectedContainer,
  onSelectContainer,
  onAction,
  onCreateContainer,
  onUpdateConfig,
  onDeleteContainer,
  showDeployModal,
  onCloseDeployModal,
  onOpenDeployModal,
  onOpenAppStore,
  authFetch,
}) => {
  const [filter, setFilter] = useState<'all' | 'running' | 'stopped'>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ContainerItem | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Inspector drawer state
  const [inspectorTab, setInspectorTab] = useState<'logs' | 'config'>('logs');
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const [logSearch, setLogSearch] = useState('');
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Config editor inside drawer
  const [editPorts, setEditPorts] = useState('');
  const [editVolumes, setEditVolumes] = useState('');
  const [editEnv, setEditEnv] = useState('');
  const [editRestart, setEditRestart] = useState<ContainerItem['restartPolicy']>('unless-stopped');
  const [savingConfig, setSavingConfig] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Deploy modal state
  const [deployMode, setDeployMode] = useState<'form' | 'compose'>('form');
  const [formName, setFormName] = useState('');
  const [formImage, setFormImage] = useState('');
  const [formTag, setFormTag] = useState('latest');
  const [formPorts, setFormPorts] = useState('8080:80');
  const [formVolumes, setFormVolumes] = useState('/DATA/AppData/custom:/config');
  const [formEnv, setFormEnv] = useState('TZ=Asia/Jakarta');
  const [formRestart, setFormRestart] = useState<ContainerItem['restartPolicy']>('unless-stopped');
  const [composeYaml, setComposeYaml] = useState(
    `services:
  redis-cache:
    image: redis:7-alpine
    container_name: redis-cache
    ports:
      - "6379:6379"
    volumes:
      - /DATA/AppData/redis:/data
    restart: unless-stopped`
  );
  const [deploying, setDeploying] = useState(false);

  useEffect(() => {
    if (!selectedContainer) return;
    setEditPorts(
      selectedContainer.ports.map((p) => `${p.host}:${p.container}/${p.protocol}`).join('\n')
    );
    setEditVolumes(
      selectedContainer.volumes.map((v) => `${v.host}:${v.container}`).join('\n')
    );
    setEditEnv(selectedContainer.env.map((e) => `${e.key}=${e.value}`).join('\n'));
    setEditRestart(selectedContainer.restartPolicy);
    setSavedNotice(false);
    void fetchLogs(selectedContainer.id);
  }, [selectedContainer?.id]);

  const fetchLogs = async (id: string) => {
    setLoadingLogs(true);
    try {
      const res = await authFetch(`/api/docker/containers/${encodeURIComponent(id)}/logs`);
      if (res.ok) {
        const data = (await res.json()) as { logs: string[] };
        setLiveLogs(data.logs);
      }
    } finally {
      setLoadingLogs(false);
    }
  };

  const filtered = containers.filter((c) => {
    if (filter === 'running' && c.status !== 'running') return false;
    if (filter === 'stopped' && c.status === 'running') return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        c.name.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const handleRowAction = async (
    id: string,
    action: 'start' | 'stop' | 'restart' | 'pause' | 'unpause'
  ) => {
    setBusyId(id);
    setErrorMsg(null);
    try {
      await onAction(id, action);
      if (selectedContainer?.id === id) {
        void fetchLogs(id);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedContainer) return;
    setSavingConfig(true);
    setErrorMsg(null);
    try {
      const ports: PortMapping[] = editPorts
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const [mapping, proto] = line.split('/');
          const [host, container] = mapping.split(':').map((n) => Number(n.trim()));
          return {
            host: host || 8080,
            container: container || host || 80,
            protocol: proto === 'udp' ? 'udp' : 'tcp',
          };
        });

      const volumes: VolumeMapping[] = editVolumes
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes(':'))
        .map((line) => {
          const idx = line.indexOf(':');
          return { host: line.slice(0, idx).trim(), container: line.slice(idx + 1).trim() };
        });

      const env: EnvVariable[] = editEnv
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.includes('='))
        .map((line) => {
          const idx = line.indexOf('=');
          return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
        });

      await onUpdateConfig(selectedContainer.id, {
        ports,
        volumes,
        env,
        restartPolicy: editRestart,
      });
      setSavedNotice(true);
      void fetchLogs(selectedContainer.id);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSavingConfig(false);
    }
  };

  const parseComposeAndDeploy = async () => {
    const lines = composeYaml.split('\n');
    const services: CreateContainerPayload[] = [];
    let current: Partial<CreateContainerPayload> | null = null;
    let section: 'ports' | 'volumes' | 'environment' | null = null;

    for (const rawLine of lines) {
      if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
      const indent = rawLine.search(/\S/);
      const trimmed = rawLine.trim();

      if (trimmed === 'services:') continue;

      if (indent === 2 && trimmed.endsWith(':')) {
        if (current?.image) {
          services.push(current as CreateContainerPayload);
        }
        const svcName = trimmed.slice(0, -1).trim();
        current = {
          name: svcName,
          ports: [],
          volumes: [],
          env: [],
          restartPolicy: 'unless-stopped',
        };
        section = null;
        continue;
      }

      if (!current) continue;

      if (indent === 4) {
        if (trimmed.startsWith('image:')) {
          const imgFull = trimmed.slice(6).trim().replace(/['"]/g, '');
          const [img, tag = 'latest'] = imgFull.split(':');
          current.image = img;
          current.tag = tag;
          section = null;
        } else if (trimmed.startsWith('container_name:')) {
          current.name = trimmed.slice(15).trim().replace(/['"]/g, '');
          section = null;
        } else if (trimmed.startsWith('restart:')) {
          const r = trimmed.slice(8).trim().replace(/['"]/g, '');
          if (r === 'always' || r === 'no' || r === 'on-failure' || r === 'unless-stopped') {
            current.restartPolicy = r;
          }
          section = null;
        } else if (trimmed === 'ports:') {
          section = 'ports';
        } else if (trimmed === 'volumes:') {
          section = 'volumes';
        } else if (trimmed === 'environment:') {
          section = 'environment';
        }
      } else if (indent >= 6 && trimmed.startsWith('- ') && section) {
        const val = trimmed.slice(2).trim().replace(/['"]/g, '');
        if (section === 'ports') {
          const [mapping, proto] = val.split('/');
          const [h, c] = mapping.split(':').map((n) => Number(n));
          if (h && c) {
            current.ports = [
              ...(current.ports ?? []),
              { host: h, container: c, protocol: proto === 'udp' ? 'udp' : 'tcp' },
            ];
          }
        } else if (section === 'volumes' && val.includes(':')) {
          const idx = val.indexOf(':');
          current.volumes = [
            ...(current.volumes ?? []),
            { host: val.slice(0, idx), container: val.slice(idx + 1) },
          ];
        } else if (section === 'environment' && val.includes('=')) {
          const idx = val.indexOf('=');
          current.env = [
            ...(current.env ?? []),
            { key: val.slice(0, idx), value: val.slice(idx + 1) },
          ];
        }
      }
    }

    if (current?.image) {
      services.push(current as CreateContainerPayload);
    }

    if (services.length === 0) {
      throw new Error('Tidak ditemukan definisi service dengan image yang valid di Compose YAML');
    }

    for (const svc of services) {
      await onCreateContainer({
        ...svc,
        category: 'Compose Stack',
        description: `Dideploy melalui Docker Compose (${svc.image}:${svc.tag ?? 'latest'})`,
      });
    }
  };

  const handleDeploySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeploying(true);
    setErrorMsg(null);
    try {
      if (deployMode === 'compose') {
        await parseComposeAndDeploy();
      } else {
        const ports: PortMapping[] = formPorts
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((item) => {
            const [mapping, proto] = item.split('/');
            const [host, container] = mapping.split(':').map((n) => Number(n.trim()));
            return {
              host: host || 8080,
              container: container || host || 80,
              protocol: proto === 'udp' ? 'udp' : 'tcp',
            };
          });

        const volumes: VolumeMapping[] = formVolumes
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.includes(':'))
          .map((item) => {
            const idx = item.indexOf(':');
            return { host: item.slice(0, idx).trim(), container: item.slice(idx + 1).trim() };
          });

        const env: EnvVariable[] = formEnv
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.includes('='))
          .map((item) => {
            const idx = item.indexOf('=');
            return { key: item.slice(0, idx).trim(), value: item.slice(idx + 1).trim() };
          });

        await onCreateContainer({
          name: formName,
          image: formImage,
          tag: formTag,
          ports,
          volumes,
          env,
          restartPolicy: formRestart,
        });
      }
      setFormName('');
      setFormImage('');
      onCloseDeployModal();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDeploying(false);
    }
  };

  const displayedLogs = liveLogs.filter((line) =>
    logSearch.trim() ? line.toLowerCase().includes(logSearch.toLowerCase()) : true
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-extrabold text-zinc-950 dark:text-zinc-50">
            Manajemen Docker & Container
          </h1>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">
            {dockerMode === 'socket'
              ? 'Terhubung langsung ke /var/run/docker.sock'
              : 'Mode orchestrator lokal · Mendukung Compose YAML, Port Mapping, Volume, dan Log'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onOpenAppStore && (
            <button
              type="button"
              onClick={onOpenAppStore}
              className="neo-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
            >
              <Store className="w-3.5 h-3.5" />
              <span>Jelajahi App Store</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDeployMode('compose');
              onOpenDeployModal();
            }}
            className="neo-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>Import Compose</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setDeployMode('form');
              onOpenDeployModal();
            }}
            className="neo-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Container Baru</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-xs font-bold text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/50 border-2 border-red-700 dark:border-red-500 rounded-xl">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </span>
          <button type="button" onClick={() => setErrorMsg(null)} aria-label="Tutup pesan galat">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toolbar: Segmented Filter & Search */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: `Semua (${containers.length})` },
              {
                id: 'running',
                label: `Berjalan (${containers.filter((c) => c.status === 'running').length})`,
              },
              {
                id: 'stopped',
                label: `Berhenti (${containers.filter((c) => c.status !== 'running').length})`,
              },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3.5 py-1.5 text-xs font-bold rounded-xl transition-all whitespace-nowrap ${
                  active
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-500'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama container atau image..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-600 rounded-xl text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400 shadow-[2px_2px_0px_#18181b] dark:shadow-[2px_2px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
          />
        </div>
      </div>

      {/* Container Data Table */}
      <div className="neo-card rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-bold text-zinc-800 dark:text-zinc-200">
              Tidak ada container yang sesuai dengan filter saat ini.
            </p>
            <button
              type="button"
              onClick={() => {
                setFilter('all');
                setSearch('');
              }}
              className="mt-3 px-3.5 py-1.5 text-xs font-bold text-zinc-900 dark:text-[#F5C518] underline decoration-[#F5C518] decoration-2"
            >
              Reset Filter
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 text-xs font-bold text-zinc-600 dark:text-zinc-400">
                  <th className="py-3 px-4">Container & Image</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Port Mapping</th>
                  <th className="py-3 px-4 text-right">CPU</th>
                  <th className="py-3 px-4 text-right">RAM</th>
                  <th className="py-3 px-4 text-right">Uptime</th>
                  <th className="py-3 px-4 text-right">Kontrol</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 text-xs">
                {filtered.map((c) => {
                  const isRunning = c.status === 'running';
                  const isBusy = busyId === c.id;
                  return (
                    <tr
                      key={c.id}
                      className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <button
                          type="button"
                          onClick={() => onSelectContainer(c)}
                          className="flex items-center gap-3 text-left group"
                        >
                          <AppSquircleIcon name={c.name} image={c.image} size="sm" />
                          <div>
                            <div className="font-bold text-sm text-zinc-950 dark:text-zinc-50 group-hover:underline decoration-[#F5C518] decoration-2">
                              {c.name}
                            </div>
                            <div className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                              {c.image}:{c.tag} · {c.id}
                            </div>
                          </div>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-bold ${
                            isRunning
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : c.status === 'paused'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          {isRunning ? 'Berjalan' : c.status === 'paused' ? 'Dijeda' : 'Berhenti'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                        {c.ports.length > 0
                          ? c.ports.map((p) => `${p.host}:${p.container}/${p.protocol}`).join(', ')
                          : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                        {isRunning ? `${c.cpuPercent.toFixed(1)}%` : '0.0%'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                        {isRunning ? `${c.memoryMb} MB` : '0 MB'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400 whitespace-nowrap">
                        {isRunning ? formatDuration(c.uptimeSeconds) : '—'}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-end gap-1">
                          {isRunning ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRowAction(c.id, 'stop')}
                              title="Hentikan"
                              className="p-1.5 rounded-lg text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 hover:text-red-600 disabled:opacity-40"
                            >
                              <Square className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRowAction(c.id, 'start')}
                              title="Jalankan"
                              className="p-1.5 rounded-lg text-zinc-900 dark:text-[#F5C518] hover:bg-[#F5C518]/30 disabled:opacity-40"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRowAction(c.id, 'restart')}
                            title="Restart"
                            className="p-1.5 rounded-lg text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectContainer(c)}
                            title="Log & Konfigurasi"
                            className="p-1.5 rounded-lg text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                          >
                            <Terminal className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(c)}
                            title="Hapus Container"
                            className="p-1.5 rounded-lg text-zinc-500 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Container Inspector Slide-Over Drawer */}
      {selectedContainer && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-zinc-950/40 backdrop-blur-xs"
            onClick={() => onSelectContainer(null)}
          />
          <div className="relative z-10 w-full max-w-xl bg-white dark:bg-[#18191e] border-l-2 border-zinc-900 dark:border-zinc-700 h-full flex flex-col">
            <div className="p-5 border-b-2 border-zinc-900 dark:border-zinc-800 flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <AppSquircleIcon
                  name={selectedContainer.name}
                  image={selectedContainer.image}
                  size="md"
                />
                <div>
                  <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                    {selectedContainer.name}
                  </h2>
                  <p className="text-xs font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">
                    {selectedContainer.image}:{selectedContainer.tag} ·{' '}
                    {selectedContainer.status === 'running' ? 'Berjalan' : 'Berhenti'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSelectContainer(null)}
                className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                aria-label="Tutup panel inspektor"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 pt-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-6 text-xs font-bold">
              <button
                type="button"
                onClick={() => setInspectorTab('logs')}
                className={`pb-3 border-b-2 transition-colors ${
                  inspectorTab === 'logs'
                    ? 'border-[#F5C518] text-zinc-950 dark:text-zinc-50'
                    : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                Log Container
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('config')}
                className={`pb-3 border-b-2 transition-colors ${
                  inspectorTab === 'config'
                    ? 'border-[#F5C518] text-zinc-950 dark:text-zinc-50'
                    : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                Port, Volume & Env
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {inspectorTab === 'logs' ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={logSearch}
                        onChange={(e) => setLogSearch(e.target.value)}
                        placeholder="Filter log stdout/stderr..."
                        className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void fetchLogs(selectedContainer.id)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                      <span>Muat Ulang</span>
                    </button>
                  </div>

                  <div className="bg-zinc-950 text-zinc-200 border-2 border-zinc-900 rounded-xl p-4 font-mono text-xs leading-relaxed min-h-[320px] max-h-[65vh] overflow-y-auto space-y-1">
                    {displayedLogs.length === 0 ? (
                      <p className="text-zinc-500">Tidak ada baris log yang cocok.</p>
                    ) : (
                      displayedLogs.map((line, idx) => (
                        <div key={idx} className="break-all">
                          {line}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSaveConfig} className="space-y-4 text-xs">
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                      Port Mapping (satu per baris, format: host:container/tcp)
                    </label>
                    <textarea
                      rows={3}
                      value={editPorts}
                      onChange={(e) => setEditPorts(e.target.value)}
                      className="w-full p-2.5 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                      Volume Mounts (host:container)
                    </label>
                    <textarea
                      rows={3}
                      value={editVolumes}
                      onChange={(e) => setEditVolumes(e.target.value)}
                      className="w-full p-2.5 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                      Environment Variables (KEY=VALUE)
                    </label>
                    <textarea
                      rows={4}
                      value={editEnv}
                      onChange={(e) => setEditEnv(e.target.value)}
                      className="w-full p-2.5 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                      Restart Policy
                    </label>
                    <select
                      value={editRestart}
                      onChange={(e) =>
                        setEditRestart(e.target.value as ContainerItem['restartPolicy'])
                      }
                      className="w-full p-2.5 bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                    >
                      <option value="unless-stopped">unless-stopped</option>
                      <option value="always">always</option>
                      <option value="on-failure">on-failure</option>
                      <option value="no">no</option>
                    </select>
                  </div>

                  <div className="pt-2 flex items-center justify-between gap-3">
                    {savedNotice ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-bold">
                        <Check className="w-4 h-4" />
                        <span>Konfigurasi disimpan</span>
                      </span>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      disabled={savingConfig}
                      className="neo-btn-primary px-4 py-2 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      {savingConfig ? 'Menyimpan...' : 'Simpan Perubahan'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Deploy Container Modal */}
      {showDeployModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={onCloseDeployModal}
          />
          <div className="neo-card relative z-10 w-full max-w-lg rounded-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-4 mb-4">
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Deploy Container Docker
              </h2>
              <button
                type="button"
                onClick={onCloseDeployModal}
                className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 mb-5">
              <button
                type="button"
                onClick={() => setDeployMode('form')}
                className={`flex-1 py-2 text-xs font-bold rounded-xl transition-all ${
                  deployMode === 'form'
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 border border-zinc-300 dark:border-zinc-700'
                }`}
              >
                Form Kustom
              </button>
              <button
                type="button"
                onClick={() => setDeployMode('compose')}
                className={`flex-1 py-2 text-xs font-bold rounded-xl transition-all ${
                  deployMode === 'compose'
                    ? 'bg-[#F5C518] text-zinc-950 border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 border border-zinc-300 dark:border-zinc-700'
                }`}
              >
                Import Docker Compose
              </button>
            </div>

            <form onSubmit={handleDeploySubmit} className="space-y-4 text-xs">
              {deployMode === 'form' ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                        Nama Container
                      </label>
                      <input
                        type="text"
                        required
                        value={formName}
                        onChange={(e) => setFormName(e.target.value)}
                        placeholder="contoh: portainer"
                        className="w-full px-3 py-2 bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                        Tag Image
                      </label>
                      <input
                        type="text"
                        value={formTag}
                        onChange={(e) => setFormTag(e.target.value)}
                        placeholder="latest"
                        className="w-full px-3 py-2 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                      Docker Image
                    </label>
                    <input
                      type="text"
                      required
                      value={formImage}
                      onChange={(e) => setFormImage(e.target.value)}
                      placeholder="contoh: portainer/portainer-ce"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                        Port Mapping
                      </label>
                      <input
                        type="text"
                        value={formPorts}
                        onChange={(e) => setFormPorts(e.target.value)}
                        placeholder="9000:9000"
                        className="w-full px-3 py-2 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                        Restart Policy
                      </label>
                      <select
                        value={formRestart}
                        onChange={(e) =>
                          setFormRestart(e.target.value as ContainerItem['restartPolicy'])
                        }
                        className="w-full px-3 py-2 bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100"
                      >
                        <option value="unless-stopped">unless-stopped</option>
                        <option value="always">always</option>
                        <option value="on-failure">on-failure</option>
                        <option value="no">no</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                      Volume Mount (pisahkan dengan koma)
                    </label>
                    <input
                      type="text"
                      value={formVolumes}
                      onChange={(e) => setFormVolumes(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                      Environment Variables (KEY=VAL, pisahkan koma)
                    </label>
                    <input
                      type="text"
                      value={formEnv}
                      onChange={(e) => setFormEnv(e.target.value)}
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl text-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </>
              ) : (
                <div>
                  <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1.5">
                    Tempel isi docker-compose.yml
                  </label>
                  <textarea
                    rows={11}
                    value={composeYaml}
                    onChange={(e) => setComposeYaml(e.target.value)}
                    className="w-full p-3 font-mono bg-zinc-950 text-zinc-100 border-2 border-zinc-900 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onCloseDeployModal}
                  className="neo-btn-secondary px-4 py-2 font-bold rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={deploying}
                  className="neo-btn-primary px-4 py-2 font-bold rounded-xl disabled:opacity-50"
                >
                  {deploying ? 'Mendeploy...' : 'Deploy Sekarang'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-zinc-950/50 backdrop-blur-xs"
            onClick={() => setConfirmDelete(null)}
          />
          <div className="neo-card relative z-10 w-full max-w-sm rounded-2xl p-6">
            <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
              Hapus Container?
            </h3>
            <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              Container <span className="font-mono font-bold">{confirmDelete.name}</span> akan
              dihapus dari daftar runtime. Data volume pada host tidak dihapus.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="neo-btn-secondary px-3.5 py-2 text-xs font-bold rounded-xl"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDelete.id;
                  setConfirmDelete(null);
                  await onDeleteContainer(id);
                }}
                className="px-3.5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 border-2 border-zinc-950 rounded-xl shadow-[2px_2px_0px_#18181b]"
              >
                Hapus Container
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
