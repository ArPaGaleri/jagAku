import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Box,
  CheckCircle2,
  Clock,
  Cpu,
  FileCode2,
  FolderPlus,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  ShieldCheck,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import type {
  LogViewerResponse,
  NginxTestResult,
  RemoteContainerMetric,
  ServerNodeSummary,
  ServerToolsSnapshot,
} from '../types/system';
import { formatBytes, formatDockerUptime, formatDuration, formatPortBadge } from '../utils/format';
import { useI18n } from '../i18n';

function normalizeContainerToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchComposeServiceContainer(
  serviceName: string,
  projectDir: string,
  containers: RemoteContainerMetric[]
): RemoteContainerMetric | undefined {
  const svcLower = serviceName.trim().toLowerCase();
  if (!svcLower || containers.length === 0) return undefined;
  const svcNorm = normalizeContainerToken(svcLower);
  const projectBase = projectDir.split('/').filter(Boolean).pop()?.toLowerCase() ?? '';
  const projectNorm = normalizeContainerToken(projectBase);

  // 1. Exact container name match
  const exact = containers.find((c) => c.name.trim().toLowerCase() === svcLower);
  if (exact) return exact;

  // 2. Compose v1/v2 pattern: <project>-<service>-<num> or <project>_<service>_<num>
  const escapedSvc = svcLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (projectBase) {
    const escapedProj = projectBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const composeRe = new RegExp(`^${escapedProj}[-_]${escapedSvc}(?:[-_]\\d+)?$`, 'i');
    const byCompose = containers.find((c) => composeRe.test(c.name.trim()));
    if (byCompose) return byCompose;
  }

  // 3. Normalized exact or replica suffix match (handles e.g. nginxproxymanager -> nginx-proxy-manager)
  const byNorm = containers.find((c) => {
    const nameLower = c.name.trim().toLowerCase();
    const nameNorm = normalizeContainerToken(nameLower);
    if (nameNorm === svcNorm) return true;
    if (projectNorm && nameNorm === `${projectNorm}${svcNorm}1`) return true;
    if (new RegExp(`(?:^|[-_])${escapedSvc}(?:[-_]\\d+)?$`, 'i').test(nameLower)) return true;
    return false;
  });
  if (byNorm) return byNorm;

  // 4. Token-boundary or image basename match for services >= 4 chars
  if (svcNorm.length >= 4) {
    const byImageOrSub = containers.find((c) => {
      const nameNorm = normalizeContainerToken(c.name);
      if (nameNorm.includes(svcNorm)) return true;
      const imgBase = (c.image || '').split('/').pop()?.split(':')[0] ?? '';
      return normalizeContainerToken(imgBase) === svcNorm;
    });
    if (byImageOrSub) return byImageOrSub;
  }

  return undefined;
}

function getServiceStatusMeta(container?: RemoteContainerMetric): {
  label: string;
  active: boolean;
  dotCls: string;
  textCls: string;
  badgeCls: string;
} {
  if (!container) {
    return {
      label: 'Tidak aktif',
      active: false,
      dotCls: 'bg-zinc-400',
      textCls: 'text-zinc-500 dark:text-zinc-400',
      badgeCls: 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700',
    };
  }
  if (container.healthStatus === 'unhealthy' || container.healthStatus === 'restarting') {
    return {
      label: container.healthStatus === 'restarting' ? 'Restarting' : 'Unhealthy',
      active: false,
      dotCls: 'bg-red-500',
      textCls: 'text-red-600 dark:text-red-400',
      badgeCls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
    };
  }
  if (container.status === 'running') {
    if (container.healthStatus === 'starting') {
      return {
        label: 'Starting',
        active: true,
        dotCls: 'bg-amber-500',
        textCls: 'text-amber-700 dark:text-amber-400',
        badgeCls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60',
      };
    }
    return {
      label: 'Aktif',
      active: true,
      dotCls: 'bg-emerald-500',
      textCls: 'text-emerald-700 dark:text-emerald-400',
      badgeCls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60',
    };
  }
  if (container.status === 'paused') {
    return {
      label: 'Dijeda',
      active: false,
      dotCls: 'bg-amber-500',
      textCls: 'text-amber-700 dark:text-amber-400',
      badgeCls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60',
    };
  }
  return {
    label: 'Mati',
    active: false,
    dotCls: 'bg-red-500',
    textCls: 'text-red-600 dark:text-red-400',
    badgeCls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
  };
}

interface ServerConfigViewProps {
  clusterNodes: ServerNodeSummary[];
  selectedNodeId: string;
  onSelectNodeId: (nodeId: string) => void;
  onRefreshCluster: () => Promise<void>;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  activeTool?: ToolTab;
  hideToolTabs?: boolean;
  hideServerBar?: boolean;
  hideDockerContainerTable?: boolean;
  selectedDockerContainerName?: string;
  onSelectDockerContainerName?: (name: string) => void;
  composeSectionRef?: React.RefObject<HTMLDivElement | null>;
  dockerLogsSectionRef?: React.RefObject<HTMLDivElement | null>;
}

type ToolTab = 'nginx' | 'pm2' | 'docker';
type NginxLogKind = 'nginx-error' | 'nginx-access';
type Pm2LogKind = 'pm2-err' | 'pm2-out';

