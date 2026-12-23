import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { verifySessionToken, verifyTerminalUnlockToken } from './authService.ts';
import { getNodeInfoForTerminal, verifyPushNodeToken } from './clusterService.ts';
import { recordServerActivity } from './auditService.ts';
import type { TerminalSecurityConfig } from '../src/types/system.ts';
import { detectDangerousCommand } from '../src/utils/terminalGuard.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TERMINAL_SEC_FILE = path.join(DATA_DIR, 'terminal-security.json');

const DEFAULT_TERMINAL_SECURITY: TerminalSecurityConfig = {
  requireReauth: true,
  unlockDurationMinutes: 15,
  idleTimeoutMinutes: 10,
  commandGuardEnabled: true,
};

let cachedTerminalSecurity: TerminalSecurityConfig | null = null;

function sanitizeTerminalSecurity(
  input: Partial<TerminalSecurityConfig> | null | undefined,
  fallback: TerminalSecurityConfig = DEFAULT_TERMINAL_SECURITY
): TerminalSecurityConfig {
  const clampInt = (val: unknown, min: number, max: number, fb: number) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fb;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  return {
    requireReauth:
      typeof input?.requireReauth === 'boolean' ? input.requireReauth : fallback.requireReauth,
    unlockDurationMinutes: clampInt(
      input?.unlockDurationMinutes,
      1,
      60,
      fallback.unlockDurationMinutes
    ),
    idleTimeoutMinutes: clampInt(input?.idleTimeoutMinutes, 0, 120, fallback.idleTimeoutMinutes),
    commandGuardEnabled:
      typeof input?.commandGuardEnabled === 'boolean'
        ? input.commandGuardEnabled
        : fallback.commandGuardEnabled,
  };
}

