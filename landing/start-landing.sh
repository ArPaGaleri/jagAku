#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="${SCRIPT_DIR}/.landing.pid"
LOG_FILE="${SCRIPT_DIR}/.landing.log"

export LANDING_HOST="${LANDING_HOST:-0.0.0.0}"
export LANDING_PORT="${LANDING_PORT:-3100}"

ACTION="${1:-start}"

is_running() {
  if [ -f "$PID_FILE" ]; then
    local pid
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

case "$ACTION" in
  foreground)
    echo "==> Menjalankan jagaku-landing di foreground (http://${LANDING_HOST}:${LANDING_PORT})..."
    exec node "${SCRIPT_DIR}/server.mjs"
    ;;
  start)
    if is_running; then
      echo "jagaku-landing sudah berjalan (PID: $(cat "$PID_FILE"), Port: ${LANDING_PORT})."
      exit 0
    fi
    echo "==> Memulai service mandiri jagaku-landing pada port ${LANDING_PORT}..."
    nohup node "${SCRIPT_DIR}/server.mjs" >"$LOG_FILE" 2>&1 &
    NEW_PID=$!
    echo "$NEW_PID" > "$PID_FILE"
    sleep 0.5
    if kill -0 "$NEW_PID" 2>/dev/null; then
      echo "jagaku-landing aktif (PID: ${NEW_PID}) -> http://${LANDING_HOST}:${LANDING_PORT}"
    else
      echo "Gagal menjalankan jagaku-landing. Cek log: $LOG_FILE" >&2
      rm -f "$PID_FILE"
      exit 1
    fi
    ;;
  stop)
    if ! is_running; then
      rm -f "$PID_FILE"
      echo "jagaku-landing sedang tidak berjalan."
      exit 0
    fi
    PID="$(cat "$PID_FILE")"
    echo "==> Menghentikan jagaku-landing (PID: ${PID})..."
    kill "$PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      if ! kill -0 "$PID" 2>/dev/null; then
        break
      fi
      sleep 0.2
    done
    rm -f "$PID_FILE"
    echo "jagaku-landing dihentikan."
    ;;
  restart)
    "$0" stop
    "$0" start
    ;;
  status)
    if is_running; then
      echo "jagaku-landing AKTIF (PID: $(cat "$PID_FILE"), Port: ${LANDING_PORT})"
    else
      echo "jagaku-landing NONAKTIF"
      exit 1
    fi
    ;;
  *)
    echo "Penggunaan: $0 {start|stop|restart|status|foreground}" >&2
    exit 1
    ;;
esac