export const ServerConfigView: React.FC<ServerConfigViewProps> = ({
  clusterNodes,
  selectedNodeId,
  onSelectNodeId,
  onRefreshCluster,
  authFetch,
  activeTool,
  hideToolTabs = false,
  hideServerBar = false,
  hideDockerContainerTable = false,
  selectedDockerContainerName,
  onSelectDockerContainerName,
  composeSectionRef,
  dockerLogsSectionRef,
}) => {
  const { pick } = useI18n();
  const [localToolTab, setLocalToolTab] = useState<ToolTab>(activeTool ?? 'nginx');
  const toolTab: ToolTab = activeTool ?? localToolTab;
  const showToolTabs = !hideToolTabs && !activeTool;
  const [nodeMode, setNodeMode] = useState<'local' | 'pull' | 'push'>('local');
  const [snapshot, setSnapshot] = useState<ServerToolsSnapshot | null>(null);
  const [loadingTools, setLoadingTools] = useState(false);
  const [toolsError, setToolsError] = useState('');

  // Nginx Editor, Discovery & Test state
  const [selectedFileId, setSelectedFileId] = useState<string>('');
  const [editorContent, setEditorContent] = useState<string>('');
  const [testResult, setTestResult] = useState<NginxTestResult | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'pending'; text: string } | null>(
    null
  );
  const [showDirManager, setShowDirManager] = useState(false);
  const [customDirInput, setCustomDirInput] = useState('');
  const [showCreateConfig, setShowCreateConfig] = useState(false);
  const [newConfigDir, setNewConfigDir] = useState('/etc/nginx/vhost');
  const [newConfigName, setNewConfigName] = useState('');

  // Nginx Logs state
  const [nginxLogKind, setNginxLogKind] = useState<NginxLogKind>('nginx-error');
  const [nginxLogQuery, setNginxLogQuery] = useState('');
  const [nginxLogLimit, setNginxLogLimit] = useState(120);
  const [nginxLogs, setNginxLogs] = useState<LogViewerResponse | null>(null);
  const [loadingNginxLogs, setLoadingNginxLogs] = useState(false);

  // PM2 Logs & Ecosystem Editor state
  const [pm2LogKind, setPm2LogKind] = useState<Pm2LogKind>('pm2-err');
  const [pm2LogApp, setPm2LogApp] = useState('');
  const [pm2LogQuery, setPm2LogQuery] = useState('');
  const [pm2Logs, setPm2Logs] = useState<LogViewerResponse | null>(null);
  const [loadingPm2Logs, setLoadingPm2Logs] = useState(false);
  const [ecosystemDraft, setEcosystemDraft] = useState('');

  // Docker & Compose state
  const [showComposePathManager, setShowComposePathManager] = useState(false);
  const [composePathInput, setComposePathInput] = useState('');
  const [showCreateCompose, setShowCreateCompose] = useState(false);
  const [newComposePath, setNewComposePath] = useState('/opt/app/docker-compose.yml');
  const [selectedComposePath, setSelectedComposePath] = useState('');
  const selectedComposePathRef = useRef('');
  selectedComposePathRef.current = selectedComposePath;
  const [composeEditorContent, setComposeEditorContent] = useState('');
  const [selectedDockerContainer, setSelectedDockerContainer] = useState(
    selectedDockerContainerName ?? ''
  );
  const [dockerLogQuery, setDockerLogQuery] = useState('');
  const [dockerLogLimit, setDockerLogLimit] = useState(120);
  const [dockerLogs, setDockerLogs] = useState<LogViewerResponse | null>(null);
  const [loadingDockerLogs, setLoadingDockerLogs] = useState(false);

  const selectedDockerContainerNameRef = useRef(selectedDockerContainerName ?? '');
  selectedDockerContainerNameRef.current = selectedDockerContainerName ?? '';

  useEffect(() => {
    if (selectedDockerContainerName) {
      setSelectedDockerContainer(selectedDockerContainerName);
    }
  }, [selectedDockerContainerName]);

  const handleSelectDockerContainer = useCallback(
    (name: string) => {
      setSelectedDockerContainer(name);
      onSelectDockerContainerName?.(name);
    },
    [onSelectDockerContainerName]
  );

  const selectedNode = clusterNodes.find((n) => n.id === selectedNodeId) ?? clusterNodes[0];
  const activeId = selectedNode?.id ?? 'local-node';

  const fetchTools = useCallback(async (silent = false) => {
    if (!silent) setLoadingTools(true);
    setToolsError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(activeId)}/tools`);
      const data = (await res.json()) as {
        mode: 'local' | 'pull' | 'push';
        snapshot: ServerToolsSnapshot | null;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal memuat konfigurasi server.');
      }
      setNodeMode(data.mode);
      setSnapshot(data.snapshot);
      if (data.snapshot) {
        const composeFiles = data.snapshot.dockerComposeFiles ?? [];
        if (composeFiles.length > 0) {
          const match = composeFiles.find((cf) => cf.filePath === selectedComposePathRef.current);
          if (match) {
            if (!silent) {
              setComposeEditorContent(match.content ?? '');
            }
          } else {
            const first = composeFiles[0];
            setSelectedComposePath(first.filePath);
            setComposeEditorContent(first.content ?? '');
          }
        } else if (!silent) {
          setSelectedComposePath('');
          setComposeEditorContent('');
        }
      }
      if (data.snapshot && !silent) {
        setTestResult(data.snapshot.nginxTest);
        setEcosystemDraft(data.snapshot.pm2EcosystemContent || '');
        const files = data.snapshot.nginxFiles ?? [];
        if (files.length > 0) {
          setSelectedFileId((prev) => {
            const match = files.find((f) => f.id === prev) ?? files[0];
            setEditorContent(match.content ?? '');
            return match.id;
          });
        } else {
          setSelectedFileId('');
          setEditorContent('');
        }

        const containers = data.snapshot.dockerContainers ?? [];
        if (containers.length > 0) {
          setSelectedDockerContainer((prev) => {
            const preferred = selectedDockerContainerNameRef.current;
            if (preferred && containers.some((c) => c.name === preferred)) return preferred;
            if (prev && containers.some((c) => c.name === prev)) return prev;
            const running = containers.find((c) => c.status === 'running');
            return (running ?? containers[0]).name;
          });
        } else {
          setSelectedDockerContainer(selectedDockerContainerNameRef.current || '');
        }
      }
    } catch (err) {
      if (!silent) setToolsError((err as Error).message);
    } finally {
      if (!silent) setLoadingTools(false);
    }
  }, [activeId, authFetch]);

  const fetchNginxLogs = useCallback(async () => {
    setLoadingNginxLogs(true);
    try {
      const params = new URLSearchParams({
        source: nginxLogKind,
        lines: String(nginxLogLimit),
      });
      if (nginxLogQuery.trim()) params.set('q', nginxLogQuery.trim());
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(activeId)}/tools/logs?${params.toString()}`
      );
      if (res.ok) {
        const data = (await res.json()) as LogViewerResponse;
        setNginxLogs(data);
      }
    } finally {
      setLoadingNginxLogs(false);
    }
  }, [activeId, authFetch, nginxLogKind, nginxLogLimit, nginxLogQuery]);

  const fetchPm2Logs = useCallback(async (silent = false) => {
    if (!silent) setLoadingPm2Logs(true);
    try {
      const params = new URLSearchParams({
        source: pm2LogKind,
        lines: '120',
      });
      if (pm2LogQuery.trim()) params.set('q', pm2LogQuery.trim());
      if (pm2LogApp) params.set('app', pm2LogApp);
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(activeId)}/tools/logs?${params.toString()}`
      );
      if (res.ok) {
        const data = (await res.json()) as LogViewerResponse;
        setPm2Logs(data);
      }
    } finally {
      if (!silent) setLoadingPm2Logs(false);
    }
  }, [activeId, authFetch, pm2LogKind, pm2LogQuery, pm2LogApp]);

  const fetchDockerLogs = useCallback(async (silent = false) => {
    if (!silent) setLoadingDockerLogs(true);
    try {
      const params = new URLSearchParams({
        source: 'docker',
        lines: String(dockerLogLimit),
      });
      if (dockerLogQuery.trim()) params.set('q', dockerLogQuery.trim());
      if (selectedDockerContainer) params.set('app', selectedDockerContainer);
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(activeId)}/tools/logs?${params.toString()}`
      );
      if (res.ok) {
        const data = (await res.json()) as LogViewerResponse;
        setDockerLogs(data);
      }
    } finally {
      if (!silent) setLoadingDockerLogs(false);
    }
  }, [activeId, authFetch, dockerLogLimit, dockerLogQuery, selectedDockerContainer]);

  useEffect(() => {
    void fetchTools(false);
  }, [fetchTools]);

  useEffect(() => {
    if (toolTab !== 'nginx') return;
    void fetchNginxLogs();
  }, [fetchNginxLogs, toolTab]);

  useEffect(() => {
    if (toolTab !== 'pm2') return;
    void fetchPm2Logs(false);
  }, [fetchPm2Logs, toolTab]);

  useEffect(() => {
    if (toolTab !== 'docker') return;
    void fetchDockerLogs(false);
  }, [fetchDockerLogs, toolTab]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchTools(true);
      if (toolTab === 'pm2') {
        void fetchPm2Logs(true);
      } else if (toolTab === 'docker') {
        void fetchDockerLogs(true);
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [fetchTools, fetchPm2Logs, fetchDockerLogs, toolTab]);

  const handleSelectNginxFile = (fileId: string) => {
    setSelectedFileId(fileId);
    const matched = snapshot?.nginxFiles.find((f) => f.id === fileId);
    setEditorContent(matched?.content ?? '');
  };

  const handleSelectComposeFile = (filePath: string) => {
    setSelectedComposePath(filePath);
    const matched = snapshot?.dockerComposeFiles?.find((cf) => cf.filePath === filePath);
    setComposeEditorContent(matched?.content ?? '');
  };

  const runToolAction = async (
    busyKey: string,
    payload: {
      tool: 'nginx' | 'pm2' | 'docker';
      action:
        | 'test'
        | 'reload'
        | 'save-config'
        | 'add-dir'
        | 'remove-dir'
        | 'create-config'
        | 'start'
        | 'stop'
        | 'restart'
        | 'save-ecosystem'
        | 'add-compose-path'
        | 'remove-compose-path'
        | 'save-compose'
        | 'create-compose'
        | 'compose-up'
        | 'compose-down'
        | 'compose-restart'
        | 'compose-pull'
        | 'compose-stop';
      targetId?: string;
      content?: string;
      dirPath?: string;
      fileName?: string;
    }
  ) => {
    setActionBusy(busyKey);
    setFeedback(null);
    try {
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(activeId)}/tools/action`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = (await res.json()) as {
        ok?: boolean;
        message?: string;
        testResult?: NginxTestResult;
        fileId?: string;
        queued?: boolean;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Aksi gagal dijalankan.');
      }
      if (data.testResult) {
        setTestResult(data.testResult);
      }
      if (data.fileId) {
        if (payload.tool === 'docker') {
          setSelectedComposePath(data.fileId);
        } else {
          setSelectedFileId(data.fileId);
        }
      }
      setFeedback({
        type: data.queued ? 'pending' : data.ok === false ? 'err' : 'ok',
        text: data.message ?? 'Perintah berhasil diproses.',
      });
      const refreshTasks: Promise<unknown>[] = [fetchTools(), onRefreshCluster()];
      if (toolTab === 'nginx') refreshTasks.push(fetchNginxLogs());
      else if (toolTab === 'pm2') refreshTasks.push(fetchPm2Logs());
      else if (toolTab === 'docker') refreshTasks.push(fetchDockerLogs());
      await Promise.all(refreshTasks);
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setActionBusy(null);
    }
  };

  const canEditFiles = nodeMode !== 'push';
  const dockerContainers = snapshot?.dockerContainers ?? [];
  const liveContainers =
    selectedNode?.metrics?.containers && selectedNode.metrics.containers.length > 0
      ? selectedNode.metrics.containers
      : dockerContainers;
  const dockerComposeFiles = snapshot?.dockerComposeFiles ?? [];
  const dockerComposePaths = snapshot?.dockerComposePaths ?? [];
  const selectedComposeObj =
    dockerComposeFiles.find((cf) => cf.filePath === selectedComposePath) ??
    dockerComposeFiles[0] ??
    null;

  return (
    <div className="space-y-6">
      {/* Server Switcher & Tool Mode Selector */}
      {(!hideServerBar || showToolTabs) && (
        <div className="neo-card rounded-2xl p-4 grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_auto] items-start md:items-center gap-4">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400 shrink-0">Server:</span>
            {clusterNodes.map((node) => (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectNodeId(node.id)}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl border-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeId === node.id
                    ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'bg-[#FAF9F6] dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900'
                }`}
              >
                {node.name}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-start md:justify-end gap-2 shrink-0">
            {showToolTabs && (
              <div className="flex items-center gap-1 p-1 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
                <button
                  type="button"
                  onClick={() => setLocalToolTab('nginx')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 ${
                    toolTab === 'nginx'
                      ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                  }`}
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>Nginx</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLocalToolTab('pm2')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 ${
                    toolTab === 'pm2'
                      ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                  }`}
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>PM2</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLocalToolTab('docker')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 ${
                    toolTab === 'docker'
                      ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                  }`}
                >
                  <Box className="w-3.5 h-3.5" />
                  <span>Docker</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const tasks: Promise<unknown>[] = [fetchTools()];
                if (toolTab === 'nginx') tasks.push(fetchNginxLogs());
                else if (toolTab === 'pm2') tasks.push(fetchPm2Logs());
                else if (toolTab === 'docker') tasks.push(fetchDockerLogs());
                void Promise.all(tasks);
              }}
              className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingTools ? 'animate-spin' : ''}`} />
              <span>{pick('Muat Ulang', 'Refresh')}</span>
            </button>
          </div>
        </div>
      )}

      {toolsError && (
        <div className="neo-card rounded-xl px-4 py-3 text-xs font-bold bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300">
          {toolsError}
        </div>
      )}

      {feedback && (
        <div
          className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : feedback.type === 'pending'
              ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
              : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          <span className="whitespace-pre-wrap font-mono">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-1 rounded hover:bg-black/5 shrink-0"
            aria-label={pick('Tutup pesan', 'Dismiss message')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {nodeMode === 'push' && !snapshot && (
        <div className="neo-card rounded-2xl p-6 text-xs space-y-2">
          <p className="font-extrabold text-zinc-950 dark:text-zinc-50 text-sm">
            {pick(
              `Menunggu Data ${
                toolTab === 'nginx' ? 'Nginx' : toolTab === 'pm2' ? 'PM2' : 'Docker'
              } dari Push Agent (${selectedNode?.name})`,
              `Waiting for ${
                toolTab === 'nginx' ? 'Nginx' : toolTab === 'pm2' ? 'PM2' : 'Docker'
              } data from Push Agent (${selectedNode?.name})`
            )}
          </p>
          <p className="text-zinc-600 dark:text-zinc-400">
            {toolTab === 'nginx'
              ? pick(
                  'Server ini memakai mode Push Agent. Perbarui skrip jagaku-agent.sh melalui menu Semua Server → Pengaturan Server → Putar Token & Skrip agar agen mengirimkan status nginx -t, file config, serta log akses/error Nginx secara berkala.',
                  'This server uses Push Agent mode. Update jagaku-agent.sh via All Servers → Server Settings → Rotate Token & Script so the agent reports nginx -t status, config files, and Nginx access/error logs periodically.'
                )
              : toolTab === 'pm2'
              ? pick(
                  'Server ini memakai mode Push Agent. Perbarui skrip jagaku-agent.sh melalui menu Semua Server → Pengaturan Server → Putar Token & Skrip agar agen mengirimkan daftar proses, file ecosystem, dan log PM2 secara berkala.',
                  'This server uses Push Agent mode. Update jagaku-agent.sh via All Servers → Server Settings → Rotate Token & Script so the agent reports PM2 processes, ecosystem files, and logs periodically.'
                )
              : pick(
                  'Server ini memakai mode Push Agent. Perbarui skrip jagaku-agent.sh melalui menu Semua Server → Pengaturan Server → Putar Token & Skrip agar agen mengirimkan file Docker Compose serta log container secara berkala.',
                  'This server uses Push Agent mode. Update jagaku-agent.sh via All Servers → Server Settings → Rotate Token & Script so the agent reports Docker Compose files and container logs periodically.'
                )}
          </p>
        </div>
      )}

      {/* TAB 1: NGINX CONFIG CHECKER, EDITOR, & LOG VIEWER */}
      {toolTab === 'nginx' && (
        <div className="space-y-6">
          {/* Nginx Config Validation & Reload Header */}
          <div className="neo-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {testResult?.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400" />
                )}
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Cek Syntax Nginx (nginx -t)
                </h2>
                <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                  · {snapshot?.nginxMode === 'system' ? 'Daemon Nginx Sistem' : 'Store Lokal'}
                </span>
              </div>
              <pre className="text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap">
                {testResult?.output ?? 'Klik "Cek Config (nginx -t)" untuk memeriksa syntax.'}
              </pre>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() =>
                  void runToolAction('nginx-test', { tool: 'nginx', action: 'test' })
                }
                className="neo-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl disabled:opacity-50"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{actionBusy === 'nginx-test' ? 'Memeriksa...' : 'Cek Config (nginx -t)'}</span>
              </button>
              <button
                type="button"
                disabled={actionBusy !== null}
                onClick={() =>
                  void runToolAction('nginx-reload', { tool: 'nginx', action: 'reload' })
                }
                className="neo-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl disabled:opacity-50"
              >
                <RotateCw
                  className={`w-3.5 h-3.5 ${actionBusy === 'nginx-reload' ? 'animate-spin' : ''}`}
                />
                <span>Reload Nginx</span>
              </button>
            </div>
          </div>

          {/* Nginx Config Discovery Bar (Auto Include + /etc/nginx/vhost + Custom Folders) */}
          <div className="neo-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-extrabold text-zinc-950 dark:text-zinc-50">
                  Sumber Direktori Konfigurasi Nginx (Dinamis dari <span className="font-mono">include</span> &amp; Vhost)
                </h3>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Memindai <span className="font-mono">/etc/nginx/vhost</span>,{' '}
                  <span className="font-mono">sites-enabled</span>,{' '}
                  <span className="font-mono">conf.d</span>, serta direktori dari{' '}
                  <span className="font-mono">include ...;</span> di{' '}
                  <span className="font-mono">nginx.conf</span>.
                </p>
              </div>
              {canEditFiles && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDirManager((prev) => !prev)}
                    className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>Folder Kustom</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateConfig((prev) => !prev)}
                    className="neo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Buat Config</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] font-mono">
              {(snapshot?.nginxDiscoveredDirs ?? []).map((dir) => (
                <div
                  key={dir.path}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      dir.exists ? 'bg-emerald-500' : 'bg-zinc-400'
                    }`}
                  />
                  <span className="font-bold text-zinc-900 dark:text-zinc-100">{dir.path}</span>
                  <span className="text-zinc-500 dark:text-zinc-400">
                    ({dir.source === 'include' ? 'include' : dir.source === 'custom' ? 'kustom' : 'bawaan'}
                    {dir.exists ? ` · ${dir.fileCount} file` : ' · belum ada'})
                  </span>
                  {canEditFiles && dir.source === 'custom' && (
                    <button
                      type="button"
                      onClick={() =>
                        void runToolAction(`rm-dir:${dir.path}`, {
                          tool: 'nginx',
                          action: 'remove-dir',
                          dirPath: dir.path,
                        })
                      }
                      className="text-red-600 hover:text-red-800 ml-0.5"
                      title="Hapus folder kustom"
                      aria-label={`Hapus ${dir.path}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {canEditFiles && showDirManager && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!customDirInput.trim()) return;
                  void runToolAction('add-dir', {
                    tool: 'nginx',
                    action: 'add-dir',
                    dirPath: customDirInput.trim(),
                  }).then(() => setCustomDirInput(''));
                }}
                className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center gap-2 text-xs"
              >
                <input
                  type="text"
                  value={customDirInput}
                  onChange={(e) => setCustomDirInput(e.target.value)}
                  placeholder="Contoh: /etc/nginx/vhost atau /www/server/panel/vhost/nginx"
                  className="flex-1 min-w-[260px] px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                />
                <button
                  type="submit"
                  disabled={actionBusy !== null}
                  className="neo-btn-primary px-3.5 py-1.5 font-bold rounded-xl disabled:opacity-50"
                >
                  Tambah Folder
                </button>
              </form>
            )}

            {canEditFiles && showCreateConfig && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newConfigName.trim()) return;
                  void runToolAction('create-cfg', {
                    tool: 'nginx',
                    action: 'create-config',
                    dirPath: newConfigDir,
                    fileName: newConfigName.trim(),
                  }).then(() => {
                    setNewConfigName('');
                    setShowCreateConfig(false);
                  });
                }}
                className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center gap-2 text-xs"
              >
                <select
                  value={newConfigDir}
                  onChange={(e) => setNewConfigDir(e.target.value)}
                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                >
                  {(snapshot?.nginxDiscoveredDirs ?? [{ path: '/etc/nginx/vhost' }]).map((d) => (
                    <option key={d.path} value={d.path}>
                      {d.path}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newConfigName}
                  onChange={(e) => setNewConfigName(e.target.value)}
                  placeholder="Nama file, misal: myapp.conf"
                  className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                />
                <button
                  type="submit"
                  disabled={actionBusy !== null}
                  className="neo-btn-primary px-3.5 py-1.5 font-bold rounded-xl disabled:opacity-50"
                >
                  Buat &amp; Cek Syntax
                </button>
              </form>
            )}
          </div>

          {/* Nginx Config Files + Code Editor */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-4 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
                <h3 className="text-sm font-extrabold text-zinc-950 dark:text-zinc-50">
                  Daftar Berkas Config ({snapshot?.nginxFiles.length ?? 0})
                </h3>
              </div>
              <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[380px] overflow-y-auto">
                {(snapshot?.nginxFiles ?? []).map((file) => {
                  const active = file.id === selectedFileId;
                  return (
                    <button
                      key={file.id}
                      type="button"
                      onClick={() => handleSelectNginxFile(file.id)}
                      className={`w-full text-left px-4 py-3 text-xs transition-colors flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-[#F5C518]/25 dark:bg-[#F5C518]/15 font-extrabold text-zinc-950 dark:text-zinc-50'
                          : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 text-zinc-700 dark:text-zinc-300'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-mono truncate">{file.name}</p>
                        <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                          {file.filePath ?? file.scope} · {formatBytes(file.sizeBytes)}
                        </p>
                      </div>
                      <span
                        className={`text-[11px] font-mono shrink-0 ${
                          file.enabled
                            ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                            : 'text-zinc-400'
                        }`}
                      >
                        {file.enabled ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </button>
                  );
                })}
                {(snapshot?.nginxFiles ?? []).length === 0 && (
                  <p className="p-6 text-xs text-zinc-500 text-center">
                    Belum ada berkas config Nginx yang ditemukan.
                  </p>
                )}
              </div>
            </div>

            <div className="lg:col-span-8 neo-card rounded-2xl overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold font-mono text-zinc-950 dark:text-zinc-50">
                    {snapshot?.nginxFiles.find((f) => f.id === selectedFileId)?.filePath ??
                      snapshot?.nginxFiles.find((f) => f.id === selectedFileId)?.name ??
                      'Pilih berkas konfigurasi'}
                  </h3>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {canEditFiles
                      ? 'Simpan otomatis menjalankan cek syntax nginx -t.'
                      : 'Mode baca-saja untuk server Push Agent.'}
                  </p>
                </div>

                {canEditFiles && selectedFileId && (
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() =>
                      void runToolAction('nginx-save', {
                        tool: 'nginx',
                        action: 'save-config',
                        targetId: selectedFileId,
                        content: editorContent,
                      })
                    }
                    className="neo-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{actionBusy === 'nginx-save' ? 'Menyimpan...' : 'Simpan & Cek Syntax'}</span>
                  </button>
                )}
              </div>

              <textarea
                value={editorContent}
                onChange={(e) => setEditorContent(e.target.value)}
                readOnly={!canEditFiles}
                spellCheck={false}
                rows={14}
                className="w-full p-4 bg-zinc-950 text-zinc-100 font-mono text-xs leading-relaxed focus:outline-none resize-y"
              />
            </div>
          </div>

          {/* Top Client IPs Accessing Nginx */}
          {(() => {
            const nginxIps = (selectedNode?.metrics?.security?.topServiceAccessIps ?? []).filter(
              (x) => x.source === 'nginx'
            );
            const hasFlagged = nginxIps.some((x) => x.flagged);
            return (
              <div className="neo-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className={`w-4 h-4 ${hasFlagged ? 'text-red-500' : 'text-[#F5C518]'}`} />
                  <div>
                    <h3 className="text-xs font-extrabold text-zinc-950 dark:text-zinc-50">
                      IP Pengakses Nginx ({selectedNode?.metrics?.security?.nginxAccess15mCount ?? 0} req / 15m)
                    </h3>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Otomatis mendeteksi flood, akses terus-menerus, error 4xx/5xx berlebih &amp; pemindaian exploit
                    </p>
                  </div>
                </div>
                {nginxIps.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {nginxIps.slice(0, 6).map((ipStat) => (
                      <span
                        key={ipStat.ip}
                        title={
                          ipStat.attackReasons?.length
                            ? ipStat.attackReasons.join(' · ')
                            : `${ipStat.lastMethod ?? ''} ${ipStat.lastPath ?? ''}`.trim()
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono border ${
                          ipStat.flagged
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60 font-bold'
                            : 'bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                        }`}
                      >
                        <span>{ipStat.ip}</span>
                        <span className="text-[10px] opacity-80">{ipStat.recentCount}/15m</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Belum ada IP publik tercatat di access/error log Nginx
                  </span>
                )}
              </div>
            );
          })()}

          {/* Nginx Access & Error Log Viewer */}
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1 p-1 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setNginxLogKind('nginx-error')}
                    className={`px-3 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                      nginxLogKind === 'nginx-error'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    Log Error Nginx
                  </button>
                  <button
                    type="button"
                    onClick={() => setNginxLogKind('nginx-access')}
                    className={`px-3 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                      nginxLogKind === 'nginx-access'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    Log Akses Nginx
                  </button>
                </div>

                {nginxLogs && (
                  <div className="flex flex-wrap items-center gap-x-3 text-[11px] font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                    {Object.entries(nginxLogs.stats).map(([k, v]) => (
                      <span
                        key={k}
                        className={
                          (k === '5xx' || k === 'error') && v > 0
                            ? 'text-red-600 dark:text-red-400 font-bold'
                            : (k === '4xx' || k === 'warn') && v > 0
                            ? 'text-amber-700 dark:text-amber-400 font-bold'
                            : ''
                        }
                      >
                        {k}: {v}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={nginxLogQuery}
                    onChange={(e) => setNginxLogQuery(e.target.value)}
                    placeholder="Filter IP, status 502, path..."
                    className="pl-8 pr-3 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl w-52 focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
                <select
                  value={nginxLogLimit}
                  onChange={(e) => setNginxLogLimit(Number(e.target.value))}
                  className="px-2.5 py-1.5 text-xs font-mono font-bold bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl"
                >
                  <option value={50}>50 baris</option>
                  <option value={120}>120 baris</option>
                  <option value={300}>300 baris</option>
                </select>
                <button
                  type="button"
                  onClick={() => void fetchNginxLogs()}
                  className="neo-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-xl"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingNginxLogs ? 'animate-spin' : ''}`} />
                  <span>Segarkan</span>
                </button>
              </div>
            </div>

            <div className="px-5 py-2 bg-[#FAF9F6] dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-500 flex items-center justify-between">
              <span>Sumber: {nginxLogs?.pathLabel ?? '/var/log/nginx'}</span>
              <span>{nginxLogs?.totalLines ?? 0} baris cocok</span>
            </div>

            <div className="p-4 bg-zinc-950 text-zinc-200 font-mono text-[11px] leading-relaxed max-h-[340px] overflow-y-auto space-y-1">
              {(nginxLogs?.lines ?? []).map((line, i) => {
                const low = line.toLowerCase();
                const isErr =
                  low.includes('[error]') ||
                  low.includes('[emerg]') ||
                  /"\s+5\d{2}\s+/.test(line);
                const isWarn = low.includes('[warn]') || /"\s+4\d{2}\s+/.test(line);
                return (
                  <div
                    key={`${i}-${line.slice(0, 16)}`}
                    className={`whitespace-pre-wrap break-all ${
                      isErr ? 'text-red-400' : isWarn ? 'text-amber-300' : 'text-zinc-200'
                    }`}
                  >
                    {line}
                  </div>
                );
              })}
              {(nginxLogs?.lines ?? []).length === 0 && (
                <p className="text-zinc-500 text-center py-8">
                  Tidak ada entri log yang sesuai dengan filter saat ini.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PM2 PROCESS MANAGER, LOGS, & ECOSYSTEM CONFIG */}
      {toolTab === 'pm2' && (
        <div className="space-y-6">
          {/* PM2 Process List */}
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Daftar Proses PM2 ({snapshot?.pm2Apps.length ?? 0})
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {snapshot?.pm2Mode === 'system'
                    ? 'Terhubung langsung dengan daemon PM2 host'
                    : nodeMode === 'push'
                    ? 'PM2 belum terdeteksi di heartbeat agen (perbarui skrip agen jika PM2 memakai NVM / user non-root)'
                    : 'Mode store lokal PM2 (siap otomatis beralih jika daemon PM2 aktif)'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void Promise.all([fetchTools(false), fetchPm2Logs(false)])}
                className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingTools || loadingPm2Logs ? 'animate-spin' : ''}`} />
                <span>Segarkan</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                    <th className="py-3 px-4">ID</th>
                    <th className="py-3 px-4">Nama App</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3">Mode</th>
                    <th className="py-3 px-3 text-right">CPU</th>
                    <th className="py-3 px-3 text-right">Memori</th>
                    <th className="py-3 px-3 text-right">Restart</th>
                    <th className="py-3 px-3 text-right">Uptime</th>
                    <th className="py-3 px-4 text-right">Kontrol</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                  {(snapshot?.pm2Apps ?? []).map((app) => {
                    const isOnline = app.status === 'online';
                    const busy = actionBusy === `pm2:${app.name}`;
                    return (
                      <tr key={`${app.pmId}-${app.name}`} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                        <td className="py-3 px-4 text-zinc-500">{app.pmId}</td>
                        <td className="py-3 px-4 font-sans">
                          <button
                            type="button"
                            onClick={() => setPm2LogApp(app.name)}
                            className="font-bold text-zinc-950 dark:text-zinc-100 hover:underline decoration-[#F5C518] decoration-2 underline-offset-4"
                          >
                            {app.name}
                          </button>
                          <p className="text-[11px] font-mono text-zinc-500">{app.script}</p>
                        </td>
                        <td className="py-3 px-3">
                          <span
                            className={`font-bold ${
                              isOnline
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : app.status === 'errored'
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-zinc-500'
                            }`}
                          >
                            {app.status}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-zinc-600 dark:text-zinc-300">
                          {app.execMode} ({app.instances}x)
                        </td>
                        <td className="py-3 px-3 text-right">{app.cpuPercent.toFixed(1)}%</td>
                        <td className="py-3 px-3 text-right font-bold">{app.memoryMb} MB</td>
                        <td className="py-3 px-3 text-right">{app.restarts}</td>
                        <td className="py-3 px-3 text-right">
                          {isOnline ? formatDuration(app.uptimeSeconds) : '—'}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {isOnline ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runToolAction(`pm2:${app.name}`, {
                                      tool: 'pm2',
                                      action: 'reload',
                                      targetId: app.name,
                                    })
                                  }
                                  className="neo-btn-secondary px-2 py-1 text-[11px] font-sans font-bold rounded-lg disabled:opacity-50"
                                  title="Graceful reload"
                                >
                                  Reload
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runToolAction(`pm2:${app.name}`, {
                                      tool: 'pm2',
                                      action: 'restart',
                                      targetId: app.name,
                                    })
                                  }
                                  className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                  title="Restart app"
                                >
                                  <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runToolAction(`pm2:${app.name}`, {
                                      tool: 'pm2',
                                      action: 'stop',
                                      targetId: app.name,
                                    })
                                  }
                                  className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                  title="Matikan app PM2"
                                >
                                  <Square className="w-3 h-3 fill-current" />
                                  <span>Matikan</span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runToolAction(`pm2:${app.name}`, {
                                    tool: 'pm2',
                                    action: 'start',
                                    targetId: app.name,
                                  })
                                }
                                className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                <Play className="w-3 h-3 fill-current" />
                                <span>Jalankan</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {(snapshot?.pm2Apps ?? []).length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-8 text-center font-sans text-zinc-500">
                        Belum ada proses PM2 yang berjalan di server ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Top Client IPs Accessing PM2 */}
          {(() => {
            const pm2Ips = (selectedNode?.metrics?.security?.topServiceAccessIps ?? []).filter(
              (x) => x.source === 'pm2'
            );
            const hasFlagged = pm2Ips.some((x) => x.flagged);
            return (
              <div className="neo-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className={`w-4 h-4 ${hasFlagged ? 'text-red-500' : 'text-[#F5C518]'}`} />
                  <div>
                    <h3 className="text-xs font-extrabold text-zinc-950 dark:text-zinc-50">
                      IP Pengakses Service PM2 ({selectedNode?.metrics?.security?.pm2Access15mCount ?? 0} hit / 15m)
                    </h3>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Mengekstrak IP klien dari stdout/stderr PM2 dan mengirim peringatan bila ada akses mencurigakan
                    </p>
                  </div>
                </div>
                {pm2Ips.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pm2Ips.slice(0, 6).map((ipStat) => (
                      <span
                        key={ipStat.ip}
                        title={
                          ipStat.attackReasons?.length
                            ? ipStat.attackReasons.join(' · ')
                            : `${ipStat.service ?? 'pm2'} · ${ipStat.lastPath ?? ''}`
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono border ${
                          ipStat.flagged
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60 font-bold'
                            : 'bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                        }`}
                      >
                        <span>{ipStat.ip}</span>
                        <span className="text-[10px] opacity-80">{ipStat.recentCount}/15m</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Belum ada IP klien tercatat di log PM2
                  </span>
                )}
              </div>
            );
          })()}

          {/* PM2 Logs + Ecosystem Config Split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 neo-card rounded-2xl overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setPm2LogKind('pm2-err')}
                    className={`px-2.5 py-1 text-xs font-bold rounded-lg ${
                      pm2LogKind === 'pm2-err'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    Error Log (stderr)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPm2LogKind('pm2-out')}
                    className={`px-2.5 py-1 text-xs font-bold rounded-lg ${
                      pm2LogKind === 'pm2-out'
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    Output Log (stdout)
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={pm2LogQuery}
                    onChange={(e) => setPm2LogQuery(e.target.value)}
                    placeholder="Cari log PM2..."
                    className="px-2.5 py-1 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg w-36"
                  />
                  <button
                    type="button"
                    onClick={() => void fetchPm2Logs()}
                    className="neo-btn-secondary p-1.5 rounded-lg"
                    title="Segarkan log PM2"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingPm2Logs ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              <div className="px-5 py-2 bg-[#FAF9F6] dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 text-[11px] font-mono text-zinc-500 flex items-center justify-between">
                <span>
                  <Terminal className="w-3 h-3 inline mr-1" />
                  {pm2Logs?.pathLabel ?? '~/.pm2/logs'}
                </span>
                {pm2LogApp && (
                  <button
                    type="button"
                    onClick={() => setPm2LogApp('')}
                    className="text-zinc-700 dark:text-zinc-300 underline"
                  >
                    Semua app
                  </button>
                )}
              </div>

              <div className="p-4 bg-zinc-950 text-zinc-200 font-mono text-[11px] leading-relaxed flex-1 min-h-[260px] max-h-[340px] overflow-y-auto space-y-1">
                {(pm2Logs?.lines ?? []).map((line, i) => (
                  <div
                    key={`${i}-${line.slice(0, 12)}`}
                    className={`whitespace-pre-wrap break-all ${
                      line.toLowerCase().includes('error') || pm2LogKind === 'pm2-err'
                        ? 'text-red-300'
                        : 'text-zinc-200'
                    }`}
                  >
                    {line}
                  </div>
                ))}
                {(pm2Logs?.lines ?? []).length === 0 && (
                  <p className="text-zinc-500 text-center py-8">Belum ada log PM2.</p>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 neo-card rounded-2xl overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold font-mono text-zinc-950 dark:text-zinc-50">
                    {snapshot?.pm2EcosystemName ?? 'ecosystem.config.json'}
                  </h3>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Cek & kelola konfigurasi ecosystem PM2
                  </p>
                </div>
                {canEditFiles && (
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() =>
                      void runToolAction('pm2-eco', {
                        tool: 'pm2',
                        action: 'save-ecosystem',
                        content: ecosystemDraft,
                      })
                    }
                    className="neo-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Validasi & Simpan</span>
                  </button>
                )}
              </div>
              <textarea
                value={ecosystemDraft}
                onChange={(e) => setEcosystemDraft(e.target.value)}
                readOnly={!canEditFiles}
                spellCheck={false}
                rows={13}
                className="w-full p-4 bg-zinc-950 text-zinc-100 font-mono text-xs leading-relaxed focus:outline-none flex-1 resize-y"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: DOCKER CONTAINERS, COMPOSE MANAGER & LOG VIEWER */}
      {toolTab === 'docker' && (
        <div ref={composeSectionRef} className="space-y-6 scroll-mt-20">
          {/* Manual Docker Compose Locations Bar */}
          <div className="neo-card rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-extrabold text-zinc-950 dark:text-zinc-50">
                    Lokasi Config Docker Compose ({selectedNode?.name ?? 'Server'})
                  </h3>
                  <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                    ·{' '}
                    {snapshot?.dockerMode === 'socket'
                      ? 'Docker Socket Host'
                      : snapshot?.dockerMode === 'cli'
                      ? 'Docker CLI'
                      : 'Store Lokal'}
                    {snapshot?.composeCliAvailable ? ' · Compose CLI Siap' : ''}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Atur path manual ke file <span className="font-mono">docker-compose.yml</span> /{' '}
                  <span className="font-mono">compose.yaml</span> atau folder stack khusus di server ini (mis.{' '}
                  <span className="font-mono">/opt/media/docker-compose.yml</span> atau{' '}
                  <span className="font-mono">/srv/stacks</span>).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowComposePathManager((prev) => !prev)}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>Setup Lokasi Compose</span>
                </button>
                {canEditFiles && (
                  <button
                    type="button"
                    onClick={() => setShowCreateCompose((prev) => !prev)}
                    className="neo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Buat Compose</span>
                  </button>
                )}
              </div>
            </div>

            {/* Registered manual compose paths */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
              {dockerComposePaths.map((cp) => (
                <div
                  key={cp}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#F5C518]" />
                  <span className="font-bold text-zinc-900 dark:text-zinc-100">{cp}</span>
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() =>
                      void runToolAction(`rm-cp:${cp}`, {
                        tool: 'docker',
                        action: 'remove-compose-path',
                        dirPath: cp,
                      })
                    }
                    className="ml-0.5 text-zinc-400 hover:text-red-600 disabled:opacity-50"
                    title="Hapus lokasi Compose manual"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
              {dockerComposePaths.length === 0 && (
                <span className="text-zinc-500 dark:text-zinc-400 font-sans">
                  Belum ada lokasi Compose manual — sistem otomatis memindai{' '}
                  <span className="font-mono">/opt</span>, <span className="font-mono">/srv</span>,{' '}
                  <span className="font-mono">/docker</span>, dan{' '}
                  <span className="font-mono">/home/*</span>. Klik &quot;Setup Lokasi Compose&quot; untuk menambah path khusus.
                </span>
              )}
            </div>

            {showComposePathManager && (
              <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={composePathInput}
                  onChange={(e) => setComposePathInput(e.target.value)}
                  placeholder="/opt/apps/docker-compose.yml atau /srv/docker-stacks"
                  className="flex-1 min-w-[240px] px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-700 rounded-lg"
                />
                <button
                  type="button"
                  disabled={!composePathInput.trim() || actionBusy !== null}
                  onClick={() => {
                    const target = composePathInput.trim();
                    setComposePathInput('');
                    void runToolAction('add-cp', {
                      tool: 'docker',
                      action: 'add-compose-path',
                      dirPath: target,
                    });
                  }}
                  className="neo-btn-primary px-3 py-1.5 text-xs font-bold rounded-lg disabled:opacity-50"
                >
                  Simpan Lokasi
                </button>
              </div>
            )}

            {showCreateCompose && canEditFiles && (
              <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newComposePath}
                  onChange={(e) => setNewComposePath(e.target.value)}
                  placeholder="/opt/my-stack/docker-compose.yml"
                  className="flex-1 min-w-[240px] px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-700 rounded-lg"
                />
                <button
                  type="button"
                  disabled={!newComposePath.trim() || actionBusy !== null}
                  onClick={() => {
                    const target = newComposePath.trim();
                    setShowCreateCompose(false);
                    void runToolAction('create-cp', {
                      tool: 'docker',
                      action: 'create-compose',
                      dirPath: target,
                    });
                  }}
                  className="neo-btn-primary px-3 py-1.5 text-xs font-bold rounded-lg disabled:opacity-50"
                >
                  Buat &amp; Daftarkan
                </button>
              </div>
            )}
            {nodeMode === 'push' && snapshot && snapshot.composeCliAvailable === undefined && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                <p className="font-bold">
                  Push Agent ({selectedNode?.name}) Perlu Skrip Terbaru untuk Membaca Folder Docker Compose
                </p>
                <p className="text-[11px] text-amber-800 dark:text-amber-300">
                  Lokasi path sudah tersimpan di jagAku, namun skrip agen pada server ini belum mengirim daftar file Docker Compose (masih versi lama). Perbarui{' '}
                  <span className="font-mono font-bold">jagaku-agent.sh</span> melalui menu{' '}
                  <strong>Semua Server → Skrip Agent</strong> lalu pasang ulang di server target.
                </p>
              </div>
            )}
          </div>

          {/* Docker Compose Stacks & Editor */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 neo-card rounded-2xl overflow-hidden flex flex-col">
              <div className="px-4 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-1.5">
                    <Layers className="w-4 h-4" />
                    <span>Stack Docker Compose ({dockerComposeFiles.length})</span>
                  </h3>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Pilih file untuk lihat/edit config &amp; jalankan Compose
                  </p>
                </div>
              </div>

              <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[440px] overflow-y-auto">
                {dockerComposeFiles.map((cf) => {
                  const active = selectedComposeObj?.filePath === cf.filePath;
                  const stackBusy = actionBusy?.startsWith(`compose:${cf.filePath}:`);
                  const serviceStatuses = cf.services.map((svc) => {
                    const matched = matchComposeServiceContainer(
                      svc,
                      cf.projectDir,
                      liveContainers
                    );
                    return { svc, matched, meta: getServiceStatusMeta(matched) };
                  });
                  const totalSvc = serviceStatuses.length;
                  const activeSvcCount = serviceStatuses.filter((s) => s.meta.active).length;
                  const hasUnhealthySvc = serviceStatuses.some(
                    (s) =>
                      s.matched?.healthStatus === 'unhealthy' ||
                      s.matched?.healthStatus === 'restarting'
                  );
                  const stackStatus =
                    totalSvc === 0
                      ? {
                          label: 'Tanpa Service',
                          dotCls: 'bg-zinc-400',
                          cls: 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700',
                        }
                      : hasUnhealthySvc
                      ? {
                          label: `Bermasalah (${activeSvcCount}/${totalSvc})`,
                          dotCls: 'bg-red-500',
                          cls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
                        }
                      : activeSvcCount === totalSvc
                      ? {
                          label: totalSvc === 1 ? 'Aktif' : `Aktif (${activeSvcCount}/${totalSvc})`,
                          dotCls: 'bg-emerald-500',
                          cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60',
                        }
                      : activeSvcCount > 0
                      ? {
                          label: `Sebagian (${activeSvcCount}/${totalSvc})`,
                          dotCls: 'bg-amber-500',
                          cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60',
                        }
                      : {
                          label: 'Tidak Aktif',
                          dotCls: 'bg-zinc-400',
                          cls: 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700',
                        };

                  return (
                    <div
                      key={cf.filePath}
                      className={`p-3.5 space-y-2.5 transition-colors ${
                        active ? 'bg-[#F5C518]/15' : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectComposeFile(cf.filePath)}
                        className="w-full text-left space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold font-mono text-zinc-950 dark:text-zinc-100 truncate">
                            {cf.name}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {cf.exists && (
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded border ${stackStatus.cls}`}
                                title="Status container dari stack Docker Compose ini"
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${stackStatus.dotCls}`} />
                                <span>{stackStatus.label}</span>
                              </span>
                            )}
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                cf.exists
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/50'
                                  : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/50'
                              }`}
                            >
                              {cf.exists ? (cf.source === 'manual' ? 'Manual' : 'Auto') : 'Belum ada'}
                            </span>
                          </div>
                        </div>
                        <p className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                          {cf.filePath}
                        </p>
                        {serviceStatuses.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono">
                              Services:
                            </span>
                            {serviceStatuses.map(({ svc, matched, meta }) => (
                              <span
                                key={svc}
                                className={`inline-flex items-center gap-1 text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${meta.badgeCls}`}
                                title={
                                  matched
                                    ? `Container: ${matched.name} (${matched.status}${
                                        matched.uptime ? ` · ${matched.uptime}` : ''
                                      })`
                                    : `Container untuk service "${svc}" belum terdeteksi berjalan`
                                }
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${meta.dotCls}`} />
                                <span>{svc}</span>
                                <span className="opacity-80 font-sans font-semibold">
                                  · {meta.label}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}
                      </button>

                      {cf.exists && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() =>
                              void runToolAction(`compose:${cf.filePath}:up`, {
                                tool: 'docker',
                                action: 'compose-up',
                                targetId: cf.filePath,
                              })
                            }
                            className="neo-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>{stackBusy ? '...' : 'Up -d'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() =>
                              void runToolAction(`compose:${cf.filePath}:restart`, {
                                tool: 'docker',
                                action: 'compose-restart',
                                targetId: cf.filePath,
                              })
                            }
                            className="neo-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                          >
                            <RotateCw className="w-3 h-3" />
                            <span>Restart</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() =>
                              void runToolAction(`compose:${cf.filePath}:pull`, {
                                tool: 'docker',
                                action: 'compose-pull',
                                targetId: cf.filePath,
                              })
                            }
                            className="neo-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                            title="Pull image terbaru"
                          >
                            <ArrowDownToLine className="w-3 h-3" />
                            <span>Pull</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() =>
                              void runToolAction(`compose:${cf.filePath}:stop`, {
                                tool: 'docker',
                                action: 'compose-stop',
                                targetId: cf.filePath,
                              })
                            }
                            className="neo-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                          >
                            <Square className="w-3 h-3" />
                            <span>Stop</span>
                          </button>
                          <button
                            type="button"
                            disabled={actionBusy !== null}
                            onClick={() =>
                              void runToolAction(`compose:${cf.filePath}:down`, {
                                tool: 'docker',
                                action: 'compose-down',
                                targetId: cf.filePath,
                              })
                            }
                            className="px-2 py-1 text-[11px] font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <span>Down</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {dockerComposeFiles.length === 0 && (
                  <p className="p-6 text-center text-xs text-zinc-500 space-y-1.5">
                    <span className="block">
                      {dockerComposePaths.length > 0 && nodeMode === 'push'
                        ? 'Menunggu Push Agent memindai lokasi Compose (sinkronisasi ~5–10 detik). Jika masih kosong setelah 15 detik, pastikan skrip jagaku-agent.sh pada server target sudah diperbarui ke versi terbaru dan nama file adalah docker-compose.yml / compose.yaml.'
                        : 'Belum ada file Docker Compose ditemukan. Klik Setup Lokasi Compose di atas untuk mendaftarkan lokasi config Docker Compose Anda.'}
                    </span>
                  </p>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 neo-card rounded-2xl overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-sm font-extrabold font-mono text-zinc-950 dark:text-zinc-50 truncate">
                    {selectedComposeObj?.filePath ?? 'Pilih file Docker Compose'}
                  </h3>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {selectedComposeObj
                      ? `${selectedComposeObj.services.length} service · ${formatBytes(selectedComposeObj.sizeBytes)}${
                          nodeMode === 'push' ? ' · Preview dari Push Agent' : ''
                        }`
                      : 'Tambahkan atau pilih stack Compose untuk melihat isinya'}
                  </p>
                </div>
                {canEditFiles && selectedComposeObj && (
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() =>
                      void runToolAction('save-compose', {
                        tool: 'docker',
                        action: 'save-compose',
                        targetId: selectedComposeObj.filePath,
                        content: composeEditorContent,
                      })
                    }
                    className="neo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Simpan &amp; Cek Config</span>
                  </button>
                )}
              </div>
              <textarea
                value={composeEditorContent}
                onChange={(e) => setComposeEditorContent(e.target.value)}
                readOnly={!canEditFiles || !selectedComposeObj}
                spellCheck={false}
                rows={16}
                placeholder="# Isi file docker-compose.yml akan tampil di sini..."
                className="w-full p-4 bg-zinc-950 text-zinc-100 font-mono text-xs leading-relaxed focus:outline-none flex-1 min-h-[320px] resize-y"
              />
            </div>
          </div>

          {/* Docker Containers per Server */}
          {!hideDockerContainerTable && (
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Container Docker pada {selectedNode?.name ?? 'Server'} ({dockerContainers.length})
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Klik nama container atau tombol &quot;Log&quot; untuk memantau log secara langsung.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void Promise.all([fetchTools(false), fetchDockerLogs(false)])}
                className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingTools || loadingDockerLogs ? 'animate-spin' : ''}`}
                />
                <span>Segarkan</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                    <th className="py-3 px-4">ID</th>
                    <th className="py-3 px-4">Nama Container</th>
                    <th className="py-3 px-3">Image</th>
                    <th className="py-3 px-3">Port</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3 text-right">CPU</th>
                    <th className="py-3 px-3 text-right">Memori</th>
                    <th className="py-3 px-4 text-right">Kontrol</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                  {dockerContainers.map((ctr) => {
                    const isRunning = ctr.status === 'running';
                    const busy = actionBusy === `docker:${ctr.name}`;
                    const logSelected = selectedDockerContainer === ctr.name;
                    const uptimeLabel = ctr.uptime
                      ? formatDockerUptime(ctr.uptime, undefined, ctr.status) ?? ctr.uptime
                      : null;
                    const ports = ctr.ports ?? [];
                    return (
                      <tr
                        key={`${ctr.id}-${ctr.name}`}
                        className={`transition-colors ${
                          logSelected
                            ? 'bg-[#F5C518]/10'
                            : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
                        }`}
                      >
                        <td className="py-3 px-4 text-zinc-500">{ctr.id.slice(0, 12)}</td>
                        <td className="py-3 px-4 font-sans">
                          <button
                            type="button"
                            onClick={() => setSelectedDockerContainer(ctr.name)}
                            className="font-bold text-zinc-950 dark:text-zinc-100 hover:underline decoration-[#F5C518] decoration-2 underline-offset-4"
                          >
                            {ctr.name}
                          </button>
                        </td>
                        <td className="py-3 px-3 text-zinc-600 dark:text-zinc-300 max-w-[200px] truncate">
                          {ctr.image}
                        </td>
                        <td className="py-3 px-3">
                          {ports.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1 max-w-[200px]">
                              {ports.slice(0, 4).map((portStr) => (
                                <span
                                  key={portStr}
                                  className="inline-flex items-center px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-[10px] text-zinc-700 dark:text-zinc-300"
                                  title={portStr}
                                >
                                  {formatPortBadge(portStr)}
                                </span>
                              ))}
                              {ports.length > 4 && (
                                <span
                                  className="text-[10px] text-zinc-500 dark:text-zinc-400"
                                  title={ports.join(', ')}
                                >
                                  +{ports.length - 4}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-zinc-400 dark:text-zinc-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div
                            className={`font-bold ${
                              isRunning
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : ctr.status === 'paused'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-zinc-500'
                            }`}
                          >
                            {ctr.status}
                          </div>
                          {uptimeLabel && (
                            <div
                              className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400"
                              title={isRunning ? `Sudah berjalan ${uptimeLabel}` : uptimeLabel}
                            >
                              <Clock className="w-3 h-3 shrink-0" />
                              <span>{uptimeLabel}</span>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right">{ctr.cpuPercent.toFixed(1)}%</td>
                        <td className="py-3 px-3 text-right font-bold">{ctr.memoryMb} MB</td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setSelectedDockerContainer(ctr.name)}
                              className={`px-2 py-1 text-[11px] font-sans font-bold rounded-lg border ${
                                logSelected
                                  ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                                  : 'neo-btn-secondary'
                              }`}
                              title="Lihat log container"
                            >
                              Log
                            </button>
                            {isRunning ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runToolAction(`docker:${ctr.name}`, {
                                      tool: 'docker',
                                      action: 'restart',
                                      targetId: ctr.name,
                                    })
                                  }
                                  className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                  title="Restart container"
                                >
                                  <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void runToolAction(`docker:${ctr.name}`, {
                                      tool: 'docker',
                                      action: 'stop',
                                      targetId: ctr.name,
                                    })
                                  }
                                  className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                  title="Matikan container"
                                >
                                  <Square className="w-3 h-3 fill-current" />
                                  <span>Stop</span>
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void runToolAction(`docker:${ctr.name}`, {
                                    tool: 'docker',
                                    action: 'start',
                                    targetId: ctr.name,
                                  })
                                }
                                className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                <Play className="w-3 h-3 fill-current" />
                                <span>Jalankan</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {dockerContainers.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center font-sans text-zinc-500">
                        Belum ada container Docker terdeteksi pada server ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}

          {/* Docker Container Log Viewer */}
          <div ref={dockerLogsSectionRef} className="neo-card rounded-2xl overflow-hidden scroll-mt-20">
            <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-1.5">
                  <Terminal className="w-4 h-4" />
                  <span>Log Container Docker</span>
                </h3>
                <select
                  value={selectedDockerContainer}
                  onChange={(e) => handleSelectDockerContainer(e.target.value)}
                  className="px-2.5 py-1 text-xs font-mono font-bold bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg"
                >
                  {dockerContainers.length === 0 && <option value="">Tidak ada container</option>}
                  {dockerContainers.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.status})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={dockerLogQuery}
                    onChange={(e) => setDockerLogQuery(e.target.value)}
                    placeholder="Filter log container..."
                    className="pl-8 pr-3 py-1 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg w-44"
                  />
                </div>
                <select
                  value={dockerLogLimit}
                  onChange={(e) => setDockerLogLimit(Number(e.target.value))}
                  className="px-2 py-1 text-xs font-mono bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg"
                >
                  <option value={50}>50 baris</option>
                  <option value={120}>120 baris</option>
                  <option value={300}>300 baris</option>
                </select>
                <button
                  type="button"
                  onClick={() => void fetchDockerLogs(false)}
                  className="neo-btn-secondary p-1.5 rounded-lg"
                  title="Segarkan log container"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingDockerLogs ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            <div className="px-5 py-2 bg-[#FAF9F6] dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-zinc-500">
              <span>{dockerLogs?.pathLabel ?? 'docker logs'}</span>
              <div className="flex items-center gap-3">
                {dockerLogs?.stats &&
                  Object.entries(dockerLogs.stats).map(([k, v]) => (
                    <span key={k}>
                      <strong className="text-zinc-900 dark:text-zinc-100">{k}</strong>: {v}
                    </span>
                  ))}
              </div>
            </div>

            <div className="p-4 bg-zinc-950 text-zinc-200 font-mono text-[11px] leading-relaxed max-h-[340px] overflow-y-auto space-y-1">
              {(dockerLogs?.lines ?? []).map((line, i) => {
                const low = line.toLowerCase();
                return (
                  <div
                    key={`${i}-${line.slice(0, 12)}`}
                    className={`whitespace-pre-wrap break-all ${
                      low.includes('error') || low.includes('fatal') || low.includes('panic') || low.includes('crit')
                        ? 'text-red-300'
                        : low.includes('warn')
                        ? 'text-amber-300'
                        : 'text-zinc-200'
                    }`}
                  >
                    {line}
                  </div>
                );
              })}
              {(dockerLogs?.lines ?? []).length === 0 && (
                <p className="text-zinc-500 text-center py-8">
                  {selectedDockerContainer
                    ? 'Belum ada baris log yang cocok atau container belum menghasilkan output log.'
                    : 'Pilih container Docker di atas untuk memantau log.'}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
