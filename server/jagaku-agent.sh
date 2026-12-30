#!/usr/bin/env bash
# jagaku-agent v2.8 (hardened runtime dir, hidden auth header, clean PTY env, agent version telemetry)
AGENT_VERSION="2.8"
umask 077
export LC_ALL=C
export LANG=C

CONFIG_FILE="${JAGAKU_CONFIG_FILE:-}"
if [ -z "$CONFIG_FILE" ]; then
  if [ -r /etc/jagaku-agent/agent.env ]; then
    CONFIG_FILE="/etc/jagaku-agent/agent.env"
  elif [ -r "${HOME}/.config/jagaku-agent/agent.env" ]; then
    CONFIG_FILE="${HOME}/.config/jagaku-agent/agent.env"
  fi
fi
if [ -n "$CONFIG_FILE" ] && [ -r "$CONFIG_FILE" ]; then
  # shellcheck disable=SC1090
  source "$CONFIG_FILE"
fi
BASE_URL="${BASE_URL%/}"
if [ -z "${BASE_URL:-}" ] || [ -z "${NODE_ID:-}" ] || [ -z "${TOKEN:-}" ]; then
  echo "[jagaku-agent] Error: BASE_URL, NODE_ID, atau TOKEN belum dikonfigurasi." >&2
  exit 1
