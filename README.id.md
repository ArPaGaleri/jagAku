# jagAku — Personal Cloud OS & Multi-Server Monitor

[English](./README.md) | **Bahasa Indonesia**

[![License: MIT](https://img.shields.io/badge/License-MIT-F5C518.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B%20%7C%2022%2B-339933.svg)](https://nodejs.org/)
[![Docker Ready](https://img.shields.io/badge/Docker-Ready-2496ED.svg)](./docker-compose.yml)

**jagAku** adalah platform self-hosted **Personal Cloud OS & Monitoring Multi-Server** yang ringan. Menggabungkan telemetri server real-time, manajemen Docker & Docker Compose multi-server, inspeksi Nginx/PM2, monitoring Uptime/SSL/Masa Berlaku Domain, terminal web, file manager, serta notifikasi Telegram & Web Push (PWA) dalam satu dashboard.

---

## Fitur Utama

- **Monitoring Cluster Multi-Server** — Pantau CPU, RAM, Disk (nilai MB/GB + progress bar + grafik sparkline), suhu, load average, status baterai laptop/server, dan notifikasi power/reboot.
- **Kesehatan Storage & Inode** — Pantau pemakaian inode (`df -i`) dan status S.M.A.R.T disk per server.
- **Ringkasan Trafik Kuota** — Lacak pemakaian jaringan RX/TX harian dan bulanan secara ringan.
- **Deteksi SSH Brute-Force & Port Listening** — Deteksi percobaan gagal login SSH dan daftar port TCP/UDP yang terbuka (`ss`).
- **Latency & Packet Loss Jaringan** — Monitor ping per server lengkap dengan rata-rata latency (ms) dan packet loss (%).
- **Manajemen Docker & Compose Multi-Server** — Halaman khusus **Docker Server** lintas server lengkap dengan status kesehatan container (`Unhealthy`, `Restarting`, `Crash Loop`), aksi start/stop/restart, log container, ringkasan cache `docker system df` + tombol **Bersihkan Cache Build**, serta badge status container aktif di **Stack Docker Compose**.
- **Domain Uptime, SSL & Pengingat Masa Domain** — Pantau status HTTP, waktu respons, masa aktif SSL, serta tanggal kedaluwarsa domain via RDAP (ter-cache) dengan opsi override tanggal manual.
- **Manajer Nginx & PM2** — Tes sintaks Nginx, lihat log akses/error, kelola file vhost, dan pantau proses PM2.
- **Terminal Web & Cloud File Manager** — Terminal berbasis browser (dilengkapi verifikasi origin WebSocket & passcode unlock) dan penyimpanan berkas drag-and-drop.
- **Notifikasi Telegram & PWA Web Push** — Peringatan otomatis untuk batas resource, server offline, baterai lemah, login SSH, shutdown/startup, uptime turun, SSL, dan masa berlaku domain.
- **Push Agent Super Ringan** — Agen Bash murni (`jagaku-agent.sh`) tanpa ketergantungan Node.js di server remote.

---

## Screenshot

> Anda dapat menaruh screenshot dashboard di `docs/screenshots/` dan menampilkannya di sini:
> - Home & Cluster Multi-Server (`docs/screenshots/home.png`)
> - Docker Server Multi-Node (`docs/screenshots/docker.png`)
> - Uptime & Masa Berlaku Domain (`docs/screenshots/uptime.png`)

---

## Instalasi Cepat dengan Docker Compose (Rekomendasi)

1. Clone repository:
   ```bash
   git clone https://github.com/<username-anda>/jagaku.git
   cd jagaku
   ```

2. Buat file `.env` dari template:
   ```bash
   cp .env.example .env
   ```
   Buat session secret acak yang kuat:
   ```bash
   openssl rand -hex 32
   ```

3. Build dan jalankan:
   ```bash
   docker compose up -d --build
   ```

4. Buka `http://localhost:3000` (atau domain HTTPS reverse proxy Anda).

> **Catatan:** Mount `/var/run/docker.sock` pada `docker-compose.yml` hanya jika Anda ingin jagAku mengelola container Docker pada server hub yang sama.

---

## Instalasi Manual (Node.js / PM2)

### Prasyarat
- **Node.js 22.6+** (mendukung `npm start` / `node server.ts` secara langsung), **atau** **Node.js 20.19+** dengan `npx tsx server.ts`
- **Git**

### Langkah Instalasi
1. Clone dan install dependensi:
   ```bash
   git clone https://github.com/<username-anda>/jagaku.git
   cd jagaku
   npm ci
   ```

2. Konfigurasi environment (`.env`):
   ```bash
   cp .env.example .env
   nano .env
   ```

3. Build frontend:
   ```bash
   npm run build
   ```

4. Jalankan mode produksi:
   ```bash
   # Node.js 22.6+
   NODE_ENV=production npm start

   # Node.js 20.x
   NODE_ENV=production npx tsx server.ts
   ```

5. Atau jalankan permanen dengan **PM2**:
   ```bash
   NODE_ENV=production pm2 start server.ts \
     --interpreter node \
     --interpreter-args "--import tsx" \
     --name "jagaku-hub"
   pm2 save
   pm2 startup
   ```

6. Untuk update berikutnya, Anda dapat memakai skrip deploy yang sudah disediakan:
   ```bash
   chmod +x deploy-server.sh
   ./deploy-server.sh
   ```

---

## Daftar Environment Variable

Semua variabel utama menggunakan prefix `JAGAKU_*`. Variabel lama `CASADECK_*` tetap didukung otomatis sebagai fallback agar server lama tidak terputus.

| Variabel | Wajib | Keterangan |
| --- | --- | --- |
| `PORT` | Tidak | Port server (default: `3000`) |
| `NODE_ENV` | Ya (prod) | Isi `production` agar Express menyajikan bundle `dist/` |
| `ALLOWED_HOSTS` | Tidak | Daftar hostname dipisahkan koma untuk reverse proxy |
| `JAGAKU_PUBLIC_URL` | Disarankan | URL publik HTTPS (mis. `https://monitor.domainanda.com`) untuk validasi origin WebSocket |
| `JAGAKU_ADMIN_PASSCODE` | Disarankan | Passcode admin awal (jika kosong, muncul setup awal di web) |
| `JAGAKU_SESSION_SECRET` | Disarankan | Secret acak 32+ karakter agar sesi login tidak reset saat restart |
| `JAGAKU_AGENT_TOKEN` | Opsional | Bearer token untuk endpoint agent mode pull (`/api/agent/*`) |
| `TELEGRAM_BOT_TOKEN` | Opsional | Token bot Telegram untuk notifikasi (bisa juga diatur dari UI) |
| `TELEGRAM_CHAT_ID` | Opsional | ID chat/grup Telegram |
| `TELEGRAM_TOPIC_ID` | Opsional | ID topik forum Telegram (jika pakai grup dengan topik) |
| `VAPID_PUBLIC_KEY` | Opsional | Public key Web Push (otomatis dibuat jika kosong) |
| `VAPID_PRIVATE_KEY` | Opsional | Private key Web Push (otomatis dibuat jika kosong) |
| `VAPID_SUBJECT` | Opsional | Email kontak VAPID (mis. `mailto:admin@domainanda.com`) |

---

## Instalasi di Server Remote (Push Agent)

1. Buka dasbor **jagAku Hub** -> Menu **Monitoring Cluster** -> Klik **Tambah Server**.
2. Pilih mode **Push**, masukkan nama server dan endpoint Hub, lalu klik **Simpan**.
3. Klik **Lihat Snippet** untuk menyalin skrip agen (`jagaku-agent.sh`).
4. Di server remote:
   ```bash
   nano jagaku-agent.sh
   chmod +x jagaku-agent.sh
   ```
5. Jalankan otomatis setiap 1 menit via `crontab -e`:
   ```cron
   * * * * * /path/to/jagaku-agent.sh >/dev/null 2>&1
   ```

---

## Reverse Proxy & HTTPS (Contoh Nginx)

HTTPS wajib digunakan agar **instalasi PWA**, **notifikasi Web Push**, dan **Terminal WebSocket** berjalan aman.

```nginx
server {
    listen 443 ssl http2;
    server_name monitor.domainanda.com;

    ssl_certificate /etc/letsencrypt/live/monitor.domainanda.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/monitor.domainanda.com/privkey.pem;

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

## Checklist Keamanan Sebelum Publik

- Jangan membuka port `3000` langsung ke internet — gunakan reverse proxy (Nginx/Caddy) dengan HTTPS dan firewall.
- Selalu isi `JAGAKU_ADMIN_PASSCODE`, `JAGAKU_SESSION_SECRET`, dan `JAGAKU_AGENT_TOKEN` dengan nilai acak yang kuat.
- Isi `JAGAKU_PUBLIC_URL` dan `ALLOWED_HOSTS` sesuai domain agar proteksi origin WebSocket tetap ketat.
- Pastikan `.env`, `data/`, dan `cloud-storage/` tidak ikut ter-commit ke Git (sudah terdaftar di `.gitignore`).
- Lihat [SECURITY.md](./SECURITY.md) untuk tata cara pelaporan celah keamanan.

---

## Kontribusi & Lisensi

Kontribusi sangat terbuka! Silakan baca [CONTRIBUTING.md](./CONTRIBUTING.md) sebelum mengirim pull request.

Dirilis di bawah [Lisensi MIT](./LICENSE).
