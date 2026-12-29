import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownUp,
  Battery,
  Bell,
  BellOff,
  Ban,
  Box,
  CalendarClock,
  Check,
  Clock,
  Cog,
  Copy,
  Cpu,
  FileCode2,
  Globe,
  HardDrive,
  KeyRound,
  LayoutGrid,
  Network,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Server,
  Settings2,
  Shield,
  ShieldCheck,
  Smartphone,
  Square,
  Table2,
  Thermometer,
  Terminal,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { AlertSoundKind } from '../utils/audioAlert';
import { useI18n } from '../i18n';
import type {
  AlertEvent,
  AuditLogItem,
  FirewallStatusSnapshot,
  NodeThresholds,
  ProcessItem,
  PwaPushStatusDTO,
  ServerNodeSummary,
  SystemMetrics,
  SystemUpdateInfo,
  TelegramAlertConfigDTO,
  TelemetryPoint,
  TelemetryRange,
  UptimeMonitorSummary,
} from '../types/system';
import {
  fetchPwaPushStatus,
  getDeviceLabel,
  getPushPermission,
  isPushSupported,
  subscribeToPwaPush,
  unsubscribeFromPwaPush,
} from '../utils/pwaPush';
import { TelemetryAreaChart } from './Charts';
import { ClusterDockerView } from './ClusterDockerView';
import { SecurityControlsPanel } from './SecurityControlsPanel';
import { ServerConfigView } from './ServerConfigView';
import { TerminalView } from './TerminalView';
import { UptimeView } from './UptimeView';
import {
  formatBytes,
  formatCompactCount,
  formatDockerUptime,
  formatDuration,
  formatPortBadge,
  formatSpeedKbps,
  getLocalIpsFromMetrics,
} from '../utils/format';
import {
  DEFAULT_TIMEZONE,
  TIMEZONE_OPTIONS,
  formatDateTimeInTz,
  formatTimeInTz,
  isValidTimeZone,
  setConfiguredTimeZone,
} from '../utils/time';

export type MonitorSubTab =
  | 'cluster'
  | 'docker'
  | 'telemetry'
  | 'terminal'
  | 'uptime'
  | 'nginx'
  | 'pm2'
  | 'alerts';
type HubViewMode = 'table' | 'grid';
type SortKey = 'name' | 'cpu' | 'memory' | 'disk' | 'network' | 'load' | 'status';

interface MonitorViewProps {
  metrics: SystemMetrics | null;
  history: TelemetryPoint[];
  clusterNodes: ServerNodeSummary[];
  alertConfig: TelegramAlertConfigDTO | null;
  alertHistory: AlertEvent[];
  initialSubTab?: MonitorSubTab;
  onSubTabChange?: (sub: MonitorSubTab) => void;
  openAddServerTrigger?: number;
  focusNodeId?: string;
  focusMonitorId?: string;
  focusTrigger?: number;
  telemetryRange: TelemetryRange;
  onChangeTelemetryRange: (range: TelemetryRange) => void;
  onRefreshCluster: () => Promise<void>;
  uptimeMonitors: UptimeMonitorSummary[];
  onRefreshUptime: () => Promise<void>;
  authToken: string;
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onTestSound?: (kind?: AlertSoundKind) => void;
}

const DEFAULT_CUSTOM_THRESHOLDS: NodeThresholds = {
  useCustom: false,
  notificationsEnabled: true,
  cpuPercent: 85,
  memoryPercent: 85,
  storagePercent: 90,
  tempCelsius: 80,
  bandwidthMbps: 0,
  loadAvg1m: 0,
  batteryPercent: 25,
  monthlyQuotaGb: 0,
  pingTarget: '',
  latencyMs: 0,
  packetLossPercent: 0,
  offlineAlert: true,
  terminalEnabled: true,
};

const RANGE_OPTIONS: { id: TelemetryRange; label: string; startLabel: string }[] = [
  { id: '1m', label: '1m', startLabel: '-1 mnt' },
  { id: '5m', label: '5m', startLabel: '-5 mnt' },
  { id: '15m', label: '15m', startLabel: '-15 mnt' },
  { id: '1h', label: '1j', startLabel: '-1 jam' },
];

function statusTextLabel(status: ServerNodeSummary['status']): {
  label: string;
  cls: string;
  rank: number;
} {
  switch (status) {
    case 'critical':
      return {
        label: 'Melebihi Batas',
        cls: 'text-red-600 dark:text-red-400 font-bold',
        rank: 3,
      };
    case 'warning':
      return {
        label: 'Mendekati Limit',
        cls: 'text-amber-700 dark:text-amber-400 font-bold',
        rank: 2,
      };
    case 'offline':
      return {
        label: 'Offline',
        cls: 'text-zinc-500 dark:text-zinc-400 font-bold',
        rank: 4,
      };
    default:
      return {
        label: 'Online',
        cls: 'text-emerald-700 dark:text-emerald-400 font-bold',
        rank: 1,
      };
  }
}

const AUDIT_CATEGORY_META: Record<
  AuditLogItem['category'],
  { label: string; cls: string }
> = {
  auth: {
    label: 'Login & Akses',
    cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-400/60',
  },
  system: {
    label: 'Shell & Sistem',
    cls: 'bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-300 border-sky-400/60',
  },
  container: {
    label: 'Docker',
    cls: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-300 border-indigo-400/60',
  },
  service: {
    label: 'Service',
    cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-300 border-emerald-400/60',
  },
  nginx: {
    label: 'Nginx',
    cls: 'bg-teal-100 dark:bg-teal-950/60 text-teal-900 dark:text-teal-300 border-teal-400/60',
  },
  pm2: {
    label: 'PM2',
    cls: 'bg-violet-100 dark:bg-violet-950/60 text-violet-900 dark:text-violet-300 border-violet-400/60',
  },
  config: {
    label: 'Konfigurasi',
    cls: 'bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border-zinc-400/60',
  },
};

