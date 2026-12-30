import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  AlertTriangle,
  Clock,
  Eraser,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Unlock,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import type { ServerNodeSummary, TerminalSecurityConfig } from '../types/system';
import { detectDangerousCommand } from '../utils/terminalGuard';
import { useI18n } from '../i18n';

interface TerminalViewProps {
  clusterNodes: ServerNodeSummary[];
  selectedNodeId: string;
  onSelectNodeId: (nodeId: string) => void;
  authToken: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  terminalToken: string | null;
  terminalTokenExpiresAt: number | null;
  onTerminalUnlock: (token: string, expiresAt: number) => void;
  onTerminalLock: () => void;
  onOpenAgentScript?: (node: ServerNodeSummary) => void;
}

type ConnectionState =
  | 'connecting'
  | 'waiting_agent'
  | 'waiting_agent_update'
  | 'connected'
  | 'pull_unsupported'
  | 'terminal_disabled'
  | 'idle_timeout'
  | 'disconnected'
  | 'error';

const DEFAULT_SECURITY_CONFIG: TerminalSecurityConfig = {
  requireReauth: true,
  unlockDurationMinutes: 15,
  idleTimeoutMinutes: 10,
  commandGuardEnabled: true,
};

const QUICK_COMMANDS: { labelId: string; labelEn: string; cmd: string }[] = [
  { labelId: 'Disk (df -h)', labelEn: 'Disk (df -h)', cmd: 'df -h\r' },
  { labelId: 'RAM (free -h)', labelEn: 'RAM (free -h)', cmd: 'free -h\r' },
  { labelId: 'Uptime & Load', labelEn: 'Uptime & Load', cmd: 'uptime\r' },
  { labelId: 'Docker PS', labelEn: 'Docker PS', cmd: 'docker ps\r' },
  { labelId: 'PM2 Status', labelEn: 'PM2 Status', cmd: 'pm2 status\r' },
  { labelId: 'Log Agent', labelEn: 'Agent Logs', cmd: 'journalctl -u jagaku-agent -n 30 --no-pager\r' },
];

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const TerminalView: React.FC<TerminalViewProps> = ({
  clusterNodes,
  selectedNodeId,
  onSelectNodeId,
  authToken,
  authFetch,
  terminalToken,
  terminalTokenExpiresAt,
  onTerminalUnlock,
  onTerminalLock,
  onOpenAgentScript,
}) => {
  const { pick } = useI18n();
  const selectedNode = useMemo(
    () => clusterNodes.find((n) => n.id === selectedNodeId) ?? clusterNodes[0] ?? null,
    [clusterNodes, selectedNodeId]
  );

  const activeNodeId = selectedNode?.id ?? 'local-node';
  const nodeTerminalDisabled = selectedNode?.thresholds?.terminalEnabled === false;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const clientLineBufRef = useRef<string>('');

  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const [statusMessage, setStatusMessage] = useState<string>(() =>
    pick('Menghubungkan sesi terminal...', 'Connecting terminal session...')
  );
  const [reconnectNonce, setReconnectNonce] = useState(0);

  // Security states
  const [secConfig, setSecConfig] = useState<TerminalSecurityConfig>(DEFAULT_SECURITY_CONFIG);
  const [secLoaded, setSecLoaded] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [blockedAlert, setBlockedAlert] = useState<{ command: string; reason: string } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Security settings modal state
  const [showSecModal, setShowSecModal] = useState(false);
  const [draftSec, setDraftSec] = useState<TerminalSecurityConfig>(DEFAULT_SECURITY_CONFIG);
  const [secSavePassword, setSecSavePassword] = useState('');
  const [secSaveBusy, setSecSaveBusy] = useState(false);
  const [secSaveError, setSecSaveError] = useState('');

  const secConfigRef = useRef(secConfig);
  useEffect(() => {
    secConfigRef.current = secConfig;
  }, [secConfig]);

  const onTerminalLockRef = useRef(onTerminalLock);
  useEffect(() => {
    onTerminalLockRef.current = onTerminalLock;
  }, [onTerminalLock]);

  const selectedNodeRef = useRef(selectedNode);
  useEffect(() => {
    selectedNodeRef.current = selectedNode;
  }, [selectedNode]);

  const fetchSecurityConfig = useCallback(async () => {
    try {
      const res = await authFetch('/api/terminal/security');
      if (res.ok) {
        const data = (await res.json()) as { config?: TerminalSecurityConfig };
        if (data.config) {
          setSecConfig(data.config);
          setDraftSec(data.config);
        }
      }
    } catch {
      // use defaults
    } finally {
      setSecLoaded(true);
    }
  }, [authFetch]);

  useEffect(() => {
    void fetchSecurityConfig();
  }, [fetchSecurityConfig]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const isTerminalUnlocked = useMemo(() => {
    if (!secConfig.requireReauth) return true;
    if (!terminalToken || !terminalTokenExpiresAt) return false;
    return nowMs < terminalTokenExpiresAt;
  }, [secConfig.requireReauth, terminalToken, terminalTokenExpiresAt, nowMs]);

  useEffect(() => {
    if (
      secConfig.requireReauth &&
      terminalToken &&
      terminalTokenExpiresAt &&
      nowMs >= terminalTokenExpiresAt
    ) {
      onTerminalLock();
    }
  }, [secConfig.requireReauth, terminalToken, terminalTokenExpiresAt, nowMs, onTerminalLock]);

  const canConnect = secLoaded && !nodeTerminalDisabled && isTerminalUnlocked;

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockPassword.trim()) {
      setUnlockError(pick('Masukkan kata sandi admin.', 'Enter admin password.'));
      return;
    }
    setUnlockBusy(true);
    setUnlockError('');
    try {
      const res = await authFetch('/api/terminal/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: unlockPassword }),
      });
      const data = (await res.json()) as {
        terminalToken?: string;
        expiresAt?: number;
        error?: string;
      };
      if (!res.ok || !data.terminalToken || !data.expiresAt) {
        throw new Error(data.error ?? pick('Verifikasi kata sandi gagal.', 'Password verification failed.'));
      }
      setUnlockPassword('');
      onTerminalUnlock(data.terminalToken, data.expiresAt);
      setReconnectNonce((n) => n + 1);
    } catch (err) {
      setUnlockError((err as Error).message);
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleLockTerminal = async () => {
    try {
      await authFetch('/api/terminal/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ terminalToken }),
      });
    } catch {
      // ignore network error on lock
    }
    onTerminalLock();
    setBlockedAlert(null);
  };

  const handleSaveSecuritySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secSavePassword.trim()) {
      setSecSaveError(
        pick(
          'Masukkan kata sandi admin untuk menyimpan kebijakan keamanan.',
          'Enter admin password to save security policy.'
        )
      );
      return;
    }
    setSecSaveBusy(true);
    setSecSaveError('');
    try {
      const res = await authFetch('/api/terminal/security', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...draftSec,
          password: secSavePassword,
        }),
      });
      const data = (await res.json()) as { config?: TerminalSecurityConfig; error?: string };
      if (!res.ok || !data.config) {
        throw new Error(
          data.error ??
            pick(
              'Gagal menyimpan kebijakan keamanan terminal.',
              'Failed to save terminal security policy.'
            )
        );
      }
      setSecConfig(data.config);
      setDraftSec(data.config);
      setSecSavePassword('');
      setShowSecModal(false);
      setReconnectNonce((n) => n + 1);
    } catch (err) {
      setSecSaveError((err as Error).message);
    } finally {
      setSecSaveBusy(false);
    }
  };

  const filterAndSendInput = useCallback((raw: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    lastActivityRef.current = Date.now();
    const guardOn = secConfigRef.current.commandGuardEnabled;

    if (!guardOn) {
      ws.send(JSON.stringify({ type: 'input', data: raw }));
      return;
    }

    let safeChunk = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '\u001b') {
        let seq = ch;
        if (raw[i + 1] === '[') {
          seq += '[';
          i += 2;
          while (i < raw.length) {
            seq += raw[i];
            if (/[A-Za-z~]/.test(raw[i])) break;
            i++;
          }
        }
        safeChunk += seq;
        continue;
      }

      if (ch === '\r' || ch === '\n') {
        const cmd = clientLineBufRef.current.trim();
        clientLineBufRef.current = '';
        const hit = cmd.length > 0 ? detectDangerousCommand(cmd) : null;
        if (hit) {
          if (safeChunk) {
            ws.send(JSON.stringify({ type: 'input', data: safeChunk }));
            safeChunk = '';
          }
          ws.send(JSON.stringify({ type: 'input', data: '\u0003' }));
          setBlockedAlert({ command: cmd, reason: hit.reason });
          xtermRef.current?.writeln(
            `\r\n\x1b[1;31m🛡 [DIBLOKIR PENGAMAN TERMINAL]\x1b[0m ${hit.reason}: "${cmd}"\r`
          );
          return;
        }
        safeChunk += ch;
        if (ch === '\r' && raw[i + 1] === '\n') {
          safeChunk += '\n';
          i++;
        }
        continue;
      }

      if (ch === '\u007f' || ch === '\b') {
        clientLineBufRef.current = clientLineBufRef.current.slice(0, -1);
      } else if (ch === '\u0003' || ch === '\u0015') {
        clientLineBufRef.current = '';
      } else if (ch >= ' ' && clientLineBufRef.current.length < 320) {
        clientLineBufRef.current += ch;
      }
      safeChunk += ch;
    }

    if (safeChunk.length > 0) {
      ws.send(JSON.stringify({ type: 'input', data: safeChunk }));
    }
  }, []);

  const sendInput = useCallback(
    (data: string) => {
      filterAndSendInput(data);
      xtermRef.current?.focus();
    },
    [filterAndSendInput]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!canConnect || !el || !authToken || !activeNodeId) return;

    const currentNode = selectedNodeRef.current;
    const nodeLabel = currentNode?.name ?? activeNodeId;
    const nodeModeLabel = (currentNode?.mode ?? 'local').toUpperCase();

    setConnState('connecting');
    setStatusMessage(`Menghubungkan ke ${nodeLabel}...`);
    setBlockedAlert(null);
    lastActivityRef.current = Date.now();
    clientLineBufRef.current = '';

    const term = new XTerm({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily:
        '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.35,
      scrollback: 3000,
      theme: {
        background: '#09090b',
        foreground: '#f4f4f5',
        cursor: '#F5C518',
        cursorAccent: '#09090b',
        selectionBackground: '#F5C51844',
        black: '#18181b',
        red: '#ef4444',
        green: '#22c55e',
        yellow: '#F5C518',
        blue: '#3b82f6',
        magenta: '#a855f7',
        cyan: '#06b6d4',
        white: '#f4f4f5',
        brightBlack: '#71717a',
        brightRed: '#f87171',
        brightGreen: '#4ade80',
        brightYellow: '#fde047',
        brightBlue: '#60a5fa',
        brightMagenta: '#c084fc',
        brightCyan: '#22d3ee',
        brightWhite: '#ffffff',
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    try {
      fitAddon.fit();
    } catch {
      // ignore initial fit if zero dimensions
    }

    xtermRef.current = term;
    fitAddonRef.current = fitAddon;

    term.writeln(
      `\x1b[1;33mjagAku Terminal\x1b[0m — Target: \x1b[1;37m${nodeLabel}\x1b[0m (${nodeModeLabel})`
    );

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${wsProtocol}//${window.location.host}/ws/terminal`);
    wsRef.current = ws;

    let disposed = false;
    let terminalState: ConnectionState = 'connecting';

    ws.onopen = () => {
      if (disposed) return;
      try {
        fitAddon.fit();
      } catch {
        // ignore
      }
      ws.send(
        JSON.stringify({
          type: 'auth',
          token: authToken,
          terminalToken: terminalToken ?? undefined,
          nodeId: activeNodeId,
          cols: term.cols || 100,
          rows: term.rows || 30,
        })
      );
    };

    ws.onmessage = (event) => {
      if (disposed) return;
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          data?: string;
          state?: ConnectionState;
          message?: string;
          command?: string;
          reason?: string;
          code?: number;
        };
        if (msg.type === 'outputB64' && typeof msg.data === 'string') {
          term.write(decodeBase64ToBytes(msg.data));
        } else if (msg.type === 'status') {
          const nextState = msg.state ?? 'connected';
          terminalState = nextState;
          setConnState(nextState);
          if (msg.message) {
            setStatusMessage(msg.message);
            if (nextState === 'connected') {
              term.writeln(`\x1b[32m● ${msg.message}\x1b[0m\r`);
              term.focus();
            } else if (nextState === 'waiting_agent') {
              term.writeln(`\x1b[33m◌ ${msg.message}\x1b[0m`);
            } else if (nextState === 'waiting_agent_update' || nextState === 'pull_unsupported') {
              term.writeln(`\x1b[33m⚠ ${msg.message}\x1b[0m`);
            }
          }
        } else if (msg.type === 'auth_required') {
          onTerminalLockRef.current();
        } else if (msg.type === 'idle_timeout') {
          terminalState = 'idle_timeout';
          setConnState('idle_timeout');
          const msgTxt = msg.message || 'Sesi terminal ditutup otomatis karena idle timeout.';
          setStatusMessage(msgTxt);
          term.writeln(`\r\n\x1b[33m⏱ ${msgTxt}\x1b[0m`);
        } else if (msg.type === 'security_block') {
          const reason = msg.reason || 'Perintah diblokir oleh Pengaman Terminal';
          const cmd = msg.command || '';
          setBlockedAlert({ command: cmd, reason });
          term.writeln(`\r\n\x1b[1;31m🛡 [DIBLOKIR PENGAMAN TERMINAL]\x1b[0m ${reason}: "${cmd}"\r`);
        } else if (msg.type === 'error') {
          terminalState = msg.state === 'terminal_disabled' ? 'terminal_disabled' : 'error';
          setConnState(terminalState);
          const errText = msg.message || 'Terjadi kesalahan koneksi terminal.';
          setStatusMessage(errText);
          term.writeln(`\r\n\x1b[31m✖ ${errText}\x1b[0m`);
        } else if (msg.type === 'exit') {
          terminalState = 'disconnected';
          setConnState('disconnected');
          setStatusMessage(`Sesi shell berakhir (exit code ${msg.code ?? 0}).`);
          term.writeln(`\r\n\x1b[90m[Sesi shell selesai — kode keluar ${msg.code ?? 0}]\x1b[0m`);
        }
      } catch {
        // ignore malformed message
      }
    };

    ws.onerror = () => {
      if (disposed) return;
      terminalState = 'error';
      setConnState('error');
      setStatusMessage('Koneksi WebSocket terminal gagal.');
    };

    ws.onclose = (ev) => {
      if (disposed) return;
      if (
        terminalState === 'error' ||
        terminalState === 'pull_unsupported' ||
        terminalState === 'terminal_disabled' ||
        terminalState === 'idle_timeout'
      ) {
        return;
      }
      terminalState = 'disconnected';
      setConnState('disconnected');
      const reasonText = ev.reason
        ? `Koneksi terputus: ${ev.reason}`
        : ev.code && ev.code !== 1000 && ev.code !== 1005
        ? `Koneksi WebSocket terputus (kode ${ev.code}).`
        : 'Koneksi terminal terputus.';
      setStatusMessage(reasonText);
      term.writeln(`\r\n\x1b[90m[${reasonText}]\x1b[0m`);
    };

    const dataDisposable = term.onData((data) => {
      filterAndSendInput(data);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (disposed) return;
      try {
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'resize',
              cols: term.cols,
              rows: term.rows,
            })
          );
        }
      } catch {
        // ignore
      }
    });
    resizeObserver.observe(el);

    return () => {
      disposed = true;
      resizeObserver.disconnect();
      dataDisposable.dispose();
      wsRef.current = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      term.dispose();
      xtermRef.current = null;
      fitAddonRef.current = null;
    };
  }, [
    canConnect,
    activeNodeId,
    authToken,
    terminalToken,
    reconnectNonce,
    filterAndSendInput,
  ]);

  const badgeClass =
    connState === 'connected'
      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/40'
      : connState === 'error' || connState === 'disconnected' || connState === 'terminal_disabled'
      ? 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/40'
      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40';

  const badgeLabel =
    nodeTerminalDisabled || connState === 'terminal_disabled'
      ? pick('Dinonaktifkan', 'Disabled')
      : !isTerminalUnlocked
      ? pick('Terkunci', 'Locked')
      : connState === 'connected'
      ? pick('Terhubung', 'Connected')
      : connState === 'waiting_agent'
      ? pick('Menunggu Agen', 'Waiting for Agent')
      : connState === 'waiting_agent_update'
      ? pick('Perlu Update Agen', 'Agent Update Needed')
      : connState === 'pull_unsupported'
      ? pick('Mode Pull', 'Pull Mode')
      : connState === 'idle_timeout'
      ? 'Idle Timeout'
      : connState === 'error'
      ? pick('Gagal', 'Error')
      : connState === 'disconnected'
      ? pick('Terputus', 'Disconnected')
      : pick('Menghubungkan', 'Connecting');

  const idleRemainingMs =
    secConfig.idleTimeoutMinutes > 0 && connState === 'connected'
      ? Math.max(0, lastActivityRef.current + secConfig.idleTimeoutMinutes * 60_000 - nowMs)
      : null;

  const unlockRemainingMs =
    secConfig.requireReauth && terminalTokenExpiresAt
      ? Math.max(0, terminalTokenExpiresAt - nowMs)
      : null;

  return (
    <div className="space-y-4">
      {/* Server Switcher & Session Toolbar */}
      <div className="neo-card rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#F5C518] border-2 border-zinc-950 flex items-center justify-center shrink-0">
              <Terminal className="w-4 h-4 text-zinc-950" />
            </div>
            <div>
              <h3 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50">
                {pick('Akses Terminal Server (PTY)', 'Server Terminal Access (PTY)')}
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {pick(
                  'Shell interaktif dengan verifikasi kata sandi, auto-idle timeout, & guard perintah',
                  'Interactive shell with password re-auth, auto-idle timeout, & command guard'
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {idleRemainingMs !== null && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 text-[11px] font-mono text-zinc-700 dark:text-zinc-300"
                title={pick(
                  'Sisa waktu sebelum terminal otomatis putus jika tidak ada aktivitas',
                  'Remaining time before terminal auto-disconnects on inactivity'
                )}
              >
                <Clock className="w-3 h-3 text-[#D99B00]" />
                <span>Idle {formatCountdown(idleRemainingMs)}</span>
              </span>
            )}

            {unlockRemainingMs !== null && isTerminalUnlocked && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 text-[11px] font-mono text-emerald-700 dark:text-emerald-300"
                title={pick('Sisa masa buka kunci sesi terminal', 'Remaining terminal unlock duration')}
              >
                <Unlock className="w-3 h-3" />
                <span>{formatCountdown(unlockRemainingMs)}</span>
              </span>
            )}

            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${badgeClass}`}
            >
              {connState === 'connected' && canConnect ? (
                <Wifi className="w-3 h-3" />
              ) : (
                <WifiOff className="w-3 h-3" />
              )}
              <span>{badgeLabel}</span>
            </span>

            {secConfig.requireReauth && isTerminalUnlocked && (
              <button
                type="button"
                onClick={() => void handleLockTerminal()}
                className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-xl text-red-600 dark:text-red-400"
                title={pick(
                  'Kunci kembali terminal & putuskan sesi aktif',
                  'Re-lock terminal & disconnect active session'
                )}
              >
                <Lock className="w-3.5 h-3.5" />
                <span>{pick('Kunci', 'Lock')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setDraftSec(secConfig);
                setSecSavePassword('');
                setSecSaveError('');
                setShowSecModal(true);
              }}
              className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-xl"
              title={pick('Pengaturan Keamanan Terminal', 'Terminal Security Settings')}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#D99B00] dark:text-[#F5C518]" />
              <span>{pick('Keamanan', 'Security')}</span>
            </button>

            <button
              type="button"
              onClick={() => sendInput('\x03')}
              disabled={!canConnect || connState !== 'connected'}
              className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-xl disabled:opacity-40"
              title={pick('Kirim sinyal interrupt (Ctrl+C)', 'Send interrupt signal (Ctrl+C)')}
            >
              Ctrl+C
            </button>
            <button
              type="button"
              onClick={() => {
                xtermRef.current?.clear();
                xtermRef.current?.focus();
              }}
              disabled={!canConnect}
              className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-xl disabled:opacity-40"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>{pick('Bersihkan', 'Clear')}</span>
            </button>
            <button
              type="button"
              disabled={!canConnect}
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="neo-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-40"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{pick('Hubungkan Ulang', 'Reconnect')}</span>
            </button>
          </div>
        </div>

        {/* Server Tabs */}
        <div className="flex flex-wrap items-center gap-2">
          {clusterNodes.map((node) => {
            const active = node.id === activeNodeId;
            const disabled = node.thresholds.terminalEnabled === false;
            const dotClass =
              node.status === 'disabled' || node.disabled
                ? 'bg-zinc-400'
                : node.status === 'offline'
                ? 'bg-red-500'
                : node.status === 'warning' || node.status === 'critical'
                ? 'bg-amber-500'
                : 'bg-emerald-500';
            return (
              <button
                key={node.id}
                type="button"
                onClick={() => onSelectNodeId(node.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 border-2 transition-all ${
                  active
                    ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                    : 'bg-[#FAF9F6] dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-500'
                } ${disabled ? 'opacity-70' : ''}`}
              >
                <span className={`w-2 h-2 rounded-full ${dotClass}`} />
                <Server className="w-3.5 h-3.5 shrink-0" />
                <span>{node.name}</span>
                {disabled && <Lock className="w-3 h-3 text-red-600 dark:text-red-400 shrink-0" />}
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                    active
                      ? 'bg-zinc-950/15 text-zinc-950'
                      : 'bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {node.mode.toUpperCase()}
                </span>
              </button>
            );
          })}
        </div>

        {/* Quick Commands */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-zinc-500 mr-1">
            <Zap className="w-3 h-3 text-[#D99B00]" />
            <span>{pick('Perintah Cepat:', 'Quick Commands:')}</span>
          </span>
          {QUICK_COMMANDS.map((q) => (
            <button
              key={q.cmd}
              type="button"
              disabled={!canConnect || connState !== 'connected'}
              onClick={() => sendInput(q.cmd)}
              className="px-2 py-1 text-[11px] font-mono font-bold rounded-lg bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-300 dark:border-zinc-700 hover:border-zinc-900 dark:hover:border-zinc-500 disabled:opacity-40 transition-colors"
            >
              {pick(q.labelId, q.labelEn)}
            </button>
          ))}
        </div>
      </div>

      {/* Blocked Dangerous Command Alert Banner */}
      {blockedAlert && (
        <div className="neo-card rounded-2xl p-4 bg-red-50 dark:bg-red-950/40 border-red-400 dark:border-red-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-red-900 dark:text-red-200">
            <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {pick(
                  'Perintah Berisiko Tinggi Diblokir oleh Command Guard',
                  'High-Risk Command Blocked by Command Guard'
                )}
              </p>
              <p className="text-[11px] text-red-800 dark:text-red-300 mt-0.5">
                {blockedAlert.reason} — <code className="font-mono font-bold">{blockedAlert.command}</code>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBlockedAlert(null)}
            className="p-1 rounded-lg hover:bg-red-200/60 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300 shrink-0"
            aria-label={pick('Tutup peringatan', 'Dismiss warning')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Warning banner when remote agent needs script update */}
      {canConnect && connState === 'waiting_agent_update' && selectedNode?.mode === 'push' && (
        <div className="neo-card rounded-2xl p-4 bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {pick(
                  'Agen Remote Belum Merespons Sesi Terminal',
                  'Remote Agent Has Not Responded to Terminal Session'
                )}
              </p>
              <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5">
                {pick(
                  'Pastikan agen pada',
                  'Ensure the agent on'
                )}{' '}
                <strong>{selectedNode.name}</strong>{' '}
                {pick(
                  'sedang online dan sudah menggunakan skrip Push Agent terbaru yang mendukung PTY Relay.',
                  'is online and running the latest Push Agent script with PTY Relay support.'
                )}
              </p>
            </div>
          </div>
          {onOpenAgentScript && (
            <button
              type="button"
              onClick={() => onOpenAgentScript(selectedNode)}
              className="neo-btn-primary px-3 py-1.5 text-xs font-bold rounded-xl shrink-0"
            >
              {pick('Buka Skrip Agent Terbaru', 'Open Latest Agent Script')}
            </button>
          )}
        </div>
      )}

      {/* Terminal Screen OR Security Lock / Disabled Gate */}
      {nodeTerminalDisabled ? (
        <div className="neo-card rounded-2xl p-8 sm:p-12 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-red-50 dark:bg-red-950/50 border-2 border-red-500 flex items-center justify-center">
            <Lock className="w-6 h-6 text-red-600 dark:text-red-400" />
          </div>
          <div className="max-w-md mx-auto space-y-1.5">
            <h4 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
              {pick('Akses Terminal Dinonaktifkan untuk', 'Terminal Access Disabled for')}{' '}
              {selectedNode?.name}
            </h4>
            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {pick(
                'Administrator menonaktifkan akses Web Terminal (PTY) pada server ini. Aktifkan kembali melalui menu',
                'An administrator disabled Web Terminal (PTY) access on this server. Re-enable it via'
              )}{' '}
              <strong>
                {pick('Monitor Sistem → Pengaturan Server', 'System Monitor → Server Settings')}
              </strong>{' '}
              {pick('jika dibutuhkan.', 'if needed.')}
            </p>
          </div>
        </div>
      ) : !isTerminalUnlocked ? (
        <div className="neo-card rounded-2xl p-6 sm:p-10">
          <form onSubmit={handleUnlockSubmit} className="max-w-md mx-auto space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#F5C518] border-2 border-zinc-950 shadow-[2px_2px_0px_#18181b] flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5 text-zinc-950" />
              </div>
              <div>
                <h4 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  {pick('Verifikasi Kata Sandi Terminal', 'Terminal Password Verification')}
                </h4>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {pick(
                    `Masukkan kata sandi akun admin jagAku untuk membuka shell PTY (${secConfig.unlockDurationMinutes} menit)`,
                    `Enter your jagAku admin password to unlock PTY shell (${secConfig.unlockDurationMinutes} min)`
                  )}
                </p>
              </div>
            </div>

            {unlockError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-xs font-bold text-red-700 dark:text-red-300">
                {unlockError}
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5">
                {pick('Kata Sandi Admin', 'Admin Password')}
              </label>
              <input
                type="password"
                autoFocus
                required
                value={unlockPassword}
                onChange={(e) => setUnlockPassword(e.target.value)}
                placeholder={pick('Masukkan kata sandi login...', 'Enter login password...')}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>
                {pick('Idle Auto-Putus:', 'Idle Auto-Disconnect:')}{' '}
                <strong className="text-zinc-800 dark:text-zinc-200">
                  {secConfig.idleTimeoutMinutes > 0
                    ? `${secConfig.idleTimeoutMinutes} ${pick('menit', 'min')}`
                    : pick('Nonaktif', 'Off')}
                </strong>
              </span>
              <span>
                Command Guard:{' '}
                <strong className="text-zinc-800 dark:text-zinc-200">
                  {secConfig.commandGuardEnabled ? pick('Aktif', 'Enabled') : pick('Nonaktif', 'Off')}
                </strong>
              </span>
            </div>

            <button
              type="submit"
              disabled={unlockBusy}
              className="neo-btn-primary w-full py-2.5 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Unlock className="w-4 h-4" />
              <span>
                {unlockBusy
                  ? pick('Memverifikasi...', 'Verifying...')
                  : `${pick('Buka Terminal', 'Unlock Terminal')} (${selectedNode?.name ?? 'Node'})`}
              </span>
            </button>
          </form>
        </div>
      ) : (
        <div className="neo-card rounded-2xl overflow-hidden bg-zinc-950 border-2 border-zinc-900">
          <div className="px-4 py-2 bg-zinc-900 border-b border-zinc-800 flex items-center justify-between text-[11px] font-mono text-zinc-400">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-red-500/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400/80" />
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80" />
              </span>
              <span className="text-zinc-300 font-bold ml-1">
                {selectedNode ? `${selectedNode.name} (${selectedNode.id})` : 'local-node'}
              </span>
              {secConfig.commandGuardEnabled && (
                <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[10px]">
                  <ShieldCheck className="w-3 h-3" /> {pick('Guard Aktif', 'Guard On')}
                </span>
              )}
            </div>
            <span className="truncate max-w-[340px] text-zinc-400">{statusMessage}</span>
          </div>

          <div
            ref={containerRef}
            onClick={() => xtermRef.current?.focus()}
            className="w-full h-[520px] sm:h-[580px] p-3 bg-[#09090b] cursor-text"
          />
        </div>
      )}

      {/* Terminal Security Settings Modal */}
      {showSecModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#D99B00] dark:text-[#F5C518]" />
                <span>{pick('Kebijakan Keamanan Terminal', 'Terminal Security Policy')}</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowSecModal(false)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSecuritySettings} className="space-y-4 text-xs">
              {secSaveError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 font-bold">
                  {secSaveError}
                </div>
              )}

              <label className="flex items-start gap-2.5 cursor-pointer p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                <input
                  type="checkbox"
                  checked={draftSec.requireReauth}
                  onChange={(e) => setDraftSec((p) => ({ ...p, requireReauth: e.target.checked }))}
                  className="w-4 h-4 mt-0.5 accent-[#F5C518]"
                />
                <div>
                  <span className="font-bold text-zinc-900 dark:text-zinc-100 block">
                    {pick('Wajib Konfirmasi Kata Sandi Ulang', 'Require Password Re-authentication')}
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    {pick(
                      'Terminal tetap terkunci walaupun sesi "Ingat Saya" dashboard aktif.',
                      'Keep terminal locked even when dashboard "Remember Me" session is active.'
                    )}
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                <input
                  type="checkbox"
                  checked={draftSec.commandGuardEnabled}
                  onChange={(e) =>
                    setDraftSec((p) => ({ ...p, commandGuardEnabled: e.target.checked }))
                  }
                  className="w-4 h-4 mt-0.5 accent-[#F5C518]"
                />
                <div>
                  <span className="font-bold text-zinc-900 dark:text-zinc-100 block">
                    {pick(
                      'Command Guard (Blokir Perintah Destruktif)',
                      'Command Guard (Block Destructive Commands)'
                    )}
                  </span>
                  <span className="text-[11px] text-zinc-500">
                    {pick('Mencegah eksekusi perintah berbahaya seperti', 'Prevents dangerous commands like')}{' '}
                    <code className="font-mono">rm -rf /</code>, <code className="font-mono">mkfs</code>,{' '}
                    <code className="font-mono">dd of=/dev/</code>, fork bomb,{' '}
                    {pick('dan', 'and')} <code className="font-mono">shutdown/reboot</code>.
                  </span>
                </div>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    {pick('Durasi Unlock (Menit)', 'Unlock Duration (Min)')}
                  </label>
                  <select
                    value={draftSec.unlockDurationMinutes}
                    onChange={(e) =>
                      setDraftSec((p) => ({ ...p, unlockDurationMinutes: Number(e.target.value) }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  >
                    <option value={5}>{pick('5 menit', '5 min')}</option>
                    <option value={10}>{pick('10 menit', '10 min')}</option>
                    <option value={15}>{pick('15 menit', '15 min')}</option>
                    <option value={30}>{pick('30 menit', '30 min')}</option>
                    <option value={60}>{pick('60 menit', '60 min')}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    {pick('Auto-Putus Idle (Menit)', 'Idle Timeout (Min)')}
                  </label>
                  <select
                    value={draftSec.idleTimeoutMinutes}
                    onChange={(e) =>
                      setDraftSec((p) => ({ ...p, idleTimeoutMinutes: Number(e.target.value) }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  >
                    <option value={0}>{pick('Nonaktif', 'Disabled')}</option>
                    <option value={3}>{pick('3 menit', '3 min')}</option>
                    <option value={5}>{pick('5 menit', '5 min')}</option>
                    <option value={10}>{pick('10 menit', '10 min')}</option>
                    <option value={15}>{pick('15 menit', '15 min')}</option>
                    <option value={30}>{pick('30 menit', '30 min')}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                  {pick(
                    'Konfirmasi Kata Sandi Admin (Wajib untuk Menyimpan)',
                    'Admin Password Confirmation (Required to Save)'
                  )}
                </label>
                <input
                  type="password"
                  required
                  value={secSavePassword}
                  onChange={(e) => setSecSavePassword(e.target.value)}
                  placeholder={pick('Kata sandi akun admin...', 'Admin account password...')}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSecModal(false)}
                  className="neo-btn-secondary px-4 py-2 rounded-xl font-bold"
                >
                  {pick('Batal', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={secSaveBusy}
                  className="neo-btn-primary px-4 py-2 rounded-xl font-extrabold disabled:opacity-50"
                >
                  {secSaveBusy
                    ? pick('Menyimpan...', 'Saving...')
                    : pick('Simpan Kebijakan', 'Save Policy')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
