import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AGENT_SCRIPT_PATH = path.join(__dirname, 'jagaku-agent.sh');

let cachedAgentScript: string | null = null;
let cachedAgentVersion: string | null = null;

function parseAgentVersionFromScript(scriptContent: string): string {
  const varMatch = scriptContent.match(/^AGENT_VERSION=["']?([0-9]+(?:\.[0-9]+)*)["']?/m);
  if (varMatch?.[1]) return varMatch[1];
  const commentMatch = scriptContent.match(/^#\s*jagaku-agent\s+v([0-9]+(?:\.[0-9]+)*)/m);
  if (commentMatch?.[1]) return commentMatch[1];
  return '2.8';
}

export async function readAgentScript(): Promise<string> {
  if (cachedAgentScript) return cachedAgentScript;
  const content = await fs.readFile(AGENT_SCRIPT_PATH, 'utf8');
  cachedAgentScript = content;
  cachedAgentVersion = parseAgentVersionFromScript(content);
  return content;
}

export async function getLatestAgentVersion(): Promise<string> {
  if (cachedAgentVersion) return cachedAgentVersion;
  await readAgentScript();
  return cachedAgentVersion ?? '2.8';
}

export function compareAgentVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

function sanitizeHubUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function resolveRequestHubUrl(
  headers: Record<string, string | string[] | undefined>,
  fallbackProtocol = 'https'
): string {
  const envPublic = (process.env.JAGAKU_PUBLIC_URL || '').trim();
  if (envPublic) {
    const clean = sanitizeHubUrl(envPublic);
    if (clean) return clean;
  }

  const protoRaw = headers['x-forwarded-proto'];
  const protoStr = Array.isArray(protoRaw) ? protoRaw[0] : protoRaw;
  const proto = protoStr?.split(',')[0]?.trim() === 'http' ? 'http' : fallbackProtocol === 'http' ? 'http' : 'https';

  const hostRaw = headers['x-forwarded-host'] ?? headers['host'];
  const hostStr = Array.isArray(hostRaw) ? hostRaw[0] : hostRaw;
  const host = (hostStr?.split(',')[0]?.trim() || '').replace(/[^a-zA-Z0-9.:[\]-]/g, '');
  if (!host) return '';
  return `${proto}://${host}`;
}

export function buildAgentInstallerScript(defaultHubUrl: string): string {
  const safeDefaultHub = sanitizeHubUrl(defaultHubUrl);
  return `#!/usr/bin/env bash
set -euo pipefail

HUB_URL="${safeDefaultHub}"
NODE_ID=""
TOKEN=""
NON_ROOT=0
UNINSTALL=0

usage() {
  cat <<'USAGE'
jagAku Push Agent Installer

Install (Root / systemd):
  curl -sSL <HUB>/api/agent/install | sudo bash -s -- \\
    --hub <HUB> --node-id <NODE_ID> --token <TOKEN>

Install (Non-Root):
  curl -sSL <HUB>/api/agent/install | bash -s -- \\
    --non-root --hub <HUB> --node-id <NODE_ID> --token <TOKEN>

Uninstall:
  curl -sSL <HUB>/api/agent/install | sudo bash -s -- --uninstall
  curl -sSL <HUB>/api/agent/install | bash -s -- --non-root --uninstall
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --hub)
      HUB_URL="\${2:-}"
      shift 2
      ;;
    --node-id|--node)
      NODE_ID="\${2:-}"
      shift 2
      ;;
    --token|--apikey)
      TOKEN="\${2:-}"
      shift 2
      ;;
    --non-root)
      NON_ROOT=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[jagaku-install] Opsi tidak dikenal: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# Auto-detect non-root mode if not running as UID 0
if [ "$(id -u)" -ne 0 ]; then
  NON_ROOT=1
fi

if [ "$NON_ROOT" -eq 1 ]; then
  BIN_DIR="\${HOME}/.local/bin"
  CFG_DIR="\${HOME}/.config/jagaku-agent"
  SCRIPT_PATH="\${BIN_DIR}/jagaku-agent.sh"
  CONFIG_PATH="\${CFG_DIR}/agent.env"
  PID_FILE="\${CFG_DIR}/agent.pid"
  LOG_FILE="\${CFG_DIR}/agent.log"
  UNIT_DIR="\${HOME}/.config/systemd/user"
  UNIT_PATH="\${UNIT_DIR}/jagaku-agent.service"
else
  BIN_DIR="/usr/local/bin"
  CFG_DIR="/etc/jagaku-agent"
  SCRIPT_PATH="\${BIN_DIR}/jagaku-agent.sh"
  CONFIG_PATH="\${CFG_DIR}/agent.env"
  PID_FILE="/run/jagaku-agent.pid"
  LOG_FILE="/var/log/jagaku-agent.log"
  UNIT_DIR="/etc/systemd/system"
  UNIT_PATH="\${UNIT_DIR}/jagaku-agent.service"
fi

if [ "$UNINSTALL" -eq 1 ]; then
  echo "==> Menghapus jagAku Push Agent..."
  if [ "$NON_ROOT" -eq 1 ]; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user stop jagaku-agent 2>/dev/null || true
      systemctl --user disable jagaku-agent 2>/dev/null || true
    fi
    rm -f "$UNIT_PATH"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user daemon-reload 2>/dev/null || true
    fi
    if [ -f "$PID_FILE" ]; then
      OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
      if [ -n "$OLD_PID" ]; then
        kill "$OLD_PID" 2>/dev/null || true
      fi
    fi
  else
    if command -v systemctl >/dev/null 2>&1; then
      systemctl stop jagaku-agent 2>/dev/null || true
      systemctl disable jagaku-agent 2>/dev/null || true
    fi
    rm -f "$UNIT_PATH"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl daemon-reload 2>/dev/null || true
    fi
  fi
  rm -f "$SCRIPT_PATH"
  rm -rf "$CFG_DIR"
  rm -f /tmp/jagaku-agent-payload-*.json /tmp/jagaku-agent-resp-*.txt /tmp/jagaku-state-*.json \
        /tmp/jagaku-auth-*.json /tmp/jagaku-updates-*.json /tmp/jagaku-smart-*.json /tmp/jagaku-ports-*.json \
        /tmp/jagaku-ping-*.json /tmp/jagaku-ping-target-*.txt /tmp/jagaku-dockerdf-*.json \
        /tmp/jagaku-tools-*.json /tmp/jagaku-compose-paths-*.json /tmp/jagaku-term-*.pid \
        /tmp/jagaku-term-*.sid 2>/dev/null || true
  echo "✅ jagAku Push Agent berhasil di-uninstall."
  exit 0
fi

HUB_URL="\${HUB_URL%/}"
if [ -z "$HUB_URL" ] || ! [[ "$HUB_URL" =~ ^https?://[a-zA-Z0-9.:/_-]+$ ]]; then
  echo "[jagaku-install] Error: --hub tidak valid (gunakan URL http/https yang valid)." >&2
  exit 1
fi
if [ -z "$NODE_ID" ] || ! [[ "$NODE_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$ ]]; then
  echo "[jagaku-install] Error: --node-id wajib diisi dan hanya boleh berisi huruf, angka, titik, _, atau -." >&2
  exit 1
fi
if [ -z "$TOKEN" ] || ! [[ "$TOKEN" =~ ^[a-zA-Z0-9._=-]{8,256}$ ]]; then
  echo "[jagaku-install] Error: --token tidak valid atau kosong." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "[jagaku-install] Error: curl wajib terinstal di server target." >&2
  exit 1
fi

mkdir -p "$BIN_DIR" "$CFG_DIR"
chmod 700 "$CFG_DIR"

TMP_SCRIPT="$(mktemp)"
trap 'rm -f "$TMP_SCRIPT"' EXIT

echo "==> Mengunduh jagaku-agent.sh dari \${HUB_URL}/api/agent/script ..."
HTTP_CODE="$(curl -sSL --proto '=https,http' --proto-redir '=https,http' -w "%{http_code}" -o "$TMP_SCRIPT" \\
  -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" \\
  "\${HUB_URL}/api/agent/script")"

if [ "$HTTP_CODE" -lt 200 ] || [ "$HTTP_CODE" -ge 300 ]; then
  echo "[jagaku-install] Error: Gagal mengunduh script agent (HTTP \${HTTP_CODE})." >&2
  echo "   Jika domain memakai Cloudflare, buat WAF Rule: URI Path starts_with /api/agent/ -> Skip." >&2
  exit 1
fi

if ! head -n 1 "$TMP_SCRIPT" | grep -q '^#!/usr/bin/env bash'; then
  echo "[jagaku-install] Error: Konten yang diunduh bukan script bash yang valid (kemungkinan terhalang proxy/WAF)." >&2
  exit 1
fi

install -m 755 "$TMP_SCRIPT" "$SCRIPT_PATH"

cat > "$CONFIG_PATH" <<EOF
BASE_URL='\${HUB_URL}'
NODE_ID='\${NODE_ID}'
TOKEN='\${TOKEN}'
EOF
chmod 600 "$CONFIG_PATH"

echo "==> Menyiapkan service jagaku-agent..."
if [ "$NON_ROOT" -eq 1 ]; then
  USE_USER_SYSTEMD=0
  if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
    USE_USER_SYSTEMD=1
  fi

  if [ "$USE_USER_SYSTEMD" -eq 1 ]; then
    mkdir -p "$UNIT_DIR"
    cat > "$UNIT_PATH" <<EOF
[Unit]
Description=jagAku Server Push Agent (User)
After=network-online.target

[Service]
Type=simple
UMask=0077
Environment=JAGAKU_CONFIG_FILE=\${CONFIG_PATH}
ExecStart=\${SCRIPT_PATH}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable jagaku-agent
    systemctl --user restart jagaku-agent
    echo "✅ jagAku Agent (Non-Root) berhasil diinstal & dijalankan via systemd --user!"
    echo "   - Cek status:  systemctl --user status jagaku-agent"
    echo "   - Lihat log:   journalctl --user -u jagaku-agent -f"
  else
    if [ -f "$PID_FILE" ]; then
      OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
      if [ -n "$OLD_PID" ]; then
        kill "$OLD_PID" 2>/dev/null || true
        sleep 1
      fi
    fi
    JAGAKU_CONFIG_FILE="$CONFIG_PATH" nohup "$SCRIPT_PATH" >> "$LOG_FILE" 2>&1 </dev/null &
    echo $! > "$PID_FILE"
    echo "✅ jagAku Agent (Non-Root) berjalan di background (PID $(cat "$PID_FILE"))!"
    echo "   - Log file:    tail -f \${LOG_FILE}"
  fi
else
  if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    cat > "$UNIT_PATH" <<EOF
[Unit]
Description=jagAku Server Push Agent
After=network.target

[Service]
Type=simple
User=root
UMask=0077
Environment=JAGAKU_CONFIG_FILE=\${CONFIG_PATH}
ExecStart=\${SCRIPT_PATH}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable jagaku-agent
    systemctl restart jagaku-agent
    echo "✅ jagAku Agent berhasil diinstal & dijalankan via systemd!"
    echo "   - Cek status:  sudo systemctl status jagaku-agent"
    echo "   - Hentikan:    sudo systemctl stop jagaku-agent"
    echo "   - Jalankan:    sudo systemctl start jagaku-agent"
    echo "   - Lihat log:   sudo journalctl -u jagaku-agent -f"
  else
    JAGAKU_CONFIG_FILE="$CONFIG_PATH" nohup "$SCRIPT_PATH" >> "$LOG_FILE" 2>&1 </dev/null &
    echo $! > "$PID_FILE"
    echo "✅ jagAku Agent berjalan di background (systemd tidak terdeteksi, PID $(cat "$PID_FILE"))!"
    echo "   - Log file:    tail -f \${LOG_FILE}"
  fi
fi
`;
}