function buildBashPushSnippet(baseUrl: string, nodeId: string, token: string): string {
  return `cat << 'EOF' > jagaku-agent.sh
#!/usr/bin/env bash
# jagaku-agent v2.6 (container health & docker cache monitor)
export LC_ALL=C
export LANG=C

BASE_URL="${baseUrl}"
INGEST_URL="\${BASE_URL}/api/cluster/ingest"
ACK_URL="\${BASE_URL}/api/cluster/ingest/ack"
TERM_URL="\${BASE_URL}/api/cluster/ingest/terminal"
NODE_ID="${nodeId}"
TOKEN="${token}"
PAYLOAD_FILE="/tmp/jagaku-agent-payload-\${NODE_ID}.json"
RESP_FILE="/tmp/jagaku-agent-resp-\${NODE_ID}.txt"
STATE_FILE="/tmp/jagaku-state-\${NODE_ID}.json"
UPDATES_FILE="/tmp/jagaku-updates-\${NODE_ID}.json"
SMART_CACHE_FILE="/tmp/jagaku-smart-\${NODE_ID}.json"
PORTS_CACHE_FILE="/tmp/jagaku-ports-\${NODE_ID}.json"
PING_CACHE_FILE="/tmp/jagaku-ping-\${NODE_ID}.json"
PING_TARGET_FILE="/tmp/jagaku-ping-target-\${NODE_ID}.txt"
DOCKER_DF_CACHE_FILE="/tmp/jagaku-dockerdf-\${NODE_ID}.json"
TOOLS_CACHE_FILE="/tmp/jagaku-tools-\${NODE_ID}.json"
COMPOSE_PATHS_FILE="/tmp/jagaku-compose-paths-\${NODE_ID}.json"
TERM_PID_FILE="/tmp/jagaku-term-\${NODE_ID}.pid"
TERM_SID_FILE="/tmp/jagaku-term-\${NODE_ID}.sid"

send_shutdown_notice() {
  HOST_NOW=$(hostname 2>/dev/null || echo "$NODE_ID")
  HOST_NOW=$(printf '%s' "$HOST_NOW" | tr -d '"\\\\\\r\\n')
  curl -s -m 3 -X POST "$INGEST_URL" \\
    -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" \\
    -H "Accept: application/json, text/plain, */*" \\
    -H "Content-Type: application/json" \\
    -H "X-Node-Id: $NODE_ID" \\
    -H "Authorization: Bearer $TOKEN" \\
    -d "{\\"hostname\\":\\"$HOST_NOW\\",\\"cpuPercent\\":0,\\"memoryPercent\\":0,\\"storagePercent\\":0,\\"powerEvent\\":\\"shutting_down\\"}" >/dev/null 2>&1 || true
  rm -f "$PAYLOAD_FILE" "$RESP_FILE"
  exit 0
}
trap send_shutdown_notice TERM INT HUP

while true; do
  BUILT_PY=0
  if command -v python3 >/dev/null 2>&1; then
    M_NODE_ID="$NODE_ID" \\
    M_STATE="$STATE_FILE" \\
    M_UPDATES="$UPDATES_FILE" \\
    M_SMART_CACHE="$SMART_CACHE_FILE" \\
    M_PORTS_CACHE="$PORTS_CACHE_FILE" \\
    M_PING_CACHE="$PING_CACHE_FILE" \\
    M_PING_TARGET="$PING_TARGET_FILE" \\
    M_DOCKER_DF_CACHE="$DOCKER_DF_CACHE_FILE" \\
    M_TOOLS_CACHE="$TOOLS_CACHE_FILE" \\
    M_COMPOSE_PATHS="$COMPOSE_PATHS_FILE" \\
    M_OUT="$PAYLOAD_FILE" \\
    python3 - << 'PYEOF' && BUILT_PY=1
import datetime, glob, json, os, re, shutil, socket, subprocess, time

node_id = os.environ.get("M_NODE_ID", "node")
state_file = os.environ["M_STATE"]
updates_file = os.environ["M_UPDATES"]
smart_cache_file = os.environ.get("M_SMART_CACHE", "/tmp/jagaku-smart.json")
ports_cache_file = os.environ.get("M_PORTS_CACHE", "/tmp/jagaku-ports.json")
ping_cache_file = os.environ.get("M_PING_CACHE", "/tmp/jagaku-ping.json")
ping_target_file = os.environ.get("M_PING_TARGET", "/tmp/jagaku-ping-target.txt")
docker_df_cache_file = os.environ.get("M_DOCKER_DF_CACHE", "/tmp/jagaku-dockerdf.json")
tools_cache_file = os.environ.get("M_TOOLS_CACHE", "/tmp/jagaku-tools.json")
compose_paths_file = os.environ.get("M_COMPOSE_PATHS", "/tmp/jagaku-compose-paths.json")
out_file = os.environ["M_OUT"]

now = time.time()
prev_state = {}
try:
  if os.path.isfile(state_file):
    with open(state_file, "r", encoding="utf-8") as f:
      prev_state = json.load(f)
except Exception:
  prev_state = {}

def read_proc_stat():
  stats = {}
  try:
    with open("/proc/stat", "r", encoding="utf-8") as f:
      for line in f:
        if not line.startswith("cpu"):
          continue
        parts = line.split()
        key = parts[0]
        if key == "cpu" or re.match(r"^cpu\\d+$", key):
          nums = [int(x) for x in parts[1:11]]
          while len(nums) < 8:
            nums.append(0)
          user, nice, system, idle, iowait, irq, softirq, steal = nums[:8]
          idle_all = idle + iowait
          active = user + nice + system + irq + softirq + steal
          stats[key] = [active, active + idle_all]
  except Exception:
    pass
  return stats

curr_stat = read_proc_stat()
prev_stat = prev_state.get("stat") or {}
if not prev_stat and curr_stat:
  prev_stat = curr_stat
  time.sleep(0.5)
  curr_stat = read_proc_stat()

def calc_cpu_pct(key):
  c = curr_stat.get(key)
  p = prev_stat.get(key)
  if not c or not p:
    return 0.0
  dt = c[1] - p[1]
  da = c[0] - p[0]
  if dt <= 0:
    return 0.0
  return round(max(0.0, min(100.0, (da / dt) * 100.0)), 1)

cpu_pct = calc_cpu_pct("cpu")

# Hardware CPU model & frequency
cpu_model = ""
cpu_speeds = {}
cpu_count_proc = 0
try:
  cur_idx = 0
  with open("/proc/cpuinfo", "r", encoding="utf-8", errors="replace") as f:
    for line in f:
      if ":" not in line:
        continue
      k, v = [x.strip() for x in line.split(":", 1)]
      if k == "processor":
        cpu_count_proc += 1
        try:
          cur_idx = int(v)
        except Exception:
          pass
      elif k in ("model name", "Model", "Hardware", "Processor") and not cpu_model and v:
        cpu_model = v
      elif k == "cpu MHz":
        try:
          cpu_speeds[cur_idx] = int(float(v))
        except Exception:
          pass
except Exception:
  pass

if not cpu_model:
  try:
    cpu_model = (os.uname().machine or "Linux") + " CPU"
  except Exception:
    cpu_model = "Linux CPU"

cores = max(1, os.cpu_count() or cpu_count_proc or 1)
per_core = []
core_keys = sorted([k for k in curr_stat.keys() if k != "cpu"], key=lambda x: int(x[3:]))
for idx, ck in enumerate(core_keys[:64]):
  spd = cpu_speeds.get(idx, 0)
  if spd <= 0:
    try:
      cf = f"/sys/devices/system/cpu/cpu{idx}/cpufreq/scaling_cur_freq"
      if os.path.isfile(cf):
        spd = int(int(open(cf).read().strip()) / 1000)
    except Exception:
      pass
  per_core.append({
    "core": idx,
    "model": cpu_model[:100],
    "speedMhz": spd,
    "usagePercent": calc_cpu_pct(ck),
  })

# OS Release, Kernel, Arch
uname = os.uname()
kernel = uname.release
arch = uname.machine
platform_name = f"{uname.sysname} {uname.release}"
try:
  if os.path.isfile("/etc/os-release"):
    txt = open("/etc/os-release", "r", encoding="utf-8", errors="replace").read()
    m = re.search(r'^PRETTY_NAME="([^"]+)"', txt, re.M) or re.search(r'^NAME="([^"]+)"', txt, re.M)
    if m and m.group(1).strip():
      platform_name = m.group(1).strip()
except Exception:
  pass

# Memory & Swap
mem_vals = {}
try:
  with open("/proc/meminfo", "r", encoding="utf-8") as f:
    for line in f:
      m = re.match(r"^([^:]+):\\s+(\\d+)\\s+kB", line)
      if m:
        mem_vals[m.group(1)] = int(m.group(2)) * 1024
except Exception:
  pass

mem_total = mem_vals.get("MemTotal", 0)
mem_free = mem_vals.get("MemFree", 0)
mem_cached = mem_vals.get("Cached", 0) + mem_vals.get("Buffers", 0) + mem_vals.get("SReclaimable", 0)
mem_avail = mem_vals.get("MemAvailable", mem_free + mem_cached)
mem_used = max(0, mem_total - mem_avail)
swap_total = mem_vals.get("SwapTotal", 0)
swap_free = mem_vals.get("SwapFree", swap_total)
swap_used = max(0, swap_total - swap_free)

# Load & Uptime
l1, l5, l15 = 0.0, 0.0, 0.0
try:
  lp = open("/proc/loadavg", "r", encoding="utf-8").read().split()
  l1, l5, l15 = float(lp[0]), float(lp[1]), float(lp[2])
except Exception:
  pass

uptime_sec = 0
try:
  uptime_sec = int(float(open("/proc/uptime", "r", encoding="utf-8").read().split()[0]))
except Exception:
  pass

# Disk usage & Partitions (POSIX df -B1 -P -T)
skip_fs = {"tmpfs","devtmpfs","squashfs","overlay","proc","sysfs","cgroup","cgroup2","devpts","efivarfs","pstore","securityfs","debugfs","tracefs","configfs","hugetlbfs","mqueue","fusectl","autofs","binfmt_misc","ramfs","nsfs"}
partitions = []
seen_mounts = set()
try:
  df_res = subprocess.run(["df", "-B1", "-P", "-T"], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=4)
  for line in (df_res.stdout or "").splitlines()[1:]:
    cols = line.split()
    if len(cols) < 7:
      continue
    dev, fstype, tot_s, used_s, avail_s, _cap, mnt = cols[0], cols[1], cols[2], cols[3], cols[4], cols[5], " ".join(cols[6:])
    if fstype in skip_fs or mnt.startswith(("/proc", "/sys", "/dev")):
      continue
    if mnt in seen_mounts:
      continue
    seen_mounts.add(mnt)
    try:
      tot_b = int(tot_s)
      used_b = int(used_s)
      avail_b = int(avail_s)
    except Exception:
      continue
    if tot_b <= 0:
      continue
    pct_b = round((used_b / tot_b) * 100.0, 1)
    p_entry = {"mount": mnt, "device": dev, "fsType": fstype, "totalBytes": tot_b, "usedBytes": used_b, "availableBytes": avail_b, "usagePercent": pct_b}
    try:
      sv_i = os.statvfs(mnt)
      in_tot = int(getattr(sv_i, "f_files", 0) or 0)
      in_free = int(getattr(sv_i, "f_ffree", 0) or 0)
      if in_tot > 0:
        in_used = max(0, in_tot - in_free)
        p_entry["inodeTotal"] = in_tot
        p_entry["inodeUsed"] = in_used
        p_entry["inodeUsagePercent"] = round((in_used / in_tot) * 100.0, 1)
    except Exception:
      pass
    partitions.append(p_entry)
except Exception:
  pass

if not partitions:
  try:
    sv = os.statvfs("/")
    tot_b = sv.f_blocks * sv.f_frsize
    avail_b = sv.f_bavail * sv.f_frsize
    free_b = sv.f_bfree * sv.f_frsize
    used_b = max(0, tot_b - free_b)
    if tot_b > 0:
      p_entry = {"mount": "/", "device": "rootfs", "fsType": "ext4", "totalBytes": tot_b, "usedBytes": used_b, "availableBytes": avail_b, "usagePercent": round((used_b / tot_b) * 100.0, 1)}
      in_tot = int(getattr(sv, "f_files", 0) or 0)
      in_free = int(getattr(sv, "f_ffree", 0) or 0)
      if in_tot > 0:
        in_used = max(0, in_tot - in_free)
        p_entry["inodeTotal"] = in_tot
        p_entry["inodeUsed"] = in_used
        p_entry["inodeUsagePercent"] = round((in_used / in_tot) * 100.0, 1)
      partitions.append(p_entry)
  except Exception:
    pass

partitions.sort(key=lambda p: (0 if p["mount"] == "/" else 1, -p["totalBytes"]))
partitions = partitions[:10]
root_part = next((p for p in partitions if p["mount"] == "/"), partitions[0] if partitions else None)
disk_total = root_part["totalBytes"] if root_part else 0
disk_used = root_part["usedBytes"] if root_part else 0

# Disk I/O (/proc/diskstats)
r_sec, w_sec = 0, 0
try:
  whole_re = re.compile(r"^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\\d+n\\d+|mmcblk\\d+)$")
  dm_r, dm_w = 0, 0
  with open("/proc/diskstats", "r", encoding="utf-8") as f:
    for line in f:
      cols = line.split()
      if len(cols) < 14:
        continue
      dname = cols[2]
      if whole_re.match(dname):
        r_sec += int(cols[5])
        w_sec += int(cols[9])
      elif dname.startswith("dm-"):
        dm_r += int(cols[5])
        dm_w += int(cols[9])
  if r_sec == 0 and w_sec == 0:
    r_sec, w_sec = dm_r, dm_w
except Exception:
  pass

prev_ts = float(prev_state.get("ts") or 0)
dt_sec = max(0.0, now - prev_ts) if prev_ts > 0 else 0.0
disk_read_kbps = 0.0
disk_write_kbps = 0.0
if 0.05 < dt_sec < 120.0 and "disk" in prev_state:
  pr, pw = prev_state["disk"]
  disk_read_kbps = round(max(0.0, ((r_sec - pr) * 512) / 1024.0 / dt_sec), 1)
  disk_write_kbps = round(max(0.0, ((w_sec - pw) * 512) / 1024.0 / dt_sec), 1)

# Network interfaces & bandwidth
ip_map = {}
ip_bin = shutil.which("ip") or ("/sbin/ip" if os.path.isfile("/sbin/ip") else "/usr/sbin/ip" if os.path.isfile("/usr/sbin/ip") else None)
if ip_bin:
  try:
    ip_out = subprocess.check_output([ip_bin, "-o", "-4", "addr", "show"], text=True, timeout=3)
    for ln in ip_out.splitlines():
      parts = ln.split()
      if len(parts) >= 4:
        ifname = parts[1].split("@")[0]
        ip_addr = parts[3].split("/")[0]
        if ifname not in ip_map:
          ip_map[ifname] = ip_addr
  except Exception:
    pass

net_raw = {}
try:
  with open("/proc/net/dev", "r", encoding="utf-8") as f:
    lines = f.read().splitlines()[2:]
    for ln in lines:
      if ":" not in ln:
        continue
      ifp, stp = ln.split(":", 1)
      iname = ifp.strip()
      cols = stp.split()
      if len(cols) >= 9:
        net_raw[iname] = [int(cols[0]), int(cols[8])]
except Exception:
  pass

prev_net = prev_state.get("net") or {}
interfaces = []
total_rx_b, total_tx_b = 0, 0
total_rx_kbps, total_tx_kbps = 0.0, 0.0
virt_re = re.compile(r"^(lo|veth|docker\\d+|br-|virbr|tun|tap|wg)")

for iname, (rxb, txb) in net_raw.items():
  if iname == "lo":
    continue
  rxk, txk = 0.0, 0.0
  if 0.05 < dt_sec < 120.0 and iname in prev_net:
    prx, ptx = prev_net[iname]
    rxk = round(max(0.0, (rxb - prx) / 1024.0 / dt_sec), 1)
    txk = round(max(0.0, (txb - ptx) / 1024.0 / dt_sec), 1)
  mac = "-"
  try:
    ap = f"/sys/class/net/{iname}/address"
    if os.path.isfile(ap):
      mac = open(ap).read().strip() or "-"
  except Exception:
    pass
  ipv4 = ip_map.get(iname, "-")
  is_phys_like = (ipv4 != "-" and not iname.startswith(("veth", "docker", "br-"))) or not virt_re.match(iname)
  if is_phys_like:
    total_rx_b += rxb
    total_tx_b += txb
    total_rx_kbps += rxk
    total_tx_kbps += txk
  if ipv4 != "-" or not virt_re.match(iname):
    interfaces.append({
      "name": iname,
      "address": ipv4,
      "family": "IPv4",
      "mac": mac,
      "rxBytes": rxb,
      "txBytes": txb,
      "rxRateKbps": rxk,
      "txRateKbps": txk,
    })

interfaces = interfaces[:12]
local_ips = []
for ifc in interfaces:
  addr = str(ifc.get("address", "")).strip()
  iname = str(ifc.get("name", "")).strip()
  if not addr or addr == "-" or addr.startswith("127.") or addr.startswith("169.254."):
    continue
  if re.match(r"^(lo|veth|docker\\d*|br-|virbr|cni|flannel|kube|cali|podman)", iname):
    continue
  if addr not in local_ips:
    local_ips.append(addr)

if not local_ips and shutil.which("hostname"):
  try:
    hout = subprocess.check_output(["hostname", "-I"], text=True, timeout=2).strip()
    for tok in hout.split():
      if re.match(r"^\\d{1,3}(?:\\.\\d{1,3}){3}$", tok) and not tok.startswith(("127.", "169.254.")):
        if tok not in local_ips:
          local_ips.append(tok)
  except Exception:
    pass

local_ips = local_ips[:8]

try:
  with open(state_file, "w", encoding="utf-8") as sf:
    json.dump({"ts": now, "stat": curr_stat, "disk": [r_sec, w_sec], "net": net_raw}, sf)
except Exception:
  pass

# Thermal sensors (thermal_zone + hwmon fallback)
temps = []
try:
  tbase = "/sys/class/thermal"
  if os.path.isdir(tbase):
    for ent in sorted(os.listdir(tbase)):
      if not ent.startswith("thermal_zone"):
        continue
      tf = os.path.join(tbase, ent, "temp")
      if not os.path.isfile(tf):
        continue
      val = float(open(tf).read().strip())
      c = round(val / 1000.0 if val > 1000 else val, 1)
      if 0 < c < 150:
        lbl = ent
        yf = os.path.join(tbase, ent, "type")
        if os.path.isfile(yf):
          lbl = open(yf).read().strip() or ent
        temps.append({"label": lbl[:40], "celsius": c})
except Exception:
  pass

if not temps:
  try:
    hbase = "/sys/class/hwmon"
    if os.path.isdir(hbase):
      for hw in sorted(os.listdir(hbase)):
        bp = os.path.join(hbase, hw)
        hname = open(os.path.join(bp, "name")).read().strip() if os.path.isfile(os.path.join(bp, "name")) else hw
        for fn in sorted(os.listdir(bp)):
          m = re.match(r"^temp(\\d+)_input$", fn)
          if not m:
            continue
          val = float(open(os.path.join(bp, fn)).read().strip())
          c = round(val / 1000.0 if val > 1000 else val, 1)
          if 0 < c < 150:
            lf = os.path.join(bp, f"temp{m.group(1)}_label")
            lbl = hname
            if os.path.isfile(lf):
              sub = open(lf).read().strip()
              if sub:
                lbl = f"{hname}: {sub}"
            temps.append({"label": lbl[:40], "celsius": c})
  except Exception:
    pass

temps = temps[:8]
max_temp = max([t["celsius"] for t in temps]) if temps else 0.0

# Heavy runtime probes (ps, docker stats/logs, systemctl, nginx -t, pm2 jlist) cached 30s to minimize agent CPU
cached_heavy = None
try:
  if os.path.isfile(tools_cache_file):
    _tc = json.load(open(tools_cache_file, "r", encoding="utf-8"))
    if isinstance(_tc, dict) and (now - float(_tc.get("ts") or 0)) < 30.0:
      cached_heavy = _tc
except Exception:
  cached_heavy = None

if cached_heavy is not None:
  procs = cached_heavy.get("procs") or []
  ct = cached_heavy.get("ct") or []
  svc = cached_heavy.get("svc") or []
  tools = cached_heavy.get("tools") or {}
else:
  # Top active processes (RSS)
  procs = []
  try:
    ps_out = subprocess.check_output(["ps", "-eo", "pid=,stat=,nlwp=,rss=,comm=", "--sort=-rss"], env={**os.environ, "LC_ALL": "C"}, text=True, timeout=3)
    for ln in ps_out.splitlines()[:15]:
      cols = ln.split(None, 4)
      if len(cols) >= 5:
        procs.append({
          "pid": int(cols[0]),
          "state": cols[1][:2],
          "threads": max(1, int(cols[2])),
          "memoryMb": round(int(cols[3]) / 1024.0, 1),
          "name": cols[4].strip()[:64],
        })
  except Exception:
    pass

# Cached OS & Library Updates check (every 15 min non-blocking apt cache read)
sys_updates = None
try:
  need_refresh = True
  if os.path.isfile(updates_file):
    st = os.stat(updates_file)
    if now - st.st_mtime < 900:
      sys_updates = json.load(open(updates_file, "r", encoding="utf-8"))
      need_refresh = False
  if need_refresh:
    pm_name = "generic"
    pkgs = []
    if shutil.which("apt"):
      pm_name = "apt"
      p = subprocess.run(["apt", "list", "--upgradable"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=6)
      lines = [ln.strip() for ln in p.stdout.splitlines() if "/" in ln and "[upgradable" in ln.lower()]
      pkgs = [ln.split("/", 1)[0].strip() for ln in lines[:30]]
      up_cnt = len(lines)
    elif shutil.which("apk"):
      pm_name = "apk"
      p = subprocess.run(["apk", "version", "-v"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=6)
      lines = [ln.strip() for ln in p.stdout.splitlines() if "[upgradable]" in ln]
      pkgs = [ln.split(" ", 1)[0].strip() for ln in lines[:30]]
      up_cnt = len(lines)
    elif shutil.which("dnf"):
      pm_name = "dnf"
      p = subprocess.run(["dnf", "-q", "check-update"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=8)
      lines = [ln.strip() for ln in p.stdout.splitlines() if ln.strip() and not ln.startswith("Last metadata")]
      pkgs = [ln.split()[0].strip() for ln in lines[:30]]
      up_cnt = len(lines)
    else:
      up_cnt = 0
    sys_updates = {
      "osRelease": platform_name,
      "kernel": f"{uname.sysname} {kernel} ({arch})",
      "packageManager": pm_name,
      "upgradableCount": up_cnt,
      "packages": pkgs,
      "lastChecked": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    with open(updates_file, "w", encoding="utf-8") as uf:
      json.dump(sys_updates, uf)
except Exception:
  pass

# Storage S.M.A.R.T & eMMC Health (cached 1 hour / 3600s to avoid disk/CPU overhead)
disk_health = []
try:
  need_smart = True
  if os.path.isfile(smart_cache_file):
    try:
      st_s = os.stat(smart_cache_file)
      if now - st_s.st_mtime < 3600:
        cached_s = json.load(open(smart_cache_file, "r", encoding="utf-8"))
        if isinstance(cached_s, list):
          disk_health = cached_s
          need_smart = False
    except Exception:
      pass
  if need_smart and os.path.isdir("/sys/block"):
    smart_bin = shutil.which("smartctl")
    blk_re = re.compile(r"^(sd[a-z]+|nvme\\d+n\\d+|mmcblk\\d+|hd[a-z]+|vd[a-z]+)$")
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    def _read_trim(fp):
      try:
        return open(fp, "r", encoding="utf-8", errors="replace").read().strip()
      except Exception:
        return ""
    for dname in sorted(x for x in os.listdir("/sys/block") if blk_re.match(x))[:8]:
      dev_path = f"/dev/{dname}"
      sys_base = f"/sys/block/{dname}"
      model = _read_trim(f"{sys_base}/device/model") or _read_trim(f"{sys_base}/device/name") or None
      rot = _read_trim(f"{sys_base}/queue/rotational")
      dtype = "nvme" if dname.startswith("nvme") else ("emmc" if dname.startswith("mmcblk") else ("ssd" if rot == "0" else ("hdd" if rot == "1" else "disk")))
      health, temp_c, wear_pct, poh, realloc, src = "UNKNOWN", None, None, None, None, None
      if smart_bin and not dname.startswith("vd"):
        sm_raw = ""
        try:
          sp = subprocess.run([smart_bin, "-H", "-A", "-i", "-j", dev_path], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=4)
          sm_raw = sp.stdout or ""
          if (not sm_raw.strip() or "permission denied" in (sp.stderr or "").lower()) and hasattr(os, "geteuid") and os.geteuid() != 0 and shutil.which("sudo"):
            sp2 = subprocess.run(["sudo", "-n", smart_bin, "-H", "-A", "-i", "-j", dev_path], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=4)
            sm_raw = sp2.stdout or sm_raw
        except Exception:
          pass
        if sm_raw.strip().startswith("{"):
          try:
            sm = json.loads(sm_raw)
            mname = sm.get("model_name") or sm.get("scsi_model_name")
            if isinstance(mname, str) and mname.strip():
              model = mname.strip()[:80]
            st_obj = sm.get("smart_status")
            if isinstance(st_obj, dict) and isinstance(st_obj.get("passed"), bool):
              health = "PASSED" if st_obj["passed"] else "FAILED"
              src = "smartctl"
            if isinstance(sm.get("rotation_rate"), (int, float)):
              if sm["rotation_rate"] == 0 and dtype == "disk": dtype = "ssd"
              elif sm["rotation_rate"] > 0 and dtype == "disk": dtype = "hdd"
            tc = (sm.get("temperature") or {}).get("current")
            if isinstance(tc, (int, float)) and 0 < tc < 150:
              temp_c = round(float(tc), 1)
            ph = (sm.get("power_on_time") or {}).get("hours")
            if isinstance(ph, (int, float)) and ph >= 0:
              poh = int(round(ph))
            nv = sm.get("nvme_smart_health_information_log")
            if isinstance(nv, dict):
              src = src or "smartctl"
              if isinstance(nv.get("percentage_used"), (int, float)) and nv["percentage_used"] >= 0:
                wear_pct = max(0, min(100, int(round(nv["percentage_used"]))))
              if isinstance(nv.get("media_errors"), (int, float)) and nv["media_errors"] >= 0:
                realloc = int(round(nv["media_errors"]))
              if temp_c is None and isinstance(nv.get("temperature"), (int, float)) and 0 < nv["temperature"] < 150:
                temp_c = round(float(nv["temperature"]), 1)
            tbl = (sm.get("ata_smart_attributes") or {}).get("table")
            if isinstance(tbl, list):
              src = src or "smartctl"
              for attr in tbl:
                aid = attr.get("id")
                aval = attr.get("value")
                araw = (attr.get("raw") or {}).get("value")
                if aid == 5 and isinstance(araw, (int, float)) and araw >= 0:
                  realloc = int(round(araw))
                if aid == 9 and poh is None and isinstance(araw, (int, float)) and 0 <= araw < 2000000:
                  poh = int(round(araw))
                if aid in (190, 194) and temp_c is None and isinstance(araw, (int, float)):
                  tlow = int(araw) & 0xff if araw > 150 else araw
                  if 0 < tlow < 120:
                    temp_c = round(float(tlow), 1)
                if wear_pct is None and aid in (231, 177, 233, 202) and isinstance(aval, (int, float)) and 0 <= aval <= 100:
                  wear_pct = max(0, min(100, int(round(100 - aval))))
          except Exception:
            pass
      if dname.startswith("mmcblk"):
        life_raw = _read_trim(f"{sys_base}/device/life_time")
        if life_raw:
          vals = []
          for tok in life_raw.split():
            try:
              v = int(tok, 16)
              if 0 < v <= 11:
                vals.append(v)
            except Exception:
              pass
          if vals:
            mx = max(vals)
            if wear_pct is None:
              wear_pct = 100 if mx >= 11 else min(100, mx * 10)
            if health == "UNKNOWN":
              health = "FAILED" if mx >= 11 else ("WARNING" if mx >= 9 else "PASSED")
            src = src or "sysfs"
        pre_eol = _read_trim(f"{sys_base}/device/pre_eol_info")
        if pre_eol:
          try:
            ec = int(pre_eol, 16)
            if ec == 1 and health == "UNKNOWN": health = "PASSED"
            elif ec == 2: health = "WARNING"
            elif ec == 3: health = "FAILED"
            src = src or "sysfs"
          except Exception:
            pass
      if temp_c is None:
        for hp in glob.glob(f"{sys_base}/device/hwmon/hwmon*/temp1_input")[:2]:
          tr = _read_trim(hp)
          try:
            tv = float(tr)
            if 1000 < tv < 150000:
              temp_c = round(tv / 1000.0, 1)
              break
          except Exception:
            pass
      if health == "PASSED" and ((realloc or 0) > 0 or (wear_pct or 0) >= 85 or (temp_c or 0) >= 65):
        health = "WARNING"
      if src or model or temp_c is not None or wear_pct is not None:
        item = {"device": dev_path, "type": dtype, "health": health, "checkedAt": checked_at}
        if model: item["model"] = model[:80]
        if temp_c is not None: item["tempC"] = temp_c
        if wear_pct is not None: item["wearPercent"] = wear_pct
        if poh is not None: item["powerOnHours"] = poh
        if realloc is not None: item["reallocatedSectors"] = realloc
        if src: item["source"] = src
        disk_health.append(item)
    try:
      with open(smart_cache_file, "w", encoding="utf-8") as sf:
        json.dump(disk_health, sf)
    except Exception:
      pass
except Exception:
  pass

# Docker containers + real CPU / RAM stats (run inside heavy probe refresh only)
if cached_heavy is None:
  ct, svc = [], []
  def parse_docker_mem_mb(raw_mem):
    part = (raw_mem or "").split("/")[0].strip()
    m = re.match(r"^([0-9]+(?:\\.[0-9]+)?)\\s*([a-zA-Z]+)", part)
    if not m:
      return 0.0
    val = float(m.group(1))
    unit = m.group(2).lower()
    if unit.startswith("k"):
      return round(val / 1024.0, 1)
    if unit.startswith("m"):
      return round(val, 1)
    if unit.startswith("g"):
      return round(val * 1024.0, 1)
    if unit.startswith("t"):
      return round(val * 1048576.0, 1)
    return round(val / 1048576.0, 1)

  def parse_docker_ports(raw_ports):
    pub, exp, seen, covered = [], [], set(), set()
    for tok in (raw_ports or "").split(","):
      t = tok.strip()
      if not t:
        continue
      if "->" in t:
        left, right = t.split("->", 1)
        host_p = left.rsplit(":", 1)[-1].strip()
        priv_p = right.strip()
        if host_p and priv_p:
          entry = f"{host_p}->{priv_p}"
          if entry not in seen:
            seen.add(entry)
            pub.append(entry)
            covered.add(priv_p)
      else:
        exp.append(t)
    for t in exp:
      if t not in covered and t not in seen:
        seen.add(t)
        pub.append(t)
    return pub[:12]

  if shutil.which("docker"):
    try:
      out = subprocess.check_output(["docker","ps","-a","--format","{{.ID}}\\t{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}"], text=True, timeout=4)
      for line in out.splitlines():
        p = line.split("\\t")
        if len(p) >= 4:
          raw_st = p[3].strip().lower()
          st = "running" if raw_st == "running" else ("paused" if raw_st == "paused" else "stopped")
          status_txt = p[4].strip() if len(p) >= 5 else ""
          low_txt = status_txt.lower()
          health_st = "none"
          crash_loop = False
          if raw_st == "restarting" or low_txt.startswith("restarting"):
            health_st = "restarting"
            crash_loop = True
          elif "(unhealthy)" in low_txt or "unhealthy" in low_txt:
            health_st = "unhealthy"
            crash_loop = True
          elif "(health: starting)" in low_txt or "starting)" in low_txt:
            health_st = "starting"
          elif "(healthy)" in low_txt:
            health_st = "healthy"
          else:
            ex_m = re.search(r"exited\\s*\\((\\d+)\\)", low_txt)
            if ex_m and int(ex_m.group(1)) != 0:
              crash_loop = True
          ports_list = parse_docker_ports(p[5] if len(p) >= 6 else "")
          item = {"id": p[0][:12], "name": p[1], "image": p[2], "status": st, "cpuPercent": 0, "memoryMb": 0}
          if status_txt:
            item["uptime"] = status_txt[:48]
            item["rawStatus"] = status_txt[:64]
          if health_st != "none":
            item["healthStatus"] = health_st
          if crash_loop:
            item["crashLoop"] = True
          if ports_list:
            item["ports"] = ports_list
          ct.append(item)
      if any(c["status"] == "running" for c in ct):
        stats_map = {}
        sout = subprocess.check_output(["docker","stats","--no-stream","--format","{{.ID}}\\t{{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}"], text=True, timeout=5)
        for sline in sout.splitlines():
          sp = sline.split("\\t")
          if len(sp) >= 4:
            try:
              cpu_v = round(float(sp[2].strip().rstrip("%").replace(",", ".") or 0), 1)
            except Exception:
              cpu_v = 0.0
            mem_v = parse_docker_mem_mb(sp[3])
            stats_map[sp[0][:12]] = (cpu_v, mem_v)
            stats_map[sp[1].strip()] = (cpu_v, mem_v)
        for c in ct:
          if c["status"] == "running":
            hit = stats_map.get(c["id"]) or stats_map.get(c["name"])
            if hit:
              c["cpuPercent"], c["memoryMb"] = hit
    except Exception: pass
  if shutil.which("systemctl"):
    try:
      svc_usage = {}
      if shutil.which("ps"):
        try:
          ps_out = subprocess.check_output(["ps","-eo","unit=,%cpu=,rss="], text=True, timeout=2)
          for pl in ps_out.splitlines():
            pts = pl.strip().split()
            if len(pts) >= 3 and pts[0] != "-":
              u = pts[0]
              cur_u = svc_usage.get(u, [0.0, 0.0])
              try:
                cur_u[0] += float(pts[1].replace(",", "."))
                cur_u[1] += float(pts[2])
              except Exception:
                pass
              svc_usage[u] = cur_u
        except Exception:
          pass
      out = subprocess.check_output(["systemctl","list-units","--type=service","--all","--no-pager","--no-legend","--plain"], text=True, timeout=4)
      for line in out.splitlines()[:40]:
        cols = line.split(None, 4)
        if len(cols) >= 4:
          us = svc_usage.get(cols[0], [0.0, 0.0])
          svc.append({
            "name": cols[0],
            "activeState": cols[2],
            "subState": cols[3],
            "description": cols[4] if len(cols)>4 else cols[0],
            "cpuPercent": round(us[0], 1),
            "memoryMb": round(us[1] / 1024.0, 1),
            "managedBy": "systemd",
          })
    except Exception: pass

  def tail_lines(path, n=80):
    try:
      with open(path, "r", encoding="utf-8", errors="replace") as f:
        return [ln.rstrip("\\n")[:400] for ln in f.readlines()[-n:]]
    except Exception:
      return []

  def infer_scope(p):
    low = p.lower()
    if "/vhost" in low: return "vhost"
    if "/sites-enabled" in low: return "sites-enabled"
    if "/sites-available" in low: return "sites-available"
    if "/conf.d" in low: return "conf.d"
    return "include"

  nginx_files = []
  discovered_dirs = []
  seen_paths = set()
  main_conf = "/etc/nginx/nginx.conf"
  main_text = ""
  if os.path.isfile(main_conf):
    try:
      st = os.stat(main_conf)
      with open(main_conf, "r", encoding="utf-8", errors="replace") as f:
        main_text = f.read(65536)
      nginx_files.append({"id": "main:nginx.conf", "name": "nginx.conf", "scope": "main", "filePath": main_conf, "sourceLabel": "Konfigurasi Utama", "enabled": True, "sizeBytes": st.st_size, "modifiedAt": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat(), "content": main_text})
      seen_paths.add(os.path.realpath(main_conf))
    except Exception: pass

  dir_specs = [
    ("/etc/nginx/vhost", "default", "/etc/nginx/vhost/*"),
    ("/etc/nginx/vhosts", "default", "/etc/nginx/vhosts/*"),
    ("/etc/nginx/sites-enabled", "default", "/etc/nginx/sites-enabled/*"),
    ("/etc/nginx/sites-available", "default", "/etc/nginx/sites-available/*"),
    ("/etc/nginx/conf.d", "default", "/etc/nginx/conf.d/*.conf"),
  ]
  seen_dirs = {d[0] for d in dir_specs}
  skip_inc = {"mime.types","fastcgi_params","uwsgi_params","scgi_params","proxy_params","koi-utf","koi-win","win-utf"}
  for line in main_text.splitlines():
    clean = line.split("#", 1)[0]
    for m in re.finditer(r"\\binclude\\s+([^;]+);", clean):
      raw_inc = m.group(1).strip().strip("'\\"")
      if not raw_inc or ".." in raw_inc: continue
      full_pat = raw_inc if raw_inc.startswith("/") else os.path.normpath(os.path.join("/etc/nginx", raw_inc))
      bname = os.path.basename(full_pat)
      if bname in skip_inc or "/modules-enabled/" in full_pat or "/snippets/" in full_pat: continue
      dpath = os.path.dirname(full_pat.split("*", 1)[0].rstrip("/") + "/x") if "*" in full_pat else os.path.dirname(full_pat)
      dpath = dpath.rstrip("/")
      if not dpath or dpath == "/etc/nginx": continue
      if dpath not in seen_dirs:
        seen_dirs.add(dpath)
        dir_specs.append((dpath, "include", full_pat))

  for dpath, src_kind, pat in dir_specs:
    exists = os.path.isdir(dpath)
    matched = sorted(glob.glob(pat))[:20] if exists else []
    fc = 0
    for p in matched:
      if os.path.isfile(p):
        rp = os.path.realpath(p)
        fc += 1
        if rp in seen_paths: continue
        seen_paths.add(rp)
        try:
          st = os.stat(p)
          sc = infer_scope(dpath)
          with open(p, "r", encoding="utf-8", errors="replace") as f:
            nginx_files.append({"id": p, "name": os.path.basename(p), "scope": sc, "filePath": p, "sourceLabel": "Include dari nginx.conf" if src_kind == "include" else ("Folder Vhost" if sc == "vhost" else sc), "enabled": sc != "sites-available", "sizeBytes": st.st_size, "modifiedAt": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat(), "content": f.read(65536)})
        except Exception: pass
    discovered_dirs.append({"path": dpath, "source": src_kind, "exists": exists, "fileCount": fc})

  nginx_test = {"ok": False, "output": "nginx tidak terpasang di host ini", "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "mode": "local"}
  nginx_mode = "local"
  if shutil.which("nginx"):
    nginx_mode = "system"
    try:
      p = subprocess.run(["nginx", "-t"], capture_output=True, text=True, timeout=5)
      nginx_test = {"ok": p.returncode == 0, "output": (p.stderr or p.stdout or "").strip()[:3000], "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "mode": "system"}
    except Exception as ex:
      nginx_test["output"] = str(ex)

  def find_pm2_bin():
    cands = []
    w = shutil.which("pm2")
    if w: cands.append(w)
    for pat in (
      "/usr/local/bin/pm2", "/usr/bin/pm2",
      "/root/.nvm/versions/node/*/bin/pm2", "/home/*/.nvm/versions/node/*/bin/pm2",
      "/root/.local/share/fnm/node-versions/*/installation/bin/pm2", "/home/*/.local/share/fnm/node-versions/*/installation/bin/pm2",
      "/root/.volta/bin/pm2", "/home/*/.volta/bin/pm2",
      "/root/.npm-global/bin/pm2", "/home/*/.npm-global/bin/pm2",
      "/root/.bun/bin/pm2", "/home/*/.bun/bin/pm2",
      "/opt/*/bin/pm2"
    ):
      cands.extend(sorted(glob.glob(pat), reverse=True))
    for p in cands:
      if os.path.isfile(p) and os.access(p, os.X_OK):
        bdir = os.path.dirname(p)
        cur_path = os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin")
        new_path = bdir + ":" + cur_path if bdir not in cur_path.split(":") else cur_path
        return p, new_path
    return None, os.environ.get("PATH", "")

  def find_pm2_homes():
    homes, seen_h = [], set()
    def add_h(h):
      if not h: return
      rp = os.path.realpath(h)
      if rp not in seen_h and os.path.isdir(rp):
        seen_h.add(rp)
        homes.append(rp)
    for cp in glob.glob("/proc/[0-9]*/cmdline"):
      try:
        cmd = open(cp, "rb").read().replace(b"\\x00", b" ").decode("utf-8", "ignore")
        if "PM2" in cmd and "God Daemon" in cmd:
          m = re.search(r"God Daemon\\s*\\(([^)]+)\\)", cmd)
          if m: add_h(m.group(1).strip())
          ep = cp[:-7] + "environ"
          if os.path.isfile(ep):
            for item in open(ep, "rb").read().split(b"\\x00"):
              if item.startswith(b"PM2_HOME="):
                add_h(item.split(b"=", 1)[1].decode("utf-8", "ignore"))
      except Exception: pass
    for base in ["/root/.pm2", "/etc/.pm2", "/var/lib/pm2/.pm2"] + sorted(glob.glob("/home/*/.pm2")):
      if any(os.path.exists(os.path.join(base, m)) for m in ("pub.sock", "rpc.sock", "pm2.pid", "dump.pm2")):
        add_h(base)
    return homes

  pm2_apps, pm2_mode = [], "local"
  pm2_out_tail, pm2_err_tail = [], []
  pm2_app_logs = {}
  pm2_eco_name, pm2_eco_content = "ecosystem.config.json", ""
  pm2_bin, pm2_path = find_pm2_bin()
  pm2_homes = find_pm2_homes()
  if pm2_bin:
    pm2_mode = "system"
    seen_pm2 = set()
    target_homes = pm2_homes if pm2_homes else ([os.path.expanduser("~/.pm2")] if os.path.isdir(os.path.expanduser("~/.pm2")) else [])
    for phome in target_homes:
      try:
        penv = {**os.environ, "PM2_HOME": phome, "HOME": os.path.dirname(phome) or "/root", "PATH": pm2_path, "NO_COLOR": "1"}
        pr = subprocess.run([pm2_bin, "jlist"], env=penv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=5)
        raw = pr.stdout or ""
        s_idx, e_idx = raw.find("["), raw.rfind("]")
        if s_idx == -1 or e_idx <= s_idx:
          continue
        parsed_apps = json.loads(raw[s_idx:e_idx + 1])
        for app in parsed_apps:
          env = app.get("pm2_env") or {}
          mon = app.get("monit") or {}
          up = env.get("pm_uptime") or 0
          aname = str(app.get("name") or "app")[:64]
          pid_key = (phome, app.get("pm_id", 0), aname)
          if pid_key in seen_pm2:
            continue
          seen_pm2.add(pid_key)
          pm2_apps.append({
            "pmId": app.get("pm_id", 0),
            "name": aname,
            "status": env.get("status", "stopped"),
            "cpuPercent": float(mon.get("cpu") or 0),
            "memoryMb": round(float(mon.get("memory") or 0) / 1048576, 1),
            "restarts": int(env.get("restart_time") or 0),
            "uptimeSeconds": max(0, int(time.time() - up / 1000)) if env.get("status") == "online" and up else 0,
            "execMode": env.get("exec_mode", "fork_mode"),
            "instances": int(env.get("instances") or 1),
            "script": str(env.get("pm_exec_path") or "-")[-120:]
          })
          out_p = env.get("pm_out_log_path") or ""
          err_p = env.get("pm_err_log_path") or ""
          if not (out_p and os.path.isfile(out_p)):
            cand = os.path.join(phome, "logs", f"{aname}-out.log")
            if os.path.isfile(cand): out_p = cand
          if not (err_p and os.path.isfile(err_p)):
            cand = os.path.join(phome, "logs", f"{aname}-error.log")
            if os.path.isfile(cand): err_p = cand
          a_out = tail_lines(out_p, 80) if out_p else []
          a_err = tail_lines(err_p, 80) if err_p else []
          if aname not in pm2_app_logs:
            pm2_app_logs[aname] = {"outTail": a_out, "errTail": a_err}
          for ln in a_out[-35:]:
            pm2_out_tail.append(f"[{aname}] {ln}" if len(parsed_apps) > 1 or len(target_homes) > 1 else ln)
          for ln in a_err[-35:]:
            pm2_err_tail.append(f"[{aname}] {ln}" if len(parsed_apps) > 1 or len(target_homes) > 1 else ln)
          if not pm2_eco_content and env.get("pm_cwd"):
            for eco_fn in ("ecosystem.config.js", "ecosystem.config.cjs", "ecosystem.config.json"):
              ep = os.path.join(env["pm_cwd"], eco_fn)
              if os.path.isfile(ep):
                try:
                  pm2_eco_name = eco_fn
                  pm2_eco_content = open(ep, "r", encoding="utf-8", errors="replace").read(65536)
                  break
                except Exception: pass
      except Exception: pass

  if not pm2_out_tail or not pm2_err_tail:
    for phome in pm2_homes:
      ldir = os.path.join(phome, "logs")
      if not os.path.isdir(ldir): continue
      if not pm2_out_tail:
        for lf in sorted(glob.glob(os.path.join(ldir, "*-out.log")))[:8]:
          lbl = os.path.basename(lf)[:-8]
          for ln in tail_lines(lf, 30):
            pm2_out_tail.append(f"[{lbl}] {ln}")
      if not pm2_err_tail:
        for lf in sorted(glob.glob(os.path.join(ldir, "*-error.log")))[:8]:
          lbl = os.path.basename(lf)[:-10]
          for ln in tail_lines(lf, 30):
            pm2_err_tail.append(f"[{lbl}] {ln}")

  docker_mode = "cli" if shutil.which("docker") else "local"
  compose_cli_ok = False
  if shutil.which("docker"):
    try:
      p_dc = subprocess.run(["docker", "compose", "version"], capture_output=True, text=True, timeout=2)
      compose_cli_ok = p_dc.returncode == 0
    except Exception:
      compose_cli_ok = False
  if not compose_cli_ok and shutil.which("docker-compose"):
    compose_cli_ok = True

  docker_container_logs = {}
  if shutil.which("docker") and ct:
    for c in ct[:12]:
      cname = str(c.get("name") or "")
      if not cname: continue
      try:
        p_lg = subprocess.run(["docker", "logs", "--tail", "60", "--timestamps", cname], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=3)
        docker_container_logs[cname] = [ln.rstrip("\\n")[:400] for ln in (p_lg.stdout or "").splitlines() if ln.strip()][-60:]
      except Exception:
        docker_container_logs[cname] = []

  manual_compose_paths = []
  try:
    if os.path.isfile(compose_paths_file):
      raw_mp = json.load(open(compose_paths_file, "r", encoding="utf-8"))
      if isinstance(raw_mp, list):
        manual_compose_paths = [str(x).strip() for x in raw_mp if isinstance(x, str) and str(x).strip().startswith("/") and ".." not in str(x)][:30]
  except Exception:
    manual_compose_paths = []

  def extract_compose_services(yaml_txt):
    svcs, in_svcs, svc_indent = [], False, None
    for raw_ln in yaml_txt.splitlines():
      nc = re.sub(r"\\s+#.*$", "", raw_ln)
      if not nc.strip(): continue
      ind = len(nc) - len(nc.lstrip(" "))
      tr = nc.strip()
      if ind == 0:
        in_svcs = tr == "services:"
        svc_indent = None
        continue
      if not in_svcs or tr.startswith("-"): continue
      if svc_indent is None: svc_indent = ind
      if ind == svc_indent:
        m = re.match(r"^([a-zA-Z0-9._-]+)\\s*:", tr)
        if m and m.group(1) not in svcs:
          svcs.append(m.group(1))
          if len(svcs) >= 40: break
    return svcs

  compose_cands = {}
  compose_names = ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml")
  skip_dirs = {".git", "node_modules", "__pycache__", ".cache", "volumes", "pgdata", "mysql", "data"}

  def reg_compose(fp, src):
    if not fp or ".." in fp: return
    fp = os.path.normpath(fp)
    low = fp.lower()
    if not (low.endswith(".yml") or low.endswith(".yaml")): return
    if fp not in compose_cands or src == "manual":
      compose_cands[fp] = src

  def scan_compose_root(dpath, src, max_depth=1, depth=0):
    dpath = dpath.rstrip("/") or "/"
    if not os.path.isdir(dpath) or len(compose_cands) >= 50: return
    try:
      for ent in sorted(os.listdir(dpath))[:60]:
        ep = os.path.join(dpath, ent)
        if os.path.isfile(ep):
          el = ent.lower()
          is_yml = el.endswith(".yml") or el.endswith(".yaml")
          if el in compose_names or (src == "manual" and depth == 0 and is_yml) or ("compose" in el and is_yml):
            reg_compose(ep, src)
        elif depth < max_depth and os.path.isdir(ep) and not ent.startswith(".") and ent.lower() not in skip_dirs:
          scan_compose_root(ep, src, max_depth, depth + 1)
    except Exception: pass

  for mp in manual_compose_paths:
    mp_clean = mp.rstrip("/") or "/"
    if mp_clean.lower().endswith((".yml", ".yaml")):
      reg_compose(mp_clean, "manual")
    else:
      scan_compose_root(mp_clean, "manual", 3, 0)

  for ar in ("/opt", "/srv", "/docker", "/stacks", "/apps"):
    scan_compose_root(ar, "auto", 1, 0)
  for hp in glob.glob("/home/*")[:8]:
    scan_compose_root(hp, "auto", 1, 0)

  docker_compose_files = []
  for fp, src in list(compose_cands.items())[:50]:
    if os.path.isfile(fp):
      try:
        st = os.stat(fp)
        if st.st_size > 256 * 1024: continue
        content = open(fp, "r", encoding="utf-8", errors="replace").read(65536)
        docker_compose_files.append({
          "id": fp,
          "name": os.path.basename(os.path.dirname(fp)) + "/" + os.path.basename(fp),
          "filePath": fp,
          "projectDir": os.path.dirname(fp),
          "source": src,
          "exists": True,
          "services": extract_compose_services(content),
          "sizeBytes": st.st_size,
          "modifiedAt": datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat(),
          "content": content,
        })
      except Exception: pass
    elif src == "manual":
      docker_compose_files.append({
        "id": fp,
        "name": os.path.basename(os.path.dirname(fp)) + "/" + os.path.basename(fp),
        "filePath": fp,
        "projectDir": os.path.dirname(fp),
        "source": "manual",
        "exists": False,
        "services": [],
        "sizeBytes": 0,
        "modifiedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "content": "",
      })

  tools = {
    "nginxMode": nginx_mode,
    "pm2Mode": pm2_mode,
    "dockerMode": docker_mode,
    "composeCliAvailable": compose_cli_ok,
    "nginxFiles": nginx_files,
    "nginxDiscoveredDirs": discovered_dirs,
    "nginxTest": nginx_test,
    "pm2Apps": pm2_apps,
    "pm2EcosystemName": pm2_eco_name,
    "pm2EcosystemContent": pm2_eco_content,
    "dockerContainers": ct,
    "dockerComposePaths": manual_compose_paths,
    "dockerComposeFiles": docker_compose_files,
    "dockerContainerLogs": docker_container_logs,
    "nginxAccessTail": tail_lines("/var/log/nginx/access.log", 80),
    "nginxErrorTail": tail_lines("/var/log/nginx/error.log", 80),
    "pm2OutTail": pm2_out_tail[-150:],
    "pm2ErrorTail": pm2_err_tail[-150:],
    "pm2AppLogs": pm2_app_logs
  }
  try:
    with open(tools_cache_file, "w", encoding="utf-8") as tcf:
      json.dump({"ts": now, "procs": procs, "ct": ct, "svc": svc, "tools": tools}, tcf)
  except Exception:
    pass

bat_info = {"present": False, "percent": None, "status": "Unknown"}
ps_base = "/sys/class/power_supply"
if os.path.isdir(ps_base):
  caps, bst, ac = [], "Unknown", None
  for ent in os.listdir(ps_base):
    ep = os.path.join(ps_base, ent)
    try:
      tp = open(os.path.join(ep, "type")).read().strip() if os.path.isfile(os.path.join(ep, "type")) else ""
      if tp == "Mains" or ent.startswith(("AC", "ADP")):
        if os.path.isfile(os.path.join(ep, "online")):
          ac = open(os.path.join(ep, "online")).read().strip() == "1"
      elif tp in ("Battery", "UPS") or re.match(r"^BAT\\d+$", ent, re.I):
        if os.path.isfile(os.path.join(ep, "capacity")):
          caps.append(float(open(os.path.join(ep, "capacity")).read().strip()))
        if os.path.isfile(os.path.join(ep, "status")):
          bst = open(os.path.join(ep, "status")).read().strip()
    except Exception: pass
  if caps:
    bat_info = {"present": True, "percent": round(sum(caps) / len(caps), 1), "status": bst, "acConnected": ac}

sched_shut = os.path.isfile("/run/systemd/shutdown/scheduled")
login_events = []
login_seen = set()
failed_ssh_events = []
activity_events = []
act_seen = set()

def add_login_ev(usr, src_ip, mth):
  k = (usr.lower(), src_ip.lower())
  if usr and k not in login_seen:
    login_seen.add(k)
    login_events.append({"user": usr[:48], "sourceIp": src_ip[:64], "method": mth[:48]})

def add_act_ev(cat, act, usr, desc, src_ip=""):
  dk = (cat, act, usr.lower(), desc[:120])
  if desc and dk not in act_seen:
    act_seen.add(dk)
    item = {"category": cat, "action": act[:48], "user": (usr or "Host OS")[:48], "description": desc[:320]}
    if src_ip:
      item["sourceIp"] = src_ip[:64]
    activity_events.append(item)

ssh_acc_re = re.compile(r"(?:sshd|sshd-session)\\[\\d+\\]:\\s+Accepted\\s+(\\S+)\\s+for\\s+(?:invalid user\\s+)?(\\S+)\\s+from\\s+([0-9a-fA-F:.]+)\\s+port\\s+\\d+")
ssh_fail_re = re.compile(r"(?:sshd|sshd-session)\\[\\d+\\]:\\s+(?:Failed\\s+(?:password|publickey|keyboard-interactive[^\\s]*)\\s+for\\s+(?:invalid user\\s+)?(\\S+)\\s+from\\s+([0-9a-fA-F:.]+)\\s+port\\s+\\d+|Invalid user\\s+(\\S+)\\s+from\\s+([0-9a-fA-F:.]+)\\s+port\\s+\\d+|maximum authentication attempts exceeded for\\s+(?:invalid user\\s+)?(\\S+)\\s+from\\s+([0-9a-fA-F:.]+)\\s+port\\s+\\d+)", re.I)
ssh_pam_re = re.compile(r"(?:sshd|sshd-session)\\[\\d+\\]:\\s+pam_unix\\(sshd:session\\):\\s+session\\s+opened\\s+for\\s+user\\s+([^\\s(]+)")
tty_pam_re = re.compile(r"pam_unix\\(login:session\\):\\s+session\\s+opened\\s+for\\s+user\\s+([^\\s(]+)")
sudo_re = re.compile(r"sudo(?:\\[\\d+\\])?:\\s+([^\\s:]+)\\s*:.*?(?:USER=([^\\s;]+)\\s*;\\s*)?COMMAND=(.+)$")
usermod_re = re.compile(r"\\b(useradd|usermod|userdel|groupadd|groupdel|passwd|chpasswd)\\b(?:\\[\\d+\\])?:\\s+(.+)$")
dpkg_re = re.compile(r"^\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:\\d{2}:\\d{2}\\s+(install|upgrade|remove|purge)\\s+(\\S+)\\s+(\\S+)\\s+(\\S+)")

def add_fail_ssh(ln, seed_only=False):
  fm = ssh_fail_re.search(ln)
  if not fm:
    return False
  usr = (fm.group(1) or fm.group(3) or fm.group(5) or "unknown")[:48]
  ip = (fm.group(2) or fm.group(4) or fm.group(6) or "")[:64]
  if ip:
    ev = {"ip": ip, "user": usr}
    if seed_only:
      ev["seedOnly"] = True
    failed_ssh_events.append(ev)
  return True

off_file = "/tmp/jagaku-auth-" + node_id + ".json"
try:
  prev_off = json.load(open(off_file)) if os.path.isfile(off_file) else {}
except Exception:
  prev_off = {}
next_off = dict(prev_off)

def parse_auth_act(ln):
  sm = sudo_re.search(ln)
  if sm:
    inv, tgt, cmd = sm.group(1).strip(), (sm.group(2) or "root").strip(), sm.group(3).strip()
    add_act_ev("system", "sudo_command", inv, f"Menjalankan perintah sudo (as {tgt}): {cmd[:220]}")
    return
  um = usermod_re.search(ln)
  if um:
    add_act_ev("auth", um.group(1), "root/sudo", f"Perubahan akun/akses ({um.group(1)}): {um.group(2).strip()[:200]}")

for lp in ("/var/log/auth.log", "/var/log/secure"):
  if not os.path.isfile(lp): continue
  try:
    sz = os.path.getsize(lp)
    if lp not in prev_off:
      next_off[lp] = sz
      if sz > 0:
        with open(lp, "r", encoding="utf-8", errors="replace") as f:
          f.seek(max(0, sz - 65536))
          for ln in f.read().splitlines():
            add_fail_ssh(ln, seed_only=True)
      continue
    pos = 0 if sz < int(prev_off[lp]) else int(prev_off[lp])
    if sz > pos:
      with open(lp, "r", encoding="utf-8", errors="replace") as f:
        f.seek(max(pos, sz - 65536))
        chunk = f.read()
      next_off[lp] = sz
      for ln in chunk.splitlines():
        if add_fail_ssh(ln):
          continue
        m = ssh_acc_re.search(ln)
        if m:
          add_login_ev(m.group(2), m.group(3), "SSH (" + m.group(1) + ")")
        else:
          m2 = tty_pam_re.search(ln)
          if m2:
            add_login_ev(m2.group(1), "Console/TTY", "Console Login")
        parse_auth_act(ln)
  except Exception: pass

if shutil.which("journalctl"):
  try:
    cur = prev_off.get("journal_cursor")
    if not cur:
      jr = subprocess.run(["journalctl", "-n", "0", "--no-pager", "--show-cursor", "-t", "sshd", "-t", "sshd-session", "-u", "ssh", "-u", "sshd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      cm = re.search(r"^--\\s*cursor:\\s*(.+)$", jr.stdout or "", re.M)
      if cm: next_off["journal_cursor"] = cm.group(1).strip()
      if not failed_ssh_events:
        jr_seed = subprocess.run(["journalctl", "-n", "120", "--no-pager", "-t", "sshd", "-t", "sshd-session", "-u", "ssh", "-u", "sshd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
        for ln in (jr_seed.stdout or "").splitlines():
          add_fail_ssh(ln, seed_only=True)
    else:
      jr = subprocess.run(["journalctl", "--no-pager", "--show-cursor", "--after-cursor", str(cur), "-n", "60", "-t", "sshd", "-t", "sshd-session", "-u", "ssh", "-u", "sshd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      jout = jr.stdout or ""
      cm = re.search(r"^--\\s*cursor:\\s*(.+)$", jout, re.M)
      if cm: next_off["journal_cursor"] = cm.group(1).strip()
      pam_users = []
      for ln in jout.splitlines():
        if ln.startswith("-- cursor:"): continue
        if add_fail_ssh(ln):
          continue
        m = ssh_acc_re.search(ln)
        if m:
          add_login_ev(m.group(2), m.group(3), "SSH (" + m.group(1) + ")")
          continue
        m2 = tty_pam_re.search(ln)
        if m2:
          add_login_ev(m2.group(1), "Console/TTY", "Console Login")
          continue
        m3 = ssh_pam_re.search(ln)
        if m3:
          pam_users.append(m3.group(1))
      for pu in pam_users:
        if not any(ev["user"].lower() == pu.lower() for ev in login_events):
          add_login_ev(pu, "SSH Session", "SSH (PAM)")
  except Exception: pass

  try:
    acur = prev_off.get("act_journal_cursor")
    if not acur:
      jr2 = subprocess.run(["journalctl", "-n", "0", "--no-pager", "--show-cursor", "-t", "sudo", "-t", "useradd", "-t", "usermod", "-t", "userdel", "-t", "passwd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      cm2 = re.search(r"^--\\s*cursor:\\s*(.+)$", jr2.stdout or "", re.M)
      if cm2: next_off["act_journal_cursor"] = cm2.group(1).strip()
    else:
      jr2 = subprocess.run(["journalctl", "--no-pager", "--show-cursor", "--after-cursor", str(acur), "-n", "50", "-t", "sudo", "-t", "useradd", "-t", "usermod", "-t", "userdel", "-t", "passwd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      jout2 = jr2.stdout or ""
      cm2 = re.search(r"^--\\s*cursor:\\s*(.+)$", jout2, re.M)
      if cm2: next_off["act_journal_cursor"] = cm2.group(1).strip()
      for ln in jout2.splitlines():
        if not ln.startswith("-- cursor:"):
          parse_auth_act(ln)
  except Exception: pass

if shutil.which("who"):
  try:
    wr = subprocess.run(["who"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=2)
    cur_who = []
    for ln in (wr.stdout or "").splitlines():
      pts = ln.strip().split()
      if len(pts) < 2: continue
      u, tty = pts[0][:48], pts[1][:32]
      hm = re.search(r"\\(([^)]+)\\)\\s*$", ln.strip())
      src = hm.group(1)[:64] if hm else tty
      cur_who.append(f"{u}|{tty}|{src}")
    prev_who = prev_off.get("who_keys")
    if isinstance(prev_who, list):
      prev_set = set(prev_who)
      for wk in cur_who:
        if wk not in prev_set:
          u, tty, src = wk.split("|", 2)
          is_ip = bool(re.match(r"^\\d+\\.\\d+\\.\\d+\\.\\d+$", src) or ":" in src)
          add_login_ev(u, src, f"SSH ({tty})" if is_ip else f"Sesi Terminal ({tty})")
    next_off["who_keys"] = cur_who[:40]
  except Exception: pass

# Package manager install/upgrade/remove log
for plp in ("/var/log/dpkg.log", "/var/log/dnf.log", "/var/log/yum.log"):
  if not os.path.isfile(plp): continue
  try:
    sz = os.path.getsize(plp)
    if plp not in prev_off:
      next_off[plp] = sz
      continue
    pos = 0 if sz < int(prev_off[plp]) else int(prev_off[plp])
    if sz > pos:
      with open(plp, "r", encoding="utf-8", errors="replace") as f:
        f.seek(max(pos, sz - 32768))
        chunk = f.read()
      next_off[plp] = sz
      for ln in chunk.splitlines():
        dm = dpkg_re.match(ln.strip())
        if dm:
          act_d, pkg_d, old_v, new_v = dm.group(1), dm.group(2), dm.group(3), dm.group(4)
          ver_d = new_v if (new_v and new_v != "<none>") else old_v
          add_act_ev("system", "pkg_" + act_d, "root/apt", f'Paket sistem "{pkg_d}" ({ver_d}) di-{act_d}')
  except Exception: pass

# Shell history additions (.bash_history / .zsh_history)
hist_targets = []
for hn in (".bash_history", ".zsh_history"):
  rp = os.path.join("/root", hn)
  if os.path.isfile(rp): hist_targets.append(("root", rp))
for hp in glob.glob("/home/*/.bash_history") + glob.glob("/home/*/.zsh_history"):
  if os.path.isfile(hp):
    hu = os.path.basename(os.path.dirname(hp))
    hist_targets.append((hu, hp))

hist_off = prev_off.get("hist_off") if isinstance(prev_off.get("hist_off"), dict) else {}
next_hist = dict(hist_off)
for hu, hp in hist_targets[:20]:
  try:
    sz = os.path.getsize(hp)
    if hp not in hist_off:
      next_hist[hp] = sz
      continue
    pos = 0 if sz < int(hist_off[hp]) else int(hist_off[hp])
    if sz > pos:
      with open(hp, "r", encoding="utf-8", errors="replace") as f:
        f.seek(max(pos, sz - 16384))
        lines = [re.sub(r"^:\\s*\\d+:\\d+;", "", x).strip() for x in f.read().splitlines()]
      next_hist[hp] = sz
      for cl in [x for x in lines if x and not x.startswith("#")][-8:]:
        add_act_ev("system", "shell_command", hu, f"Menjalankan perintah shell: {cl[:220]}")
  except Exception: pass
next_off["hist_off"] = next_hist

# Critical /etc config file modifications
cfg_files = [p for p in ("/etc/ssh/sshd_config", "/etc/hosts", "/etc/crontab", "/etc/nginx/nginx.conf") if os.path.isfile(p)]
for cd in ("/etc/nginx/vhost", "/etc/nginx/vhosts", "/etc/nginx/sites-enabled", "/etc/nginx/conf.d"):
  if os.path.isdir(cd):
    cfg_files.extend([p for p in glob.glob(os.path.join(cd, "*"))[:25] if os.path.isfile(p)])
cfg_mtimes = prev_off.get("cfg_mtimes") if isinstance(prev_off.get("cfg_mtimes"), dict) else {}
next_cfg = dict(cfg_mtimes)
for cf in cfg_files:
  try:
    mt = round(os.path.getmtime(cf), 2)
    if cf in cfg_mtimes and abs(mt - float(cfg_mtimes[cf])) > 0.5:
      add_act_ev("nginx" if "/nginx" in cf else "config", "file_modified", "Host OS", f'Berkas konfigurasi "{cf}" dimodifikasi di server')
    next_cfg[cf] = mt
  except Exception: pass
next_off["cfg_mtimes"] = next_cfg

try:
  json.dump(next_off, open(off_file, "w"))
except Exception: pass

# Listening Ports via ss (cached 60 seconds to keep CPU near zero)
listening_ports = []
try:
  need_ports = True
  if os.path.isfile(ports_cache_file):
    try:
      st_p = os.stat(ports_cache_file)
      if now - st_p.st_mtime < 60:
        cp = json.load(open(ports_cache_file, "r", encoding="utf-8"))
        if isinstance(cp, list):
          listening_ports = cp
          need_ports = False
    except Exception:
      pass
  if need_ports:
    seen_p = set()
    ss_bin = shutil.which("ss")
    if ss_bin:
      sp = subprocess.run([ss_bin, "-tulnpH"], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      for ln in (sp.stdout or "").splitlines():
        cols = ln.strip().split()
        if len(cols) < 5: continue
        proto = "udp" if cols[0].lower().startswith("udp") else "tcp"
        ap = cols[4].strip()
        lc = ap.rfind(":")
        if lc <= 0: continue
        try:
          port_num = int(ap[lc+1:])
        except Exception:
          continue
        if port_num <= 0 or port_num > 65535: continue
        addr = ap[:lc].strip("[]").split("%")[0] or "*"
        pm = re.search(r'users:\\(\\("([^"]+)"', ln)
        proc_name = pm.group(1)[:48] if pm else ""
        k = (proto, addr, port_num)
        if k in seen_p: continue
        seen_p.add(k)
        is_pub = not (addr == "127.0.0.1" or addr.startswith("127.") or addr == "::1" or addr == "localhost")
        entry = {"protocol": proto, "address": addr[:64], "port": port_num, "exposedPublic": is_pub}
        if proc_name: entry["process"] = proc_name
        listening_ports.append(entry)
    listening_ports.sort(key=lambda x: (0 if x.get("exposedPublic") else 1, x.get("port", 0), x.get("protocol", "tcp")))
    listening_ports = listening_ports[:45]
    try:
      with open(ports_cache_file, "w", encoding="utf-8") as pf:
        json.dump(listening_ports, pf)
    except Exception:
      pass
except Exception:
  pass

# Ping Latency & Packet Loss (cached 30 seconds to keep agent ultra-light)
network_ping = None
try:
  custom_ping_target = ""
  if os.path.isfile(ping_target_file):
    try:
      cand_t = open(ping_target_file, "r", encoding="utf-8").read().strip()
      if cand_t and not cand_t.startswith("-") and re.match(r"^[a-zA-Z0-9][a-zA-Z0-9.:-]{0,119}$", cand_t):
        custom_ping_target = cand_t
    except Exception:
      pass
  primary_target = custom_ping_target or "1.1.1.1"
  need_ping = True
  if os.path.isfile(ping_cache_file):
    try:
      st_pg = os.stat(ping_cache_file)
      if now - st_pg.st_mtime < 30:
        cpg = json.load(open(ping_cache_file, "r", encoding="utf-8"))
        if isinstance(cpg, dict) and cpg.get("target") == primary_target:
          network_ping = cpg
          need_ping = False
    except Exception:
      pass
  if need_ping:
    def _detect_gw():
      try:
        with open("/proc/net/route", "r", encoding="utf-8") as rf:
          for rln in rf.read().splitlines()[1:]:
            cols = rln.split()
            if len(cols) >= 4 and cols[1] == "00000000" and (int(cols[3], 16) & 2) != 0 and re.match(r"^[0-9a-fA-F]{8}$", cols[2]):
              v = int(cols[2], 16)
              ip = f"{v & 255}.{(v >> 8) & 255}.{(v >> 16) & 255}.{(v >> 24) & 255}"
              if ip != "0.0.0.0":
                return ip
      except Exception:
        pass
      return None

    def _classify_ping(avg_ms, loss_pct):
      if loss_pct >= 100 or avg_ms is None:
        return "down"
      if loss_pct > 0:
        return "loss"
      if avg_ms >= 150:
        return "high"
      return "ok"

    def _probe_tcp(tgt, lbl):
      ports = [443, 53] if tgt in ("1.1.1.1", "8.8.8.8") else [443, 80, 22]
      chosen_port = ports[0]
      samples, lost = [], 0
      for i in range(3):
        rtt = None
        try_list = ports if i == 0 else [chosen_port]
        for p in try_list:
          t0 = time.monotonic()
          try:
            s = socket.create_connection((tgt, p), timeout=1.0)
            s.close()
            rtt = round((time.monotonic() - t0) * 1000.0, 1)
            chosen_port = p
            break
          except Exception:
            pass
        if rtt is not None:
          samples.append(rtt)
        else:
          lost += 1
        if i < 2:
          time.sleep(0.08)
      loss_pct = round((lost / 3.0) * 100.0, 1)
      if not samples:
        return {"label": lbl, "target": tgt, "avgMs": None, "minMs": None, "maxMs": None, "jitterMs": None, "packetLossPercent": 100.0, "status": "down", "method": "tcp"}
      mn, mx = round(min(samples), 1), round(max(samples), 1)
      av = round(sum(samples) / len(samples), 1)
      return {"label": lbl, "target": tgt, "avgMs": av, "minMs": mn, "maxMs": mx, "jitterMs": round(mx - mn, 1), "packetLossPercent": loss_pct, "status": _classify_ping(av, loss_pct), "method": "tcp"}

    def _probe_ping(tgt, lbl):
      ping_bin = shutil.which("ping")
      if ping_bin:
        try:
          pr = subprocess.run([ping_bin, "-n", "-q", "-c", "3", "-i", "0.2", "-W", "1", tgt], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=4)
          err_low = (pr.stderr or "").lower()
          perm_err = ("operation not permitted" in err_low) or ("permission denied" in err_low)
          out_txt = pr.stdout or ""
          if not perm_err and out_txt:
            lm = re.search(r"(\\d+(?:\\.\\d+)?)%\\s+packet loss", out_txt, re.I)
            loss_pct = round(float(lm.group(1)), 1) if lm else 100.0
            rm = re.search(r"(?:rtt|round-trip)\\s+min/avg/max(?:/(?:mdev|stddev))?\\s*=\\s*([0-9.]+)/([0-9.]+)/([0-9.]+)(?:/([0-9.]+))?\\s*ms", out_txt, re.I)
            if rm:
              mn, av, mx = round(float(rm.group(1)), 1), round(float(rm.group(2)), 1), round(float(rm.group(3)), 1)
              jit = round(float(rm.group(4)), 1) if rm.group(4) else None
              return {"label": lbl, "target": tgt, "avgMs": av, "minMs": mn, "maxMs": mx, "jitterMs": jit, "packetLossPercent": loss_pct, "status": _classify_ping(av, loss_pct), "method": "icmp"}
            return {"label": lbl, "target": tgt, "avgMs": None, "minMs": None, "maxMs": None, "jitterMs": None, "packetLossPercent": loss_pct, "status": _classify_ping(None, loss_pct), "method": "icmp"}
        except Exception:
          pass
      return _probe_tcp(tgt, lbl)

    gw_ip = _detect_gw()
    primary_lbl = f"Target ({primary_target})" if custom_ping_target else "Internet (1.1.1.1)"
    probes = [_probe_ping(primary_target, primary_lbl)]
    if gw_ip and gw_ip != primary_target:
      probes.append(_probe_ping(gw_ip, f"Gateway ({gw_ip})"))
    prim = probes[0]
    network_ping = {
      "target": prim["target"],
      "avgMs": prim["avgMs"],
      "minMs": prim["minMs"],
      "maxMs": prim["maxMs"],
      "jitterMs": prim["jitterMs"],
      "packetLossPercent": prim["packetLossPercent"],
      "status": prim["status"],
      "method": prim["method"],
      "probes": probes,
      "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    try:
      with open(ping_cache_file, "w", encoding="utf-8") as pgf:
        json.dump(network_ping, pgf)
    except Exception:
      pass
except Exception:
  pass

docker_df = None
try:
  if shutil.which("docker"):
    need_ddf = True
    if os.path.isfile(docker_df_cache_file):
      try:
        st_ddf = os.stat(docker_df_cache_file)
        if now - st_ddf.st_mtime < 900:
          cddf = json.load(open(docker_df_cache_file, "r", encoding="utf-8"))
          if isinstance(cddf, dict) and "imagesSizeBytes" in cddf:
            docker_df = cddf
            need_ddf = False
      except Exception:
        pass
    if need_ddf:
      def _parse_dk_bytes(raw_v):
        s = str(raw_v or "").split("(", 1)[0].strip()
        m = re.match(r"^([0-9]+(?:[.,][0-9]+)?)\\s*([a-zA-Z]+)?$", s)
        if not m:
          return 0
        val = float(m.group(1).replace(",", "."))
        unit = (m.group(2) or "b").lower()
        mult = {"b": 1, "kb": 1000, "kib": 1024, "mb": 1000**2, "mib": 1024**2, "gb": 1000**3, "gib": 1024**3, "tb": 1000**4, "tib": 1024**4}.get(unit, 1)
        return int(round(max(0.0, val * mult)))

      dpr = subprocess.run(["docker", "system", "df", "--format", "{{json .}}"], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=6)
      if dpr.returncode == 0 and dpr.stdout:
        ddf_obj = {
          "imagesSizeBytes": 0,
          "imagesReclaimableBytes": 0,
          "containersSizeBytes": 0,
          "volumesSizeBytes": 0,
          "buildCacheSizeBytes": 0,
          "buildCacheReclaimableBytes": 0,
          "totalReclaimableBytes": 0,
          "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
        for dln in dpr.stdout.splitlines():
          dtr = dln.strip()
          if not dtr.startswith("{"):
            continue
          try:
            row = json.loads(dtr)
            rtyp = str(row.get("Type") or "").lower()
            rsz = _parse_dk_bytes(row.get("Size"))
            rrec = _parse_dk_bytes(row.get("Reclaimable"))
            try:
              rcnt = int(row.get("TotalCount"))
            except Exception:
              rcnt = None
            if "image" in rtyp:
              if rcnt is not None: ddf_obj["imagesCount"] = rcnt
              ddf_obj["imagesSizeBytes"] = rsz
              ddf_obj["imagesReclaimableBytes"] = rrec
            elif "container" in rtyp:
              if rcnt is not None: ddf_obj["containersCount"] = rcnt
              ddf_obj["containersSizeBytes"] = rsz
            elif "volume" in rtyp:
              if rcnt is not None: ddf_obj["volumesCount"] = rcnt
              ddf_obj["volumesSizeBytes"] = rsz
            elif "build" in rtyp:
              ddf_obj["buildCacheSizeBytes"] = rsz
              ddf_obj["buildCacheReclaimableBytes"] = rrec
          except Exception:
            pass
        ddf_obj["totalReclaimableBytes"] = ddf_obj["imagesReclaimableBytes"] + ddf_obj["buildCacheReclaimableBytes"]
        docker_df = ddf_obj
        try:
          with open(docker_df_cache_file, "w", encoding="utf-8") as ddf_f:
            json.dump(docker_df, ddf_f)
        except Exception:
          pass
except Exception:
  pass

payload = {
  "hostname": socket.gethostname() or node_id,
  "platform": platform_name,
  "arch": arch,
  "kernel": kernel,
  "cpuModel": cpu_model,
  "cpuPercent": cpu_pct,
  "cpuCores": cores,
  "perCore": per_core,
  "loadAvg": [round(l1, 2), round(l5, 2), round(l15, 2)],
  "memoryTotalBytes": mem_total,
  "memoryUsedBytes": mem_used,
  "memoryAvailableBytes": mem_avail,
  "memoryCachedBytes": mem_cached,
  "swapTotalBytes": swap_total,
  "swapUsedBytes": swap_used,
  "storageTotalBytes": disk_total,
  "storageUsedBytes": disk_used,
  "diskReadKbps": disk_read_kbps,
  "diskWriteKbps": disk_write_kbps,
  "partitions": partitions,
  "diskHealth": disk_health,
  "rxRateKbps": round(total_rx_kbps, 1),
  "txRateKbps": round(total_tx_kbps, 1),
  "totalRxBytes": total_rx_b,
  "totalTxBytes": total_tx_b,
  "interfaces": interfaces,
  **({"ping": network_ping} if isinstance(network_ping, dict) else {}),
  **({"dockerDiskUsage": docker_df} if isinstance(docker_df, dict) else {}),
  "localIp": local_ips[0] if local_ips else "",
  "localIps": local_ips,
  "temperatures": temps,
  "tempC": max_temp,
  "uptimeSeconds": uptime_sec,
  "battery": bat_info,
  "shutdownScheduled": bool(sched_shut),
  "loginEvents": login_events[:5],
  "failedSshEvents": failed_ssh_events[:150],
  "listeningPorts": listening_ports,
  "activityEvents": activity_events[:25],
  "processes": procs,
  "systemUpdates": sys_updates,
  "containers": ct,
  "services": svc,
  "toolsSnapshot": tools,
}
with open(out_file, "w", encoding="utf-8") as f:
  json.dump(payload, f)
PYEOF
  fi

  if [ "$BUILT_PY" -ne 1 ]; then
    HOST=$(hostname 2>/dev/null || echo "$NODE_ID")
    HOST=$(printf '%s' "$HOST" | tr -d '"\\\\\\r\\n')
    KERNEL=$(uname -r 2>/dev/null || echo "-")
    ARCH=$(uname -m 2>/dev/null || echo "x86_64")
    OS_PLAT=$(grep -m1 '^PRETTY_NAME=' /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d '"\\r\\n' || uname -sr)
    CPU_MOD=$(awk -F: '/model name/{gsub(/^ +/,"",$2); print $2; exit}' /proc/cpuinfo 2>/dev/null || echo "Linux CPU")
    CPU_MOD=$(printf '%s' "$CPU_MOD" | tr -d '"\\\\\\r\\n')
    LOCAL_IP=$(hostname -I 2>/dev/null | tr ' ' '\\n' | grep -E '^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$' | grep -vE '^(127\\.|169\\.254\\.)' | head -n 1 || true)
    read -r CPU_A1 CPU_T1 <<< $(LC_ALL=C awk '/^cpu /{a=$2+$3+$4+$7+$8+$9; i=$5+$6; printf "%.0f %.0f", a, a+i; exit}' /proc/stat 2>/dev/null || echo "0 0")
    sleep 1
    read -r CPU_A2 CPU_T2 <<< $(LC_ALL=C awk '/^cpu /{a=$2+$3+$4+$7+$8+$9; i=$5+$6; printf "%.0f %.0f", a, a+i; exit}' /proc/stat 2>/dev/null || echo "0 0")
    CPU_PCT=$(LC_ALL=C awk -v a1="$CPU_A1" -v t1="$CPU_T1" -v a2="$CPU_A2" -v t2="$CPU_T2" 'BEGIN{dt=t2-t1; da=a2-a1; if(dt>0) printf "%.1f", (da/dt)*100; else printf "0"}')
    read -r DISK_TOTAL DISK_USED <<< $(LC_ALL=C df -B1 -P / 2>/dev/null | LC_ALL=C awk 'NR>1 {t+=$2; u+=$3} END {printf "%.0f %.0f", t, u}' || echo "0 0")
    read -r MEM_TOTAL MEM_USED <<< $(LC_ALL=C awk '/MemTotal:/{t=$2*1024} /MemAvailable:/{a=$2*1024} END{u=t-a; if(u<0)u=0; printf "%.0f %.0f", t, u}' /proc/meminfo 2>/dev/null || echo "0 0")
    UPTIME=$(LC_ALL=C awk '{print int($1)}' /proc/uptime 2>/dev/null || echo 0)
    CORES=$(nproc 2>/dev/null || echo 1)
    read -r L1 L5 L15 _ < /proc/loadavg 2>/dev/null || { L1="0.0"; L5="0.0"; L15="0.0"; }
    printf '{"hostname":"%s","localIp":"%s","platform":"%s","kernel":"%s","arch":"%s","cpuModel":"%s","cpuPercent":%s,"cpuCores":%s,"loadAvg":[%s,%s,%s],"memoryTotalBytes":%s,"memoryUsedBytes":%s,"storageTotalBytes":%s,"storageUsedBytes":%s,"uptimeSeconds":%s}' \\
      "$HOST" "$LOCAL_IP" "$OS_PLAT" "$KERNEL" "$ARCH" "$CPU_MOD" "$CPU_PCT" "$CORES" "$L1" "$L5" "$L15" "$MEM_TOTAL" "$MEM_USED" "$DISK_TOTAL" "$DISK_USED" "$UPTIME" > "$PAYLOAD_FILE"
  fi

  RESP=""
  HTTP_CODE=$(curl -s -o "$RESP_FILE" -w "%{http_code}" -X POST "$INGEST_URL" \\
    -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" \\
    -H "Accept: application/json, text/plain, */*" \\
    -H "Content-Type: application/json" \\
    -H "X-Node-Id: $NODE_ID" \\
    -H "Authorization: Bearer $TOKEN" \\
    --data-binary @"$PAYLOAD_FILE" 2>/dev/null || echo "000")

  if [ "$HTTP_CODE" = "200" ]; then
    RESP=$(cat "$RESP_FILE" 2>/dev/null || echo "")
  else
    ERR_BODY=$(cat "$RESP_FILE" 2>/dev/null || echo "Koneksi gagal")
    if echo "$ERR_BODY" | grep -qiE "challenge-platform|__cf|cloudflare|just a moment"; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] [jagaku-agent] Ingest HTTP $HTTP_CODE: Terhalang Cloudflare Challenge / Bot Fight Mode. Buat WAF Custom Rule di Cloudflare: URI Path starts_with /api/cluster/ingest -> Action: Skip WAF & Bot Management." >&2
    elif echo "$ERR_BODY" | grep -q "<html"; then
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] [jagaku-agent] Ingest HTTP $HTTP_CODE: Server merespons halaman HTML (kemungkinan proxy/reverse proxy error)." >&2
    else
      echo "[$(date '+%Y-%m-%d %H:%M:%S')] [jagaku-agent] Ingest HTTP $HTTP_CODE: $ERR_BODY" >&2
    fi
    RESP=""
  fi
  rm -f "$RESP_FILE" "$PAYLOAD_FILE"

  if [ -n "$RESP" ] && command -v python3 >/dev/null 2>&1; then
    ACK_BODY=$(RESP_JSON="$RESP" M_UPDATES="$UPDATES_FILE" M_COMPOSE_PATHS="$COMPOSE_PATHS_FILE" M_PING_TARGET="$PING_TARGET_FILE" M_DOCKER_DF_CACHE="$DOCKER_DF_CACHE_FILE" python3 - << 'PYEOF'
import datetime, json, os, re, shutil, subprocess
try:
  data = json.loads(os.environ.get("RESP_JSON", "{}"))
  updates_file = os.environ.get("M_UPDATES", "/tmp/jagaku-updates.json")
  compose_paths_file = os.environ.get("M_COMPOSE_PATHS", "/tmp/jagaku-compose-paths.json")
  ping_target_file = os.environ.get("M_PING_TARGET", "/tmp/jagaku-ping-target.txt")
  docker_df_cache_file = os.environ.get("M_DOCKER_DF_CACHE", "/tmp/jagaku-dockerdf.json")
  if isinstance(data.get("pingTarget"), str):
    try:
      pt_val = data["pingTarget"].strip()
      with open(ping_target_file, "w", encoding="utf-8") as ptf:
        ptf.write(pt_val)
    except Exception:
      pass
  if isinstance(data.get("dockerComposePaths"), list):
    try:
      clean_cp = [str(x).strip() for x in data["dockerComposePaths"] if isinstance(x, str) and str(x).strip().startswith("/") and ".." not in str(x)][:30]
      with open(compose_paths_file, "w", encoding="utf-8") as cf:
        json.dump(clean_cp, cf)
    except Exception:
      pass
  cmds = data.get("commands") or []
  results = []
  for c in cmds:
    cid, ttype, tid, act = str(c.get("id","")), str(c.get("targetType","")), str(c.get("targetId","")), str(c.get("action",""))
    if ttype == "docker" and act == "prune_cache":
      try:
        p1 = subprocess.run(["docker", "image", "prune", "-f"], capture_output=True, text=True, timeout=45)
        p2 = subprocess.run(["docker", "builder", "prune", "-f"], capture_output=True, text=True, timeout=45)
        try:
          if os.path.isfile(docker_df_cache_file):
            os.remove(docker_df_cache_file)
        except Exception:
          pass
        ok_p = p1.returncode == 0 and p2.returncode == 0
        out_p = ((p1.stdout or "") + " " + (p2.stdout or "")).strip()
        msg_p = (out_p or (p1.stderr or "") or (p2.stderr or "") or "Cache build & dangling image Docker dibersihkan").strip()[:160]
        results.append({"id": cid, "ok": ok_p, "message": msg_p})
      except Exception as ex:
        results.append({"id": cid, "ok": False, "message": str(ex)[:160]})
      continue
    if ttype == "system" and act in ("check_updates", "upgrade"):
      try:
        uname = os.uname()
        plat = f"{uname.sysname} {uname.release}"
        if os.path.isfile("/etc/os-release"):
          txt = open("/etc/os-release", "r", encoding="utf-8", errors="replace").read()
          m = re.search(r'^PRETTY_NAME="([^"]+)"', txt, re.M) or re.search(r'^NAME="([^"]+)"', txt, re.M)
          if m: plat = m.group(1).strip()
        out_msg = ""
        ok_flag = True
        if act == "upgrade":
          env = {**os.environ, "DEBIAN_FRONTEND": "noninteractive", "LC_ALL": "C"}
          if shutil.which("apt-get"):
            p = subprocess.run(["apt-get", "upgrade", "-y"], env=env, capture_output=True, text=True, timeout=120)
            ok_flag = p.returncode == 0
            out_msg = (p.stderr or p.stdout or "Upgrade selesai")[-160:]
          elif shutil.which("apk"):
            p = subprocess.run(["apk", "upgrade"], env=env, capture_output=True, text=True, timeout=120)
            ok_flag = p.returncode == 0
            out_msg = (p.stderr or p.stdout or "Upgrade selesai")[-160:]
          elif shutil.which("dnf"):
            p = subprocess.run(["dnf", "upgrade", "-y"], env=env, capture_output=True, text=True, timeout=120)
            ok_flag = p.returncode == 0
            out_msg = (p.stderr or p.stdout or "Upgrade selesai")[-160:]
          else:
            ok_flag = False
            out_msg = "Package manager (apt/apk/dnf) tidak ditemukan"
        elif shutil.which("apt-get"):
          subprocess.run(["apt-get", "update", "-qq"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=20)
        pm_name, pkgs, up_cnt = "generic", [], 0
        if shutil.which("apt"):
          pm_name = "apt"
          p = subprocess.run(["apt", "list", "--upgradable"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=8)
          lines = [ln.strip() for ln in p.stdout.splitlines() if "/" in ln and "[upgradable" in ln.lower()]
          pkgs = [ln.split("/", 1)[0].strip() for ln in lines[:30]]
          up_cnt = len(lines)
        elif shutil.which("apk"):
          pm_name = "apk"
          p = subprocess.run(["apk", "version", "-v"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=8)
          lines = [ln.strip() for ln in p.stdout.splitlines() if "[upgradable]" in ln]
          pkgs = [ln.split(" ", 1)[0].strip() for ln in lines[:30]]
          up_cnt = len(lines)
        elif shutil.which("dnf"):
          pm_name = "dnf"
          p = subprocess.run(["dnf", "-q", "check-update"], env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True, timeout=10)
          lines = [ln.strip() for ln in p.stdout.splitlines() if ln.strip() and not ln.startswith("Last metadata")]
          pkgs = [ln.split()[0].strip() for ln in lines[:30]]
          up_cnt = len(lines)
        info = {"osRelease": plat, "kernel": f"{uname.sysname} {uname.release} ({uname.machine})", "packageManager": pm_name, "upgradableCount": up_cnt, "packages": pkgs, "lastChecked": datetime.datetime.now(datetime.timezone.utc).isoformat()}
        with open(updates_file, "w", encoding="utf-8") as uf:
          json.dump(info, uf)
        results.append({"id": cid, "ok": ok_flag, "message": out_msg or f"Selesai cek update: {up_cnt} paket tersedia ({pm_name})"})
      except Exception as ex:
        results.append({"id": cid, "ok": False, "message": str(ex)[:160]})
      continue
    if ttype == "compose":
      if act not in ("up","down","restart","pull","stop") or not tid.startswith("/") or ".." in tid or re.search(r"[\\s\\\"'\\x60;|&$()<>]", tid) or not tid.lower().endswith((".yml",".yaml")) or not os.path.isfile(tid):
        results.append({"id": cid, "ok": False, "message": "File Docker Compose tidak valid atau tidak ditemukan"})
        continue
      try:
        dc_ok = shutil.which("docker") and subprocess.run(["docker", "compose", "version"], capture_output=True, timeout=2).returncode == 0
        dc_base = ["docker", "compose"] if dc_ok else (["docker-compose"] if shutil.which("docker-compose") else None)
        if not dc_base:
          results.append({"id": cid, "ok": False, "message": "Docker Compose CLI tidak terpasang"})
          continue
        sub_args = ["up", "-d"] if act == "up" else [act]
        p = subprocess.run(dc_base + ["-f", tid] + sub_args, cwd=os.path.dirname(tid), capture_output=True, text=True, timeout=90)
        msg = (p.stderr or p.stdout or f"compose {act} {os.path.basename(tid)} selesai").strip()[-180:]
        results.append({"id": cid, "ok": p.returncode == 0, "message": msg})
      except Exception as ex:
        results.append({"id": cid, "ok": False, "message": str(ex)[:160]})
      continue
    if act not in ("start","stop","restart","reload","test") or not re.match(r"^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$", tid) or ".." in tid:
      results.append({"id": cid, "ok": False, "message": "Target atau aksi ditolak"})
      continue
    if ttype == "nginx":
      cmd = ["nginx", "-t"] if act == "test" else ["nginx", "-s", "reload"]
      p = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
    elif ttype == "pm2":
      import glob as _glob
      pm2_cands = [shutil.which("pm2")] if shutil.which("pm2") else []
      for _pat in ("/usr/local/bin/pm2","/usr/bin/pm2","/root/.nvm/versions/node/*/bin/pm2","/home/*/.nvm/versions/node/*/bin/pm2","/root/.volta/bin/pm2","/home/*/.volta/bin/pm2","/root/.npm-global/bin/pm2","/home/*/.npm-global/bin/pm2"):
        pm2_cands.extend(sorted(_glob.glob(_pat), reverse=True))
      p_bin = next((x for x in pm2_cands if x and os.path.isfile(x) and os.access(x, os.X_OK)), "pm2")
      p_path = (os.path.dirname(p_bin) + ":" + os.environ.get("PATH", "")) if os.path.sep in p_bin else os.environ.get("PATH", "")
      p_homes = [b for b in ["/root/.pm2","/etc/.pm2"] + sorted(_glob.glob("/home/*/.pm2")) if any(os.path.exists(os.path.join(b, m)) for m in ("pub.sock","rpc.sock","pm2.pid"))]
      target_env = {**os.environ, "PATH": p_path, "NO_COLOR": "1"}
      for _ph in p_homes:
        try:
          _ev = {**target_env, "PM2_HOME": _ph, "HOME": os.path.dirname(_ph) or "/root"}
          _jl = subprocess.run([p_bin, "jlist"], env=_ev, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=4).stdout or ""
          _si, _ei = _jl.find("["), _jl.rfind("]")
          if _si != -1 and _ei > _si and any(str(a.get("name","")) == tid or str(a.get("pm_id","")) == tid for a in json.loads(_jl[_si:_ei+1])):
            target_env = _ev
            break
        except Exception: pass
      p = subprocess.run([p_bin, act, tid], env=target_env, capture_output=True, text=True, timeout=15)
    elif ttype == "container" or ttype == "docker":
      p = subprocess.run(["docker", act, tid], capture_output=True, text=True, timeout=15)
    else:
      p = subprocess.run(["systemctl", act, tid], capture_output=True, text=True, timeout=15)
    msg = (p.stderr or p.stdout or f"{act} {tid} selesai").strip()[:160]
    results.append({"id": cid, "ok": p.returncode == 0, "message": msg})
  if results:
    print(json.dumps({"results": results}))
except Exception:
  pass
PYEOF
)
    if [ -n "$ACK_BODY" ]; then
      rm -f "$TOOLS_CACHE_FILE" "$DOCKER_DF_CACHE_FILE"
      curl -s -X POST "$ACK_URL" \\
        -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" \\
        -H "Accept: application/json, text/plain, */*" \\
        -H "Content-Type: application/json" \\
        -H "X-Node-Id: $NODE_ID" \\
        -H "Authorization: Bearer $TOKEN" \\
        -d "$ACK_BODY" >/dev/null 2>&1 || true
    fi

    TERM_SID=$(RESP_JSON="$RESP" python3 - << 'PYEOF'
import json, os
try:
  d = json.loads(os.environ.get("RESP_JSON", "{}"))
  print(str(d.get("terminalSessionId") or "").strip())
except Exception:
  pass
PYEOF
)
    if [ -n "$TERM_SID" ]; then
      PREV_PID=$(cat "$TERM_PID_FILE" 2>/dev/null || echo "")
      PREV_SID=$(cat "$TERM_SID_FILE" 2>/dev/null || echo "")
      NEED_START=1
      if [ -n "$PREV_PID" ] && kill -0 "$PREV_PID" 2>/dev/null; then
        if [ "$PREV_SID" = "$TERM_SID" ]; then
          NEED_START=0
        else
          kill "$PREV_PID" 2>/dev/null || true
          sleep 0.2
        fi
      fi
      if [ "$NEED_START" -eq 1 ]; then
        printf '%s' "$TERM_SID" > "$TERM_SID_FILE"
        (
          TERM_URL="$TERM_URL" NODE_ID="$NODE_ID" TOKEN="$TOKEN" TERM_SID="$TERM_SID" TERM_PID_FILE="$TERM_PID_FILE" python3 - << 'PTYPEOF'
import base64, fcntl, json, os, pty, select, signal, struct, termios, time, urllib.request, urllib.error

term_url = os.environ["TERM_URL"]
node_id = os.environ["NODE_ID"]
token = os.environ["TOKEN"]
session_id = os.environ["TERM_SID"]
pid_file = os.environ["TERM_PID_FILE"]

with open(pid_file, "w") as pf:
  pf.write(str(os.getpid()))

shell = "/bin/bash" if os.path.exists("/bin/bash") else "/bin/sh"
cols, rows = 100, 30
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

def post_exchange(out_b64="", exited=False, exit_code=0):
  body = json.dumps({"sessionId": session_id, "outputB64": out_b64, "exited": exited, "exitCode": exit_code}).encode("utf-8")
  req = urllib.request.Request(term_url, data=body, method="POST", headers={
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Node-Id": node_id,
    "Authorization": "Bearer " + token,
  })
  with urllib.request.urlopen(req, timeout=8) as r:
    return json.loads(r.read().decode("utf-8"))

alive = True
exited = False
exit_code = 0
fails = 0
last_cols, last_rows = cols, rows

while alive:
  chunks = []
  try:
    rlist, _, _ = select.select([master_fd], [], [], 0.12)
    if rlist:
      while True:
        try:
          d = os.read(master_fd, 16384)
          if not d:
            exited = True
            alive = False
            break
          chunks.append(d)
          if sum(len(x) for x in chunks) >= 32768:
            break
        except BlockingIOError:
          break
        except OSError:
          exited = True
          alive = False
          break
  except Exception:
    pass

  if not exited:
    try:
      wpid, st = os.waitpid(pid, os.WNOHANG)
      if wpid == pid:
        exit_code = os.waitstatus_to_exitcode(st) if hasattr(os, "waitstatus_to_exitcode") else (st >> 8)
        exited = True
        alive = False
    except ChildProcessError:
      exited = True
      alive = False

  out_b64 = base64.b64encode(b"".join(chunks)).decode("ascii") if chunks else ""
  try:
    resp = post_exchange(out_b64, exited=exited, exit_code=exit_code)
    fails = 0
    if not resp.get("active", False):
      alive = False
      break
    nc = max(20, min(300, int(resp.get("cols", last_cols))))
    nr = max(10, min(120, int(resp.get("rows", last_rows))))
    if nc != last_cols or nr != last_rows:
      last_cols, last_rows = nc, nr
      fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", nr, nc, 0, 0))
    for in_b64 in (resp.get("inputB64List") or []):
      try:
        raw_in = base64.b64decode(in_b64)
        if raw_in:
          os.write(master_fd, raw_in)
      except Exception:
        pass
  except urllib.error.HTTPError as he:
    if he.code in (401, 403, 404):
      alive = False
      break
    fails += 1
  except Exception:
    fails += 1

  if fails >= 20:
    break
  if not chunks and alive:
    time.sleep(0.08)

try:
  os.close(master_fd)
except Exception:
  pass
try:
  os.kill(pid, signal.SIGTERM)
except Exception:
  pass
try:
  if os.path.exists(pid_file) and open(pid_file).read().strip() == str(os.getpid()):
    os.remove(pid_file)
except Exception:
  pass
PTYPEOF
        ) </dev/null >/dev/null 2>&1 &
      fi
    fi
  fi
  sleep 5
done
EOF

# Install & register as systemd service
sudo mkdir -p /usr/local/bin
sudo cp jagaku-agent.sh /usr/local/bin/jagaku-agent.sh
sudo chmod +x /usr/local/bin/jagaku-agent.sh

sudo tee /etc/systemd/system/jagaku-agent.service > /dev/null << 'SERVICEEOF'
[Unit]
Description=jagAku Server Push Agent
After=network.target

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/jagaku-agent.sh
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
SERVICEEOF

sudo systemctl daemon-reload
sudo systemctl enable jagaku-agent
sudo systemctl restart jagaku-agent

echo "✅ jagAku Agent berhasil diinstal & dijalankan via systemd!"
echo "   - Cek status:  sudo systemctl status jagaku-agent"
echo "   - Hentikan:    sudo systemctl stop jagaku-agent"
echo "   - Jalankan:    sudo systemctl start jagaku-agent"
echo "   - Lihat log:   sudo journalctl -u jagaku-agent -f"
`;
}