fi
if ! [[ "$BASE_URL" =~ ^https?://[a-zA-Z0-9.:/_-]+$ ]]; then
  echo "[jagaku-agent] Error: BASE_URL tidak valid." >&2
  exit 1
fi
if ! [[ "$NODE_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$ ]]; then
  echo "[jagaku-agent] Error: NODE_ID tidak valid." >&2
  exit 1
fi
if [[ "$TOKEN" =~ [$'\r\n\t\"\\'] ]]; then
  echo "[jagaku-agent] Error: TOKEN mengandung karakter tidak valid." >&2
  exit 1
fi

INGEST_URL="${BASE_URL}/api/cluster/ingest"
ACK_URL="${BASE_URL}/api/cluster/ingest/ack"
TERM_URL="${BASE_URL}/api/cluster/ingest/terminal"

if [ -n "$CONFIG_FILE" ]; then
  RUN_BASE="$(dirname "$CONFIG_FILE")/run"
elif [ "$(id -u)" -eq 0 ]; then
  RUN_BASE="/etc/jagaku-agent/run"
else
  RUN_BASE="${HOME}/.config/jagaku-agent/run"
fi

if ! mkdir -p "$RUN_BASE" 2>/dev/null || [ -L "$RUN_BASE" ]; then
  RUN_BASE="$(mktemp -d "${TMPDIR:-/tmp}/jagaku-run.XXXXXX")"
fi
chmod 700 "$RUN_BASE" 2>/dev/null || true

PAYLOAD_FILE="${RUN_BASE}/payload-${NODE_ID}.json"
RESP_FILE="${RUN_BASE}/resp-${NODE_ID}.txt"
ACK_FILE="${RUN_BASE}/ack-${NODE_ID}.json"
STATE_FILE="${RUN_BASE}/state-${NODE_ID}.json"
AUTH_OFF_FILE="${RUN_BASE}/auth-${NODE_ID}.json"
UPDATES_FILE="${RUN_BASE}/updates-${NODE_ID}.json"
SMART_CACHE_FILE="${RUN_BASE}/smart-${NODE_ID}.json"
PORTS_CACHE_FILE="${RUN_BASE}/ports-${NODE_ID}.json"
PING_CACHE_FILE="${RUN_BASE}/ping-${NODE_ID}.json"
PING_TARGET_FILE="${RUN_BASE}/ping-target-${NODE_ID}.txt"
DOCKER_DF_CACHE_FILE="${RUN_BASE}/dockerdf-${NODE_ID}.json"
TOOLS_CACHE_FILE="${RUN_BASE}/tools-${NODE_ID}.json"
COMPOSE_PATHS_FILE="${RUN_BASE}/compose-paths-${NODE_ID}.json"
TERM_PID_FILE="${RUN_BASE}/term-${NODE_ID}.pid"
TERM_SID_FILE="${RUN_BASE}/term-${NODE_ID}.sid"

curl_post_file() {
  local target_url="$1"
  local body_file="$2"
  local max_time="${3:-15}"
  local out_file="${4:-/dev/null}"
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl -s -o "$out_file" -w "%{http_code}" -X POST "$target_url" \
    --proto '=http,https' --max-redirs 0 --connect-timeout 5 -m "$max_time" \
    -K - \
    -A "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36" \
    -H "Accept: application/json, text/plain, */*" \
    -H "Content-Type: application/json" \
    -H "X-Node-Id: $NODE_ID" \
    --data-binary @"$body_file" 2>/dev/null || echo "000"
}

send_shutdown_notice() {
  HOST_NOW=$(hostname 2>/dev/null || echo "$NODE_ID")
  HOST_NOW=$(printf '%s' "$HOST_NOW" | tr -d '"\\\r\n')
  printf '{"hostname":"%s","cpuPercent":0,"memoryPercent":0,"storagePercent":0,"powerEvent":"shutting_down"}' "$HOST_NOW" > "$PAYLOAD_FILE"
  curl_post_file "$INGEST_URL" "$PAYLOAD_FILE" 3 /dev/null >/dev/null || true
  rm -f "$PAYLOAD_FILE" "$RESP_FILE" "$ACK_FILE"
  exit 0
}
trap send_shutdown_notice TERM INT HUP

while true; do
  BUILT_PY=0
  if command -v python3 >/dev/null 2>&1; then
    M_NODE_ID="$NODE_ID" \
    M_AGENT_VERSION="$AGENT_VERSION" \
    M_STATE="$STATE_FILE" \
    M_AUTH_OFF="$AUTH_OFF_FILE" \
    M_UPDATES="$UPDATES_FILE" \
    M_SMART_CACHE="$SMART_CACHE_FILE" \
    M_PORTS_CACHE="$PORTS_CACHE_FILE" \
    M_PING_CACHE="$PING_CACHE_FILE" \
    M_PING_TARGET="$PING_TARGET_FILE" \
    M_DOCKER_DF_CACHE="$DOCKER_DF_CACHE_FILE" \
    M_TOOLS_CACHE="$TOOLS_CACHE_FILE" \
    M_COMPOSE_PATHS="$COMPOSE_PATHS_FILE" \
    M_OUT="$PAYLOAD_FILE" \
    python3 - << 'PYEOF' && BUILT_PY=1
import datetime, glob, ipaddress, json, os, re, shutil, socket, subprocess, time

node_id = os.environ.get("M_NODE_ID", "node")
agent_ver = os.environ.get("M_AGENT_VERSION", "2.8").strip() or "2.8"
state_file = os.environ["M_STATE"]
auth_off_file = os.environ["M_AUTH_OFF"]
updates_file = os.environ["M_UPDATES"]
smart_cache_file = os.environ["M_SMART_CACHE"]
ports_cache_file = os.environ["M_PORTS_CACHE"]
ping_cache_file = os.environ["M_PING_CACHE"]
ping_target_file = os.environ["M_PING_TARGET"]
docker_df_cache_file = os.environ["M_DOCKER_DF_CACHE"]
tools_cache_file = os.environ["M_TOOLS_CACHE"]
compose_paths_file = os.environ["M_COMPOSE_PATHS"]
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
        if key == "cpu" or re.match(r"^cpu\d+$", key):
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
      m = re.match(r"^([^:]+):\s+(\d+)\s+kB", line)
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
  whole_re = re.compile(r"^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+)$")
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
virt_re = re.compile(r"^(lo|veth|docker\d+|br-|virbr|tun|tap|wg)")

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
  if re.match(r"^(lo|veth|docker\d*|br-|virbr|cni|flannel|kube|cali|podman)", iname):
    continue
  if addr not in local_ips:
    local_ips.append(addr)

if not local_ips and shutil.which("hostname"):
  try:
    hout = subprocess.check_output(["hostname", "-I"], text=True, timeout=2).strip()
    for tok in hout.split():
      if re.match(r"^\d{1,3}(?:\.\d{1,3}){3}$", tok) and not tok.startswith(("127.", "169.254.")):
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
          m = re.match(r"^temp(\d+)_input$", fn)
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
  # Top active processes (CPU% + RSS)
  procs = []
  try:
    ps_out = subprocess.check_output(["ps", "-eo", "pid=,stat=,nlwp=,%cpu=,rss=,comm=", "--sort=-%cpu"], env={**os.environ, "LC_ALL": "C"}, text=True, timeout=3)
    parsed_procs = []
    for ln in ps_out.splitlines():
      cols = ln.split(None, 5)
      if len(cols) >= 6:
        try:
          parsed_procs.append({
            "pid": int(cols[0]),
            "state": cols[1][:2],
            "threads": max(1, int(cols[2])),
            "cpuPercent": round(max(0.0, float(cols[3].replace(",", "."))), 2),
            "memoryMb": round(int(cols[4]) / 1024.0, 1),
            "name": cols[5].strip()[:64],
          })
        except Exception:
          pass
    top_cpu = sorted(parsed_procs, key=lambda x: (-x["cpuPercent"], -x["memoryMb"]))[:12]
    top_mem = sorted(parsed_procs, key=lambda x: (-x["memoryMb"], -x["cpuPercent"]))[:15]
    seen_pids = set()
    for pr in top_cpu + top_mem:
      if pr["pid"] not in seen_pids:
        seen_pids.add(pr["pid"])
        procs.append(pr)
    procs = procs[:24]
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
    blk_re = re.compile(r"^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|hd[a-z]+|vd[a-z]+)$")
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
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]+)", part)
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
      out = subprocess.check_output(["docker","ps","-a","--format","{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}"], text=True, timeout=4)
      for line in out.splitlines():
        p = line.split("\t")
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
            ex_m = re.search(r"exited\s*\((\d+)\)", low_txt)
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
        sout = subprocess.check_output(["docker","stats","--no-stream","--format","{{.ID}}\t{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}"], text=True, timeout=5)
        for sline in sout.splitlines():
          sp = sline.split("\t")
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
        return [ln.rstrip("\n")[:400] for ln in f.readlines()[-n:]]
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
    for m in re.finditer(r"\binclude\s+([^;]+);", clean):
      raw_inc = m.group(1).strip().strip("'\"")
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
        cmd = open(cp, "rb").read().replace(b"\x00", b" ").decode("utf-8", "ignore")
        if "PM2" in cmd and "God Daemon" in cmd:
          m = re.search(r"God Daemon\s*\(([^)]+)\)", cmd)
          if m: add_h(m.group(1).strip())
          ep = cp[:-7] + "environ"
          if os.path.isfile(ep):
            for item in open(ep, "rb").read().split(b"\x00"):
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
        docker_container_logs[cname] = [ln.rstrip("\n")[:400] for ln in (p_lg.stdout or "").splitlines() if ln.strip()][-60:]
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
      nc = re.sub(r"\s+#.*$", "", raw_ln)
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
        m = re.match(r"^([a-zA-Z0-9._-]+)\s*:", tr)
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
      elif tp in ("Battery", "UPS") or re.match(r"^BAT\d+$", ent, re.I):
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

def add_login_ev(usr, src_ip, mth, detail=""):
  k = (usr.lower(), src_ip.lower())
  if usr and k not in login_seen:
    login_seen.add(k)
    item = {"user": usr[:48], "sourceIp": src_ip[:64], "method": mth[:48]}
    if detail:
      item["detail"] = detail[:320]
    login_events.append(item)

def add_act_ev(cat, act, usr, desc, src_ip=""):
  dk = (cat, act, usr.lower(), desc[:120])
  if desc and dk not in act_seen:
    act_seen.add(dk)
    item = {"category": cat, "action": act[:48], "user": (usr or "Host OS")[:48], "description": desc[:320]}
    if src_ip:
      item["sourceIp"] = src_ip[:64]
    activity_events.append(item)

ssh_acc_re = re.compile(r"(?:sshd|sshd-session)\[\d+\]:\s+Accepted\s+(\S+)\s+for\s+(?:invalid user\s+)?(\S+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+")
ssh_fail_re = re.compile(r"(?:sshd|sshd-session)\[\d+\]:\s+(?:Failed\s+(?:password|publickey|keyboard-interactive[^\s]*)\s+for\s+(?:invalid user\s+)?(\S+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+|Invalid user\s+(\S+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+|maximum authentication attempts exceeded for\s+(?:invalid user\s+)?(\S+)\s+from\s+([0-9a-fA-F:.]+)\s+port\s+\d+)", re.I)
ssh_pam_re = re.compile(r"(?:sshd|sshd-session)\[\d+\]:\s+pam_unix\(sshd:session\):\s+session\s+opened\s+for\s+user\s+([^\s(]+)")
tty_pam_re = re.compile(r"pam_unix\(login:session\):\s+session\s+opened\s+for\s+user\s+([^\s(]+)")
sudo_re = re.compile(r"sudo(?:\[\d+\])?:\s+([^\s:]+)\s*:.*?(?:USER=([^\s;]+)\s*;\s*)?COMMAND=(.+)$")
usermod_re = re.compile(r"\b(useradd|usermod|userdel|groupadd|groupdel|passwd|chpasswd)\b(?:\[\d+\])?:\s+(.+)$")
dpkg_re = re.compile(r"^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+(install|upgrade|remove|purge)\s+(\S+)\s+(\S+)\s+(\S+)")
fail_act_seen = set()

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
    elif ip not in fail_act_seen and len(fail_act_seen) < 5:
      fail_act_seen.add(ip)
      add_act_ev("auth", "ssh_failed", usr, ln.strip()[:320], ip)
    failed_ssh_events.append(ev)
  return True

off_file = auth_off_file
try:
  prev_off = json.load(open(off_file)) if os.path.isfile(off_file) else {}
except Exception:
  prev_off = {}
next_off = dict(prev_off)

def parse_auth_act(ln):
  sm = sudo_re.search(ln)
  if sm:
    inv, tgt, cmd = sm.group(1).strip(), (sm.group(2) or "root").strip(), sm.group(3).strip()
    desc_txt = ln.strip()[:320] if len(ln.strip()) > 0 else f"Menjalankan perintah sudo (as {tgt}): {cmd[:220]}"
    add_act_ev("system", "sudo_command", inv, desc_txt, "local")
    return
  um = usermod_re.search(ln)
  if um:
    add_act_ev("auth", um.group(1), "root/sudo", ln.strip()[:320], "local")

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
          add_login_ev(m.group(2), m.group(3), "SSH (" + m.group(1) + ")", ln.strip())
        else:
          m2 = tty_pam_re.search(ln)
          if m2:
            add_login_ev(m2.group(1), "Console/TTY", "Console Login", ln.strip())
        parse_auth_act(ln)
  except Exception: pass

if shutil.which("journalctl"):
  try:
    cur = prev_off.get("journal_cursor")
    if not cur:
      jr = subprocess.run(["journalctl", "-n", "0", "--no-pager", "--show-cursor", "-t", "sshd", "-t", "sshd-session", "-u", "ssh", "-u", "sshd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      cm = re.search(r"^--\s*cursor:\s*(.+)$", jr.stdout or "", re.M)
      if cm: next_off["journal_cursor"] = cm.group(1).strip()
      if not failed_ssh_events:
        jr_seed = subprocess.run(["journalctl", "-n", "120", "--no-pager", "-t", "sshd", "-t", "sshd-session", "-u", "ssh", "-u", "sshd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
        for ln in (jr_seed.stdout or "").splitlines():
          add_fail_ssh(ln, seed_only=True)
    else:
      jr = subprocess.run(["journalctl", "--no-pager", "--show-cursor", "--after-cursor", str(cur), "-n", "60", "-t", "sshd", "-t", "sshd-session", "-u", "ssh", "-u", "sshd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      jout = jr.stdout or ""
      cm = re.search(r"^--\s*cursor:\s*(.+)$", jout, re.M)
      if cm: next_off["journal_cursor"] = cm.group(1).strip()
      pam_users = []
      for ln in jout.splitlines():
        if ln.startswith("-- cursor:"): continue
        if add_fail_ssh(ln):
          continue
        m = ssh_acc_re.search(ln)
        if m:
          add_login_ev(m.group(2), m.group(3), "SSH (" + m.group(1) + ")", ln.strip())
          continue
        m2 = tty_pam_re.search(ln)
        if m2:
          add_login_ev(m2.group(1), "Console/TTY", "Console Login", ln.strip())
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
      cm2 = re.search(r"^--\s*cursor:\s*(.+)$", jr2.stdout or "", re.M)
      if cm2: next_off["act_journal_cursor"] = cm2.group(1).strip()
    else:
      jr2 = subprocess.run(["journalctl", "--no-pager", "-o", "short-iso", "--show-cursor", "--after-cursor", str(acur), "-n", "50", "-t", "sudo", "-t", "useradd", "-t", "usermod", "-t", "userdel", "-t", "passwd"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      jout2 = jr2.stdout or ""
      cm2 = re.search(r"^--\s*cursor:\s*(.+)$", jout2, re.M)
      if cm2: next_off["act_journal_cursor"] = cm2.group(1).strip()
      for ln in jout2.splitlines():
        if not ln.startswith("-- cursor:"):
          parse_auth_act(ln)
  except Exception: pass

active_sessions = []
if shutil.which("who"):
  try:
    wr = subprocess.run(["who"], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=2)
    cur_who = []
    for ln in (wr.stdout or "").splitlines():
      s_ln = ln.strip()
      pts = s_ln.split()
      if len(pts) < 2: continue
      u, tty = pts[0][:48], pts[1][:32]
      hm = re.search(r"\(([^)]+)\)\s*$", s_ln)
      src = hm.group(1)[:64] if hm else tty
      src_ip = hm.group(1)[:64] if hm else "local"
      tm_part = s_ln[:hm.start()].strip() if hm else s_ln
      tm_part = re.sub(r"^\S+\s+\S+\s*", "", tm_part).strip()[:32] or "-"
      cur_who.append(f"{u}|{tty}|{src}")
      active_sessions.append({"user": u, "tty": tty, "sourceIp": src_ip, "loginTime": tm_part})
    prev_who = prev_off.get("who_keys")
    if isinstance(prev_who, list):
      prev_set = set(prev_who)
      for wk in cur_who:
        if wk not in prev_set:
          u, tty, src = wk.split("|", 2)
          is_ip = bool(re.match(r"^\d+\.\d+\.\d+\.\d+$", src) or ":" in src)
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
        lines = [re.sub(r"^:\s*\d+:\d+;", "", x).strip() for x in f.read().splitlines()]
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

# Incremental Nginx & PM2 IP access & attack telemetry
service_access_events = []
try:
  svc_off = prev_off.get("svc_off") if isinstance(prev_off.get("svc_off"), dict) else {}
  next_svc_off = dict(svc_off)
  susp_path_re = re.compile(r"(/\.env|/\.git|/\.svn|/\.hg|/wp-login\.php|/wp-admin|/wp-content/plugins|/xmlrpc\.php|/phpmyadmin|/pma\b|/adminer|/cgi-bin/|/boaform/|/actuator|/vendor/phpunit|/eval-stdin\.php|/shell\.php|/config\.php|/etc/passwd|/proc/self|\.\./\.\.|<script|%3cscript|union(?:\+|%20|\s)+select|sleep\(|benchmark\(|base64_decode|wget\s+http|curl\s+http)", re.I)
  ansi_re = re.compile(r"\x1b\[[0-9;]*m")
  ngx_acc_re = re.compile(r'^(\S+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"([A-Z]{2,10})\s+([^"\s]+)[^"]*"\s+(\d{3})\b(.*)$')
  ngx_bad_re = re.compile(r'^(\S+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"[^"]*"\s+(\d{3})\b')
  ngx_err_cli_re = re.compile(r"\bclient:\s*([^,\s]+)", re.I)
  ngx_err_req_re = re.compile(r'\brequest:\s*"([A-Z]{2,10})\s+([^"\s]+)', re.I)
  pm2_key_ip_re = re.compile(r'(?:"?(?:x-forwarded-for|cf-connecting-ip|x-real-ip|remoteAddress|remote_addr|clientIp|client_ip|ip)"?\s*[:=]\s*"?([0-9a-fA-F:.,\s\[\]]{7,90})"?)', re.I)
  pm2_mapped_re = re.compile(r"::ffff:(\d{1,3}(?:\.\d{1,3}){3})", re.I)
  pm2_v4_re = re.compile(r"(?<![\dv.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d.])")
  pm2_req_re = re.compile(r"\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/[^\s\"'?#]*(?:\?[^\s\"']*)?)", re.I)
  pm2_st_re = re.compile(r'(?:"(?:status|statusCode)":\s*(\d{3})|\bstatus[=:\s]+(\d{3}))\b', re.I)

  def _norm_ip(raw_ip):
    if not raw_ip or not isinstance(raw_ip, str): return None
    s = raw_ip.strip().strip("\"'[]()<> ,;")
    if not s: return None
    bm = re.match(r"^\[([0-9a-fA-F:]+)\](?::\d+)?$", s)
    if bm: s = bm.group(1)
    elif re.match(r"^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$", s): s = s.split(":")[0]
    if s.lower().startswith("::ffff:"): s = s[7:]
    if "%" in s: s = s.split("%", 1)[0]
    try:
      ip_obj = ipaddress.ip_address(s)
      if ip_obj.is_loopback or ip_obj.is_unspecified: return None
      return str(ip_obj)[:64]
    except Exception:
      return None

  _cf_nets = [ipaddress.ip_network(c) for c in (
    "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
    "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
    "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
    "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32",
    "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
  )]
  _ts_nets = [ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48")]

  def _is_proxy_ip(ip_obj):
    return any(ip_obj in n for n in _cf_nets) or any(ip_obj in n for n in _ts_nets)

  def _pick_ip(cands):
    proxy_fb = None
    priv_fb = None
    for cand in cands:
      if not cand: continue
      for part in str(cand).split(","):
        nip = _norm_ip(part)
        if not nip: continue
        try:
          ip_obj = ipaddress.ip_address(nip)
          if ip_obj.is_private:
            if not priv_fb: priv_fb = nip
            continue
          if _is_proxy_ip(ip_obj):
            if not proxy_fb: proxy_fb = nip
            continue
          return nip
        except Exception:
          pass
    return proxy_fb or priv_fb

  svc_files = []
  seen_sf = set()
  def _reg_sf(fp, src, svc, kind):
    ap = os.path.normpath(fp)
    if ap not in seen_sf and os.path.isfile(ap):
      seen_sf.add(ap)
      svc_files.append((ap, src, svc, kind))

  _reg_sf("/var/log/nginx/access.log", "nginx", "nginx", "access")
  _reg_sf("/var/log/nginx/error.log", "nginx", "nginx", "error")
  ngx_confs = ["/etc/nginx/nginx.conf"]
  for nd in ("/etc/nginx/sites-enabled", "/etc/nginx/conf.d", "/etc/nginx/vhost", "/etc/nginx/vhosts"):
    if os.path.isdir(nd):
      ngx_confs.extend([p for p in glob.glob(os.path.join(nd, "*"))[:40] if os.path.isfile(p)])
  for ncf in ngx_confs:
    if not os.path.isfile(ncf): continue
    try:
      for cln in open(ncf, "r", encoding="utf-8", errors="replace"):
        st_ln = cln.split("#", 1)[0].strip()
        am = re.match(r"^access_log\s+([^\s;]+)", st_ln, re.I)
        if am and am.group(1) != "off" and am.group(1).startswith("/"):
          _reg_sf(am.group(1), "nginx", os.path.basename(ncf).removesuffix(".conf") if hasattr(str, "removesuffix") else os.path.basename(ncf), "access")
        em = re.match(r"^error_log\s+([^\s;]+)", st_ln, re.I)
        if em and em.group(1) not in ("off", "stderr") and em.group(1).startswith("/"):
          _reg_sf(em.group(1), "nginx", os.path.basename(ncf), "error")
    except Exception:
      pass

  pm2_log_dirs = set(["/root/.pm2/logs", os.path.expanduser("~/.pm2/logs")])
  for hd in glob.glob("/home/*/.pm2/logs")[:8]:
    pm2_log_dirs.add(hd)
  for pld in pm2_log_dirs:
    if not os.path.isdir(pld): continue
    for lf in sorted(glob.glob(os.path.join(pld, "*.log")))[:24]:
      bn = os.path.basename(lf)
      if bn.endswith("-out.log") or bn == "out.log":
        sn = "pm2" if bn == "out.log" else re.sub(r"-\d+$", "", bn[:-8]) or "pm2"
        _reg_sf(lf, "pm2", sn[:48], "access")
      elif bn.endswith("-error.log") or bn == "error.log":
        sn = "pm2" if bn == "error.log" else re.sub(r"-\d+$", "", bn[:-10]) or "pm2"
        _reg_sf(lf, "pm2", sn[:48], "error")

  svc_agg = {}
  for fp, src, svc_name, kind in svc_files[:30]:
    try:
      st = os.stat(fp)
      sz, ino = int(st.st_size), int(getattr(st, "st_ino", 0) or 0)
      prev_info = svc_off.get(fp)
      seed_only = False
      jumped_midline = False
      if not isinstance(prev_info, dict):
        seed_only = True
        pos = max(0, sz - 32768)
        jumped_midline = pos > 0
      else:
        p_ino = int(prev_info.get("ino", 0) or 0)
        p_off = int(prev_info.get("off", 0) or 0)
        base_pos = 0 if (ino and p_ino and ino != p_ino) or sz < p_off else p_off
        pos = max(base_pos, sz - 262144)
        jumped_midline = pos > base_pos
      next_svc_off[fp] = {"ino": ino, "off": sz}
      if sz <= pos:
        continue
      with open(fp, "r", encoding="utf-8", errors="replace") as lf:
        lf.seek(pos)
        raw_chunk = lf.read(262144)
      lines = [x for x in raw_chunk.splitlines() if x.strip()]
      if jumped_midline and lines:
        lines = lines[1:]
      for ln in lines:
        ip = meth = rpath = None
        st_code = None
        is_err = susp = False
        if src == "nginx" and kind == "access":
          ts_ln = ln.strip()
          if ts_ln.startswith("{") and ts_ln.endswith("}"):
            try:
              jo = json.loads(ts_ln)
              ip = _pick_ip([jo.get("http_cf_connecting_ip"), jo.get("cf_connecting_ip"), jo.get("http_true_client_ip"), jo.get("http_x_forwarded_for"), jo.get("x_forwarded_for"), jo.get("http_x_real_ip"), jo.get("x_real_ip"), jo.get("real_ip"), jo.get("client_ip"), jo.get("remote_addr"), jo.get("ip")])
              if not ip: continue
              sc = int(jo.get("status") or jo.get("http_status") or 0)
              if 100 <= sc < 600: st_code = sc
              rstr = str(jo.get("request") or "")
              rp = rstr.split()
              meth = str(jo.get("request_method") or (rp[0] if rp else "")).upper()[:12] or None
              rpath = str(jo.get("request_uri") or jo.get("uri") or (rp[1] if len(rp) > 1 else ""))[:180] or None
              susp = bool(susp_path_re.search((rpath or "") + " " + rstr))
              is_err = (st_code is not None and st_code >= 400) or susp
            except Exception:
              ip = None
          if ip is None:
            m = ngx_acc_re.match(ts_ln)
            if m:
              raw_ip, meth, rpath, sc_s, rest = m.group(1), m.group(2)[:12], m.group(3)[:180], int(m.group(4)), m.group(5)
              st_code = sc_s
              extras = [xm.group(1) for xm in re.finditer(r'"([0-9a-fA-F:.,\s\[\]]{7,140})"', rest or "")]
              extras.extend([km.group(1) for km in re.finditer(r'\b(?:cf-connecting-ip|x-forwarded-for|x-real-ip|true-client-ip)=([^\s;]+)', rest or "", re.I)])
              ip = _pick_ip(extras + [raw_ip])
              if not ip: continue
              susp = bool(susp_path_re.search(rpath + " " + (rest or "")))
              is_err = st_code >= 400 or susp
            else:
              mb = ngx_bad_re.match(ts_ln)
              if not mb: continue
              ip = _pick_ip([mb.group(1)])
              if not ip: continue
              st_code = int(mb.group(2))
              is_err = st_code >= 400
              susp = st_code in (400, 403, 444)
        elif src == "nginx":
          cm = ngx_err_cli_re.search(ln)
          if not cm: continue
          ip = _pick_ip([cm.group(1)])
          if not ip: continue
          rm = ngx_err_req_re.search(ln)
          if rm:
            meth, rpath = rm.group(1).upper()[:12], rm.group(2)[:180]
          is_err = True
          susp = bool(susp_path_re.search((rpath or "") + " " + ln))
        else:
          body = ansi_re.sub("", ln).strip()
          body = re.sub(r"^\[[^\]]{1,64}\]\s*", "", body)
          body = re.sub(r"^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*[:|-]?\s*", "", body)
          cf_cands, xff_cands, gen_cands = [], [], []
          for km in re.finditer(r'(?:"?(cf-connecting-ip|true-client-ip|x-forwarded-for|x-real-ip|remoteAddress|remote_addr|clientIp|client_ip|ip)"?\s*[:=]\s*"?([0-9a-fA-F:.,\s\[\]]{7,90})"?)', body, re.I):
            kl = km.group(1).lower()
            if kl in ("cf-connecting-ip", "true-client-ip"): cf_cands.append(km.group(2))
            elif kl in ("x-forwarded-for", "x-real-ip"): xff_cands.append(km.group(2))
            else: gen_cands.append(km.group(2))
          gen_cands.extend([mm.group(1) for mm in pm2_mapped_re.finditer(body)])
          gen_cands.extend([vm.group(1) for vm in pm2_v4_re.finditer(body)])
          ip = _pick_ip(cf_cands + xff_cands + gen_cands)
          if not ip: continue
          rm = pm2_req_re.search(body)
          if rm:
            meth, rpath = rm.group(1).upper()[:12], rm.group(2)[:180]
          sm = pm2_st_re.search(body)
          if sm:
            sc = int(sm.group(1) or sm.group(2))
            if 100 <= sc < 600: st_code = sc
          susp = bool(susp_path_re.search((rpath or "") + " " + body))
          is_err = (kind == "error") or (st_code is not None and st_code >= 400) or susp
        ak = (src, svc_name, ip, seed_only)
        rec = svc_agg.get(ak)
        if not rec:
          rec = {"source": src, "service": svc_name, "ip": ip, "count": 1, "errorCount": 1 if is_err else 0, "suspiciousCount": 1 if susp else 0, "seedOnly": seed_only}
          svc_agg[ak] = rec
        else:
          rec["count"] += 1
          if is_err: rec["errorCount"] += 1
          if susp: rec["suspiciousCount"] += 1
        if meth: rec["lastMethod"] = meth
        if rpath: rec["lastPath"] = rpath
        if st_code is not None: rec["lastStatus"] = st_code
    except Exception:
      pass
  next_off["svc_off"] = next_svc_off
  service_access_events = sorted(svc_agg.values(), key=lambda x: (-x["suspiciousCount"], -x["count"]))[:150]
except Exception:
  service_access_events = []

try:
  json.dump(next_off, open(off_file, "w"))
except Exception: pass

# Listening Ports & Active Sockets via ss -tunapH (cached 10 seconds to keep CPU near zero)
listening_ports = []
socket_connections = []
total_sockets = 0
try:
  need_ports = True
  if os.path.isfile(ports_cache_file):
    try:
      st_p = os.stat(ports_cache_file)
      if now - st_p.st_mtime < 10:
        cp = json.load(open(ports_cache_file, "r", encoding="utf-8"))
        if isinstance(cp, dict) and isinstance(cp.get("ports"), list):
          listening_ports = cp.get("ports") or []
          socket_connections = cp.get("sockets") or []
          total_sockets = int(cp.get("total") or len(socket_connections))
          need_ports = False
    except Exception:
      pass
  if need_ports:
    seen_p = set()
    raw_socks = []
    ss_bin = shutil.which("ss")
    if ss_bin:
      sp = subprocess.run([ss_bin, "-tunapH"], env={**os.environ, "LC_ALL": "C"}, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3)
      for ln in (sp.stdout or "").splitlines():
        cols = ln.strip().split()
        if len(cols) < 6: continue
        proto_up = "UDP" if cols[0].lower().startswith("udp") else "TCP"
        proto = "udp" if proto_up == "UDP" else "tcp"
        state_st = cols[1].upper()[:20]
        ap = cols[4].strip()
        rp = cols[5].strip()
        pm = re.search(r'users:\(\("([^"]+)"', ln)
        proc_name = pm.group(1)[:48] if pm else "-"
        r_host = rp
        if r_host.startswith("[") and "]" in r_host:
          r_host = r_host[1:r_host.find("]")]
        else:
          rlc = r_host.rfind(":")
          if rlc > 0: r_host = r_host[:rlc]
        if r_host.lower().startswith("::ffff:"): r_host = r_host[7:]
        r_host = r_host.split("%", 1)[0].strip()
        if r_host in ("*", "0.0.0.0", "::", ""): r_host = ""
        raw_socks.append({
          "proto": proto_up,
          "state": state_st,
          "localAddress": ap[:80],
          "remoteAddress": rp[:80],
          "remoteIp": r_host[:64],
          "process": proc_name,
        })
        if state_st in ("LISTEN", "UNCONN"):
          lc = ap.rfind(":")
          if lc > 0:
            try:
              port_num = int(ap[lc+1:])
              if 0 < port_num <= 65535:
                addr = ap[:lc].strip("[]").split("%")[0] or "*"
                k = (proto, addr, port_num)
                if k not in seen_p:
                  seen_p.add(k)
                  is_pub = not (addr == "127.0.0.1" or addr.startswith("127.") or addr == "::1" or addr == "localhost")
                  entry = {"protocol": proto, "address": addr[:64], "port": port_num, "exposedPublic": is_pub}
                  if proc_name and proc_name != "-": entry["process"] = proc_name
                  listening_ports.append(entry)
            except Exception:
              pass
    total_sockets = len(raw_socks)
    def _sock_prio(s):
      st = s["state"]
      if st in ("ESTAB", "SYN-RECV"): return 0
      if st in ("LISTEN", "UNCONN"): return 1
      return 2
    socket_connections = sorted(raw_socks, key=_sock_prio)[:100]
    listening_ports.sort(key=lambda x: (0 if x.get("exposedPublic") else 1, x.get("port", 0), x.get("protocol", "tcp")))
    listening_ports = listening_ports[:45]
    try:
      with open(ports_cache_file, "w", encoding="utf-8") as pf:
        json.dump({"ports": listening_ports, "sockets": socket_connections, "total": total_sockets}, pf)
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
            lm = re.search(r"(\d+(?:\.\d+)?)%\s+packet loss", out_txt, re.I)
            loss_pct = round(float(lm.group(1)), 1) if lm else 100.0
            rm = re.search(r"(?:rtt|round-trip)\s+min/avg/max(?:/(?:mdev|stddev))?\s*=\s*([0-9.]+)/([0-9.]+)/([0-9.]+)(?:/([0-9.]+))?\s*ms", out_txt, re.I)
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
        m = re.match(r"^([0-9]+(?:[.,][0-9]+)?)\s*([a-zA-Z]+)?$", s)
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
  "agentVersion": agent_ver,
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
  "activeSessions": active_sessions[:40],
  "failedSshEvents": failed_ssh_events[:150],
  "serviceAccessEvents": service_access_events[:150],
  "listeningPorts": listening_ports,
  "socketConnections": socket_connections[:100],
  "totalSockets": total_sockets,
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
    HOST=$(printf '%s' "$HOST" | tr -d '"\\\r\n')
    KERNEL=$(uname -r 2>/dev/null || echo "-")
    ARCH=$(uname -m 2>/dev/null || echo "x86_64")
    OS_PLAT=$(grep -m1 '^PRETTY_NAME=' /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d '"\r\n' || uname -sr)
    CPU_MOD=$(awk -F: '/model name/{gsub(/^ +/,"",$2); print $2; exit}' /proc/cpuinfo 2>/dev/null || echo "Linux CPU")
    CPU_MOD=$(printf '%s' "$CPU_MOD" | tr -d '"\\\r\n')
    LOCAL_IP=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -vE '^(127\.|169\.254\.)' | head -n 1 || true)
    read -r CPU_A1 CPU_T1 <<< $(LC_ALL=C awk '/^cpu /{a=$2+$3+$4+$7+$8+$9; i=$5+$6; printf "%.0f %.0f", a, a+i; exit}' /proc/stat 2>/dev/null || echo "0 0")
    sleep 1
    read -r CPU_A2 CPU_T2 <<< $(LC_ALL=C awk '/^cpu /{a=$2+$3+$4+$7+$8+$9; i=$5+$6; printf "%.0f %.0f", a, a+i; exit}' /proc/stat 2>/dev/null || echo "0 0")
    CPU_PCT=$(LC_ALL=C awk -v a1="$CPU_A1" -v t1="$CPU_T1" -v a2="$CPU_A2" -v t2="$CPU_T2" 'BEGIN{dt=t2-t1; da=a2-a1; if(dt>0) printf "%.1f", (da/dt)*100; else printf "0"}')
    read -r DISK_TOTAL DISK_USED <<< $(LC_ALL=C df -B1 -P / 2>/dev/null | LC_ALL=C awk 'NR>1 {t+=$2; u+=$3} END {printf "%.0f %.0f", t, u}' || echo "0 0")
    read -r MEM_TOTAL MEM_USED <<< $(LC_ALL=C awk '/MemTotal:/{t=$2*1024} /MemAvailable:/{a=$2*1024} END{u=t-a; if(u<0)u=0; printf "%.0f %.0f", t, u}' /proc/meminfo 2>/dev/null || echo "0 0")
    UPTIME=$(LC_ALL=C awk '{print int($1)}' /proc/uptime 2>/dev/null || echo 0)
    CORES=$(nproc 2>/dev/null || echo 1)
    read -r L1 L5 L15 _ < /proc/loadavg 2>/dev/null || { L1="0.0"; L5="0.0"; L15="0.0"; }
    printf '{"agentVersion":"%s","hostname":"%s","localIp":"%s","platform":"%s","kernel":"%s","arch":"%s","cpuModel":"%s","cpuPercent":%s,"cpuCores":%s,"loadAvg":[%s,%s,%s],"memoryTotalBytes":%s,"memoryUsedBytes":%s,"storageTotalBytes":%s,"storageUsedBytes":%s,"uptimeSeconds":%s}' \
      "$AGENT_VERSION" "$HOST" "$LOCAL_IP" "$OS_PLAT" "$KERNEL" "$ARCH" "$CPU_MOD" "$CPU_PCT" "$CORES" "$L1" "$L5" "$L15" "$MEM_TOTAL" "$MEM_USED" "$DISK_TOTAL" "$DISK_USED" "$UPTIME" > "$PAYLOAD_FILE"
  fi

  RESP=""
  HTTP_CODE=$(curl_post_file "$INGEST_URL" "$PAYLOAD_FILE" 15 "$RESP_FILE")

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
  updates_file = os.environ["M_UPDATES"]
  compose_paths_file = os.environ["M_COMPOSE_PATHS"]
  ping_target_file = os.environ["M_PING_TARGET"]
  docker_df_cache_file = os.environ["M_DOCKER_DF_CACHE"]
  if isinstance(data.get("pingTarget"), str):
    try:
      pt_val = data["pingTarget"].strip()
      if not pt_val or (not pt_val.startswith("-") and re.match(r"^[a-zA-Z0-9][a-zA-Z0-9.:-]{0,119}$", pt_val)):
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
      if act not in ("up","down","restart","pull","stop") or not tid.startswith("/") or ".." in tid or re.search(r"[\s\"'\x60;|&$()<>]", tid) or not tid.lower().endswith((".yml",".yaml")) or not os.path.isfile(tid):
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
      printf '%s' "$ACK_BODY" > "$ACK_FILE"
      curl_post_file "$ACK_URL" "$ACK_FILE" 15 /dev/null >/dev/null || true
      rm -f "$ACK_FILE"
    fi

    TERM_SID=$(RESP_JSON="$RESP" python3 - << 'PYEOF'
import json, os, re
try:
  d = json.loads(os.environ.get("RESP_JSON", "{}"))
  sid = str(d.get("terminalSessionId") or "").strip()
  if re.match(r"^[a-zA-Z0-9._-]{8,64}$", sid):
    print(sid)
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

term_url = os.environ.pop("TERM_URL")
node_id = os.environ.pop("NODE_ID")
token = os.environ.pop("TOKEN")
session_id = os.environ.pop("TERM_SID")
pid_file = os.environ.pop("TERM_PID_FILE")
os.environ.pop("JAGAKU_CONFIG_FILE", None)

class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
  def redirect_request(self, req, fp, code, msg, headers, newurl):
    return None

_opener = urllib.request.build_opener(_NoRedirectHandler())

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
  with _opener.open(req, timeout=8) as r:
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