export async function getTerminalSecurityConfig(): Promise<TerminalSecurityConfig> {
  if (cachedTerminalSecurity) return { ...cachedTerminalSecurity };
  try {
    const raw = await fs.readFile(TERMINAL_SEC_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<TerminalSecurityConfig>;
    cachedTerminalSecurity = sanitizeTerminalSecurity(parsed);
    return { ...cachedTerminalSecurity };
  } catch {
    cachedTerminalSecurity = { ...DEFAULT_TERMINAL_SECURITY };
    return { ...cachedTerminalSecurity };
  }
}

export async function updateTerminalSecurityConfig(
  patch: Partial<TerminalSecurityConfig>
): Promise<TerminalSecurityConfig> {
  const current = await getTerminalSecurityConfig();
  const next = sanitizeTerminalSecurity(patch, current);
  cachedTerminalSecurity = next;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(TERMINAL_SEC_FILE, JSON.stringify(next, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
  return { ...next };
}

interface ActiveTerminalClient {
  ws: WebSocket;
  nodeId: string;
  username: string;
  closeWithNotice: (message: string, code?: number) => void;
}

const activeTerminalClients = new Set<ActiveTerminalClient>();

export function closeTerminalSessionsForUser(
  username: string,
  reason = 'Sesi terminal dikunci oleh pengguna.'
): void {
  for (const client of activeTerminalClients) {
    if (client.username === username) {
      client.closeWithNotice(reason, 4001);
    }
  }
}

export function closeTerminalSessionsForNode(
  nodeId: string,
  reason = 'Akses terminal untuk server ini dinonaktifkan oleh administrator.'
): void {
  for (const client of activeTerminalClients) {
    if (client.nodeId === nodeId) {
      client.closeWithNotice(reason, 4003);
    }
  }
}

function createTerminalInputProcessor(opts: {
  ws: WebSocket;
  nodeId: string;
  nodeName: string;
  username: string;
  sourceIp: string;
  commandGuardEnabled: boolean;
  onForwardInput: (safeChunk: string) => void;
}) {
  let lineBuf = '';

  const processSingleCharForBuffer = (ch: string) => {
    if (ch === '\u007f' || ch === '\b') {
      lineBuf = lineBuf.slice(0, -1);
    } else if (ch === '\u0003' || ch === '\u0015') {
      lineBuf = '';
    } else if (ch >= ' ' && lineBuf.length < 320) {
      lineBuf += ch;
    }
  };

  return (rawInput: string) => {
    let pendingForward = '';
    for (let i = 0; i < rawInput.length; i++) {
      const ch = rawInput[i];

      if (ch === '\u001b') {
        // Forward ANSI escape sequence (arrows, etc.) without polluting command buffer
        let seq = ch;
        if (rawInput[i + 1] === '[') {
          seq += '[';
          i += 2;
          while (i < rawInput.length) {
            seq += rawInput[i];
            if (/[A-Za-z~]/.test(rawInput[i])) break;
            i++;
          }
        }
        pendingForward += seq;
        continue;
      }

      if (ch === '\r' || ch === '\n') {
        const cmd = lineBuf.trim();
        lineBuf = '';

        // Skip duplicate \n right after \r
        if (ch === '\r' && rawInput[i + 1] === '\n') {
          // handle CRLF together
        }

        const blocked =
          opts.commandGuardEnabled && cmd.length > 0 ? detectDangerousCommand(cmd) : null;

        if (blocked) {
          // Cancel current buffered shell line via Ctrl+C instead of executing Enter
          if (pendingForward) {
            opts.onForwardInput(pendingForward);
            pendingForward = '';
          }
          opts.onForwardInput('\u0003');
          sendWsJson(opts.ws, {
            type: 'security_block',
            command: cmd.slice(0, 180),
            reason: blocked.reason,
          });
          void recordServerActivity({
            nodeId: opts.nodeId,
            nodeName: opts.nodeName,
            category: 'system',
            action: 'terminal_blocked',
            description: `Perintah berisiko tinggi diblokir oleh Pengaman Terminal (${blocked.reason}): ${cmd.slice(0, 200)}`,
            user: opts.username,
            sourceIp: opts.sourceIp,
          });
          return;
        }

        if (cmd.length > 0 && !cmd.startsWith('[')) {
          void recordServerActivity({
            nodeId: opts.nodeId,
            nodeName: opts.nodeName,
            category: 'system',
            action: 'terminal_cmd',
            description: `Menjalankan perintah via Web Terminal: ${cmd.slice(0, 240)}`,
            user: opts.username,
            sourceIp: opts.sourceIp,
          });
        }

        pendingForward += ch;
        if (ch === '\r' && rawInput[i + 1] === '\n') {
          pendingForward += '\n';
          i++;
        }
        continue;
      }

      processSingleCharForBuffer(ch);
      pendingForward += ch;
    }

    if (pendingForward.length > 0) {
      opts.onForwardInput(pendingForward);
    }
  };
}

const LOCAL_PTY_PYTHON = `
import base64, fcntl, json, os, pty, select, signal, struct, sys, termios

shell = os.environ.get("SHELL") or "/bin/bash"
if not os.path.exists(shell):
  shell = "/bin/bash" if os.path.exists("/bin/bash") else "/bin/sh"

cols = max(20, min(300, int(os.environ.get("TERM_COLS", "100"))))
rows = max(10, min(120, int(os.environ.get("TERM_ROWS", "30"))))

master_fd, slave_fd = pty.openpty()
fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

pid = os.fork()
if pid == 0:
  os.close(master_fd)
  os.setsid()
  try:
    fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
  except Exception:
    pass
  os.dup2(slave_fd, 0)
  os.dup2(slave_fd, 1)
  os.dup2(slave_fd, 2)
  if slave_fd > 2:
    os.close(slave_fd)
  os.environ["TERM"] = "xterm-256color"
  os.environ["COLORTERM"] = "truecolor"
  try:
    os.chdir(os.path.expanduser("~") or "/")
  except Exception:
    pass
  os.execvp(shell, [shell, "-i"])

os.close(slave_fd)
os.set_blocking(master_fd, False)
os.set_blocking(0, False)

in_buf = b""
exit_code = 0
alive = True

while alive:
  try:
    rlist, _, _ = select.select([master_fd, 0], [], [], 0.4)
  except Exception:
    break

  if master_fd in rlist:
    try:
      data = os.read(master_fd, 16384)
      if not data:
        alive = False
      else:
        sys.stdout.write(json.dumps({"t": "o", "d": base64.b64encode(data).decode("ascii")}) + "\\n")
        sys.stdout.flush()
    except BlockingIOError:
      pass
    except OSError:
      alive = False

  if 0 in rlist:
    try:
      chunk = os.read(0, 65536)
      if not chunk:
        alive = False
      else:
        in_buf += chunk
        while b"\\n" in in_buf:
          line, in_buf = in_buf.split(b"\\n", 1)
          if not line.strip():
            continue
          try:
            msg = json.loads(line.decode("utf-8", errors="replace"))
            t = msg.get("t")
            if t == "i":
              raw_in = base64.b64decode(msg.get("d", ""))
              if raw_in:
                os.write(master_fd, raw_in)
            elif t == "r":
              c = max(20, min(300, int(msg.get("c", cols))))
              r = max(10, min(120, int(msg.get("r", rows))))
              fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
          except Exception:
            pass
    except BlockingIOError:
      pass
    except OSError:
      alive = False

  try:
    wpid, status = os.waitpid(pid, os.WNOHANG)
    if wpid == pid:
      exit_code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
      alive = False
  except ChildProcessError:
    alive = False

while True:
  try:
    rlist, _, _ = select.select([master_fd], [], [], 0.05)
    if not rlist:
      break
    data = os.read(master_fd, 16384)
    if not data:
      break
    sys.stdout.write(json.dumps({"t": "o", "d": base64.b64encode(data).decode("ascii")}) + "\\n")
    sys.stdout.flush()
  except Exception:
    break

try:
  os.close(master_fd)
except Exception:
  pass
try:
  os.kill(pid, signal.SIGTERM)
except Exception:
  pass

sys.stdout.write(json.dumps({"t": "e", "c": exit_code}) + "\\n")
sys.stdout.flush()
`;

interface RemoteTerminalSession {
  sessionId: string;
  nodeId: string;
  nodeName: string;
  ws: WebSocket;
  cols: number;
  rows: number;
  pendingInputB64: string[];
  attached: boolean;
  active: boolean;
  createdAt: number;
  lastAgentSeenAt: number | null;
  waitWarningTimer: NodeJS.Timeout | null;
}

const remoteSessions = new Map<string, RemoteTerminalSession>();
const activeSessionByNode = new Map<string, string>();

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [sid, s] of remoteSessions.entries()) {
    if (!s.active && now - s.createdAt > 120_000) {
      remoteSessions.delete(sid);
    } else if (s.ws.readyState !== WebSocket.OPEN) {
      s.active = false;
      if (activeSessionByNode.get(s.nodeId) === sid) {
        activeSessionByNode.delete(s.nodeId);
      }
      if (s.waitWarningTimer) {
        clearTimeout(s.waitWarningTimer);
        s.waitWarningTimer = null;
      }
      if (now - s.createdAt > 120_000) {
        remoteSessions.delete(sid);
      }
    }
  }
}, 30_000);
cleanupTimer.unref();

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function clampCols(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 100;
  return Math.max(20, Math.min(300, Math.floor(n)));
}

