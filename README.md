# jagAku — Personal Cloud OS & Multi-Server Monitor

**English** | [Bahasa Indonesia](./README.id.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-F5C518.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B%20%7C%2022%2B-339933.svg)](https://nodejs.org/)
[![Docker Ready](https://img.shields.io/badge/Docker-Ready-2496ED.svg)](./docker-compose.yml)

**jagAku** is a lightweight, self-hosted **Personal Cloud OS & Multi-Server Infrastructure Monitor**. It combines real-time server telemetry, multi-server Docker & Compose management, Nginx/PM2 inspection, uptime/SSL/domain expiry monitoring, web terminal, file manager, and Telegram/Web Push alerts in one clean dashboard.

---

## Key Features

- **Multi-Server Cluster Monitoring** — Live CPU, RAM, Disk (MB/GB + percentage bars + mini sparklines), temperature, load average, battery alerts, and server power/reboot events.
- **Storage Health & Inodes** — Track `df -i` inode usage and S.M.A.R.T drive health status per server.
- **Traffic Quota Summary** — Lightweight daily and monthly network RX/TX usage tracking per server.
- **SSH Brute-Force & Listening Ports** — Detect failed SSH login attempts and inspect active listening TCP/UDP ports (`ss`).
- **Network Latency & Packet Loss** — Continuous ping monitor tracking average latency (ms) and packet loss (%) per server.
- **Cluster Docker & Compose Manager** — Dedicated **Docker Server** overview across all nodes with container health status (`Unhealthy`, `Restarting`, `Crash Loop`), start/stop/restart actions, log viewer, `docker system df` cache inspection with safe cache pruning, and live container status badges on **Docker Compose** stacks.
- **Domain Uptime, SSL & Expiry Alerts** — Monitor HTTP status, response time, SSL certificate expiration, and domain expiry via RDAP (cached) with manual expiry date override.
- **Nginx & PM2 Manager** — Validate Nginx configs, view access/error logs, inspect vhost files, and monitor PM2 processes.
- **Web Terminal & Cloud File Manager** — Browser-based terminal (secured with WebSocket origin checks + unlock passcode) and drag-and-drop server file storage.
- **Telegram & PWA Web Push Alerts** — Receive notifications for resource thresholds, offline servers, low battery, SSH logins, power events, uptime drops, SSL expiry, and domain expiry.
- **Ultra-Lightweight Push Agent** — Pure Bash agent (`jagaku-agent.sh`) with zero Node.js dependency on remote servers.

---

## Screenshots

> Add your own dashboard screenshots in `docs/screenshots/` and embed them here:
> - Overview & Cluster Multi-Server (`docs/screenshots/home.png`)
> - Docker Server Multi-Node (`docs/screenshots/docker.png`)
> - Domain Uptime & Expiry (`docs/screenshots/uptime.png`)

---

## Quick Start with Docker Compose (Recommended)

1. Clone the repository:
   ```bash
   git clone https://github.com/<your-username>/jagaku.git
   cd jagaku
   ```

2. Create `.env` from the template and configure your secrets:
   ```bash
   cp .env.example .env
   ```
   Generate a strong session secret:
   ```bash
   openssl rand -hex 32
   ```

3. Build and start:
   ```bash
   docker compose up -d --build
   ```

4. Open `http://localhost:3000` (or your reverse-proxy HTTPS URL).

> **Note:** Mount `/var/run/docker.sock` in `docker-compose.yml` only if you want jagAku to manage Docker containers on the host running the hub.

---

## Manual Installation (Node.js / PM2)

### Prerequisites
- **Node.js 22.6+** (supports `npm start` / `node server.ts` natively), **or** **Node.js 20.19+** using `npx tsx server.ts`
- **Git**

### Steps
1. Clone and install dependencies:
   ```bash
   git clone https://github.com/<your-username>/jagaku.git
   cd jagaku
   npm ci
   ```

2. Configure environment variables:
   ```bash
   cp .env.example .env
   nano .env
   ```

3. Build the frontend:
   ```bash
   npm run build
   ```

4. Run in production:
   ```bash
   # Node.js 22.6+
   NODE_ENV=production npm start

   # Node.js 20.x
   NODE_ENV=production npx tsx server.ts
   ```

5. Or run persistently with **PM2**:
   ```bash
   NODE_ENV=production pm2 start server.ts \
     --interpreter node \
     --interpreter-args "--import tsx" \
     --name "jagaku-hub"
   pm2 save
   pm2 startup
   ```

6. Subsequent updates can use the included deploy script:
   ```bash
   chmod +x deploy-server.sh
   ./deploy-server.sh
   ```

---

## Environment Variables

All primary environment variables use the `JAGAKU_*` prefix. Legacy `CASADECK_*` names remain supported as automatic fallbacks for backward compatibility.

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | Server port (default: `3000`) |
| `NODE_ENV` | Yes (prod) | Set to `production` to serve the built `dist/` bundle |
| `ALLOWED_HOSTS` | No | Comma-separated allowed hostnames behind a reverse proxy |
| `JAGAKU_PUBLIC_URL` | Recommended | Public HTTPS URL (e.g. `https://monitor.example.com`) for WebSocket origin verification |
| `JAGAKU_ADMIN_PASSCODE` | Recommended | Initial admin passcode (if empty, first-time web setup is shown) |
| `JAGAKU_SESSION_SECRET` | Recommended | Random 32+ char hex secret so sessions persist across restarts |
| `JAGAKU_AGENT_TOKEN` | Optional | Bearer token for pull-mode agent endpoints (`/api/agent/*`) |
| `TELEGRAM_BOT_TOKEN` | Optional | Telegram bot token for alerts (also configurable in UI) |
| `TELEGRAM_CHAT_ID` | Optional | Telegram chat/group ID for alerts |
| `TELEGRAM_TOPIC_ID` | Optional | Telegram forum topic thread ID |
| `VAPID_PUBLIC_KEY` | Optional | Web Push VAPID public key (auto-generated if omitted) |
| `VAPID_PRIVATE_KEY` | Optional | Web Push VAPID private key (auto-generated if omitted) |
| `VAPID_SUBJECT` | Optional | Contact mailto URI for VAPID (e.g. `mailto:admin@example.com`) |

---

## Remote Server Push Agent Setup

1. Open **jagAku Hub** -> **Monitoring Cluster** -> **Tambah Server**.
2. Choose **Push** mode, enter the server name and Hub endpoint URL, then save.
3. Click **Lihat Snippet** and copy the generated Bash script (`jagaku-agent.sh`).
4. On the remote server:
   ```bash
   nano jagaku-agent.sh
   chmod +x jagaku-agent.sh
   ```
5. Schedule it every minute via `crontab -e`:
   ```cron
   * * * * * /path/to/jagaku-agent.sh >/dev/null 2>&1
   ```

---

## Reverse Proxy & HTTPS (Nginx Example)

HTTPS is required for **PWA installation**, **Web Push notifications**, and secure **WebSocket Terminal** connections.

```nginx
server {
    listen 443 ssl http2;
    server_name monitor.example.com;

    ssl_certificate /etc/letsencrypt/live/monitor.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/monitor.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## Security Checklist for Public Hosting

- Do **not** expose port `3000` directly to the internet — place jagAku behind Nginx/Caddy with HTTPS and a firewall.
- Always set strong random values for `JAGAKU_ADMIN_PASSCODE`, `JAGAKU_SESSION_SECRET`, and `JAGAKU_AGENT_TOKEN`.
- Set `JAGAKU_PUBLIC_URL` and `ALLOWED_HOSTS` to match your domain so WebSocket terminal origin checks stay strict.
- Keep `.env`, `data/`, and `cloud-storage/` out of Git (already included in `.gitignore`).
- See [SECURITY.md](./SECURITY.md) for reporting vulnerabilities.

---

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull request.

Released under the [MIT License](./LICENSE).