export const MonitorView: React.FC<MonitorViewProps> = ({
  metrics,
  history,
  clusterNodes,
  alertConfig,
  alertHistory,
  initialSubTab = 'cluster',
  onSubTabChange,
  openAddServerTrigger = 0,
  focusNodeId = '',
  focusMonitorId = '',
  focusTrigger = 0,
  telemetryRange,
  onChangeTelemetryRange,
  onRefreshCluster,
  uptimeMonitors,
  onRefreshUptime,
  authToken,
  authFetch,
  soundEnabled = true,
  onToggleSound,
  onTestSound,
}) => {
  const { pick } = useI18n();
  const [subTab, setSubTab] = useState<MonitorSubTab>(initialSubTab);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('local-node');
  const [dockerNodeFilter, setDockerNodeFilter] = useState<string>('all');
  const [selectedDockerContainerName, setSelectedDockerContainerName] = useState<string>('');
  const composeSectionRef = useRef<HTMLDivElement | null>(null);
  const dockerLogsSectionRef = useRef<HTMLDivElement | null>(null);

  const selectSubTab = (next: MonitorSubTab) => {
    setSubTab(next);
    onSubTabChange?.(next);
  };
  const [processes, setProcesses] = useState<ProcessItem[]>([]);
  const [loadingProcs, setLoadingProcs] = useState(true);

  // Beszel Hub search, filter, sort, & layout state
  const [hubSearch, setHubSearch] = useState('');
  const [hubFilter, setHubFilter] = useState<'all' | 'online' | 'alert' | 'offline'>('all');
  const [alertHistoryFilter, setAlertHistoryFilter] = useState<'all' | 'login' | 'resource'>('all');
  const [hubView, setHubView] = useState<HubViewMode>(() => {
    try {
      const saved = localStorage.getItem('jagaku_hub_view');
      if (saved === 'grid' || saved === 'table') return saved;
    } catch {
      // ignore
    }
    return 'table';
  });

  const handleSetHubView = (mode: HubViewMode) => {
    setHubView(mode);
    try {
      localStorage.setItem('jagaku_hub_view', mode);
    } catch {
      // ignore
    }
  };
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortAsc, setSortAsc] = useState(true);

  // Add Server Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRegion, setNewRegion] = useState('VPS Jakarta');
  const [newMode, setNewMode] = useState<'push' | 'pull'>('push');
  const [newEndpointUrl, setNewEndpointUrl] = useState('');
  const [newPullToken, setNewPullToken] = useState('');
  const [newUseCustom, setNewUseCustom] = useState(false);
  const [newNotificationsEnabled, setNewNotificationsEnabled] = useState(true);
  const [newCpuLimit, setNewCpuLimit] = useState(85);
  const [newRamLimit, setNewRamLimit] = useState(85);
  const [newDiskLimit, setNewDiskLimit] = useState(90);
  const [newTempLimit, setNewTempLimit] = useState(80);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [notifToggleBusyId, setNotifToggleBusyId] = useState<string | null>(null);

  // Revealed Push Token Modal state
  const [agentCredential, setAgentCredential] = useState<{
    nodeId: string;
    nodeName: string;
    token: string;
  } | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // Edit Node Thresholds / Config Modal
  const [editingNode, setEditingNode] = useState<ServerNodeSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editRegion, setEditRegion] = useState('');
  const [editEndpoint, setEditEndpoint] = useState('');
  const [editThresholds, setEditThresholds] = useState<NodeThresholds>(DEFAULT_CUSTOM_THRESHOLDS);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [terminalUnlock, setTerminalUnlock] = useState<{ token: string; expiresAt: number } | null>(
    null
  );
  const handleTerminalUnlock = useCallback((token: string, expiresAt: number) => {
    setTerminalUnlock({ token, expiresAt });
  }, []);
  const handleTerminalLock = useCallback(() => {
    setTerminalUnlock(null);
  }, []);

  // Telegram Settings Form state
  const tgFormDirtyRef = useRef(false);
  const tgInitializedRef = useRef(false);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [tgTopicId, setTgTopicId] = useState('');
  const [tgTimezone, setTgTimezone] = useState(DEFAULT_TIMEZONE);
  const [tgCpu, setTgCpu] = useState(85);
  const [tgRam, setTgRam] = useState(85);
  const [tgDisk, setTgDisk] = useState(90);
  const [tgTemp, setTgTemp] = useState(80);
  const [tgBandwidth, setTgBandwidth] = useState(0);
  const [tgLoad, setTgLoad] = useState(0);
  const [tgBattery, setTgBattery] = useState(25);
  const [tgCooldown, setTgCooldown] = useState(10);
  const [tgChecks, setTgChecks] = useState(2);
  const [tgOffline, setTgOffline] = useState(true);
  const [tgRecovery, setTgRecovery] = useState(true);
  const [tgPower, setTgPower] = useState(true);
  const [tgLogin, setTgLogin] = useState(true);
  const [tgBusy, setTgBusy] = useState(false);
  const [tgFeedback, setTgFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [simBusyId, setSimBusyId] = useState<string | null>(null);

  // PWA Web Push state
  const [pwaPushStatus, setPwaPushStatus] = useState<PwaPushStatusDTO | null>(null);
  const [pwaPushBusy, setPwaPushBusy] = useState(false);
  const [pwaPushFeedback, setPwaPushFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchPushConfig = useCallback(async () => {
    try {
      const data = await fetchPwaPushStatus(authFetch);
      if (data) setPwaPushStatus(data);
    } catch {
      // ignore network errors
    }
  }, [authFetch]);

  // Per-Node System Updates state
  const [localSystemUpdates, setLocalSystemUpdates] = useState<SystemUpdateInfo | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [upgradingSystem, setUpgradingSystem] = useState(false);
  const [upgradeOutputByNode, setUpgradeOutputByNode] = useState<
    Record<string, { ok: boolean; output: string }>
  >({});

  const fetchSystemUpdates = async (targetNodeId = 'local-node', refreshRemote = false) => {
    setCheckingUpdates(true);
    try {
      const url =
        targetNodeId === 'local-node'
          ? '/api/cluster/nodes/local-node/updates'
          : `/api/cluster/nodes/${encodeURIComponent(targetNodeId)}/updates${
              refreshRemote ? '?refresh=1' : ''
            }`;
      const res = await authFetch(url);
      if (res.ok) {
        const data = (await res.json()) as {
          mode: string;
          updates: SystemUpdateInfo | null;
          queued?: boolean;
          message?: string;
        };
        if (targetNodeId === 'local-node') {
          if (data.updates) setLocalSystemUpdates(data.updates);
        } else {
          if (data.queued && data.message) {
            setUpgradeOutputByNode((prev) => ({
              ...prev,
              [targetNodeId]: { ok: true, output: data.message! },
            }));
          }
          await onRefreshCluster();
        }
      }
    } catch {
      // ignore
    } finally {
      setCheckingUpdates(false);
    }
  };

  useEffect(() => {
    void fetchSystemUpdates('local-node', false);
  }, []);

  const handleRunSystemUpgrade = async (targetNodeId: string, nodeName: string) => {
    if (
      !confirm(
        `Apakah Anda yakin ingin melakukan update sistem dan paket library pada "${nodeName}" sekarang?`
      )
    ) {
      return;
    }
    setUpgradingSystem(true);
    setUpgradeOutputByNode((prev) => {
      const next = { ...prev };
      delete next[targetNodeId];
      return next;
    });
    try {
      const res = await authFetch(
        `/api/cluster/nodes/${encodeURIComponent(targetNodeId)}/updates/upgrade`,
        { method: 'POST' }
      );
      const data = (await res.json()) as { ok?: boolean; output?: string; error?: string };
      setUpgradeOutputByNode((prev) => ({
        ...prev,
        [targetNodeId]: {
          ok: res.ok && data.ok !== false,
          output: data.output || data.error || 'Selesai memproses permintaan update.',
        },
      }));
      if (targetNodeId === 'local-node') {
        void fetchSystemUpdates('local-node', false);
      } else {
        await onRefreshCluster();
      }
    } catch (err) {
      setUpgradeOutputByNode((prev) => ({
        ...prev,
        [targetNodeId]: { ok: false, output: (err as Error).message },
      }));
    } finally {
      setUpgradingSystem(false);
    }
  };

  // Remote / Multi-server Docker & Service Control state
  const [serviceSearch, setServiceSearch] = useState('');
  const [controlBusyKey, setControlBusyKey] = useState<string | null>(null);
  const [pruneDockerBusy, setPruneDockerBusy] = useState(false);
  const [controlFeedback, setControlFeedback] = useState<{
    type: 'ok' | 'err' | 'pending';
    text: string;
  } | null>(null);

  // Firewall (UFW) & Fail2ban state (local node only)
  const [fwStatus, setFwStatus] = useState<FirewallStatusSnapshot | null>(null);
  const [fwLoading, setFwLoading] = useState(false);
  const [fwBusyKey, setFwBusyKey] = useState<string | null>(null);
  const [fwFeedback, setFwFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchFirewallStatus = useCallback(async () => {
    setFwLoading(true);
    try {
      const res = await authFetch('/api/security/firewall');
      if (res.ok) {
        const data = (await res.json()) as FirewallStatusSnapshot;
        setFwStatus(data);
      }
    } catch {
      // ignore transient network error
    } finally {
      setFwLoading(false);
    }
  }, [authFetch]);

  const handleBlockIp = useCallback(
    async (ip: string, method: 'auto' | 'ufw' | 'fail2ban' = 'auto', jail?: string) => {
      setFwBusyKey(`block:${ip}`);
      setFwFeedback(null);
      try {
        const res = await authFetch('/api/security/firewall/block', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ip, method, jail }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          message?: string;
          error?: string;
          status?: FirewallStatusSnapshot;
        };
        if (!res.ok) {
          setFwFeedback({ type: 'err', text: data.error || 'Gagal memblokir IP.' });
          return;
        }
        if (data.status) setFwStatus(data.status);
        else void fetchFirewallStatus();
        setFwFeedback({
          type: 'ok',
          text: data.message || `IP ${ip} berhasil diblokir.`,
        });
      } catch (err) {
        setFwFeedback({ type: 'err', text: (err as Error).message });
      } finally {
        setFwBusyKey(null);
      }
    },
    [authFetch, fetchFirewallStatus]
  );

  const handleUnblockIp = useCallback(
    async (opts: { ip: string; method: 'ufw' | 'fail2ban'; jail?: string; ruleNum?: number }) => {
      setFwBusyKey(`unblock:${opts.method}:${opts.ruleNum ?? opts.ip}`);
      setFwFeedback(null);
      try {
        const res = await authFetch('/api/security/firewall/unblock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          message?: string;
          error?: string;
          status?: FirewallStatusSnapshot;
        };
        if (!res.ok) {
          setFwFeedback({ type: 'err', text: data.error || 'Gagal membuka blokir IP.' });
          return;
        }
        if (data.status) setFwStatus(data.status);
        else void fetchFirewallStatus();
        setFwFeedback({
          type: 'ok',
          text: data.message || `Blokir IP ${opts.ip} berhasil dibuka.`,
        });
      } catch (err) {
        setFwFeedback({ type: 'err', text: (err as Error).message });
      } finally {
        setFwBusyKey(null);
      }
    },
    [authFetch, fetchFirewallStatus]
  );

  // Maintenance Mode & Telegram Digest state
  const [maintReason, setMaintReason] = useState('');
  const [maintBusy, setMaintBusy] = useState(false);
  const [maintFeedback, setMaintFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const digestDirtyRef = useRef(false);
  const [digestEnabled, setDigestEnabled] = useState(false);
  const [digestFreq, setDigestFreq] = useState<'daily' | 'weekly'>('daily');
  const [digestTime, setDigestTime] = useState('08:00');
  const [digestDay, setDigestDay] = useState(1);
  const [digestBusy, setDigestBusy] = useState(false);
  const [digestSending, setDigestSending] = useState(false);
  const [digestFeedback, setDigestFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  const handleSetMaintenance = async (durationMinutes: number) => {
    setMaintBusy(true);
    setMaintFeedback(null);
    try {
      const res = await authFetch('/api/alerts/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          durationMinutes,
          reason: durationMinutes > 0 ? maintReason.trim() || undefined : undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setMaintFeedback({ type: 'err', text: data.error || 'Gagal mengubah Mode Maintenance.' });
        return;
      }
      if (durationMinutes <= 0) {
        setMaintReason('');
        setMaintFeedback({
          type: 'ok',
          text: 'Mode Maintenance dimatikan. Notifikasi kembali aktif.',
        });
      } else {
        setMaintFeedback({
          type: 'ok',
          text: `Notifikasi dibisukan selama ${
            durationMinutes >= 60 ? `${durationMinutes / 60} jam` : `${durationMinutes} menit`
          }.`,
        });
      }
      await onRefreshCluster();
    } catch (err) {
      setMaintFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setMaintBusy(false);
    }
  };

  const handleSaveDigest = async () => {
    setDigestBusy(true);
    setDigestFeedback(null);
    try {
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          digest: {
            enabled: digestEnabled,
            frequency: digestFreq,
            timeHHMM: digestTime,
            dayOfWeek: digestDay,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setDigestFeedback({ type: 'err', text: data.error || 'Gagal menyimpan jadwal digest.' });
        return;
      }
      digestDirtyRef.current = false;
      setDigestFeedback({ type: 'ok', text: 'Jadwal laporan ringkas Telegram tersimpan.' });
      await onRefreshCluster();
    } catch (err) {
      setDigestFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setDigestBusy(false);
    }
  };

  const handleSendDigestNow = async () => {
    setDigestSending(true);
    setDigestFeedback(null);
    try {
      const res = await authFetch('/api/alerts/digest/send', { method: 'POST' });
      const data = (await res.json()) as { error?: string; event?: AlertEvent };
      if (!res.ok) {
        setDigestFeedback({ type: 'err', text: data.error || 'Gagal mengirim digest sekarang.' });
        return;
      }
      setDigestFeedback({
        type: data.event?.telegramSent ? 'ok' : 'err',
        text: data.event?.telegramStatus || 'Digest Telegram diproses.',
      });
      await onRefreshCluster();
    } catch (err) {
      setDigestFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setDigestSending(false);
    }
  };

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (openAddServerTrigger > 0) {
      setSubTab('cluster');
      setShowAddModal(true);
    }
  }, [openAddServerTrigger]);

  useEffect(() => {
    if (focusNodeId) {
      setSelectedNodeId(focusNodeId);
    }
  }, [focusNodeId, focusTrigger]);

  useEffect(() => {
    if (alertConfig && (!tgInitializedRef.current || !tgFormDirtyRef.current)) {
      tgInitializedRef.current = true;
      setTgEnabled(alertConfig.enabled);
      setTgChatId(alertConfig.chatId);
      setTgTopicId(alertConfig.messageThreadId ?? '');
      const resolvedTz = alertConfig.timezone || DEFAULT_TIMEZONE;
      setTgTimezone(resolvedTz);
      setConfiguredTimeZone(resolvedTz);
      setTgCpu(alertConfig.globalThresholds.cpuPercent);
      setTgRam(alertConfig.globalThresholds.memoryPercent);
      setTgDisk(alertConfig.globalThresholds.storagePercent);
      setTgTemp(alertConfig.globalThresholds.tempCelsius ?? 80);
      setTgBandwidth(alertConfig.globalThresholds.bandwidthMbps ?? 0);
      setTgLoad(alertConfig.globalThresholds.loadAvg1m ?? 0);
      setTgBattery(alertConfig.globalThresholds.batteryPercent ?? 25);
      setTgCooldown(alertConfig.globalThresholds.cooldownMinutes);
      setTgChecks(alertConfig.globalThresholds.consecutiveChecks);
      setTgOffline(alertConfig.globalThresholds.offlineAlert);
      setTgRecovery(alertConfig.globalThresholds.recoveryAlert);
      setTgPower(alertConfig.globalThresholds.powerAlert ?? true);
      setTgLogin(alertConfig.globalThresholds.loginAlert ?? true);
    }
    if (alertConfig?.digest && !digestDirtyRef.current) {
      setDigestEnabled(alertConfig.digest.enabled);
      setDigestFreq(alertConfig.digest.frequency);
      setDigestTime(alertConfig.digest.timeHHMM || '08:00');
      setDigestDay(
        typeof alertConfig.digest.dayOfWeek === 'number' ? alertConfig.digest.dayOfWeek : 1
      );
    }
  }, [alertConfig]);

  useEffect(() => {
    if (subTab === 'alerts') {
      void fetchPushConfig();
    }
  }, [subTab, fetchPushConfig]);

  // Persistent Server Activity & Audit Logs state
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditCategory, setAuditCategory] = useState<'all' | AuditLogItem['category']>('all');
  const [clusterAuditNodeId, setClusterAuditNodeId] = useState<string>('all');

  const fetchAuditLogs = async () => {
    setLoadingAudit(true);
    try {
      const res = await authFetch('/api/cluster/activity?limit=350');
      if (res.ok) {
        const data = (await res.json()) as { logs?: AuditLogItem[] };
        if (Array.isArray(data.logs)) {
          setAuditLogs(data.logs);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setLoadingAudit(false);
    }
  };

  const handleClearAuditLogs = async (targetNodeId?: string) => {
    try {
      const qs = targetNodeId && targetNodeId !== 'all' ? `?nodeId=${encodeURIComponent(targetNodeId)}` : '';
      const res = await authFetch(`/api/cluster/activity${qs}`, { method: 'DELETE' });
      if (res.ok) {
        await fetchAuditLogs();
      }
    } catch {
      // ignore
    }
  };

  const fetchProcesses = async () => {
    setLoadingProcs(true);
    try {
      const res = await authFetch('/api/system/processes');
      if (res.ok) {
        const data = (await res.json()) as { processes: ProcessItem[] };
        setProcesses(data.processes);
      }
    } catch {
      // ignore network errors
    } finally {
      setLoadingProcs(false);
    }
  };

  useEffect(() => {
    void fetchProcesses();
    void fetchAuditLogs();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchProcesses();
      void fetchAuditLogs();
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  const selectedNode: ServerNodeSummary | undefined =
    clusterNodes.find((n) => n.id === selectedNodeId) ?? clusterNodes[0];

  useEffect(() => {
    if (subTab === 'telemetry' && selectedNode?.isLocal) {
      void fetchFirewallStatus();
    }
  }, [subTab, selectedNode?.isLocal, fetchFirewallStatus]);

  const activeMetrics = selectedNode?.isLocal
    ? selectedNode.metrics ?? metrics
    : selectedNode?.metrics ?? null;
  const activeHistory = selectedNode?.isLocal
    ? selectedNode.history.length > 0
      ? selectedNode.history
      : history
    : selectedNode?.history ?? [];

  const rangeMeta = RANGE_OPTIONS.find((r) => r.id === telemetryRange) ?? RANGE_OPTIONS[1];

  const onlineCount = clusterNodes.filter((n) => n.status !== 'offline').length;
  const warningOrCritCount = clusterNodes.filter(
    (n) => n.status === 'warning' || n.status === 'critical'
  ).length;
  const offlineCount = clusterNodes.filter((n) => n.status === 'offline').length;

  const filteredAndSortedNodes = useMemo(() => {
    const q = hubSearch.trim().toLowerCase();
    const filtered = clusterNodes.filter((n) => {
      if (hubFilter === 'online' && n.status !== 'online') return false;
      if (hubFilter === 'alert' && n.status !== 'warning' && n.status !== 'critical') return false;
      if (hubFilter === 'offline' && n.status !== 'offline') return false;
      if (!q) return true;
      const localIps = getLocalIpsFromMetrics(n.metrics).join(' ');
      const haystack = `${n.name} ${n.region} ${n.metrics?.hostname ?? ''} ${localIps} ${
        n.metrics?.platform ?? ''
      }`.toLowerCase();
      return haystack.includes(q);
    });

    return [...filtered].sort((a, b) => {
      const dir = sortAsc ? 1 : -1;
      switch (sortKey) {
        case 'cpu':
          return ((a.metrics?.cpu.usagePercent ?? -1) - (b.metrics?.cpu.usagePercent ?? -1)) * dir;
        case 'memory':
          return (
            ((a.metrics?.memory.usagePercent ?? -1) - (b.metrics?.memory.usagePercent ?? -1)) * dir
          );
        case 'disk':
          return (
            ((a.metrics?.storage.usagePercent ?? -1) - (b.metrics?.storage.usagePercent ?? -1)) *
            dir
          );
        case 'network': {
          const na = (a.metrics?.network.rxRateKbps ?? 0) + (a.metrics?.network.txRateKbps ?? 0);
          const nb = (b.metrics?.network.rxRateKbps ?? 0) + (b.metrics?.network.txRateKbps ?? 0);
          return (na - nb) * dir;
        }
        case 'load':
          return ((a.metrics?.cpu.loadAvg[0] ?? -1) - (b.metrics?.cpu.loadAvg[0] ?? -1)) * dir;
        case 'status':
          return (statusTextLabel(a.status).rank - statusTextLabel(b.status).rank) * dir;
        default:
          return a.name.localeCompare(b.name) * dir;
      }
    });
  }, [clusterNodes, hubSearch, hubFilter, sortKey, sortAsc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === 'name');
    }
  };

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://jagaku.local';

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError('');
    setAddBusy(true);
    try {
      const res = await authFetch('/api/cluster/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName,
          region: newRegion,
          mode: newMode,
          endpointUrl: newMode === 'pull' ? newEndpointUrl : undefined,
          pullBearerToken: newMode === 'pull' ? newPullToken : undefined,
          thresholds: {
            useCustom: newUseCustom,
            notificationsEnabled: newNotificationsEnabled,
            cpuPercent: newCpuLimit,
            memoryPercent: newRamLimit,
            storagePercent: newDiskLimit,
            tempCelsius: newTempLimit,
            bandwidthMbps: 0,
            loadAvg1m: 0,
            offlineAlert: true,
          },
        }),
      });
      const data = (await res.json()) as {
        node?: ServerNodeSummary;
        ingestToken?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menambahkan server.');
      }
      setShowAddModal(false);
      setNewName('');
      setNewEndpointUrl('');
      setNewPullToken('');
      setNewUseCustom(false);
      setNewNotificationsEnabled(true);
      await onRefreshCluster();

      if (data.node && data.ingestToken) {
        setAgentCredential({
          nodeId: data.node.id,
          nodeName: data.node.name,
          token: data.ingestToken,
        });
      }
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setAddBusy(false);
    }
  };

  const openEditModal = (node: ServerNodeSummary) => {
    setEditingNode(node);
    setEditName(node.name);
    setEditRegion(node.region);
    setEditEndpoint(node.endpointUrl ?? '');
    setEditThresholds({
      ...DEFAULT_CUSTOM_THRESHOLDS,
      ...node.thresholds,
    });
    setEditError('');
  };

  const handleSaveNodeEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNode) return;
    setEditBusy(true);
    setEditError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(editingNode.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName,
          region: editRegion,
          endpointUrl: editingNode.mode === 'pull' ? editEndpoint : undefined,
          thresholds: editThresholds,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal memperbarui pengaturan server.');
      }
      setEditingNode(null);
      await onRefreshCluster();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  const [resetTrafficBusy, setResetTrafficBusy] = useState(false);
  const handleResetNodeTraffic = async (nodeId: string) => {
    setResetTrafficBusy(true);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(nodeId)}/traffic-reset`, {
        method: 'POST',
      });
      if (res.ok) {
        await onRefreshCluster();
      }
    } catch {
      // ignore reset failure
    } finally {
      setResetTrafficBusy(false);
    }
  };

  const handleToggleNodeNotifications = async (node: ServerNodeSummary, nextEnabled: boolean) => {
    setNotifToggleBusyId(node.id);
    setTgFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          thresholds: {
            ...DEFAULT_CUSTOM_THRESHOLDS,
            ...node.thresholds,
            notificationsEnabled: nextEnabled,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengubah status notifikasi server.');
      }
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: nextEnabled
          ? `Notifikasi alert & Telegram untuk ${node.name} diaktifkan.`
          : `Notifikasi alert & Telegram untuk ${node.name} dinonaktifkan.`,
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setNotifToggleBusyId(null);
    }
  };

  const [fetchingScriptToken, setFetchingScriptToken] = useState(false);

  const handleOpenAgentScript = async (node: ServerNodeSummary) => {
    setFetchingScriptToken(true);
    setEditError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}/token`);
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        throw new Error(data.error ?? 'Gagal mengambil token agent.');
      }
      setEditingNode(null);
      setAgentCredential({
        nodeId: node.id,
        nodeName: node.name,
        token: data.token,
      });
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setFetchingScriptToken(false);
    }
  };

  const handleRotateToken = async (node: ServerNodeSummary) => {
    setEditBusy(true);
    setEditError('');
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(node.id)}/rotate-token`, {
        method: 'POST',
      });
      const data = (await res.json()) as { ingestToken?: string; error?: string };
      if (!res.ok || !data.ingestToken) {
        throw new Error(data.error ?? 'Gagal membuat token baru.');
      }
      setEditingNode(null);
      setAgentCredential({
        nodeId: node.id,
        nodeName: node.name,
        token: data.ingestToken,
      });
      await onRefreshCluster();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  const handleDeleteNode = async (id: string) => {
    const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setConfirmDeleteId(null);
      if (selectedNodeId === id) {
        setSelectedNodeId('local-node');
      }
      await onRefreshCluster();
    }
  };

  const persistTelegramState = async (overrides?: {
    enabled?: boolean;
    offlineAlert?: boolean;
    recoveryAlert?: boolean;
    powerAlert?: boolean;
    loginAlert?: boolean;
  }, successMsg?: string) => {
    const nextEnabled = overrides?.enabled ?? tgEnabled;
    const nextOffline = overrides?.offlineAlert ?? tgOffline;
    const nextRecovery = overrides?.recoveryAlert ?? tgRecovery;
    const nextPower = overrides?.powerAlert ?? tgPower;
    const nextLogin = overrides?.loginAlert ?? tgLogin;

    const effectiveHasToken = Boolean(alertConfig?.hasBotToken || tgBotToken.trim().length > 0);
    const effectiveChatId = (tgChatId.trim() || alertConfig?.chatId || '').trim();

    if (!effectiveHasToken || !effectiveChatId) {
      if (nextEnabled) {
        setTgFeedback({
          type: 'err',
          text: 'Masukkan Bot Token dan Chat ID Telegram terlebih dahulu lalu klik Simpan Konfigurasi.',
        });
      }
      return;
    }

    try {
      setTgBusy(true);
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: nextEnabled,
          botToken: tgBotToken.trim() || undefined,
          chatId: effectiveChatId,
          messageThreadId: tgTopicId.trim(),
          timezone: tgTimezone,
          globalThresholds: {
            cpuPercent: tgCpu,
            memoryPercent: tgRam,
            storagePercent: tgDisk,
            tempCelsius: tgTemp,
            bandwidthMbps: tgBandwidth,
            loadAvg1m: tgLoad,
            batteryPercent: tgBattery,
            cooldownMinutes: tgCooldown,
            consecutiveChecks: tgChecks,
            offlineAlert: nextOffline,
            recoveryAlert: nextRecovery,
            powerAlert: nextPower,
            loginAlert: nextLogin,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan konfigurasi Telegram');
      }
      tgFormDirtyRef.current = false;
      setTgBotToken('');
      if (successMsg) {
        setTgFeedback({ type: 'ok', text: successMsg });
      }
      await onRefreshCluster();
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleToggleTgEnabled = async (nextChecked: boolean) => {
    setTgEnabled(nextChecked);
    tgFormDirtyRef.current = true;
    await persistTelegramState(
      { enabled: nextChecked },
      nextChecked
        ? 'Peringatan Telegram otomatis berhasil diaktifkan.'
        : 'Peringatan Telegram otomatis dinonaktifkan.'
    );
  };

  const handleToggleThresholdFlag = async (
    key: 'offlineAlert' | 'recoveryAlert' | 'powerAlert' | 'loginAlert',
    nextVal: boolean
  ) => {
    if (key === 'offlineAlert') setTgOffline(nextVal);
    if (key === 'recoveryAlert') setTgRecovery(nextVal);
    if (key === 'powerAlert') setTgPower(nextVal);
    if (key === 'loginAlert') setTgLogin(nextVal);
    tgFormDirtyRef.current = true;

    const effectiveHasToken = Boolean(alertConfig?.hasBotToken || tgBotToken.trim().length > 0);
    const effectiveChatId = (tgChatId.trim() || alertConfig?.chatId || '').trim();
    if (effectiveHasToken && effectiveChatId) {
      await persistTelegramState(
        { [key]: nextVal },
        key === 'loginAlert'
          ? nextVal
            ? 'Notifikasi Telegram login SSH/Server diaktifkan.'
            : 'Notifikasi Telegram login SSH/Server dinonaktifkan.'
          : undefined
      );
    }
  };

  const handleTimezoneChange = async (nextTz: string) => {
    const cleanTz = nextTz.trim();
    setTgTimezone(cleanTz);
    if (!isValidTimeZone(cleanTz)) {
      setTgFeedback({
        type: 'err',
        text: `Zona waktu "${cleanTz}" tidak valid. Gunakan nama IANA seperti Asia/Jakarta atau UTC.`,
      });
      return;
    }
    setConfiguredTimeZone(cleanTz);
    tgFormDirtyRef.current = true;
    try {
      setTgBusy(true);
      setTgFeedback(null);
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezone: cleanTz }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan zona waktu.');
      }
      tgFormDirtyRef.current = false;
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: `Zona waktu diperbarui ke ${cleanTz} (${formatDateTimeInTz(new Date(), cleanTz, { includeZoneName: true })}).`,
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleSaveTelegramConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setTgBusy(true);
    setTgFeedback(null);
    try {
      const res = await authFetch('/api/alerts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: tgEnabled,
          botToken: tgBotToken.trim() || undefined,
          chatId: tgChatId.trim(),
          messageThreadId: tgTopicId.trim(),
          timezone: tgTimezone.trim() || DEFAULT_TIMEZONE,
          globalThresholds: {
            cpuPercent: tgCpu,
            memoryPercent: tgRam,
            storagePercent: tgDisk,
            tempCelsius: tgTemp,
            bandwidthMbps: tgBandwidth,
            loadAvg1m: tgLoad,
            batteryPercent: tgBattery,
            cooldownMinutes: tgCooldown,
            consecutiveChecks: tgChecks,
            offlineAlert: tgOffline,
            recoveryAlert: tgRecovery,
            powerAlert: tgPower,
            loginAlert: tgLogin,
          },
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menyimpan konfigurasi Telegram.');
      }
      setConfiguredTimeZone(tgTimezone.trim() || DEFAULT_TIMEZONE);
      tgFormDirtyRef.current = false;
      setTgBotToken('');
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: 'Konfigurasi notifikasi Telegram, zona waktu, dan aturan multi-server berhasil disimpan.',
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleTestTelegram = async () => {
    setTgBusy(true);
    setTgFeedback(null);
    try {
      const res = await authFetch('/api/alerts/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          botToken: tgBotToken.trim() || undefined,
          chatId: tgChatId.trim() || undefined,
          messageThreadId: tgTopicId.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengirim pesan tes Telegram.');
      }
      await onRefreshCluster();
      setTgFeedback({
        type: 'ok',
        text: 'Pesan tes berhasil dikirim ke Telegram Anda!',
      });
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setTgBusy(false);
    }
  };

  const handleTogglePwaPush = async () => {
    setPwaPushBusy(true);
    setPwaPushFeedback(null);
    try {
      const isSubscribed =
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        localStorage.getItem('jagaku_browser_notif') === '1';

      if (isSubscribed) {
        const res = await unsubscribeFromPwaPush(authFetch);
        if (!res.ok) throw new Error(res.error ?? 'Gagal menonaktifkan notifikasi PWA');
        setPwaPushStatus(res.status ?? null);
        setPwaPushFeedback({
          type: 'ok',
          text: 'Notifikasi Web Push PWA pada perangkat ini telah dinonaktifkan.',
        });
      } else {
        const res = await subscribeToPwaPush(authFetch);
        if (!res.ok) throw new Error(res.error ?? 'Gagal mengaktifkan notifikasi PWA');
        setPwaPushStatus(res.status ?? null);
        setPwaPushFeedback({
          type: 'ok',
          text: 'Notifikasi Web Push PWA aktif! Semua notifikasi server akan dikirim ke perangkat ini.',
        });
      }
      await fetchPushConfig();
    } catch (err) {
      setPwaPushFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setPwaPushBusy(false);
    }
  };

  const handleTestPwaPush = async () => {
    setPwaPushBusy(true);
    setPwaPushFeedback(null);
    try {
      const res = await authFetch('/api/alerts/push/test', { method: 'POST' });
      const data = (await res.json()) as { event?: AlertEvent; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal mengirim tes notifikasi PWA.');
      }
      setPwaPushFeedback({
        type: 'ok',
        text: 'Tes notifikasi Web Push PWA berhasil dikirim! Periksa panel notifikasi perangkat Anda.',
      });
      await onRefreshCluster();
    } catch (err) {
      setPwaPushFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setPwaPushBusy(false);
    }
  };

  const handleSimulateAlert = async (
    nodeId: string,
    metric: 'cpu' | 'battery' | 'power' | 'login' = 'cpu'
  ) => {
    setSimBusyId(`${nodeId}:${metric}`);
    setTgFeedback(null);
    try {
      const res = await authFetch('/api/alerts/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId, metric }),
      });
      const data = (await res.json()) as { event?: AlertEvent; error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menjalankan simulasi alert.');
      }
      await onRefreshCluster();
      if (data.event) {
        setTgFeedback({
          type: data.event.telegramSent ? 'ok' : 'err',
          text: `${data.event.message} — ${data.event.telegramStatus}`,
        });
      }
    } catch (err) {
      setTgFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setSimBusyId(null);
    }
  };

  const handleClearHistory = async () => {
    await authFetch('/api/alerts/history', { method: 'DELETE' });
    await onRefreshCluster();
  };

  const handleCopySnippet = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      // ignore clipboard fallback
    }
  };

  const handleControlTarget = async (
    nodeId: string,
    targetType: 'container' | 'service',
    targetId: string,
    action: 'start' | 'stop' | 'restart'
  ) => {
    const busyKey = `${nodeId}:${targetType}:${targetId}`;
    setControlBusyKey(busyKey);
    setControlFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(nodeId)}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType, targetId, action }),
      });
      const data = (await res.json()) as {
        command?: { status: string; message?: string };
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal menjalankan aksi kontrol.');
      }
      await onRefreshCluster();
      void fetchAuditLogs();
      const status = data.command?.status;
      setControlFeedback({
        type: status === 'pending' ? 'pending' : 'ok',
        text:
          data.command?.message ||
          `${targetType === 'container' ? 'Container' : 'Service'} ${targetId} (${action}) diproses.`,
      });
    } catch (err) {
      setControlFeedback({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setControlBusyKey(null);
    }
  };

  const handlePruneDockerCache = async (nodeId: string) => {
    setPruneDockerBusy(true);
    setControlFeedback(null);
    try {
      const res = await authFetch(`/api/cluster/nodes/${encodeURIComponent(nodeId)}/docker-prune`, {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        queued?: boolean;
        reclaimedBytes?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? 'Gagal membersihkan cache Docker.');
      }
      await onRefreshCluster();
      void fetchAuditLogs();
      setControlFeedback({
        type: data.queued ? 'pending' : 'ok',
        text: data.message || 'Pembersihan cache build & dangling image Docker diproses.',
      });
    } catch (err) {
      setControlFeedback({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setPruneDockerBusy(false);
    }
  };

  const activeTimestamps = activeHistory.map((h) => h.timestamp);

  return (
    <div className="space-y-6 min-w-0">
      {/* Header + Segmented View Controls */}
      <div className="space-y-4">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-extrabold text-zinc-950 dark:text-zinc-50 leading-snug">
            {pick('Hub Monitor Multi-Server', 'Multi-Server Monitor Hub')}
          </h1>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 font-mono tabular-nums">
            {pick(
              `${onlineCount}/${clusterNodes.length} Server Online · ${warningOrCritCount} Peringatan Batas · ${
                alertConfig?.enabled ? 'Notifikasi Telegram Aktif' : 'Notifikasi Telegram Nonaktif'
              }`,
              `${onlineCount}/${clusterNodes.length} Servers Online · ${warningOrCritCount} Threshold Alerts · ${
                alertConfig?.enabled ? 'Telegram Alerts Enabled' : 'Telegram Alerts Disabled'
              }`
            )}
          </p>
        </div>

        {alertConfig?.maintenance?.active && alertConfig.maintenance.until && (
          <div className="px-4 py-3 rounded-xl bg-amber-100/90 dark:bg-amber-950/50 border-2 border-amber-500/70 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <PauseCircle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
              <div className="min-w-0">
                <p className="font-extrabold text-amber-950 dark:text-amber-100">
                  {pick('Mode Maintenance Aktif — Notifikasi Dibisukan', 'Maintenance Mode Active — Alerts Muted')}
                </p>
                <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 truncate">
                  {pick('Hingga', 'Until')}{' '}
                  <span className="font-mono font-bold">
                    {formatDateTimeInTz(alertConfig.maintenance.until, tgTimezone)}
                  </span>
                  {alertConfig.maintenance.reason ? ` · ${alertConfig.maintenance.reason}` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={maintBusy}
              onClick={() => void handleSetMaintenance(0)}
              className="px-3 py-1.5 rounded-lg bg-zinc-950 text-[#F5C518] font-bold hover:bg-zinc-800 disabled:opacity-60 shrink-0"
            >
              {pick('Matikan', 'Resume Alerts')}
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
          <div className="w-full min-w-0 sm:w-auto overflow-x-auto max-w-full pb-1 scrollbar-none">
            <div className="inline-flex items-center gap-1 p-1 bg-white dark:bg-[#18191e] border-2 border-zinc-900 dark:border-zinc-700 rounded-xl shadow-[2px_2px_0px_#18181b]">
              <button
                type="button"
                onClick={() => selectSubTab('cluster')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  subTab === 'cluster'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <Server className="w-3.5 h-3.5" />
                <span>
                  {pick('Semua Server', 'All Servers')} ({clusterNodes.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => selectSubTab('telemetry')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  subTab === 'telemetry'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                <span>{pick('Detail Sistem', 'System Details')}</span>
              </button>
              <button
                type="button"
                onClick={() => selectSubTab('docker')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  subTab === 'docker'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <Box className="w-3.5 h-3.5" />
                <span>
                  {pick('Docker & Containers', 'Docker & Containers')} (
                  {clusterNodes.reduce(
                    (sum, n) =>
                      sum + (n.metrics?.containers?.filter((c) => c.status === 'running').length ?? 0),
                    0
                  )}
                  )
                </span>
              </button>
              <button
                type="button"
                onClick={() => selectSubTab('nginx')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  subTab === 'nginx'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>{pick('Nginx Server', 'Nginx Server')}</span>
              </button>
              <button
                type="button"
                onClick={() => selectSubTab('pm2')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  subTab === 'pm2'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>{pick('PM2 Services', 'PM2 Services')}</span>
              </button>
              <button
                type="button"
                onClick={() => selectSubTab('terminal')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                  subTab === 'terminal'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white'
                }`}
              >
                <Terminal className="w-3.5 h-3.5" />
                <span>Terminal</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="neo-btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl whitespace-nowrap w-full sm:w-auto"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>{pick('Tambah Server', 'Add Server')}</span>
          </button>
        </div>
      </div>

      {tgFeedback && (
        <div
          className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
            tgFeedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
          }`}
        >
          <span>{tgFeedback.text}</span>
          <button
            type="button"
            onClick={() => setTgFeedback(null)}
            className="p-1 rounded hover:bg-black/5"
            aria-label="Tutup pesan"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* SUB-TAB 1: BESZEL-STYLE MULTI-SERVER HUB */}
      {subTab === 'cluster' && (
        <div className="space-y-5">
          {/* Cluster Summary KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Total Sistem', 'Total Systems')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50">
                {clusterNodes.length}
              </p>
            </div>
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Server Online', 'Online Servers')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-400">
                {onlineCount}
              </p>
            </div>
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Melebihi / Dekat Limit', 'Warning / Critical')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
                {warningOrCritCount}
              </p>
            </div>
            <div className="neo-card rounded-2xl p-4">
              <p className="text-xs font-bold text-zinc-500 dark:text-zinc-400">
                {pick('Server Offline', 'Offline Servers')}
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tabular-nums text-red-600 dark:text-red-400">
                {offlineCount}
              </p>
            </div>
          </div>

          {/* Search, Status Filter, & Table/Grid Switcher */}
          <div className="neo-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={hubSearch}
                  onChange={(e) => setHubSearch(e.target.value)}
                  placeholder={pick('Cari server, host, OS...', 'Search server, host, OS...')}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                />
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'all', label: pick('Semua', 'All') },
                    { id: 'online', label: 'Online' },
                    { id: 'alert', label: pick('Peringatan', 'Alerts') },
                    { id: 'offline', label: 'Offline' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setHubFilter(f.id)}
                    className={`px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap transition-colors ${
                      hubFilter === f.id
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-1 p-0.5 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
              <button
                type="button"
                onClick={() => handleSetHubView('table')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                  hubView === 'table'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>{pick('Tabel Hub', 'Hub Table')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSetHubView('grid')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg whitespace-nowrap ${
                  hubView === 'grid'
                    ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                    : 'text-zinc-600 dark:text-zinc-400'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>{pick('Kartu Grid', 'Grid Cards')}</span>
              </button>
            </div>
          </div>

          {filteredAndSortedNodes.length === 0 ? (
            <div className="neo-card rounded-2xl p-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
              {pick(
                'Tidak ada server yang cocok dengan filter pencarian saat ini.',
                'No servers match the current search filter.'
              )}
            </div>
          ) : hubView === 'table' ? (
            /* BESZEL SYSTEMS TABLE */
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b-2 border-zinc-900 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 text-zinc-600 dark:text-zinc-400">
                      <th className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>{pick('Sistem', 'System')}</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('cpu')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>CPU</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('memory')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Memori</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('disk')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Disk</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('network')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Jaringan</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('load')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Load / Suhu</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('status')}
                          className="inline-flex items-center gap-1 font-extrabold hover:text-zinc-950 dark:hover:text-white whitespace-nowrap"
                        >
                          <span>Status</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {filteredAndSortedNodes.map((node) => {
                      const m = node.metrics;
                      const st = statusTextLabel(node.status);
                      const effCpu = node.thresholds.useCustom
                        ? node.thresholds.cpuPercent
                        : alertConfig?.globalThresholds.cpuPercent ?? 85;
                      const effRam = node.thresholds.useCustom
                        ? node.thresholds.memoryPercent
                        : alertConfig?.globalThresholds.memoryPercent ?? 85;
                      const effDisk = node.thresholds.useCustom
                        ? node.thresholds.storagePercent
                        : alertConfig?.globalThresholds.storagePercent ?? 90;

                      const renderBar = (val: number, limit: number) => (
                        <div className="w-20 h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden mt-1">
                          <div
                            className={`h-full ${val >= limit ? 'bg-red-500' : 'bg-[#F5C518]'}`}
                            style={{ width: `${m ? Math.min(100, Math.max(3, val)) : 0}%` }}
                          />
                        </div>
                      );

                      const localIps = getLocalIpsFromMetrics(m);
                      return (
                        <tr
                          key={node.id}
                          className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 transition-colors"
                        >
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedNodeId(node.id);
                                selectSubTab('telemetry');
                              }}
                              className="text-left group"
                            >
                              <p className="font-display font-extrabold text-zinc-950 dark:text-zinc-50 group-hover:underline decoration-[#F5C518] decoration-2 underline-offset-4">
                                {node.name}
                              </p>
                              <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                                {node.region} · {m?.hostname ?? node.id} ·{' '}
                                {node.mode === 'local' ? 'Lokal' : node.mode.toUpperCase()}
                                {node.thresholds.notificationsEnabled === false ? ' · Notif Nonaktif' : ''}
                              </p>
                              <p
                                className="text-[11px] font-mono text-zinc-700 dark:text-zinc-300 mt-0.5 flex items-center gap-1"
                                title={localIps.length > 0 ? localIps.join(', ') : undefined}
                              >
                                <Network className="w-3 h-3 text-[#D99B00] dark:text-[#F5C518] shrink-0" />
                                <span className="text-zinc-500 dark:text-zinc-400">IP Lokal:</span>
                                <span className="font-semibold">
                                  {localIps.length > 0 ? localIps.join(', ') : '—'}
                                </span>
                              </p>
                            </button>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                (m?.cpu.usagePercent ?? 0) >= effCpu
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {m ? `${m.cpu.usagePercent.toFixed(1)}%` : '—'}
                            </span>
                            {renderBar(m?.cpu.usagePercent ?? 0, effCpu)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                (m?.memory.usagePercent ?? 0) >= effRam
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {m ? `${m.memory.usagePercent.toFixed(1)}%` : '—'}
                            </span>
                            {renderBar(m?.memory.usagePercent ?? 0, effRam)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                (m?.storage.usagePercent ?? 0) >= effDisk
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {m ? `${m.storage.usagePercent.toFixed(1)}%` : '—'}
                            </span>
                            {renderBar(m?.storage.usagePercent ?? 0, effDisk)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                            {m ? (
                              <div className="space-y-0.5 text-[11px]">
                                <div className="text-sky-700 dark:text-sky-400 font-bold">
                                  ↓ {formatSpeedKbps(m.network.rxRateKbps)}
                                </div>
                                <div className="text-amber-700 dark:text-amber-400 font-bold">
                                  ↑ {formatSpeedKbps(m.network.txRateKbps)}
                                </div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap text-[11px]">
                            {m ? (
                              <div>
                                <div className="font-bold text-zinc-900 dark:text-zinc-100">
                                  Load {m.cpu.loadAvg[0].toFixed(2)}
                                  {typeof m.maxTempC === 'number' ? ` · ${m.maxTempC.toFixed(1)}°C` : ''}
                                  {m.battery?.present && m.battery.percent !== null
                                    ? ` · Bat ${m.battery.percent.toFixed(0)}%`
                                    : ''}
                                </div>
                                <div className="text-zinc-500 dark:text-zinc-400">
                                  {m.containers?.length ?? 0} ct · {m.services?.length ?? 0} svc
                                </div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span className={st.cls}>{st.label}</span>
                            {node.activeAlerts.length > 0 && (
                              <p className="text-[11px] text-red-600 dark:text-red-400 font-mono truncate max-w-[160px]">
                                {node.activeAlerts[0]}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedNodeId(node.id);
                                  selectSubTab('telemetry');
                                }}
                                className="neo-btn-primary px-2.5 py-1 text-[11px] font-bold rounded-lg"
                              >
                                Detail
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedNodeId(node.id);
                                  selectSubTab('terminal');
                                }}
                                className={`neo-btn-secondary p-1.5 rounded-lg ${
                                  node.thresholds.terminalEnabled === false
                                    ? 'text-zinc-400 dark:text-zinc-500 opacity-75'
                                    : 'text-zinc-900 dark:text-zinc-100'
                                }`}
                                title={
                                  node.thresholds.terminalEnabled === false
                                    ? 'Terminal dinonaktifkan untuk server ini (klik untuk detail)'
                                    : 'Buka Akses Terminal Server'
                                }
                                aria-label="Buka Akses Terminal Server"
                              >
                                <Terminal className="w-3.5 h-3.5" />
                              </button>
                              {node.mode === 'push' && (
                                <button
                                  type="button"
                                  disabled={fetchingScriptToken}
                                  onClick={() => void handleOpenAgentScript(node)}
                                  className="neo-btn-secondary p-1.5 rounded-lg text-[#D99B00] dark:text-[#F5C518] disabled:opacity-50"
                                  title="Buka Skrip Setup Agent"
                                  aria-label="Buka Skrip Setup Agent"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={notifToggleBusyId === node.id}
                                onClick={() =>
                                  void handleToggleNodeNotifications(
                                    node,
                                    node.thresholds.notificationsEnabled === false
                                  )
                                }
                                className={`neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50 ${
                                  node.thresholds.notificationsEnabled === false
                                    ? 'text-zinc-400 dark:text-zinc-500'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }`}
                                title={
                                  node.thresholds.notificationsEnabled === false
                                    ? 'Notifikasi server ini nonaktif (klik untuk aktifkan)'
                                    : 'Notifikasi server ini aktif (klik untuk nonaktifkan)'
                                }
                                aria-label="Aktifkan atau nonaktifkan notifikasi server"
                              >
                                {node.thresholds.notificationsEnabled === false ? (
                                  <BellOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Bell className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(node)}
                                className="neo-btn-secondary p-1.5 rounded-lg"
                                title="Atur batas & skrip agent"
                                aria-label="Atur batas dan agent"
                              >
                                <Settings2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId === node.id}
                                onClick={() => void handleSimulateAlert(node.id)}
                                className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                title="Simulasi alert ke Telegram"
                                aria-label="Simulasi alert"
                              >
                                <Send className="w-3.5 h-3.5" />
                              </button>
                              {!node.isLocal &&
                                (confirmDeleteId === node.id ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteNode(node.id)}
                                    className="px-2 py-1 text-[11px] font-bold bg-red-600 text-white rounded-lg"
                                  >
                                    Hapus?
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(node.id)}
                                    className="p-1.5 text-zinc-500 hover:text-red-600 rounded-lg"
                                    title="Hapus server"
                                    aria-label="Hapus server"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* GRID VIEW */
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {filteredAndSortedNodes.map((node) => {
                const st = statusTextLabel(node.status);
                const m = node.metrics;
                const effCpu = node.thresholds.useCustom
                  ? node.thresholds.cpuPercent
                  : alertConfig?.globalThresholds.cpuPercent ?? 85;
                const effRam = node.thresholds.useCustom
                  ? node.thresholds.memoryPercent
                  : alertConfig?.globalThresholds.memoryPercent ?? 85;
                const effDisk = node.thresholds.useCustom
                  ? node.thresholds.storagePercent
                  : alertConfig?.globalThresholds.storagePercent ?? 90;

                const localIps = getLocalIpsFromMetrics(m);

                return (
                  <div
                    key={node.id}
                    className="neo-card rounded-2xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 truncate">
                            {node.name}
                          </h2>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono truncate">
                            {node.region} ·{' '}
                            {node.mode === 'local'
                              ? 'Host Lokal'
                              : node.mode === 'push'
                              ? 'Push Agent'
                              : 'Pull HTTP'}{' '}
                            · {m?.hostname ?? node.id}
                            {node.thresholds.notificationsEnabled === false ? ' · Notif Off' : ''}
                          </p>
                          <p
                            className="mt-1.5 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5 truncate"
                            title={localIps.length > 0 ? localIps.join(', ') : undefined}
                          >
                            <Network className="w-3 h-3 text-[#D99B00] dark:text-[#F5C518] shrink-0" />
                            <span className="text-zinc-500 dark:text-zinc-400">IP Lokal:</span>
                            <span className="font-bold text-zinc-900 dark:text-zinc-100 truncate">
                              {localIps.length > 0 ? localIps.join(', ') : '—'}
                            </span>
                          </p>
                        </div>
                        <span className={`text-xs whitespace-nowrap shrink-0 ${st.cls}`}>
                          {st.label}
                        </span>
                      </div>

                      {node.activeAlerts.length > 0 && (
                        <div className="mt-3 p-2.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-900 text-xs font-bold text-red-700 dark:text-red-300 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{node.activeAlerts.join(' · ')}</span>
                        </div>
                      )}

                      {node.lastError && !node.isLocal && (
                        <p className="mt-2 text-[11px] font-mono text-red-600 dark:text-red-400 truncate">
                          Error: {node.lastError}
                        </p>
                      )}

                      <div className="mt-4 space-y-3 text-xs">
                        {[
                          {
                            label: 'CPU',
                            value: m?.cpu.usagePercent ?? 0,
                            limit: effCpu,
                            sub: m ? `${m.cpu.cores} Core · Load ${m.cpu.loadAvg[0].toFixed(2)}` : '-',
                          },
                          {
                            label: 'RAM',
                            value: m?.memory.usagePercent ?? 0,
                            limit: effRam,
                            sub: m
                              ? `${formatBytes(m.memory.usedBytes)} / ${formatBytes(
                                  m.memory.totalBytes
                                )}`
                              : '-',
                          },
                          {
                            label: 'Disk',
                            value: m?.storage.usagePercent ?? 0,
                            limit: effDisk,
                            sub: m
                              ? `${formatBytes(m.storage.usedBytes)} / ${formatBytes(
                                  m.storage.totalBytes
                                )}`
                              : '-',
                          },
                        ].map((bar) => {
                          const over = bar.value >= bar.limit;
                          return (
                            <div key={bar.label}>
                              <div className="flex items-center justify-between mb-1 font-mono tabular-nums">
                                <span className="font-bold text-zinc-800 dark:text-zinc-200">
                                  {bar.label}{' '}
                                  <span className="font-normal text-zinc-500 dark:text-zinc-400">
                                    ({bar.sub})
                                  </span>
                                </span>
                                <span
                                  className={`font-extrabold ${
                                    over
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-zinc-950 dark:text-zinc-100'
                                  }`}
                                >
                                  {m ? `${bar.value.toFixed(1)}%` : '—'}{' '}
                                  <span className="text-[11px] font-normal text-zinc-400">
                                    / limit {bar.limit}%
                                  </span>
                                </span>
                              </div>
                              <div className="relative w-full h-2.5 bg-zinc-100 dark:bg-zinc-900 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
                                <div
                                  className={`h-full transition-all duration-200 ${
                                    over ? 'bg-red-500' : 'bg-[#F5C518]'
                                  }`}
                                  style={{
                                    width: `${m ? Math.min(100, Math.max(2, bar.value)) : 0}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                        <span>
                          Net: {m ? `${formatSpeedKbps(m.network.rxRateKbps)} ↓` : '—'} /{' '}
                          {m ? `${formatSpeedKbps(m.network.txRateKbps)} ↑` : '—'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Uptime: {m ? formatDuration(m.uptimeSeconds) : '—'}</span>
                        {typeof m?.maxTempC === 'number' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Suhu: {m.maxTempC.toFixed(1)}°C</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedNodeId(node.id);
                            selectSubTab('telemetry');
                          }}
                          className="neo-btn-primary px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap"
                        >
                          Detail Sistem
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedNodeId(node.id);
                            selectSubTab('terminal');
                          }}
                          className={`neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap ${
                            node.thresholds.terminalEnabled === false ? 'opacity-70 text-zinc-500' : ''
                          }`}
                          title={
                            node.thresholds.terminalEnabled === false
                              ? 'Akses terminal dinonaktifkan di pengaturan server'
                              : 'Buka Akses Terminal Server'
                          }
                        >
                          <Terminal className="w-3.5 h-3.5" />
                          <span>
                            {node.thresholds.terminalEnabled === false ? 'Terminal Off' : 'Terminal'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={notifToggleBusyId === node.id}
                          onClick={() =>
                            void handleToggleNodeNotifications(
                              node,
                              node.thresholds.notificationsEnabled === false
                            )
                          }
                          className={`neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            node.thresholds.notificationsEnabled === false
                              ? 'text-zinc-500 dark:text-zinc-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                          title={
                            node.thresholds.notificationsEnabled === false
                              ? 'Klik untuk mengaktifkan notifikasi server ini'
                              : 'Klik untuk menonaktifkan notifikasi server ini'
                          }
                        >
                          {node.thresholds.notificationsEnabled === false ? (
                            <BellOff className="w-3.5 h-3.5" />
                          ) : (
                            <Bell className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {node.thresholds.notificationsEnabled === false ? 'Notif Off' : 'Notif On'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(node)}
                          className="neo-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap"
                        >
                          <Settings2 className="w-3.5 h-3.5" />
                          <span>Batas & Agent</span>
                        </button>
                        {node.mode === 'push' && (
                          <button
                            type="button"
                            disabled={fetchingScriptToken}
                            onClick={() => void handleOpenAgentScript(node)}
                            className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap text-[#D99B00] dark:text-[#F5C518] disabled:opacity-50"
                            title="Buka Skrip Setup Agent"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Skrip Agent</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={simBusyId === node.id}
                          onClick={() => void handleSimulateAlert(node.id)}
                          className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg whitespace-nowrap disabled:opacity-50"
                        >
                          <Send className="w-3 h-3" />
                          <span>{simBusyId === node.id ? 'Mengirim...' : 'Uji Limit'}</span>
                        </button>
                      </div>

                      {!node.isLocal && (
                        <>
                          {confirmDeleteId === node.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeleteNode(node.id)}
                                className="px-2.5 py-1 text-xs font-bold bg-red-600 text-white rounded-lg"
                              >
                                Konfirmasi
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 text-xs font-bold text-zinc-500"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(node.id)}
                              className="p-1.5 text-zinc-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg"
                              aria-label="Hapus server"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Cluster-wide Server Activity & Login Audit Feed */}
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#F5C518]" />
                <div>
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Log Aktivitas & Perubahan Seluruh Server
                  </h2>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Mencatat login SSH/Console/Web, perintah shell/sudo, perubahan paket, config, Docker, service, &amp; Nginx/PM2 di semua server.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={clusterAuditNodeId}
                  onChange={(e) => setClusterAuditNodeId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 font-bold text-xs focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  aria-label="Filter server audit"
                >
                  <option value="all">Semua Server ({clusterNodes.length})</option>
                  {clusterNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>

                <div className="relative w-44">
                  <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Cari user, IP, perintah..."
                    className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => void fetchAuditLogs()}
                  className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                  <span>Segarkan</span>
                </button>
              </div>
            </div>

            <div className="px-5 py-2.5 border-b border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'Semua' },
                    { id: 'auth', label: 'Login & Akses' },
                    { id: 'system', label: 'Shell & Sistem' },
                    { id: 'config', label: 'Konfigurasi & File' },
                    { id: 'nginx', label: 'Nginx' },
                    { id: 'pm2', label: 'PM2' },
                    { id: 'container', label: 'Docker' },
                    { id: 'service', label: 'Service' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setAuditCategory(cat.id)}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors ${
                      auditCategory === cat.id
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              {auditLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearAuditLogs(clusterAuditNodeId)}
                  className="text-[11px] font-bold text-zinc-500 hover:text-red-600 dark:hover:text-red-400"
                >
                  Bersihkan Log
                </button>
              )}
            </div>

            {(() => {
              const q = auditSearch.trim().toLowerCase();
              const filteredLogs = auditLogs.filter((item) => {
                if (clusterAuditNodeId !== 'all' && item.nodeId !== clusterAuditNodeId) return false;
                if (auditCategory !== 'all' && item.category !== auditCategory) return false;
                if (!q) return true;
                return (
                  item.nodeName.toLowerCase().includes(q) ||
                  item.user.toLowerCase().includes(q) ||
                  (item.sourceIp ?? '').toLowerCase().includes(q) ||
                  item.action.toLowerCase().includes(q) ||
                  item.description.toLowerCase().includes(q)
                );
              });

              if (filteredLogs.length === 0) {
                return (
                  <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    Belum ada log aktivitas server yang cocok dengan filter saat ini.
                  </div>
                );
              }

              return (
                <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[340px] overflow-y-auto text-xs">
                  {filteredLogs.slice(0, 120).map((item) => {
                    const meta = AUDIT_CATEGORY_META[item.category] ?? AUDIT_CATEGORY_META.system;
                    return (
                      <div
                        key={item.id}
                        className="px-5 py-3 hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`px-1.5 py-0.5 text-[10px] font-extrabold rounded border ${meta.cls}`}>
                              {meta.label}
                            </span>
                            <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200">
                              {item.nodeName}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-zinc-950 dark:text-zinc-100">
                              {item.user}
                            </span>
                            {item.sourceIp && item.sourceIp !== 'Lokal' && (
                              <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                                ({item.sourceIp})
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-zinc-800 dark:text-zinc-200 break-words">
                            {item.description}
                          </p>
                        </div>

                        <div className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0 sm:text-right">
                          <div>
                            {formatDateTimeInTz(item.timestamp, tgTimezone)}
                          </div>
                          <div className="text-[10px] uppercase text-zinc-400">{item.action}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* SUB-TAB 2: BESZEL-STYLE DETAIL TELEMETRY PER SERVER */}
      {subTab === 'telemetry' && (
        <div className="space-y-6">
          {/* Server Switcher + Beszel Time Window Selector */}
          <div className="neo-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-zinc-600 dark:text-zinc-400">Server:</span>
              {clusterNodes.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedNodeId(node.id)}
                  className={`px-3 py-1.5 text-xs font-bold rounded-xl border-2 transition-colors whitespace-nowrap ${
                    selectedNode?.id === node.id
                      ? 'bg-[#F5C518] text-zinc-950 border-zinc-950 shadow-[2px_2px_0px_#18181b]'
                      : 'bg-[#FAF9F6] dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-zinc-900'
                  }`}
                >
                  {node.name}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedNode && (
                <button
                  type="button"
                  onClick={() => selectSubTab('terminal')}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  <span>Buka Terminal</span>
                </button>
              )}
              <div className="flex items-center gap-1 p-1 bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 rounded-xl">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeTelemetryRange(opt.id)}
                    className={`px-2.5 py-1 text-xs font-mono font-bold rounded-lg whitespace-nowrap ${
                      telemetryRange === opt.id
                        ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Beszel System Hardware Metadata Strip */}
          {(() => {
            const detailLocalIps = getLocalIpsFromMetrics(activeMetrics);
            return (
              <div className="neo-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-zinc-600 dark:text-zinc-300">
                  <span className="font-bold text-zinc-950 dark:text-zinc-50">
                    {activeMetrics?.hostname ?? selectedNode?.name ?? '—'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span
                    className="inline-flex items-center gap-1 font-bold text-zinc-900 dark:text-zinc-100"
                    title={detailLocalIps.length > 0 ? detailLocalIps.join(', ') : undefined}
                  >
                    <Network className="w-3.5 h-3.5 text-[#D99B00] dark:text-[#F5C518]" />
                    IP Lokal: {detailLocalIps.length > 0 ? detailLocalIps.join(', ') : '—'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{activeMetrics?.platform ?? 'Linux'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeMetrics?.cpu.model ?? 'CPU'} ({activeMetrics?.cpu.cores ?? 0} Core)</span>
                  <span aria-hidden="true">·</span>
                  <span>Uptime {activeMetrics ? formatDuration(activeMetrics.uptimeSeconds) : '—'}</span>
                </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums font-bold">
              <span>Load: {activeMetrics?.cpu.loadAvg.join(' / ') ?? '—'}</span>
              {typeof activeMetrics?.maxTempC === 'number' && (
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                  <Thermometer className="w-3.5 h-3.5" />
                  {activeMetrics.maxTempC.toFixed(1)}°C
                </span>
              )}
              {activeMetrics?.battery?.present && activeMetrics.battery.percent !== null && (
                <span
                  className={`inline-flex items-center gap-1 ${
                    activeMetrics.battery.percent <= tgBattery &&
                    activeMetrics.battery.status !== 'Charging'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  <Battery className="w-3.5 h-3.5" />
                  {activeMetrics.battery.percent.toFixed(0)}% ({activeMetrics.battery.status})
                </span>
              )}
            </div>
          </div>
            );
          })()}

          {/* Hardware & OS Specifications + System Updates Card */}
          {(() => {
            const activeUpdates: SystemUpdateInfo | null = selectedNode?.isLocal
              ? localSystemUpdates
              : activeMetrics?.systemUpdates ?? null;
            const currentNodeId = selectedNode?.id ?? 'local-node';
            const currentNodeName = selectedNode?.name ?? 'Node Utama';
            const nodeUpgradeOutput = upgradeOutputByNode[currentNodeId] ?? null;
            const osDisplay = selectedNode?.isLocal
              ? localSystemUpdates?.osRelease ?? activeMetrics?.platform ?? 'Linux'
              : activeMetrics?.systemUpdates?.osRelease ??
                (activeMetrics?.platform && activeMetrics.platform !== 'Linux Remote'
                  ? activeMetrics.platform
                  : 'Menunggu data OS agen');
            const kernelDisplay =
              activeMetrics?.kernel && activeMetrics.kernel !== '-'
                ? activeMetrics.kernel
                : 'Belum dilaporkan (perbarui skrip agen)';

            return (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Hardware & OS Specs */}
                <div className="neo-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between border-b-2 border-zinc-900 dark:border-zinc-800 pb-3">
                    <h3 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                      <HardDrive className="w-4 h-4 text-[#F5C518]" />
                      <span>Spesifikasi Hardware & OS</span>
                    </h3>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 font-bold">
                      {activeMetrics?.arch ?? '—'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500 block text-[11px]">Sistem Operasi / Kernel</span>
                      <span
                        className="font-bold text-zinc-950 dark:text-zinc-100 truncate block mt-0.5"
                        title={osDisplay}
                      >
                        {osDisplay}
                      </span>
                      <span className="text-[11px] text-zinc-500 block mt-1 truncate" title={kernelDisplay}>
                        Kernel: {kernelDisplay}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500 block text-[11px]">Prosesor (CPU)</span>
                      <span
                        className="font-bold text-zinc-950 dark:text-zinc-100 truncate block mt-0.5"
                        title={activeMetrics?.cpu.model ?? 'CPU'}
                      >
                        {activeMetrics?.cpu.model ?? '—'}
                      </span>
                      <span className="text-[11px] text-zinc-500 block mt-1">
                        {activeMetrics ? `${activeMetrics.cpu.cores} Core · Beban: ${activeMetrics.cpu.usagePercent.toFixed(1)}%` : '—'}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500 block text-[11px]">Memori RAM & Swap</span>
                      <span className="font-bold text-zinc-950 dark:text-zinc-100 block mt-0.5">
                        {activeMetrics
                          ? `${formatBytes(activeMetrics.memory.usedBytes)} / ${formatBytes(
                              activeMetrics.memory.totalBytes
                            )} (${activeMetrics.memory.usagePercent.toFixed(1)}%)`
                          : '—'}
                      </span>
                      <span className="text-[11px] text-zinc-500 block mt-1">
                        Swap:{' '}
                        {activeMetrics?.memory.swapTotalBytes
                          ? `${formatBytes(activeMetrics.memory.swapUsedBytes ?? 0)} / ${formatBytes(
                              activeMetrics.memory.swapTotalBytes
                            )}`
                          : 'Tidak aktif'}
                      </span>
                    </div>

                    {(() => {
                      const rootPart =
                        activeMetrics?.storage.partitions?.find(
                          (p) => p.mount === (activeMetrics?.storage.mount ?? '/')
                        ) ?? activeMetrics?.storage.partitions?.[0];
                      const inodePct = rootPart?.inodeUsagePercent;
                      const hasInode = typeof inodePct === 'number' && (rootPart?.inodeTotal ?? 0) > 0;
                      return (
                        <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                          <span className="text-zinc-500 block text-[11px]">Penyimpanan Utama (Disk)</span>
                          <span className="font-bold text-zinc-950 dark:text-zinc-100 block mt-0.5">
                            {activeMetrics
                              ? `${formatBytes(activeMetrics.storage.usedBytes)} / ${formatBytes(
                                  activeMetrics.storage.totalBytes
                                )} (${activeMetrics.storage.usagePercent.toFixed(1)}%)`
                              : '—'}
                          </span>
                          <span className="text-[11px] text-zinc-500 block mt-1">
                            Mount: {activeMetrics?.storage.mount ?? '/'}
                            {hasInode && (
                              <>
                                {' · '}
                                <span
                                  className={
                                    inodePct >= 90
                                      ? 'font-bold text-red-600 dark:text-red-400'
                                      : inodePct >= 80
                                      ? 'font-bold text-amber-600 dark:text-amber-400'
                                      : 'text-zinc-600 dark:text-zinc-400'
                                  }
                                >
                                  Inode: {inodePct.toFixed(1)}% ({formatCompactCount(rootPart?.inodeUsed ?? 0)}/
                                  {formatCompactCount(rootPart?.inodeTotal ?? 0)})
                                </span>
                              </>
                            )}
                          </span>
                        </div>
                      );
                    })()}

                    {(() => {
                      const localIps = getLocalIpsFromMetrics(activeMetrics);
                      const ifaceIps = (activeMetrics?.network.interfaces ?? [])
                        .filter((ifc) => ifc.address && ifc.address !== '-' && !ifc.address.startsWith('127.'))
                        .map((ifc) => `${ifc.name}: ${ifc.address}`);
                      return (
                        <div className="sm:col-span-2 p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                          <span className="text-zinc-500 block text-[11px]">Alamat IP Lokal & Jaringan</span>
                          <span
                            className="font-bold text-zinc-950 dark:text-zinc-100 block mt-0.5 break-all"
                            title={localIps.join(', ')}
                          >
                            {localIps.length > 0 ? localIps.join(', ') : '—'}
                          </span>
                          <span className="text-[11px] text-zinc-500 block mt-1 truncate" title={ifaceIps.join(' · ')}>
                            {ifaceIps.length > 0
                              ? ifaceIps.join(' · ')
                              : `Hostname: ${activeMetrics?.hostname ?? selectedNode?.name ?? '-'}`}
                          </span>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* OS & Library Updates */}
                <div className="neo-card rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between border-b-2 border-zinc-900 dark:border-zinc-800 pb-3">
                    <h3 className="font-display text-sm font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 text-[#F5C518]" />
                      <span>Update OS & Library ({currentNodeName})</span>
                    </h3>
                    <button
                      type="button"
                      disabled={checkingUpdates}
                      onClick={() => void fetchSystemUpdates(currentNodeId, true)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                      <span>Cek Update</span>
                    </button>
                  </div>

                  <div className="space-y-3 text-xs">
                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
                      <div>
                        <span className="font-bold text-zinc-900 dark:text-zinc-100 block">
                          Status Paket Sistem ({activeUpdates?.packageManager?.toUpperCase() ?? 'SYSTEM'})
                        </span>
                        <span className="text-zinc-500 text-[11px]">
                          {activeUpdates
                            ? activeUpdates.upgradableCount === 0
                              ? 'Sistem dan library sudah up-to-date.'
                              : `${activeUpdates.upgradableCount} paket tersedia untuk diperbarui.`
                            : selectedNode?.isLocal
                            ? 'Memeriksa pembaruan sistem lokal...'
                            : 'Data update OS belum dilaporkan. Klik Cek Update atau perbarui skrip Push Agent.'}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={
                          upgradingSystem ||
                          !activeUpdates ||
                          activeUpdates.upgradableCount === 0 ||
                          selectedNode?.mode === 'pull'
                        }
                        onClick={() => void handleRunSystemUpgrade(currentNodeId, currentNodeName)}
                        className="neo-btn-primary px-3.5 py-2 text-xs font-bold rounded-xl whitespace-nowrap disabled:opacity-50"
                      >
                        {upgradingSystem ? 'Memperbarui...' : 'Perbarui Sistem'}
                      </button>
                    </div>

                    {activeUpdates && activeUpdates.packages.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="font-bold text-zinc-700 dark:text-zinc-300 text-[11px]">
                          Daftar Paket Upgradable (Menampilkan 30 teratas):
                        </span>
                        <div className="max-h-28 overflow-y-auto p-2.5 rounded-xl bg-zinc-950 text-zinc-100 font-mono text-[11px] leading-relaxed">
                          {activeUpdates.packages.join(', ')}
                        </div>
                      </div>
                    )}

                    {nodeUpgradeOutput && (
                      <div
                        className={`p-3 rounded-xl border text-[11px] font-mono leading-relaxed max-h-40 overflow-y-auto ${
                          nodeUpgradeOutput.ok
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 text-emerald-800 dark:text-emerald-200'
                            : 'bg-red-50 dark:bg-red-950/40 border-red-300 text-red-800 dark:text-red-200'
                        }`}
                      >
                        <p className="font-bold mb-1">
                          {nodeUpgradeOutput.ok ? '✅ Info Pembaruan:' : '❌ Hasil Update Gagal:'}
                        </p>
                        <pre className="whitespace-pre-wrap">{nodeUpgradeOutput.output}</pre>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Interactive Crosshair Area Charts Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <TelemetryAreaChart
              title={`Penggunaan CPU (${selectedNode?.name ?? 'Node'})`}
              subtitle="Arahkan kursor pada grafik untuk melihat detail per titik waktu"
              unit="%"
              maxValue={100}
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'CPU',
                  color: '#D97706',
                  values: activeHistory.map((h) => h.cpuPercent),
                },
              ]}
            />

            <TelemetryAreaChart
              title={`Memori RAM & Swap (${selectedNode?.name ?? 'Node'})`}
              subtitle="Utilisasi memori fisik dan partisi swap"
              unit="%"
              maxValue={100}
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'RAM',
                  color: '#16A34A',
                  values: activeHistory.map((h) => h.memoryPercent),
                },
                {
                  label: 'Swap',
                  color: '#7C3AED',
                  values: activeHistory.map((h) => h.swapPercent ?? 0),
                },
              ]}
            />

            <TelemetryAreaChart
              title={`Disk I/O Throughput (${selectedNode?.name ?? 'Node'})`}
              subtitle="Kecepatan baca (Read) dan tulis (Write) disk"
              unit=" KB/s"
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'Read',
                  color: '#0284C7',
                  values: activeHistory.map((h) => h.diskReadKbps ?? 0),
                },
                {
                  label: 'Write',
                  color: '#EA580C',
                  values: activeHistory.map((h) => h.diskWriteKbps ?? 0),
                },
              ]}
            />

            <TelemetryAreaChart
              title={`Bandwidth Jaringan (${selectedNode?.name ?? 'Node'})`}
              subtitle="Kecepatan terima (RX) dan kirim (TX)"
              unit=" KB/s"
              timestamps={activeTimestamps}
              rangeStartLabel={rangeMeta.startLabel}
              series={[
                {
                  label: 'RX Unduh',
                  color: '#0EA5E9',
                  values: activeHistory.map((h) => h.rxKbps),
                },
                {
                  label: 'TX Unggah',
                  color: '#F59E0B',
                  values: activeHistory.map((h) => h.txKbps),
                },
              ]}
            />
          </div>

          {/* Temperature & Load Average Chart + Memory/Swap Allocation */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7">
              <TelemetryAreaChart
                title="Load Average (1m) & Sensor Suhu"
                subtitle="Beban antrean CPU dan sensor suhu kernel (jika tersedia)"
                unit=""
                timestamps={activeTimestamps}
                rangeStartLabel={rangeMeta.startLabel}
                series={[
                  {
                    label: 'Load 1m',
                    color: '#DC2626',
                    values: activeHistory.map((h) => h.load1m ?? 0),
                  },
                  ...(activeHistory.some((h) => typeof h.tempC === 'number' && h.tempC > 0)
                    ? [
                        {
                          label: 'Suhu °C',
                          color: '#D97706',
                          values: activeHistory.map((h) => h.tempC ?? 0),
                        },
                      ]
                    : []),
                ]}
              />
            </div>

            <div className="lg:col-span-5 neo-card rounded-2xl p-5 space-y-3 text-xs">
              <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                Alokasi Memori, Swap & Sensor
              </h2>

              <div className="space-y-2.5">
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">RAM Terpakai / Total</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics
                      ? `${formatBytes(activeMetrics.memory.usedBytes)} / ${formatBytes(
                          activeMetrics.memory.totalBytes
                        )}`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Page Cache & Buffer</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics ? formatBytes(activeMetrics.memory.cachedBytes) : '—'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Memori Swap</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics?.memory.swapTotalBytes
                      ? `${formatBytes(activeMetrics.memory.swapUsedBytes ?? 0)} / ${formatBytes(
                          activeMetrics.memory.swapTotalBytes
                        )} (${(activeMetrics.memory.swapPercent ?? 0).toFixed(1)}%)`
                      : 'Tidak aktif (0 B)'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Disk I/O Saat Ini</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics
                      ? `R ${formatSpeedKbps(activeMetrics.storage.readRateKbps ?? 0)} · W ${formatSpeedKbps(
                          activeMetrics.storage.writeRateKbps ?? 0
                        )}`
                      : '—'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-600 dark:text-zinc-400">Sensor Suhu</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics?.temperatures && activeMetrics.temperatures.length > 0
                      ? activeMetrics.temperatures
                          .slice(0, 3)
                          .map((s) => `${s.label}: ${s.celsius}°C`)
                          .join(' · ')
                      : 'Tidak terdeteksi (VM/Container)'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-zinc-600 dark:text-zinc-400">Baterai / Daya</span>
                  <span className="font-mono tabular-nums font-bold text-zinc-950 dark:text-zinc-100">
                    {activeMetrics?.battery?.present && activeMetrics.battery.percent !== null
                      ? `${activeMetrics.battery.percent.toFixed(0)}% (${activeMetrics.battery.status})`
                      : activeMetrics?.battery?.acConnected
                      ? 'AC Terhubung (Tanpa Baterai)'
                      : 'Listrik AC / VM'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Multi-Server Docker Container & Host Service Control */}
          {controlFeedback && (
            <div
              className={`neo-card rounded-xl px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 ${
                controlFeedback.type === 'ok'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : controlFeedback.type === 'pending'
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300'
                  : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
              }`}
            >
              <span>{controlFeedback.text}</span>
              <button
                type="button"
                onClick={() => setControlFeedback(null)}
                className="p-1 rounded hover:bg-black/5"
                aria-label="Tutup pesan kontrol"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Remote & Local Docker Containers with Health, Cache Usage & Start/Stop/Restart */}
            {(() => {
              const rawContainers = activeMetrics?.containers ?? [];
              const unhealthyCount = rawContainers.filter(
                (c) => c.healthStatus === 'unhealthy' || c.healthStatus === 'restarting'
              ).length;
              const crashLoopCount = rawContainers.filter(
                (c) => c.crashLoop && c.healthStatus !== 'unhealthy' && c.healthStatus !== 'restarting'
              ).length;
              const sortedContainers = [...rawContainers].sort((a, b) => {
                const rank = (ct: typeof a) => {
                  if (ct.healthStatus === 'unhealthy' || ct.healthStatus === 'restarting') return 0;
                  if (ct.crashLoop) return 1;
                  if (ct.healthStatus === 'starting') return 2;
                  if (ct.status === 'running') return 3;
                  return 4;
                };
                const d = rank(a) - rank(b);
                if (d !== 0) return d;
                return (b.cpuPercent || 0) - (a.cpuPercent || 0);
              });
              const dockerDf = activeMetrics?.dockerDiskUsage;

              return (
                <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Box className="w-4 h-4 text-zinc-500" />
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Kelola Docker ({rawContainers.length})
                      </h2>
                      {unhealthyCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-400/70 bg-red-100 dark:bg-red-950/60 text-[11px] font-bold text-red-700 dark:text-red-300">
                          <AlertTriangle className="w-3 h-3" />
                          <span>{unhealthyCount} Unhealthy</span>
                        </span>
                      )}
                      {crashLoopCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-400/70 bg-amber-100 dark:bg-amber-950/60 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                          <RotateCw className="w-3 h-3" />
                          <span>{crashLoopCount} Crash Loop</span>
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                      {selectedNode?.mode === 'push'
                        ? 'Via Antrean Agent (5s)'
                        : selectedNode?.mode === 'pull'
                        ? 'Langsung (Pull HTTPS)'
                        : 'Host Lokal'}
                    </span>
                  </div>
                  <div className="overflow-x-auto max-h-[340px] overflow-y-auto flex-1">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4">Container</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3 text-right">CPU / RAM</th>
                          <th className="py-2.5 px-4 text-right">Kontrol</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                        {sortedContainers.map((ct) => {
                          const targetKey = ct.id || ct.name;
                          const busy = controlBusyKey === `${selectedNode?.id}:container:${targetKey}`;
                          const isRunning = ct.status === 'running';
                          const uptimeLabel = ct.uptime
                            ? formatDockerUptime(ct.uptime, undefined, ct.status) ?? ct.uptime
                            : null;
                          const ports = ct.ports ?? [];
                          const isUnhealthy =
                            ct.healthStatus === 'unhealthy' || ct.healthStatus === 'restarting';
                          const isCrash = Boolean(ct.crashLoop) && !isUnhealthy;

                          return (
                            <tr
                              key={ct.id}
                              className={
                                isUnhealthy
                                  ? 'bg-red-50/70 dark:bg-red-950/20 hover:bg-red-50 dark:hover:bg-red-950/30'
                                  : isCrash
                                  ? 'bg-amber-50/60 dark:bg-amber-950/15 hover:bg-amber-50 dark:hover:bg-amber-950/25'
                                  : 'hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40'
                              }
                            >
                              <td className="py-2.5 px-4 font-sans">
                                <p className="font-bold text-zinc-950 dark:text-zinc-100">{ct.name}</p>
                                <p className="text-[11px] font-mono text-zinc-500 truncate max-w-[180px]">
                                  {ct.image}
                                </p>
                                {ports.length > 0 ? (
                                  <div className="mt-1 flex flex-wrap items-center gap-1">
                                    {ports.slice(0, 4).map((portStr) => (
                                      <span
                                        key={portStr}
                                        className="inline-flex items-center px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/90 border border-zinc-200 dark:border-zinc-700 text-[10px] font-mono text-zinc-700 dark:text-zinc-300"
                                        title={portStr}
                                      >
                                        {formatPortBadge(portStr)}
                                      </span>
                                    ))}
                                    {ports.length > 4 && (
                                      <span
                                        className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400"
                                        title={ports.join(', ')}
                                      >
                                        +{ports.length - 4}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <p className="mt-0.5 text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                                    Port: -
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`font-bold ${
                                      isUnhealthy
                                        ? 'text-red-600 dark:text-red-400'
                                        : isRunning
                                        ? 'text-emerald-700 dark:text-emerald-400'
                                        : ct.status === 'paused'
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-zinc-500 dark:text-zinc-400'
                                    }`}
                                  >
                                    {ct.status}
                                  </span>
                                  {ct.healthStatus === 'unhealthy' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800">
                                      Unhealthy
                                    </span>
                                  )}
                                  {ct.healthStatus === 'restarting' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800">
                                      Restarting
                                    </span>
                                  )}
                                  {ct.healthStatus === 'starting' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                                      Starting
                                    </span>
                                  )}
                                  {ct.healthStatus === 'healthy' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                                      Healthy
                                    </span>
                                  )}
                                  {isCrash && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-sans font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                                      Crash Loop
                                    </span>
                                  )}
                                </div>
                                {uptimeLabel && (
                                  <div
                                    className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400"
                                    title={ct.rawStatus || (isRunning ? `Sudah berjalan ${uptimeLabel}` : uptimeLabel)}
                                  >
                                    <Clock className="w-3 h-3 shrink-0" />
                                    <span>{uptimeLabel}</span>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <div>{ct.cpuPercent.toFixed(1)}%</div>
                                <div className="text-[11px] text-zinc-500">{ct.memoryMb} MB</div>
                              </td>
                              <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                {selectedNode && (
                                  <div className="inline-flex items-center gap-1">
                                    {isRunning ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleControlTarget(
                                              selectedNode.id,
                                              'container',
                                              targetKey,
                                              'restart'
                                            )
                                          }
                                          className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                          title="Restart container"
                                          aria-label={`Restart ${ct.name}`}
                                        >
                                          <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                                        </button>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleControlTarget(
                                              selectedNode.id,
                                              'container',
                                              targetKey,
                                              'stop'
                                            )
                                          }
                                          className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                          title="Matikan container"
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
                                          void handleControlTarget(
                                            selectedNode.id,
                                            'container',
                                            targetKey,
                                            'start'
                                          )
                                        }
                                        className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                        title="Jalankan container"
                                      >
                                        <Play className="w-3 h-3 fill-current" />
                                        <span>Jalankan</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {sortedContainers.length === 0 && (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-8 text-center font-sans text-zinc-500 dark:text-zinc-400"
                            >
                              Tidak ada container yang dilaporkan oleh server ini.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {dockerDf && (
                    <div className="px-4 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-900/50 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                          <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
                          <span>Ruang &amp; Cache Docker</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono text-zinc-600 dark:text-zinc-300">
                            Dapat dibersihkan:{' '}
                            <strong
                              className={
                                dockerDf.totalReclaimableBytes > 0
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-zinc-700 dark:text-zinc-200'
                              }
                            >
                              {formatBytes(dockerDf.totalReclaimableBytes)}
                            </strong>
                          </span>
                          {selectedNode && selectedNode.mode !== 'pull' && (
                            <button
                              type="button"
                              disabled={pruneDockerBusy}
                              onClick={() => void handlePruneDockerCache(selectedNode.id)}
                              className="neo-btn-secondary px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                              title="Hapus build cache & dangling image Docker yang tidak terpakai (container & volume tetap aman)"
                            >
                              <Trash2
                                className={`w-3 h-3 ${pruneDockerBusy ? 'animate-pulse text-amber-600' : ''}`}
                              />
                              <span>
                                {pruneDockerBusy ? 'Membersihkan...' : 'Bersihkan Cache Build'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Images{dockerDf.imagesCount !== undefined ? ` (${dockerDf.imagesCount})` : ''}
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.imagesSizeBytes)}
                          </div>
                          {dockerDf.imagesReclaimableBytes > 0 && (
                            <div className="text-[10px] font-mono text-amber-700 dark:text-amber-400">
                              Sisa {formatBytes(dockerDf.imagesReclaimableBytes)}
                            </div>
                          )}
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Containers
                            {dockerDf.containersCount !== undefined ? ` (${dockerDf.containersCount})` : ''}
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.containersSizeBytes)}
                          </div>
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Volumes
                            {dockerDf.volumesCount !== undefined ? ` (${dockerDf.volumesCount})` : ''}
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.volumesSizeBytes)}
                          </div>
                        </div>
                        <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                          <div className="text-zinc-500 dark:text-zinc-400 font-semibold">
                            Build Cache
                          </div>
                          <div className="font-mono font-bold text-zinc-900 dark:text-zinc-100 mt-0.5">
                            {formatBytes(dockerDf.buildCacheSizeBytes)}
                          </div>
                          {dockerDf.buildCacheReclaimableBytes > 0 && (
                            <div className="text-[10px] font-mono text-amber-700 dark:text-amber-400">
                              Sisa {formatBytes(dockerDf.buildCacheReclaimableBytes)}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Host Systemd / Daemon Service Control */}
            <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cog className="w-4 h-4 text-zinc-500" />
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Kelola Service Host ({activeMetrics?.services?.length ?? 0})
                  </h2>
                </div>
                <div className="relative w-44">
                  <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={serviceSearch}
                    onChange={(e) => setServiceSearch(e.target.value)}
                    placeholder="Cari service..."
                    className="w-full pl-7 pr-2.5 py-1 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
              </div>
              <div className="overflow-x-auto max-h-[360px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                      <th className="py-2.5 px-4">Service Unit</th>
                      <th className="py-2.5 px-3">State</th>
                      <th className="py-2.5 px-3 text-right">CPU / RAM</th>
                      <th className="py-2.5 px-4 text-right">Kontrol</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                    {(activeMetrics?.services ?? [])
                      .filter((svc) => {
                        const q = serviceSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          svc.name.toLowerCase().includes(q) ||
                          svc.description.toLowerCase().includes(q)
                        );
                      })
                      .map((svc) => {
                        const busy = controlBusyKey === `${selectedNode?.id}:service:${svc.name}`;
                        const isActive = svc.activeState === 'active';
                        return (
                          <tr key={svc.name} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                            <td className="py-2.5 px-4 font-sans">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-zinc-950 dark:text-zinc-100">
                                  {svc.name}
                                </span>
                                {svc.protected && (
                                  <span
                                    className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-400"
                                    title="Service kritis dilindungi agar akses server tidak terputus"
                                  >
                                    <Shield className="w-3 h-3" />
                                    <span>Kritis</span>
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[220px]">
                                {svc.description}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span
                                className={`font-bold ${
                                  isActive
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : svc.activeState === 'failed'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-zinc-500 dark:text-zinc-400'
                                }`}
                              >
                                {svc.activeState} ({svc.subState})
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div>{(svc.cpuPercent ?? 0).toFixed(1)}%</div>
                              <div className="text-[11px] text-zinc-500">
                                {svc.memoryMb ?? 0} MB
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              {selectedNode && (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleControlTarget(
                                        selectedNode.id,
                                        'service',
                                        svc.name,
                                        'restart'
                                      )
                                    }
                                    className="neo-btn-secondary p-1.5 rounded-lg disabled:opacity-50"
                                    title="Restart service"
                                    aria-label={`Restart ${svc.name}`}
                                  >
                                    <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                                  </button>
                                  {isActive ? (
                                    <button
                                      type="button"
                                      disabled={busy || Boolean(svc.protected)}
                                      onClick={() =>
                                        void handleControlTarget(
                                          selectedNode.id,
                                          'service',
                                          svc.name,
                                          'stop'
                                        )
                                      }
                                      className="px-2 py-1 text-[11px] font-sans font-bold bg-red-600 hover:bg-red-700 text-white rounded-lg inline-flex items-center gap-1 disabled:opacity-40"
                                      title={
                                        svc.protected
                                          ? 'Service kritis dilindungi dari stop'
                                          : 'Matikan service'
                                      }
                                    >
                                      <Square className="w-3 h-3 fill-current" />
                                      <span>Matikan</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleControlTarget(
                                          selectedNode.id,
                                          'service',
                                          svc.name,
                                          'start'
                                        )
                                      }
                                      className="neo-btn-primary px-2.5 py-1 text-[11px] font-sans font-bold rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                                      title="Jalankan service"
                                    >
                                      <Play className="w-3 h-3 fill-current" />
                                      <span>Jalankan</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    {(activeMetrics?.services ?? []).length === 0 && (
                      <tr>
                        <td
                          colSpan={4}
                          className="py-8 text-center font-sans text-zinc-500 dark:text-zinc-400"
                        >
                          Belum ada daftar service host yang dikirim oleh server ini.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Remote Command Queue & Partitions Row */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-zinc-500" />
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Partisi, Inode & Kesehatan Disk
                  </h2>
                </div>
                {(() => {
                  const disks = activeMetrics?.storage.diskHealth ?? [];
                  if (disks.length === 0) return null;
                  const hasFail = disks.some((d) => d.health === 'FAILED');
                  const hasWarn = disks.some((d) => d.health === 'WARNING');
                  return (
                    <span
                      className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                        hasFail
                          ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                          : hasWarn
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                          : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                      }`}
                    >
                      S.M.A.R.T: {hasFail ? 'Bermasalah' : hasWarn ? 'Peringatan' : 'Sehat'}
                    </span>
                  );
                })()}
              </div>
              <div className="p-5 space-y-4 text-xs">
                <div className="space-y-3">
                  {(activeMetrics?.storage.partitions ?? []).map((part) => (
                    <div
                      key={part.mount}
                      className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 space-y-2"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 font-mono mb-1.5">
                          <span className="font-bold text-zinc-950 dark:text-zinc-100 truncate">
                            {part.mount}{' '}
                            <span className="font-normal text-zinc-500">({part.fsType})</span>
                          </span>
                          <span className="tabular-nums font-extrabold text-zinc-950 dark:text-zinc-100 shrink-0">
                            {formatBytes(part.usedBytes)} / {formatBytes(part.totalBytes)} (
                            {part.usagePercent.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              part.usagePercent >= 90
                                ? 'bg-red-500'
                                : part.usagePercent >= 80
                                ? 'bg-amber-500'
                                : 'bg-[#F5C518]'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(2, part.usagePercent))}%` }}
                          />
                        </div>
                      </div>

                      {typeof part.inodeUsagePercent === 'number' && (part.inodeTotal ?? 0) > 0 && (
                        <div className="pt-1 border-t border-zinc-200/70 dark:border-zinc-800/80">
                          <div className="flex items-center justify-between gap-2 font-mono text-[11px] mb-1">
                            <span className="text-zinc-500 dark:text-zinc-400">
                              Inode ({part.device})
                            </span>
                            <span
                              className={`tabular-nums font-bold ${
                                part.inodeUsagePercent >= 90
                                  ? 'text-red-600 dark:text-red-400'
                                  : part.inodeUsagePercent >= 80
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-zinc-700 dark:text-zinc-300'
                              }`}
                            >
                              {formatCompactCount(part.inodeUsed ?? 0)} /{' '}
                              {formatCompactCount(part.inodeTotal ?? 0)} ({part.inodeUsagePercent.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="w-full h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full ${
                                part.inodeUsagePercent >= 90
                                  ? 'bg-red-500'
                                  : part.inodeUsagePercent >= 80
                                  ? 'bg-amber-500'
                                  : 'bg-sky-500'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(2, part.inodeUsagePercent))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                  {(activeMetrics?.storage.partitions ?? []).length === 0 && (
                    <p className="text-zinc-500 dark:text-zinc-400">
                      Data partisi belum tersedia untuk node ini.
                    </p>
                  )}
                </div>

                {/* S.M.A.R.T / eMMC Physical Disk Health */}
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-zinc-800 dark:text-zinc-200">
                      Kesehatan Fisik Disk (S.M.A.R.T / eMMC)
                    </span>
                    <span className="text-[11px] text-zinc-500">Dicek berkala setiap 1 jam</span>
                  </div>
                  {(activeMetrics?.storage.diskHealth ?? []).length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {(activeMetrics?.storage.diskHealth ?? []).map((disk) => {
                        const badgeCls =
                          disk.health === 'FAILED'
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : disk.health === 'WARNING'
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                            : disk.health === 'PASSED'
                            ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-400/50';
                        const healthLabel =
                          disk.health === 'FAILED'
                            ? 'FAILED'
                            : disk.health === 'WARNING'
                            ? 'PERINGATAN'
                            : disk.health === 'PASSED'
                            ? 'PASSED'
                            : 'UNKNOWN';
                        return (
                          <div
                            key={disk.device}
                            className="p-2.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-zinc-950 dark:text-zinc-100 truncate">
                                  {disk.device}{' '}
                                  {disk.type && (
                                    <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                                      {disk.type}
                                    </span>
                                  )}
                                </div>
                                {disk.model && (
                                  <div className="text-[11px] text-zinc-500 truncate" title={disk.model}>
                                    {disk.model}
                                  </div>
                                )}
                              </div>
                              <span className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border shrink-0 ${badgeCls}`}>
                                {healthLabel}
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-zinc-600 dark:text-zinc-400">
                              {typeof disk.tempC === 'number' && (
                                <span
                                  className={
                                    disk.tempC >= 65 ? 'font-bold text-red-600 dark:text-red-400' : ''
                                  }
                                >
                                  Suhu: {disk.tempC.toFixed(0)}°C
                                </span>
                              )}
                              {typeof disk.wearPercent === 'number' && (
                                <span
                                  className={
                                    disk.wearPercent >= 85 ? 'font-bold text-amber-600 dark:text-amber-400' : ''
                                  }
                                >
                                  Wear: {disk.wearPercent}%
                                </span>
                              )}
                              {typeof disk.powerOnHours === 'number' && (
                                <span>Nyala: {disk.powerOnHours.toLocaleString('id-ID')}j</span>
                              )}
                              {typeof disk.reallocatedSectors === 'number' && (
                                <span
                                  className={
                                    disk.reallocatedSectors > 0 ? 'font-bold text-red-600 dark:text-red-400' : ''
                                  }
                                >
                                  Bad Sector: {disk.reallocatedSectors}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Sensor S.M.A.R.T tidak terdeteksi (VPS virtual disk, <code className="font-mono">smartmontools</code> belum terpasang, atau Push Agent perlu diperbarui ke versi terbaru).
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Log Aksi Docker & Service ({selectedNode?.name ?? 'Node'})
                </h2>
              </div>
              <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[300px] overflow-y-auto text-xs">
                {(selectedNode?.recentCommands ?? []).map((cmd) => (
                  <div key={cmd.id} className="px-5 py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-zinc-950 dark:text-zinc-100">
                        {cmd.action.toUpperCase()} {cmd.targetType} · {cmd.targetId}
                      </span>
                      <span
                        className={`font-bold ${
                          cmd.status === 'success'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : cmd.status === 'error'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {cmd.status === 'success'
                          ? 'Berhasil'
                          : cmd.status === 'error'
                          ? 'Gagal'
                          : cmd.status === 'dispatched'
                          ? 'Dikirim ke Agent'
                          : 'Menunggu Agent'}
                      </span>
                    </div>
                    {cmd.message && (
                      <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                        {cmd.message}
                      </p>
                    )}
                  </div>
                ))}
                {(selectedNode?.recentCommands ?? []).length === 0 && (
                  <div className="p-8 text-center text-zinc-500 dark:text-zinc-400">
                    Belum ada perintah start/stop/restart yang dikirim ke server ini.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Persistent Server Login & Activity Audit Log (All servers including agent servers) */}
          <div className="neo-card rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#F5C518]" />
                <div>
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Log Aktivitas & Login Server ({selectedNode?.name ?? 'Node'})
                  </h2>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {selectedNode?.isLocal
                      ? 'Lokal (Auth Log, Journald, Sudo, Paket, Shell History, Terminal & Panel Web)'
                      : `Agent (${selectedNode?.mode ?? 'push'}) — Login SSH/Console, Sudo/Shell, Config, Docker, Service & Nginx/PM2`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="relative w-44">
                  <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Cari user, IP, aktivitas..."
                    className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-900 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#F5C518]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void fetchAuditLogs()}
                  className="neo-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-lg"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                  <span>Segarkan</span>
                </button>
                {selectedNode && (
                  <button
                    type="button"
                    onClick={() => void handleClearAuditLogs(selectedNode.id)}
                    className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg text-zinc-600 hover:text-red-600"
                    title="Bersihkan log aktivitas server ini"
                  >
                    Bersihkan
                  </button>
                )}
              </div>
            </div>

            <div className="px-5 py-2.5 border-b border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-zinc-950 flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'Semua' },
                  { id: 'auth', label: 'Login & Akses' },
                  { id: 'system', label: 'Shell & Sistem' },
                  { id: 'config', label: 'Konfigurasi & File' },
                  { id: 'nginx', label: 'Nginx' },
                  { id: 'pm2', label: 'PM2' },
                  { id: 'container', label: 'Docker' },
                  { id: 'service', label: 'Service' },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setAuditCategory(cat.id)}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-lg transition-colors ${
                    auditCategory === cat.id
                      ? 'bg-[#F5C518] text-zinc-950 border border-zinc-950'
                      : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {(() => {
              const nodeIdTarget = selectedNode?.id ?? 'local-node';
              const q = auditSearch.trim().toLowerCase();
              const nodeLogs = auditLogs.filter((item) => {
                if (item.nodeId !== nodeIdTarget) return false;
                if (auditCategory !== 'all' && item.category !== auditCategory) return false;
                if (!q) return true;
                return (
                  item.user.toLowerCase().includes(q) ||
                  (item.sourceIp ?? '').toLowerCase().includes(q) ||
                  item.action.toLowerCase().includes(q) ||
                  item.description.toLowerCase().includes(q)
                );
              });

              if (nodeLogs.length === 0) {
                return (
                  <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    Belum ada log login atau aktivitas perubahan yang tercatat untuk server ini.
                  </div>
                );
              }

              return (
                <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[340px] overflow-y-auto text-xs">
                  {nodeLogs.slice(0, 120).map((item) => {
                    const meta = AUDIT_CATEGORY_META[item.category] ?? AUDIT_CATEGORY_META.system;
                    return (
                      <div
                        key={item.id}
                        className="px-5 py-3 hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`px-1.5 py-0.5 text-[10px] font-extrabold rounded border ${meta.cls}`}>
                              {meta.label}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-zinc-950 dark:text-zinc-100">
                              {item.user}
                            </span>
                            {item.sourceIp && item.sourceIp !== 'Lokal' && (
                              <span className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                                IP: {item.sourceIp}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-zinc-800 dark:text-zinc-200 break-words">
                            {item.description}
                          </p>
                        </div>

                        <div className="text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0 sm:text-right">
                          <div>
                            {formatDateTimeInTz(item.timestamp, tgTimezone)}
                          </div>
                          <div className="text-[10px] uppercase text-zinc-400">{item.action}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {/* Per-Core CPU Breakdown */}
          <div className="neo-card rounded-2xl p-5">
            <div className="flex items-baseline justify-between gap-4 mb-4">
              <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                Beban Per Core CPU
              </h2>
              <span className="font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-400">
                {activeMetrics?.cpu.cores ?? 0} Thread Aktif
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {(activeMetrics?.cpu.perCore ?? []).map((core) => (
                <div
                  key={core.core}
                  className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800"
                >
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-mono font-bold text-zinc-800 dark:text-zinc-300">
                      Core #{core.core}
                    </span>
                    <span className="font-mono tabular-nums font-extrabold text-zinc-950 dark:text-zinc-100">
                      {core.usagePercent.toFixed(1)}%
                    </span>
                  </div>
                  <div className="w-full h-2 bg-zinc-200 dark:bg-zinc-800 border border-zinc-900 dark:border-zinc-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#F5C518] transition-all duration-200"
                      style={{ width: `${Math.min(100, Math.max(2, core.usagePercent))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {(selectedNode?.isLocal || (activeMetrics?.network.interfaces?.length ?? 0) > 0) && (() => {
            const tr = activeMetrics?.network.traffic;
            const todayTotal = (tr?.todayRxBytes ?? 0) + (tr?.todayTxBytes ?? 0);
            const yestTotal =
              tr?.yesterdayRxBytes !== undefined || tr?.yesterdayTxBytes !== undefined
                ? (tr.yesterdayRxBytes ?? 0) + (tr.yesterdayTxBytes ?? 0)
                : null;
            const monthTotal = (tr?.monthRxBytes ?? 0) + (tr?.monthTxBytes ?? 0);
            const prevMonthTotal =
              tr?.prevMonthRxBytes !== undefined || tr?.prevMonthTxBytes !== undefined
                ? (tr.prevMonthRxBytes ?? 0) + (tr.prevMonthTxBytes ?? 0)
                : null;
            const quotaGb = tr?.monthlyQuotaGb ?? selectedNode?.thresholds.monthlyQuotaGb ?? 0;
            const quotaBytes = quotaGb > 0 ? quotaGb * 1024 * 1024 * 1024 : 0;
            const quotaPct = quotaBytes > 0 ? Math.min(999, Number(((monthTotal / quotaBytes) * 100).toFixed(1))) : 0;
            const dailyBars = tr?.dailyHistory ?? [];
            const maxBarBytes = Math.max(
              1,
              ...dailyBars.map((d) => d.rxBytes + d.txBytes)
            );
            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ArrowDownUp className="w-4 h-4 text-[#F5C518]" />
                    <div>
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Ringkasan Kuota Trafik Harian & Bulanan ({selectedNode?.name ?? 'Node'})
                      </h2>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Akumulasi otomatis dari counter RX/TX kernel · Hemat CPU tanpa dependensi tambahan
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    {quotaGb > 0 && (
                      <span
                        className={`px-2 py-1 rounded-lg font-mono font-bold border ${
                          quotaPct >= 95
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : quotaPct >= 80
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                            : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                        }`}
                      >
                        Kuota: {quotaPct.toFixed(1)}% / {quotaGb} GB
                      </span>
                    )}
                    {selectedNode && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(selectedNode)}
                          className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg"
                        >
                          Atur Kuota
                        </button>
                        <button
                          type="button"
                          disabled={resetTrafficBusy}
                          onClick={() => void handleResetNodeTraffic(selectedNode.id)}
                          className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg text-zinc-600 hover:text-red-600 disabled:opacity-50"
                          title="Reset pencatatan kuota trafik server ini"
                        >
                          {resetTrafficBusy ? 'Mereset...' : 'Reset'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="p-5 space-y-4 text-xs">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Hari Ini</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {tr ? formatBytes(todayTotal) : '—'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        ↓ {tr ? formatBytes(tr.todayRxBytes) : '—'} · ↑ {tr ? formatBytes(tr.todayTxBytes) : '—'}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Kemarin</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {yestTotal !== null ? formatBytes(yestTotal) : 'Belum ada'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        {yestTotal !== null
                          ? `↓ ${formatBytes(tr?.yesterdayRxBytes ?? 0)} · ↑ ${formatBytes(tr?.yesterdayTxBytes ?? 0)}`
                          : 'Data terekam per hari'}
                      </span>
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Bulan Ini</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {tr ? formatBytes(monthTotal) : '—'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        ↓ {tr ? formatBytes(tr.monthRxBytes) : '—'} · ↑ {tr ? formatBytes(tr.monthTxBytes) : '—'}
                      </span>
                      {quotaBytes > 0 && (
                        <div className="mt-2 w-full h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${
                              quotaPct >= 95
                                ? 'bg-red-500'
                                : quotaPct >= 80
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(2, quotaPct))}%` }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                      <span className="text-[11px] font-bold text-zinc-500 block">Bulan Lalu</span>
                      <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                        {prevMonthTotal !== null ? formatBytes(prevMonthTotal) : 'Belum ada'}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 block mt-1">
                        {prevMonthTotal !== null
                          ? `↓ ${formatBytes(tr?.prevMonthRxBytes ?? 0)} · ↑ ${formatBytes(tr?.prevMonthTxBytes ?? 0)}`
                          : 'Arsip 12 bulan terakhir'}
                      </span>
                    </div>
                  </div>

                  {dailyBars.length > 0 && (
                    <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span className="font-bold text-zinc-700 dark:text-zinc-300">
                          Tren Trafik Harian ({dailyBars.length} hari tercatat)
                        </span>
                        <div className="flex items-center gap-3 font-mono">
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2.5 h-2.5 rounded-xs bg-sky-500 inline-block" /> Download (RX)
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 inline-block" /> Upload (TX)
                          </span>
                        </div>
                      </div>

                      <div className="h-24 flex items-end gap-1.5 px-1 pt-2">
                        {dailyBars.map((d) => {
                          const total = d.rxBytes + d.txBytes;
                          const totalPct = total > 0 ? Math.max(6, Math.round((total / maxBarBytes) * 100)) : 2;
                          const rxShare = total > 0 ? Math.round((d.rxBytes / total) * 100) : 50;
                          const txShare = 100 - rxShare;
                          const label = `${d.date.slice(8, 10)}/${d.date.slice(5, 7)}`;
                          return (
                            <div
                              key={d.date}
                              className="flex-1 min-w-0 flex flex-col items-center gap-1 h-full justify-end group"
                              title={`${d.date}\nDownload (RX): ${formatBytes(d.rxBytes)}\nUpload (TX): ${formatBytes(d.txBytes)}\nTotal: ${formatBytes(total)}`}
                            >
                              <div className="w-full max-w-[30px] flex-1 flex items-end">
                                <div
                                  className="w-full rounded-t-md overflow-hidden border border-zinc-900/60 dark:border-zinc-700 flex flex-col justify-end transition-all group-hover:opacity-85"
                                  style={{ height: `${totalPct}%` }}
                                >
                                  <div className="w-full bg-emerald-500" style={{ height: `${txShare}%` }} />
                                  <div className="w-full bg-sky-500" style={{ height: `${rxShare}%` }} />
                                </div>
                              </div>
                              <span className="text-[10px] font-mono text-zinc-500 truncate">
                                {label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Network Ping Latency & Packet Loss Monitor */}
          {(() => {
            const ping = activeMetrics?.network.ping;
            const pingSeries = activeHistory.map((h) => (typeof h.pingMs === 'number' ? h.pingMs : 0));
            const hasPingChart = activeHistory.some((h) => typeof h.pingMs === 'number');
            const statusMeta = !ping
              ? {
                  label: 'Menunggu Agent v2.5',
                  cls: 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700',
                }
              : ping.status === 'down'
              ? {
                  label: 'Koneksi Putus (100% Loss)',
                  cls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
                }
              : ping.status === 'loss'
              ? {
                  label: `Packet Loss (${ping.packetLossPercent.toFixed(0)}%)`,
                  cls: 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60',
                }
              : ping.status === 'high'
              ? {
                  label: 'Latensi Tinggi',
                  cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60',
                }
              : {
                  label: 'Stabil',
                  cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60',
                };
            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-[#F5C518]" />
                    <div>
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Latency & Packet Loss Jaringan ({selectedNode?.name ?? 'Node'})
                      </h2>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        Probe ping ringan (cache 30 dtk) ke Internet & Gateway Lokal
                        {ping?.method ? ` · Metode: ${ping.method.toUpperCase()}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${statusMeta.cls}`}>
                      {statusMeta.label}
                    </span>
                    {selectedNode && (
                      <button
                        type="button"
                        onClick={() => openEditModal(selectedNode)}
                        className="neo-btn-secondary px-2.5 py-1.5 text-xs font-bold rounded-lg"
                      >
                        Atur Target Ping
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch text-xs">
                  <div className="lg:col-span-6 space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Rata-rata RTT</span>
                        <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                          {ping && ping.avgMs !== null ? `${ping.avgMs.toFixed(1)} ms` : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Packet Loss</span>
                        <span
                          className={`font-display text-lg font-extrabold tabular-nums block mt-0.5 ${
                            (ping?.packetLossPercent ?? 0) > 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {ping ? `${ping.packetLossPercent.toFixed(1)}%` : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Jitter</span>
                        <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                          {ping && typeof ping.jitterMs === 'number' ? `${ping.jitterMs.toFixed(1)} ms` : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Min / Max</span>
                        <span className="font-mono text-xs font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-1.5">
                          {ping && typeof ping.minMs === 'number' && typeof ping.maxMs === 'number'
                            ? `${ping.minMs.toFixed(0)} / ${ping.maxMs.toFixed(0)} ms`
                            : '—'}
                        </span>
                      </div>
                    </div>

                    {(ping?.probes ?? []).length > 0 ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {(ping?.probes ?? []).map((pr) => (
                          <div
                            key={`${pr.target}-${pr.label}`}
                            className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-zinc-950 dark:text-zinc-100 truncate">
                                {pr.label}
                              </div>
                              <div className="font-mono text-[11px] text-zinc-500 truncate">
                                {pr.target} · {pr.method?.toUpperCase() || 'ICMP'}
                              </div>
                            </div>
                            <div className="text-right font-mono shrink-0">
                              <div className="font-extrabold text-zinc-950 dark:text-zinc-100">
                                {pr.avgMs !== null ? `${pr.avgMs.toFixed(1)} ms` : 'Timeout'}
                              </div>
                              <div
                                className={`text-[11px] font-bold ${
                                  pr.packetLossPercent > 0
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                Loss {pr.packetLossPercent.toFixed(0)}%
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {ping
                          ? `Target aktif: ${ping.target}`
                          : 'Perbarui script Push Agent ke versi v2.5 untuk memantau latency & packet loss jaringan server.'}
                      </p>
                    )}
                  </div>

                  <div className="lg:col-span-6">
                    {hasPingChart ? (
                      <TelemetryAreaChart
                        title={`Tren Latency Ping (${ping?.target ?? '1.1.1.1'})`}
                        subtitle="Riwayat waktu respons jaringan (ms)"
                        unit=" ms"
                        timestamps={activeTimestamps}
                        rangeStartLabel={rangeMeta.startLabel}
                        series={[
                          {
                            label: 'Latency',
                            color: '#0EA5E9',
                            values: pingSeries,
                          },
                        ]}
                      />
                    ) : (
                      <div className="h-full min-h-[170px] rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-dashed border-zinc-300 dark:border-zinc-800 flex items-center justify-center p-4 text-center text-zinc-500 dark:text-zinc-400">
                        Grafik riwayat latency akan muncul setelah minimal 2 sampel ping terkumpul.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {(selectedNode?.isLocal || (activeMetrics?.network.interfaces?.length ?? 0) > 0) && (
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Interface Jaringan ({selectedNode?.name ?? 'Node'})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                      <th className="py-3 px-4">Interface</th>
                      <th className="py-3 px-4">Alamat IP</th>
                      <th className="py-3 px-4">MAC</th>
                      <th className="py-3 px-4 text-right">RX Rate</th>
                      <th className="py-3 px-4 text-right">TX Rate</th>
                      <th className="py-3 px-4 text-right">Total RX / TX</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                    {(activeMetrics?.network.interfaces ?? []).map((iface) => (
                      <tr key={iface.name} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                        <td className="py-3 px-4 font-bold text-zinc-950 dark:text-zinc-100">
                          {iface.name}
                        </td>
                        <td className="py-3 px-4 text-zinc-700 dark:text-zinc-300">
                          {iface.address}
                        </td>
                        <td className="py-3 px-4 text-zinc-500 dark:text-zinc-400">{iface.mac}</td>
                        <td className="py-3 px-4 text-right text-zinc-800 dark:text-zinc-200">
                          {formatSpeedKbps(iface.rxRateKbps)}
                        </td>
                        <td className="py-3 px-4 text-right text-zinc-800 dark:text-zinc-200">
                          {formatSpeedKbps(iface.txRateKbps)}
                        </td>
                        <td className="py-3 px-4 text-right text-zinc-500 dark:text-zinc-400">
                          {formatBytes(iface.rxBytes)} / {formatBytes(iface.txBytes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Security: SSH Brute-Force Detection & Listening Ports (ss) */}
          {(() => {
            const sec = activeMetrics?.security;
            const ports = sec?.listeningPorts ?? [];
            const publicCount = ports.filter((p) => p.exposedPublic).length;
            const localCount = ports.length - publicCount;
            const topIps = sec?.topFailedIps ?? [];
            return (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-5 neo-card rounded-2xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#F5C518]" />
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Deteksi Brute-Force SSH
                      </h2>
                    </div>
                    {sec ? (
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                          sec.bruteForceDetected
                            ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                            : sec.failedSsh24hCount > 0
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                            : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400/60'
                        }`}
                      >
                        {sec.bruteForceDetected
                          ? 'Brute-Force Terdeteksi'
                          : sec.failedSsh24hCount > 0
                          ? `${sec.failedSsh24hCount} Gagal (24j)`
                          : 'Aman'}
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-zinc-500">Menunggu Agent v2.4</span>
                    )}
                  </div>

                  <div className="p-5 space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Gagal (15 Menit)</span>
                        <span
                          className={`font-display text-lg font-extrabold tabular-nums block mt-0.5 ${
                            (sec?.failedSsh15mCount ?? 0) >= 5
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-zinc-950 dark:text-zinc-50'
                          }`}
                        >
                          {sec ? sec.failedSsh15mCount : '—'}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                        <span className="text-[11px] text-zinc-500 block">Total Gagal (24 Jam)</span>
                        <span className="font-display text-lg font-extrabold tabular-nums text-zinc-950 dark:text-zinc-50 block mt-0.5">
                          {sec ? sec.failedSsh24hCount : '—'}
                        </span>
                      </div>
                    </div>

                    {topIps.length > 0 ? (
                      <div className="space-y-2 pt-1 max-h-[210px] overflow-y-auto">
                        {topIps.map((item) => {
                          const isHot = (item.recentCount ?? 0) >= 5 || item.count >= 15;
                          return (
                            <div
                              key={item.ip}
                              className="px-3 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-800 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-zinc-950 dark:text-zinc-100 truncate">
                                  {item.ip}
                                </div>
                                <div className="text-[11px] text-zinc-500 truncate">
                                  Target: <span className="font-mono">{item.lastUser || 'root'}</span>
                                  {item.lastSeenAt ? ` · ${formatTimeInTz(item.lastSeenAt, tgTimezone)}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={`font-mono text-[11px] font-extrabold px-2 py-0.5 rounded border shrink-0 ${
                                    isHot
                                      ? 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-400/60'
                                      : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                                  }`}
                                >
                                  {item.count}x {item.recentCount ? `(${item.recentCount}/15m)` : ''}
                                </span>
                                {selectedNode?.isLocal && (() => {
                                  const alreadyBlocked = Boolean(
                                    fwStatus?.blockedIps?.includes(item.ip)
                                  );
                                  const isBlocking = fwBusyKey === `block:${item.ip}`;
                                  return (
                                    <button
                                      type="button"
                                      disabled={alreadyBlocked || isBlocking}
                                      onClick={() => void handleBlockIp(item.ip, 'auto')}
                                      title={
                                        alreadyBlocked
                                          ? 'IP sudah masuk daftar blokir'
                                          : 'Blokir IP ini via UFW / Fail2ban'
                                      }
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border transition-colors ${
                                        alreadyBlocked
                                          ? 'bg-zinc-200 dark:bg-zinc-800 text-zinc-500 border-zinc-300 dark:border-zinc-700 cursor-default'
                                          : 'bg-red-600 text-white border-red-700 hover:bg-red-700 disabled:opacity-60'
                                      }`}
                                    >
                                      <Ban className="w-3 h-3" />
                                      <span>
                                        {alreadyBlocked
                                          ? 'Diblokir'
                                          : isBlocking
                                          ? '...'
                                          : 'Blokir'}
                                      </span>
                                    </button>
                                  );
                                })()}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 pt-1">
                        {sec
                          ? 'Belum ada percobaan login SSH gagal / brute-force yang terdeteksi.'
                          : 'Perbarui script Push Agent ke versi v2.4 untuk memantau percobaan brute-force SSH & port listening.'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-7 neo-card rounded-2xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Network className="w-4 h-4 text-zinc-500" />
                      <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                        Port Listening Aktif ({ports.length})
                      </h2>
                    </div>
                    {sec && (
                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold">
                          Publik: {publicCount}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 font-bold">
                          Lokal: {localCount}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto max-h-[290px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-white dark:bg-zinc-900 z-10">
                        <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                          <th className="py-2.5 px-4">Protokol</th>
                          <th className="py-2.5 px-4">Bind Address : Port</th>
                          <th className="py-2.5 px-4">Proses</th>
                          <th className="py-2.5 px-4 text-right">Eksposur</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                        {ports.map((p) => (
                          <tr
                            key={`${p.protocol}-${p.address}-${p.port}`}
                            className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40"
                          >
                            <td className="py-2.5 px-4 uppercase font-bold text-zinc-700 dark:text-zinc-300">
                              {p.protocol}
                            </td>
                            <td className="py-2.5 px-4 font-bold text-zinc-950 dark:text-zinc-100">
                              {p.address}:{p.port}
                            </td>
                            <td className="py-2.5 px-4 text-zinc-600 dark:text-zinc-400">
                              {p.process || '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              <span
                                className={`text-[10px] font-sans font-bold px-2 py-0.5 rounded border ${
                                  p.exposedPublic
                                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                                }`}
                              >
                                {p.exposedPublic ? 'Publik / LAN' : 'Localhost'}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {ports.length === 0 && (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-8 text-center font-sans text-zinc-500 dark:text-zinc-400"
                            >
                              {sec
                                ? 'Tidak ada port listening yang terbaca.'
                                : 'Perbarui script Push Agent ke versi v2.4 untuk menampilkan daftar port listening.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}

          <SecurityControlsPanel
            isLocalNode={Boolean(selectedNode?.isLocal)}
            status={fwStatus}
            loading={fwLoading}
            busyKey={fwBusyKey}
            feedback={fwFeedback}
            onClearFeedback={() => setFwFeedback(null)}
            onRefresh={() => void fetchFirewallStatus()}
            onBlockIp={handleBlockIp}
            onUnblockIp={handleUnblockIp}
          />

          {(selectedNode?.isLocal || (activeMetrics?.processes?.length ?? 0) > 0) && (() => {
            const displayProcs = selectedNode?.isLocal
              ? processes
              : activeMetrics?.processes ?? [];
            return (
              <div className="neo-card rounded-2xl overflow-hidden">
                <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Proses Sistem Aktif ({selectedNode?.name ?? 'Node'} · Top Memori)
                  </h2>
                  {selectedNode?.isLocal && (
                    <button
                      type="button"
                      onClick={() => void fetchProcesses()}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingProcs ? 'animate-spin' : ''}`} />
                      <span>Segarkan</span>
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                        <th className="py-3 px-4">PID</th>
                        <th className="py-3 px-4">Nama Proses</th>
                        <th className="py-3 px-4">State</th>
                        <th className="py-3 px-4 text-right">Threads</th>
                        <th className="py-3 px-4 text-right">Memori RSS</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800 font-mono tabular-nums">
                      {displayProcs.map((proc) => (
                        <tr key={proc.pid} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                          <td className="py-2.5 px-4 text-zinc-500 dark:text-zinc-400">{proc.pid}</td>
                          <td className="py-2.5 px-4 font-sans font-bold text-zinc-950 dark:text-zinc-100">
                            {proc.name}
                          </td>
                          <td className="py-2.5 px-4 text-zinc-600 dark:text-zinc-300">
                            {proc.state}
                          </td>
                          <td className="py-2.5 px-4 text-right text-zinc-600 dark:text-zinc-300">
                            {proc.threads}
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-zinc-950 dark:text-zinc-100">
                            {proc.memoryMb.toFixed(1)} MB
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* SUB-TAB: AKSES TERMINAL PER SERVER */}
      {subTab === 'terminal' && (
        <TerminalView
          clusterNodes={clusterNodes}
          selectedNodeId={selectedNodeId}
          onSelectNodeId={setSelectedNodeId}
          authToken={authToken}
          authFetch={authFetch}
          terminalToken={terminalUnlock?.token ?? null}
          terminalTokenExpiresAt={terminalUnlock?.expiresAt ?? null}
          onTerminalUnlock={handleTerminalUnlock}
          onTerminalLock={handleTerminalLock}
          onOpenAgentScript={(node) => void handleOpenAgentScript(node)}
        />
      )}

      {/* SUB-TAB: DOCKER MULTI-SERVER (MERGED WITH COMPOSE & LOGS PER SELECTED SERVER) */}
      {subTab === 'docker' && (
        <div className="space-y-8">
          <ClusterDockerView
            clusterNodes={clusterNodes}
            nodeFilter={dockerNodeFilter}
            onNodeFilterChange={(nextId) => {
              setDockerNodeFilter(nextId);
              if (nextId !== 'all') {
                setSelectedNodeId(nextId);
              }
            }}
            onRefreshCluster={onRefreshCluster}
            onOpenNodeDetail={(nodeId) => {
              setSelectedNodeId(nodeId);
              selectSubTab('telemetry');
            }}
            onOpenNodeConfigs={(nodeId) => {
              setDockerNodeFilter(nodeId);
              setSelectedNodeId(nodeId);
              setTimeout(() => {
                composeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 80);
            }}
            onViewContainerLog={(nodeId, containerName) => {
              setDockerNodeFilter(nodeId);
              setSelectedNodeId(nodeId);
              setSelectedDockerContainerName(containerName);
              setTimeout(() => {
                dockerLogsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 100);
            }}
            authFetch={authFetch}
          />

          {dockerNodeFilter !== 'all' && (
            <div className="space-y-4 pt-2 border-t-2 border-zinc-200 dark:border-zinc-800">
              <div>
                <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50 flex items-center gap-2">
                  <FileCode2 className="w-5 h-5" />
                  <span>
                    {pick('Docker Compose & Log Container', 'Docker Compose & Container Logs')} —{' '}
                    {clusterNodes.find((n) => n.id === dockerNodeFilter)?.name ?? dockerNodeFilter}
                  </span>
                </h2>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                  {pick(
                    'Kelola lokasi file docker-compose.yml, jalankan stack, edit konfigurasi, dan pantau log container pada server terpilih.',
                    'Manage docker-compose.yml paths, run stacks, edit configs, and inspect container logs for the selected server.'
                  )}
                </p>
              </div>

              <ServerConfigView
                clusterNodes={clusterNodes}
                selectedNodeId={dockerNodeFilter}
                onSelectNodeId={(nodeId) => {
                  setDockerNodeFilter(nodeId);
                  setSelectedNodeId(nodeId);
                }}
                onRefreshCluster={onRefreshCluster}
                authFetch={authFetch}
                activeTool="docker"
                hideToolTabs
                hideServerBar
                hideDockerContainerTable
                selectedDockerContainerName={selectedDockerContainerName}
                onSelectDockerContainerName={setSelectedDockerContainerName}
                composeSectionRef={composeSectionRef}
                dockerLogsSectionRef={dockerLogsSectionRef}
              />
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB: MONITORING DOMAIN & SSL (UPTIME KUMA-STYLE) */}
      {subTab === 'uptime' && (
        <UptimeView
          monitors={uptimeMonitors}
          onRefreshMonitors={onRefreshUptime}
          authFetch={authFetch}
          focusMonitorId={focusMonitorId}
          focusTrigger={focusTrigger}
        />
      )}

      {/* SUB-TAB: NGINX CONFIG & LOGS */}
      {subTab === 'nginx' && (
        <ServerConfigView
          clusterNodes={clusterNodes}
          selectedNodeId={selectedNodeId}
          onSelectNodeId={setSelectedNodeId}
          onRefreshCluster={onRefreshCluster}
          authFetch={authFetch}
          activeTool="nginx"
          hideToolTabs
        />
      )}

      {/* SUB-TAB: PM2 PROCESS MANAGER & LOGS */}
      {subTab === 'pm2' && (
        <ServerConfigView
          clusterNodes={clusterNodes}
          selectedNodeId={selectedNodeId}
          onSelectNodeId={setSelectedNodeId}
          onRefreshCluster={onRefreshCluster}
          authFetch={authFetch}
          activeTool="pm2"
          hideToolTabs
        />
      )}

      {/* SUB-TAB 4: NOTIFIKASI TELEGRAM & ATURAN MULTI-SERVER */}
      {subTab === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: PWA Web Push & Telegram Bot & Global Thresholds */}
          <div className="lg:col-span-5 space-y-6">
            {/* CARD 0: NOTIFIKASI WEB LANGSUNG (TANPA PIHAK KETIGA — ALA LOKASIKU.WEB.ID) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="p-2.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-400/50">
                    <Volume2 className="w-5 h-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                      Notifikasi Web Langsung (Lokal)
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      100% lokal di browser saat web aktif — tanpa pihak ketiga (ala lokasiku.web.id)
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[11px] font-extrabold uppercase tracking-wide border bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60">
                  {soundEnabled ? 'Suara Aktif' : 'Bisu'}
                </span>
              </div>

              <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                Bekerja mandiri langsung di tab peramban jagAku tanpa memerlukan bot Telegram,
                server push eksternal, atau konfigurasi akun apa pun:
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-zinc-950 dark:text-zinc-100 flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>Suara Alert Audio</span>
                    </span>
                    <span className="text-[11px] font-mono font-bold text-emerald-700 dark:text-emerald-400">
                      {soundEnabled ? 'Aktif' : 'Bisu'}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Memutar nada peringatan sintetis otomatis saat terjadi batas limit, offline, atau
                    login SSH.
                  </p>
                  <div className="pt-1.5 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onToggleSound}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
                    >
                      {soundEnabled ? 'Bisukan' : 'Aktifkan'}
                    </button>
                    {onTestSound && (
                      <button
                        type="button"
                        onClick={() => onTestSound('warning')}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#F5C518] text-zinc-950 hover:bg-[#e5b713] transition-colors"
                        title="Tes bunyi nada lonceng peringatan normal"
                      >
                        Uji Suara
                      </button>
                    )}
                    {onTestSound && (
                      <button
                        type="button"
                        onClick={() => onTestSound('critical')}
                        className="px-2 py-1 rounded-lg text-[11px] font-bold bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 hover:bg-red-200 transition-colors"
                        title="Tes bunyi sirine kritis"
                      >
                        Uji Kritis
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1">
                  <span className="font-bold text-zinc-950 dark:text-zinc-100 block">
                    Getar &amp; Judul Tab Berkedip
                  </span>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Judul tab browser otomatis berkedip (<code className="font-mono">🚨 PERINGATAN SERVER</code>) jika tab dibuka di latar belakang, dan ponsel akan bergetar singkat.
                  </p>
                  <div className="pt-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                    ✓ Otomatis aktif saat tab terbuka
                  </div>
                </div>
              </div>
            </div>

            {/* CARD 1: NOTIFIKASI PWA & WEB PUSH (SEMUA SERVER) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="p-2.5 rounded-xl bg-[#F5C518]/25 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                    <Smartphone className="w-5 h-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                      Notifikasi PWA &amp; Web Push
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Kirim langsung ke perangkat Android, iPhone, dan desktop
                    </p>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold uppercase tracking-wide border ${
                    typeof Notification !== 'undefined' &&
                    Notification.permission === 'granted' &&
                    localStorage.getItem('jagaku_browser_notif') === '1'
                      ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-400/60'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700'
                  }`}
                >
                  {typeof Notification !== 'undefined' &&
                  Notification.permission === 'granted' &&
                  localStorage.getItem('jagaku_browser_notif') === '1'
                    ? 'PWA Aktif'
                    : 'Nonaktif'}
                </span>
              </div>

              <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                Semua notifikasi server (login SSH/Terminal, server offline &amp; recovery, batas
                resource CPU/RAM/Disk, power boot/shutdown, baterai rendah, domain down) terkirim
                ke PWA ini bahkan saat aplikasi ditutup atau layar ponsel mati.
              </p>

              {pwaPushFeedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2 border-2 ${
                    pwaPushFeedback.type === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-800 dark:text-emerald-300'
                      : 'bg-red-50 dark:bg-red-950/50 border-red-500 text-red-700 dark:text-red-300'
                  }`}
                >
                  <span>{pwaPushFeedback.text}</span>
                  <button
                    type="button"
                    onClick={() => setPwaPushFeedback(null)}
                    className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
                    aria-label="Tutup pesan"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-500 dark:text-zinc-400 block text-[11px]">
                    Izin Perangkat Ini:
                  </span>
                  <span className="font-bold text-zinc-950 dark:text-zinc-100">
                    {typeof Notification === 'undefined'
                      ? 'Tidak Didukung'
                      : Notification.permission === 'granted'
                      ? 'Diizinkan (Aktif)'
                      : Notification.permission === 'denied'
                      ? 'Diblokir Pengguna'
                      : 'Belum Diizinkan'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <span className="text-zinc-500 dark:text-zinc-400 block text-[11px]">
                    Total Perangkat PWA:
                  </span>
                  <span className="font-bold text-zinc-950 dark:text-zinc-100 font-mono tabular-nums">
                    {pwaPushStatus?.subscriptionCount ?? 0} Perangkat
                  </span>
                </div>
              </div>

              {(pwaPushStatus?.subscriptions?.length ?? 0) > 0 && (
                <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 space-y-1.5">
                  <span className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                    Daftar Perangkat PWA Terdaftar:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {pwaPushStatus?.subscriptions.map((s) => (
                      <span
                        key={s.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-mono bg-zinc-200/80 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-300 dark:border-zinc-700"
                        title={`Terdaftar: ${formatTimeInTz(s.createdAt, tgTimezone)}`}
                      >
                        <Smartphone className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                        <span className="font-semibold">{s.deviceLabel}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={pwaPushBusy}
                  onClick={() => void handleTogglePwaPush()}
                  className="neo-btn-primary px-3.5 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
                >
                  {pwaPushBusy
                    ? 'Memproses...'
                    : typeof Notification !== 'undefined' &&
                      Notification.permission === 'granted' &&
                      localStorage.getItem('jagaku_browser_notif') === '1'
                    ? 'Nonaktifkan di Perangkat Ini'
                    : 'Aktifkan Notifikasi PWA'}
                </button>
                <button
                  type="button"
                  disabled={pwaPushBusy}
                  onClick={() => void handleTestPwaPush()}
                  className="neo-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Kirim Tes Notifikasi PWA</span>
                </button>
              </div>

              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-normal border-t border-zinc-200 dark:border-zinc-800 pt-2.5">
                💡 <b>Tips:</b> Pada Android &amp; Chrome/Edge desktop notifikasi langsung aktif.
                Pada iPhone/iPad, ketuk <b>Share → Add to Home Screen</b> di Safari (iOS 16.4+) lalu
                buka dari layar utama.
              </p>
            </div>

            {/* CARD 1B: MODE MAINTENANCE (MUTE NOTIFIKASI SEMENTARA) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="p-2.5 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-400/50">
                    <PauseCircle className="w-5 h-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                      Mode Maintenance
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Bisukan alert otomatis sementara saat update/restart server rumah
                    </p>
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold uppercase tracking-wide border shrink-0 ${
                    alertConfig?.maintenance?.active
                      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-400/60'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                  }`}
                >
                  {alertConfig?.maintenance?.active ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>

              {alertConfig?.maintenance?.active && alertConfig.maintenance.until ? (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 space-y-2 text-xs">
                  <p className="font-bold text-amber-950 dark:text-amber-100">
                    Notifikasi dibisukan hingga{' '}
                    <span className="font-mono">
                      {formatDateTimeInTz(alertConfig.maintenance.until, tgTimezone)}
                    </span>
                  </p>
                  {alertConfig.maintenance.reason && (
                    <p className="text-amber-900/90 dark:text-amber-200/90">
                      Alasan: {alertConfig.maintenance.reason}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={maintBusy}
                    onClick={() => void handleSetMaintenance(0)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 text-[#F5C518] font-bold hover:bg-zinc-800 disabled:opacity-60"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Matikan Sekarang</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <input
                    type="text"
                    value={maintReason}
                    onChange={(e) => setMaintReason(e.target.value)}
                    maxLength={120}
                    placeholder="Catatan singkat (opsional, mis: Upgrade Docker / Proxmox)"
                    className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-950 dark:text-zinc-100 placeholder:text-zinc-400"
                  />
                  <div className="flex flex-wrap gap-2">
                    {[
                      { label: '30 mnt', mins: 30 },
                      { label: '1 jam', mins: 60 },
                      { label: '2 jam', mins: 120 },
                      { label: '6 jam', mins: 360 },
                    ].map((opt) => (
                      <button
                        key={opt.mins}
                        type="button"
                        disabled={maintBusy}
                        onClick={() => void handleSetMaintenance(opt.mins)}
                        className="neo-btn-secondary px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60"
                      >
                        Bisukan {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {maintFeedback && (
                <p
                  className={`text-[11px] font-semibold ${
                    maintFeedback.type === 'ok'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {maintFeedback.text}
                </p>
              )}
            </div>

            {/* CARD 1C: LAPORAN RINGKAS TELEGRAM (DIGEST) */}
            <div className="neo-card rounded-2xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="p-2.5 rounded-xl bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border border-sky-400/50">
                    <CalendarClock className="w-5 h-5" />
                  </span>
                  <div>
                    <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                      Laporan Ringkas Telegram (Digest)
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Kirim rekap berkala kondisi semua node, CPU/RAM/Disk &amp; uptime domain
                    </p>
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={digestEnabled}
                    onChange={(e) => {
                      digestDirtyRef.current = true;
                      setDigestEnabled(e.target.checked);
                    }}
                    className="sr-only peer"
                  />
                  <span className="w-9 h-5 bg-zinc-300 dark:bg-zinc-700 rounded-full peer peer-checked:bg-[#F5C518] relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border after:border-zinc-900 after:rounded-full after:w-4 after:h-4 after:transition-all peer-checked:after:translate-x-4" />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="font-bold text-zinc-700 dark:text-zinc-300">Frekuensi</span>
                  <select
                    value={digestFreq}
                    onChange={(e) => {
                      digestDirtyRef.current = true;
                      setDigestFreq(e.target.value === 'weekly' ? 'weekly' : 'daily');
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-950 dark:text-zinc-100"
                  >
                    <option value="daily">Harian</option>
                    <option value="weekly">Mingguan</option>
                  </select>
                </label>

                {digestFreq === 'weekly' && (
                  <label className="space-y-1">
                    <span className="font-bold text-zinc-700 dark:text-zinc-300">Hari</span>
                    <select
                      value={digestDay}
                      onChange={(e) => {
                        digestDirtyRef.current = true;
                        setDigestDay(Number(e.target.value));
                      }}
                      className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-950 dark:text-zinc-100"
                    >
                      <option value={0}>Minggu</option>
                      <option value={1}>Senin</option>
                      <option value={2}>Selasa</option>
                      <option value={3}>Rabu</option>
                      <option value={4}>Kamis</option>
                      <option value={5}>Jumat</option>
                      <option value={6}>Sabtu</option>
                    </select>
                  </label>
                )}

                <label className="space-y-1">
                  <span className="font-bold text-zinc-700 dark:text-zinc-300">
                    Jam ({tgTimezone.split('/').pop()?.replace(/_/g, ' ') || tgTimezone})
                  </span>
                  <input
                    type="time"
                    value={digestTime}
                    onChange={(e) => {
                      digestDirtyRef.current = true;
                      setDigestTime(e.target.value);
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-mono font-bold text-zinc-950 dark:text-zinc-100"
                  />
                </label>
              </div>

              {alertConfig?.digest?.lastSentAt && (
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Terakhir terkirim:{' '}
                  <span className="font-mono font-semibold text-zinc-700 dark:text-zinc-300">
                    {formatDateTimeInTz(alertConfig.digest.lastSentAt, tgTimezone)}
                  </span>
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={digestBusy}
                  onClick={() => void handleSaveDigest()}
                  className="neo-btn-primary px-3.5 py-2 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{digestBusy ? 'Menyimpan...' : 'Simpan Jadwal'}</span>
                </button>
                <button
                  type="button"
                  disabled={digestSending}
                  onClick={() => void handleSendDigestNow()}
                  className="neo-btn-secondary px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{digestSending ? 'Mengirim...' : 'Kirim Digest Sekarang'}</span>
                </button>
              </div>

              {digestFeedback && (
                <p
                  className={`text-[11px] font-semibold ${
                    digestFeedback.type === 'ok'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {digestFeedback.text}
                </p>
              )}
            </div>

            {/* CARD 2: INTEGRASI BOT TELEGRAM & BATAS DEFAULT */}
            <form
              onSubmit={handleSaveTelegramConfig}
              className="neo-card rounded-2xl p-6 space-y-5"
            >
            <div>
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Integrasi Bot Telegram
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                Kirim peringatan otomatis ke Telegram ketika CPU, RAM, Disk, Suhu, Bandwidth, Load,
                atau status offline terpicu di server mana pun.
              </p>
            </div>

            <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 cursor-pointer">
              <div>
                <p className="text-xs font-extrabold text-zinc-950 dark:text-zinc-100">
                  Aktifkan Peringatan Telegram Otomatis
                </p>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Evaluasi berjalan setiap 5 detik untuk semua server
                </p>
              </div>
              <input
                type="checkbox"
                checked={tgEnabled}
                onChange={(e) => void handleToggleTgEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#F5C518]"
              />
            </label>

            {alertConfig?.hasBotToken && alertConfig?.chatId && !alertConfig.enabled && (
              <div className="p-3 rounded-xl text-xs bg-amber-50 dark:bg-amber-950/40 border border-amber-500/60 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                <span>
                  Bot Telegram sudah tersimpan, namun pengirim otomatis masih <b>NONAKTIF</b> (notifikasi login SSH hanya masuk ke panel web).
                </span>
                <button
                  type="button"
                  disabled={tgBusy}
                  onClick={() => void handleToggleTgEnabled(true)}
                  className="neo-btn-primary px-2.5 py-1 text-[11px] font-bold rounded-lg whitespace-nowrap shrink-0"
                >
                  Aktifkan
                </button>
              </div>
            )}

            {tgFeedback && (
              <div
                className={`p-3 rounded-xl text-xs font-bold flex items-center justify-between gap-2 border-2 ${
                  tgFeedback.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 text-emerald-800 dark:text-emerald-300'
                    : 'bg-red-50 dark:bg-red-950/50 border-red-500 text-red-700 dark:text-red-300'
                }`}
              >
                <span>{tgFeedback.text}</span>
                <button
                  type="button"
                  onClick={() => setTgFeedback(null)}
                  className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
                  aria-label="Tutup pesan"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                  Telegram Bot Token (dari @BotFather)
                </label>
                <input
                  type="password"
                  value={tgBotToken}
                  onChange={(e) => {
                    tgFormDirtyRef.current = true;
                    setTgBotToken(e.target.value);
                  }}
                  placeholder={
                    alertConfig?.hasBotToken
                      ? `Tersimpan (${alertConfig.botTokenPreview}) — kosongkan jika tidak diubah`
                      : '123456789:ABCdefGHIjklMNO...'
                  }
                  disabled={alertConfig?.envConfigured}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
                {alertConfig?.envConfigured && (
                  <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                    Token & Chat ID dikelola oleh environment variable server.
                  </p>
                )}
              </div>

              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                  Telegram Chat ID / Group ID / @Channel
                </label>
                <input
                  type="text"
                  value={tgChatId}
                  onChange={(e) => {
                    tgFormDirtyRef.current = true;
                    setTgChatId(e.target.value);
                  }}
                  placeholder="Contoh: 123456789 atau -100192837465"
                  disabled={alertConfig?.envConfigured}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block font-bold text-zinc-800 dark:text-zinc-200 mb-1">
                  Telegram Topic ID / Message Thread ID (Opsional)
                </label>
                <input
                  type="text"
                  value={tgTopicId}
                  onChange={(e) => {
                    tgFormDirtyRef.current = true;
                    setTgTopicId(e.target.value);
                  }}
                  placeholder="Contoh: 123 (untuk forum / supergroup topic)"
                  disabled={alertConfig?.envConfigured}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                />
              </div>

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 font-bold text-zinc-800 dark:text-zinc-200">
                    <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>Zona Waktu Notifikasi &amp; Log</span>
                  </label>
                  <button
                    type="button"
                    disabled={tgBusy}
                    onClick={() => {
                      const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
                      if (browserTz) void handleTimezoneChange(browserTz);
                    }}
                    className="text-[11px] font-bold text-amber-700 dark:text-amber-400 hover:underline disabled:opacity-50"
                  >
                    Ikuti Browser
                  </button>
                </div>
                <select
                  value={
                    TIMEZONE_OPTIONS.some((opt) => opt.value === tgTimezone)
                      ? tgTimezone
                      : '__custom__'
                  }
                  disabled={tgBusy}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val !== '__custom__') {
                      void handleTimezoneChange(val);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-medium text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-[#F5C518] disabled:opacity-60"
                >
                  {TIMEZONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {!TIMEZONE_OPTIONS.some((opt) => opt.value === tgTimezone) && (
                    <option value="__custom__">Kustom ({tgTimezone})</option>
                  )}
                </select>
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span>Waktu aktif:</span>
                  <span className="font-mono font-bold text-zinc-800 dark:text-zinc-200 tabular-nums">
                    {formatDateTimeInTz(new Date(), tgTimezone, {
                      includeYear: true,
                      includeZoneName: true,
                    })}
                  </span>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
              <p className="text-xs font-extrabold text-zinc-950 dark:text-zinc-50">
                Batas Default Cluster (Multi-Metrik ala Beszel)
              </p>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    CPU (%)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={tgCpu}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgCpu(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    RAM (%)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={tgRam}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgRam(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Disk (%)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={tgDisk}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgDisk(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Suhu (°C)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={tgTemp}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgTemp(Number(e.target.value));
                    }}
                    title="0 = Nonaktif"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Net (Mbps)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={tgBandwidth}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgBandwidth(Number(e.target.value));
                    }}
                    title="0 = Nonaktif"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Load (1m)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    step={0.5}
                    value={tgLoad}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgLoad(Number(e.target.value));
                    }}
                    title="0 = Nonaktif"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Baterai ≤ (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={95}
                    value={tgBattery}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgBattery(Number(e.target.value));
                    }}
                    title="0 = Nonaktif, default 25%"
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Isi <span className="font-mono font-bold">0</span> pada Suhu, Net, Load, atau
                Baterai jika ingin menonaktifkan kondisi tersebut.
              </p>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Cooldown (Menit)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={tgCooldown}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgCooldown(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-600 dark:text-zinc-400 mb-1">
                    Sampel Berturut-turut
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={tgChecks}
                    onChange={(e) => {
                      tgFormDirtyRef.current = true;
                      setTgChecks(Number(e.target.value));
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono tabular-nums font-bold"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Notifikasi CPU &amp; Bandwidth dievaluasi menggunakan rata-rata 1 menit pada sampel
                berturut-turut yang baru (mirip Beszel) agar lonjakan sesaat tidak memicu alert palsu.
              </p>

              <div className="space-y-2 pt-1 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgOffline}
                    onChange={(e) => void handleToggleThresholdFlag('offlineAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim alert 1x saat server remote offline (&gt; 45 detik) sampai kembali online
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgRecovery}
                    onChange={(e) => void handleToggleThresholdFlag('recoveryAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim notifikasi saat resource / baterai / server kembali normal
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgPower}
                    onChange={(e) => void handleToggleThresholdFlag('powerAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim notifikasi saat server nyala (boot) &amp; akan dimatikan (shutdown)
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tgLogin}
                    onChange={(e) => void handleToggleThresholdFlag('loginAlert', e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-medium text-zinc-700 dark:text-zinc-300">
                    Kirim notifikasi saat ada yang login server (SSH/Terminal &amp; Panel Web)
                  </span>
                </label>
              </div>
            </div>

            <div className="pt-3 flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={tgBusy}
                className="neo-btn-primary px-4 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
              >
                {tgBusy ? 'Menyimpan...' : 'Simpan Konfigurasi'}
              </button>
              <button
                type="button"
                disabled={tgBusy}
                onClick={() => void handleTestTelegram()}
                className="neo-btn-secondary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Kirim Tes Telegram</span>
              </button>
            </div>
          </form>
          </div>

          {/* Right: Per-Server Threshold Overrides & Alert History */}
          <div className="lg:col-span-7 space-y-6">
            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800">
                <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                  Kondisi & Batas Per Server (Multi-Server)
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Atur batas limit khusus tiap server atau gunakan batas default global
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400">
                      <th className="py-3 px-4">Server</th>
                      <th className="py-3 px-4">Notifikasi</th>
                      <th className="py-3 px-4">Aturan</th>
                      <th className="py-3 px-4">CPU / RAM / Disk / Suhu</th>
                      <th className="py-3 px-4 text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
                    {clusterNodes.map((node) => {
                      const c = node.thresholds.useCustom ? node.thresholds.cpuPercent : tgCpu;
                      const r = node.thresholds.useCustom ? node.thresholds.memoryPercent : tgRam;
                      const d = node.thresholds.useCustom ? node.thresholds.storagePercent : tgDisk;
                      const t = node.thresholds.useCustom
                        ? node.thresholds.tempCelsius ?? tgTemp
                        : tgTemp;

                      const b = node.thresholds.useCustom
                        ? node.thresholds.batteryPercent ?? tgBattery
                        : tgBattery;
                      const isNotifEnabled = node.thresholds.notificationsEnabled !== false;

                      return (
                        <tr key={node.id} className="hover:bg-[#FAF9F6] dark:hover:bg-zinc-800/40">
                          <td className="py-3 px-4">
                            <p className="font-bold text-zinc-950 dark:text-zinc-100">{node.name}</p>
                            <p className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                              {node.region}
                            </p>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <button
                              type="button"
                              disabled={notifToggleBusyId === node.id}
                              onClick={() => void handleToggleNodeNotifications(node, !isNotifEnabled)}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold rounded-lg border whitespace-nowrap shrink-0 transition-colors disabled:opacity-50 ${
                                isNotifEnabled
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60'
                                  : 'bg-zinc-100 dark:bg-zinc-800 border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                              }`}
                              title={
                                isNotifEnabled
                                  ? 'Klik untuk menonaktifkan semua notifikasi server ini'
                                  : 'Klik untuk mengaktifkan notifikasi server ini'
                              }
                            >
                              {isNotifEnabled ? (
                                <Bell className="w-3.5 h-3.5" />
                              ) : (
                                <BellOff className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {notifToggleBusyId === node.id
                                  ? 'Menyimpan...'
                                  : isNotifEnabled
                                  ? 'Aktif'
                                  : 'Nonaktif'}
                              </span>
                            </button>
                          </td>
                          <td className="py-3 px-4 text-zinc-700 dark:text-zinc-300 font-medium">
                            {node.thresholds.useCustom ? 'Kustom Server' : 'Default Global'}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                            {c}% / {r}% / {d}% / {t > 0 ? `${t}°C` : 'Off'} · Bat {b > 0 ? `≤${b}%` : 'Off'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex flex-wrap justify-end items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditModal(node)}
                                className="neo-btn-secondary px-2.5 py-1 text-[11px] font-bold rounded-lg"
                              >
                                Ubah Batas
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'cpu')}
                                className="neo-btn-primary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi alert resource"
                              >
                                Uji CPU
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'battery')}
                                className="neo-btn-secondary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi baterai rendah <= 25%"
                              >
                                Uji Baterai
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'power')}
                                className="neo-btn-secondary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi notifikasi server nyala/shutdown"
                              >
                                Uji Power
                              </button>
                              <button
                                type="button"
                                disabled={simBusyId !== null}
                                onClick={() => void handleSimulateAlert(node.id, 'login')}
                                className="neo-btn-secondary px-2 py-1 text-[11px] font-bold rounded-lg disabled:opacity-50"
                                title="Simulasi notifikasi login SSH / server"
                              >
                                Uji SSH Login
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="neo-card rounded-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-extrabold text-zinc-950 dark:text-zinc-50">
                    Riwayat Notifikasi & Peringatan
                  </h2>
                  <div className="inline-flex rounded-lg border border-zinc-300 dark:border-zinc-700 overflow-hidden text-[11px] font-bold">
                    {(
                      [
                        { id: 'all', label: 'Semua' },
                        { id: 'login', label: 'Login SSH' },
                        { id: 'resource', label: 'Resource & Lainnya' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAlertHistoryFilter(opt.id)}
                        className={`px-2.5 py-1 transition-colors ${
                          alertHistoryFilter === opt.id
                            ? 'bg-[#F5C518] text-zinc-950'
                            : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                {alertHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearHistory()}
                    className="neo-btn-secondary px-3 py-1.5 text-xs font-bold rounded-xl"
                  >
                    Bersihkan Riwayat
                  </button>
                )}
              </div>

              {(() => {
                const visibleHistory = alertHistory.filter((ev) => {
                  if (alertHistoryFilter === 'login') return ev.metric === 'login';
                  if (alertHistoryFilter === 'resource') return ev.metric !== 'login';
                  return true;
                });
                if (visibleHistory.length === 0) {
                  return (
                    <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                      {alertHistoryFilter === 'login'
                        ? 'Belum ada aktivitas login SSH atau terminal yang tercatat.'
                        : 'Belum ada kejadian peringatan resource melebihi batas.'}
                    </div>
                  );
                }
                return (
                  <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800 max-h-[380px] overflow-y-auto">
                    {visibleHistory.map((ev) => (
                      <div key={ev.id} className="px-5 py-3.5 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {ev.metric === 'login' && (
                              <span className="px-1.5 py-0.5 rounded bg-[#F5C518]/30 text-amber-900 dark:text-amber-300 border border-amber-500/40 text-[10px] font-extrabold shrink-0">
                                SSH / Login
                              </span>
                            )}
                            <span
                              className={`font-bold truncate ${
                                ev.severity === 'critical'
                                  ? 'text-red-600 dark:text-red-400'
                                  : ev.severity === 'resolved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-zinc-900 dark:text-zinc-100'
                              }`}
                            >
                              {ev.nodeName} · {ev.message}
                            </span>
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-zinc-400 shrink-0">
                            {formatTimeInTz(ev.timestamp, tgTimezone)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                          <span>Nilai: {ev.valueLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>Batas: {ev.thresholdLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              ev.telegramSent
                                ? 'text-emerald-700 dark:text-emerald-400 font-bold'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }
                          >
                            {ev.telegramStatus}
                          </span>
                          {ev.pwaDeliveredCount !== undefined && ev.pwaDeliveredCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-700 dark:text-amber-400 font-bold inline-flex items-center gap-0.5">
                                <Smartphone className="w-3 h-3" />
                                <span>PWA ({ev.pwaDeliveredCount})</span>
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1: TAMBAH SERVER REMOTE */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Tambah Server ke Cluster Monitor
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateNode} className="space-y-4 text-xs">
              {addError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-900 text-red-700 dark:text-red-300 font-bold">
                  {addError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama Server
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Contoh: VPS Produksi 02"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Wilayah / Label
                  </label>
                  <input
                    type="text"
                    value={newRegion}
                    onChange={(e) => setNewRegion(e.target.value)}
                    placeholder="Contoh: Singapura / Homelab"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1.5">
                  Metode Pengumpulan Metrik
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewMode('push')}
                    className={`p-3 rounded-xl border-2 text-left transition-colors ${
                      newMode === 'push'
                        ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                        : 'bg-[#FAF9F6] dark:bg-zinc-950 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    <p className="font-extrabold">Push Agent (Direkomendasikan)</p>
                    <p className="text-[11px] opacity-80 mt-0.5">
                      Server remote mengirim metrik keluar. Aman di balik NAT/LAN/Firewall.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewMode('pull')}
                    className={`p-3 rounded-xl border-2 text-left transition-colors ${
                      newMode === 'pull'
                        ? 'bg-[#F5C518] text-zinc-950 border-zinc-950'
                        : 'bg-[#FAF9F6] dark:bg-zinc-950 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    <p className="font-extrabold">Pull Endpoint (HTTPS Publik)</p>
                    <p className="text-[11px] opacity-80 mt-0.5">
                      jagAku menarik metrik dari endpoint publik node jagAku lain.
                    </p>
                  </button>
                </div>
              </div>

              {newMode === 'pull' && (
                <div className="space-y-3">
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      URL Endpoint Metrik Publik
                    </label>
                    <input
                      type="url"
                      required
                      value={newEndpointUrl}
                      onChange={(e) => setNewEndpointUrl(e.target.value)}
                      placeholder="https://node2.domainanda.com/api/agent/metrics"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Bearer Token Agent (JAGAKU_AGENT_TOKEN)
                    </label>
                    <input
                      type="password"
                      value={newPullToken}
                      onChange={(e) => setNewPullToken(e.target.value)}
                      placeholder="Opsional jika endpoint butuh token"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                    />
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newNotificationsEnabled}
                    onChange={(e) => setNewNotificationsEnabled(e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Aktifkan notifikasi alert & Telegram untuk server ini
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newUseCustom}
                    onChange={(e) => setNewUseCustom(e.target.checked)}
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Gunakan batas limit khusus untuk server ini
                  </span>
                </label>

                {newUseCustom && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">CPU (%)</label>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={newCpuLimit}
                        onChange={(e) => setNewCpuLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">RAM (%)</label>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={newRamLimit}
                        onChange={(e) => setNewRamLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">Disk (%)</label>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        value={newDiskLimit}
                        onChange={(e) => setNewDiskLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-zinc-500 mb-1">Suhu (°C)</label>
                      <input
                        type="number"
                        min={0}
                        max={120}
                        value={newTempLimit}
                        onChange={(e) => setNewTempLimit(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="neo-btn-secondary px-4 py-2 font-bold rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={addBusy}
                  className="neo-btn-primary px-4 py-2 font-bold rounded-xl disabled:opacity-50"
                >
                  {addBusy ? 'Menyimpan...' : 'Tambahkan Server'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: SKRIP PUSH AGENT */}
      {agentCredential && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-2xl p-6 flex flex-col gap-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between shrink-0">
              <div>
                <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                  Skrip Agent Push — {agentCredential.nodeName}
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Salin skrip di bawah dan jalankan di server Linux remote Anda (v2.1: pembacaan CPU{' '}
                  <code className="font-mono">/proc/stat</code> interval penuh + cache PM2/Docker
                  30 detik agar beban CPU agent minimal). Skrip otomatis memasang service{' '}
                  <code className="font-mono">jagaku-agent</code> via <code className="font-mono">systemctl</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAgentCredential(null)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono shrink-0">
              <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700">
                <span className="text-zinc-500 block">Node ID</span>
                <span className="font-bold text-zinc-950 dark:text-zinc-100">
                  {agentCredential.nodeId}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF9F6] dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700">
                <span className="text-zinc-500 block">Ingest Token</span>
                <span className="font-bold text-zinc-950 dark:text-zinc-100 break-all">
                  {agentCredential.token}
                </span>
              </div>
            </div>

            <div className="relative flex-1 min-h-[220px] rounded-xl bg-zinc-950 border-2 border-zinc-900 overflow-hidden flex flex-col">
              <pre className="w-full flex-1 min-h-0 max-h-[42vh] p-4 pr-32 text-zinc-100 font-mono text-[11px] overflow-auto leading-relaxed">
                {buildBashPushSnippet(originUrl, agentCredential.nodeId, agentCredential.token)}
              </pre>
              <button
                type="button"
                onClick={() =>
                  void handleCopySnippet(
                    buildBashPushSnippet(originUrl, agentCredential.nodeId, agentCredential.token)
                  )
                }
                className="neo-btn-primary absolute top-3 right-4 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg"
              >
                {copiedSnippet ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSnippet ? 'Tersalin' : 'Salin Skrip'}</span>
              </button>
            </div>

            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs space-y-1 shrink-0">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Catatan Penting Jika Menggunakan Cloudflare Proxy (CDN)</span>
              </div>
              <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                Jika domain panel ini diproxy oleh Cloudflare dan muncul pesan <em>Cloudflare Challenge / 403</em> di log agen, buat aturan <strong>WAF Custom Rule</strong> di dashboard Cloudflare:
                <br />
                Buka <strong>Security → WAF → Custom Rules → Create Rule</strong> →
                Field <code className="font-mono font-bold">URI Path</code> starts with <code className="font-mono font-bold">/api/cluster/ingest</code> → Action: <strong>Skip</strong> (centang Skip WAF, Bot Management & Rate Limiting).
              </p>
            </div>

            <div className="flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setAgentCredential(null)}
                className="neo-btn-secondary px-4 py-2 text-xs font-bold rounded-xl"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: EDIT BATAS PER SERVER & ROTASI TOKEN */}
      {editingNode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs">
          <div className="neo-card rounded-2xl w-full max-w-lg p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-extrabold text-zinc-950 dark:text-zinc-50">
                Pengaturan Server — {editingNode.name}
              </h2>
              <button
                type="button"
                onClick={() => setEditingNode(null)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveNodeEdit} className="space-y-4 text-xs">
              {editError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 text-red-700 font-bold">
                  {editError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Nama Server
                  </label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Wilayah / Label
                  </label>
                  <input
                    type="text"
                    value={editRegion}
                    onChange={(e) => setEditRegion(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700"
                  />
                </div>
              </div>

              {/* Panduan Setup / Info Server */}
              <div className="p-3 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Informasi & Panduan Agen Server
                  </span>
                  <span className="text-[11px] font-mono text-zinc-500">
                    Mode: {editingNode.mode.toUpperCase()} · ID: {editingNode.id}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {editingNode.isLocal
                    ? 'Node Utama memantau sistem secara lokal pada server panel web ini. Anda dapat mengubah nama dan wilayah sesuai kebutuhan.'
                    : editingNode.mode === 'push'
                    ? 'Server Push Agent mengirim metrik secara berkala ke Hub menggunakan token rahasia. Jika Anda lupa cara setup agen di server remote, jalankan ulang skrip instalasi bash push agent (putar token jika token lama hilang).'
                    : 'Server Pull Agent ditarik datanya oleh Hub secara periodik melalui URL endpoint HTTP/HTTPS.'}
                </p>
                {editingNode.mode === 'push' && (
                  <button
                    type="button"
                    disabled={fetchingScriptToken}
                    onClick={() => void handleOpenAgentScript(editingNode)}
                    className="text-xs font-bold text-[#D99B00] dark:text-[#F5C518] hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <span>{fetchingScriptToken ? '⏳ Mengambil Token...' : '← Buka Panduan & Skrip Instalasi Agen'}</span>
                  </button>
                )}
              </div>

              {editingNode.mode === 'pull' && (
                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    URL Endpoint Publik
                  </label>
                  <input
                    type="url"
                    required
                    value={editEndpoint}
                    onChange={(e) => setEditEndpoint(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                  />
                </div>
              )}

              <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editThresholds.terminalEnabled !== false}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({
                        ...prev,
                        terminalEnabled: e.target.checked,
                      }))
                    }
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Izinkan akses Web Terminal (PTY) pada server ini
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editThresholds.notificationsEnabled !== false}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({
                        ...prev,
                        notificationsEnabled: e.target.checked,
                      }))
                    }
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Aktifkan notifikasi alert & Telegram untuk server ini
                  </span>
                </label>

                <div>
                  <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                    Kuota Trafik Bulanan VPS (GB · 0 = tanpa batas)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    step={1}
                    value={editThresholds.monthlyQuotaGb ?? 0}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({
                        ...prev,
                        monthlyQuotaGb: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                    placeholder="Contoh: 1000 untuk 1 TB/bulan"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Target Ping (opsional)
                    </label>
                    <input
                      type="text"
                      value={editThresholds.pingTarget ?? ''}
                      onChange={(e) =>
                        setEditThresholds((prev) => ({
                          ...prev,
                          pingTarget: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono"
                      placeholder="1.1.1.1 (Default)"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Batas Ping (ms · 0=off)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={editThresholds.latencyMs ?? 0}
                      onChange={(e) =>
                        setEditThresholds((prev) => ({
                          ...prev,
                          latencyMs: Math.max(0, Number(e.target.value) || 0),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-zinc-700 dark:text-zinc-300 mb-1">
                      Batas Loss (% · 0=off)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={editThresholds.packetLossPercent ?? 0}
                      onChange={(e) =>
                        setEditThresholds((prev) => ({
                          ...prev,
                          packetLossPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editThresholds.useCustom}
                    onChange={(e) =>
                      setEditThresholds((prev) => ({ ...prev, useCustom: e.target.checked }))
                    }
                    className="w-4 h-4 accent-[#F5C518]"
                  />
                  <span className="font-bold text-zinc-800 dark:text-zinc-200">
                    Timpa batas global dengan limit khusus untuk server ini
                  </span>
                </label>

                {editThresholds.useCustom && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">CPU (%)</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={editThresholds.cpuPercent}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              cpuPercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">RAM (%)</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={editThresholds.memoryPercent}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              memoryPercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Disk (%)</label>
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={editThresholds.storagePercent}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              storagePercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Suhu (°C)</label>
                        <input
                          type="number"
                          min={0}
                          max={120}
                          value={editThresholds.tempCelsius ?? 80}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              tempCelsius: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Net (Mbps)</label>
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          value={editThresholds.bandwidthMbps ?? 0}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              bandwidthMbps: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Load (1m)</label>
                        <input
                          type="number"
                          min={0}
                          max={500}
                          step={0.5}
                          value={editThresholds.loadAvg1m ?? 0}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              loadAvg1m: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-zinc-500 mb-1">Baterai ≤ (%)</label>
                        <input
                          type="number"
                          min={0}
                          max={95}
                          value={editThresholds.batteryPercent ?? 25}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              batteryPercent: Number(e.target.value),
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-zinc-950 border-2 border-zinc-900 dark:border-zinc-700 font-mono font-bold"
                        />
                      </div>
                    </div>

                    {!editingNode.isLocal && (
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editThresholds.offlineAlert}
                          onChange={(e) =>
                            setEditThresholds((prev) => ({
                              ...prev,
                              offlineAlert: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 accent-[#F5C518]"
                        />
                        <span className="font-medium text-zinc-700 dark:text-zinc-300">
                          Peringatkan ke Telegram jika server ini offline
                        </span>
                      </label>
                    )}
                  </div>
                )}
              </div>

              {editingNode.mode === 'push' && (
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5">
                  <div>
                    <p className="font-bold text-zinc-800 dark:text-zinc-200">
                      Skrip Instalasi & Kredensial Push Agent
                    </p>
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Token aktif: <span className="font-mono font-bold">{editingNode.tokenPreview || '—'}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={fetchingScriptToken || editBusy}
                      onClick={() => void handleOpenAgentScript(editingNode)}
                      className="neo-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      <span>{fetchingScriptToken ? '⏳ Mengambil Token...' : '📋 Buka Skrip Setup Agent'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={editBusy || fetchingScriptToken}
                      onClick={() => void handleRotateToken(editingNode)}
                      className="neo-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-xl disabled:opacity-50"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>🔄 Putar / Ganti Token Baru</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingNode(null)}
                  className="neo-btn-secondary px-4 py-2 font-bold rounded-xl"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={editBusy}
                  className="neo-btn-primary px-4 py-2 font-bold rounded-xl disabled:opacity-50"
                >
                  {editBusy ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