function clampRows(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 30;
  return Math.max(10, Math.min(120, Math.floor(n)));
}

export function getPendingTerminalSessionId(nodeId: string): string | null {
  const sid = activeSessionByNode.get(nodeId);
  if (!sid) return null;
  const session = remoteSessions.get(sid);
  if (!session || !session.active || session.ws.readyState !== WebSocket.OPEN) {
    return null;
  }
  return sid;
}

export async function handleRemoteTerminalExchange(
  nodeId: string,
  token: string,
  body: {
    sessionId?: unknown;
    outputB64?: unknown;
    exited?: unknown;
    exitCode?: unknown;
  }
): Promise<{
  active: boolean;
  inputB64List: string[];
  cols: number;
  rows: number;
}> {
  await verifyPushNodeToken(nodeId, token);

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  const session = sessionId ? remoteSessions.get(sessionId) : undefined;

  if (
    !session ||
    session.nodeId !== nodeId ||
    !session.active ||
    session.ws.readyState !== WebSocket.OPEN ||
    activeSessionByNode.get(nodeId) !== sessionId
  ) {
    return { active: false, inputB64List: [], cols: 100, rows: 30 };
  }

  session.lastAgentSeenAt = Date.now();
  if (!session.attached) {
    session.attached = true;
    if (session.waitWarningTimer) {
      clearTimeout(session.waitWarningTimer);
      session.waitWarningTimer = null;
    }
    sendWsJson(session.ws, {
      type: 'status',
      state: 'connected',
      message: `Terhubung ke shell PTY ${session.nodeName} via Push Agent`,
    });
  }

  if (typeof body.outputB64 === 'string' && body.outputB64.length > 0) {
    sendWsJson(session.ws, {
      type: 'outputB64',
      data: body.outputB64,
    });
  }

  if (body.exited === true) {
    session.active = false;
    if (activeSessionByNode.get(nodeId) === sessionId) {
      activeSessionByNode.delete(nodeId);
    }
    sendWsJson(session.ws, {
      type: 'exit',
      code: Number.isFinite(Number(body.exitCode)) ? Number(body.exitCode) : 0,
    });
    return { active: false, inputB64List: [], cols: session.cols, rows: session.rows };
  }

  const inputB64List = session.pendingInputB64.splice(0, 256);
  return {
    active: true,
    inputB64List,
    cols: session.cols,
    rows: session.rows,
  };
}

function attachLocalPtySession(
  ws: WebSocket,
  nodeName: string,
  cols: number,
  rows: number,
  processInput: (rawInput: string) => void,
  onResizeOrActivity?: () => void
): { forwardInput: (chunk: string) => void; cleanup: () => void } {
  let closed = false;
  let proc: ChildProcess | null = null;

  try {
    proc = spawn('python3', ['-u', '-c', LOCAL_PTY_PYTHON], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        TERM_COLS: String(cols),
        TERM_ROWS: String(rows),
      },
    });
  } catch (err) {
    sendWsJson(ws, {
      type: 'error',
      message: `Gagal menjalankan sesi PTY lokal: ${(err as Error).message}`,
    });
    ws.close();
    return { forwardInput: () => {}, cleanup: () => {} };
  }

  sendWsJson(ws, {
    type: 'status',
    state: 'connected',
    message: `Terhubung ke shell lokal ${nodeName}`,
  });

  let stdoutBuf = '';
  proc.stdout?.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    let nlIdx: number;
    while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nlIdx).trim();
      stdoutBuf = stdoutBuf.slice(nlIdx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as { t?: string; d?: string; c?: number };
        if (msg.t === 'o' && typeof msg.d === 'string') {
          sendWsJson(ws, { type: 'outputB64', data: msg.d });
        } else if (msg.t === 'e') {
          sendWsJson(ws, { type: 'exit', code: msg.c ?? 0 });
        }
      } catch {
        // ignore malformed python frame
      }
    }
  });

  proc.stderr?.on('data', (chunk: Buffer) => {
    const errText = chunk.toString('utf8');
    if (errText.trim()) {
      sendWsJson(ws, {
        type: 'outputB64',
        data: Buffer.from(errText, 'utf8').toString('base64'),
      });
    }
  });

  proc.on('exit', (code) => {
    if (!closed) {
      sendWsJson(ws, { type: 'exit', code: code ?? 0 });
      ws.close();
    }
  });

  const writeControl = (payload: Record<string, unknown>) => {
    if (proc && !closed && proc.stdin && proc.stdin.writable) {
      proc.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  };

  const forwardInput = (safeChunk: string) => {
    writeControl({
      t: 'i',
      d: Buffer.from(safeChunk, 'utf8').toString('base64'),
    });
  };

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as {
        type?: string;
        data?: string;
        cols?: number;
        rows?: number;
      };
      if (msg.type === 'input' && typeof msg.data === 'string') {
        onResizeOrActivity?.();
        processInput(msg.data);
      } else if (msg.type === 'resize') {
        writeControl({
          t: 'r',
          c: clampCols(msg.cols),
          r: clampRows(msg.rows),
        });
      }
    } catch {
      // ignore invalid JSON frame
    }
  });

  return {
    forwardInput,
    cleanup: () => {
      closed = true;
      if (proc && !proc.killed) {
        proc.kill('SIGTERM');
        setTimeout(() => {
          if (proc && !proc.killed) {
            proc.kill('SIGKILL');
          }
        }, 1000).unref();
      }
    },
  };
}

function attachRemotePushSession(
  ws: WebSocket,
  nodeId: string,
  nodeName: string,
  cols: number,
  rows: number,
  processInput: (rawInput: string) => void,
  onActivity?: () => void
): { forwardInput: (chunk: string) => void; cleanup: () => void } {
  const prevSid = activeSessionByNode.get(nodeId);
  if (prevSid) {
    const prev = remoteSessions.get(prevSid);
    if (prev) {
      prev.active = false;
      if (prev.waitWarningTimer) {
        clearTimeout(prev.waitWarningTimer);
        prev.waitWarningTimer = null;
      }
      if (prev.ws !== ws && prev.ws.readyState === WebSocket.OPEN) {
        sendWsJson(prev.ws, {
          type: 'status',
          state: 'disconnected',
          message: 'Sesi terminal diambil alih oleh tab/jendela lain.',
        });
        prev.ws.close();
      }
    }
  }

  const sessionId = `term-${crypto.randomBytes(6).toString('hex')}`;
  const session: RemoteTerminalSession = {
    sessionId,
    nodeId,
    nodeName,
    ws,
    cols,
    rows,
    pendingInputB64: [],
    attached: false,
    active: true,
    createdAt: Date.now(),
    lastAgentSeenAt: null,
    waitWarningTimer: null,
  };

  remoteSessions.set(sessionId, session);
  activeSessionByNode.set(nodeId, sessionId);

  sendWsJson(ws, {
    type: 'status',
    state: 'waiting_agent',
    message: `Menghubungi Push Agent pada ${nodeName} (sinkronisasi maks 5 detik)...`,
  });

  session.waitWarningTimer = setTimeout(() => {
    if (session.active && !session.attached && ws.readyState === WebSocket.OPEN) {
      sendWsJson(ws, {
        type: 'status',
        state: 'waiting_agent_update',
        message:
          'Push Agent belum membuka PTY relay. Jika server memakai skrip agen versi lama, perbarui skrip Push Agent di menu Monitor -> Batas & Agent -> Buka Skrip Setup Agent.',
      });
    }
  }, 12_000);

  const forwardInput = (safeChunk: string) => {
    if (!session.active) return;
    if (session.pendingInputB64.length < 512) {
      session.pendingInputB64.push(Buffer.from(safeChunk, 'utf8').toString('base64'));
    }
  };

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8')) as {
        type?: string;
        data?: string;
        cols?: number;
        rows?: number;
      };
      if (!session.active) return;
      if (msg.type === 'input' && typeof msg.data === 'string' && msg.data.length > 0) {
        onActivity?.();
        processInput(msg.data);
      } else if (msg.type === 'resize') {
        session.cols = clampCols(msg.cols);
        session.rows = clampRows(msg.rows);
      }
    } catch {
      // ignore invalid message
    }
  });

  return {
    forwardInput,
    cleanup: () => {
      session.active = false;
      if (session.waitWarningTimer) {
        clearTimeout(session.waitWarningTimer);
        session.waitWarningTimer = null;
      }
      if (activeSessionByNode.get(nodeId) === sessionId) {
        activeSessionByNode.delete(nodeId);
      }
    },
  };
}

function normalizeHostCandidate(hostValue: string): { host: string; hostname: string } {
  const lower = hostValue.trim().toLowerCase();
  const stripped = lower.replace(/:(80|443)$/, '');
  const hostname = stripped.startsWith('[')
    ? stripped.slice(0, stripped.indexOf(']') + 1)
    : stripped.split(':')[0] || stripped;
  return { host: stripped, hostname };
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

function isAllowedWsOrigin(request: http.IncomingMessage): boolean {
  const secFetchSite =
    typeof request.headers['sec-fetch-site'] === 'string'
      ? request.headers['sec-fetch-site'].trim().toLowerCase()
      : '';
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const originHeader = request.headers.origin;
  if (!originHeader || typeof originHeader !== 'string') {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  const originNorm = normalizeHostCandidate(parsedOrigin.host);

  const candidates: string[] = [];
  const forwardedHost = request.headers['x-forwarded-host'];
  if (typeof forwardedHost === 'string') {
    candidates.push(...forwardedHost.split(',').map((h) => h.trim()).filter(Boolean));
  } else if (Array.isArray(forwardedHost)) {
    candidates.push(...forwardedHost);
  }
  if (typeof request.headers.host === 'string' && request.headers.host.trim()) {
    candidates.push(request.headers.host.trim());
  }
  for (const envUrl of [
    process.env.APP_URL,
    process.env.JAGAKU_PUBLIC_URL,
    process.env.CASADECK_PUBLIC_URL,
  ]) {
    if (envUrl && envUrl.trim()) {
      try {
        candidates.push(new URL(envUrl.trim()).host);
      } catch {
        // ignore invalid env URL
      }
    }
  }

  if (candidates.length === 0) return false;

  const hasProxyHeaders = Boolean(
    request.headers['x-forwarded-for'] ||
      request.headers['x-forwarded-proto'] ||
      request.headers['x-real-ip'] ||
      request.headers['cf-ray'] ||
      request.headers.forwarded ||
      request.headers.via
  );

  for (const cand of candidates) {
    const candNorm = normalizeHostCandidate(cand);
    if (originNorm.host === candNorm.host) {
      return true;
    }
    if (originNorm.hostname === candNorm.hostname && (hasProxyHeaders || isLoopbackHost(candNorm.hostname))) {
      return true;
    }
    if (isLoopbackHost(originNorm.hostname) && isLoopbackHost(candNorm.hostname)) {
      return true;
    }
  }

  // Behind reverse proxies (Nginx/Cloudflare/Docker) that rewrite Host to 127.0.0.1:3000 without X-Forwarded-Host
  const rawHostNorm = request.headers.host ? normalizeHostCandidate(request.headers.host) : null;
  if (rawHostNorm && isLoopbackHost(rawHostNorm.hostname) && hasProxyHeaders) {
    return true;
  }

  return false;
}

export function attachTerminalWebSocketServer(server: http.Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
  });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '/', 'http://localhost');
      if (url.pathname !== '/ws/terminal') {
        return;
      }
      if (!isAllowedWsOrigin(request)) {
        console.warn(
          `[terminal] Blocked WS upgrade: origin=${String(request.headers.origin ?? '')} host=${String(
            request.headers.host ?? ''
          )} xfh=${String(request.headers['x-forwarded-host'] ?? '')} sfs=${String(
            request.headers['sec-fetch-site'] ?? ''
          )}`
        );
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws, request) => {
    let authenticated = false;
    let cleanupSession: (() => void) | null = null;
    let idleTimer: NodeJS.Timeout | null = null;
    let clientRecord: ActiveTerminalClient | null = null;

    const xff = request.headers['x-forwarded-for'];
    const rawIp =
      (typeof xff === 'string' ? xff.split(',')[0]?.trim() : Array.isArray(xff) ? xff[0] : '') ||
      request.socket.remoteAddress ||
      'Web Terminal';
    const clientIp = rawIp.replace(/^::ffff:/, '').slice(0, 64);

    const authTimer = setTimeout(() => {
      if (!authenticated && ws.readyState === WebSocket.OPEN) {
        sendWsJson(ws, { type: 'error', message: 'Autentikasi terminal kedaluwarsa.' });
        ws.close(4001, 'Unauthorized');
      }
    }, 15_000);

    // Keep WebSocket alive through Nginx / Cloudflare proxies (default 60s-100s read timeout)
    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, 25_000);
    pingTimer.unref();

    const clearAllTimersAndCleanup = () => {
      clearTimeout(authTimer);
      clearInterval(pingTimer);
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (clientRecord) {
        activeTerminalClients.delete(clientRecord);
        clientRecord = null;
      }
      if (cleanupSession) {
        cleanupSession();
        cleanupSession = null;
      }
    };

    const onInitialMessage = async (raw: WebSocket.RawData) => {
      if (authenticated) return;
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type?: string;
          token?: string;
          terminalToken?: string;
          nodeId?: string;
          cols?: number;
          rows?: number;
        };
        if (msg.type !== 'auth' || typeof msg.token !== 'string' || typeof msg.nodeId !== 'string') {
          sendWsJson(ws, { type: 'error', message: 'Handshake autentikasi tidak valid.' });
          ws.close(4001, 'Unauthorized');
          return;
        }

        const verified = verifySessionToken(msg.token.trim());
        if (!verified) {
          sendWsJson(ws, { type: 'error', message: 'Sesi login tidak valid atau kedaluwarsa.' });
          ws.close(4001, 'Unauthorized');
          return;
        }

        const [secConfig, nodeInfo] = await Promise.all([
          getTerminalSecurityConfig(),
          getNodeInfoForTerminal(msg.nodeId.trim()),
        ]);

        if (!nodeInfo) {
          sendWsJson(ws, { type: 'error', message: 'Server target tidak ditemukan.' });
          ws.close(4004, 'Not found');
          return;
        }

        if (!nodeInfo.terminalEnabled) {
          sendWsJson(ws, {
            type: 'error',
            state: 'terminal_disabled',
            message: `Akses Web Terminal sedang dinonaktifkan untuk server ${nodeInfo.name}.`,
          });
          ws.close(4003, 'Terminal Disabled');
          return;
        }

        if (secConfig.requireReauth) {
          const termToken = typeof msg.terminalToken === 'string' ? msg.terminalToken.trim() : '';
          const verifiedTerm = termToken ? verifyTerminalUnlockToken(termToken, verified.sub) : null;
          if (!verifiedTerm) {
            sendWsJson(ws, {
              type: 'auth_required',
              message: 'Verifikasi kata sandi admin diperlukan sebelum membuka akses terminal.',
            });
            ws.close(4002, 'Terminal Reauth Required');
            return;
          }
        }

        authenticated = true;
        clearTimeout(authTimer);
        ws.off('message', onInitialMessage);

        const cols = clampCols(msg.cols);
        const rows = clampRows(msg.rows);

        const resetIdleTimer = () => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
          if (secConfig.idleTimeoutMinutes > 0 && ws.readyState === WebSocket.OPEN) {
            idleTimer = setTimeout(() => {
              if (ws.readyState === WebSocket.OPEN) {
                const timeoutMsg = `Sesi terminal ditutup otomatis setelah ${secConfig.idleTimeoutMinutes} menit tanpa aktivitas.`;
                sendWsJson(ws, {
                  type: 'idle_timeout',
                  message: timeoutMsg,
                });
                void recordServerActivity({
                  nodeId: nodeInfo.id,
                  nodeName: nodeInfo.name,
                  category: 'auth',
                  action: 'terminal_idle_timeout',
                  description: `Sesi Web Terminal "${verified.sub}" pada ${nodeInfo.name} ditutup otomatis (idle ${secConfig.idleTimeoutMinutes}m)`,
                  user: verified.sub,
                  sourceIp: clientIp,
                });
                clearAllTimersAndCleanup();
                ws.close(4008, 'Idle Timeout');
              }
            }, secConfig.idleTimeoutMinutes * 60_000);
            idleTimer.unref();
          }
        };

        clientRecord = {
          ws,
          nodeId: nodeInfo.id,
          username: verified.sub,
          closeWithNotice: (message: string, code = 4001) => {
            if (ws.readyState === WebSocket.OPEN) {
              sendWsJson(ws, { type: 'error', message });
            }
            clearAllTimersAndCleanup();
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
              ws.close(code, 'Closed by security policy');
            }
          },
        };
        activeTerminalClients.add(clientRecord);
        resetIdleTimer();

        if (nodeInfo.mode === 'local' || nodeInfo.mode === 'push') {
          void recordServerActivity({
            nodeId: nodeInfo.id,
            nodeName: nodeInfo.name,
            category: 'auth',
            action: 'terminal_open',
            description: `User "${verified.sub}" membuka sesi Web Terminal ke ${nodeInfo.name}`,
            user: verified.sub,
            sourceIp: clientIp,
          });
        }

        let forwardRef: (chunk: string) => void = () => {};
        const processInput = createTerminalInputProcessor({
          ws,
          nodeId: nodeInfo.id,
          nodeName: nodeInfo.name,
          username: verified.sub,
          sourceIp: clientIp,
          commandGuardEnabled: secConfig.commandGuardEnabled,
          onForwardInput: (safeChunk) => forwardRef(safeChunk),
        });

        if (nodeInfo.mode === 'local') {
          const attached = attachLocalPtySession(
            ws,
            nodeInfo.name,
            cols,
            rows,
            processInput,
            resetIdleTimer
          );
          forwardRef = attached.forwardInput;
          cleanupSession = attached.cleanup;
        } else if (nodeInfo.mode === 'push') {
          const attached = attachRemotePushSession(
            ws,
            nodeInfo.id,
            nodeInfo.name,
            cols,
            rows,
            processInput,
            resetIdleTimer
          );
          forwardRef = attached.forwardInput;
          cleanupSession = attached.cleanup;
        } else {
          sendWsJson(ws, {
            type: 'status',
            state: 'pull_unsupported',
            message:
              'Server mode Pull hanya menarik metrik HTTP satu arah. Gunakan mode Push Agent untuk akses terminal shell interaktif penuh.',
          });
        }
      } catch {
        sendWsJson(ws, { type: 'error', message: 'Gagal memproses permintaan terminal.' });
        ws.close(4000, 'Bad Request');
      }
    };

    ws.on('message', onInitialMessage);
    ws.on('close', clearAllTimersAndCleanup);
  });
}
